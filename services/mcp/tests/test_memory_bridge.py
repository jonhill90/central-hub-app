"""Opt-in pure-stdlib read-only cross-harness memory bridge (`memory_search`, `memory_stats`).

Verifies:
1. Off by default (`HUB_MCP_MEMORY_ENABLED` unset/non-`"1"`, or `HUB_MCP_MEMORY_UPSTREAM_URL` unset/blank):
   `hub-mcp` keeps its exact 39-tool contract and 39 top-level `@mcp.tool()` decorators.
2. On (`HUB_MCP_MEMORY_ENABLED=1` + `HUB_MCP_MEMORY_UPSTREAM_URL`): `memory_search` and `memory_stats` register
   after the 39 default tools (and coexist cleanly with `HUB_MCP_SYNERGY_ENABLED=1` and `HUB_MCP_CODE_GRAPH_DIR`),
   neither marked `Admin only`.
3. `memory_search` and `memory_stats` against a local mock HTTP server: method/path/body/query, dedicated bearer
   token from `HUB_MCP_MEMORY_TOKEN_FILE` (preferred) or `HUB_MCP_MEMORY_TOKEN`, zero forwarded caller cookies/OIDC
   tokens/`X-Central-Hub-Actor`, allowlist filtering on `memory_stats`.
4. Strict collection allowlist rejection (`collection_not_allowed`, zero upstream calls) and syntax/bounds validation
   (`ValueError` on invalid collection, query > 500 or control chars, limit outside 1..25).
5. Upstream URL validation (https, loopback http, in-cluster `*.svc` http allowed; plain http external, userinfo,
   query, fragment, bad schemes refused as `memory_bridge_misconfigured`).
6. Security defenses: HTTP 3xx redirect refusal (`memory_upstream_redirect_refused`, zero contact to redirect target),
   oversized response refusal (> 256 KiB -> `memory_upstream_too_large`), credential scrubbing (`CREDENTIAL_RE` +
   configured token/URL/path redaction while preserving git SHAs), bounded timeout (`<= 10s`, slow-headers &
   slow-drip -> `memory_upstream_timeout`), error redaction (zero tracebacks/tokens/paths leaked), and HTTP caller
   auth gate (`forbidden_sign_in_required` for unknown HTTP caller; `lab-viewers` allowed).
"""

from __future__ import annotations

import ast
import asyncio
import http.client
import importlib
import io
import json
import socket
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, code_graph, memory_bridge, server, synergy

DEDICATED_TOKEN = "membridge-ded-token-9876543210abcdef"


@pytest.fixture(autouse=True)
def _reset_http_app_flag(monkeypatch):
    """Ensure earlier HTTP auth tests in the suite do not leak `_http_app_built=True` into stdio tests."""
    monkeypatch.setattr(auth, "_http_app_built", False)


def _names() -> list[str]:
    return [t.name for t in asyncio.run(server.mcp.list_tools())]


class _MockMemoryServer:
    """Loopback stub of the read-only memory facade recording every incoming request."""

    def __init__(self, handler_fn):
        self.seen: list[dict[str, Any]] = []
        seen = self.seen

        class Handler(BaseHTTPRequestHandler):
            def _dispatch(self):
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b""
                rec = {
                    "method": self.command,
                    "path": self.path,
                    "headers": {k.lower(): v for k, v in self.headers.items()},
                    "body": json.loads(raw.decode("utf-8")) if raw else None,
                }
                seen.append(rec)
                handler_fn(self, rec)

            do_GET = do_POST = _dispatch  # noqa: N815

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self._thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self._thread.start()

    def close(self) -> None:
        self.httpd.shutdown()
        self.httpd.server_close()


def _send_json(handler: BaseHTTPRequestHandler, status: int, payload: Any) -> None:
    data = json.dumps(payload).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(data)))
    handler.end_headers()
    handler.wfile.write(data)


@pytest.fixture
def reload_server(monkeypatch):
    """Reload `hub_mcp.server` under memory bridge env settings and restore default unset state afterwards."""

    def load(
        enabled_val: str | None,
        url_val: str | None,
        *,
        synergy_on: bool = False,
        code_graph_dir: str | None = None,
    ):
        monkeypatch.delenv("HUB_MCP_PAPERCLIP_ENABLED", raising=False)
        monkeypatch.delenv("HUB_MCP_SIGNALS_ENABLED", raising=False)
        if synergy_on:
            monkeypatch.setenv(synergy.ENABLED_ENV, "1")
        else:
            monkeypatch.delenv(synergy.ENABLED_ENV, raising=False)
        if code_graph_dir is not None:
            monkeypatch.setenv(code_graph.CODE_GRAPH_DIR_ENV, code_graph_dir)
        else:
            monkeypatch.delenv(code_graph.CODE_GRAPH_DIR_ENV, raising=False)

        if enabled_val is None:
            monkeypatch.delenv(memory_bridge.ENABLED_ENV, raising=False)
        else:
            monkeypatch.setenv(memory_bridge.ENABLED_ENV, enabled_val)
        if url_val is None:
            monkeypatch.delenv(memory_bridge.UPSTREAM_URL_ENV, raising=False)
        else:
            monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, url_val)
        importlib.reload(server)
        return server

    yield load
    monkeypatch.delenv(memory_bridge.ENABLED_ENV, raising=False)
    monkeypatch.delenv(memory_bridge.UPSTREAM_URL_ENV, raising=False)
    monkeypatch.delenv(synergy.ENABLED_ENV, raising=False)
    monkeypatch.delenv(code_graph.CODE_GRAPH_DIR_ENV, raising=False)
    importlib.reload(server)


