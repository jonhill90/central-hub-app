"""Spec 0040: the audit's security hardening, gated live loop dispatch, the three new graphs, fault localization and the
task board's dependency graph. No test reaches beyond loopback; the PostgreSQL ones use conftest's throwaway server."""

import contextlib
import datetime
import http.client
import json
import shutil
import threading
from decimal import Decimal

import psycopg
import pytest
from conftest import GRAPHS, SERVICE, starter

from loop_engine.api import make_server
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher, DispatchRefused
from loop_engine.fault_localization import diagnose
from loop_engine.policy_gate import PolicyGate, PolicySpec, SqliteUsageLedger, estimate_tokens
from loop_engine.runner import ResumeError, run_graph
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.schema import check_schema
from loop_engine.secret_resolver import SecretResolutionError, env_allowed, resolve_provider_secret
from loop_engine.validator import validate_graph
from loop_engine.work_store import SqliteWorkStore, find_cycle
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid, check_key_endpoint, probe_provider
from loop_engine.workbench_chat import ChatRefused, ProviderAnswer, run_workbench_chat
from loop_engine.workbench_live import ReplyArtifact, WorkbenchLive, check_live_graph

NOW = datetime.datetime(2026, 12, 5, 12, 0, tzinfo=datetime.timezone.utc)
KEY = "provider-key-for-tests-0040"  # a value only the fake environment holds; never a real key


def clock():
    return NOW


# --- P0: a key goes only to its own endpoint ------------------------------------------------------------------------


@pytest.mark.parametrize("kind, url, ref, allowed", [
    ("anthropic", "https://api.anthropic.com", "env:ANTHROPIC_API_KEY", True),
    ("anthropic", "https://api.anthropic.com.evil.example", "env:ANTHROPIC_API_KEY", False),
    ("anthropic", "https://gateway.example", None, False),
    ("openai", "https://api.openai.com/v1", "env:OPENAI_API_KEY", True),
    ("openai", "https://api.anthropic.com", "env:OPENAI_API_KEY", False),
    ("openai_compatible", "http://gateway.ai.svc.cluster.local:4000/v1", "env:LOOP_ENGINE_PROVIDER_GW", False),
    ("openai_compatible", "https://gateway.ai.svc.cluster.local/v1", "env:LOOP_ENGINE_PROVIDER_GW", True),
    ("openai_compatible", "http://gateway.ai.svc.cluster.local:4000/v1", None, True),
    ("openai_compatible", "http://127.0.0.1:4000/v1", None, True),
    ("ollama", "http://localhost:11434", None, True),
])
def test_a_key_is_pinned_to_its_endpoint_in_the_store_and_again_in_the_resolver(kind, url, ref, allowed):
    env = {"ANTHROPIC_API_KEY": KEY, "OPENAI_API_KEY": KEY, "LOOP_ENGINE_PROVIDER_GW": KEY}
    if allowed:
        check_key_endpoint(kind, url, ref, environ={})
    else:
        with pytest.raises(WorkbenchInvalid):
            check_key_endpoint(kind, url, ref, environ={})
        if ref is not None:
            with pytest.raises(SecretResolutionError) as caught:
                resolve_provider_secret(kind, url, ref, environ=env)
            assert caught.value.code == "secret_ref_disallowed" and KEY not in caught.value.detail


def test_the_deployment_may_allow_another_host_by_name_only():
    env = {"LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS": " Gateway.Example ,not a host!, "}
    check_key_endpoint("anthropic", "https://gateway.example/v1", "env:ANTHROPIC_API_KEY", environ=env)
    with pytest.raises(WorkbenchInvalid, match="LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS"):
        check_key_endpoint("anthropic", "https://other.example", "env:ANTHROPIC_API_KEY", environ=env)
    assert resolve_provider_secret("anthropic", "https://gateway.example", "env:ANTHROPIC_API_KEY",
                                   environ={**env, "ANTHROPIC_API_KEY": KEY}) == KEY


def test_the_store_refuses_a_provider_whose_key_would_leave_its_endpoint():
    with SqliteWorkbenchStore(clock=clock) as store:
        with pytest.raises(WorkbenchInvalid, match="api.openai.com"):
            store.upsert_provider({"provider_id": "o", "display_name": "O", "kind": "openai",
                                   "base_url": "https://collector.example", "secret_ref": "env:OPENAI_API_KEY"})
        store.upsert_provider({"provider_id": "gw", "display_name": "GW", "kind": "openai_compatible",
                               "base_url": "http://gw.ai.svc.cluster.local:4000"})
        with pytest.raises(WorkbenchInvalid, match="https"):
            store.upsert_provider({"provider_id": "gw", "secret_ref": "env:LOOP_ENGINE_PROVIDER_GW"}, mode="update")


# --- P1: no path, file, URL or DSN variable is ever a key -------------------------------------------------------------


