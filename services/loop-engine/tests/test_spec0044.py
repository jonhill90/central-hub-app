"""Spec 0044: run leases (Audit #11), the subscription meta-harness's pull queue and worker, an acpx_harness provider
with no key, the context injected into every prompt, and the live graphs' engine judges and agents. On SQLite and
PostgreSQL 16 (conftest's `pg_server`) where a test takes a store; the end-to-end proof runs a real `serve`, a real
worker and a stub acpx on loopback.
"""

import argparse
import contextlib
import datetime
import http.client
import json
import os
import signal
import subprocess
import sys
import threading
import time

import psycopg
import pytest
from psycopg import sql
from test_workbench_chat import ENV, REPLIES, Recorder, seed

from conftest import GRAPHS, SERVICE, starter

from loop_engine import api, chat_threads, harness_dispatch
from loop_engine.checkpoint import CheckpointStore, LeaseHeld, RunNotOpen
from loop_engine.context_builder import CONTEXT_MAX, build_context, pick_facts
from loop_engine.dispatch import Dispatcher
from loop_engine.harness_worker import (HarnessWorker, HubClient, WorkerError, add_arguments, check_hub_url, command_for,
                                        read_token)
from loop_engine.policy_gate import PolicyGate, SqliteUsageLedger
from loop_engine.providers import NodeRequest, NodeResult, StaticArtifact
from loop_engine.runner import Executors
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.secret_resolver import describe_provider_secret_status
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid, WorkbenchNotFound
from loop_engine.workbench_chat import ChatRefused, WorkbenchChat, run_workbench_chat
from loop_engine.workbench_live import WorkbenchLive, check_live_graph, engine_judge

TOKEN = "spec44-" + "t" * 24 + "-not-a-real-token"
WORKER_TOKEN = "spec44-" + "w" * 24 + "-worker-only"
T0 = datetime.datetime(2026, 12, 6, 12, 0, tzinfo=datetime.timezone.utc)
HARNESS_PROVIDER = {"provider_id": "claude-max-acpx", "display_name": "Claude Max (acpx)", "kind": "acpx_harness",
                    "base_url": "acpx://claude-acpx"}
CODEX_PROVIDER = {"provider_id": "codex-plus-acpx", "display_name": "Codex Plus (acpx)", "kind": "acpx_harness",
                  "base_url": "acpx://codex-acpx"}


class Clock:
    """A clock the test moves on."""

    def __init__(self, at=T0):
        self.at = at

    def __call__(self):
        return self.at

    def iso(self):
        return self.at.isoformat(timespec="microseconds")

    def tick(self, seconds):
        self.at += datetime.timedelta(seconds=seconds)


def pg(dsn: str, statement: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(statement, params or None)
        return cur.fetchall() if cur.description else []


@pytest.fixture(params=["sqlite", "pg"])
def stores(request, tmp_path):
    """Factories on one database: (checkpoints(clock), workbench(clock), facts, usage ledger, kind)."""
    if request.param == "sqlite":
        path = str(tmp_path / "s44.sqlite")
        CheckpointStore(path).close()
        return (lambda clock=None: CheckpointStore(path, **({"clock": clock} if clock else {})),
                lambda clock=None: SqliteWorkbenchStore(path, **({"clock": clock} if clock else {})),
                lambda: SqliteRuntimeFactsStore(path), lambda: SqliteUsageLedger(path), "sqlite")
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgRuntimeFactsStore, PgUsageLedger, PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    return (lambda clock=None: PgCheckpointStore(dsn, **({"clock": clock} if clock else {})),
            lambda clock=None: PgWorkbenchStore(dsn, **({"clock": clock} if clock else {})),
            lambda: PgRuntimeFactsStore(dsn), lambda: PgUsageLedger(dsn), dsn)


def seed_harness(store, agent_id="builder-core", provider=HARNESS_PROVIDER, **agent):
    if store.get_provider(provider["provider_id"]) is None:
        store.upsert_provider(provider, mode="create")
        store.upsert_model({"model_id": f"{provider['provider_id']}/default", "provider_id": provider["provider_id"],
                            "display_name": "Default"}, mode="create")
    fields = {"agent_id": agent_id, "display_name": agent_id.replace("-", " ").title(), "role": "Builds specs",
              "skills": ["adopt-or-build", "not-in-the-catalog"], "primary_model": f"{provider['provider_id']}/default",
              **agent}
    return store.upsert_agent(fields, mode="create")


def fact(store, subject, predicate, obj, grade="measured_live", kind="probe"):
    return store.assert_fact({"subject": subject, "predicate": predicate, "object": obj, "trust_grade": grade,
                              "evidence_kind": kind, "evidence_ref": f"{kind}:test", "evidence_text": f"{subject} {obj}"})


def register(store, worker_id="agent-box-1", harnesses=("claude-acpx", "codex-acpx"), **extra):
    return harness_dispatch.register_worker(store, {"worker_id": worker_id, "harnesses": list(harnesses),
                                                    "host_label": "agent-box", **extra})


def usage_rows(store):
    return store._rows("SELECT principal, run_id, model, tokens_in, tokens_out, cost_usd FROM usage_ledger"
                       " ORDER BY usage_id", ())


# --- the schema ----------------------------------------------------------------------------------------------------------


def test_migrating_a_spec_0043_database_adds_leases_and_the_harness_queue_keeps_every_row_and_runs_twice(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, (SERVICE / "tests" / "loop_schema_before_0044.sql").read_text(encoding="utf-8"))
        pg(dsn, "INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, created_at, updated_at)"
                " VALUES ('old-1', 'g/v1', %s, '{}', 'RUNNING', now(), now())", "a" * 64)
        pg(dsn, "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url)"
                " VALUES ('o', 'O', 'ollama', 'http://localhost:11434')")
        assert pg(dsn, "SELECT to_regclass('loop.harness_jobs') IS NULL") == [(True,)]
        for _ in range(2):
            pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
        assert pg(dsn, "SELECT run_id, lease_owner, lease_expires_at, heartbeat_at FROM loop.runs") == [
            ("old-1", None, None, None)]
        assert pg(dsn, "SELECT count(*) FROM loop.workbench_providers") == [(1,)]
        from loop_engine.pg_checkpoint import PgCheckpointStore, PgWorkbenchStore

        with PgCheckpointStore(dsn) as store:
            assert store.lease_of("old-1")["state"] == "none" and store.expired_leases() == []
        with PgWorkbenchStore(dsn) as store:
            seed_harness(store)
            assert register(store)["state"] == "online"
    finally:
        pg_server.drop_db(name)


def test_postgres_refuses_a_harness_row_or_keyed_harness_provider_written_around_the_store(pg_db):
    job = ("INSERT INTO loop.harness_jobs (job_id, job_kind, harness, agent_id, status, prompt_text, claimed_by,"
           " completed_at) VALUES (%s, %s, %s, 'a', %s, 'p', %s, %s)")
    pg(pg_db, job, "hj-0000aaaa", "chat", "claude-acpx", "queued", None, None)
    for args in (("bad", "chat", "claude-acpx", "queued", None, None),  # the id's shape
                 ("hj-0000bbbb", "tool", "claude-acpx", "queued", None, None),  # the kind
                 ("hj-0000cccc", "chat", "gpt-acpx", "queued", None, None),  # a harness it does not know
                 ("hj-0000dddd", "chat", "claude-acpx", "claimed", None, None),  # claimed by no worker
                 ("hj-0000eeee", "chat", "claude-acpx", "completed", "w", None)):  # ended with no time
        with pytest.raises(psycopg.Error):
            pg(pg_db, job, *args)
    with pytest.raises(psycopg.Error):  # a worker's host label is a label, never an address
        pg(pg_db, "INSERT INTO loop.harness_workers (worker_id, display_name, host_label) VALUES ('w', 'W', '192.0.2.1')")
    provider = ("INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
                " VALUES (%s, 'P', %s, %s, %s)")
    pg(pg_db, provider, "ok-acpx", "acpx_harness", "acpx://codex-acpx", None)
    for args in (("k1", "acpx_harness", "acpx://claude-acpx", "env:ANTHROPIC_API_KEY"),
                 ("k2", "acpx_harness", "acpx://other", None), ("k3", "ollama", "acpx://claude-acpx", None)):
        with pytest.raises(psycopg.Error):
            pg(pg_db, provider, *args)


def test_the_grants_give_facts_loader_the_queue_without_delete_and_facts_reader_only_the_workers(pg_server):
    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    password = "role-" + "q" * 20
    try:
        with pg_server.admin() as con:
            for role in ("facts_reader", "facts_loader"):
                if not con.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", (role,)).fetchone():
                    con.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD {}").format(
                        sql.Identifier(role), sql.Literal(password)))
        pg(dsn, (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))

        def rights(role, table):
            return pg(dsn, "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) FROM"
                           " information_schema.role_table_grants WHERE grantee = %s AND table_schema = 'loop'"
                           " AND table_name = %s", role, table)[0][0]

        assert rights("facts_loader", "harness_workers") == "INSERT,SELECT,UPDATE"
        assert rights("facts_loader", "harness_jobs") == "INSERT,SELECT,UPDATE"
        assert rights("facts_reader", "harness_workers") == "SELECT"
        assert rights("facts_reader", "harness_jobs") is None  # a job's prompt may be an admin's chat
    finally:
        pg_server.drop_db(name)