@pytest.mark.parametrize(
    ("enabled_val", "url_val"),
    [
        (None, None),
        ("", "http://127.0.0.1:9999"),
        ("0", "http://127.0.0.1:9999"),
        ("true", "http://127.0.0.1:9999"),
        ("yes", "http://127.0.0.1:9999"),
        (" 1", "http://127.0.0.1:9999"),
        ("1", None),
        ("1", ""),
        ("1", "   "),
    ],
)
def test_off_by_default_preserves_exact_39_tools(reload_server, enabled_val, url_val):
    reload_server(enabled_val, url_val)
    names = _names()
    assert tuple(names) == ORDER and len(names) == 39
    assert not set(memory_bridge.TOOLS) & set(names)
    assert server.memory_search("test query") == {
        "available": False,
        "reason": "memory_bridge_not_configured",
    }
    assert server.memory_stats() == {
        "available": False,
        "reason": "memory_bridge_not_configured",
    }


def test_on_registers_two_read_only_tools_and_coexists_with_other_opt_ins(reload_server, tmp_path):
    reload_server("1", "http://127.0.0.1:18080")
    names = _names()
    assert tuple(names) == ORDER + memory_bridge.TOOLS and len(names) == 41
    docs = {t.name: t.description or "" for t in asyncio.run(server.mcp.list_tools())}
    assert all("Admin only" not in docs[n] for n in memory_bridge.TOOLS)

    reload_server("1", "http://127.0.0.1:18080", synergy_on=True, code_graph_dir=str(tmp_path))
    assert tuple(_names()) == ORDER + synergy.TOOLS + code_graph.TOOLS + memory_bridge.TOOLS
    assert len(_names()) == 50


def test_build_py_still_counts_39_top_level_tools():
    src = Path(server.__file__).read_text(encoding="utf-8")
    decorated = [
        n.name
        for n in ast.parse(src).body
        if isinstance(n, ast.FunctionDef)
        and any(isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "tool" for d in n.decorator_list)
    ]
    assert len(decorated) == 39 and not set(memory_bridge.TOOLS) & set(decorated)