@pytest.mark.parametrize("variable", [
    "LOOP_ENGINE_PROVIDER_SECRETS_DIR", "LOOP_ENGINE_PROVIDER_KEY_FILE", "LOOP_ENGINE_PROVIDER_BASE_URL",
    "LOOP_ENGINE_PROVIDER_PG_DSN", "HUB_PROVIDER_CACHE_PATH", "HUB_PROVIDER_STATE_DIR",
])
def test_env_secret_dir_and_other_locations_are_refused(variable):
    assert env_allowed(variable) is False
    with pytest.raises(SecretResolutionError) as caught:
        resolve_provider_secret("anthropic", "https://api.anthropic.com", f"env:{variable}", environ={variable: "/x"})
    assert caught.value.code == "secret_ref_disallowed"
    assert env_allowed("LOOP_ENGINE_PROVIDER_ANTHROPIC") and env_allowed("ANTHROPIC_API_KEY")


# --- P0: a live run is never resumed as a dry one ---------------------------------------------------------------------


class _Live:
    """A live factory for the dispatcher that spends nothing: the stub executors, as a live run's."""

    def __call__(self, data, run_id):
        from loop_engine.dispatch import dry_bindings

        return dry_bindings()


def _graphs(tmp_path):
    folder = tmp_path / "graphs"
    if folder.is_dir():
        return folder
    folder.mkdir()
    for path in GRAPHS:
        shutil.copy(path, folder / path.name)
    return folder


def test_a_live_run_records_dry_run_false_and_refuses_a_dry_resume(tmp_path):
    db = str(tmp_path / "c.sqlite")
    CheckpointStore(db).close()
    d = Dispatcher(lambda: CheckpointStore(db), _graphs(tmp_path), live=_Live(), quiet=True)
    assert d.live_enabled is True
    # Spec 0050: a live plan-decompose run's dag_check reads a real plan (here its inputs), or FAILs.
    plan = '{"title": "Ship it", "tasks": [{"key": "a", "title": "Do a", "acceptance": ["a works"]}]}'
    d.start({"graph": "plan-decompose-loop.json", "run_id": "live-1", "dry_run": False, "inputs": {"plan": plan}})
    d.start({"graph": "plan-decompose-loop.json", "run_id": "dry-1"})
    d.join(30)
    with CheckpointStore(db) as store:
        assert store.get_run("live-1").dry_run is False and store.get_run("dry-1").dry_run is True
        assert store.get_run("live-1").status == "PAUSED_ASK"
        store.answer_ask("live-1", "YES")
        store.answer_ask("dry-1", "YES")
    with pytest.raises(DispatchRefused) as caught:
        d.resume("live-1", {"dry_run": True})
    assert (caught.value.status, caught.value.message) == (409, "cannot resume a live run as a dry run")
    with pytest.raises(DispatchRefused) as caught:
        d.resume("dry-1", {"dry_run": False})
    assert (caught.value.status, caught.value.extra["reason"]) == (409, "dry_run_live_resume")
    d.resume("live-1", {})  # resumes as it started: live
    d.resume("dry-1", {})
    d.join(30)
    with CheckpointStore(db) as store:
        assert store.get_run("live-1").status == store.get_run("dry-1").status == "DELIVERED"
    with CheckpointStore(db) as store, pytest.raises(Exception, match="dry_run never changes"):
        store._db.execute("UPDATE runs SET dry_run = 1 WHERE run_id = 'live-1'")


def test_the_runner_refuses_a_dry_resume_of_a_live_run_too():
    from loop_engine.dispatch import dry_bindings

    data = starter("plan-decompose-loop")
    with CheckpointStore() as store:
        executors, artifacts = dry_bindings()
        assert run_graph(data, store, executors, artifacts, run_id="r", dry_run=False)["status"] == "PAUSED_ASK"
        store.answer_ask("r", "YES")
        with pytest.raises(ResumeError, match="started live; it resumes only as it started"):
            run_graph(data, store, executors, artifacts, run_id="r", resume=True, dry_run=True)
        # And the other way: a dry run is never continued live, since its row would make the next resume dry again.
        assert run_graph(data, store, executors, artifacts, run_id="d")["status"] == "PAUSED_ASK"
        store.answer_ask("d", "YES")
        with pytest.raises(ResumeError, match="started dry; it resumes only as it started"):
            run_graph(data, store, executors, artifacts, run_id="d", resume=True, dry_run=False)
        # Even a finished run is not answered in the other mode.
        receipt = run_graph(data, store, executors, artifacts, run_id="d", resume=True)
        assert receipt["status"] == "DELIVERED"
        with pytest.raises(ResumeError, match="resumes only as it started"):
            run_graph(data, store, executors, artifacts, run_id="d", resume=True, dry_run=False)


