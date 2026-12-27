"""Unit tests for strict-FOSS `pgvector` and `qdrant` memory providers."""

from __future__ import annotations

import datetime
import json
import sys
import threading
import types
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from hub_mcp import memory_bridge, memory_providers
from hub_mcp.memory_providers import pgvector as pgvector_mod
from hub_mcp.memory_providers import qdrant as qdrant_mod


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for env in (
        memory_providers.PROVIDER_ENV,
        memory_providers.PGVECTOR_DSN_ENV,
        memory_providers.PGVECTOR_TABLE_ENV,
        memory_providers.PGVECTOR_WRITE_ENV,
        memory_providers.QDRANT_URL_ENV,
        memory_providers.QDRANT_API_KEY_ENV,
        memory_providers.QDRANT_API_KEY_FILE_ENV,
        memory_providers.QDRANT_WRITE_ENV,
        "HUB_MCP_MEMORY_QDRANT_TIMEOUT_SECONDS",
    ):
        monkeypatch.delenv(env, raising=False)


# -- registry ----------------------------------------------------------------------------------------------


def test_registry_includes_pgvector_and_qdrant(monkeypatch):
    assert {"http_facade", "sqlite", "pgvector", "qdrant"} <= set(memory_providers.available())
    for name in ("pgvector", "qdrant"):
        monkeypatch.setenv(memory_providers.PROVIDER_ENV, name)
        assert memory_providers.selected_name() == name
        prov = memory_providers.get_provider()
        assert isinstance(prov, memory_providers.MemoryProvider)
        assert prov.name == name
        assert prov.writable is True


# -- pgvector ----------------------------------------------------------------------------------------------


class _FakeCursor:
    def __init__(self, rows=None, one=None):
        self._rows = rows or []
        self._one = one

    def fetchall(self):
        return list(self._rows)

    def fetchone(self):
        return self._one


class _FakePsycopgConn:
    def __init__(self, handler):
        self._handler = handler
        self.closed = False
        self.committed = False
        self.queries: list[tuple[str, Any]] = []

    def execute(self, sql, params=None):
        self.queries.append((sql, params))
        return self._handler(sql, params)

    def commit(self):
        self.committed = True

    def close(self):
        self.closed = True


def _install_fake_psycopg(monkeypatch, handler):
    fake_mod = types.ModuleType("psycopg")
    conns: list[_FakePsycopgConn] = []

    def connect(dsn, connect_timeout=5):
        conn = _FakePsycopgConn(handler)
        conns.append(conn)
        return conn

    fake_mod.connect = connect  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "psycopg", fake_mod)
    return conns


def test_pgvector_fail_closed_on_missing_or_bad_dsn(monkeypatch):
    prov = pgvector_mod.PgVectorMemoryProvider()
    for bad in ("", "mysql://u:p@h/db", "http://localhost/db", "postgresql://u:p@h/db\n"):
        monkeypatch.setenv(memory_providers.PGVECTOR_DSN_ENV, bad)
        assert prov.search("q", "shared_cross_harness", 5, ("shared_cross_harness",)) == {
            "available": False,
            "reason": memory_bridge.MISCONFIGURED,
        }
        assert prov.stats(None, ("shared_cross_harness",)) == {
            "available": False,
            "reason": memory_bridge.MISCONFIGURED,
        }


def test_pgvector_rejects_invalid_table_name(monkeypatch):
    monkeypatch.setenv(memory_providers.PGVECTOR_DSN_ENV, "postgresql://u:p@localhost/db")
    monkeypatch.setenv(memory_providers.PGVECTOR_TABLE_ENV, "hub_memories; DROP TABLE users")
    prov = pgvector_mod.PgVectorMemoryProvider()
    assert prov.search("q", "shared_cross_harness", 5, ("shared_cross_harness",)) == {
        "available": False,
        "reason": memory_bridge.MISCONFIGURED,
    }


def test_pgvector_write_disabled_by_default(monkeypatch):
    monkeypatch.setenv(memory_providers.PGVECTOR_DSN_ENV, "postgresql://u:p@localhost/db")
    prov = pgvector_mod.PgVectorMemoryProvider()
    assert prov.remember("hello", "shared_cross_harness", None) == {
        "available": False,
        "reason": memory_bridge.WRITE_DISABLED,
    }


