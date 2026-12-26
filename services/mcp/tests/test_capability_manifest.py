"""Tests for W27-S3: capability_manifest MCP tool & strict recursive secret scrubbing."""

from __future__ import annotations

import asyncio
import importlib

from hub_mcp import capability_manifest, loop_control, server


def test_scrub_secrets_redacts_nested_sensitive_keys_and_values() -> None:
    raw = {
        "schema_version": "1",
        "secret_value": "top-secret",
        "access_token": "tok-123",
        "access_key": "ak-1",
        "signing_key": "sk-1",
        "client_secret": "cs-1",
        "db_password": "pw",
        "auth_header": "Bearer abc",
        "bearer": "b",
        "cookie": "c",
        "jwt": "j",
        "dsn": "postgres://u:p@h/db",
        "note": "leaked AIzaSyDummyKey12345 and xoxb-123456-abcdef and Bearer mytok",
        "safe_slug": "task-runner",
        "aws": "AKIA1234567890ABCDEF",
        "gh_pat": "github_pat_1234567890abcdef",
        "pem": ("-----" + "BEGIN RSA " + "PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----" + "END RSA " + "PRIVATE KEY-----"),
        "credentials": {"api_key": "k1", "private_key": "pk"},
        "packs": [{"id": "demo", "token": "t", "key": "raw-k"}],
    }
    clean = capability_manifest.scrub_secrets(raw)
    assert clean["schema_version"] == "1"
    for k in ("secret_value", "access_token", "access_key", "signing_key", "client_secret",
              "db_password", "auth_header", "bearer", "cookie", "jwt", "dsn", "credentials"):
        assert clean[k] == "[REDACTED]"
    assert "AIzaSyDummyKey12345" not in clean["note"]
    assert "xoxb-123456-abcdef" not in clean["note"]
    assert "mytok" not in clean["note"]
    assert clean["safe_slug"] == "task-runner"
    assert clean["aws"] == "[REDACTED]"
    assert clean["gh_pat"] == "[REDACTED]"
    assert "MIIEowIBAAKCAQEA" not in clean["pem"]
    assert clean["pem"] == "[REDACTED]"
    assert clean["packs"][0] == {"id": "demo", "token": "[REDACTED]", "key": "[REDACTED]"}


def test_capability_manifest_local_fallback(monkeypatch) -> None:
    monkeypatch.delenv(loop_control.URL_ENV, raising=False)
    result = capability_manifest.get_manifest()
    assert result["ok"] is True
    assert result["manifest"]["source"] == "local_fallback"
    assert "sqlite" in result["manifest"]["memory_providers"]
    assert "http_facade" in result["manifest"]["memory_providers"]


def test_capability_manifest_upstream_round_trip_scrubbed(monkeypatch) -> None:
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.setattr(
        loop_control,
        "_control",
        lambda check, req, admin=False: {
            "ok": True,
            "result": {
                "schema_version": "1",
                "memory_providers": ["http_facade", "sqlite"],
                "packs": [],
                "connectors": [{"id": "c1", "api_key": "leaked-key", "token": "leaked-tok"}],
                "flags": {"equipped": {}, "available": {}, "evaluated": {"mastery_cards": 1}},
            },
        },
    )
    result = capability_manifest.get_manifest()
    assert result["ok"] is True
    assert result["manifest"]["connectors"][0]["api_key"] == "[REDACTED]"
    assert result["manifest"]["connectors"][0]["token"] == "[REDACTED]"


def test_capability_manifest_opt_in_registration(monkeypatch) -> None:
    names = [t.name for t in asyncio.run(server.mcp.list_tools())]
    assert "capability_manifest" not in names  # default 39-tool contract preserved
    assert capability_manifest.enabled() is False

    monkeypatch.setenv(capability_manifest.ENABLED_ENV, "1")
    importlib.reload(server)
    try:
        assert capability_manifest.enabled() is True
        enabled_names = [t.name for t in asyncio.run(server.mcp.list_tools())]
        assert "capability_manifest" in enabled_names
    finally:
        monkeypatch.delenv(capability_manifest.ENABLED_ENV, raising=False)
        importlib.reload(server)