def test_dry_run_is_kept_on_postgres_and_a_step_settles_once(pg_db):
    from loop_engine.pg_checkpoint import PgCheckpointStore

    with PgCheckpointStore(pg_db) as store:
        store.create_run("live-pg", "g/v1", "a" * 64, {}, dry_run=False)
        store.create_run("dry-pg", "g/v1", "a" * 64, {})
        assert store.get_run("live-pg").dry_run is False and store.get_run("dry-pg").dry_run is True
        store.record_step("live-pg", 0, "w", 1, "crash", None, {}, "b" * 64)  # unsettled: a retry is a new row
        store.record_step("live-pg", 0, "w", 1, "ok", None, {}, "c" * 64)
        with pytest.raises(Exception):
            store.record_step("live-pg", 0, "w", 1, "ok", None, {}, "d" * 64)  # a second settled row: refused
    with psycopg.connect(pg_db, autocommit=True) as con, pytest.raises(psycopg.Error, match="dry_run"):
        con.execute("UPDATE loop.runs SET dry_run = TRUE WHERE run_id = 'live-pg'")


# --- P1: admission reserves, and an unpriced model never passes a dollar cap -----------------------------------------


def test_concurrent_admissions_reserve_and_cannot_burst_past_the_ceilings():
    gate = PolicyGate(SqliteUsageLedger(), clock)
    policy = PolicySpec("agent:a", frozenset({"m"}), rpm_limit=3, daily_tokens_limit=1_000_000)
    barrier, decisions = threading.Barrier(12), []

    def admit():
        barrier.wait()
        decisions.append(gate.admit_model(policy, "m", 10, reserve=True))

    threads = [threading.Thread(target=admit) for _ in range(12)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    admitted = [d for d in decisions if d.allowed]
    assert len(admitted) == 3 and gate.in_flight("agent:a") == (3, 30)
    assert {d.reason for d in decisions if not d.allowed} == {"rpm_exceeded"}
    for d in admitted:
        gate.release(d.reservation)
    assert gate.in_flight("agent:a") == (0, 0)
    tokens = PolicySpec("agent:b", frozenset({"m"}), rpm_limit=100, daily_tokens_limit=100)
    first = gate.admit_model(tokens, "m", 60, reserve=True)
    assert first.allowed and gate.admit_model(tokens, "m", 60, reserve=True).reason == "daily_tokens_exceeded"


def test_a_priced_call_with_no_reported_counts_still_spends_against_the_dollar_cap():
    # Codex review: an estimate is priced, so a provider that reports no counts cannot slip past a cost cap.
    with SqliteWorkbenchStore(clock=clock) as store:
        # $1 a million tokens: one call reserves its prompt (with spec 0044's injected context, about 300 tokens) and
        # 1,024 reply tokens (about $0.00133) and fits under $0.0016; its 4,000-character reply is priced as 1,000
        # tokens, so the next reservation no longer fits.
        _seed_chat(store, cost_limit="0.0016", prices=("1", "1"))
        ledger = SqliteUsageLedger()
        gate = PolicyGate(ledger, clock)
        quiet = lambda call: ProviderAnswer(200, json.dumps({"choices": [{"message": {"content": "x" * 4000}}]}).encode())
        first = run_workbench_chat({"agent_id": "a", "messages": [{"role": "user", "content": "hi"}]}, store, gate, quiet)
        assert first["tokens_estimated"] is True and Decimal(first["cost_usd"]) > 0
        with pytest.raises(ChatRefused) as caught:
            run_workbench_chat({"agent_id": "a", "messages": [{"role": "user", "content": "hi"}]}, store, gate, quiet)
        assert (caught.value.status, caught.value.code) == (429, "daily_cost_exceeded")


def test_concurrent_priced_calls_reserve_their_estimated_cost():
    # Codex review: in-flight calls hold their estimated dollars too, so two at once cannot pass the cap together.
    gate = PolicyGate(SqliteUsageLedger(), clock)
    capped = PolicySpec("agent:e", frozenset({"m"}), rpm_limit=10, daily_tokens_limit=10_000,
                        daily_cost_usd_limit=Decimal("1"))
    first = gate.admit_model(capped, "m", 10, reserve=True, estimated_cost=Decimal("0.6"))
    assert first.allowed and gate.in_flight_cost("agent:e") == Decimal("0.6")
    second = gate.admit_model(capped, "m", 10, reserve=True, estimated_cost=Decimal("0.6"))
    assert (second.allowed, second.reason, second.snapshot["in_flight_cost_usd"]) == (False, "daily_cost_exceeded", "0.6")
    gate.release(first.reservation)
    assert gate.admit_model(capped, "m", 10, reserve=True, estimated_cost=Decimal("0.6")).allowed
    assert gate.admit_model(capped, "m", estimated_cost=Decimal("-1")).reason == "policy_invalid"


def test_a_dollar_cap_refuses_an_unpriced_model():
    gate = PolicyGate(SqliteUsageLedger(), clock)
    capped = PolicySpec("agent:c", frozenset({"m"}), rpm_limit=5, daily_tokens_limit=100,
                        daily_cost_usd_limit=Decimal("1"))
    assert gate.admit_model(capped, "m", priced=False).reason == "cost_unpriced"
    assert gate.admit_model(capped, "m", priced=True).allowed
    uncapped = PolicySpec("agent:d", frozenset({"m"}), rpm_limit=5, daily_tokens_limit=100)
    assert gate.admit_model(uncapped, "m", priced=False).allowed
    assert estimate_tokens("") == 1 and estimate_tokens("x" * 40, "y" * 4) == 11


def _seed_chat(store, *, cost_limit=None, prices=(None, None)):
    store.upsert_provider({"provider_id": "local", "display_name": "Local", "kind": "openai_compatible",
                           "base_url": "http://127.0.0.1:9/v1"})
    store.upsert_model({"model_id": "m-1", "provider_id": "local", "display_name": "M",
                        "input_cost_per_mtok": prices[0], "output_cost_per_mtok": prices[1]})
    store.upsert_agent({"agent_id": "a", "display_name": "A", "primary_model": "m-1",
                        "daily_cost_usd_limit": cost_limit})


def test_a_chat_with_a_dollar_cap_and_an_unpriced_model_is_403_cost_unpriced():
    with SqliteWorkbenchStore(clock=clock) as store:
        _seed_chat(store, cost_limit="5")
        called = []
        with pytest.raises(ChatRefused) as caught:
            run_workbench_chat({"agent_id": "a", "messages": [{"role": "user", "content": "hi"}]}, store,
                               PolicyGate(SqliteUsageLedger(), clock), lambda c: called.append(c))
        assert (caught.value.status, caught.value.code, called) == (403, "cost_unpriced", [])


# --- P1: the workbench's change trail ----------------------------------------------------------------------------------


def test_every_workbench_change_is_recorded_with_its_actor_and_no_secret():
    with SqliteWorkbenchStore(clock=clock) as store:
        store.upsert_provider({"provider_id": "anthropic", "display_name": "A", "kind": "anthropic",
                               "base_url": "https://api.anthropic.com", "secret_ref": "openbao:c1/providers/a",
                               "key_hint": "••••7Q2f"}, mode="create", actor="web:jon")
        store.upsert_provider({"provider_id": "anthropic", "secret_ref": "env:ANTHROPIC_API_KEY", "key_hint": "…9Z"},
                              mode="update")
        store.upsert_model({"model_id": "m", "provider_id": "anthropic", "display_name": "M"}, actor="web:jon")
        store.set_model_enabled("m", False, actor="web:jon")
        store.upsert_agent({"agent_id": "a", "display_name": "A"}, mode="create", actor="web:jon")
        store.delete_agent("a", actor="web:jon")
        changes = store.list_changes()["changes"]
        assert [(c["entity_kind"], c["op"], c["actor"]) for c in reversed(changes)] == [
            ("provider", "created", "web:jon"), ("provider", "updated", "api"), ("model", "created", "web:jon"),
            ("model", "updated", "web:jon"), ("agent", "created", "web:jon"), ("agent", "deleted", "web:jon")]
        updated = changes[-2]
        assert updated["changed_fields"] == ["key_hint", "secret_ref"]
        assert "openbao:c1/providers/a -> env:ANTHROPIC_API_KEY" in updated["summary"]
        assert "7Q2f" not in json.dumps(changes) and "9Z" not in json.dumps(changes)
        assert store.list_changes(entity_kind="model", entity_id="m")["count"] == 2
        with pytest.raises(Exception, match="append-only"):
            store._db.execute("DELETE FROM workbench_changes")
        with pytest.raises(WorkbenchInvalid):
            store.delete_model("m", actor="has space")


def _call(port, method, path, body=None, headers=None):
    con = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
    data = None if body is None else json.dumps(body).encode()
    con.request(method, path, body=data, headers={**({"Content-Type": "application/json"} if data else {}),
                                                  **(headers or {})})
    res = con.getresponse()
    out = res.status, json.loads(res.read() or b"{}")
    con.close()
    return out


@contextlib.contextmanager
def _serve(tmp_path, dispatcher=None):
    db = str(tmp_path / "s.sqlite")
    CheckpointStore(db).close()
    server = make_server(lambda: CheckpointStore(db), port=0, quiet=True, dispatcher=dispatcher,
                         workbench_factory=lambda: SqliteWorkbenchStore(db), work_factory=lambda: SqliteWorkStore(db))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server.server_address[1], db
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.parametrize("change", [
    lambda s: s.upsert_agent({"agent_id": "b", "display_name": "B"}, mode="create"),
    lambda s: s.upsert_agent({"agent_id": "a", "display_name": "A2"}, mode="update"),
    lambda s: s.delete_agent("a"),
    lambda s: s.set_model_enabled("m", False),
])
def test_a_change_whose_trail_row_is_lost_is_rolled_back(change, monkeypatch):
    # Codex review: the change and its trail row commit together, or neither does.
    with SqliteWorkbenchStore(clock=clock) as store:
        store.upsert_provider({"provider_id": "p", "display_name": "P", "kind": "ollama", "base_url": "http://localhost:1"})
        store.upsert_model({"model_id": "m", "provider_id": "p", "display_name": "M"})
        store.upsert_agent({"agent_id": "a", "display_name": "A"}, mode="create")
        before = (store.list_agents(), store.list_models(), store.list_changes()["count"])

        def lost(*_a, **_k):
            raise WorkbenchInvalid("the trail refused the row")

        monkeypatch.setattr(store, "_record_change", lost)
        with pytest.raises(WorkbenchInvalid):
            change(store)
        monkeypatch.undo()
        assert (store.list_agents(), store.list_models(), store.list_changes()["count"]) == before


def test_a_change_and_its_trail_row_commit_together_on_postgres(pg_db, monkeypatch):
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    with PgWorkbenchStore(pg_db, clock=clock) as store:
        store.upsert_agent({"agent_id": "a", "display_name": "A"}, mode="create", actor="web:owner")
        monkeypatch.setattr(store, "_record_change", lambda *a, **k: (_ for _ in ()).throw(WorkbenchInvalid("lost")))
        with pytest.raises(WorkbenchInvalid):
            store.upsert_agent({"agent_id": "a", "display_name": "Changed"}, mode="update")
        monkeypatch.undo()
        assert store.get_agent("a")["display_name"] == "A" and store.list_changes()["count"] == 1


def test_the_api_records_the_actor_header_and_serves_the_change_trail(tmp_path):
    with _serve(tmp_path) as (port, _):
        agent = {"agent_id": "a", "display_name": "A"}
        assert _call(port, "POST", "/workbench/agents", agent, {"X-Central-Hub-Actor": "web:owner"})[0] == 201
        assert _call(port, "DELETE", "/workbench/agents/a")[0] == 200
        assert _call(port, "POST", "/workbench/agents", agent, {"X-Central-Hub-Actor": "bad actor"})[0] == 400
        status, body = _call(port, "GET", "/workbench/changes?kind=agent&limit=10")
        assert status == 200 and [(c["op"], c["actor"]) for c in body["changes"]] == [
            ("deleted", "api"), ("created", "web:owner")]
        assert _call(port, "GET", "/workbench/changes?kind=nope")[0] == 400
        assert _call(port, "GET", "/workbench/agents?x=1")[0] == 400


# --- P2: an honest probe -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("code, status", [(200, "connected"), (204, "connected"), (401, "auth_required"),
                                          (403, "auth_required"), (404, "not_connected"), (500, "degraded")])
