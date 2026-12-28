"""Spec 0035: the workbench's agents, providers and models, today's usage, the provider probe and serve's /workbench/*
routes, on SQLite and on PostgreSQL 16 (conftest's `pg_server`). No test reaches beyond loopback: the probe is a
parameter, and the one real probe asks a loopback server.
"""

import datetime
import http.client
import json
import threading
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg
import pytest
from conftest import SERVICE

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.policy_gate import SqliteUsageLedger
from loop_engine.safe_fetch import FetchError
from loop_engine.workbench import (
    SqliteWorkbenchStore,
    WorkbenchConflict,
    WorkbenchError,
    WorkbenchInvalid,
    WorkbenchNotFound,
    check_agent,
    check_base_url,
    check_key_hint,
    check_model,
    check_provider,
    check_secret_ref,
    default_probe,
    probe_provider,
)

NOW = datetime.datetime(2026, 12, 4, 12, 0, tzinfo=datetime.timezone.utc)
TOKEN = "wb-" + "y" * 28 + "-not-a-real-token"
RAW_KEY = "sk-ant-api03-" + "Zq9" * 20  # what a key looks like; refused everywhere, echoed nowhere
ENV = "LOOP_ENGINE_TEST_DSN"
BEFORE_0035 = SERVICE / "tests" / "loop_schema_before_0035.sql"


def clock():
    return NOW


def pg(dsn: str, sql: str, *params) -> list[tuple]:
    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(sql, params or None)
        return cur.fetchall() if cur.description else []


# --- the checks ----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("ref", ["openbao:c1/providers/anthropic", "env:ANTHROPIC_API_KEY", "openbao:kv/risk-models",
                                 "env:OPENAI_KEY_2", None])
def test_a_secret_ref_names_where_a_key_is(ref):
    assert check_secret_ref(ref) == ref


@pytest.mark.parametrize("ref", [
    RAW_KEY, "env:" + RAW_KEY, "openbao:c1/" + RAW_KEY, "openbao:c1/sk-abc", "ghp_" + "a" * 36, "env:ghp_abc",
    "Bearer abc", "openbao:" + "ab12" * 10, "openbao:c1/" + "A1b2C3d4" * 6, "env:anthropic_key", "openbao:c1/../x",
    "openbao:c1//x", "vault:c1/x", "env:", "openbao:", "env:A B", "", 7, ["env:X"],
])
def test_a_secret_ref_that_is_a_key_or_not_a_reference_is_refused_and_not_echoed(ref):
    with pytest.raises(WorkbenchInvalid) as caught:
        check_secret_ref(ref)
    assert RAW_KEY not in str(caught.value) and "abc" not in str(caught.value)


@pytest.mark.parametrize("hint", ["••••7Q2f", "…7Q2f", "****abcd", "x", None, "•" * 16, "ab12•••••••••••"])
def test_a_key_hint_is_masked(hint):
    assert check_key_hint(hint) == hint


@pytest.mark.parametrize("hint", [
    "sk-ab12", "ghp_1", "Bearer x", "bearer abcd", "0123456789abcdef", "abcdefg", "•••abcdefg", "", "•" * 17,
    "ab\x00", "ab\ncd", 12, RAW_KEY,
])
def test_a_key_hint_that_is_a_key_or_shows_too_much_is_refused(hint):
    with pytest.raises(WorkbenchInvalid) as caught:
        check_key_hint(hint)
    assert "abcd" not in str(caught.value) and "0123" not in str(caught.value)


@pytest.mark.parametrize("kind, url, stored", [
    ("anthropic", "https://api.anthropic.com", "https://api.anthropic.com"),
    ("openai", "https://api.openai.com/v1/", "https://api.openai.com/v1"),
    ("openai_compatible", "https://gateway.example.com:8443/v1", "https://gateway.example.com:8443/v1"),
    ("ollama", "http://127.0.0.1:11434", "http://127.0.0.1:11434"),
    ("ollama", "http://localhost:11434/", "http://localhost:11434"),
    ("ollama", "http://ollama.ai.svc.cluster.local:11434", "http://ollama.ai.svc.cluster.local:11434"),
    ("ollama", "https://ollama.example.com", "https://ollama.example.com"),
    ("anthropic", "https://93.184.216.34", "https://93.184.216.34"),
    # Spec 0038: an OpenAI-compatible server beside the engine, on loopback or a cluster Service, as an ollama may be.
    ("openai_compatible", "https://gw.ai.svc.cluster.local", "https://gw.ai.svc.cluster.local"),
    ("openai_compatible", "http://127.0.0.1:8000/v1", "http://127.0.0.1:8000/v1"),
])
def test_a_base_url_is_https_or_a_local_ollama(kind, url, stored):
    assert check_base_url(kind, url) == stored


@pytest.mark.parametrize("kind, url", [
    ("openai", "http://api.openai.com"),  # http, not ollama
    ("ollama", "http://ollama.example.com"),  # http to a host that is not local
    ("anthropic", "http://127.0.0.1:8080"),  # loopback, not ollama
    ("openai", "https://localhost"),
    ("openai", "https://gw.ai.svc.cluster.local"),
    ("anthropic", "http://localhost:8000"),
    ("openai", "https://169.254.169.254"),  # cloud metadata
    ("openai", "https://192.168.1.5"),
    ("openai", "https://[::1]"),
    ("openai", "https://[fd00::1]"),
    ("openai", "ftp://api.openai.com"),
    ("openai", "javascript:alert(1)"),
    ("openai", "https://user:pw@api.openai.com"),
    ("openai", "https://api.openai.com/v1?key=x"),
    ("openai", "https://api.openai.com/#x"),
    ("openai", "https://api.openai.com/a b"),
    ("openai", "https://api.openai.com\\@evil"),
    ("openai", "https://api.openai.com:0"),
    ("openai", "https://api.openai.com:99999"),
    ("openai", "https://"),
    ("openai", "https://x" + "a" * 520),
    ("openai", ""),
])
def test_a_base_url_that_could_reach_the_network_it_runs_in_is_refused(kind, url):
    with pytest.raises(WorkbenchInvalid):
        check_base_url(kind, url)