def test_sqlite_an_old_file_gains_acpx_harness_and_the_queue_and_keeps_its_providers(tmp_path):
    import sqlite3

    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        store.upsert_provider({"provider_id": "o", "display_name": "O", "kind": "ollama",
                               "base_url": "http://localhost:11434"})
    con = sqlite3.connect(path)  # make the file as spec 0043 left it: the old kind CHECK, no queue
    old = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_providers'").fetchone()[0]
    con.executescript("PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = ON;"
                      " DROP TABLE harness_jobs; DROP TABLE harness_workers;"
                      "ALTER TABLE workbench_providers RENAME TO p_old;"
                      + old.replace(", 'acpx_harness'", "") + "; INSERT INTO workbench_providers SELECT * FROM p_old;"
                      "DROP TABLE p_old;")
    con.close()
    with SqliteWorkbenchStore(path) as store:
        assert [p["provider_id"] for p in store.list_providers()] == ["o"]
        assert seed_harness(store)["primary_model"] == "claude-max-acpx/default"
        assert register(store)["harnesses"] == ["claude-acpx", "codex-acpx"]


# --- the run's lease (Audit #11) -----------------------------------------------------------------------------------------


def test_a_lease_is_taken_renewed_held_against_another_owner_released_and_ended(stores):
    checkpoints, *_ = stores
    clock = Clock()
    with checkpoints(clock.iso) as store:
        store.create_run("r-1", "g/v1", "a" * 64, {})
        assert store.lease_of("r-1")["state"] == "none"
        lease = store.take_lease("r-1", "serve-aaaa", 30)
        assert (lease["owner"], lease["state"]) == ("serve-aaaa", "active")
        clock.tick(20)
        renewed = store.take_lease("r-1", "serve-aaaa", 30)
        assert renewed["expires_at"] > lease["expires_at"] and renewed["heartbeat_at"] > lease["heartbeat_at"]
        with pytest.raises(LeaseHeld):
            store.take_lease("r-1", "serve-bbbb", 30)
        clock.tick(31)
        assert store.lease_of("r-1")["state"] == "expired" and store.expired_leases() == ["r-1"]
        assert store.release_lease("r-1", "serve-bbbb") is False
        assert store.release_lease("r-1", "serve-aaaa") is True
        assert store.lease_of("r-1")["state"] == "released" and store.expired_leases() == []
        store.set_run_status("r-1", "DELIVERED", "done", {"ok": True}, "b" * 64)
        assert store.lease_of("r-1")["state"] == "ended"
        with pytest.raises(RunNotOpen):
            store.take_lease("r-1", "serve-aaaa", 30)
        with pytest.raises(Exception):
            store.take_lease("r-1", "bad owner!", 30)


def test_an_expired_lease_is_reclaimed_before_dispatch_and_a_run_whose_controller_holds_it_never_is(stores, tmp_path):
    checkpoints, *_ = stores
    clock = Clock()
    with checkpoints(clock.iso) as store:
        for run_id in ("crashed", "alive", "fresh"):
            store.create_run(run_id, "g/v1", "a" * 64, {})
        store.take_lease("crashed", "serve-dead", 10)
        store.take_lease("alive", "serve-other", 10)
        store.take_lease("fresh", "serve-other", 600)
    clock.tick(60)
    holder = checkpoints(clock.iso)
    holder.lock_run("alive")  # another controller still holds this one (a no-op on SQLite, which has one controller)
    try:
        d = Dispatcher(lambda: checkpoints(clock.iso), SERVICE / "graphs", quiet=True)
        freed = d.reclaim_expired_leases()
        sqlite = stores[4] == "sqlite"
        assert freed == (["alive", "crashed"] if sqlite else ["crashed"])
        with checkpoints(clock.iso) as store:
            assert store.get_run("crashed").status == "FAILED"
            assert store.get_run("fresh").status == "RUNNING"
            event = [e for e in store.events("crashed") if e["kind"] == "reclaim_freed"][0]
            assert event["body"] == {"reason": "lease_expired", "source": "lease", "lease_owner": "serve-dead"}
            if not sqlite:
                assert store.get_run("alive").status == "RUNNING"
    finally:
        holder.unlock_run("alive")
        holder.close()
    # A dry start reclaims first, too: once the holder let go, the last expired run is freed.
    d.start({"graph": "pr-review-loop.json", "run_id": "next"})
    d.join(30)
    with checkpoints(clock.iso) as store:
        assert store.get_run("alive").status == "FAILED"
        lease = store.lease_of("next")
        assert lease["owner"] == d.lease_owner and lease["state"] == "ended"


class _Slow:
    """A dry executor whose worker waits for a gate, so a run stays RUNNING while its lease is watched."""

    def __init__(self):
        self.gate = threading.Event()

    def execute(self, request):
        if request.kind == "worker":
            self.gate.wait(20)
            return NodeResult("ok", None, {"summary": "done"})
        return NodeResult("ok", "PASS", {"verdict": "PASS", "reviewed_diff_sha256": request.reviewed_diff_sha256})


