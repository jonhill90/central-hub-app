"""Revision-bound connector approvals: deterministic payload_sha256, optional expected_payload_sha256
verification on approve, 409 stale_approval refusal leaving the row pending, receipt digest persistence,
and HTTP route checks."""

import datetime
import json
import threading
from urllib.parse import parse_qs, urlsplit

import pytest
from test_workbench import Client

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.connector_approvals import PAYLOAD_SHA256, payload_digest, stale_approval
from loop_engine.connector_exec import ConnectorExecutor, ConnectorRefused
from loop_engine.workbench import SqliteWorkbenchStore, WorkbenchInvalid

NOW = datetime.datetime(2026, 12, 9, 12, 0, tzinfo=datetime.timezone.utc)
TOKEN = "revbound-" + "t" * 24 + "-not-a-real-token"
GH_KEY = "ghp_" + "R" * 30 + "revbound"
KEYS = {"LOOP_ENGINE_CONNECTOR_GH": GH_KEY}
COMMENT = {"action": "comment_issue", "params": {"owner": "octo", "repo": "hello", "number": 7, "body": "Ship it."}}


def clock():
    return NOW


class Stub:
    def __init__(self, answers=None):
        self.answers = dict(answers or {})
        self.calls = []

    def __call__(self, method, url, headers, body):
        split = urlsplit(url)
        self.calls.append({"method": method, "url": url, "path": split.path, "query": parse_qs(split.query),
                           "headers": dict(headers), "body": body})
        status, payload = self.answers.get((method, split.path), (404, {"message": "no such path"}))
        return status, payload if isinstance(payload, bytes) else json.dumps(payload).encode()


def _setup(tmp_path, answers=None):
    path = str(tmp_path / "rev.sqlite")
    store = SqliteWorkbenchStore(path, clock=clock)
    store.create_connector({
        "id": "gh", "name": "GitHub", "kind": "git_forge", "endpoint_url": "https://api.github.com",
        "secret_ref": "env:LOOP_ENGINE_CONNECTOR_GH", "access_mode": "approval_gated",
    })
    stub = Stub(answers or {("POST", "/repos/octo/hello/issues/7/comments"): (201, {"id": 42, "html_url": "https://github.com/octo/hello/issues/7#c42"})})
    executor = ConnectorExecutor(environ=dict(KEYS), transport=stub)
    return path, store, executor, stub