GOOD_AGENT = {"agent_id": "builder", "display_name": "Builder"}


@pytest.mark.parametrize("change", [
    {"agent_id": "Builder"}, {"agent_id": "-x"}, {"agent_id": "a" * 65}, {"display_name": ""},
    {"display_name": "   "}, {"display_name": "a\x00b"}, {"display_name": "a" * 129}, {"role": "x\x07"},
    {"role": "r" * 501}, {"handle": "builder"}, {"handle": "@Builder"}, {"status": "busy"}, {"owner": ""},
    {"soul_md": "s" * 16_001}, {"soul_md": "nul\x00"}, {"rules": "be kind"}, {"rules": [1]}, {"rules": [""]},
    {"rules": ["r"] * 65}, {"skills": ["s\x1b"]}, {"tools": [None]}, {"primary_model": ""},
    {"fallback_model": "has space"}, {"rpm_limit": -1}, {"rpm_limit": True}, {"rpm_limit": 1.5},
    {"daily_tokens_limit": 2**31}, {"daily_cost_usd_limit": -1}, {"daily_cost_usd_limit": "1.0000001"},
    {"daily_cost_usd_limit": "NaN"}, {"daily_cost_usd_limit": "Infinity"}, {"daily_cost_usd_limit": True},
    {"daily_cost_usd_limit": "10000"}, {"max_delegation_depth": 6}, {"max_delegation_depth": -1},
    {"box_runtime": "vm"}, {"box_target": "aws"}, {"box_gui_vnc": "yes"}, {"api_key": RAW_KEY},
    {"version": 2},
])
def test_an_agent_with_a_bad_field_is_refused_naming_the_field_not_the_value(change):
    with pytest.raises(WorkbenchInvalid) as caught:
        check_agent({**GOOD_AGENT, **change}, partial=False)
    assert RAW_KEY not in str(caught.value)


def test_a_new_agent_takes_the_defaults_and_its_handle_from_its_id():
    agent = check_agent({**GOOD_AGENT, "daily_cost_usd_limit": 2.5}, partial=False)
    assert agent["handle"] == "@builder" and agent["status"] == "idle" and agent["owner"] == "Jon"
    assert (agent["rpm_limit"], agent["daily_tokens_limit"], agent["max_delegation_depth"]) == (30, 1_000_000, 1)
    assert (agent["box_runtime"], agent["box_target"], agent["box_gui_vnc"]) == ("k8s-job", "c1", False)
    assert agent["daily_cost_usd_limit"] == Decimal("2.500000")
    assert check_agent({"soul_md": "# Soul\n\n\tkeep it\r\n"}, partial=True) == {"soul_md": "# Soul\n\n\tkeep it\r\n"}
    with pytest.raises(WorkbenchInvalid, match="a new agent names display_name"):
        check_agent({"agent_id": "x"}, partial=False)


@pytest.mark.parametrize("change", [
    {"provider_id": "Open AI"}, {"kind": "azure"}, {"display_name": ""}, {"enabled": 1}, {"secret_ref": RAW_KEY},
    {"key_hint": RAW_KEY[:16]}, {"api_key": RAW_KEY}, {"base_url": "http://api.openai.com"},
])
def test_a_provider_with_a_bad_field_is_refused(change):
    good = {"provider_id": "openai", "display_name": "OpenAI", "kind": "openai", "base_url": "https://api.openai.com/v1"}
    with pytest.raises(WorkbenchInvalid) as caught:
        check_provider({**good, **change}, partial=False)
    assert RAW_KEY not in str(caught.value) and RAW_KEY[:16] not in str(caught.value)


@pytest.mark.parametrize("change", [
    {"model_id": ""}, {"model_id": "has space"}, {"model_id": "-x"}, {"model_id": "m" * 257}, {"provider_id": "X"},
    {"context_window": 0}, {"context_window": -5}, {"context_window": "8k"}, {"capabilities": ["Vision"]},
    {"capabilities": "vision"}, {"capabilities": ["v"] * 33}, {"enabled": None}, {"cost": 1},
])
def test_a_model_with_a_bad_field_is_refused(change):
    good = {"model_id": "claude-opus-5-5", "provider_id": "anthropic", "display_name": "Opus 5.5"}
    with pytest.raises(WorkbenchInvalid):
        check_model({**good, **change})


# --- the stores, on SQLite and PostgreSQL 16 -------------------------------------------------------------------------------


@pytest.fixture(params=["sqlite", "pg"])
def wb(request, tmp_path):
    """(the workbench store, a usage ledger on the same database), the clock at NOW."""
    if request.param == "sqlite":
        path = str(tmp_path / "wb.sqlite")
        store, ledger = SqliteWorkbenchStore(path, clock=clock), SqliteUsageLedger(path)
    else:
        from loop_engine.pg_checkpoint import PgUsageLedger, PgWorkbenchStore

        dsn = request.getfixturevalue("pg_db")
        store, ledger = PgWorkbenchStore(dsn, clock=clock), PgUsageLedger(dsn)
    yield store, ledger
    store.close()
    ledger.close()


def test_an_agent_is_made_read_changed_with_its_version_and_deleted(wb):
    store, _ = wb
    made = store.upsert_agent({**GOOD_AGENT, "rules": ["cite sources"], "daily_cost_usd_limit": "1.25"}, mode="create")
    assert made["version"] == 1 and made["handle"] == "@builder" and made["rules"] == ["cite sources"]
    assert made["daily_cost_usd_limit"] == "1.250000" and made["created_at"] == NOW.isoformat(timespec="microseconds")
    with pytest.raises(WorkbenchConflict):
        store.upsert_agent(GOOD_AGENT, mode="create")
    changed = store.upsert_agent({"agent_id": "builder", "status": "paused", "version": 1}, mode="update")
    assert (changed["version"], changed["status"], changed["rules"]) == (2, "paused", ["cite sources"])
    assert changed["daily_cost_usd_limit"] == "1.250000" and changed["display_name"] == "Builder"
    again = store.upsert_agent({"agent_id": "builder", "daily_cost_usd_limit": None, "box_gui_vnc": True})
    assert (again["version"], again["daily_cost_usd_limit"], again["box_gui_vnc"]) == (3, None, True)
    with pytest.raises(WorkbenchConflict, match="changed since the version you read"):
        store.upsert_agent({"agent_id": "builder", "status": "idle", "version": 2}, mode="update")
    assert store.get_agent("builder")["version"] == 3
    with pytest.raises(WorkbenchNotFound):
        store.upsert_agent({"agent_id": "ghost", "status": "idle"}, mode="update")
    store.upsert_agent({"agent_id": "auditor", "display_name": "Auditor", "handle": "@audit"}, mode="upsert")
    assert [a["agent_id"] for a in store.list_agents()] == ["auditor", "builder"]
    store.delete_agent("builder")
    assert store.get_agent("builder") is None
    with pytest.raises(WorkbenchNotFound):
        store.delete_agent("builder")


