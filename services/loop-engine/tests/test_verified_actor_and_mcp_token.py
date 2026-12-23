"""D-0073 rule 5 / S3-P1: verified X-Central-Hub-Actor attribution and route-narrowed mcp_token in loop-engine.

Covers:
1. Trusted X-Central-Hub-Actor header unconditionally overrides caller-supplied body `actor` on `/workbench/facts`
   and all `/workbench/tasks*` mutations, recording the normalized work actor and exact `verified_actor` metadata.
2. `/runs/<id>/steer` and `/runs/<id>/answer` record the verified X-Central-Hub-Actor in the run's event ledger and
   refuse malformed headers (400).
3. Route-narrowed `mcp_token` (`--mcp-token-env`) permits only hub-mcp's routes, denies `/workbench/secrets*` and all
   non-MCP workbench admin routes (`403 mcp_token_route_forbidden`), and requires a verified `mcp:*`
   `X-Central-Hub-Actor` header on every mutating call (`403 verified_actor_required`).
"""

from __future__ import annotations

import datetime
import hashlib
import threading

import pytest
from test_workbench import Client

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.work_store import SqliteWorkStore, work_actor_from_header
from loop_engine.workbench import SqliteWorkbenchStore

NOW = datetime.datetime(2026, 12, 23, 6, 0, tzinfo=datetime.timezone.utc)
ADMIN_TOKEN = "adm-" + "a" * 24 + "-not-a-real-token"
WORKER_TOKEN = "wrk-" + "w" * 24 + "-not-a-real-token"
MCP_TOKEN = "mcp-" + "m" * 24 + "-not-a-real-token"
SHA = hashlib.sha256(b"s3-p1-evidence").hexdigest()


def clock():
    return NOW


def fact_body(**extra):
    return {
        "subject": "svc:hub-mcp",
        "predicate": "status",
        "object": "hardened",
        "trust_grade": "measured_live",
        "evidence_kind": "probe",
        "evidence_ref": "probe:s3-p1",
        "evidence_sha256": SHA,
        **extra,
    }


@pytest.fixture
def live_server(tmp_path):
    db_path = str(tmp_path / "s3p1.sqlite")
    store_factory = lambda: CheckpointStore(db_path)  # noqa: E731
    wb_factory = lambda: SqliteWorkbenchStore(db_path, clock=clock)  # noqa: E731
    work_factory = lambda: SqliteWorkStore(db_path, clock=clock)  # noqa: E731
    facts_factory = lambda: SqliteRuntimeFactsStore(db_path, clock=clock)  # noqa: E731

    with store_factory() as store:
        store.create_run("run-ask", "g/v1", "0" * 64, {}, dry_run=True)
        store.pause_for_ask("run-ask", "signoff", "Proceed?", 0)

    httpd = api.make_server(
        store_factory,
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        quiet=True,
        workbench_factory=wb_factory,
        work_factory=work_factory,
        facts_factory=facts_factory,
        worker_token=WORKER_TOKEN,
        mcp_token=MCP_TOKEN,
    )
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        port = httpd.server_address[1]
        yield {
            "admin": Client(port, ADMIN_TOKEN),
            "mcp": Client(port, MCP_TOKEN),
            "worker": Client(port, WORKER_TOKEN),
            "store_factory": store_factory,
        }
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_mcp_token_startup_guardrails():
    with pytest.raises(api.StartupError, match="bearer-token-env"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, None, mcp_token=MCP_TOKEN)
    with pytest.raises(api.StartupError, match="at least 16"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, mcp_token="short")
    with pytest.raises(api.StartupError, match="not the bearer token"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, mcp_token=ADMIN_TOKEN)
    with pytest.raises(api.StartupError, match="not equal the worker token"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, worker_token=WORKER_TOKEN, mcp_token=WORKER_TOKEN)


def test_work_actor_from_header_normalizes_and_matches_constraint():
    assert work_actor_from_header("mcp:Alice.Dev") == "mcp-alice.dev"
    assert work_actor_from_header("web:jon@example.com") == "web-jon-example.com"
    a = work_actor_from_header("mcp:" + "z" * 90 + "1")
    b = work_actor_from_header("mcp:" + "z" * 90 + "2")
    assert len(a) == 64 and len(b) == 64 and a != b


def test_verified_header_overrides_spoofed_body_actor_on_facts_and_records_audit(live_server):
    mcp = live_server["mcp"]
    admin = live_server["admin"]
    status, body, _ = mcp(
        "POST",
        "/workbench/facts",
        fact_body(actor="web:spoofed-owner"),
        headers={"X-Central-Hub-Actor": "mcp:alice"},
    )
    assert status == 201 and body["fact"]["actor"] == "mcp:alice"

    # Without X-Central-Hub-Actor over the admin token, body actor remains backward-compatible.
    status2, body2, _ = admin("POST", "/workbench/facts", fact_body(object="compat", actor="e2e-runner"))
    assert status2 == 201 and body2["fact"]["actor"] == "e2e-runner"


