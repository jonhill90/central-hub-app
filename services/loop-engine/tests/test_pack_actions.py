"""Tests for W54-S1a Callable Integration Pack Action Adapters & Structured Audit Receipts.

Exercises real HTTP (loopback ThreadingHTTPServer), real filesystem vaults, and real SQLite FTS5
databases across all 6 core packs: github, docker, kubernetes, argocd, obsidian-notebook,
and memory-providers.
"""

from __future__ import annotations

import http.server
import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

import pytest

from loop_engine.pack_actions import (
    CORE_ACTION_PACKS,
    PackActionExecutor,
    PackActionInvalidParams,
    PackActionNotFound,
    execute_pack_action,
    list_pack_actions,
)


class _FixtureHTTPServer:
    """Minimal real loopback HTTP server for unmocked transport & header testing."""

    def __init__(self, routes: dict[str, tuple[int, Any]]) -> None:
        self.routes = routes
        self.seen_requests: list[dict[str, Any]] = []
        parent = self

        class _Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802
                parent.seen_requests.append({
                    "path": self.path,
                    "authorization": self.headers.get("Authorization"),
                    "api_key": self.headers.get("api-key"),
                })
                if self.path == "/redirect":
                    self.send_response(302)
                    self.send_header("Location", "http://127.0.0.1:9/evil")
                    self.end_headers()
                    return
                match = parent.routes.get(self.path)
                if match is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                code, payload = match
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                if isinstance(payload, str):
                    self.wfile.write(payload.encode("utf-8"))
                else:
                    self.wfile.write(json.dumps(payload).encode("utf-8"))

            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.base_url = f"http://127.0.0.1:{self._server.server_address[1]}"
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def __enter__(self) -> _FixtureHTTPServer:
        self._thread.start()
        return self

    def __exit__(self, *args: Any) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=3.0)


def _assert_valid_receipt(receipt: dict[str, Any], pack_id: str, action: str) -> None:
    assert receipt["receipt_id"].startswith("pact-")
    assert receipt["pack_id"] == pack_id
    assert receipt["action"] == action
    assert receipt["read_only"] is True
    assert isinstance(receipt["duration_ms"], int) and receipt["duration_ms"] >= 0
    assert isinstance(receipt["audit_sha256"], str) and len(receipt["audit_sha256"]) == 64
    assert isinstance(receipt["params_keys"], list)
    assert receipt["started_at"].endswith("Z")
    assert receipt["ended_at"].endswith("Z")


def test_catalog_covers_all_six_core_packs() -> None:
    catalog = list_pack_actions()
    assert set(catalog["packs"]) == set(CORE_ACTION_PACKS)
    assert catalog["count"] >= 16
    assert all(a["read_only"] is True for a in catalog["actions"])

    gh = list_pack_actions("github")
    assert gh["pack_id"] == "github"
    assert {a["action"] for a in gh["actions"]} == {"list_repos", "list_pull_requests", "get_ci_status"}

    with pytest.raises(PackActionNotFound):
        list_pack_actions("nonexistent-pack")