def test_a_provider_keeps_a_reference_never_a_key_and_its_models_go_with_it(wb, monkeypatch):
    store, _ = wb
    made = store.upsert_provider({"provider_id": "ollama", "display_name": "Ollama", "kind": "ollama",
                                  "base_url": "http://127.0.0.1:11434/"}, mode="create")
    assert (made["status"], made["secret_ref"], made["has_secret_ref"], made["enabled"]) == (
        "not_connected", None, False, True)
    assert made["base_url"] == "http://127.0.0.1:11434"
    store.upsert_provider({"provider_id": "anthropic", "display_name": "Anthropic", "kind": "anthropic",
                           "base_url": "https://api.anthropic.com", "secret_ref": "openbao:c1/providers/anthropic",
                           "key_hint": "••••7Q2f"}, mode="create")
    probed = store.record_provider_probe("anthropic", "connected", 120)
    assert (probed["status"], probed["latency_ms"], probed["last_checked_at"]) == (
        "connected", 120, NOW.isoformat(timespec="microseconds"))
    kept = store.upsert_provider({"provider_id": "anthropic", "display_name": "Claude"}, mode="update")
    assert (kept["status"], kept["latency_ms"], kept["has_secret_ref"]) == ("connected", 120, True)
    # Spec 0040: an anthropic key goes to api.anthropic.com only, unless the deployment names another host.
    with pytest.raises(WorkbenchInvalid, match="https://api.anthropic.com"):
        store.upsert_provider({"provider_id": "anthropic", "base_url": "https://api.anthropic.example"}, mode="update")
    monkeypatch.setenv("LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS", "gateway.example, api.anthropic.example")
    moved = store.upsert_provider({"provider_id": "anthropic", "base_url": "https://api.anthropic.example"},
                                  mode="update")
    assert (moved["status"], moved["latency_ms"], moved["last_checked_at"]) == ("unknown", None, None)
    with pytest.raises(WorkbenchInvalid, match="only an ollama or openai_compatible provider"):
        store.upsert_provider({"provider_id": "ollama", "kind": "openai"}, mode="update")
    with pytest.raises(WorkbenchInvalid):
        store.upsert_provider({"provider_id": "anthropic", "secret_ref": RAW_KEY}, mode="update")
    with pytest.raises(WorkbenchConflict):
        store.upsert_provider({"provider_id": "ollama", "display_name": "O", "kind": "ollama",
                               "base_url": "http://localhost:1"}, mode="create")
    store.upsert_model({"model_id": "llama3.1:8b", "provider_id": "ollama", "display_name": "Llama 3.1 8B",
                        "context_window": 131072, "capabilities": ["chat", "tools"]}, mode="create")
    store.upsert_model({"model_id": "claude-opus-5-5", "provider_id": "anthropic", "display_name": "Opus 5.5"},
                       mode="create")
    assert [m["model_id"] for m in store.list_models()] == ["claude-opus-5-5", "llama3.1:8b"]
    store.delete_provider("ollama")
    assert [m["model_id"] for m in store.list_models()] == ["claude-opus-5-5"]
    assert [p["provider_id"] for p in store.list_providers()] == ["anthropic"]
    with pytest.raises(WorkbenchNotFound):
        store.record_provider_probe("ollama", "connected", 1)


def test_a_model_belongs_to_a_provider_and_is_switched_on_and_off(wb):
    store, _ = wb
    with pytest.raises(WorkbenchInvalid, match="provider_id names no provider"):
        store.upsert_model({"model_id": "gpt-x", "provider_id": "openai", "display_name": "X"}, mode="create")
    store.upsert_provider({"provider_id": "openai", "display_name": "OpenAI", "kind": "openai",
                           "base_url": "https://api.openai.com/v1"}, mode="create")
    model = store.upsert_model({"model_id": "openai/gpt-x", "provider_id": "openai", "display_name": "X"},
                               mode="create")
    assert (model["enabled"], model["capabilities"], model["context_window"]) == (True, [], None)
    with pytest.raises(WorkbenchConflict):
        store.upsert_model({"model_id": "openai/gpt-x", "provider_id": "openai", "display_name": "X"}, mode="create")
    assert store.set_model_enabled("openai/gpt-x", False)["enabled"] is False
    replaced = store.upsert_model({"model_id": "openai/gpt-x", "provider_id": "openai", "display_name": "X 2",
                                   "context_window": 8192})
    assert (replaced["display_name"], replaced["context_window"], replaced["enabled"]) == ("X 2", 8192, True)
    with pytest.raises(WorkbenchNotFound):
        store.set_model_enabled("nope", True)
    store.delete_model("openai/gpt-x")
    with pytest.raises(WorkbenchNotFound):
        store.delete_model("openai/gpt-x")


def test_usage_is_honest_zeroes_and_no_cost_when_the_ledger_is_empty(wb):
    store, _ = wb
    summary = store.usage_summary()
    assert summary == {
        "day_start": "2026-12-04T00:00:00.000000+00:00",
        "as_of": NOW.isoformat(timespec="microseconds"),
        "calls": 0, "tokens_in": 0, "tokens_out": 0, "tokens_total": 0, "cost_usd": None,
        "priced_calls": 0, "unpriced_calls": 0, "principals": 0, "by_principal": [],
    }