def test_the_dispatcher_heartbeats_its_runs_lease_while_it_goes_and_lets_a_paused_run_go(tmp_path):
    db = str(tmp_path / "beat.sqlite")
    CheckpointStore(db).close()
    slow = _Slow()
    d = Dispatcher(lambda: CheckpointStore(db), SERVICE / "graphs", quiet=True, lease_ttl=1,
                   live=lambda: (Executors(slow, slow, slow), StaticArtifact(())))
    d.start({"graph": "pr-review-loop.json", "run_id": "beating", "dry_run": False})
    with CheckpointStore(db) as store:
        first = store.lease_of("beating")
        assert first["state"] == "active" and first["owner"] == d.lease_owner
        deadline = time.monotonic() + 5
        while store.lease_of("beating")["heartbeat_at"] == first["heartbeat_at"] and time.monotonic() < deadline:
            time.sleep(0.1)
        assert store.lease_of("beating")["heartbeat_at"] > first["heartbeat_at"]  # renewed by the heartbeat thread
        assert d.reclaim_expired_leases() == []  # its own run is never reclaimed
    slow.gate.set()
    d.join(30)
    with CheckpointStore(db) as store:
        run = store.get_run("beating")
        assert run.status in ("PAUSED_ASK", "DELIVERED", "ABORTED")
        assert store.lease_of("beating")["state"] in ("released", "ended")


def test_post_runs_heartbeat_takes_renews_and_refuses_and_get_run_answers_the_lease(tmp_path):
    db = str(tmp_path / "hb.sqlite")
    with CheckpointStore(db) as store:
        store.create_run("r-hb", "g/v1", "a" * 64, {})
        store.create_run("r-done", "g/v1", "a" * 64, {})
        store.set_run_status("r-done", "ABORTED", "x", {"x": 1}, "c" * 64)
    server = api.make_server(lambda: CheckpointStore(db), "127.0.0.1", 0, TOKEN, quiet=True)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    call = _client(server.server_address[1], TOKEN)
    try:
        status, body = call("POST", "/runs/r-hb/heartbeat", {"lease_owner": "ext-controller", "ttl_seconds": 60})
        assert status == 200 and body["lease"]["owner"] == "ext-controller" and body["lease"]["state"] == "active"
        assert call("POST", "/runs/r-hb/heartbeat", {"lease_owner": "ext-controller"})[0] == 200
        assert call("POST", "/runs/r-hb/heartbeat", {"lease_owner": "someone-else"}) == (
            409, {"error": "another controller holds the run's lease", "reason": "lease_held"})
        assert call("POST", "/runs/r-done/heartbeat", {"lease_owner": "ext-controller"})[1]["reason"] == "run_not_open"
        assert call("POST", "/runs/nope/heartbeat", {"lease_owner": "ext-controller"})[0] == 404
        for bad in ({}, {"lease_owner": "a b"}, {"lease_owner": "x", "ttl_seconds": 0}, {"lease_owner": "x", "y": 1}):
            assert call("POST", "/runs/r-hb/heartbeat", bad)[0] == 400
        detail = call("GET", "/runs/r-hb")[1]
        assert detail["run"]["lease"]["owner"] == "ext-controller" and detail["run"]["lease"]["state"] == "active"
        assert call("POST", "/runs/r-hb/heartbeat", {"lease_owner": "ext-controller"}, token=None)[0] == 401
    finally:
        server.shutdown()
        server.server_close()


# --- the queue -----------------------------------------------------------------------------------------------------------


def test_workers_register_heartbeat_go_stale_and_offline(stores):
    _, workbench, *_ = stores
    clock = Clock()
    with workbench(clock) as store:
        worker = register(store, display_name="Agent box 1")
        assert (worker["state"], worker["host_label"], worker["heartbeat_age_seconds"]) == ("online", "agent-box", 0)
        clock.tick(harness_dispatch.STALE_AFTER + 1)
        listed = harness_dispatch.list_workers(store)
        assert listed["workers"][0]["state"] == "stale" and listed["online"] == 0
        assert harness_dispatch.online_workers(store, "claude-acpx") == 0
        register(store)
        assert harness_dispatch.online_workers(store, "claude-acpx") == 1
        assert harness_dispatch.online_workers(store, "gemini-acpx") == 0
        assert register(store, status="offline")["state"] == "offline"
        assert harness_dispatch.online_workers(store, "claude-acpx") == 0
        for bad in ({"worker_id": "Bad Id", "harnesses": ["claude-acpx"]},
                    {"worker_id": "w", "harnesses": ["gpt-acpx"]}, {"worker_id": "w", "harnesses": []},
                    {"worker_id": "w", "harnesses": ["claude-acpx"], "host_label": "192.0.2.1"},
                    {"worker_id": "w", "harnesses": ["claude-acpx"], "extra": 1}):
            with pytest.raises(WorkbenchInvalid):
                harness_dispatch.register_worker(store, bad)


def test_a_job_is_claimed_once_even_when_many_workers_poll_at_once(stores):
    _, workbench, *_ = stores
    with workbench() as store:
        seed_harness(store)
        for n in range(6):
            register(store, f"w-{n}")
        jobs = {harness_dispatch.enqueue_job(store, job_kind="chat", harness="claude-acpx", agent_id="builder-core",
                                             prompt_text=f"prompt {i}", context={})["job_id"] for i in range(4)}
    claimed, errors, start = [], [], threading.Barrier(6)

    def worker(n):
        try:
            with workbench() as own:
                start.wait(10)
                while (job := harness_dispatch.poll(own, {"worker_id": f"w-{n}"})) is not None:
                    claimed.append((job["job_id"], f"w-{n}"))
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(n,)) for n in range(6)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert errors == []
    assert sorted(j for j, _ in claimed) == sorted(jobs)  # every job once, none twice
    with workbench() as store:
        rows = store._rows("SELECT job_id, status, claimed_by FROM harness_jobs", ())
        assert {r["job_id"]: r["claimed_by"] for r in rows} == dict(claimed)
        assert {r["status"] for r in rows} == {"claimed"}


def test_a_job_whose_lease_ran_out_is_claimed_again_and_its_first_worker_is_refused(stores):
    _, workbench, *_ = stores
    clock = Clock()
    with workbench(clock) as store:
        seed_harness(store)
        register(store, "w-1")
        register(store, "w-2")
        job_id = harness_dispatch.enqueue_job(store, job_kind="chat", harness="claude-acpx", agent_id="builder-core",
                                              prompt_text="p", context={})["job_id"]
        first = harness_dispatch.poll(store, {"worker_id": "w-1"})
        assert first["job_id"] == job_id and first["prompt_text"] == "p" and first["lease_seconds"] > 0
        assert harness_dispatch.poll(store, {"worker_id": "w-2"}) is None  # held
        beat = harness_dispatch.heartbeat_job(store, job_id, {"worker_id": "w-1", "note": "line one\nline two"})
        assert beat["status"] == "running" and beat["progress_note"] == "line one line two"
        clock.tick(harness_dispatch.JOB_LEASE + 1)
        register(store, "w-2")
        again = harness_dispatch.poll(store, {"worker_id": "w-2"})
        assert again["job_id"] == job_id and again["claimed_by"] == "w-2"
        for call in (lambda: harness_dispatch.heartbeat_job(store, job_id, {"worker_id": "w-1"}),
                     lambda: harness_dispatch.complete_job(store, job_id, {"worker_id": "w-1", "status": "completed",
                                                                           "result_text": "late"})):
            with pytest.raises(harness_dispatch.HarnessRefused) as caught:
                call()
            assert (caught.value.status, caught.value.reason) == (409, "lease_lost")
        done = harness_dispatch.complete_job(store, job_id, {"worker_id": "w-2", "status": "completed",
                                                             "result_text": "answer", "tokens_in": 9, "tokens_out": 3})
        assert done["job"]["status"] == "completed" and done["job"]["result_text"] == "answer"
        assert done["finalized"] is None  # a chat job with no thread keeps nothing
        with pytest.raises(harness_dispatch.HarnessRefused) as caught:
            harness_dispatch.complete_job(store, job_id, {"worker_id": "w-2", "status": "failed", "error_text": "x"})
        assert caught.value.reason == "job_ended"
        with pytest.raises(WorkbenchNotFound):
            harness_dispatch.get_job(store, "hj-00000000")
        assert "prompt_text" not in harness_dispatch.get_job(store, job_id)
        workers = {w["worker_id"]: w for w in harness_dispatch.list_workers(store)["workers"]}
        assert workers["w-2"]["active_job_id"] is None and workers["w-1"]["active_job_id"] is None


