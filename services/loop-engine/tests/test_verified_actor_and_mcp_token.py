"""D-0073 rule 5 / S3-P1: verified X-Central-Hub-Actor attribution and route-narrowed mcp_token in loop-engine.

Covers:
1. Trusted X-Central-Hub-Actor header unconditionally overrides caller-supplied body `actor` on `/workbench/facts`
   and all `/workbench/tasks*` mutations, recording collision-free normalized work actors and exact
   `verified_actor` metadata.
2. Distinct verified principals whose punctuation or casing differs (`mcp:a@b` vs `mcp:a-b` vs `mcp:A@b`) map to
   distinct work-board actors and cannot hijack or release each other's claimed tasks without `force`.
3. `/runs`, `/runs/<id>/steer`, `/runs/<id>/answer`, and `/runs/<id>/resume` persist the verified
   X-Central-Hub-Actor in the run's event ledger (`created`, `steer`, `answer`, `resumed`) and refuse malformed
   headers (400).
4. Route-narrowed `mcp_token` (`--mcp-token-env`) permits only hub-mcp's routes, denies `/workbench/secrets*`,
   encoded traversal variants, and all non-MCP admin routes (`403 mcp_token_route_forbidden`), and requires a
   verified `mcp:*` `X-Central-Hub-Actor` header on every mutating call (`403 verified_actor_required`).
"""

from __future__ import annotations

import datetime
import hashlib
import pathlib
import threading
import time

import pytest
from test_workbench import Client

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.runtime_facts import SqliteRuntimeFactsStore
from loop_engine.work_store import SqliteWorkStore, work_actor_from_header
from loop_engine.workbench import SqliteWorkbenchStore

NOW = datetime.datetime(2026, 12, 23, 6, 0, tzinfo=datetime.timezone.utc)
ADMIN_TOKEN = "adm-" + "a" * 24 + "-not-a-real-token"
WORKER_TOKEN = "wrk-" + "w" * 24 + "-not-a-real-token"
MCP_TOKEN = "mcp-" + "m" * 24 + "-not-a-real-token"
SHA = hashlib.sha256(b"s3-p1-evidence").hexdigest()
GRAPHS_DIR = pathlib.Path(__file__).resolve().parent.parent / "graphs"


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
    dispatcher = Dispatcher(store_factory, GRAPHS_DIR, max_concurrent=4, quiet=True)

    with store_factory() as store:
        store.create_run("run-ask", "g/v1", "0" * 64, {}, dry_run=True)
        store.pause_for_ask("run-ask", "signoff", "Proceed?", 0)

    httpd = api.make_server(
        store_factory,
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        quiet=True,
        dispatcher=dispatcher,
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


def _wait_for_status(store_factory, run_id: str, wanted: set[str], timeout: float = 15.0) -> str:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with store_factory() as store:
            run = store.get_run(run_id)
            if run is not None and run.status in wanted:
                return run.status
        time.sleep(0.05)
    raise AssertionError(f"run {run_id} did not reach {wanted}")


def test_mcp_token_startup_guardrails():
    with pytest.raises(api.StartupError, match="bearer-token-env"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, None, mcp_token=MCP_TOKEN)
    with pytest.raises(api.StartupError, match="at least 16"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, mcp_token="short")
    with pytest.raises(api.StartupError, match="not the bearer token"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, mcp_token=ADMIN_TOKEN)
    with pytest.raises(api.StartupError, match="not equal the worker token"):
        api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, worker_token=WORKER_TOKEN, mcp_token=WORKER_TOKEN)


def test_work_actor_from_header_is_collision_free_across_punctuation_case_and_length():
    principals = [
        "mcp:a@b",
        "mcp:a-b",
        "mcp:A@b",
        "mcp:a:b",
        "web:jon@example.com",
        "web:jon-example.com",
        "mcp:" + "z" * 90 + "1",
        "mcp:" + "z" * 90 + "2",
    ]
    mapped = [work_actor_from_header(p) for p in principals]
    assert len(set(mapped)) == len(principals), mapped
    assert all(1 <= len(m) <= 64 for m in mapped)