def test_github_actions_real_http_and_token_redaction() -> None:
    routes = {
        "/user/repos?per_page=5&sort=updated": (
            200,
            [{"full_name": "acme/central-hub-app", "private": False, "default_branch": "main", "updated_at": "2026-12-27T10:00:00Z", "open_issues_count": 2}],
        ),
        "/repos/acme/central-hub-app/pulls?state=open&per_page=5": (
            200,
            [{"number": 204, "title": "W54 triggers", "state": "open", "draft": False, "user": {"login": "alice"}, "head": {"ref": "feat/w54"}, "updated_at": "2026-12-27T10:05:00Z"}],
        ),
        "/repos/acme/central-hub-app/commits/main/check-runs?per_page=5": (
            200,
            {"total_count": 1, "check_runs": [{"name": "pytest", "status": "completed", "conclusion": "success", "completed_at": "2026-12-27T10:06:00Z"}]},
        ),
    }
    secret_token = "ghp_TESTSECRETTOKEN1234567890ABCDEF"
    with _FixtureHTTPServer(routes) as srv:
        ex = PackActionExecutor(
            env={"GITHUB_TOKEN": secret_token},
            github_api_base=srv.base_url,
            which=lambda _: None,
        )
        r1 = ex.execute("github", "list_repos", {"limit": 5}, actor="tester")
        _assert_valid_receipt(r1, "github", "list_repos")
        assert r1["ok"] is True and r1["status"] == "ok" and r1["measured"] is True
        assert r1["data"]["repos"][0]["full_name"] == "acme/central-hub-app"
        assert secret_token not in json.dumps(r1)

        r2 = ex.execute("github", "list_pull_requests", {"repo": "acme/central-hub-app", "state": "open", "limit": 5})
        assert r2["ok"] is True
        assert r2["data"]["pull_requests"][0]["number"] == 204

        r3 = ex.execute("github", "get_ci_status", {"repo": "acme/central-hub-app", "ref": "main", "limit": 5})
        assert r3["ok"] is True
        assert r3["data"]["check_runs"][0]["conclusion"] == "success"
        assert srv.seen_requests[0]["authorization"] == f"Bearer {secret_token}"


def test_docker_actions_real_http_and_env_secret_stripping() -> None:
    routes = {
        "/containers/json?all=1": (
            200,
            [{"Id": "abcdef1234567890", "Names": ["/hub-web"], "Image": "ghcr.io/acme/web:1", "State": "running", "Status": "Up 2 hours"}],
        ),
        "/containers/hub-web/json": (
            200,
            {
                "Id": "abcdef1234567890",
                "Name": "/hub-web",
                "Created": "2026-12-27T08:00:00Z",
                "RestartCount": 0,
                "State": {"Status": "running", "Running": True, "Health": {"Status": "healthy"}},
                "Config": {
                    "Image": "ghcr.io/acme/web:1",
                    "Env": ["DATABASE_PASSWORD=super-secret-db-pass", "API_KEY=sk-12345678901234567890"],
                },
            },
        ),
        "/info": (
            200,
            {"ServerVersion": "27.3.1", "OperatingSystem": "Linux", "Containers": 5, "ContainersRunning": 4, "ContainersStopped": 1, "Images": 12, "NCPU": 8, "MemTotal": 16000000000},
        ),
    }
    with _FixtureHTTPServer(routes) as srv:
        ex = PackActionExecutor(env={"DOCKER_HOST": srv.base_url}, which=lambda _: None)

        c_list = ex.execute("docker", "list_containers", {"all": True, "limit": 10})
        _assert_valid_receipt(c_list, "docker", "list_containers")
        assert c_list["ok"] is True
        assert c_list["data"]["containers"][0]["names"] == ["hub-web"]

        insp = ex.execute("docker", "inspect_container", {"container_id": "hub-web"})
        assert insp["ok"] is True
        assert insp["data"]["container"]["health"] == "healthy"
        # Container Env secrets MUST NEVER appear in inspect receipts!
        serialized = json.dumps(insp)
        assert "super-secret-db-pass" not in serialized
        assert "sk-12345678901234567890" not in serialized

        info = ex.execute("docker", "engine_info", {})
        assert info["ok"] is True
        assert info["data"]["server_version"] == "27.3.1"