def test_a_completion_names_its_result_and_a_failure_is_one_redacted_line(stores):
    _, workbench, *_ = stores
    with workbench() as store:
        seed_harness(store)
        register(store)
        job_id = harness_dispatch.enqueue_job(store, job_kind="loop_step", harness="codex-acpx", agent_id="builder-core",
                                              prompt_text="p", context={"skills": ["adopt-or-build"]},
                                              run_id="run-1", step_id="plan:r1")["job_id"]
        harness_dispatch.poll(store, {"worker_id": "agent-box-1", "harnesses": ["codex-acpx"]})
        with pytest.raises(WorkbenchInvalid):
            harness_dispatch.complete_job(store, job_id, {"worker_id": "agent-box-1", "status": "completed"})
        key = "sk-ant-api03-" + "Zq9" * 20
        failed = harness_dispatch.complete_job(store, job_id, {
            "worker_id": "agent-box-1", "status": "failed", "error_text": f"boom\nwith {key}\n" + "x" * 900})["job"]
        assert failed["status"] == "failed" and key not in failed["error_text"] and "\n" not in failed["error_text"]
        assert len(failed["error_text"]) <= 300 and failed["completed_at"] is not None
        assert failed["context"]["skills"] == ["adopt-or-build"] and failed["step_id"] == "plan:r1"


def test_a_chat_job_no_worker_claims_in_time_is_expired_with_its_receipt(stores):
    _, workbench, *_ = stores
    clock = Clock()
    with workbench(clock) as store:
        agent = seed_harness(store)
        kept = chat_threads.append_prompt(store, thread=None, agent=agent, prompt="anyone there?")
        job_id = harness_dispatch.enqueue_job(store, job_kind="chat", harness="gemini-acpx", agent_id="builder-core",
                                              prompt_text="p", context={"chat": {"model_id": "claude-max-acpx/default"}},
                                              thread_id=kept["thread_id"])["job_id"]
        register(store)
        clock.tick(harness_dispatch.QUEUE_MAX_AGE + 1)
        assert harness_dispatch.poll(store, {"worker_id": "agent-box-1"}) is None
        assert harness_dispatch.get_job(store, job_id)["status"] == "expired"
        messages = chat_threads.thread_detail(store, kept["thread_id"])["messages"]
        assert [(m["role"], m["status"]) for m in messages] == [("user", "ok"), ("system", "error")]
        assert messages[1]["metadata"]["code"] == "harness_failed" and messages[1]["metadata"]["harness_job_id"] == job_id


# --- the provider --------------------------------------------------------------------------------------------------------


def test_an_acpx_harness_provider_needs_no_key_and_its_test_asks_the_queue(stores):
    _, workbench, *_ = stores
    clock = Clock()
    with workbench(clock) as store:
        made = store.upsert_provider(HARNESS_PROVIDER, mode="create")
        assert (made["harness"], made["secret_ref"], made["key_hint"]) == ("claude-acpx", None, None)
        assert describe_provider_secret_status("acpx_harness", "acpx://claude-acpx", None) == "subscription_harness"
        for bad in ({**CODEX_PROVIDER, "secret_ref": "env:OPENAI_API_KEY"}, {**CODEX_PROVIDER, "key_hint": "••••ab"},
                    {**CODEX_PROVIDER, "base_url": "acpx://bogus"}, {**CODEX_PROVIDER, "base_url": "https://api.openai.com"},
                    {**CODEX_PROVIDER, "kind": "openai_compatible"}):
            with pytest.raises(WorkbenchInvalid):
                store.upsert_provider(bad, mode="create")
        for native_harness in ("antigravity", "hermes", "openclaw", "claude-code", "codex"):
            native = store.upsert_provider(
                {
                    "provider_id": f"{native_harness}-native",
                    "display_name": native_harness,
                    "kind": "acpx_harness",
                    "base_url": f"acpx://{native_harness}",
                },
                mode="create",
            )
            assert (native["harness"], native["secret_ref"], native["key_hint"]) == (native_harness, None, None)
        with pytest.raises(WorkbenchInvalid):
            store.upsert_provider({"provider_id": "claude-max-acpx", "secret_ref": "env:ANTHROPIC_API_KEY"}, mode="update")
        probe = harness_dispatch.probe_harness_provider(store, made)
        assert (probe["status"], probe["reason"], probe["workers_online"]) == ("not_connected", "worker_offline", 0)
        register(store)
        probe = harness_dispatch.probe_harness_provider(store, store.get_provider("claude-max-acpx"))
        assert (probe["status"], probe["reason"], probe["workers_online"]) == ("connected", None, 1)
        assert store.get_provider("claude-max-acpx")["status"] == "connected"
        clock.tick(harness_dispatch.STALE_AFTER + 5)
        assert harness_dispatch.probe_harness_provider(store, made)["reason"] == "worker_offline"


# --- the context ---------------------------------------------------------------------------------------------------------


def test_the_context_names_verified_skills_relevant_facts_and_the_ontology_bounded_and_the_same_each_time():
    agent = {"agent_id": "builder-core", "skills": ["adopt-or-build", "skill:doc-standards", "made-up"]}
    facts = [
        {"fact_id": "rf-03", "subject": "svc:loop-engine", "predicate": "runs_on", "object": "host:c1-node",
         "trust_grade": "measured_live", "evidence_kind": "probe", "evidence_ref": "probe:kubectl", "active": True},
        {"fact_id": "rf-02", "subject": "svc:hub-mcp", "predicate": "reads", "object": "db:facts",
         "trust_grade": "sourced", "evidence_kind": "doc", "evidence_ref": "doc:readme", "active": True},
        {"fact_id": "rf-01", "subject": "agent:builder-core", "predicate": "uses", "object": "skill:adopt-or-build",
         "trust_grade": "inferred", "evidence_kind": "inferred", "evidence_ref": "chat:x", "active": True},
        {"fact_id": "rf-04", "subject": "svc:loop-engine", "predicate": "status", "object": "superseded-value",
         "trust_grade": "measured_live", "evidence_kind": "probe", "evidence_ref": "probe:x", "active": False},
    ]
    one = build_context(agent, "Where does loop-engine run?", facts=facts)
    assert one == build_context(agent, "Where does loop-engine run?", facts=list(reversed(facts)))
    assert "Decide, per component, whether to adopt" in one.text and "SKILL.md skills/adopt-or-build/SKILL.md" in one.text
    assert "Unverified (not in the catalog, nothing injected): made-up" in one.text
    assert "svc:loop-engine runs_on host:c1-node [measured_live; probe: probe:kubectl]" in one.text
    assert "superseded-value" not in one.text  # a superseded fact is never injected
    assert "Ontology v2.0" in one.text
    assert one.meta["skills"] == ["adopt-or-build", "doc-standards"] and one.meta["skills_injected"] == 2
    assert one.meta["fact_ids"] == ["rf-03", "rf-01"] and one.meta["facts_injected"] == 2
    assert one.meta["ontology_version"] == "2.0" and len(one.text) <= CONTEXT_MAX
    assert [f["fact_id"] for f in pick_facts(facts, "nothing shared", "nobody")] == []
    big = [{**facts[0], "fact_id": f"rf-{i:04d}", "object": f"host:n{i}"} for i in range(500)]
    bounded = build_context({**agent, "skills": ["adopt-or-build"] * 40}, "loop-engine " * 5000, facts=big)
    assert len(bounded.text) <= CONTEXT_MAX and bounded.meta["facts_injected"] == 8
    none = build_context(agent, "x", None)
    assert "no runtime facts store" in none.text and none.meta["facts_injected"] == 0


