"""Tests for W27-S3: capability_manifest MCP tool & strict recursive secret scrubbing."""

from __future__ import annotations

import asyncio

from hub_mcp import capability_manifest, loop_control, server


def test_scrub_secrets_redacts_nested_sensitive_keys() -> None:
    raw = {
        "schema_version": "1",
        "secret_value": "top-secret",
        "access_token": "tok-123",
        "db_password": "pw",
        "auth_header": "Bearer abc",
        "credentials": {"api_key": "k1", "private_key": "pk"},
        "packs": [{"id": "demo", "token": "t", "key": "raw-k"}],
    }
    clean = capability_manifest.scrub_secrets(raw)
    assert clean["schema_version"] == "1"
    assert clean["secret_value"] == "[REDACTED]"
    assert clean["access_token"] == "[REDACTED]"
    assert clean["db_password"] == "[REDACTED]"
    assert clean["auth_header"] == "[REDACTED]"
    assert clean["credentials"] == "[REDACTED]"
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
    assert result["result"]["connectors"][0]["api_key"] == "[REDACTED]"
    assert result["result"]["connectors"][0]["token"] == "[REDACTED]"


def test_capability_manifest_opt_in_registration() -> None:
    names = [t.name for t in asyncio.run(server.mcp.list_tools())]
    assert "capability_manifest" not in names  # default 39-tool contract preserved
    assert capability_manifest.enabled() is False
