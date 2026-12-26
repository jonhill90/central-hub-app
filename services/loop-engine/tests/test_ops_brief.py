"""Tests for W35-S3 blunt ops-brief MVP (SQLite FTS5, quarantine digest, dispatch gate)."""

from __future__ import annotations

import json
import os
import stat
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import pytest

from loop_engine import api, ops_brief


def _request(
    url: str,
    method: str = "GET",
    body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = dict(headers or {})
    if body is not None:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def test_sqlite_fts5_search_escaping_and_edge_traversal(tmp_path):
    store = ops_brief.OpsBriefStore(str(tmp_path / "ops_brief.db"))
    try:
        store.add_memory("n1", "run", "CI-latency Spike", 'Build queue stalled: "runner" pool.')
        store.add_memory("n2", "adr", "SQLite FTS5 Store", "Portable memory store with edge table.")
        store.add_edge("n1", "n2", "related_to", weight=0.9)

        # Punctuation, colons, hyphens, unmatched quotes must never crash FTS5.
        assert len(store.search_memory("CI-latency")) == 1
        assert store.search_memory('a:b "unmatched') == []
        assert store.search_memory("stalled")[0]["node_id"] == "n1"

        nbrs = store.neighbors("n1")
        assert len(nbrs) == 1
        assert nbrs[0]["dst_id"] == "n2"
        assert nbrs[0]["relation"] == "related_to"
    finally:
        store.close()


def test_default_db_path_uses_xdg_state_home_and_private_perms(tmp_path, monkeypatch):
    state_home = tmp_path / "state"
    monkeypatch.delenv("OPS_BRIEF_DB_PATH", raising=False)
    monkeypatch.setenv("XDG_STATE_HOME", str(state_home))

    path = ops_brief.default_db_path()
    assert path == str(state_home / "central-hub" / "ops_brief.db")
    store = ops_brief.OpsBriefStore(path)
    store.close()

    assert stat.S_IMODE(os.stat(state_home / "central-hub").st_mode) == 0o700
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600


def test_enrichment_hook_degrades_cleanly_when_unset(monkeypatch):
    monkeypatch.delenv("OPS_BRIEF_MEM0_ENDPOINT", raising=False)
    monkeypatch.delenv("OPS_BRIEF_QDRANT_URL", raising=False)
    assert ops_brief.enrichment_hook_status() == {"configured": False, "provider": None, "status": "disabled"}


def test_quarantine_digest_cap_no_overwrite_and_validation(tmp_path):
    store = ops_brief.OpsBriefStore(str(tmp_path / "ops_brief.db"))
    try:
        for i in range(7):
            resp = store.ingest_candidate(
                {"candidate_id": f"c-{i}", "summary": f"Unverified frustration {i}", "status": "approved"},
                actor="agent:builder",
            )
            assert resp["contract"] == ops_brief.CONTRACT_LABEL
            assert resp["candidate"]["status"] == "pending_owner_confirm"

        # Re-ingest must raise conflict (never overwrite).
        with pytest.raises(ops_brief.OpsBriefConflictError):
            store.ingest_candidate({"candidate_id": "c-0", "summary": "duplicate"}, actor="agent:builder")

        # Strict validation: non-string summary, bad candidate_id, lone surrogate.
        with pytest.raises(ops_brief.OpsBriefInvalidError):
            store.ingest_candidate({"summary": 123})  # type: ignore[dict-item]
        with pytest.raises(ops_brief.OpsBriefInvalidError):
            store.ingest_candidate({"candidate_id": "bad id!", "summary": "ok"})
        with pytest.raises(ops_brief.OpsBriefInvalidError):
            store.ingest_candidate({"summary": "bad\ud800surrogate"})

        digest = store.list_candidates(limit=10)
        assert digest["contract"] == ops_brief.CONTRACT_LABEL
        assert len(digest["candidates"]) == 4  # strictly < 5
        assert digest["pending_total"] == 7
        assert all(c["status"] == "pending_owner_confirm" for c in digest["candidates"])
    finally:
        store.close()


def test_decide_immutable_and_no_self_approval(tmp_path):
    store = ops_brief.OpsBriefStore(str(tmp_path / "ops_brief.db"))
    try:
        store.ingest_candidate({"candidate_id": "cand-a", "summary": "Needs review"}, actor="mcp:alice")
        with pytest.raises(ops_brief.OpsBriefForbiddenError):
            store.decide_candidate("cand-a", "approve", actor="web:alice")

        decided = store.decide_candidate("cand-a", "approve", actor="web:owner", note="ok")
        assert decided["candidate"]["status"] == "approved"

        # Second decision must fail closed with conflict.
        with pytest.raises(ops_brief.OpsBriefConflictError):
            store.decide_candidate("cand-a", "drop", actor="web:owner")
    finally:
        store.close()


def test_dispatch_blocks_sensitive_and_marks_unwired_honestly(tmp_path):
    store = ops_brief.OpsBriefStore(str(tmp_path / "ops_brief.db"))
    try:
        for action in ("money", "outbound", "destructive", "access"):
            resp = store.dispatch_action(action, actor="owner")
            assert resp["status"] == "approval_required"
            assert resp["executed"] is False
            assert resp["contract"] == ops_brief.CONTRACT_LABEL

        for action in ("open_prs", "ci_latency"):
            resp = store.dispatch_action(action, actor="owner")
            assert resp["status"] == "not_wired"
            assert resp["executed"] is False
            assert resp["data"][action] == "unknown (not wired)"

        ok = store.dispatch_action("health", actor="owner")
        assert ok["status"] == "executed"
        assert ok["executed"] is True
    finally:
        store.close()


def test_http_endpoints_contract_actors_and_limit_parsing(tmp_path, monkeypatch):
    monkeypatch.setenv("OPS_BRIEF_DB_PATH", str(tmp_path / "ops-brief-http.db"))
    server = api.make_server(
        host="127.0.0.1",
        port=0,
        store_factory=lambda: None,  # type: ignore[arg-type]
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    try:
        code, brief = _request(f"{base}/api/v1/ops/brief")
        assert code == 200
        assert brief["contract"] == "Result | Proof | Decision Needed"
        assert brief["brief"]["open_prs"] == "unknown (not wired)"
        assert brief["brief"]["ci_latency"] == "unknown (not wired)"
        assert ops_brief.contains_flattery(brief["result"]) is None

        # Unicode superscript must return 400, not 500.
        code, _ = _request(f"{base}/api/v1/ops/candidates?limit={urllib.parse.quote('²')}")
        assert code == 400

        code, ingested = _request(
            f"{base}/api/v1/ops/candidates",
            method="POST",
            body={"candidate_id": "cand-1", "summary": "Verify retry timeout"},
            headers={"X-Central-Hub-Actor": "mcp:alice"},
        )
        assert code == 201
        assert ingested["contract"] == "Result | Proof | Decision Needed"
        assert ingested["candidate"]["status"] == "pending_owner_confirm"

        # Duplicate ingest returns 409.
        code, _ = _request(
            f"{base}/api/v1/ops/candidates",
            method="POST",
            body={"candidate_id": "cand-1", "summary": "Duplicate"},
            headers={"X-Central-Hub-Actor": "mcp:alice"},
        )
        assert code == 409

        # Self-approval returns 403.
        code, _ = _request(
            f"{base}/api/v1/ops/candidates/cand-1/decide",
            method="POST",
            body={"decision": "approve"},
            headers={"X-Central-Hub-Actor": "web:alice"},
        )
        assert code == 403

        # Different actor approves -> 200, second decide -> 409.
        code, decided = _request(
            f"{base}/api/v1/ops/candidates/cand-1/decide",
            method="POST",
            body={"decision": "approve", "note": "confirmed"},
            headers={"X-Central-Hub-Actor": "web:owner"},
        )
        assert code == 200
        assert decided["candidate"]["status"] == "approved"

        code, _ = _request(
            f"{base}/api/v1/ops/candidates/cand-1/decide",
            method="POST",
            body={"decision": "drop"},
            headers={"X-Central-Hub-Actor": "web:owner"},
        )
        assert code == 409
    finally:
        server.shutdown()
        server.server_close()


def test_add_memory_atomic_rollback_and_nul_search(tmp_path: Path) -> None:
    from loop_engine.ops_brief import OpsBriefStore
    store = OpsBriefStore(str(tmp_path / "ops_brief.db"))
    try:
        # NUL bytes in search_memory never raise OperationalError.
        assert store.search_memory("a\x00b") == []

        # Force FTS insert failure via a trigger on the FTS5 shadow content table and verify rollback.
        store._conn.execute(
            """
            CREATE TRIGGER fail_fts_insert
            BEFORE INSERT ON ops_brief_memory_fts_content
            BEGIN
                SELECT RAISE(ABORT, 'forced fts failure');
            END;
            """
        )
        with pytest.raises(Exception):
            store.add_memory("n-rollback", "note", "Should Rollback", "Body text")
        row = store._conn.execute("SELECT node_id FROM ops_brief_nodes WHERE node_id = 'n-rollback'").fetchone()
        assert row is None
    finally:
        store.close()