def test_payload_digest_is_deterministic_and_sensitive_to_every_payload_field():
    d1 = payload_digest(
        "gh", "git_forge", "comment_issue", {"owner": "octo", "repo": "hello", "number": 7, "body": "Hi"},
        endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH",
    )
    d2 = payload_digest(
        "gh", "git_forge", "comment_issue", {"body": "Hi", "number": 7, "repo": "hello", "owner": "octo"},
        endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH",
    )
    assert PAYLOAD_SHA256.match(d1)
    assert d1 == d2
    assert d1 != payload_digest("gh2", "git_forge", "comment_issue", {"owner": "octo", "repo": "hello", "number": 7, "body": "Hi"},
                                endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH")
    assert d1 != payload_digest("gh", "obsidian", "comment_issue", {"owner": "octo", "repo": "hello", "number": 7, "body": "Hi"},
                                endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH")
    assert d1 != payload_digest("gh", "git_forge", "create_pr", {"owner": "octo", "repo": "hello", "number": 7, "body": "Hi"},
                                endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH")
    assert d1 != payload_digest("gh", "git_forge", "comment_issue", {"owner": "octo", "repo": "hello", "number": 8, "body": "Hi"},
                                endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH")
    assert d1 != payload_digest("gh", "git_forge", "comment_issue", {"owner": "octo", "repo": "hello", "number": 7, "body": "Hi"},
                                endpoint_url="https://ghe.example.com/api/v3", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH")
    assert d1 != payload_digest("gh", "git_forge", "comment_issue", {"owner": "octo", "repo": "hello", "number": 7, "body": "Hi"},
                                endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH_ALT")
    assert d1 != payload_digest("gh", "git_forge", "comment_issue", {"owner": "octo", "repo": "hello", "number": 7, "body": "Hi"})


def test_stale_approval_helper_and_matching_vs_mismatched_expected_digest(tmp_path):
    err = stale_approval()
    assert (err.status, err.code) == (409, "stale_approval")
    assert "reload" in err.detail

    _, store, executor, stub = _setup(tmp_path)
    try:
        queued = executor.execute(store, "gh", COMMENT, actor="web:requester")
        assert queued["status"] == "queued"
        approval_id = queued["data"]["approval_id"]
        digest = queued["data"]["payload_sha256"]
        assert PAYLOAD_SHA256.match(digest)
        assert digest == payload_digest(
            "gh", "git_forge", "comment_issue", COMMENT["params"],
            endpoint_url="https://api.github.com", secret_ref="env:LOOP_ENGINE_CONNECTOR_GH",
        )

        fetched = executor.approvals.get(store, approval_id)
        assert fetched["payload_sha256"] == digest

        wrong = ("0" if digest[0] != "0" else "1") + digest[1:]
        with pytest.raises(ConnectorRefused) as caught:
            executor.approvals.approve(
                store, approval_id, lambda a: executor.run_approved(store, a),
                actor="web:reviewer", expected_payload_sha256=wrong,
            )
        assert (caught.value.status, caught.value.code) == (409, "stale_approval")
        assert stub.calls == []
        still_pending = executor.approvals.get(store, approval_id)
        assert still_pending["status"] == "pending" and still_pending["decided_by"] is None and still_pending["receipt"] is None

        approval, result = executor.approvals.approve(
            store, approval_id, lambda a: executor.run_approved(store, a),
            actor="web:reviewer", note="verified", expected_payload_sha256=digest,
        )
        assert approval["status"] == "executed"
        assert approval["payload_sha256"] == digest
        assert approval["receipt"]["payload_sha256"] == digest
        assert result is not None and result["status"] == "ok" and len(stub.calls) == 1
    finally:
        store.close()


@pytest.mark.parametrize("bad_digest", ["", "abc123", "A" * 64, "g" * 64, "0" * 63, "0" * 65, 12345, ["0" * 64]])
def test_malformed_expected_payload_sha256_raises_invalid(tmp_path, bad_digest):
    _, store, executor, stub = _setup(tmp_path)
    try:
        approval_id = executor.execute(store, "gh", COMMENT, actor="web:requester")["data"]["approval_id"]
        with pytest.raises(WorkbenchInvalid, match="64 lower-case hex"):
            executor.approvals.approve(
                store, approval_id, lambda a: executor.run_approved(store, a),
                actor="web:reviewer", expected_payload_sha256=bad_digest,
            )
        assert stub.calls == []
        assert executor.approvals.get(store, approval_id)["status"] == "pending"
    finally:
        store.close()


def test_failed_approval_receipt_also_records_payload_sha256(tmp_path):
    _, store, executor, stub = _setup(tmp_path)
    try:
        queued = executor.execute(store, "gh", COMMENT, actor="web:requester")
        approval_id = queued["data"]["approval_id"]
        digest = queued["data"]["payload_sha256"]
        store.update_connector({"id": "gh", "access_mode": "read_only"})
        approval, result = executor.approvals.approve(
            store, approval_id, lambda a: executor.run_approved(store, a),
            actor="web:reviewer", expected_payload_sha256=digest,
        )
        assert approval["status"] == "failed" and result is None and stub.calls == []
        assert approval["receipt"]["reason"] == "read_only_connector"
        assert approval["receipt"]["payload_sha256"] == digest
    finally:
        store.close()


def test_mutating_connector_endpoint_or_secret_ref_invalidates_reviewed_digest(tmp_path):
    _, store, executor, stub = _setup(tmp_path)
    try:
        queued = executor.execute(store, "gh", COMMENT, actor="web:requester")
        approval_id = queued["data"]["approval_id"]
        reviewed_digest = queued["data"]["payload_sha256"]

        # Mutate connector endpoint_url after review -> 409 stale_approval, stays pending, executes nothing
        store.update_connector({"id": "gh", "endpoint_url": "https://ghe.example.com/api/v3"})
        with pytest.raises(ConnectorRefused) as caught:
            executor.approvals.approve(
                store, approval_id, lambda a: executor.run_approved(store, a),
                actor="web:reviewer", expected_payload_sha256=reviewed_digest,
            )
        assert (caught.value.status, caught.value.code) == (409, "stale_approval")
        assert stub.calls == []
        after_url = executor.approvals.get(store, approval_id)
        assert after_url["status"] == "pending" and after_url["payload_sha256"] != reviewed_digest

        # Mutate connector secret_ref after second review -> 409 stale_approval, stays pending, executes nothing
        reviewed_digest_2 = after_url["payload_sha256"]
        store.update_connector({"id": "gh", "secret_ref": "env:LOOP_ENGINE_CONNECTOR_GH_NEW"})
        with pytest.raises(ConnectorRefused) as caught:
            executor.approvals.approve(
                store, approval_id, lambda a: executor.run_approved(store, a),
                actor="web:reviewer", expected_payload_sha256=reviewed_digest_2,
            )
        assert (caught.value.status, caught.value.code) == (409, "stale_approval")
        assert stub.calls == []
        after_secret = executor.approvals.get(store, approval_id)
        assert after_secret["status"] == "pending" and after_secret["payload_sha256"] != reviewed_digest_2

        # Delete connector -> falls back to endpoint_url=None, secret_ref=None; old digest still mismatches
        reviewed_digest_3 = after_secret["payload_sha256"]
        store.delete_connector("gh")
        after_delete = executor.approvals.get(store, approval_id)
        assert after_delete["payload_sha256"] == payload_digest(
            "gh", "git_forge", "comment_issue", COMMENT["params"], endpoint_url=None, secret_ref=None,
        )
        assert after_delete["payload_sha256"] != reviewed_digest_3
        with pytest.raises(ConnectorRefused) as caught:
            executor.approvals.approve(
                store, approval_id, lambda a: executor.run_approved(store, a),
                actor="web:reviewer", expected_payload_sha256=reviewed_digest_3,
            )
        assert (caught.value.status, caught.value.code) == (409, "stale_approval")
        assert stub.calls == []
    finally:
        store.close()


def test_http_approve_and_reject_routes_enforce_digest_and_body_keys(tmp_path):
    path, store, executor, stub = _setup(tmp_path)
    store.close()
    factory = lambda: SqliteWorkbenchStore(path, clock=clock)  # noqa: E731
    server = api.make_server(
        CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True,
        workbench_factory=factory, connector_executor=executor,
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        call = Client(server.server_address[1], TOKEN)

        # 1. Queue two writes via HTTP execute: 202 with payload_sha256
        status, q1, _ = call("POST", "/workbench/connectors/gh/execute", COMMENT,
                             headers={"X-Central-Hub-Actor": "web:requester"})
        assert status == 202 and q1["status"] == "queued"
        aid1 = q1["data"]["approval_id"]
        digest1 = q1["data"]["payload_sha256"]
        assert PAYLOAD_SHA256.match(digest1)

        status, q2, _ = call("POST", "/workbench/connectors/gh/execute", COMMENT,
                             headers={"X-Central-Hub-Actor": "web:requester"})
        assert status == 202
        aid2 = q2["data"]["approval_id"]

        # 2. GET approval and listing include payload_sha256
        status, got, _ = call("GET", f"/workbench/approvals/{aid1}")
        assert status == 200 and got["approval"]["payload_sha256"] == digest1
        status, listed, _ = call("GET", "/workbench/approvals?status=pending")
        assert status == 200 and all(a["payload_sha256"] == digest1 for a in listed["approvals"])

        # 3. reject still strictly refuses extra keys including expected_payload_sha256
        status, body, _ = call("POST", f"/workbench/approvals/{aid1}/reject",
                               {"expected_payload_sha256": digest1},
                               headers={"X-Central-Hub-Actor": "web:reviewer"})
        assert status == 400 and "note" in body["error"]

        # 4. approve refuses unknown keys, explicit null, and malformed expected_payload_sha256 with 400
        status, body, _ = call("POST", f"/workbench/approvals/{aid1}/approve",
                               {"extra": 1},
                               headers={"X-Central-Hub-Actor": "web:reviewer"})
        assert status == 400
        status, body, _ = call("POST", f"/workbench/approvals/{aid1}/approve",
                               {"expected_payload_sha256": None},
                               headers={"X-Central-Hub-Actor": "web:reviewer"})
        assert status == 400 and "64 lower-case hex" in body["error"]
        status, body, _ = call("POST", f"/workbench/approvals/{aid1}/approve",
                               {"expected_payload_sha256": "BAD"},
                               headers={"X-Central-Hub-Actor": "web:reviewer"})
        assert status == 400 and "64 lower-case hex" in body["error"]

        # 5. Mismatched expected_payload_sha256 returns 409 stale_approval, leaves pending, executes nothing
        wrong = ("f" if digest1[0] != "f" else "0") + digest1[1:]
        status, body, _ = call("POST", f"/workbench/approvals/{aid1}/approve",
                               {"expected_payload_sha256": wrong},
                               headers={"X-Central-Hub-Actor": "web:reviewer"})
        assert status == 409 and body["code"] == "stale_approval"
        assert stub.calls == []
        assert call("GET", f"/workbench/approvals/{aid1}")[1]["approval"]["status"] == "pending"

        # 6. Matching expected_payload_sha256 succeeds and records digest in receipt
        status, body, _ = call("POST", f"/workbench/approvals/{aid1}/approve",
                               {"note": "checked digest", "expected_payload_sha256": digest1},
                               headers={"X-Central-Hub-Actor": "web:reviewer"})
        assert status == 200 and body["approval"]["status"] == "executed"
        assert body["approval"]["payload_sha256"] == digest1
        assert body["approval"]["receipt"]["payload_sha256"] == digest1
        assert len(stub.calls) == 1

        # 7. Backward compatibility: omitting expected_payload_sha256 still succeeds
        status, body, _ = call("POST", f"/workbench/approvals/{aid2}/approve",
                               {"note": "legacy caller"},
                               headers={"X-Central-Hub-Actor": "web:reviewer"})
        assert status == 200 and body["approval"]["status"] == "executed"
        assert body["approval"]["receipt"]["payload_sha256"] == digest1
        assert len(stub.calls) == 2
    finally:
        server.shutdown()
        server.server_close()
