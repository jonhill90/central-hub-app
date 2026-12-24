"""Pluggable memory provider tests: selection, fail-closed validation, SQLite FTS5 search/redaction/writes."""

from __future__ import annotations

import asyncio
import importlib
import os
import stat

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, memory_bridge, memory_providers, server


@pytest.fixture(autouse=True)
def _reset(monkeypatch):
    monkeypatch.setattr(auth, "_http_app_built", False)
    for env in (
        memory_bridge.ENABLED_ENV,
        memory_bridge.UPSTREAM_URL_ENV,
        memory_bridge.PROVIDER_ENV,
        memory_bridge.SQLITE_PATH_ENV,
        memory_bridge.SQLITE_WRITE_ENV,
        memory_bridge.COLLECTIONS_ENV,
        "HUB_MCP_PAPERCLIP_ENABLED",
        "HUB_MCP_SIGNALS_ENABLED",
    ):
        monkeypatch.delenv(env, raising=False)
    yield
    monkeypatch.undo()
    importlib.reload(server)


def _names():
    return [t.name for t in asyncio.run(server.mcp.list_tools())]


def _sqlite_env(monkeypatch, tmp_path, *, write=False):
    db = tmp_path / "mem.db"
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.PROVIDER_ENV, "sqlite")
    monkeypatch.setenv(memory_bridge.SQLITE_PATH_ENV, str(db))
    if write:
        monkeypatch.setenv(memory_bridge.SQLITE_WRITE_ENV, "1")
    return db


def test_registry_builtins_and_default_selection(monkeypatch):
    assert set(memory_providers.available()) >= {"http_facade", "sqlite"}
    assert memory_providers.selected_name() == "http_facade"
    monkeypatch.setenv(memory_bridge.PROVIDER_ENV, " SQLite ")
    assert memory_providers.selected_name() == "sqlite"
    assert isinstance(memory_providers.get_provider(), memory_providers.MemoryProvider)
    monkeypatch.setenv(memory_bridge.PROVIDER_ENV, "http_facade")
    assert memory_providers.get_provider().name == "http_facade"


def test_unknown_provider_fails_closed(monkeypatch):
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.PROVIDER_ENV, "nope; DROP")
    assert memory_bridge.enabled() is True  # registered so the misconfiguration is visible
    assert memory_bridge.search("hello") == {"available": False, "reason": "memory_bridge_misconfigured"}
    assert memory_bridge.stats() == {"available": False, "reason": "memory_bridge_misconfigured"}


def test_register_custom_provider_rejects_bad_or_duplicate_names():
    with pytest.raises(ValueError):
        memory_providers.register("sqlite", lambda: None)
    with pytest.raises(ValueError):
        memory_providers.register("Bad-Name", lambda: None)


def test_sqlite_default_inventory_unchanged_and_tools_registered(monkeypatch, tmp_path):
    importlib.reload(server)
    assert tuple(_names()) == ORDER and len(_names()) == 39
    _sqlite_env(monkeypatch, tmp_path)
    importlib.reload(server)
    assert tuple(_names()) == ORDER + memory_bridge.TOOLS and len(_names()) == 41
    _sqlite_env(monkeypatch, tmp_path, write=True)
    importlib.reload(server)
    assert tuple(_names()) == ORDER + memory_bridge.TOOLS + memory_bridge.WRITE_TOOLS


def test_sqlite_requires_valid_absolute_path(monkeypatch, tmp_path):
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.PROVIDER_ENV, "sqlite")
    for bad in ("", "relative.db", str(tmp_path / "missing_dir" / "m.db"), str(tmp_path) + "/../x.db", str(tmp_path)):
        monkeypatch.setenv(memory_bridge.SQLITE_PATH_ENV, bad)
        out = memory_bridge.search("hello")
        assert out == {"available": False, "reason": "memory_bridge_misconfigured"}, bad


def test_sqlite_empty_store_search_and_stats(monkeypatch, tmp_path):
    db = _sqlite_env(monkeypatch, tmp_path)
    out = memory_bridge.search("anything")
    assert out["ok"] is True and out["hits"] == [] and out["count"] == 0
    st = memory_bridge.stats()
    assert st["ok"] is True and st["provider"] == "sqlite" and st["writable"] is False
    assert st["total_points"] == 0 and [c["name"] for c in st["collections"]] == list(memory_bridge.DEFAULT_COLLECTIONS)
    assert not db.exists()  # reads never create the store


def test_remember_disabled_by_default(monkeypatch, tmp_path):
    db = _sqlite_env(monkeypatch, tmp_path)
    assert memory_bridge.remember("note") == {"available": False, "reason": "memory_write_disabled"}
    assert not db.exists()


