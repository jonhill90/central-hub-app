"""Tests for W35-S3 blunt jarvis-core MVP (SQLite FTS5, quarantine digest, dispatch gate)."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request

import pytest

from loop_engine import api, jarvis


def _request(url: str, method: str = "GET", body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Content-Type": "application/json"} if body is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def test_sqlite_fts5_search_and_edge_traversal(tmp_path):
    store = jarvis.JarvisStore(str(tmp_path / "jarvis.db"))
    try:
        store.add_memory("n1", "run", "CI Latency Spike", "Build queue stalled on runner pool.")
        store.add_memory("n2", "adr", "SQLite FTS5 Store", "Portable memory store with edge table.")
        store.add_edge("n1", "n2", "related_to", weight=0.9)

        hits = store.search_memory("stalled")
        assert len(hits) == 1
        assert hits[0]["node_id"] == "n1"

        nbrs = store.neighbors("n1")
        assert len(nbrs) == 1
        assert nbrs[0]["dst_id"] == "n2"
        assert nbrs[0]["relation"] == "related_to"
    finally:
        store.close()


def test_enrichment_hook_degrades_cleanly_when_unset(monkeypatch):
    monkeypatch.delenv("JARVIS_MEM0_ENDPOINT", raising=False)
    monkeypatch.delenv("JARVIS_QDRANT_URL", raising=False)
    status = jarvis.enrichment_hook_status()
    assert status == {"configured": False, "provider": None, "status": "disabled"}


def test_quarantine_digest_cap_and_never_auto_promote(tmp_path):
    store = jarvis.JarvisStore(str(tmp_path / "jarvis.db"))
    try:
        for i in range(7):
            row = store.ingest_candidate(
                {"candidate_id": f"c-{i}", "summary": f"Unverified frustration {i}", "status": "approved"}
            )
            assert row["status"] == "pending_owner_confirm"

        digest = store.list_candidates(limit=10)
        assert digest["contract"] == jarvis.CONTRACT_LABEL
        assert len(digest["candidates"]) == 4  # strictly < 5
        assert digest["pending_total"] == 7
        assert all(c["status"] == "pending_owner_confirm" for c in digest["candidates"])
    finally:
        store.close()


def test_dispatch_blocks_sensitive_actions(tmp_path):
    store = jarvis.JarvisStore(str(tmp_path / "jarvis.db"))
    try:
        for action in ("money", "outbound", "destructive", "access"):
            resp = store.dispatch_action(action, actor="owner")
            assert resp["status"] == "approval_required"
            assert resp["executed"] is False
            assert resp["contract"] == jarvis.CONTRACT_LABEL
            assert resp["decision_needed"] is not None

        ok = store.dispatch_action("health", actor="owner")
        assert ok["status"] == "executed"
        assert ok["executed"] is True
        assert ok["contract"] == jarvis.CONTRACT_LABEL
    finally:
        store.close()


def test_http_endpoints_and_no_flattery(tmp_path, monkeypatch):
    db_file = str(tmp_path / "jarvis-http.db")
    monkeypatch.setenv("JARVIS_DB_PATH", db_file)

    server = api.make_server(
        host="127.0.0.1",
        port=0,
        store_factory=lambda: None,  # type: ignore[arg-type]
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    try:
        code, brief = _request(f"{base}/api/v1/jarvis/brief")
        assert code == 200
        assert brief["contract"] == "Result | Proof | Decision Needed"
        assert jarvis.contains_flattery(brief["result"]) is None
        assert "health" in brief["brief"]
        assert "quarantine_count" in brief["brief"]

        code, ingested = _request(
            f"{base}/api/v1/jarvis/candidates",
            method="POST",
            body={"candidate_id": "cand-1", "summary": "Verify retry timeout"},
        )
        assert code == 201
        assert ingested["candidate"]["status"] == "pending_owner_confirm"

        code, listed = _request(f"{base}/api/v1/jarvis/candidates")
        assert code == 200
        assert len(listed["candidates"]) == 1
        assert listed["contract"] == "Result | Proof | Decision Needed"

        code, decided = _request(
            f"{base}/api/v1/jarvis/candidates/cand-1/decide",
            method="POST",
            body={"decision": "approve", "note": "confirmed"},
        )
        assert code == 200
        assert decided["candidate"]["status"] == "approved"

        code, bad_dec = _request(
            f"{base}/api/v1/jarvis/candidates/cand-1/decide",
            method="POST",
            body={"decision": "maybe"},
        )
        assert code == 400

        code, missing = _request(
            f"{base}/api/v1/jarvis/candidates/no-such-id/decide",
            method="POST",
            body={"decision": "drop"},
        )
        assert code == 404

        code, blocked = _request(
            f"{base}/api/v1/jarvis/dispatch",
            method="POST",
            body={"action": "money"},
        )
        assert code == 200
        assert blocked["status"] == "approval_required"
        assert blocked["executed"] is False
    finally:
        server.shutdown()
        server.server_close()