def test_kubernetes_and_argocd_actions_real_http() -> None:
    routes = {
        "/api/v1/nodes": (
            200,
            {
                "items": [
                    {
                        "metadata": {"name": "node-1"},
                        "status": {
                            "conditions": [{"type": "Ready", "status": "True"}],
                            "nodeInfo": {"kubeletVersion": "v1.31.2", "osImage": "Talos", "architecture": "amd64"},
                        },
                    }
                ]
            },
        ),
        "/api/v1/namespaces/central-hub/pods": (
            200,
            {
                "items": [
                    {
                        "metadata": {"name": "loop-engine-0", "namespace": "central-hub", "annotations": {"secret": "hidden"}},
                        "spec": {"nodeName": "node-1", "containers": [{"name": "app", "env": [{"name": "TOKEN", "value": "LEAKME"}]}]},
                        "status": {"phase": "Running", "containerStatuses": [{"ready": True, "restartCount": 0}]},
                    }
                ]
            },
        ),
        "/healthz": (200, "ok"),
        "/api/v1/applications": (
            200,
            {
                "items": [
                    {
                        "metadata": {"name": "central-hub", "namespace": "argocd"},
                        "spec": {"project": "default", "source": {"targetRevision": "main", "path": "apps/central-hub"}},
                        "status": {"sync": {"status": "Synced"}, "health": {"status": "Healthy"}},
                    }
                ]
            },
        ),
        "/api/v1/applications/central-hub": (
            200,
            {
                "metadata": {"name": "central-hub", "namespace": "argocd"},
                "spec": {"project": "default", "source": {"targetRevision": "main", "path": "apps/central-hub"}},
                "status": {"sync": {"status": "Synced"}, "health": {"status": "Healthy"}},
            },
        ),
    }
    with _FixtureHTTPServer(routes) as srv:
        ex = PackActionExecutor(
            env={"KUBERNETES_API_URL": srv.base_url, "ARGOCD_URL": srv.base_url},
            which=lambda _: None,
        )

        nodes = ex.execute("kubernetes", "k8s_nodes", {"limit": 5})
        assert nodes["ok"] is True
        assert nodes["data"]["nodes"][0]["ready"] is True

        pods = ex.execute("kubernetes", "k8s_workloads", {"namespace": "central-hub", "limit": 5})
        assert pods["ok"] is True
        assert pods["data"]["workloads"][0]["phase"] == "Running"
        assert "LEAKME" not in json.dumps(pods)

        argo_h = ex.execute("argocd", "health")
        assert argo_h["ok"] is True and argo_h["data"]["http_status"] == 200

        argo_list = ex.execute("argocd", "list_applications", {"limit": 5})
        assert argo_list["ok"] is True
        assert argo_list["data"]["applications"][0]["sync_status"] == "Synced"

        argo_one = ex.execute("argocd", "get_application_status", {"name": "central-hub"})
        assert argo_one["ok"] is True
        assert argo_one["data"]["application"]["health_status"] == "Healthy"


