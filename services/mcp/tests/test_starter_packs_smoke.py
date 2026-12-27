"""End-to-end smoke test: hub-mcp pack_list/pack_inspect against live loop-engine serving repo packs/."""

from __future__ import annotations

import importlib
import sys
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from hub_mcp import auth, connector_bridge, loop_control, server

TOKEN = "stub-loop-token-0123456789abcdef"
EXPECTED_IDS = [
    "antigravity",
    "argocd",
    "caddy",
    "cilium",
    "claude-code",
    "cluster-pki-secrets",
    "codex",
    "docker",
    "github",
    "herdr",
    "hermes",
    "keycloak",
    "kubernetes",
    "local-gpu",
    "memory-providers",
    "model-router",
    "neko-browser",
    "novnc-desktop",
    "observability-stack",
    "obsidian-notebook",
    "openbao",
    "openclaw",
    "opentofu-ansible",
    "opnsense",
    "orca",
    "paperclip",
    "playwright",
    "postgresql-facts",
    "proxmox",
    "restic-backups",
    "rex",
    "t3-code",
    "tailscale-dns",
    "ttyd-terminal",
    "valkey",
]


def test_hub_mcp_discovers_starter_packs_from_live_loop_engine(monkeypatch, tmp_path):
    repo_root = Path(__file__).resolve().parents[3]
    loop_engine_src = str(repo_root / "services" / "loop-engine" / "src")
    if loop_engine_src not in sys.path:
        sys.path.insert(0, loop_engine_src)

    from loop_engine import api, packs

    monkeypatch.setenv(packs.PACKS_DIR_ENV, str(repo_root / "packs"))
    handler = api.make_handler(lambda: None, token=TOKEN, quiet=True)  # type: ignore[arg-type,return-value]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    url = f"http://127.0.0.1:{httpd.server_address[1]}"
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    token_file = tmp_path / "token"
    token_file.write_text(TOKEN)
    monkeypatch.setenv(loop_control.URL_ENV, url)
    monkeypatch.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
    monkeypatch.setenv(connector_bridge.ENABLED_ENV, "1")
    importlib.reload(server)

    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        listed = server.pack_list()
        assert listed["ok"] is True
        assert listed["result"]["count"] == 35
        assert [p["id"] for p in listed["result"]["packs"]] == EXPECTED_IDS

        inspected = server.pack_inspect("docker")
        assert inspected["ok"] is True
        assert inspected["result"]["pack"]["id"] == "docker"
        assert inspected["result"]["pack"]["license"] == "Apache-2.0"
        assert inspected["result"]["pack"]["connector"]["read_only"] is True

        agy = server.pack_inspect("antigravity")
        assert agy["ok"] is True
        assert agy["result"]["pack"]["id"] == "antigravity"
        assert agy["result"]["pack"]["license"] == "MIT"
        assert agy["result"]["pack"]["connector"]["read_only"] is True
    finally:
        auth._caller.reset(tok)
        httpd.shutdown()
        httpd.server_close()
        monkeypatch.delenv(connector_bridge.ENABLED_ENV, raising=False)
        importlib.reload(server)
