"""API tests for /api/v1/brain/* routes and _mcp_route_allowed() (W52)."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path

import pytest

from loop_engine.api import _mcp_route_allowed, make_server
from loop_engine.checkpoint import CheckpointStore


def _start_server(tmp_path: Path, token: str = "test-brain-token"):
    cp_path = tmp_path / "cp.sqlite"
    srv = make_server(lambda: CheckpointStore(cp_path), "127.0.0.1", 0, token=token, quiet=True)
    thread = threading.Thread(target=srv.serve_forever, daemon=True)
    thread.start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}", token


def _req(
    base_url: str,
    path: str,
    *,
    method: str = "GET",
    token: str = "test-brain-token",
    body: dict | None = None,
) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Authorization": f"Bearer {token}"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(f"{base_url}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read().decode("utf-8"))


def test_mcp_route_allowed_brain_routes():
    assert _mcp_route_allowed("GET", ["api", "v1", "brain", "search"]) == (True, False)
    assert _mcp_route_allowed("GET", ["api", "v1", "brain", "stats"]) == (True, False)
    assert _mcp_route_allowed("GET", ["api", "v1", "brain", "radar"]) == (True, False)
    assert _mcp_route_allowed("POST", ["api", "v1", "brain", "index"]) == (True, True)
    assert _mcp_route_allowed("GET", ["api", "v1", "brain", "index"]) == (False, False)
    assert _mcp_route_allowed("POST", ["api", "v1", "brain", "search"]) == (False, False)


def test_brain_api_empty_db_graceful_responses(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "empty-brain.sqlite"
    monkeypatch.setenv("HUB_BRAIN_DB_PATH", str(db_path))

    srv, base_url, token = _start_server(tmp_path)
    try:
        code, stats = _req(base_url, "/api/v1/brain/stats", token=token)
        assert code == 200
        assert stats == {
            "total_docs": 0,
            "embedded_docs": 0,
            "by_repo": {},
            "by_type": {},
            "mode": "fts5",
            "last_indexed_at": None,
        }

        code, search = _req(base_url, "/api/v1/brain/search?q=keycloak", token=token)
        assert code == 200
        assert search["mode"] == "fts5"
        assert search["results"] == []

        code, radar = _req(base_url, "/api/v1/brain/radar", token=token)
        assert code == 200
        assert radar["summary"]["total_docs_scanned"] == 0

        code, err = _req(base_url, "/api/v1/brain/search?q=%20%20", token=token)
        assert code == 400
        assert "q" in err.get("error", "").lower()

        code, err = _req(base_url, "/api/v1/brain/search?q=test&limit=99", token=token)
        assert code == 400
    finally:
        srv.shutdown()
        srv.server_close()


def test_brain_api_index_search_stats_radar_and_privacy(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = tmp_path / "brain.sqlite"
    monkeypatch.setenv("HUB_BRAIN_DB_PATH", str(db_path))

    repo = tmp_path / "demo-repo"
    decisions = repo / "docs" / "decisions"
    decisions.mkdir(parents=True)
    (decisions / "D-0091-test.md").write_text(
        "---\nstatus: proposed\n---\n# D-0091 Test ADR\nKeycloak OIDC PKCE integration notes.\n",
        encoding="utf-8",
    )
    (repo / "README.md").write_text(
        "# Demo Repo\nHybrid BM25 and dense recall overview.\n",
        encoding="utf-8",
    )

    private_dir = tmp_path / "profile" / "Jon"
    private_dir.mkdir(parents=True)
    (private_dir / "secret.md").write_text(
        "# Private Journal\nTopSecretPersonalEntry.\n",
        encoding="utf-8",
    )

    monkeypatch.setenv("HUB_BRAIN_ROOTS", f"demo-repo={repo},private={private_dir}")

    srv, base_url, token = _start_server(tmp_path)
    try:
        # Outside configured HUB_BRAIN_ROOTS must be refused (403)
        outside = tmp_path / "outside"
        outside.mkdir()
        code, _ = _req(
            base_url,
            "/api/v1/brain/index",
            method="POST",
            token=token,
            body={"roots": [{"name": "outside", "path": str(outside)}]},
        )
        assert code == 403

        # String booleans like "false" must be refused (400)
        code, _ = _req(
            base_url,
            "/api/v1/brain/index",
            method="POST",
            token=token,
            body={"delete_missing": "false"},
        )
        assert code == 400

        code, idx = _req(
            base_url,
            "/api/v1/brain/index",
            method="POST",
            token=token,
            body={
                "roots": [
                    {"name": "demo-repo", "path": str(repo)},
                    {"name": "private", "path": str(private_dir)},
                ],
                "embed": False,
                "delete_missing": True,
            },
        )
        assert code == 200
        assert idx["indexed"] == 2
        assert idx["total_docs"] == 2
        assert idx["excluded"] >= 1

        code, stats = _req(base_url, "/api/v1/brain/stats", token=token)
        assert code == 200
        assert stats["total_docs"] == 2
        assert stats["embedded_docs"] == 0
        assert stats["by_repo"] == {"demo-repo": 2}
        assert stats["by_type"]["adr"] == 1
        assert stats["mode"] == "fts5"
        assert stats["last_indexed_at"] is not None
        assert str(tmp_path) not in json.dumps(stats)

        code, search = _req(
            base_url,
            "/api/v1/brain/search?q=Keycloak&limit=5&doc_type=adr&source_repo=demo-repo&use_embeddings=false",
            token=token,
        )
        assert code == 200
        assert search["mode"] == "fts5"
        assert len(search["results"]) == 1
        assert search["results"][0]["rel_path"].endswith("D-0091-test.md")

        # Excluded profile/Jon content must never appear in search results
        code, leak_search = _req(base_url, "/api/v1/brain/search?q=TopSecretPersonalEntry", token=token)
        assert code == 200
        assert leak_search["results"] == []

        code, radar = _req(base_url, "/api/v1/brain/radar", token=token)
        assert code == 200
        assert radar["summary"]["total_docs_scanned"] == 2
        assert radar["summary"]["proposed_adrs"] == 1
    finally:
        srv.shutdown()
        srv.server_close()
