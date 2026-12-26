"""Tests for Dual-Unlock Integration Pack schema v1 loader, validator, and HTTP routes."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from loop_engine import api, packs


def _valid_manifest(pack_id: str = "demo-pack", **overrides) -> dict:
    base = {
        "schema_version": "1",
        "id": pack_id,
        "name": "Demo Pack",
        "version": "1.0.0",
        "license": "MIT",
        "description": "A minimal valid Dual-Unlock Integration Pack.",
        "connector": {
            "mode": "connect-existing",
            "probe": {"method": "GET", "path": "/health"},
            "auth": {"type": "bearer", "token_env": "${DEMO_PACK_TOKEN}"},
            "actions": [{"id": "status", "summary": "Read status", "read_only": True}],
        },
        "widgets": [
            {"id": "health-strip", "primitive": "stat-strip", "title": "Health"},
            {"id": "events", "primitive": "live-feed", "title": "Live Events"},
        ],
        "room": {"slug": "demo"},
        "skill_path": "SKILL.md",
        "deploy": {"supported": False},
        "tags": ["demo", "integration"],
    }
    base.update(overrides)
    return base


def _write_pack(root: Path, dir_name: str, payload: dict | str) -> Path:
    pack_dir = root / dir_name
    pack_dir.mkdir(parents=True, exist_ok=True)
    manifest = pack_dir / "pack.json"
    if isinstance(payload, str):
        manifest.write_text(payload, encoding="utf-8")
    else:
        manifest.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return manifest


def test_schema_file_exists_and_declares_all_primitives():
    schema_path = Path(__file__).resolve().parents[3] / "packs" / "schema" / "pack.schema.json"
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    assert schema["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    primitives = set(schema["properties"]["widgets"]["items"]["properties"]["primitive"]["enum"])
    assert primitives == packs.WIDGET_PRIMITIVES
    assert len(primitives) == 8


def test_list_and_get_valid_packs_sorted(tmp_path, monkeypatch):
    _write_pack(tmp_path, "zeta-pack", _valid_manifest("zeta-pack"))
    _write_pack(tmp_path, "alpha-pack", _valid_manifest("alpha-pack"))
    (tmp_path / "schema").mkdir()
    monkeypatch.setenv(packs.PACKS_DIR_ENV, str(tmp_path))

    listed = packs.list_packs()
    assert [p["id"] for p in listed] == ["alpha-pack", "zeta-pack"]
    assert all(p["connector"]["read_only"] is True for p in listed)

    one = packs.get_pack("alpha-pack")
    assert one["name"] == "Demo Pack"
    assert one["version"] == "1.0.0"


def test_invalid_schema_fails_closed(tmp_path):
    # Missing required field
    bad = _valid_manifest("bad-pack")
    del bad["description"]
    with pytest.raises(packs.PackValidationError, match="missing required field: description"):
        packs.validate_pack(bad)

    # Bad schema version
    with pytest.raises(packs.PackValidationError, match="schema_version"):
        packs.validate_pack(_valid_manifest("bad-pack", schema_version="2"))

    # Invalid slug
    with pytest.raises(packs.PackValidationError, match="id must match"):
        packs.validate_pack(_valid_manifest("Bad_Slug"))

    # Directory mismatch
    _write_pack(tmp_path, "dir-a", _valid_manifest("dir-b"))
    with pytest.raises(packs.PackValidationError, match="does not match directory"):
        packs.get_pack("dir-a", packs_dir=tmp_path)

    # Invalid JSON
    _write_pack(tmp_path, "broken-json", "{not valid json")
    with pytest.raises(packs.PackValidationError, match="invalid JSON"):
        packs.get_pack("broken-json", packs_dir=tmp_path)


def test_unknown_widget_primitive_rejected():
    bad = _valid_manifest(
        "bad-widget",
        widgets=[{"id": "w1", "primitive": "pie-chart", "title": "Unsupported"}],
    )
    with pytest.raises(packs.PackValidationError, match="not a valid widget primitive"):
        packs.validate_pack(bad)


def test_path_traversal_rejected(tmp_path):
    with pytest.raises(packs.PackNotFoundError):
        packs.get_pack("../etc", packs_dir=tmp_path)
    with pytest.raises(packs.PackNotFoundError):
        packs.get_pack("a/b", packs_dir=tmp_path)
    with pytest.raises(packs.PackValidationError, match="safe relative path"):
        packs.validate_pack(_valid_manifest("bad-skill", skill_path="../SKILL.md"))


@pytest.mark.parametrize(
    "secret_value",
    [
        "sk-1234567890abcdefghijklmnop",
        "ghp_1234567890abcdefghijklmnopqrstuv",
        "github_pat_1234567890abcdefghijklmnopqrstuv",
        "AKIAIOSFODNN7EXAMPLE",
        "-----BEGIN RSA PRIVATE KEY-----",
    ],
)
def test_secret_literals_rejected(secret_value):
    bad = _valid_manifest("secret-pack", description=f"bad {secret_value}")
    with pytest.raises(packs.PackValidationError, match="secret literal detected"):
        packs.validate_pack(bad)


def test_inline_credential_without_env_placeholder_rejected():
    bad = _valid_manifest("cred-pack")
    bad["connector"]["auth"] = {"type": "bearer", "token": "plain-inline-value"}
    with pytest.raises(packs.PackValidationError, match="env-var placeholder"):
        packs.validate_pack(bad)

    ok = _valid_manifest("cred-ok")
    ok["connector"]["auth"] = {"type": "bearer", "token": "${DEMO_TOKEN}"}
    assert packs.validate_pack(ok)["id"] == "cred-ok"


def test_http_routes_list_get_and_404(tmp_path, monkeypatch):
    _write_pack(tmp_path, "demo-pack", _valid_manifest("demo-pack"))
    monkeypatch.setenv(packs.PACKS_DIR_ENV, str(tmp_path))

    handler = api.make_handler(lambda: None, token=None, quiet=True)  # type: ignore[arg-type,return-value]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/packs") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["count"] == 1
            assert data["packs"][0]["id"] == "demo-pack"

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/packs/demo-pack") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["pack"]["id"] == "demo-pack"

        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/packs/missing-pack")
        assert exc.value.code == 404

        with pytest.raises(urllib.error.HTTPError) as exc:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/api/v1/packs/Bad_ID")
        assert exc.value.code == 404
    finally:
        httpd.shutdown()
        httpd.server_close()
