"""Validation and live HTTP smoke tests for the 22 Dual-Unlock Integration Packs."""

from __future__ import annotations

import json
import threading
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

from loop_engine import api, packs

EXPECTED_IDS = [
    "antigravity",
    "claude-code",
    "codex",
    "docker",
    "github",
    "herdr",
    "hermes",
    "keycloak",
    "kubernetes",
    "local-gpu",
    "memory-providers",
    "neko-browser",
    "novnc-desktop",
    "obsidian-notebook",
    "openbao",
    "openclaw",
    "paperclip",
    "proxmox",
    "rex",
    "t3-code",
    "tailscale-dns",
    "ttyd-terminal",
]
ALLOWED_LICENSES = {"AGPL-3.0-only", "Apache-2.0", "BSD-3-Clause", "MIT", "MPL-2.0"}


def _repo_packs_dir() -> Path:
    return Path(__file__).resolve().parents[3] / "packs"


def test_starter_packs_load_and_validate():
    root = _repo_packs_dir()
    listed = packs.list_packs(packs_dir=root)
    assert len(listed) == 22
    assert [p["id"] for p in listed] == EXPECTED_IDS

    for pack_id in EXPECTED_IDS:
        pack = packs.get_pack(pack_id, packs_dir=root)
        assert pack["schema_version"] == "1"
        assert pack["license"] in ALLOWED_LICENSES
        assert pack["connector"]["mode"] in packs.CONNECTOR_MODES
        assert pack["connector"]["read_only"] is True
        assert all(action["read_only"] is True for action in pack["connector"]["actions"])
        if "skill_path" in pack:
            skill_file = root / pack_id / pack["skill_path"]
            assert skill_file.is_file(), f"missing SKILL.md for {pack_id}"


def test_starter_packs_served_over_live_http(monkeypatch):
    monkeypatch.setenv(packs.PACKS_DIR_ENV, str(_repo_packs_dir()))
    handler = api.make_handler(lambda: None, token=None, quiet=True)  # type: ignore[arg-type,return-value]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/packs") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["count"] == 22
            assert [p["id"] for p in data["packs"]] == EXPECTED_IDS

        for pack_id in EXPECTED_IDS:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/packs/{pack_id}") as resp:
                assert resp.status == 200
                data = json.loads(resp.read().decode("utf-8"))
                assert data["pack"]["id"] == pack_id
    finally:
        httpd.shutdown()
        httpd.server_close()