def test_search_and_stats_roundtrip_header_hygiene_and_token_file(monkeypatch, tmp_path):
    def handle(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        if rec["method"] == "POST" and rec["path"] == "/v1/memory/search":
            _send_json(
                h,
                200,
                {
                    "results": [
                        {
                            "id": "mem-1",
                            "memory": "Zero-trust bridge keeps Qdrant internal at commit dbbc330123456789abcdef0123456789abcdef01",
                            "score": 0.9123456,
                            "collection": rec["body"]["collection"],
                            "created_at": "2026-12-23T08:00:00Z",
                            "metadata": {"source_harness": "hermes", "tags": ["s4", "memory"]},
                        },
                        {
                            "id": "mem-disallowed",
                            "text": "Must be dropped because collection is disallowed",
                            "score": 0.99,
                            "collection": "disallowed_other",
                        },
                        {
                            "id": "mem-other-allowed",
                            "text": "Must be dropped because it belongs to another collection",
                            "score": 0.98,
                            "collection": "hermes_default",
                        },
                        {
                            "id": "mem-2",
                            "text": "Second hit",
                            "score": 0.5,
                        },
                        {
                            "id": "mem-3",
                            "snippet": "Third hit truncated by limit",
                            "score": 0.2,
                        },
                    ]
                },
            )
        elif rec["method"] == "GET" and rec["path"].startswith("/v1/memory/stats"):
            _send_json(
                h,
                200,
                {
                    "status": "ok",
                    "healthy": True,
                    "backend": "qdrant",
                    "embedding_model": "openrouter/baai/bge-m3",
                    "embedding_dims": 1024,
                    "collections": [
                        {"name": "hermes_default", "points_count": 12, "status": "green", "vector_size": 1024},
                        {"name": "shared_cross_harness", "points_count": 30, "status": "green", "vector_size": 1024},
                        {"name": "internal_private_unlisted", "points_count": 999, "status": "green"},
                    ],
                },
            )
        else:
            _send_json(h, 404, {"error": "not found"})

    srv = _MockMemoryServer(handle)
    token_file = tmp_path / "memory.token"
    token_file.write_text(DEDICATED_TOKEN + "\n", encoding="utf-8")
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
        monkeypatch.setenv(memory_bridge.TOKEN_FILE_ENV, str(token_file))
        monkeypatch.setenv(memory_bridge.TOKEN_ENV, "should-not-override-token-file")
        monkeypatch.delenv(memory_bridge.COLLECTIONS_ENV, raising=False)

        # Simulate a verified OIDC caller with an actor ContextVar to prove zero caller headers leak upstream.
        tok_caller = auth._caller.set(frozenset({"lab-viewers"}))
        tok_actor = auth._actor.set("mcp:alice")
        try:
            res = memory_bridge.search("zero-trust bridge", limit=2)
            st_all = memory_bridge.stats()
            st_one = memory_bridge.stats("hermes_default")
            assert st_all["provider"] == "http_facade" and st_all["writable"] is False and st_one["provider"] == "http_facade"
        finally:
            auth._actor.reset(tok_actor)
            auth._caller.reset(tok_caller)

        assert res["available"] is True and res["ok"] is True
        assert res["collection"] == "shared_cross_harness"
        assert res["limit"] == 2
        assert res["count"] == 2
        assert res["truncated"] is True
        assert res["hits"][0]["id"] == "mem-1"
        assert "dbbc330123456789abcdef0123456789abcdef01" in res["hits"][0]["snippet"]
        assert res["hits"][0]["score"] == 0.9123
        assert res["hits"][0]["metadata"] == {"source_harness": "hermes", "tags": ["s4", "memory"]}
        # Disallowed or mismatched-collection hits returned by upstream are dropped entirely (never relabeled).
        assert [h["id"] for h in res["hits"]] == ["mem-1", "mem-2"]
        assert res["hits"][1]["collection"] == "shared_cross_harness"
        assert "Must be dropped" not in json.dumps(res)

        # Stats filters out unlisted collections and totals only allowlisted points.
        assert st_all["available"] is True and st_all["ok"] is True
        assert st_all["status"] == "ok"
        assert st_all["healthy"] is True
        assert st_all["embedding_model"] == "openrouter/baai/bge-m3"
        assert st_all["embedding_dims"] == 1024
        assert [c["name"] for c in st_all["collections"]] == ["shared_cross_harness", "hermes_default"]
        assert st_all["total_points"] == 42
        assert "internal_private_unlisted" not in json.dumps(st_all)

        # Filtered stats call
        assert st_one["available"] is True and st_one["ok"] is True
        assert st_one["collection"] == "hermes_default"
        assert [c["name"] for c in st_one["collections"]] == ["hermes_default"]
        assert st_one["total_points"] == 12

        # Verify outbound wire hygiene
        assert len(srv.seen) == 3
        search_req, stats_all_req, stats_one_req = srv.seen
        assert search_req["method"] == "POST"
        assert search_req["path"] == "/v1/memory/search"
        assert search_req["body"] == {"query": "zero-trust bridge", "collection": "shared_cross_harness", "limit": 2}
        assert stats_all_req["method"] == "GET" and stats_all_req["path"] == "/v1/memory/stats"
        assert stats_one_req["method"] == "GET" and stats_one_req["path"] == "/v1/memory/stats?collection=hermes_default"

        for rec in srv.seen:
            hdrs = rec["headers"]
            assert hdrs.get("authorization") == f"Bearer {DEDICATED_TOKEN}"
            assert "cookie" not in hdrs
            assert "x-central-hub-actor" not in hdrs
            assert "x-forwarded-for" not in hdrs
    finally:
        srv.close()


def test_env_token_fallback_and_no_token_mode(monkeypatch):
    def handle(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        _send_json(h, 200, {"status": "ok", "collections": {}})

    srv = _MockMemoryServer(handle)
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
        monkeypatch.delenv(memory_bridge.TOKEN_FILE_ENV, raising=False)
        monkeypatch.delenv(memory_bridge.TOKEN_ENV, raising=False)

        assert memory_bridge.stats()["ok"] is True
        assert "authorization" not in srv.seen[0]["headers"]

        monkeypatch.setenv(memory_bridge.TOKEN_ENV, DEDICATED_TOKEN)
        assert memory_bridge.stats()["ok"] is True
        assert srv.seen[1]["headers"].get("authorization") == f"Bearer {DEDICATED_TOKEN}"
    finally:
        srv.close()


def test_collection_allowlist_and_argument_validation(monkeypatch):
    srv = _MockMemoryServer(lambda h, rec: _send_json(h, 200, {"results": []}))
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
        monkeypatch.delenv(memory_bridge.COLLECTIONS_ENV, raising=False)

        # Syntactically valid but not in default allowlist -> refused with zero upstream contact
        denied_search = memory_bridge.search("hello", collection="not_in_allowlist")
        assert denied_search == {
            "available": True,
            "ok": False,
            "reason": "collection_not_allowed",
            "collection": "not_in_allowlist",
            "allowed_collections": list(memory_bridge.DEFAULT_COLLECTIONS),
        }
        denied_stats = memory_bridge.stats(collection="not_in_allowlist")
        assert denied_stats == {
            "available": True,
            "ok": False,
            "reason": "collection_not_allowed",
            "collection": "not_in_allowlist",
            "allowed_collections": list(memory_bridge.DEFAULT_COLLECTIONS),
        }
        assert srv.seen == []

        # Custom HUB_MCP_MEMORY_COLLECTIONS overrides allowlist
        monkeypatch.setenv(memory_bridge.COLLECTIONS_ENV, "custom_team, shared_cross_harness")
        assert memory_bridge.search("hello", collection="hermes_default")["reason"] == "collection_not_allowed"
        assert memory_bridge.search("hello", collection="custom_team")["ok"] is True
        assert len(srv.seen) == 1

        # Invalid HUB_MCP_MEMORY_COLLECTIONS fails closed as misconfigured
        monkeypatch.setenv(memory_bridge.COLLECTIONS_ENV, "ok_name, ../evil")
        assert memory_bridge.search("hello", collection="ok_name") == {
            "available": False,
            "reason": "memory_bridge_misconfigured",
        }
        monkeypatch.delenv(memory_bridge.COLLECTIONS_ENV, raising=False)

        # Syntax/bounds checks raise ValueError before any upstream call
        for bad_col in ("", "UPPER", "../etc", "a/b", "-leading", "_leading", "a b", "a" * 65, "col\nx"):
            with pytest.raises(ValueError):
                memory_bridge.search("hello", collection=bad_col)
            with pytest.raises(ValueError):
                memory_bridge.stats(collection=bad_col)

        for bad_query in ("", "   ", "a\nb", "q\x00x", "x" * 501):
            with pytest.raises(ValueError):
                memory_bridge.search(bad_query)

        for bad_limit in (0, -1, 26, True, False):
            with pytest.raises(ValueError):
                memory_bridge.search("hello", limit=bad_limit)  # type: ignore[arg-type]
    finally:
        srv.close()


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://memory.example/api",
        "http://198.51.100.10:8080",
        "ftp://memory.example",
        "file:///etc/passwd",
        "https://user:pass@memory.example",
        "https://memory.example?foo=bar",
        "https://memory.example?",
        "https://memory.example#frag",
        "https://memory.example#",
        "https://memory.example\n",
        "http://bad name.svc",
        "http://.svc:8080",
        "http://bad..svc:8080",
        "http://127.0.0.1:8080/../escape",
        "https://memory.example\r\nX-Injected: 1",
    ],
)
def test_upstream_url_validation_refuses_unsafe_urls(monkeypatch, bad_url):
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, bad_url)
    assert memory_bridge.search("hello") == {"available": False, "reason": "memory_bridge_misconfigured"}
    assert memory_bridge.stats() == {"available": False, "reason": "memory_bridge_misconfigured"}