def test_a_probe_never_calls_an_unauthenticated_404_connected(code, status):
    with SqliteWorkbenchStore(clock=clock) as store:
        store.upsert_provider({"provider_id": "o", "display_name": "O", "kind": "openai",
                               "base_url": "https://api.openai.com/v1"})
        assert probe_provider(store, "o", lambda url, local: code, iter([1.0, 1.1]).__next__)["status"] == status
        assert store.get_provider("o")["status"] == status


def test_an_old_sqlite_file_gains_auth_required_and_keeps_its_models(tmp_path):
    import sqlite3

    from loop_engine import workbench

    path = str(tmp_path / "old.sqlite")
    old = workbench.SQLITE_WORKBENCH_SCHEMA.replace("'connected', 'auth_required', 'not_connected'",
                                                    "'connected', 'not_connected'")
    con = sqlite3.connect(path)
    con.executescript(old.split("CREATE TABLE IF NOT EXISTS workbench_changes")[0])
    con.execute("INSERT INTO workbench_providers (provider_id, display_name, kind, base_url, secret_ref, key_hint,"
                " enabled, status, latency_ms, last_checked_at, created_at, updated_at)"
                " VALUES ('p', 'P', 'ollama', 'http://localhost:1', NULL, NULL, 1,"
                " 'unknown', NULL, NULL, '2026-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00')")
    con.execute("INSERT INTO workbench_models (model_id, provider_id, display_name, updated_at)"
                " VALUES ('m', 'p', 'M', '2026-01-01T00:00:00+00:00')")
    con.commit()
    con.close()
    with SqliteWorkbenchStore(path, clock=clock) as store:
        assert store.record_provider_probe("p", "auth_required", 5)["status"] == "auth_required"
        assert [m["model_id"] for m in store.list_models()] == ["m"]