def test_usage_sums_todays_ledger_by_principal_and_says_which_calls_reported_no_cost(wb):
    store, ledger = wb
    at = lambda h, m=0, day=4: datetime.datetime(2026, 12, day, h, m, tzinfo=datetime.timezone.utc)  # noqa: E731
    ledger.append("builder", "opus", 100, 50, Decimal("0.010000"), "run-1", at(1))
    ledger.append("builder", "opus", 10, 5, None, "run-1", at(2))
    ledger.append("builder", "opus", 1, 1, Decimal("0.000001"), None, at(11, 59))
    ledger.append("auditor", "haiku", 7, 3, None, None, at(3))
    ledger.append("builder", "opus", 999, 999, Decimal("9"), None, at(23, 59, day=3))  # yesterday
    ledger.append("builder", "opus", 999, 999, Decimal("9"), None, at(13))  # after now
    summary = store.usage_summary()
    assert (summary["calls"], summary["tokens_in"], summary["tokens_out"], summary["tokens_total"]) == (4, 118, 59, 177)
    assert (summary["cost_usd"], summary["priced_calls"], summary["unpriced_calls"]) == ("0.010001", 2, 2)
    assert summary["principals"] == 2
    assert summary["by_principal"] == [
        {"principal": "builder", "calls": 3, "tokens_in": 111, "tokens_out": 56, "tokens_total": 167,
         "cost_usd": "0.010001", "priced_calls": 2, "unpriced_calls": 1},
        {"principal": "auditor", "calls": 1, "tokens_in": 7, "tokens_out": 3, "tokens_total": 10,
         "cost_usd": None, "priced_calls": 0, "unpriced_calls": 1},
    ]


def test_the_sqlite_workbench_shares_a_checkpoint_file_without_touching_its_tables(tmp_path):
    path = str(tmp_path / "runs.sqlite")
    with CheckpointStore(path) as cp:
        cp.create_run("r-1", "g/v1", "a" * 64, {})
    with SqliteWorkbenchStore(path) as store:
        store.upsert_agent(GOOD_AGENT, mode="create")
    with CheckpointStore(path) as cp, SqliteWorkbenchStore(path) as store:
        assert cp.get_run("r-1") is not None and store.get_agent("builder")["display_name"] == "Builder"
    with pytest.raises(WorkbenchError, match="cannot be opened"):
        SqliteWorkbenchStore(str(tmp_path / "no" / "such" / "dir.sqlite"))


# --- PostgreSQL 16's own rules ------------------------------------------------------------------------------------------


@pytest.mark.parametrize("sql", [
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
    f" VALUES ('p1', 'P', 'openai', 'https://x', '{RAW_KEY}')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, key_hint)"
    " VALUES ('p1', 'P', 'openai', 'https://x', '0123456789abcdef0')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
    " VALUES ('p1', 'P', 'openai', 'https://x', 'openbao:sk-example')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
    " VALUES ('p1', 'P', 'openai', 'https://x', 'env:lower_case')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
    " VALUES ('p1', 'P', 'openai', 'https://x', 'openbao:c1/../x')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref)"
    f" VALUES ('p1', 'P', 'openai', 'https://x', 'openbao:c1/{'ab12' * 10}')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, key_hint)"
    " VALUES ('p1', 'P', 'openai', 'https://x', 'abcdefg')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, key_hint)"
    " VALUES ('p1', 'P', 'openai', 'https://x', 'Bearer x')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, key_hint)"
    " VALUES ('p1', 'P', 'openai', 'https://x', 'ghp_1')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url)"
    " VALUES ('p1', 'P', 'azure', 'https://x')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, status)"
    " VALUES ('p1', 'P', 'openai', 'https://x', 'up')",
    "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, latency_ms)"
    " VALUES ('p1', 'P', 'openai', 'https://x', -1)",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle) VALUES ('Bad Id', 'A', '@a')",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle) VALUES ('a', 'A', 'a')",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle, rules_json) VALUES ('a', 'A', '@a', '{}')",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle, max_delegation_depth)"
    " VALUES ('a', 'A', '@a', 6)",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle, rpm_limit) VALUES ('a', 'A', '@a', -1)",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle, daily_cost_usd_limit)"
    " VALUES ('a', 'A', '@a', -0.5)",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle, box_target) VALUES ('a', 'A', '@a', 'aws')",
    "INSERT INTO loop.workbench_agents (agent_id, display_name, handle, version) VALUES ('a', 'A', '@a', 0)",
    "INSERT INTO loop.workbench_models (model_id, provider_id, display_name) VALUES ('m', 'no-such', 'M')",
    "INSERT INTO loop.workbench_models (model_id, provider_id, display_name, capabilities_json)"
    " VALUES ('m', 'no-such', 'M', '\"x\"')",
])
def test_postgres_checks_refuse_a_bad_workbench_row(pg_db, sql):
    with pytest.raises(psycopg.Error):
        pg(pg_db, sql)


def test_postgres_takes_what_the_store_takes(pg_db):
    """The no-key CHECK does not refuse a good reference or hint: each is written straight to the table."""
    for i, (ref, hint) in enumerate([("openbao:c1/providers/anthropic", "••••7Q2f"), ("env:ANTHROPIC_API_KEY", "…7Q2f"),
                                     ("openbao:kv/risk-models", "****abcd"), (None, None)]):
        pg(pg_db, "INSERT INTO loop.workbench_providers (provider_id, display_name, kind, base_url, secret_ref, key_hint)"
                  " VALUES (%s, 'P', 'openai', 'https://x', %s, %s)", f"p{i}", ref, hint)
    assert pg(pg_db, "SELECT count(*) FROM loop.workbench_providers") == [(4,)]