def test_a_chat_turn_carries_the_context_and_its_reply_says_what_was_injected(tmp_path):
    path = str(tmp_path / "ctx.sqlite")
    with SqliteRuntimeFactsStore(path) as facts:
        fact(facts, "agent:builder-core", "uses", "skill:adopt-or-build", "inferred", "inferred")
        fact(facts, "svc:loop-engine", "runs_on", "host:c1-node")
    store = SqliteWorkbenchStore(path)
    seed(store, skills=["adopt-or-build"])
    gate = PolicyGate(SqliteUsageLedger(path))
    recorder = Recorder(body=REPLIES["openai"])
    answer = run_workbench_chat({"agent_id": "builder-core", "messages": [{"role": "user", "content": "Where does"
                                 " loop-engine run?"}]}, store, gate, recorder, environ=ENV, usage_in_store=True,
                                facts_factory=lambda: SqliteRuntimeFactsStore(path))
    system = json.loads(recorder.calls[0].body)["messages"][0]["content"]
    assert "## Injected context" in system and "svc:loop-engine runs_on host:c1-node" in system
    assert "Decide, per component, whether to adopt" in system
    assert answer["context"] == {"skills_injected": 1, "facts_injected": 2, "ontology_version": "2.0",
                                 "skills": ["adopt-or-build"]}
    reply = chat_threads.thread_detail(store, answer["thread_id"])["messages"][1]
    assert reply["metadata"]["context"] == answer["context"]
    store.close()


# --- a harness chat turn -------------------------------------------------------------------------------------------------


def _fake_worker(workbench, result="the harness's reply", status="completed", delay=0.0, stop=None):
    """A thread that polls as agent-box-1 until it has completed one job."""
    done = threading.Event()

    def run():
        with workbench() as own:
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline and not (stop and stop.is_set()):
                job = harness_dispatch.poll(own, {"worker_id": "agent-box-1"})
                if job is None:
                    time.sleep(0.05)
                    continue
                time.sleep(delay)
                body = {"worker_id": "agent-box-1", "status": status, "duration_ms": 1234}
                body["result_text" if status == "completed" else "error_text"] = result
                harness_dispatch.complete_job(own, job["job_id"], body)
                done.set()
                return

    threading.Thread(target=run, daemon=True).start()
    return done


def _harness_chat(stores, **kwargs):
    _, workbench, facts, ledger, _ = stores
    store = workbench()
    agent = seed_harness(store, daily_cost_usd_limit="1")  # a dollar cap: a subscription is priced at 0, not unpriced
    gate = PolicyGate(ledger())

    def turn(content="Plan the release", **body):
        payload = {"agent_id": "builder-core", "messages": [{"role": "user", "content": content}], **body}
        return run_workbench_chat(payload, store, gate, Recorder(error=AssertionError("no provider is called")),
                                  usage_in_store=True, facts_factory=facts, **kwargs)

    return store, agent, turn


def test_a_harness_turn_with_no_online_worker_is_503_kept_as_a_receipt_and_nothing_is_queued(stores):
    store, _, turn = _harness_chat(stores)
    with pytest.raises(ChatRefused) as caught:
        turn()
    assert (caught.value.status, caught.value.code) == (503, "harness_unavailable")
    thread = chat_threads.thread_detail(store, caught.value.extra["thread_id"])
    assert [(m["role"], m["status"]) for m in thread["messages"]] == [("user", "ok"), ("system", "blocked")]
    assert store._rows("SELECT COUNT(*) AS n FROM harness_jobs", ())[0]["n"] == 0
    store.close()


def test_a_harness_turn_completed_within_the_wait_is_one_reply_with_its_zero_cost_usage_row(stores):
    store, _, turn = _harness_chat(stores, harness_wait=15)
    _, workbench, *_ = stores
    register(store)
    _fake_worker(workbench)
    answer = turn()
    assert answer["status"] == "completed" and answer["reply"] == "the harness's reply"
    assert (answer["provider_kind"], answer["harness"], answer["worker_id"], answer["cost_usd"]) == (
        "acpx_harness", "claude-acpx", "agent-box-1", "0.000000")
    assert answer["usage_recorded"] is True and answer["context"]["skills"] == ["adopt-or-build"]
    messages = chat_threads.thread_detail(store, answer["thread_id"])["messages"]
    assert [m["role"] for m in messages] == ["user", "assistant"]
    assert messages[1]["message_id"] == answer["assistant_message_id"] and messages[1]["cost_usd"] == "0.000000"
    assert messages[1]["metadata"]["harness_job_id"] == answer["harness_job_id"]
    assert messages[1]["metadata"]["context"]["ontology_version"] == "2.0"
    rows = usage_rows(store) if stores[4] == "sqlite" else [dict(r) for r in store._run(lambda: store._db.execute(
        "SELECT principal, run_id, model, tokens_in, tokens_out, cost_usd FROM loop.usage_ledger").fetchall())]
    assert len(rows) == 1 and rows[0]["principal"] == "agent:builder-core" and float(rows[0]["cost_usd"]) == 0
    assert str(rows[0]["tokens_in"]) and int(rows[0]["tokens_out"]) > 0
    job = harness_dispatch.get_job(store, answer["harness_job_id"])
    assert job["context"]["skills_injected"] == 1 and job["prompt_chars"] > 1000  # the system prompt and its context
    store.close()


def test_a_harness_turn_still_running_answers_queued_and_its_reply_is_kept_when_it_completes(stores):
    store, _, turn = _harness_chat(stores, harness_wait=0)
    _, workbench, *_ = stores
    register(store)
    answer = turn()
    assert answer["status"] == "queued" and answer["job_id"].startswith("hj-") and answer["assistant_message_id"] is None
    assert [m["role"] for m in chat_threads.thread_detail(store, answer["thread_id"])["messages"]] == ["user"]
    assert _fake_worker(workbench, result="later reply").wait(15)
    job = harness_dispatch.get_job(store, answer["job_id"])
    assert job["status"] == "completed" and job["thread_id"] == answer["thread_id"]
    messages = chat_threads.thread_detail(store, answer["thread_id"])["messages"]
    assert [(m["role"], m["content"]) for m in messages] == [("user", "Plan the release"), ("assistant", "later reply")]
    store.close()