def test_remember_then_search_roundtrip_and_stats(monkeypatch, tmp_path):
    db = _sqlite_env(monkeypatch, tmp_path, write=True)
    r1 = memory_bridge.remember("Starter hub uses SQLite full text search", metadata={"source": "test", "n": 3})
    assert r1["ok"] is True and r1["redacted"] is False and r1["collection"] == "shared_cross_harness"
    memory_bridge.remember("Unrelated gardening note about tomatoes")
    memory_bridge.remember("hermes private fact about sqlite", collection="hermes_default")
    assert stat.S_IMODE(os.stat(db).st_mode) == 0o600

    out = memory_bridge.search("sqlite search")
    assert out["ok"] is True and out["count"] == 1
    hit = out["hits"][0]
    assert "SQLite" in hit["snippet"] and hit["collection"] == "shared_cross_harness"
    assert hit["metadata"] == {"source": "test", "n": 3} and hit["score"] > 0
    assert memory_bridge.search("sqlite", collection="hermes_default")["count"] == 1
    assert memory_bridge.search("tomatoes")["count"] == 1
    assert memory_bridge.search("zzzz")["hits"] == []

    st = memory_bridge.stats()
    assert st["provider"] == "sqlite" and st["writable"] is True and st["total_points"] == 3
    one = memory_bridge.stats("hermes_default")
    assert [c["points_count"] for c in one["collections"]] == [1]


def test_search_limit_truncation(monkeypatch, tmp_path):
    _sqlite_env(monkeypatch, tmp_path, write=True)
    for i in range(4):
        memory_bridge.remember(f"alpha beta entry {i}")
    out = memory_bridge.search("alpha", limit=2)
    assert out["count"] == 2 and out["truncated"] is True
    assert memory_bridge.search("alpha", limit=25)["truncated"] is False


def test_fts_operator_injection_is_neutralized(monkeypatch, tmp_path):
    _sqlite_env(monkeypatch, tmp_path, write=True)
    memory_bridge.remember("alpha beta gamma")
    for q in ('alpha OR "', "alpha* NEAR(beta gamma)", "text:alpha -beta", '"unterminated', "((("):
        out = memory_bridge.search(q)
        assert out["ok"] is True, q
    assert memory_bridge.search("!!! ???")["hits"] == []


def test_remember_scrubs_credentials_and_paths(monkeypatch, tmp_path):
    db = _sqlite_env(monkeypatch, tmp_path, write=True)
    secret = "ghp_" + "a1B2c3D4e5F6g7H8"
    r = memory_bridge.remember(f"deploy token {secret} stored in {db}", metadata={"k": secret})
    assert r["ok"] is True and r["redacted"] is True
    out = memory_bridge.search("deploy token")
    blob = repr(out)
    assert secret not in blob and str(db) not in blob and "[redacted]" in blob
    raw = db.read_bytes()
    assert secret.encode() not in raw


def test_remember_validation(monkeypatch, tmp_path):
    _sqlite_env(monkeypatch, tmp_path, write=True)
    for bad in ("", "   ", "bad\x00text", "x" * 2001):
        with pytest.raises(ValueError):
            memory_bridge.remember(bad)
    with pytest.raises(ValueError):
        memory_bridge.remember("ok", collection="Bad Collection")
    with pytest.raises(ValueError):
        memory_bridge.remember("ok", metadata=["not", "dict"])  # type: ignore[arg-type]
    out = memory_bridge.remember("ok", collection="not_allowlisted")
    assert out["reason"] == "collection_not_allowed" and out["ok"] is False


def test_remember_requires_admin_http_caller(monkeypatch, tmp_path):
    _sqlite_env(monkeypatch, tmp_path, write=True)
    monkeypatch.setattr(auth, "_http_app_built", True)
    out = memory_bridge.remember("note")
    assert out["available"] is False and out["reason"].startswith("forbidden")
    assert memory_bridge.search("note")["reason"] == "forbidden_sign_in_required"


def test_corrupt_store_reads_empty_and_write_fails_closed(monkeypatch, tmp_path):
    db = _sqlite_env(monkeypatch, tmp_path, write=True)
    db.write_bytes(b"this is not a sqlite database" * 50)
    assert memory_bridge.search("anything")["hits"] == []
    assert memory_bridge.remember("note")["reason"] in {"memory_bridge_misconfigured", "memory_store_error"}


def test_http_facade_stats_has_provider_metadata_and_is_not_writable(monkeypatch):
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, "http://127.0.0.1:1")
    assert memory_providers.get_provider().writable is False
    assert memory_bridge.write_enabled() is False
    assert memory_bridge.remember("x") == {"available": False, "reason": "memory_write_disabled"}