def test_verified_header_overrides_spoofed_body_actor_across_task_lifecycle_and_records_meta(live_server):
    mcp = live_server["mcp"]
    admin = live_server["admin"]
    hdr = {"X-Central-Hub-Actor": "mcp:Alice.Dev"}

    s, created, _ = mcp("POST", "/workbench/tasks", {"id": "t-audit", "title": "Audit task", "actor": "owner"}, headers=hdr)
    assert s == 201
    assert created["task"]["created_by"] == "mcp-alice.dev"
    assert created["events"][0]["actor"] == "mcp-alice.dev"
    assert created["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    # Claim with spoofed body actor AND omitted body actor both attribute to verified header.
    s, claimed, _ = mcp(
        "POST",
        "/workbench/tasks/t-audit/claim",
        {"actor": "spoofed-rex", "expected_version": 1},
        headers=hdr,
    )
    assert s == 200
    assert claimed["task"]["claimed_by"] == "mcp-alice.dev"
    assert claimed["events"][0]["actor"] == "mcp-alice.dev"
    assert claimed["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    s, updated, _ = mcp(
        "PATCH",
        "/workbench/tasks/t-audit",
        {"expected_version": 2, "status": "review", "actor": "spoofed-admin"},
        headers=hdr,
    )
    assert s == 200
    assert updated["events"][0]["actor"] == "mcp-alice.dev"
    assert updated["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    s, handed, _ = mcp(
        "POST",
        "/workbench/tasks/t-audit/handoff",
        {"actor": "spoofed-rex", "to_agent": "codex", "note": "please verify"},
        headers=hdr,
    )
    assert s == 200
    assert handed["events"][0]["actor"] == "mcp-alice.dev"
    assert handed["events"][0]["from_agent"] == "mcp-alice.dev"
    assert handed["events"][0]["to_agent"] == "codex"
    assert handed["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    # Re-claim with body omitting actor entirely, then release and comment.
    s, _ = mcp("POST", "/workbench/tasks/t-audit/claim", {}, headers=hdr)[:2]
    assert s == 200
    s, released, _ = mcp("POST", "/workbench/tasks/t-audit/release", {"actor": "spoofed"}, headers=hdr)
    assert s == 200 and released["events"][0]["actor"] == "mcp-alice.dev"
    assert released["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    s, commented, _ = mcp(
        "POST",
        "/workbench/tasks/t-audit/comment",
        {"actor": "spoofed", "body": "clean ledger"},
        headers=hdr,
    )
    assert s == 201 and commented["events"][0]["actor"] == "mcp-alice.dev"
    assert commented["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    # Malformed X-Central-Hub-Actor is rejected 400 on tasks routes.
    assert admin("POST", "/workbench/tasks", {"title": "bad"}, headers={"X-Central-Hub-Actor": "bad actor!"})[0] == 400


def test_run_steer_and_answer_record_verified_actor_in_event_ledger(live_server):
    mcp = live_server["mcp"]
    admin = live_server["admin"]
    hdr = {"X-Central-Hub-Actor": "mcp:alice"}

    assert mcp("POST", "/runs/run-ask/steer", {"message": "check tests"}, headers=hdr)[0] == 202
    assert mcp("POST", "/runs/run-ask/answer", {"answer": "YES"}, headers=hdr)[0] == 202
    assert admin("POST", "/runs/run-ask/steer", {"message": "bad"}, headers={"X-Central-Hub-Actor": "bad actor!"})[0] == 400

    with live_server["store_factory"]() as store:
        events = store.events("run-ask")
    steer_events = [e for e in events if e["kind"] == "steer"]
    answer_events = [e for e in events if e["kind"] == "answer"]
    assert steer_events[-1]["body"]["actor"] == "mcp:alice"
    assert answer_events[-1]["body"] == {"answer": "YES", "actor": "mcp:alice"}


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("GET", "/workbench/secrets/status", None),
        ("POST", "/workbench/secrets", {"namespace": "providers", "slug": "openai", "value": "val"}),
        ("DELETE", "/workbench/secrets/providers/openai", None),
        ("POST", "/workbench/secrets/credentials/foo/reveal", None),
        ("GET", "/workbench/agents", None),
        ("POST", "/workbench/agents", {"agent_id": "x", "display_name": "X"}),
        ("GET", "/workbench/providers", None),
        ("GET", "/workbench/boxes/status", None),
        ("GET", "/workbench/schedules", None),
        ("POST", "/workbench/harness/poll", {"worker_id": "w1"}),
        ("POST", "/workbench/rag/ingest", {"source_ref": "doc:1", "text": "hello"}),
        ("GET", "/runs", None),
    ],
)
def test_mcp_token_denies_secrets_and_non_mcp_routes(live_server, method, path, body):
    status, resp, _ = live_server["mcp"](method, path, body, headers={"X-Central-Hub-Actor": "mcp:alice"})
    assert status == 403 and resp["code"] == "mcp_token_route_forbidden"


def test_mcp_token_requires_verified_mcp_actor_on_mutations_but_allows_reads(live_server):
    mcp = live_server["mcp"]
    # Read-only MCP route works without X-Central-Hub-Actor.
    assert mcp("GET", "/graphs")[0] == 200
    assert mcp("GET", "/workbench/chat/threads")[0] == 200
    assert mcp("GET", "/workbench/approvals")[0] == 200

    # Mutating MCP routes fail closed without X-Central-Hub-Actor or with a non-mcp:* actor.
    for headers in (
        {},
        {"X-Central-Hub-Actor": "web:owner"},
        {"X-Central-Hub-Actor": "api"},
        {"X-Central-Hub-Actor": "mcp:---"},
    ):
        status, resp, _ = mcp("POST", "/workbench/facts", fact_body(), headers=headers)
        assert (status, resp["code"]) == (403, "verified_actor_required"), (headers, status, resp)
        status2, resp2, _ = mcp("POST", "/workbench/tasks", {"title": "no actor"}, headers=headers)
        assert (status2, resp2["code"]) == (403, "verified_actor_required"), (headers, status2, resp2)
        status3, resp3, _ = mcp("POST", "/runs/run-ask/steer", {"message": "no actor"}, headers=headers)
        assert (status3, resp3["code"]) == (403, "verified_actor_required"), (headers, status3, resp3)