def test_a_failed_harness_job_is_502_harness_failed_with_its_receipt(stores):
    store, _, turn = _harness_chat(stores, harness_wait=15)
    _, workbench, *_ = stores
    register(store)
    _fake_worker(workbench, result="acpx exited 1", status="failed")
    with pytest.raises(ChatRefused) as caught:
        turn()
    assert (caught.value.status, caught.value.code) == (502, "harness_failed")
    messages = chat_threads.thread_detail(store, caught.value.extra["thread_id"])["messages"]
    assert [(m["role"], m["status"]) for m in messages] == [("user", "ok"), ("system", "error")]
    assert messages[1]["message_id"] == caught.value.extra["assistant_message_id"]
    store.close()


# --- live graphs: engine judges and agents ------------------------------------------------------------------------------


def _judge(engine, inputs, artifact):
    return NodeRequest(run_id="r", node_id="j", kind="judge", round_num=1, criteria=engine, engine=engine,
                       inputs=inputs, artifact=artifact, reviewed_diff_sha256="d" * 64)


def test_engine_judges_decide_from_the_facts_never_a_model(tmp_path):
    path = str(tmp_path / "facts.sqlite")
    with SqliteRuntimeFactsStore(path) as facts:
        fact(facts, "svc:hub-mcp", "reads", "db:facts")
        fact(facts, "svc:loop-engine", "writes", "db:facts")
        fact(facts, "system:central-hub", "includes", "svc:hub-mcp", "sourced", "doc")
        fact(facts, "svc:hub-mcp", "status", "healthy")
        fact(facts, "svc:hub-mcp", "status", "degraded")
    factory = lambda: SqliteRuntimeFactsStore(path)  # noqa: E731
    named = engine_judge(_judge("blast_radius", {"target": "db:facts"},
                                "Touches db:facts; svc:hub-mcp, svc:loop-engine and system:central-hub restart."), factory)
    assert (named.status, named.verdict) == ("ok", "PASS") and named.output["impacted"] == 3
    assert named.output["reviewed_diff_sha256"] == "d" * 64 and named.tokens_in == 0
    partial = engine_judge(_judge("blast_radius", {"target": "db:facts"}, "Only svc:hub-mcp changes."), factory)
    assert partial.verdict == "FAIL" and {f["entity"] for f in partial.output["findings"]} == {
        "svc:loop-engine", "system:central-hub"}
    assert engine_judge(_judge("blast_radius", {}, "x"), factory).verdict == "BLOCKED"
    assert engine_judge(_judge("blast_radius", {"target": "db:facts"}, "x"), None).verdict == "BLOCKED"
    clash = engine_judge(_judge("contradictions", {"question": "Is svc:hub-mcp up?"}, "sources..."), factory)
    assert clash.verdict == "FAIL" and clash.output["findings"][0]["objects"] == ["degraded", "healthy"]
    quiet = engine_judge(_judge("contradictions", {"question": "db:facts"}, "nothing named"), factory)
    assert quiet.verdict == "PASS" and quiet.output["contradictions_total"] == 1 and quiet.output["relevant"] == 0


def test_every_bundled_graph_passes_check_live_graph_once_its_agents_exist_and_engine_judges_need_none(tmp_path):
    with SqliteWorkbenchStore() as store:
        names = {n["agent"] for p in GRAPHS for n in starter(p.stem)["nodes"] if n.get("agent")}
        assert names == {"builder", "operator", "planner", "researcher", "reviewer", "synthesizer"}
        store.upsert_provider({"provider_id": "gw", "display_name": "GW", "kind": "openai_compatible",
                               "base_url": "http://127.0.0.1:9/v1"})
        store.upsert_model({"model_id": "m", "provider_id": "gw", "display_name": "M"})
        for name in sorted(names):
            store.upsert_agent({"agent_id": name, "display_name": name.title(), "primary_model": "m"})
        for p in GRAPHS:
            data = starter(p.stem)
            assert all(n.get("agent") for n in data["nodes"] if n["kind"] in ("worker", "judge")), p.stem
            assert check_live_graph(data, store) == [], p.stem
        engines = {n["id"]: n["engine"] for p in GRAPHS for n in starter(p.stem)["nodes"] if n.get("engine")}
        assert engines == {"blast_radius": "blast_radius", "contradiction_check": "contradictions"}


def test_a_live_graph_whose_agent_runs_on_a_harness_with_no_online_worker_is_refused_before_anything(tmp_path):
    db = str(tmp_path / "h.sqlite")
    CheckpointStore(db).close()
    with SqliteWorkbenchStore(db) as store:
        for agent in ("researcher", "reviewer", "synthesizer"):
            seed_harness(store, agent)
    live = WorkbenchLive(lambda: SqliteWorkbenchStore(db), lambda: CheckpointStore(db), PolicyGate(SqliteUsageLedger()))
    d = Dispatcher(lambda: CheckpointStore(db), SERVICE / "graphs", live=live, quiet=True)
    with pytest.raises(Exception) as caught:
        d.start({"graph": "research-synthesize-loop.json", "dry_run": False})
    assert caught.value.status == 422 and any("no online worker" in e for e in caught.value.extra["errors"])
    with CheckpointStore(db) as store:
        assert store.list_runs() == []


# --- the worker ----------------------------------------------------------------------------------------------------------


def test_the_command_is_split_once_and_the_prompt_never_reaches_a_shell_or_the_argv():
    assert command_for("acpx --approve-reads {agent} exec", "codex-acpx") == ["acpx", "--approve-reads", "codex", "exec"]
    assert command_for("acpx {agent} exec", "claude-acpx") == ["acpx", "claude", "exec"]  # stdin carries the prompt
    with pytest.raises(TypeError):
        command_for("acpx {agent} exec", "claude-acpx", "a prompt")  # no way to put a prompt in argv
    with pytest.raises(TypeError):
        HarnessWorker(HubClient("https://loop-engine.example", WORKER_TOKEN), "w", ["claude-acpx"], prompt_arg=True)
    parser = argparse.ArgumentParser(exit_on_error=False)
    add_arguments(parser)
    required = ["--hub-url", "https://x", "--token-file", "f", "--worker-id", "w", "--harnesses", "claude-acpx"]
    assert parser.parse_known_args(required + ["--prompt-arg"])[1] == ["--prompt-arg"]  # not an option any more
    for bad in ("acpx {prompt}", "acpx {agent} {0}", "", "acpx 'unclosed"):
        with pytest.raises(WorkerError):
            command_for(bad, "claude-acpx")


def test_the_worker_refuses_a_shared_token_file_http_off_loopback_and_bad_settings(tmp_path):
    token = tmp_path / "token"
    token.write_text(WORKER_TOKEN + "\n")
    os.chmod(token, 0o644)
    with pytest.raises(WorkerError, match="group or others"):
        read_token(str(token))
    os.chmod(token, 0o600)
    assert read_token(str(token)) == WORKER_TOKEN
    for url in ("http://loop-engine.example", "ftp://x", "https://u:p@x", "https://x/?q=1"):
        with pytest.raises(WorkerError):
            check_hub_url(url)
    assert check_hub_url("http://127.0.0.1:8090").hostname == "127.0.0.1"
    client = HubClient("https://loop-engine.example", WORKER_TOKEN)
    assert WORKER_TOKEN not in repr(client)
    for kwargs in ({"worker_id": "Bad"}, {"harnesses": ["gpt-acpx"]}, {"host_label": "192.0.2.1"},
                   {"template": "acpx {prompt}"}):
        with pytest.raises(WorkerError):
            HarnessWorker(client, **{"worker_id": "w", "harnesses": ["claude-acpx"], **kwargs})


# --- the routes ----------------------------------------------------------------------------------------------------------