def test_pgvector_roundtrip_and_credential_scrubbing(monkeypatch):
    dsn = "postgresql://svc:super_secret_pw@db.example.test/hub"
    token = "ghp_" + "a1B2c3D4e5F6g7H8"
    monkeypatch.setenv(memory_providers.PGVECTOR_DSN_ENV, dsn)
    monkeypatch.setenv(memory_providers.PGVECTOR_WRITE_ENV, "1")

    store: list[dict[str, Any]] = []

    def handler(sql, params):
        if sql.startswith("CREATE TABLE"):
            return _FakeCursor()
        if sql.startswith("SELECT COUNT(*) FROM"):
            return _FakeCursor(one=(len(store),))
        if sql.startswith("INSERT INTO"):
            col, text, meta_json = params
            rid = len(store) + 1
            store.append(
                {
                    "id": rid,
                    "collection": col,
                    "text": text,
                    "metadata": json.loads(meta_json),
                    "created_at": datetime.datetime(2026, 12, 27, 9, 0, tzinfo=datetime.timezone.utc),
                }
            )
            return _FakeCursor(one=(rid,))
        if sql.startswith("SELECT id, text, metadata"):
            _q1, col, _q2, lim = params
            rows = [
                (r["id"], r["text"], r["metadata"], r["created_at"], 0.75)
                for r in store
                if r["collection"] == col
            ][:lim]
            return _FakeCursor(rows=rows)
        if sql.startswith("SELECT collection, COUNT(*)"):
            counts: dict[str, int] = {}
            for r in store:
                counts[r["collection"]] = counts.get(r["collection"], 0) + 1
            return _FakeCursor(rows=list(counts.items()))
        raise AssertionError(f"unexpected SQL: {sql}")

    conns = _install_fake_psycopg(monkeypatch, handler)
    prov = pgvector_mod.PgVectorMemoryProvider()

    rem = prov.remember(f"deploy {token} pw=super_secret_pw", "shared_cross_harness", {"k": token})
    assert rem["ok"] is True and rem["redacted"] is True and rem["id"] == "1"
    assert conns[-1].committed is True and conns[-1].closed is True

    srch = prov.search("deploy", "shared_cross_harness", 5, ("shared_cross_harness",))
    blob = repr(srch)
    assert srch["ok"] is True and srch["count"] == 1
    assert token not in blob and "super_secret_pw" not in blob and dsn not in blob
    assert "[redacted]" in blob

    st = prov.stats(None, ("shared_cross_harness", "hermes_default"))
    assert st["ok"] is True and st["backend"] == "pgvector" and st["total_points"] == 1


def test_pgvector_row_cap_and_db_error(monkeypatch):
    monkeypatch.setenv(memory_providers.PGVECTOR_DSN_ENV, "postgresql://u:p@localhost/db")
    monkeypatch.setenv(memory_providers.PGVECTOR_WRITE_ENV, "1")
    monkeypatch.setattr(pgvector_mod, "MAX_ROWS", 1)

    _install_fake_psycopg(monkeypatch, lambda sql, params: _FakeCursor(one=(1,)) if "COUNT(*)" in sql else _FakeCursor())
    prov = pgvector_mod.PgVectorMemoryProvider()
    assert prov.remember("second", "shared_cross_harness", None) == {
        "available": True,
        "ok": False,
        "reason": memory_bridge.STORE_FULL,
        "collection": "shared_cross_harness",
    }

    def boom(sql, params):
        raise RuntimeError("sensitive sql error with password=secret")

    _install_fake_psycopg(monkeypatch, boom)
    err = prov.search("x", "shared_cross_harness", 5, ("shared_cross_harness",))
    assert err == {
        "available": True,
        "ok": False,
        "reason": memory_bridge.STORE_ERROR,
        "collection": "shared_cross_harness",
    }


# -- qdrant ------------------------------------------------------------------------------------------------