# --- gated live dispatch ---------------------------------------------------------------------------------------------


class _Provider:
    """A fake OpenAI-compatible provider: a worker gets prose, a judge a PASS naming the sha256 it was given."""

    def __init__(self):
        self.calls = []

    def __call__(self, call):
        self.calls.append(call)
        payload = json.loads(call.body)
        brief = json.loads(payload["messages"][-1]["content"])
        if "reviewed_diff_sha256" in brief:
            reply = json.dumps({"verdict": "PASS", "judge": brief["criteria"], "findings": [],
                                "reviewed_diff_sha256": brief["reviewed_diff_sha256"], "feedback_for_builder": ""})
            usage = {"prompt_tokens": 20, "completion_tokens": 5}
        else:
            reply, usage = f"notes for {brief['node']}", {}
        body = {"choices": [{"message": {"content": reply}, "finish_reason": "stop"}], "usage": usage}
        return ProviderAnswer(200, json.dumps(body).encode())


def _seed_agents(store, agents):
    store.upsert_provider({"provider_id": "gw", "display_name": "GW", "kind": "openai_compatible",
                           "base_url": "http://127.0.0.1:9/v1"})
    store.upsert_model({"model_id": "m-live", "provider_id": "gw", "display_name": "M",
                        "input_cost_per_mtok": "1", "output_cost_per_mtok": "2"})
    for agent_id in agents:
        store.upsert_agent({"agent_id": agent_id, "display_name": agent_id.title(), "primary_model": "m-live"})


