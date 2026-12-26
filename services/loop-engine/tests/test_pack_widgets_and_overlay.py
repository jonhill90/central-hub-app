"""Tests for W30-S3: GET /api/v1/packs/widgets and tools/hub-chrome-overlay integrity."""

from __future__ import annotations

import json
import threading
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

from loop_engine import api, packs

REPO_ROOT = Path(__file__).resolve().parents[3]
OVERLAY_DIR = REPO_ROOT / "tools" / "hub-chrome-overlay"


def _write_pack(root: Path, pack_id: str, widgets: list[dict]) -> None:
    pack_dir = root / pack_id
    pack_dir.mkdir(parents=True, exist_ok=True)
    manifest = {
        "schema_version": "1",
        "id": pack_id,
        "name": f"{pack_id.title()} Pack",
        "version": "1.0.0",
        "license": "MIT",
        "description": f"Test pack for {pack_id}.",
        "connector": {
            "mode": "connect-existing",
            "probe": {"method": "GET", "path": "/health"},
            "auth": {"type": "none"},
            "actions": [{"id": "status", "summary": "Read status", "read_only": True}],
        },
        "widgets": widgets,
    }
    (pack_dir / "pack.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")


def test_list_pack_widgets_aggregates_dynamically(tmp_path: Path, monkeypatch) -> None:
    _write_pack(
        tmp_path,
        "alpha-pack",
        [{"id": "a1", "primitive": "stat-strip", "title": "Alpha Stats"}],
    )
    _write_pack(
        tmp_path,
        "beta-pack",
        [
            {"id": "b1", "primitive": "status-list", "title": "Beta Status"},
            {"id": "b2", "primitive": "live-feed", "title": "Beta Feed"},
        ],
    )
    monkeypatch.setenv(packs.PACKS_DIR_ENV, str(tmp_path))

    items = packs.list_pack_widgets()
    assert [i["pack_id"] for i in items] == ["alpha-pack", "beta-pack"]
    assert items[0]["status"] == "manifest_ready"
    assert items[0]["measured"] is False
    assert items[0]["widget_count"] == 1
    assert items[1]["widget_count"] == 2
    assert [w["primitive"] for w in items[1]["widgets"]] == ["status-list", "live-feed"]


def test_http_get_packs_widgets(tmp_path: Path, monkeypatch) -> None:
    _write_pack(
        tmp_path,
        "docker",
        [{"id": "containers", "primitive": "data-table", "title": "Containers"}],
    )
    _write_pack(
        tmp_path,
        "github",
        [{"id": "prs", "primitive": "status-list", "title": "Pull Requests"}],
    )
    monkeypatch.setenv(packs.PACKS_DIR_ENV, str(tmp_path))

    handler = api.make_handler(lambda: None, token=None, quiet=True)  # type: ignore[arg-type,return-value]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/packs/widgets") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["count"] == 2
            assert data["widget_count"] == 2
            assert [p["pack_id"] for p in data["packs"]] == ["docker", "github"]
            for item in data["packs"]:
                assert item["status"] == "manifest_ready"
                assert item["measured"] is False
                assert item["read_only"] is True
                assert isinstance(item["widgets"], list)
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_hub_chrome_overlay_files_and_manifest() -> None:
    expected = {
        "LICENSE",
        "README.md",
        "background.js",
        "bridge-server.mjs",
        "content.js",
        "manifest.json",
        "overlay.css",
    }
    present = {p.name for p in OVERLAY_DIR.iterdir() if p.is_file()}
    assert expected.issubset(present)
    license_text = (OVERLAY_DIR / "LICENSE").read_text(encoding="utf-8")
    assert "MIT License" in license_text
    manifest = json.loads((OVERLAY_DIR / "manifest.json").read_text(encoding="utf-8"))
    assert manifest["manifest_version"] == 3
    bridge = (OVERLAY_DIR / "bridge-server.mjs").read_text(encoding="utf-8")
    assert '"127.0.0.1"' in bridge
    assert '"3789"' in bridge


def test_overlay_files_contain_no_private_hostnames_or_paths() -> None:
    import re

    leak_re = re.compile(
        r"(\.ts\.net|/Users/[a-zA-Z0-9._-]+|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|\b10\.\d+\.\d+\.\d+)"
    )
    for path in OVERLAY_DIR.iterdir():
        if path.is_file():
            text = path.read_text(encoding="utf-8")
            assert not leak_re.search(text), f"unexpected private identifier in {path.name}"