@pytest.mark.parametrize(
    "good_url",
    [
        "https://memory.example",
        "https://memory.example:8443/prefix",
        "http://127.0.0.1:8080",
        "http://localhost:8080",
        "http://[::1]:8080",
        "http://memory-facade.default.svc:8080",
        "http://memory-facade.default.svc.cluster.local:8080",
    ],
)
def test_upstream_url_validation_accepts_allowed_schemes_and_hosts(monkeypatch, good_url):
    monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, good_url)
    base, netloc = memory_bridge._base_url()
    assert base == good_url.rstrip("/")
    assert netloc


@pytest.mark.parametrize("code", [301, 302, 307, 308])
def test_redirect_refused_and_target_never_contacted(monkeypatch, code):
    target_srv = _MockMemoryServer(lambda h, rec: _send_json(h, 200, {"results": []}))

    def handle_redirect(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        h.send_response(code)
        h.send_header("Location", f"{target_srv.url}/stolen")
        h.send_header("Content-Length", "0")
        h.end_headers()

    redirect_srv = _MockMemoryServer(handle_redirect)
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, redirect_srv.url)
        monkeypatch.setenv(memory_bridge.TOKEN_ENV, DEDICATED_TOKEN)

        assert memory_bridge.search("hello") == {
            "available": False,
            "reason": "memory_upstream_redirect_refused",
        }
        assert memory_bridge.stats() == {
            "available": False,
            "reason": "memory_upstream_redirect_refused",
        }
        assert target_srv.seen == []
    finally:
        redirect_srv.close()
        target_srv.close()