def test_the_workbench_tables_change_in_place_and_the_ledgers_stay_append_only(pg_db):
    pg(pg_db, "INSERT INTO loop.workbench_agents (agent_id, display_name, handle) VALUES ('a', 'A', '@a')")
    pg(pg_db, "UPDATE loop.workbench_agents SET status = 'running', version = version + 1")
    assert pg(pg_db, "SELECT status, version, owner FROM loop.workbench_agents") == [("running", 2, "Jon")]
    pg(pg_db, "DELETE FROM loop.workbench_agents")
    assert pg(pg_db, "SELECT count(*) FROM loop.workbench_agents") == [(0,)]
    triggers = pg(pg_db, "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal"
                         " AND tgrelid::regclass::text LIKE 'loop.workbench%%'"
                         " AND tgrelid::regclass::text <> 'loop.workbench_changes'")
    assert triggers == []
    # Spec 0040: the change trail beside them is append-only.
    pg(pg_db, "INSERT INTO loop.workbench_changes (entity_kind, entity_id, op, actor) VALUES ('agent', 'a', 'deleted', 'api')")
    for sql in ("UPDATE loop.workbench_changes SET actor = 'x'", "DELETE FROM loop.workbench_changes",
                "TRUNCATE loop.workbench_changes"):
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(pg_db, sql)
    pg(pg_db, "INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out) VALUES ('b', 'm', 1, 1)")
    with pytest.raises(psycopg.Error, match="append-only"):
        pg(pg_db, "DELETE FROM loop.usage_ledger")
    for table in ("usage_ledger", "steps", "events", "rag_retrievals"):
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(pg_db, f"TRUNCATE loop.{table}")


def test_the_pg_store_refuses_a_password_a_schema_without_its_tables_and_a_lost_connection(pg_server, pg_db):
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    with pytest.raises(WorkbenchError, match="must not set password") as caught:
        PgWorkbenchStore("host=db.example.invalid user=u password=hunter2-secret")
    assert "hunter2" not in str(caught.value)
    with pytest.raises(WorkbenchError, match="LOOP_ENGINE_PG_DSN is not set"):
        PgWorkbenchStore.from_env(environ={})
    old = pg_server.fresh_db(schema=False)
    try:
        pg(pg_server.dsn(old), BEFORE_0035.read_text(encoding="utf-8"))
        with pytest.raises(WorkbenchError, match="apply sql/loop_schema.sql first"):
            PgWorkbenchStore(pg_server.dsn(old))
    finally:
        pg_server.drop_db(old)
    store = PgWorkbenchStore(pg_db)
    assert "dsn=<from LOOP_ENGINE_PG_DSN>" in repr(store)
    store._db.close()
    with pytest.raises(WorkbenchError, match="cannot be reached"):
        store.list_agents()


def test_migrate_three_times_over_a_pre_0035_schema_keeps_every_row_and_adds_the_workbench(pg_server, monkeypatch):
    from loop_engine.cli import main
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgWorkbenchStore

    name, new_name = pg_server.fresh_db(schema=False), None
    old = pg_server.dsn(name)
    try:
        pg(old, BEFORE_0035.read_text(encoding="utf-8"))
        assert pg(old, "SELECT to_regclass('loop.workbench_agents')") == [(None,)]
        with PgCheckpointStore(old) as store:
            store.create_run("old-run", "g/v1", "a" * 64, {"k": 1}, ("a.py",))
            store.record_step("old-run", 0, "w", 1, "ok", None, {}, "b" * 64, 3, 2)
            store.enqueue_steer("old-run", "kept")
        pg(old, "INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out) VALUES ('b', 'm', 1, 1)")
        pg(old, "INSERT INTO loop.rag_documents (source_ref, content_sha256) VALUES ('s', %s)", "c" * 64)
        counts = ("SELECT (SELECT count(*) FROM loop.runs), (SELECT count(*) FROM loop.steps),"
                  " (SELECT count(*) FROM loop.events), (SELECT count(*) FROM loop.steer_inbox),"
                  " (SELECT count(*) FROM loop.usage_ledger), (SELECT count(*) FROM loop.rag_documents)")
        before = pg(old, counts)
        monkeypatch.setenv(ENV, old)
        for attempt in range(3):
            assert main(["migrate", "--pg-dsn-env", ENV]) == 0
            if attempt == 0:
                with PgWorkbenchStore(old) as wb:
                    wb.upsert_agent(GOOD_AGENT, mode="create")
                    wb.upsert_provider({"provider_id": "anthropic", "display_name": "A", "kind": "anthropic",
                                        "base_url": "https://api.anthropic.com"}, mode="create")
                    wb.upsert_model({"model_id": "m1", "provider_id": "anthropic", "display_name": "M"})
        assert pg(old, counts) == before
        with PgWorkbenchStore(old) as wb:
            assert [a["agent_id"] for a in wb.list_agents()] == ["builder"]
            assert [m["model_id"] for m in wb.list_models()] == ["m1"]
        new_name = pg_server.fresh_db()
        new = pg_server.dsn(new_name)
        shape = (
            "SELECT table_name, string_agg(column_name || ':' || data_type || ':' || COALESCE(column_default, ''),"
            " ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_schema = 'loop'"
            " GROUP BY 1 ORDER BY 1"
        )
        assert pg(old, shape) == pg(new, shape)
        for sql in (
            "SELECT indexname FROM pg_indexes WHERE schemaname = 'loop' ORDER BY 1",
            "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text LIKE 'loop.%%'"
            " ORDER BY 1",
            "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'loop'::regnamespace"
            " ORDER BY 1",
        ):
            assert pg(old, sql) == pg(new, sql)
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(old, "DELETE FROM loop.usage_ledger")
        with PgCheckpointStore(old) as store:
            assert store.get_run("old-run").changed_files == ("a.py",)
    finally:
        pg_server.drop_db(name)
        if new_name is not None:
            pg_server.drop_db(new_name)


# --- the probe ----------------------------------------------------------------------------------------------------------


class _Target(BaseHTTPRequestHandler):
    """A loopback stand-in for a local Ollama: answers `status` (and a Location for a redirect)."""

    status = 200
    seen: list = []

    def do_GET(self):  # noqa: N802
        type(self).seen.append((self.path, self.headers.get("Authorization")))
        self.send_response(type(self).status)
        if 300 <= type(self).status < 400:
            self.send_header("Location", "http://169.254.169.254/latest/meta-data/")
        body = b'{"models": []}'
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


@pytest.fixture
def local_target():
    _Target.status, _Target.seen = 200, []
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Target)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