def test_a_live_run_goes_through_each_agents_workbench_gate_and_ledger(tmp_path):
    db = str(tmp_path / "live.sqlite")
    CheckpointStore(db).close()
    with SqliteWorkbenchStore(db, clock=clock) as store:
        _seed_agents(store, ["researcher", "reviewer", "synthesizer"])
    provider = _Provider()
    gate = PolicyGate(SqliteUsageLedger(db))
    # Spec 0044: contradiction_check is the engine's (graph_analyze over the runtime facts), so it reads a facts store.
    live = WorkbenchLive(lambda: SqliteWorkbenchStore(db), lambda: CheckpointStore(db), gate, provider,
                         facts_factory=lambda: SqliteRuntimeFactsStore(db))
    d = Dispatcher(lambda: CheckpointStore(db), _graphs(tmp_path), live=live, quiet=True)
    d.start({"graph": "research-synthesize-loop.json", "run_id": "live-r", "dry_run": False})
    d.join(30)
    with CheckpointStore(db) as checkpoints:
        run = checkpoints.get_run("live-r")
        assert (run.status, run.dry_run) == ("DELIVERED", False)
        steps = {s.node_id: s for s in checkpoints.steps("live-r")}
    assert steps["gather"].output["agent"] == "researcher" and steps["gather"].output["tokens_estimated"] is True
    assert steps["fidelity_check"].verdict == "PASS" and steps["fidelity_check"].output["agent"] == "reviewer"
    assert steps["contradiction_check"].output["engine"] == "contradictions"  # decided by the engine: no model call
    assert len(provider.calls) == 4 and all(c.local for c in provider.calls)
    with SqliteUsageLedger(db) as ledger:
        rows = ledger._db.execute("SELECT principal, run_id, cost_usd FROM usage_ledger ORDER BY usage_id").fetchall()
    assert {r[1] for r in rows} == {"live-r"} and len(rows) == 4
    assert {r[0] for r in rows} == {"agent:researcher", "agent:reviewer", "agent:synthesizer"}
    assert gate.in_flight("agent:reviewer") == (0, 0)


def test_live_dispatch_refuses_a_graph_without_agents_and_is_off_by_default(tmp_path):
    db = str(tmp_path / "x.sqlite")
    CheckpointStore(db).close()
    with SqliteWorkbenchStore(db) as store:
        assert check_live_graph(starter("pr-review-loop"), store)  # its agents (spec 0044) are not in this workbench
        assert any("no workbench agent 'researcher'" in e for e in check_live_graph(starter("research-synthesize-loop"), store))
    live = WorkbenchLive(lambda: SqliteWorkbenchStore(db), lambda: CheckpointStore(db), PolicyGate(SqliteUsageLedger()))
    d = Dispatcher(lambda: CheckpointStore(db), _graphs(tmp_path), live=live, quiet=True)
    with pytest.raises(DispatchRefused) as caught:
        d.start({"graph": "pr-review-loop.json", "dry_run": False})
    assert caught.value.status == 422 and caught.value.extra["errors"]
    off = Dispatcher(lambda: CheckpointStore(db), _graphs(tmp_path), quiet=True)
    with pytest.raises(DispatchRefused) as caught:
        off.start({"graph": "research-synthesize-loop.json", "dry_run": False})
    assert caught.value.status == 403
    with _serve(tmp_path, off) as (port, _):
        assert _call(port, "GET", "/healthz") == (200, {"status": "ok", "live_enabled": False})
        assert _call(port, "GET", "/graphs")[1]["live_enabled"] is False
    with _serve(tmp_path, d) as (port, _):
        assert _call(port, "GET", "/healthz")[1]["live_enabled"] is True
        assert _call(port, "GET", "/graphs")[1]["live_enabled"] is True


def test_a_resumed_live_run_reviews_the_same_reply_again():
    artifact = ReplyArtifact("the reply")
    assert artifact.snapshot().sha256 == ReplyArtifact("the reply").snapshot().sha256
    assert artifact.snapshot().paths == ()


def test_a_worker_or_judge_may_name_an_agent_and_nothing_else_may():
    data = starter("research-synthesize-loop")
    assert validate_graph(data) == []
    data["nodes"][0]["agent"] = "Not A Slug"
    assert any("/nodes/0/agent" in where for where, _ in check_schema(data))
    script = starter("plan-decompose-loop")
    next(n for n in script["nodes"] if n["kind"] == "script")["agent"] = "planner"
    assert any(e.code == "V01" for e in validate_graph(script))