def _start_qdrant_stub():
    state: dict[str, Any] = {
        "points": {},
        "last_api_key": None,
        "mode": "normal",
    }

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def _send_json(self, code, obj):
            body = json.dumps(obj).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            state["last_api_key"] = self.headers.get("api-key")
            if state["mode"] == "redirect":
                self.send_response(302)
                self.send_header("Location", "https://example.invalid/evil")
                self.end_headers()
                return
            if state["mode"] == "error":
                self._send_json(503, {"status": "error"})
                return
            if self.path.startswith("/collections/"):
                col = self.path.split("/collections/", 1)[1].split("?", 1)[0]
                pts = state["points"].get(col, [])
                self._send_json(200, {"result": {"status": "green", "points_count": len(pts)}})
                return
            self._send_json(404, {"status": "not_found"})

        def do_PUT(self):
            state["last_api_key"] = self.headers.get("api-key")
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            col = self.path.split("/collections/", 1)[1].split("/points", 1)[0]
            state["points"].setdefault(col, []).extend(body.get("points", []))
            self._send_json(200, {"result": {"status": "completed"}})

        def do_POST(self):
            state["last_api_key"] = self.headers.get("api-key")
            length = int(self.headers.get("Content-Length", "0"))
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            col = self.path.split("/collections/", 1)[1].split("/points/scroll", 1)[0]
            q = ""
            for cond in body.get("filter", {}).get("must", []):
                if cond.get("key") == "text":
                    q = cond.get("match", {}).get("text", "").lower()
            lim = body.get("limit", 10)
            matched = [
                pt for pt in state["points"].get(col, []) if q in pt.get("payload", {}).get("text", "").lower()
            ][:lim]
            self._send_json(200, {"result": {"points": matched}})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, state


def test_qdrant_url_validation(monkeypatch):
    prov = qdrant_mod.QdrantMemoryProvider()
    for bad in ("", "http://example.com:6333", "https://user:pass@q.example.test", "https://q.example.test?x=1"):
        monkeypatch.setenv(memory_providers.QDRANT_URL_ENV, bad)
        assert prov.search("q", "shared_cross_harness", 5, ("shared_cross_harness",)) == {
            "available": False,
            "reason": memory_bridge.MISCONFIGURED,
        }


def test_qdrant_write_disabled_by_default(monkeypatch):
    monkeypatch.setenv(memory_providers.QDRANT_URL_ENV, "http://127.0.0.1:6333")
    prov = qdrant_mod.QdrantMemoryProvider()
    assert prov.remember("hello", "shared_cross_harness", None) == {
        "available": False,
        "reason": memory_bridge.WRITE_DISABLED,
    }


def test_qdrant_roundtrip_api_key_redirect_and_error(monkeypatch):
    server, state = _start_qdrant_stub()
    port = server.server_address[1]
    base_url = f"http://127.0.0.1:{port}"
    api_key = "qd_test_secret_key_12345"
    try:
        monkeypatch.setenv(memory_providers.QDRANT_URL_ENV, base_url)
        monkeypatch.setenv(memory_providers.QDRANT_API_KEY_ENV, api_key)
        monkeypatch.setenv(memory_providers.QDRANT_WRITE_ENV, "1")

        prov = qdrant_mod.QdrantMemoryProvider()
        rem = prov.remember(f"qdrant note with {api_key}", "shared_cross_harness", {"env": "test"})
        assert rem["ok"] is True and rem["redacted"] is True
        assert state["last_api_key"] == api_key

        srch = prov.search("qdrant", "shared_cross_harness", 5, ("shared_cross_harness",))
        assert srch["ok"] is True and srch["count"] == 1
        blob = repr(srch)
        assert api_key not in blob and base_url not in blob and "[redacted]" in blob

        st = prov.stats(None, ("shared_cross_harness", "hermes_default"))
        assert st["ok"] is True and st["backend"] == "qdrant" and st["total_points"] == 1

        state["mode"] = "redirect"
        redir = prov.stats("shared_cross_harness", ("shared_cross_harness",))
        assert redir["available"] is False and redir["reason"] == memory_bridge.REDIRECT

        state["mode"] = "error"
        err = prov.stats("shared_cross_harness", ("shared_cross_harness",))
        assert err["available"] is True and err["ok"] is False and err["status"] == 503
    finally:
        server.shutdown()
        server.server_close()