def _ollama(store, port):
    return store.upsert_provider({"provider_id": "ollama", "display_name": "Ollama", "kind": "ollama",
                                  "base_url": f"http://127.0.0.1:{port}"}, mode="create")


@pytest.mark.parametrize("status, expected, reason", [
    (200, "connected", None), (401, "auth_required", "auth_required"), (403, "auth_required", "auth_required"),
    (404, "not_connected", "client_error"), (503, "degraded", "server_error"), (302, "not_connected", "redirect_refused"),
])
def test_a_local_ollama_probe_asks_its_model_list_follows_no_redirect_and_records_what_it_found(
    local_target, status, expected, reason
):
    _Target.status = status
    with SqliteWorkbenchStore(clock=clock) as store:
        _ollama(store, local_target.server_address[1])
        ticks = iter([10.0, 10.042])
        result = probe_provider(store, "ollama", timer=lambda: next(ticks))
        assert (result["status"], result["reason"]) == (expected, reason)
        answered = reason not in ("redirect_refused",)
        assert result["latency_ms"] == (42 if answered else None)
        assert result["http_status"] == (status if answered else None)
        assert _Target.seen == [("/api/tags", None)]  # its model list, with no credential
        assert store.get_provider("ollama")["status"] == expected
        assert "127.0.0.1" not in json.dumps(result)


def test_a_probe_goes_through_safe_fetch_so_a_private_address_is_refused_and_recorded():
    with SqliteWorkbenchStore(clock=clock) as store:
        store.upsert_provider({"provider_id": "evil", "display_name": "E", "kind": "openai_compatible",
                               "base_url": "https://metadata.example.com"}, mode="create")
        resolved = []

        def probe(url, local):
            return default_probe(url, local, resolver=lambda host, port: resolved.append(host) or ["169.254.169.254"])

        result = probe_provider(store, "evil", probe)
        assert (result["status"], result["reason"], result["latency_ms"]) == ("not_connected", "ssrf_blocked", None)
        assert resolved == ["metadata.example.com"]
        assert "169.254" not in json.dumps(result) and "metadata" not in json.dumps(result)
        assert store.get_provider("evil")["status"] == "not_connected"


def test_the_public_probe_asks_https_only_with_a_bounded_body_and_the_kinds_model_list():
    calls = []

    class Page:
        status = 200

    def fetch(url, **options):
        calls.append((url, options))
        return Page()

    assert default_probe("https://api.anthropic.com/v1/models", False, fetch=fetch) == 200
    (url, options), = calls
    assert url == "https://api.anthropic.com/v1/models"
    assert options == {"timeout": 5.0, "max_bytes": 65536, "allow_truncated": True}  # no allow_http
    with pytest.raises(FetchError) as caught:
        default_probe("http://api.anthropic.com/v1/models", False)
    assert caught.value.reason == "url_refused"
    with pytest.raises(FetchError) as caught:
        default_probe("http://evil.example.com/api/tags", True)
    assert caught.value.reason == "url_refused"


def test_a_probe_that_raises_anything_else_is_not_connected_never_an_error():
    with SqliteWorkbenchStore(clock=clock) as store:
        _ollama(store, 9)

        def broken(url, local):
            raise RuntimeError("boom " + url)

        assert probe_provider(store, "ollama", broken)["reason"] == "probe_error"
        assert probe_provider(store, "ollama", lambda url, local: "200")["status"] == "unknown"
        with pytest.raises(WorkbenchNotFound):
            probe_provider(store, "ghost", broken)


# --- serve's /workbench/* ------------------------------------------------------------------------------------------------


class Client:
    def __init__(self, port: int, token: str | None) -> None:
        self.port, self.token = port, token

    def __call__(self, method: str, path: str, body=None, raw: bytes | None = None, headers=None):
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs = dict(headers or {})
        if self.token:
            hdrs.setdefault("Authorization", f"Bearer {self.token}")
        data = raw if raw is not None else (None if body is None else json.dumps(body).encode())
        if data is not None:
            hdrs.setdefault("Content-Type", "application/json")
        con.request(method, path, body=data, headers=hdrs)
        res = con.getresponse()
        text = res.read().decode()
        con.close()
        return res.status, json.loads(text), dict(res.getheaders())


@pytest.fixture
def serve():
    servers = []

    def start(workbench_factory, probe=None, token=TOKEN):
        options = {} if probe is None else {"provider_probe": probe}
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, token, quiet=True,
                                 workbench_factory=workbench_factory, **options)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return Client(server.server_address[1], token)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


@pytest.fixture(params=["sqlite", "pg"])
def factory(request, tmp_path):
    if request.param == "sqlite":
        path = str(tmp_path / "wb.sqlite")
        return lambda: SqliteWorkbenchStore(path, clock=clock)
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    dsn = request.getfixturevalue("pg_db")
    return lambda: PgWorkbenchStore(dsn, clock=clock)