def _client(port, default_token):
    def call(method, path, body=None, token=default_token, headers=None):
        con = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        hdrs = dict(headers or {})
        if token:
            hdrs["Authorization"] = f"Bearer {token}"
        data = None if body is None else json.dumps(body).encode()
        if data is not None:
            hdrs["Content-Type"] = "application/json"
        con.request(method, path, body=data, headers=hdrs)
        res = con.getresponse()
        raw = res.read()
        con.close()
        return res.status, json.loads(raw) if raw else None
    return call


def test_the_harness_routes_need_a_token_and_the_worker_token_reaches_only_the_worker_routes(tmp_path):
    db = str(tmp_path / "r.sqlite")
    CheckpointStore(db).close()
    with SqliteWorkbenchStore(db) as store:
        seed_harness(store)
    server = api.make_server(lambda: CheckpointStore(db), "127.0.0.1", 0, TOKEN, quiet=True,
                             workbench_factory=lambda: SqliteWorkbenchStore(db), worker_token=WORKER_TOKEN)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    admin, worker = _client(server.server_address[1], TOKEN), _client(server.server_address[1], WORKER_TOKEN)
    try:
        assert admin("GET", "/workbench/harness/workers", token=None)[0] == 401
        register_body = {"worker_id": "agent-box-1", "harnesses": ["claude-acpx"], "host_label": "agent-box"}
        assert worker("POST", "/workbench/harness/workers/register", register_body)[1]["worker"]["state"] == "online"
        assert worker("POST", "/workbench/harness/poll", {"worker_id": "agent-box-1"}) == (204, None)
        for method, path in (("GET", "/workbench/harness/workers"), ("GET", "/workbench/harness/jobs/hj-00000000"),
                             ("GET", "/workbench/agents"), ("GET", "/runs"), ("POST", "/workbench/chat")):
            assert worker(method, path, {} if method == "POST" else None)[0] == 403, path
        listed = admin("GET", "/workbench/harness/workers")[1]
        assert listed["online"] == 1 and listed["queue"]["by_harness"] == {
            "claude-acpx": 0,
            "codex-acpx": 0,
            "gemini-acpx": 0,
            "antigravity": 0,
            "hermes": 0,
            "openclaw": 0,
            "claude-code": 0,
            "codex": 0,
        }
        assert admin("GET", "/workbench/harness/jobs/hj-00000000") == (404, {"error": "no such job"})
        assert admin("GET", "/workbench/harness/jobs/not-a-job")[0] == 400
        assert admin("GET", "/workbench/harness/poll")[0] == 405
        assert admin("POST", "/workbench/harness/nowhere", {})[0] == 404
        assert admin("POST", "/workbench/harness/poll", {"worker_id": "nobody"})[0] == 404
        assert admin("POST", "/workbench/harness/jobs/hj-00000000/complete",
                     {"worker_id": "agent-box-1", "status": "completed", "result_text": "x"})[0] == 404
        tested = admin("POST", "/workbench/providers/claude-max-acpx/test", {})[1]
        assert (tested["status"], tested["workers_online"]) == ("connected", 1)
        providers = admin("GET", "/workbench/providers")[1]["providers"]
        assert providers[0]["secret_status"] == "subscription_harness" and providers[0]["harness"] == "claude-acpx"
    finally:
        server.shutdown()
        server.server_close()
    with pytest.raises(api.StartupError):
        api.make_server(lambda: CheckpointStore(db), "127.0.0.1", 0, TOKEN, worker_token=TOKEN)
    for host in ("127.0.0.1", "0.0.0.0"):
        with pytest.raises(api.StartupError):  # a worker token alone would leave _authorized() open to anyone
            api.make_server(lambda: CheckpointStore(db), host, 0, None, worker_token=WORKER_TOKEN)


def test_every_harness_route_is_401_without_a_token_once_tokens_are_set(tmp_path):
    db = str(tmp_path / "r.sqlite")
    CheckpointStore(db).close()
    with SqliteWorkbenchStore(db) as store:
        seed_harness(store)
    server = api.make_server(lambda: CheckpointStore(db), "127.0.0.1", 0, TOKEN, quiet=True,
                             workbench_factory=lambda: SqliteWorkbenchStore(db), worker_token=WORKER_TOKEN)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    anon = _client(server.server_address[1], None)
    try:
        body = {"worker_id": "agent-box-1", "harnesses": ["claude-acpx"], "host_label": "agent-box"}
        for path in ("/workbench/harness/workers/register", "/workbench/harness/poll",
                     "/workbench/harness/jobs/hj-00000000/heartbeat", "/workbench/harness/jobs/hj-00000000/complete"):
            assert anon("POST", path, body)[0] == 401, path
            assert anon("POST", path, body, headers={"Authorization": "Bearer " + "x" * 32})[0] == 401, path
        for path in ("/workbench/harness/workers", "/workbench/harness/jobs/hj-00000000"):
            assert anon("GET", path)[0] == 401, path
    finally:
        server.shutdown()
        server.server_close()


def test_the_log_names_the_harness_routes_and_hides_every_id():
    assert api._logged_route("/workbench/harness/jobs/hj-0123abcd/complete") == "/workbench/harness/jobs/*/complete"
    assert api._logged_route("/workbench/harness/workers/register") == "/workbench/harness/workers/register"
    assert api._logged_route("/workbench/harness/workers/agent-box-1") == "/workbench/harness/workers/*"
    assert api._logged_route("/runs/secret-run/heartbeat") == "/runs/*/heartbeat"


# --- end to end: serve, a real worker, a stub acpx -----------------------------------------------------------------------

STUB = '''import json, os, sys, time
argv = sys.argv[1:]
prompt = sys.stdin.read()
with open(os.environ["STUB_ACPX_LOG"], "a", encoding="utf-8") as log:
    log.write(json.dumps({"argv": argv, "prompt_chars": len(prompt)}) + "\\n")
marker = "## The step's brief (JSON)\\n\\n"
if marker in prompt:
    brief = json.loads(prompt.split(marker, 1)[1])
    if "reviewed_diff_sha256" in brief:
        print(json.dumps({"verdict": "PASS", "judge": brief["criteria"], "findings": [],
                          "reviewed_diff_sha256": brief["reviewed_diff_sha256"], "feedback_for_builder": ""}))
    else:
        print(f"notes for {brief['node']} via {argv[0]}")
else:
    time.sleep(float(os.environ.get("STUB_ACPX_SLEEP", "0")))
    print(f"stub {argv[0]} reply; skills " + ("injected" if "Decide, per component" in prompt else "missing"))
'''


class _CountingClient(HubClient):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.paths = []

    def post(self, path, body):
        self.paths.append(path.split("/")[-1])
        return super().post(path, body)


@contextlib.contextmanager
def _hub(stores, tmp_path, *, chat_wait=30.0):
    checkpoints, workbench, facts, ledger, _ = stores
    with workbench() as store:
        seed_harness(store, "researcher")
        seed_harness(store, "reviewer", provider=CODEX_PROVIDER)
        seed_harness(store, "synthesizer")
    with facts() as f:
        fact(f, "agent:researcher", "uses", "skill:adopt-or-build", "inferred", "inferred")
    chat = WorkbenchChat(ledger, usage_in_store=True, facts_factory=facts, harness_wait=chat_wait)
    live = WorkbenchLive(workbench, checkpoints, chat.gate, facts_factory=facts, harness_wait=60, harness_interval=0.1)
    d = Dispatcher(checkpoints, SERVICE / "graphs", live=live, quiet=True, lease_ttl=3)
    server = api.make_server(checkpoints, "127.0.0.1", 0, TOKEN, quiet=True, dispatcher=d, workbench_factory=workbench,
                             chat=chat, facts_factory=facts, worker_token=WORKER_TOKEN)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server.server_address[1], d
    finally:
        d.join(30)
        server.shutdown()
        server.server_close()