def test_distinct_principals_cannot_release_or_handoff_each_others_tasks(live_server):
    """Regression for lossy-normalization collision: `mcp:a@b` and `mcp:a-b` (and `mcp:A@b`) have distinct ownership."""
    mcp = live_server["mcp"]
    alice_at = {"X-Central-Hub-Actor": "mcp:a@b"}
    alice_dash = {"X-Central-Hub-Actor": "mcp:a-b"}
    alice_upper = {"X-Central-Hub-Actor": "mcp:A@b"}

    assert mcp("POST", "/workbench/tasks", {"id": "t-own", "title": "Owned"}, headers=alice_at)[0] == 201
    assert mcp("POST", "/workbench/tasks/t-own/claim", {}, headers=alice_at)[0] == 200

    for other in (alice_dash, alice_upper):
        assert mcp("POST", "/workbench/tasks/t-own/release", {}, headers=other)[0] == 409
        assert mcp("POST", "/workbench/tasks/t-own/handoff", {"to_agent": "codex", "note": "steal"}, headers=other)[0] == 409
        assert mcp("POST", "/workbench/tasks/t-own/claim", {}, headers=other)[0] == 409
        # PATCH cannot close (done/cancelled) or reassign a task claimed by another verified principal.
        assert mcp("PATCH", "/workbench/tasks/t-own", {"expected_version": 2, "status": "done"}, headers=other)[0] == 409
        assert mcp("PATCH", "/workbench/tasks/t-own", {"expected_version": 2, "status": "cancelled"}, headers=other)[0] == 409
        assert mcp("PATCH", "/workbench/tasks/t-own", {"expected_version": 2, "assignee_agent_id": "codex"}, headers=other)[0] == 409

    # Original owner still releases cleanly, and can close its own claimed task via PATCH.
    assert mcp("POST", "/workbench/tasks/t-own/release", {}, headers=alice_at)[0] == 200
    assert mcp("POST", "/workbench/tasks/t-own/claim", {}, headers=alice_at)[0] == 200
    s, closed, _ = mcp("PATCH", "/workbench/tasks/t-own", {"expected_version": 4, "status": "done"}, headers=alice_at)
    assert s == 200 and closed["task"]["status"] == "done" and closed["task"]["claimed_by"] is None

    # Cross-claim namespace separation: mcp:shared (preferred_username) vs mcp:sub:shared (sub fallback) vs mcp:azp:shared.
    hdr_pref = {"X-Central-Hub-Actor": "mcp:shared"}
    hdr_sub = {"X-Central-Hub-Actor": "mcp:sub:shared"}
    hdr_azp = {"X-Central-Hub-Actor": "mcp:azp:shared"}
    assert mcp("POST", "/workbench/tasks", {"id": "t-ns", "title": "Namespaced"}, headers=hdr_pref)[0] == 201
    assert mcp("POST", "/workbench/tasks/t-ns/claim", {}, headers=hdr_pref)[0] == 200
    for other in (hdr_sub, hdr_azp):
        assert mcp("PATCH", "/workbench/tasks/t-ns", {"expected_version": 2, "status": "done"}, headers=other)[0] == 409
        assert mcp("PATCH", "/workbench/tasks/t-ns", {"expected_version": 2, "assignee_agent_id": "codex"}, headers=other)[0] == 409
        assert mcp("POST", "/workbench/tasks/t-ns/release", {}, headers=other)[0] == 409
    assert mcp("PATCH", "/workbench/tasks/t-ns", {"expected_version": 2, "status": "done"}, headers=hdr_pref)[0] == 200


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
    expected_actor = work_actor_from_header("mcp:Alice.Dev")

    s, created, _ = mcp("POST", "/workbench/tasks", {"id": "t-audit", "title": "Audit task", "actor": "owner"}, headers=hdr)
    assert s == 201
    assert created["task"]["created_by"] == expected_actor
    assert created["events"][0]["actor"] == expected_actor
    assert created["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    # Claim with spoofed body actor AND omitted body actor both attribute to verified header.
    s, claimed, _ = mcp(
        "POST",
        "/workbench/tasks/t-audit/claim",
        {"actor": "spoofed-rex", "expected_version": 1},
        headers=hdr,
    )
    assert s == 200
    assert claimed["task"]["claimed_by"] == expected_actor
    assert claimed["events"][0]["actor"] == expected_actor
    assert claimed["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    s, updated, _ = mcp(
        "PATCH",
        "/workbench/tasks/t-audit",
        {"expected_version": 2, "status": "review", "actor": "spoofed-admin"},
        headers=hdr,
    )
    assert s == 200
    assert updated["events"][0]["actor"] == expected_actor
    assert updated["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    s, handed, _ = mcp(
        "POST",
        "/workbench/tasks/t-audit/handoff",
        {"actor": "spoofed-rex", "to_agent": "codex", "note": "please verify"},
        headers=hdr,
    )
    assert s == 200
    assert handed["events"][0]["actor"] == expected_actor
    assert handed["events"][0]["from_agent"] == expected_actor
    assert handed["events"][0]["to_agent"] == "codex"
    assert handed["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    # Re-claim with body omitting actor entirely, then release and comment.
    s, _ = mcp("POST", "/workbench/tasks/t-audit/claim", {}, headers=hdr)[:2]
    assert s == 200
    s, released, _ = mcp("POST", "/workbench/tasks/t-audit/release", {"actor": "spoofed"}, headers=hdr)
    assert s == 200 and released["events"][0]["actor"] == expected_actor
    assert released["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    s, commented, _ = mcp(
        "POST",
        "/workbench/tasks/t-audit/comment",
        {"actor": "spoofed", "body": "clean ledger"},
        headers=hdr,
    )
    assert s == 201 and commented["events"][0]["actor"] == expected_actor
    assert commented["events"][0]["meta"]["verified_actor"] == "mcp:Alice.Dev"

    # Malformed X-Central-Hub-Actor is rejected 400 on tasks routes.
    assert admin("POST", "/workbench/tasks", {"title": "bad"}, headers={"X-Central-Hub-Actor": "bad actor!"})[0] == 400


def test_run_start_steer_answer_and_resume_record_verified_actor_in_event_ledger(live_server):
    mcp = live_server["mcp"]
    admin = live_server["admin"]
    hdr_start = {"X-Central-Hub-Actor": "mcp:starter"}
    hdr_resume = {"X-Central-Hub-Actor": "mcp:resumer"}

    # Start a high-risk audit dry run so it pauses at signoff ask.
    s, started, _ = mcp(
        "POST",
        "/runs",
        {"graph": "high-risk-security-audit-loop.json", "run_id": "run-attr", "dry_run": True,
         "changed_files": ["hosts/x.yaml"]},
        headers=hdr_start,
    )
    assert s == 202 and started["run_id"] == "run-attr"
    _wait_for_status(live_server["store_factory"], "run-attr", {"PAUSED_ASK"})

    assert mcp("POST", "/runs/run-attr/steer", {"message": "check tests"}, headers=hdr_start)[0] == 202
    assert mcp("POST", "/runs/run-attr/answer", {"answer": "YES"}, headers=hdr_resume)[0] == 202
    assert mcp("POST", "/runs/run-attr/resume", {}, headers=hdr_resume)[0] == 202
    _wait_for_status(live_server["store_factory"], "run-attr", {"DELIVERED"})

    assert admin("POST", "/runs/run-ask/steer", {"message": "bad"}, headers={"X-Central-Hub-Actor": "bad actor!"})[0] == 400

    with live_server["store_factory"]() as store:
        events = store.events("run-attr")
    by_kind = {e["kind"]: e["body"] for e in events}
    assert by_kind["created"]["actor"] == "mcp:starter"
    assert by_kind["steer"]["actor"] == "mcp:starter"
    assert by_kind["answer"] == {"answer": "YES", "actor": "mcp:resumer"}
    assert by_kind["resumed"] == {"from_status": "PAUSED_ASK", "actor": "mcp:resumer"}


@pytest.mark.parametrize(
    "method,path,body",
    [
        ("GET", "/workbench/secrets/status", None),
        ("POST", "/workbench/secrets", {"namespace": "providers", "slug": "openai", "value": "val"}),
        ("DELETE", "/workbench/secrets/providers/openai", None),
        ("POST", "/workbench/secrets/credentials/foo/reveal", None),
        ("GET", "/workbench/secrets%2Fstatus", None),
        ("POST", "/workbench/secrets%2fcredentials%2ffoo%2freveal", None),
        ("GET", "/workbench/agents", None),
        ("POST", "/workbench/agents", {"agent_id": "x", "display_name": "X"}),
        ("GET", "/workbench/providers", None),
        ("GET", "/workbench/boxes/status", None),
        ("GET", "/workbench/schedules", None),
        ("POST", "/workbench/harness/poll", {"worker_id": "w1"}),
        ("POST", "/workbench/rag/ingest", {"source_ref": "doc:1", "text": "hello"}),
        ("GET", "/runs", None),
        ("POST", "/workbench/tasks/../secrets", {"namespace": "providers", "slug": "x", "value": "v"}),
    ],
)
def test_mcp_token_denies_secrets_traversal_and_non_mcp_routes(live_server, method, path, body):
    status, resp, _ = live_server["mcp"](method, path, body, headers={"X-Central-Hub-Actor": "mcp:alice"})
    assert status == 403 and resp["code"] == "mcp_token_route_forbidden"


def test_mcp_token_encoded_dynamic_segments_cannot_escape_handler_validation(live_server):
    mcp = live_server["mcp"]
    hdr = {"X-Central-Hub-Actor": "mcp:alice"}
    # Dynamic task/run IDs carrying percent-encoded traversal characters are rejected 400 by identifier checks.
    assert mcp("PATCH", "/workbench/tasks/..%2Fsecrets", {"expected_version": 1, "status": "review"}, headers=hdr)[0] == 400
    assert mcp("POST", "/runs/..%2Fworkbench%2Fsecrets/steer", {"message": "x"}, headers=hdr)[0] == 400


def test_mcp_token_requires_verified_mcp_actor_on_mutations_but_allows_reads(live_server):
    mcp = live_server["mcp"]
    # Read-only MCP routes work without X-Central-Hub-Actor.
    assert mcp("GET", "/graphs")[0] == 200
    assert mcp("GET", "/workbench/chat/threads")[0] == 200
    assert mcp("GET", "/workbench/approvals")[0] == 200

    # Mutating MCP routes fail closed without X-Central-Hub-Actor or with a non-mcp:* / degenerate actor.
    for headers in (
        {},
        {"X-Central-Hub-Actor": "web:owner"},
        {"X-Central-Hub-Actor": "api"},
        {"X-Central-Hub-Actor": "mcp:---"},
        {"X-Central-Hub-Actor": "mcp:" + "-" * 124},
    ):
        status, resp, _ = mcp("POST", "/workbench/facts", fact_body(), headers=headers)
        assert (status, resp["code"]) == (403, "verified_actor_required"), (headers, status, resp)
        status2, resp2, _ = mcp("POST", "/workbench/tasks", {"title": "no actor"}, headers=headers)
        assert (status2, resp2["code"]) == (403, "verified_actor_required"), (headers, status2, resp2)
        status3, resp3, _ = mcp("POST", "/runs/run-ask/steer", {"message": "no actor"}, headers=headers)
        assert (status3, resp3["code"]) == (403, "verified_actor_required"), (headers, status3, resp3)