def test_oversized_response_rejected(monkeypatch):
    def handle_huge(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        payload = json.dumps({"results": [{"id": "big", "snippet": "A" * (memory_bridge.MAX_BODY + 4096)}]}).encode()
        h.send_response(200)
        h.send_header("Content-Type", "application/json")
        h.send_header("Content-Length", str(len(payload)))
        h.end_headers()
        try:
            h.wfile.write(payload)
        except BrokenPipeError:
            pass

    srv = _MockMemoryServer(handle_huge)
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)

        assert memory_bridge.search("hello") == {
            "available": False,
            "reason": "memory_upstream_too_large",
        }
        assert memory_bridge.stats() == {
            "available": False,
            "reason": "memory_upstream_too_large",
        }
    finally:
        srv.close()


def test_credential_scrubbing_and_secret_redaction_in_snippets_and_stats(monkeypatch, tmp_path):
    sk_key = "sk-ant-api03-" + "Q" * 24
    stripe_key = "sk_live_51TestSecretKey1234"
    gh_token = "ghp_" + "a" * 30
    gh_pat = "github_pat_11ABCDEF0123456789"
    slack_token = "xoxb-1234567890-abcdef123456"
    aws_key = "AKIAIOSFODNN7EXAMPLE"
    google_key = "AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe"
    jwt_tok = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzIn0.sig0123456789abcdef"
    pem_full = "-----BEGIN OPENSSH " + "PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=\n-----END OPENSSH " + "PRIVATE KEY-----"
    pem_trunc = "-----BEGIN RSA " + "PRIVATE KEY-----\nMIIEowIBAAKCAQEAtruncated"
    commit_sha = "720a0a9123456789abcdef0123456789abcdef01"

    token_file = tmp_path / "upstream.token"
    token_file.write_text(DEDICATED_TOKEN, encoding="utf-8")

    def handle(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        if rec["method"] == "POST":
            _send_json(
                h,
                200,
                {
                    "results": [
                        {
                            "id": "hit-cred",
                            "snippet": (
                                f"keys: {sk_key} {stripe_key} <{gh_token}> {gh_pat} {slack_token} "
                                f"{aws_key} {google_key} Bearer abcdefgh12345678 {jwt_tok} "
                                f"own={DEDICATED_TOKEN} path={token_file} commit={commit_sha} "
                                f"host=/srv/internal/app.py app=/app/main.py usr=/usr/local/lib/test.py "
                                f"ws=/workspace/src/main.py rootdir=/workspace "
                                f"spaced=/Users/Jane Doe/main.py "
                                f"ipv6=https://[::1]/debug bare_ipv6=https://[::1] "
                                f"upstream={srv.url}/debug debug=https://memory.example/debug"
                            ),
                            "score": 10**400,  # Huge JSON integer must not raise OverflowError
                            "metadata": {
                                "pem_full": f"prefix {pem_full} suffix",
                                "pem_trunc": pem_trunc,
                                "url_leak": f"upstream at {srv.url}",
                                "trace": "Traceback (most recent call last):\n  File \"/srv/app.py\", line 1",
                            },
                        }
                    ]
                },
            )
        else:
            _send_json(
                h,
                200,
                {
                    "status": f"ok token={DEDICATED_TOKEN} key={sk_key} https://other.example/debug",
                    "embedding_model": f"bge-m3 (<{gh_token}>)",
                    "collections": [
                        {
                            "name": "shared_cross_harness",
                            "points_count": 5,
                            "status": f"green bearer {DEDICATED_TOKEN}",
                        }
                    ],
                },
            )

    srv = _MockMemoryServer(handle)
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
        monkeypatch.setenv(memory_bridge.TOKEN_FILE_ENV, str(token_file))

        res = memory_bridge.search("secrets test")
        st = memory_bridge.stats()

        res_dump = json.dumps(res)
        st_dump = json.dumps(st)
        for secret in (
            sk_key,
            stripe_key,
            gh_token,
            gh_pat,
            slack_token,
            aws_key,
            google_key,
            "abcdefgh12345678",
            jwt_tok,
            "b3BlbnNzaC1rZXktdjE=",
            "MIIEowIBAAKCAQEAtruncated",
            DEDICATED_TOKEN,
            str(token_file),
            srv.url,
            "/srv/internal/app.py",
            "/app/main.py",
            "/usr/local/lib/test.py",
            "/workspace/src/main.py",
            "/workspace",
            "Jane Doe",
            "https://[::1]/debug",
            "https://[::1]",
            "[redacted]]",
            "]/debug",
            "/debug",
            "https://memory.example/debug",
            "Traceback (most recent call last)",
        ):
            assert secret not in res_dump, f"leaked in search: {secret}"
            assert secret not in st_dump, f"leaked in stats: {secret}"
        assert "https://other.example/debug" not in st_dump
        assert "score" not in res["hits"][0]  # overflowing score omitted cleanly

        # Commit SHA must remain intact (no false positive scrubbing on 40-hex SHAs).
        assert commit_sha in res["hits"][0]["snippet"]
        assert "[redacted]" in res["hits"][0]["snippet"]
        assert "suffix" in res["hits"][0]["metadata"]["pem_full"]
        assert "[redacted]" in st["status"]
    finally:
        srv.close()


def test_slow_drip_chunk_terminator_respects_hard_total_deadline():
    """A slow-drip chunked terminator exceeding the total deadline must abort at the deadline, never wait past it."""

    class _SlowWire(io.BytesIO):
        def readline(self, *args):
            line = super().readline(*args)
            if line.startswith(b"0"):
                time.sleep(0.5)
            return line

    class _FakeSock:
        def makefile(self, *args):
            return _SlowWire(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0;ext=1\r\n\r\n")

    resp = http.client.HTTPResponse(_FakeSock())
    resp.begin()
    t0 = time.monotonic()
    with pytest.raises(TimeoutError):
        memory_bridge._read_bounded(resp, memory_bridge.MAX_BODY, t0 + 0.05)
    elapsed = time.monotonic() - t0
    assert elapsed < 0.25


def test_socket_backed_slow_drip_classifies_as_timeout_without_close_masking():
    """Socket-backed slow-drip chunked read must consistently raise TimeoutError (never ValueError/unreachable)."""
    for _ in range(3):
        client_sock, server_sock = socket.socketpair()
        stop = threading.Event()

        def _drip(sock: socket.socket) -> None:
            try:
                sock.sendall(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n")
                for b in b"0;ext=1\r\n\r\n":
                    if stop.wait(0.03):
                        break
                    sock.sendall(bytes([b]))
            except OSError:
                pass
            finally:
                try:
                    sock.close()
                except OSError:
                    pass

        t = threading.Thread(target=_drip, args=(server_sock,), daemon=True)
        t.start()
        resp = http.client.HTTPResponse(client_sock)
        try:
            resp.begin()
            t0 = time.monotonic()
            with pytest.raises(TimeoutError):
                memory_bridge._read_bounded(resp, memory_bridge.MAX_BODY, t0 + 0.08)
            elapsed = time.monotonic() - t0
            assert elapsed < 0.25
        finally:
            stop.set()
            memory_bridge._close_resp_socket(resp)
            try:
                client_sock.close()
            except OSError:
                pass
            t.join(timeout=1.0)


def test_timeout_cap_and_error_redaction(monkeypatch, tmp_path):
    # Timeout cap stays <= 10.0s even if env asks for 999s
    monkeypatch.setenv(memory_bridge.TIMEOUT_ENV, "999")
    assert memory_bridge._timeout_seconds() == memory_bridge.MAX_TIMEOUT_SECONDS
    monkeypatch.setenv(memory_bridge.TIMEOUT_ENV, "not-a-float")
    assert memory_bridge._timeout_seconds() == memory_bridge.DEFAULT_TIMEOUT_SECONDS

    release = threading.Event()

    def handle(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        if rec["path"] == "/v1/memory/search":
            # Wait longer than client timeout
            release.wait(timeout=2.0)
            try:
                _send_json(h, 200, {"results": []})
            except OSError:
                pass
        else:
            # 500 with raw stack trace, token, and host path — none may leak!
            _send_json(
                h,
                500,
                {
                    "error": f"Traceback (most recent call last): File /srv/secret/app.py token={DEDICATED_TOKEN}",
                },
            )

    srv = _MockMemoryServer(handle)
    token_file = tmp_path / "tok.txt"
    token_file.write_text(DEDICATED_TOKEN, encoding="utf-8")
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
        monkeypatch.setenv(memory_bridge.TOKEN_FILE_ENV, str(token_file))
        monkeypatch.setenv(memory_bridge.TIMEOUT_ENV, "0.15")

        t0 = time.monotonic()
        timed_out = memory_bridge.search("slow")
        elapsed = time.monotonic() - t0
        assert timed_out == {"available": False, "reason": "memory_upstream_timeout"}
        assert elapsed < 1.5

        err = memory_bridge.stats()
        assert err == {"available": True, "ok": False, "status": 500, "reason": "memory_upstream_error"}
        err_dump = json.dumps(err)
        for forbidden in ("Traceback", "/srv/secret", DEDICATED_TOKEN, str(token_file), srv.url):
            assert forbidden not in err_dump
    finally:
        release.set()
        srv.close()

    # Unreachable closed port never leaks URL or OS errno text
    monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
    unreach = memory_bridge.stats()
    assert unreach == {"available": False, "reason": "memory_upstream_unreachable"}
    assert srv.url not in json.dumps(unreach)

    # Missing token file fails closed without leaking path
    monkeypatch.setenv(memory_bridge.TOKEN_FILE_ENV, str(tmp_path / "does-not-exist.token"))
    mis = memory_bridge.stats()
    assert mis == {"available": False, "reason": "memory_bridge_misconfigured"}
    assert str(tmp_path) not in json.dumps(mis)


def test_bad_json_and_deep_nesting_fail_closed(monkeypatch):
    mode = {"kind": "corrupt"}

    def handle(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        if mode["kind"] == "corrupt":
            raw = b"{not valid json"
        elif mode["kind"] == "deep":
            raw = b"[" * 2500 + b"]" * 2500
        elif mode["kind"] == "list":
            raw = b'["not-an-object"]'
        else:
            raw = b'{"unexpected": true}'
        h.send_response(200)
        h.send_header("Content-Type", "application/json")
        h.send_header("Content-Length", str(len(raw)))
        h.end_headers()
        h.wfile.write(raw)

    srv = _MockMemoryServer(handle)
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)

        for kind in ("corrupt", "deep", "list", "unexpected"):
            mode["kind"] = kind
            assert memory_bridge.search("hello") == {
                "available": False,
                "reason": "memory_upstream_bad_response",
            }, kind
            assert memory_bridge.stats() == {
                "available": False,
                "reason": "memory_upstream_bad_response",
            }, kind
    finally:
        srv.close()


def test_http_caller_auth_gate_allows_viewers_and_refuses_unknown_http_caller(monkeypatch):
    srv = _MockMemoryServer(
        lambda h, rec: _send_json(
            h,
            200,
            {"results": [], "status": "ok", "collections": []},
        )
    )
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
        monkeypatch.setattr(auth, "http_app_built", lambda: True)

        # Unknown HTTP caller is refused BEFORE arg validation or upstream contact
        tok_none = auth._caller.set(None)
        try:
            assert memory_bridge.search("", collection="../bad", limit=999) == {
                "available": False,
                "reason": "forbidden_sign_in_required",
            }
            assert memory_bridge.stats(collection="../bad") == {
                "available": False,
                "reason": "forbidden_sign_in_required",
            }
        finally:
            auth._caller.reset(tok_none)
        assert srv.seen == []

        # Signed-in viewer is admitted
        tok_viewer = auth._caller.set(frozenset({"lab-viewers"}))
        try:
            assert memory_bridge.search("hello")["ok"] is True
            assert memory_bridge.stats()["ok"] is True
        finally:
            auth._caller.reset(tok_viewer)
        assert len(srv.seen) == 2
    finally:
        srv.close()


def test_proxy_url_unset_ignores_ambient_env_proxies(monkeypatch):
    def handle(h: BaseHTTPRequestHandler, rec: dict[str, Any]):
        _send_json(h, 200, {"status": "ok", "collections": {}})

    srv = _MockMemoryServer(handle)
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, srv.url)
        monkeypatch.delenv(memory_bridge.PROXY_URL_ENV, raising=False)
        monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
        monkeypatch.setenv("HTTPS_PROXY", "http://127.0.0.1:1")
        monkeypatch.setenv("http_proxy", "http://127.0.0.1:1")
        monkeypatch.setenv("https_proxy", "http://127.0.0.1:1")

        assert memory_bridge._proxy_url() is None
        opener = memory_bridge._opener(None)
        assert all(h.proxies == {} for h in opener.handlers if isinstance(h, urllib.request.ProxyHandler))
        assert memory_bridge.stats()["ok"] is True
        assert len(srv.seen) == 1

        # Whitespace-only proxy URL behaves identically to unset
        monkeypatch.setenv(memory_bridge.PROXY_URL_ENV, "   ")
        assert memory_bridge._proxy_url() is None
        assert memory_bridge.stats()["ok"] is True
        assert len(srv.seen) == 2
    finally:
        srv.close()


@pytest.mark.parametrize(
    "good_proxy",
    [
        "http://proxy.example.svc.cluster.local:1056",
        "http://proxy.example.svc.cluster.local:1056/",
        "http://127.0.0.1:1056",
        "http://localhost:1056",
        "http://[::1]:1056",
    ],
)
def test_proxy_url_validation_accepts_loopback_and_cluster_fqdn(monkeypatch, good_proxy):
    monkeypatch.setenv(memory_bridge.PROXY_URL_ENV, good_proxy)
    normalized = memory_bridge._proxy_url()
    assert normalized == good_proxy.rstrip("/")
    opener = memory_bridge._opener(normalized)
    proxy_handlers = [h for h in opener.handlers if isinstance(h, urllib.request.ProxyHandler)]
    assert len(proxy_handlers) == 1
    assert proxy_handlers[0].proxies == {"https": normalized}
    assert any(isinstance(h, memory_bridge._NoRedirect) for h in opener.handlers)


@pytest.mark.parametrize(
    "bad_proxy",
    [
        "https://proxy.example.svc.cluster.local:1056",
        "socks5://127.0.0.1:1056",
        "http://proxy.example.svc:1056",
        "http://example.com:1056",
        "http://198.51.100.10:1056",
        "http://203.0.113.10:1056",
        "http://.svc.cluster.local:1056",
        "http://proxy.example.svc.cluster.local",
        "http://127.0.0.1:",
        "http://127.0.0.1:0",
        "http://127.0.0.1:65536",
        "http://user:pass@127.0.0.1:1056",
        "http://user@proxy.example.svc.cluster.local:1056",
        "http://127.0.0.1:1056/foo",
        "http://127.0.0.1:1056?x=1",
        "http://127.0.0.1:1056?",
        "http://127.0.0.1:1056#frag",
        "http://127.0.0.1:1056#",
        "http://127.0.0.1:1056\n",
        "http://127.0.0.1:1056\r\nX-Injected: 1",
        "   \n   ",
        "http://127.0.0.1:1056 extra",
    ],
)
def test_proxy_url_validation_fails_closed_without_leaking_value(monkeypatch, bad_proxy):
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, "https://memory.example")
    monkeypatch.setenv(memory_bridge.PROXY_URL_ENV, bad_proxy)
    res_search = memory_bridge.search("hello")
    res_stats = memory_bridge.stats()
    assert res_search == {"available": False, "reason": "memory_bridge_misconfigured"}
    assert res_stats == {"available": False, "reason": "memory_bridge_misconfigured"}
    stripped = bad_proxy.strip()
    if stripped:
        assert stripped not in json.dumps(res_search)
        assert stripped not in json.dumps(res_stats)


def test_proxy_url_rejected_for_non_https_upstream(monkeypatch):
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, "http://127.0.0.1:18080")
    monkeypatch.setenv(memory_bridge.PROXY_URL_ENV, "http://127.0.0.1:1056")
    assert memory_bridge.search("hello") == {"available": False, "reason": "memory_bridge_misconfigured"}
    assert memory_bridge.stats() == {"available": False, "reason": "memory_bridge_misconfigured"}


def test_proxy_url_routes_https_request_via_connect_tunnel(monkeypatch):
    seen_connect: list[str] = []

    class _ConnectProxyHandler(BaseHTTPRequestHandler):
        def do_CONNECT(self):  # noqa: N802
            seen_connect.append(self.path)
            self.send_response(502, "Bad Gateway")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, *args):
            pass

    proxy = ThreadingHTTPServer(("127.0.0.1", 0), _ConnectProxyHandler)
    proxy_port = proxy.server_address[1]
    thread = threading.Thread(target=proxy.serve_forever, daemon=True)
    thread.start()
    try:
        monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
        monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, "https://memory.example")
        monkeypatch.setenv(memory_bridge.PROXY_URL_ENV, f"http://127.0.0.1:{proxy_port}")
        monkeypatch.setenv(memory_bridge.TIMEOUT_ENV, "2")
        # Ambient NO_PROXY / no_proxy must never bypass the explicit proxy
        monkeypatch.setenv("NO_PROXY", "*")
        monkeypatch.setenv("no_proxy", "*")

        res = memory_bridge.stats()
        assert res["available"] is False
        assert res["reason"] == "memory_upstream_unreachable"
        assert seen_connect == ["memory.example:443"]
    finally:
        proxy.shutdown()
        proxy.server_close()