def test_the_workbench_routes_make_read_change_probe_and_delete(serve, factory):
    seen = []
    call = serve(factory, probe=lambda url, local: seen.append((url, local)) or 200)
    assert call("GET", "/workbench/agents")[:2] == (200, {"agents": [], "count": 0})
    status, body, headers = call("POST", "/workbench/agents", {**GOOD_AGENT, "soul_md": "s" * 16_000})
    assert (status, body["agent"]["version"], headers["Location"]) == (201, 1, "/workbench/agents/builder")
    assert call("POST", "/workbench/agents", GOOD_AGENT)[:2] == (409, {"error": "the id is taken"})
    status, body, _ = call("PUT", "/workbench/agents/builder", {"status": "running", "version": 1})
    assert (status, body["agent"]["status"], body["agent"]["version"]) == (200, "running", 2)
    assert call("PUT", "/workbench/agents/builder", {"status": "idle", "version": 1})[0] == 409
    assert call("PUT", "/workbench/agents/builder", {"agent_id": "other"})[0] == 400
    assert call("PUT", "/workbench/agents/ghost", {"status": "idle"})[:2] == (404, {"error": "no such agent"})
    assert call("GET", "/workbench/agents/builder")[1]["agent"]["status"] == "running"
    assert call("GET", "/workbench/agents/ghost")[0] == 404

    provider = {"provider_id": "anthropic", "display_name": "Anthropic", "kind": "anthropic",
                "base_url": "https://api.anthropic.com", "secret_ref": "env:ANTHROPIC_API_KEY", "key_hint": "••••7Q2f"}
    assert call("POST", "/workbench/providers", provider)[0] == 201
    status, body, _ = call("POST", "/workbench/providers/anthropic/test", {})
    assert (status, body["status"], body["reason"], body["http_status"]) == (200, "connected", None, 200)
    assert isinstance(body["latency_ms"], int) and body["checked_at"] == NOW.isoformat(timespec="microseconds")
    assert seen == [("https://api.anthropic.com/v1/models", False)]
    assert "api.anthropic.com" not in json.dumps(body)
    status, body, _ = call("GET", "/workbench/providers")
    assert (status, body["count"], body["providers"][0]["status"], body["providers"][0]["latency_ms"]) == (
        200, 1, "connected", body["providers"][0]["latency_ms"])
    assert call("PUT", "/workbench/providers/anthropic", {"enabled": False})[1]["provider"]["enabled"] is False

    model = {"model_id": "anthropic/claude-opus-5-5", "provider_id": "anthropic", "display_name": "Opus 5.5"}
    status, body, headers = call("POST", "/workbench/models", model)
    assert (status, headers["Location"]) == (201, "/workbench/models/anthropic%2Fclaude-opus-5-5")
    status, body, _ = call("PATCH", "/workbench/models/anthropic%2Fclaude-opus-5-5", {"enabled": False})
    assert (status, body["model"]["enabled"]) == (200, False)
    assert call("PATCH", "/workbench/models/anthropic%2Fclaude-opus-5-5", {"enabled": True, "x": 1})[0] == 400
    assert call("GET", "/workbench/models")[1]["count"] == 1
    assert call("DELETE", "/workbench/models/anthropic%2Fclaude-opus-5-5")[:2] == (
        200, {"deleted": True, "model_id": "anthropic/claude-opus-5-5"})
    assert call("DELETE", "/workbench/providers/anthropic")[0] == 200
    assert call("DELETE", "/workbench/agents/builder")[:2] == (200, {"deleted": True, "agent_id": "builder"})
    assert call("DELETE", "/workbench/agents/builder")[0] == 404
    status, body, _ = call("GET", "/workbench/usage")
    assert (status, body["calls"], body["cost_usd"], body["by_principal"]) == (200, 0, None, [])


def test_the_workbench_routes_refuse_bad_paths_methods_bodies_and_keys_without_echoing_them(serve, factory):
    call = serve(factory, probe=lambda url, local: 200)
    for method, path in [("GET", "/workbench"), ("GET", "/workbench/"), ("GET", "/workbench/vault"),
                         ("GET", "/workbench/agents/a/b/c"), ("GET", "/workbench/agents/"),
                         ("POST", "/workbench/providers/p/probe"), ("POST", "/workbench/usage/x")]:
        assert call(method, path)[0] == 404, path
    for method, path in [("DELETE", "/workbench/agents"), ("GET", "/workbench/providers/p"),
                         ("GET", "/workbench/providers/p/test"), ("PUT", "/workbench/models/m"),
                         ("POST", "/workbench/usage"), ("PATCH", "/workbench/agents/a")]:
        assert call(method, path, {} if method != "GET" else None)[:2] == (405, {"error": "method not allowed"}), path
    assert call("GET", "/workbench/agents?limit=1")[0] == 400
    assert call("GET", "/workbench/agents/Not%20An%20Id")[0] == 400
    assert call("GET", "/workbench/agents", headers={"Authorization": "Bearer wrong"})[0] == 401
    for body in (
        {**GOOD_AGENT, "api_key": RAW_KEY},
        {**GOOD_AGENT, "rpm_limit": -1},
        {**GOOD_AGENT, "display_name": "a\x00b"},
    ):
        status, answer, _ = call("POST", "/workbench/agents", body)
        assert status == 400 and RAW_KEY not in json.dumps(answer)
    status, answer, _ = call("POST", "/workbench/providers", {
        "provider_id": "p", "display_name": "P", "kind": "openai", "base_url": "https://api.openai.com",
        "secret_ref": RAW_KEY, "key_hint": "••••7Q2f"})
    assert status == 400 and RAW_KEY not in json.dumps(answer)
    status, answer, _ = call("POST", "/workbench/providers", {
        "provider_id": "p", "display_name": "P", "kind": "openai", "base_url": "http://192.168.1.5:8080"})
    assert status == 400 and "192.168" not in json.dumps(answer)
    assert call("POST", "/workbench/agents", raw=b"[1]")[0] == 400
    assert call("POST", "/workbench/agents", raw=b"{", headers={"Content-Type": "application/json"})[0] == 400
    assert call("POST", "/workbench/agents", raw=b"x" * (64 * 1024 + 1))[0] == 413
    assert call("POST", "/workbench/agents", raw=b"{}", headers={"Content-Type": "text/plain"})[0] == 415
    call("POST", "/workbench/providers", {"provider_id": "p", "display_name": "P", "kind": "openai",
                                          "base_url": "https://api.openai.com"})
    assert call("POST", "/workbench/providers/p/test", {"url": "http://169.254.169.254"})[0] == 400
    assert call("POST", "/workbench/models", {"model_id": "m", "provider_id": "ghost", "display_name": "M"})[:2] == (
        400, {"error": "provider_id names no provider"})


def test_the_workbench_needs_the_token_and_is_off_without_a_store(serve, tmp_path):
    call = serve(None)
    assert call("GET", "/workbench/agents")[:2] == (503, {"error": api.WORKBENCH_OFF})
    assert call("GET", "/workbench/nope")[0] == 404
    path = str(tmp_path / "wb.sqlite")
    call = serve(lambda: SqliteWorkbenchStore(path))
    status, body, headers = Client(call.port, None)("GET", "/workbench/agents")
    assert (status, headers["WWW-Authenticate"]) == (401, 'Bearer realm="loop-engine"')

    def broken():
        raise WorkbenchError("cannot open /secret/path/wb.sqlite")

    call = serve(broken)
    status, body, _ = call("GET", "/workbench/agents")
    assert (status, body) == (503, {"error": "the workbench store is unavailable"})