def test_obsidian_notebook_actions_real_vault_and_privacy_and_traversal_guards(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    (vault / "01-notes").mkdir(parents=True)
    (vault / "01-notes" / "alpha.md").write_text("# Alpha Architecture\nHello world\n", encoding="utf-8")
    (vault / "01-notes" / "beta.md").write_text("# Beta Notes\nMore text\n", encoding="utf-8")
    (vault / ".obsidian").mkdir()
    (vault / ".obsidian" / "ignored.md").write_text("# Ignored\n", encoding="utf-8")
    # Strict privacy exclusion for profile/Jon
    (vault / "profile" / "Jon").mkdir(parents=True)
    (vault / "profile" / "Jon" / "private.md").write_text("# Private Journal\n", encoding="utf-8")

    ex = PackActionExecutor(env={}, vault_root=vault)

    stats = ex.execute("obsidian-notebook", "notebook_stats")
    _assert_valid_receipt(stats, "obsidian-notebook", "notebook_stats")
    assert stats["ok"] is True
    assert stats["data"]["note_count"] == 2  # excludes .obsidian and profile/Jon!

    recent = ex.execute("obsidian-notebook", "notebook_recent", {"subdir": "01-notes", "limit": 5})
    assert recent["ok"] is True
    assert recent["data"]["count"] == 2
    assert all("profile" not in n["path"].lower() for n in recent["data"]["notes"])
    assert {n["title"] for n in recent["data"]["notes"]} == {"Alpha Architecture", "Beta Notes"}

    with pytest.raises(PackActionInvalidParams):
        ex.execute("obsidian-notebook", "notebook_recent", {"subdir": "../../etc"})


def test_memory_providers_real_sqlite_fts5_and_qdrant_http(tmp_path: Path) -> None:
    db_path = tmp_path / "hub-brain.sqlite"
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("CREATE VIRTUAL TABLE brain_fts USING fts5(title, body)")
        conn.execute(
            "INSERT INTO brain_fts(title, body) VALUES (?, ?)",
            ("Wave 54 Triggers", "Event-driven trigger subscribers with contact admin@example.com and token sk-abc123456789012345678"),
        )
        conn.execute(
            "INSERT INTO brain_fts(title, body) VALUES (?, ?)",
            ("Argo CD GitOps", "Declarative reconciliation for home cluster"),
        )
        conn.commit()
    finally:
        conn.close()

    routes = {"/collections": (200, {"result": {"collections": [{"name": "hub_chunks"}]}})}
    with _FixtureHTTPServer(routes) as srv:
        ex = PackActionExecutor(
            env={"QDRANT_URL": srv.base_url, "QDRANT_API_KEY": "qdrant-secret-key"},
            memory_db_path=db_path,
        )

        health = ex.execute("memory-providers", "sqlite_fts5_health")
        _assert_valid_receipt(health, "memory-providers", "sqlite_fts5_health")
        assert health["ok"] is True
        assert health["data"]["fts5_available"] is True
        assert health["data"]["db_exists"] is True

        cols = ex.execute("memory-providers", "list_collections")
        assert cols["ok"] is True
        by_provider = {p["provider"]: p for p in cols["data"]["providers"]}
        assert by_provider["qdrant"]["status"] == "ok"
        assert by_provider["qdrant"]["collections"] == [{"name": "hub_chunks"}]
        assert "qdrant-secret-key" not in json.dumps(cols)

        search = ex.execute("memory-providers", "search_memories", {"query": "trigger subscribers!", "limit": 5})
        assert search["ok"] is True
        assert search["data"]["count"] == 1
        body_out = search["data"]["results"][0]["body"]
        assert "admin@example.com" not in body_out
        assert "sk-abc123456789012345678" not in body_out
        assert "[REDACTED]" in body_out


def test_honest_unconfigured_offline_auth_and_validation_refusals() -> None:
    ex = PackActionExecutor(env={}, which=lambda _: None)

    # Unconfigured Argo CD reports honestly, never fabricates ok=True.
    unconf = ex.execute("argocd", "list_applications")
    assert unconf["status"] == "not_configured"
    assert unconf["ok"] is False
    assert unconf["measured"] is False

    # HTTP 401 reports auth_required honestly; HTTP 302 redirect is refused cleanly.
    routes = {"/healthz": (401, {"error": "unauthorized"})}
    with _FixtureHTTPServer(routes) as srv:
        ex_auth = PackActionExecutor(env={"ARGOCD_URL": srv.base_url})
        auth_res = ex_auth.execute("argocd", "health")
        assert auth_res["status"] == "auth_required"
        assert auth_res["ok"] is False
        assert auth_res["measured"] is True

        # Redirect refusal check via direct _default_http_get
        code, _, err = ex_auth.http_get(f"{srv.base_url}/redirect", 1.0, None)
        assert code == 302 and err == "http_302"

    # Unknown packs/actions -> 404
    with pytest.raises(PackActionNotFound):
        execute_pack_action("unknown-pack", "list_repos", executor=ex)
    with pytest.raises(PackActionNotFound):
        execute_pack_action("github", "delete_repo", executor=ex)

    # Invalid params / injection attempts -> 400
    with pytest.raises(PackActionInvalidParams):
        ex.execute("github", "list_repos", {"bogus": 1})
    with pytest.raises(PackActionInvalidParams):
        ex.execute("github", "list_pull_requests", {"repo": "../evil;rm -rf /"})
    with pytest.raises(PackActionInvalidParams):
        ex.execute("docker", "inspect_container", {"container_id": "--privileged"})
    with pytest.raises(PackActionInvalidParams):
        ex.execute("kubernetes", "k8s_workloads", {"namespace": "../kube-system"})
    with pytest.raises(PackActionInvalidParams):
        ex.execute("github", "list_repos", {"limit": True})  # type: ignore[dict-item]

    # Audit receipt history is tracked cleanly.
    history = ex.recent_receipts(limit=10)
    assert len(history) == 1
    assert history[0]["receipt_id"] == unconf["receipt_id"]