def test_proxy_url_success_returns_results_and_scrubs_proxy_netloc(monkeypatch):
    proxy_url = "http://proxy.example.svc.cluster.local:1056"
    proxy_netloc = "proxy.example.svc.cluster.local:1056"
    seen: list[tuple[str | None, str]] = []

    class _FakeResp:
        status = 200

        def __init__(self, payload: bytes):
            self._buf = payload
            self._pos = 0

        def read(self, n: int = -1) -> bytes:
            if n < 0:
                chunk, self._pos = self._buf[self._pos :], len(self._buf)
                return chunk
            chunk = self._buf[self._pos : self._pos + n]
            self._pos += len(chunk)
            return chunk

        def close(self) -> None:
            pass

    class _FakeOpener:
        def __init__(self, configured_proxy: str | None):
            self._configured_proxy = configured_proxy

        def open(self, req: urllib.request.Request, timeout: float = 0.0) -> _FakeResp:
            seen.append((self._configured_proxy, req.full_url))
            body = json.dumps(
                {
                    "results": [
                        {
                            "collection": "shared_cross_harness",
                            "score": 0.91,
                            "memory": f"reached via {proxy_url} ({proxy_netloc})",
                        }
                    ]
                }
            ).encode("utf-8")
            return _FakeResp(body)

    monkeypatch.setattr(memory_bridge, "_opener", lambda p=None: _FakeOpener(p))
    monkeypatch.setenv(memory_bridge.ENABLED_ENV, "1")
    monkeypatch.setenv(memory_bridge.UPSTREAM_URL_ENV, "https://memory.example")
    monkeypatch.setenv(memory_bridge.PROXY_URL_ENV, proxy_url)

    res = memory_bridge.search("shared memory")
    assert res["ok"] is True
    assert seen == [(proxy_url, "https://memory.example/v1/memory/search")]
    dumped = json.dumps(res)
    assert proxy_url not in dumped
    assert proxy_netloc not in dumped
    assert "[redacted]" in dumped