def test_end_to_end_chat_and_a_live_run_go_through_a_real_worker_and_a_stub_acpx(stores, tmp_path, monkeypatch):
    stub, log = tmp_path / "acpx_stub.py", tmp_path / "acpx.log"
    stub.write_text(STUB, encoding="utf-8")
    monkeypatch.setenv("STUB_ACPX_LOG", str(log))
    monkeypatch.setenv("STUB_ACPX_SLEEP", "1.6")
    monkeypatch.setattr(harness_dispatch, "JOB_LEASE", 4)  # the worker heartbeats every second
    with _hub(stores, tmp_path) as (port, d):
        call = _client(port, TOKEN)
        client = _CountingClient(f"http://127.0.0.1:{port}", WORKER_TOKEN)
        worker = HarnessWorker(client, "agent-box-1", ["claude-acpx", "codex-acpx"], display_name="Agent box 1",
                               template=f"{sys.executable} {stub} {{agent}} exec", poll_interval=0.05,
                               workdir=str(tmp_path), log=lambda line: None)
        runner = threading.Thread(target=worker.run, daemon=True)
        runner.start()
        try:
            deadline = time.monotonic() + 10
            while call("GET", "/workbench/harness/workers")[1]["online"] == 0 and time.monotonic() < deadline:
                time.sleep(0.05)
            # 1. /chat -> loop.harness_jobs -> the worker runs the stub acpx, heartbeats, completes -> the reply is kept.
            status, answer = call("POST", "/workbench/chat", {"agent_id": "researcher", "messages": [
                {"role": "user", "content": "Which skills do you have?"}]})
            assert status == 200, answer
            assert answer["reply"] == "stub claude reply; skills injected" and answer["status"] == "completed"
            assert answer["context"]["facts_injected"] == 1 and answer["worker_id"] == "agent-box-1"
            assert "heartbeat" in client.paths and "complete" in client.paths
            thread = call("GET", f"/workbench/chat/threads/{answer['thread_id']}")[1]
            assert [(m["role"], m["content"]) for m in thread["messages"]] == [
                ("user", "Which skills do you have?"), ("assistant", "stub claude reply; skills injected")]
            assert thread["messages"][1]["metadata"]["harness_job_id"] == answer["harness_job_id"]
            # 2. POST /runs live: every model step through the queue, the contradictions judge by the engine.
            monkeypatch.setenv("STUB_ACPX_SLEEP", "0")
            status, started = call("POST", "/runs", {"graph": "research-synthesize-loop.json", "run_id": "e2e-live",
                                                     "dry_run": False, "inputs": {"question": "q"}})
            assert status == 202, started
            d.join(60)
            detail = call("GET", "/runs/e2e-live")[1]
            assert detail["run"]["status"] == "DELIVERED" and detail["run"]["dry_run"] is False
            assert detail["run"]["lease"]["owner"] == d.lease_owner and detail["run"]["lease"]["state"] == "ended"
            steps = {s["node_id"]: s for s in detail["steps"]}
            assert steps["contradiction_check"]["engine"] == "contradictions" and steps["contradiction_check"]["harness"] is None
            assert steps["gather"]["harness"] == "claude-acpx" and steps["coverage_check"]["harness"] == "codex-acpx"
            assert steps["fidelity_check"]["verdict"] == "PASS"
        finally:
            worker.stop()
            runner.join(15)
    calls = [json.loads(line) for line in log.read_text().splitlines()]
    assert len(calls) == 5 and all(c["argv"] in (["claude", "exec"], ["codex", "exec"]) for c in calls)
    assert all(c["prompt_chars"] > 500 for c in calls)  # the prompt went on stdin, never in the argv
    _, workbench, *_ = stores
    with workbench() as store:
        jobs = store._rows("SELECT job_kind, status, run_id FROM harness_jobs ORDER BY created_at", ())
        assert [(j["job_kind"], j["status"]) for j in jobs] == [("chat", "completed")] + [("loop_step", "completed")] * 4
        assert {j["run_id"] for j in jobs[1:]} == {"e2e-live"}
        assert harness_dispatch.list_workers(store)["workers"][0]["state"] == "offline"  # it said so when it stopped


def test_the_worker_process_stops_cleanly_on_sigterm_and_reports_its_job_failed(tmp_path):
    db = str(tmp_path / "sig.sqlite")
    CheckpointStore(db).close()
    stub, log, token = tmp_path / "acpx_stub.py", tmp_path / "acpx.log", tmp_path / "token"
    stub.write_text(STUB, encoding="utf-8")
    token.write_text(WORKER_TOKEN)
    os.chmod(token, 0o600)
    stores = (lambda clock=None: CheckpointStore(db), lambda clock=None: SqliteWorkbenchStore(db),
              lambda: SqliteRuntimeFactsStore(db), lambda: SqliteUsageLedger(db), "sqlite")
    with _hub(stores, tmp_path, chat_wait=0) as (port, _):
        call = _client(port, TOKEN)
        env = {**os.environ, "PYTHONPATH": str(SERVICE / "src"), "STUB_ACPX_LOG": str(log), "STUB_ACPX_SLEEP": "60"}
        child = subprocess.Popen(
            [sys.executable, "-m", "loop_engine", "worker", "--hub-url", f"http://127.0.0.1:{port}", "--token-file",
             str(token), "--worker-id", "agent-box-2", "--harnesses", "claude-acpx", "--poll-interval", "0.1",
             "--command-template", f"{sys.executable} {stub} {{agent}} exec", "--workdir", str(tmp_path)],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            status, queued = call("POST", "/workbench/chat", {"agent_id": "researcher", "messages": [
                {"role": "user", "content": "a long one"}]})
            assert status == 503 or status == 202  # 503 while the worker has not registered yet
            deadline = time.monotonic() + 15
            while status == 503 and time.monotonic() < deadline:
                time.sleep(0.2)
                status, queued = call("POST", "/workbench/chat", {"agent_id": "researcher", "messages": [
                    {"role": "user", "content": "a long one"}]})
            assert status == 202 and queued["status"] == "queued"
            while call("GET", f"/workbench/harness/jobs/{queued['job_id']}")[1]["job"]["status"] == "queued":
                assert time.monotonic() < deadline
                time.sleep(0.1)
            time.sleep(0.5)  # the stub is running
            child.send_signal(signal.SIGTERM)
            assert child.wait(20) == 0
            _, err = child.communicate()
            assert WORKER_TOKEN not in err and "a long one" not in err
            job = call("GET", f"/workbench/harness/jobs/{queued['job_id']}")[1]["job"]
            assert job["status"] == "failed" and "stopped" in job["error_text"]
            workers = call("GET", "/workbench/harness/workers")[1]["workers"]
            assert workers[0]["state"] == "offline"
            thread = call("GET", f"/workbench/chat/threads/{queued['thread_id']}")[1]
            assert thread["messages"][-1]["role"] == "system" and thread["messages"][-1]["metadata"]["code"] == "harness_failed"
        finally:
            if child.poll() is None:
                child.kill()