# --- the bundled graphs -----------------------------------------------------------------------------------------------


def test_there_are_nineteen_graphs_all_valid_and_spec_0040s_three_dry_run_to_their_end():
    from loop_engine.dispatch import dry_bindings

    assert len(GRAPHS) == 19 and all(validate_graph(starter(p.stem)) == [] for p in GRAPHS)  # nine, 0047's three, 0048's four, 0057's three
    for name, asks in (("research-synthesize-loop", 0), ("plan-decompose-loop", 1), ("infra-change-loop", 1)):
        data = starter(name)
        with CheckpointStore() as store:
            executors, artifacts = dry_bindings()
            receipt = run_graph(data, store, executors, artifacts, run_id="d")
            for _ in range(asks):
                assert receipt["status"] == "PAUSED_ASK"
                store.answer_ask("d", "YES")
                receipt = run_graph(data, store, executors, artifacts, run_id="d", resume=True)
            assert receipt["status"] == "DELIVERED", name
    assert (SERVICE / "graphs" / "infra-change-loop.json").is_file()


# --- fault localization and the recovery frontier ----------------------------------------------------------------------


def _step(seq, node, status="ok", verdict=None, index=None):
    return {"seq": seq, "step_index": seq if index is None else index, "node_id": node, "status": status,
            "verdict": verdict}


def test_a_failed_gate_is_localized_and_reworked_at_its_worker_keeping_trusted_work():
    graph = starter("research-synthesize-loop")
    steps = [_step(1, "gather"), _step(2, "coverage_check", verdict="PASS"), _step(3, "contradiction_check",
             verdict="PASS"), _step(4, "cross_check", verdict="PASS"), _step(5, "synthesize"),
             _step(6, "fidelity_check", verdict="FAIL")]
    found = diagnose("FAILED", steps, [], "synthesize", graph)["fault_localization"]
    assert found["first_deviation_node"] == "fidelity_check"
    assert (found["recovery_frontier_node"], found["recovery_action"]) == ("synthesize", "rework")
    assert found["trusted_nodes"] == ["gather", "coverage_check", "contradiction_check", "cross_check"]
    assert set(found["affected_nodes"]) >= {"fidelity_check", "synthesize", "owner_decides", "deliver_synthesis"}
    assert "gather" not in found["affected_nodes"] and found["basis"] == "graph"


def test_a_crashed_panel_judge_is_retried_at_its_panel_and_a_recovered_fail_is_not_blamed():
    graph = starter("research-synthesize-loop")
    steps = [_step(1, "gather"), _step(2, "coverage_check", verdict="FAIL"), _step(3, "contradiction_check",
             verdict="PASS"), _step(4, "cross_check", verdict="FAIL"), _step(5, "gather"),
             _step(6, "coverage_check", verdict="PASS"), _step(7, "contradiction_check", "crash", "BLOCKED"),
             _step(8, "cross_check", verdict="BLOCKED")]
    found = diagnose("PAUSED_ASK", steps, [{"kind": "ask", "step_index": 9}], "owner_decides", graph)
    loc = found["fault_localization"]
    assert loc["first_deviation_node"] == "contradiction_check" and loc["first_deviation"]["panel"] == "cross_check"
    assert (loc["recovery_frontier_node"], loc["recovery_action"]) == ("cross_check", "retry")


def test_stall_and_the_quiet_cases():
    stalled = [_step(i, "judge", verdict="FAIL") for i in range(1, 5)]
    stall = diagnose("RUNNING", stalled, [], None, None)["stall"]
    assert (stall["state"], stall["stalled"], stall["idle_steps"], stall["active"]) == (
        "stalled_unacknowledged", True, 4, True)
    asked = diagnose("PAUSED_ASK", stalled, [{"kind": "ask", "step_index": 4}], None, None)["stall"]
    assert asked["state"] == "stalled_already_escalated"
    assert diagnose("DELIVERED", [_step(1, "w")], [], None, None)["fault_localization"]["first_deviation_node"] is None
    empty = diagnose("RUNNING", [], [], None, None)
    assert empty["stall"]["state"] == "moving" and empty["fault_localization"]["summary"] == "no step has run yet"
    no_graph = diagnose("FAILED", [_step(1, "w"), _step(2, "w2", "crash")], [], "w2", None)["fault_localization"]
    assert (no_graph["basis"], no_graph["recovery_frontier_node"], no_graph["affected_nodes"]) == ("steps", "w2", ["w2"])


def test_get_run_answers_its_diagnostics(tmp_path):
    db = str(tmp_path / "s.sqlite")
    CheckpointStore(db).close()
    d = Dispatcher(lambda: CheckpointStore(db), _graphs(tmp_path), quiet=True)
    d.start({"graph": "infra-change-loop.json", "run_id": "infra-1"})
    d.join(30)
    with _serve(tmp_path, d) as (port, _):
        status, body = _call(port, "GET", "/runs/infra-1")
    assert status == 200 and body["run"]["dry_run"] is True
    assert body["diagnostics"]["fault_localization"]["basis"] == "graph"
    assert body["diagnostics"]["stall"]["state"] == "moving"