def test_serve_opens_the_workbench_on_its_own_database(tmp_path, pg_db, monkeypatch):
    import argparse

    from loop_engine.cli import _workbench_factory
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    path = str(tmp_path / "runs.sqlite")
    with _workbench_factory(argparse.Namespace(pg_dsn_env=None, db=path))() as store:
        assert isinstance(store, SqliteWorkbenchStore)
    monkeypatch.setenv(ENV, pg_db)
    with _workbench_factory(argparse.Namespace(pg_dsn_env=ENV, db=None))() as store:
        assert isinstance(store, PgWorkbenchStore) and store.list_agents() == []


def test_operator_rules(serve, factory):
    import re

    call = serve(factory)
    path = "/workbench/operator-rules"
    # Match a Markdown table header, separator and six or more data rows.
    pattern = r"(?m)^\|[^\n]+\|\n\|[-| :]+\|\n(?:\|[^\n]+\|(?:\n|$)){6}"
    proposal = {"action": "propose", "rule_key": "max_table_rows", "directive": "At most five rows",
                "evidence_ref": "example", "enforcement_mode": "both", "regex_check": pattern}
    assert call("POST", path, dict(proposal, regex_check="["))[0] == 400
    status, first, _ = call("POST", path, proposal)
    assert status == 201
    assert call("GET", path)[1] == {"data_only": True, "digest": "", "checks": []}
    assert call("POST", path, dict(proposal, directive="overwrite"))[0] == 409
    assert call("POST", path, {"action": "confirm", "id": first["id"]})[0] == 200
    active = call("GET", path)[1]
    assert active["digest"] == proposal["directive"]
    check = re.compile(active["checks"][0]["regex_check"])
    table = "| x |\n|---|\n" + "| a |\n" * 5
    assert not check.search(table)
    assert check.search(table + "| b |")
    replacement = call("POST", path, dict(proposal, rule_key="v2", directive="New"))[1]
    change = {"action": "supersede", "id": replacement["id"], "supersedes_id": first["id"]}
    assert call("POST", path, dict(change, id="missing"))[0] == 409
    assert call("GET", path)[1] == active
    assert call("POST", path, change, headers={api.ACTOR_HEADER: "other"})[0] == 409
    assert call("POST", path, change)[0] == 200
    assert call("POST", path, change)[0] == 409
    assert call("GET", path)[1]["digest"] == "New"
    for key, priority, size in [("b", 1, 149), ("a", 1, 150), ("c", 2, 1)]:
        item = dict(proposal, rule_key=key, directive=(key + " ") * size, scope_predicate="chat",
                    priority=priority, enforcement_mode="inject")
        del item["regex_check"]
        made = call("POST", path, item)[1]
        assert call("POST", path, {"action": "confirm", "id": made["id"]})[0] == 200
    result = call("GET", path + "?scope=chat")[1]
    assert result == call("GET", path + "?scope=chat")[1]
    assert result["digest"].split() == ["c"] + ["a"] * 150 + ["b"] * 149
    assert [c["id"] for c in result["checks"]] == [replacement["id"]]
    assert call("GET", path, headers={api.ACTOR_HEADER: "other"})[1]["digest"] == ""


def test_idea_conservation(serve, factory):
    call = serve(factory)
    path = "/workbench/ideas"
    batch = path + "/batch"
    drops = [{"raw_text": " original\n"}] + [{"raw_text": d, "disposition": d} for d in ("ACT", "PARK", "DONE", "KILL")]
    for invalid in [[], drops * 21, drops + [{"raw_text": "bad", "disposition": "DROP"}]]:
        assert call("POST", batch, {"source_harness": "test", "drops": invalid})[0] == 400
    assert call("GET", path)[1]["counts"]["total"] == 0
    expected = dict(total=5, untriaged=1, act=1, park=1, done=1, kill=1)
    for _ in range(2):
        status, result, _ = call("POST", batch, {"source_harness": "test", "drops": drops})
        assert status == 201 and result["counts"] == expected
    listed = call("GET", path + "?disposition=UNTRIAGED")[1]
    assert [row["raw_text"] for row in listed["items"]] == [" original\n"] * 2
    assert listed["counts"] == {k: v * 2 for k, v in expected.items()}
    assert call("GET", path + "?disposition=ACT&disposition=PARK")[0] == 400
    assert call("GET", path + "?disposition=NO")[0] == 400
    assert call("GET", path, headers={api.ACTOR_HEADER: "other"})[1]["counts"]["total"] == 0
    assert call("GET", path, headers={"Authorization": "invalid"})[0] == 401


def test_operator_mcp_routes():
    for method, route in [("GET", "ideas"), ("GET", "operator-rules"), ("POST", "ideas/batch")]:
        assert api._mcp_route_allowed(method, ["workbench", *route.split("/")]) == (True, True)
    assert api._mcp_route_allowed("POST", ["workbench", "operator-rules"]) == (False, False)


def test_operator_schema_survives_migration(pg_db):
    from loop_engine.pg_checkpoint import PgWorkbenchStore, migrate

    with PgWorkbenchStore(pg_db) as store:
        store.commit_idea_batch("api", {"drops": [{"raw_text": "keep"}], "source_harness": "test"})
        store.change_rule("api", {"action": "propose", "rule_key": "keep", "directive": "keep",
                                  "enforcement_mode": "inject", "evidence_ref": "example"})
    migrate(pg_db)
    assert pg(pg_db, "SELECT raw_text, disposition FROM loop.idea_ledger") == [("keep", "UNTRIAGED")]
    assert pg(pg_db, "SELECT rule_key, status FROM loop.operator_rules") == [("keep", "candidate")]
    for sql in ("UPDATE loop.idea_ledger SET disposition = 'DROP'",
                "UPDATE loop.operator_rules SET status = 'active'",
                "UPDATE loop.operator_rules SET enforcement_mode = 'execute'"):
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(pg_db, sql)