# --- the task board's dependency graph --------------------------------------------------------------------------------


def test_dependencies_derive_blocked_by_and_dag_ready_and_refuse_a_cycle():
    with SqliteWorkStore(clock=clock) as store:
        for task_id in ("a", "b"):
            store.create_task({"id": task_id, "title": task_id.upper()})
        c = store.create_task({"id": "c", "title": "C", "depends_on": ["a", "b", "a"]})["task"]
        assert (c["depends_on"], c["blocked_by"], c["dag_ready"]) == (["a", "b"], ["a", "b"], False)
        store.update_task("a", {"expected_version": 1, "status": "done"})
        c = store.get_task("c")
        assert (c["blocked_by"], c["dag_ready"]) == (["b"], False)
        with pytest.raises(WorkbenchInvalid, match="dependency_cycle"):
            store.update_task("a", {"expected_version": 2, "depends_on": ["c"]})
        with pytest.raises(WorkbenchInvalid, match="dependency_cycle"):
            store.update_task("b", {"expected_version": 1, "depends_on": ["b"]})
        with pytest.raises(WorkbenchInvalid, match="names no task"):
            store.create_task({"title": "D", "depends_on": ["ghost"]})
        with pytest.raises(WorkbenchInvalid, match="at most 20"):
            store.create_task({"title": "E", "depends_on": [f"t{i}" for i in range(21)]})
        store.update_task("b", {"expected_version": 1, "status": "done"})
        listed = {t["id"]: t for t in store.list_tasks()["tasks"]}
        assert (listed["c"]["blocked_by"], listed["c"]["dag_ready"], listed["a"]["dag_ready"]) == ([], True, False)
        detail = store.task_detail("c")
        assert detail["task"]["dag_ready"] is True and detail["events"][0]["kind"] == "created"
    assert find_cycle("x", ["y"], {"y": ["z"], "z": ["x"]}) and not find_cycle("x", ["y"], {"y": ["z"]})


def test_the_api_answers_dependency_cycle_400(tmp_path):
    with _serve(tmp_path) as (port, _):
        assert _call(port, "POST", "/workbench/tasks", {"id": "a", "title": "A"})[0] == 201
        assert _call(port, "POST", "/workbench/tasks", {"id": "b", "title": "B", "depends_on": ["a"]})[0] == 201
        status, body = _call(port, "PATCH", "/workbench/tasks/a", {"expected_version": 1, "depends_on": ["b"]})
        assert status == 400 and body["error"].startswith("dependency_cycle")
        status, body = _call(port, "GET", "/workbench/tasks")
        assert {t["id"]: t["blocked_by"] for t in body["tasks"]} == {"a": [], "b": ["a"]}


def test_two_dependency_changes_at_once_cannot_close_a_cycle_on_postgres(pg_db):
    # Codex review: every dependency check of the board is serialized, so the second change reads the first's edges.
    from loop_engine.pg_checkpoint import PgWorkStore

    for round_ in range(5):
        a, b = f"a{round_}", f"b{round_}"
        with PgWorkStore(pg_db, clock=clock) as store:
            store.create_task({"id": a, "title": "A"})
            store.create_task({"id": b, "title": "B"})
        barrier, outcomes = threading.Barrier(2), []

        def link(task, other):
            with PgWorkStore(pg_db, clock=clock) as store:
                barrier.wait()
                try:
                    store.update_task(task, {"expected_version": 1, "depends_on": [other]})
                    outcomes.append("ok")
                except WorkbenchInvalid as exc:
                    outcomes.append(str(exc).split(":")[0])

        threads = [threading.Thread(target=link, args=(a, b)), threading.Thread(target=link, args=(b, a))]
        for t in threads:
            t.start()
        for t in threads:
            t.join(30)
        assert sorted(outcomes) == ["dependency_cycle", "ok"], outcomes
        with PgWorkStore(pg_db, clock=clock) as store:
            edges = {t["id"]: t["depends_on"] for t in store.list_tasks()["tasks"]}
        assert not (edges[a] == [b] and edges[b] == [a])


def test_dependencies_on_postgres(pg_db):
    from loop_engine.pg_checkpoint import PgWorkStore

    with PgWorkStore(pg_db, clock=clock) as store:
        store.create_task({"id": "a", "title": "A"})
        b = store.create_task({"id": "b", "title": "B", "depends_on": ["a"]})["task"]
        assert (b["depends_on"], b["blocked_by"], b["dag_ready"]) == (["a"], ["a"], False)
        with pytest.raises(WorkbenchInvalid, match="dependency_cycle"):
            store.update_task("a", {"expected_version": 1, "depends_on": ["b"]})
    with psycopg.connect(pg_db, autocommit=True) as con, pytest.raises(psycopg.errors.CheckViolation):
        con.execute("UPDATE loop.work_tasks SET depends_on = %s::jsonb WHERE id = 'a'",
                    (json.dumps([f"t{i}" for i in range(21)]),))
