"""Opt-in Research & Signal Radar MCP tools (`HUB_MCP_SIGNALS_ENABLED=1`).

Verifies:
1. Off by default (`None`, `""`, `"0"`, `"true"`, `"yes"`, `" 1"`): `hub-mcp` preserves its exact 37-tool contract.
2. On (`HUB_MCP_SIGNALS_ENABLED=1`): `signals_list`, `signals_sources`, `signals_triage`, and `signals_ingest` register
   cleanly after the 37 default tools, with `Admin only` strictly on the two mutating tools.
3. Read tools (`signals_list`, `signals_sources`) allow admitted viewers (`lab-viewers`) and refuse unauthenticated HTTP
   callers (`forbidden_sign_in_required`) before any upstream call.
4. Write tools (`signals_triage`, `signals_ingest`) enforce `HUB_MCP_ADMIN_GROUPS` (`forbidden_admin_required`),
   validate arguments before network I/O, invoke `PATCH` and `POST` against `loop-engine`, normalize `triaged` -> `saved`,
   forward bearer tokens and `X-Central-Hub-Actor`, and redact secrets.
"""

import asyncio
import importlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, loop_control, server, signals

TOKEN = "stub-signals-loop-token-0123456789abcdef"


def _names() -> list[str]:
    return [t.name for t in asyncio.run(server.mcp.list_tools())]


@pytest.fixture
def reload_server(monkeypatch):
    """Reload `hub_mcp.server` under a `HUB_MCP_SIGNALS_ENABLED` value, restoring default unset state afterwards."""

    def load(value: str | None):
        monkeypatch.delenv("HUB_MCP_PAPERCLIP_ENABLED", raising=False)
        if value is None:
            monkeypatch.delenv(signals.ENABLED_ENV, raising=False)
        else:
            monkeypatch.setenv(signals.ENABLED_ENV, value)
        importlib.reload(server)
        return server

    yield load
    monkeypatch.delenv(signals.ENABLED_ENV, raising=False)
    importlib.reload(server)


@pytest.mark.parametrize("value", [None, "", "0", "true", "yes", " 1"])
def test_off_by_default_the_server_keeps_its_exact_37_tools(reload_server, value):
    reload_server(value)
    names = _names()
    assert tuple(names) == ORDER and len(names) == 37
    assert not set(signals.TOOLS) & set(names)


def test_on_registers_four_signals_tools_with_admin_marker_only_on_mutations(reload_server):
    reload_server("1")
    names = _names()
    assert tuple(names) == ORDER + signals.TOOLS and len(names) == 41
    docs = {t.name: t.description or "" for t in asyncio.run(server.mcp.list_tools())}
    assert "Admin only" not in docs["signals_list"]
    assert "Admin only" not in docs["signals_sources"]
    assert "Admin only" in docs["signals_triage"]
    assert "Admin only" in docs["signals_ingest"]


class _Stub:
    """Loopback stub of `loop-engine serve` recording `(method, path, auth, actor, body)`."""

    def __init__(self, answers: dict):
        seen = self.seen = []

        class Handler(BaseHTTPRequestHandler):
            def _handle(self):
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b""
                parsed_body = json.loads(raw.decode("utf-8")) if raw else None
                seen.append(
                    (
                        self.command,
                        self.path,
                        self.headers.get("Authorization"),
                        self.headers.get("X-Central-Hub-Actor"),
                        parsed_body,
                    )
                )
                key = (self.command, self.path.split("?")[0])
                status, body = answers.get(key, answers.get(self.path.split("?")[0], (404, {"error": "not found"})))
                data = json.dumps(body).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):  # noqa: N802
                self._handle()

            def do_POST(self):  # noqa: N802
                self._handle()

            def do_PATCH(self):  # noqa: N802
                self._handle()

            def log_message(self, *a):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


SAMPLE_SIGNAL = {
    "signal_id": "sig-0123456789abcdef01234567",
    "source_id": "arxiv-cs-ai",
    "title": "Compact Hybrid RAG Encoders",
    "url": "https://arxiv.org/abs/2612.01234",
    "published_at": "2026-12-10T12:00:00Z",
    "summary": "Study of dense + BM25 retrieval.",
    "authors": ["A. Author"],
    "category": "research",
    "topics": ["retrieval_rag"],
    "entities": [{"text": "ModernBERT", "label": "model", "score": 0.92}],
    "relevance_score": 0.92,
    "status": "new",
    "created_at": "2026-12-10T12:05:00Z",
}

LIST_BODY = {
    "signals": [SAMPLE_SIGNAL],
    "count": 1,
    "total": 1,
    "limit": 25,
    "filters": {"category": "research", "status": "saved", "q": "BERT", "source_id": "arxiv-cs-ai"},
    "counts_by_status": {"new": 0, "saved": 1, "dismissed": 0, "promoted": 0},
}

SOURCES_BODY = {
    "sources": [
        {
            "source_id": "arxiv-cs-ai",
            "name": "arXiv cs.AI",
            "kind": "arxiv",
            "url": "https://export.arxiv.org/api/query?search_query=cat:cs.AI",
            "category": "research",
            "enabled": True,
            "etag": None,
            "last_fetched_at": None,
        }
    ],
    "count": 1,
    "enabled_count": 1,
}

TRIAGE_BODY = {
    "signal": {**SAMPLE_SIGNAL, "status": "saved"},
    "rag_indexed": True,
}

INGEST_BODY = {
    "mode": "source",
    "source_id": "arxiv-cs-ai",
    "not_modified": False,
    "fetched": 2,
    "ingested": 2,
    "duplicates": 0,
    "total_processed": 2,
    "rag_indexed": 2,
    "triage_enabled": True,
    "signals": [SAMPLE_SIGNAL],
}


@pytest.fixture
def stub(monkeypatch, tmp_path):
    made: list[_Stub] = []

    def make(answers: dict) -> _Stub:
        s = _Stub(answers)
        token_file = tmp_path / "token"
        token_file.write_text(TOKEN)
        monkeypatch.setenv(loop_control.URL_ENV, s.url)
        monkeypatch.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        made.append(s)
        return s

    yield make
    for s in made:
        s.close()


def test_read_tools_allow_viewers_and_pass_query_filters(reload_server, stub):
    reload_server("1")
    s = stub(
        {
            ("GET", "/workbench/signals"): (200, LIST_BODY),
            ("GET", "/workbench/signals/sources"): (200, SOURCES_BODY),
        }
    )
    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        got_list = server.signals_list(category="research", status="triaged", q=" BERT ", source_id="arxiv-cs-ai", limit=10)
        assert got_list["ok"] is True and got_list["result"]["count"] == 1
        got_sources = server.signals_sources()
        assert got_sources["ok"] is True and got_sources["result"]["enabled_count"] == 1
    finally:
        auth._caller.reset(tok)

    assert s.seen == [
        (
            "GET",
            "/workbench/signals?limit=10&category=research&status=saved&source_id=arxiv-cs-ai&q=BERT",
            f"Bearer {TOKEN}",
            None,
            None,
        ),
        ("GET", "/workbench/signals/sources", f"Bearer {TOKEN}", None, None),
    ]
    assert TOKEN not in json.dumps(got_list)


def test_admin_tools_refuse_viewers_before_checking_args_or_calling_upstream(reload_server, stub, monkeypatch):
    reload_server("1")
    s = stub({})
    monkeypatch.delenv(loop_control.ADMIN_GROUPS_ENV, raising=False)
    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        assert server.signals_triage("BAD/ID", "not-a-status") == {
            "available": False,
            "reason": "forbidden_admin_required",
        }
        assert server.signals_ingest("BAD/ID", max_items=999) == {
            "available": False,
            "reason": "forbidden_admin_required",
        }
    finally:
        auth._caller.reset(tok)
    assert s.seen == []


def test_unknown_http_caller_is_refused_on_reads_and_writes(reload_server, stub, monkeypatch):
    reload_server("1")
    s = stub({})
    monkeypatch.setattr(auth, "http_app_built", lambda: True)
    tok = auth._caller.set(None)
    try:
        assert server.signals_list() == {"available": False, "reason": "forbidden_sign_in_required"}
        assert server.signals_sources() == {"available": False, "reason": "forbidden_sign_in_required"}
        assert server.signals_triage("sig-1234", "promoted") == {"available": False, "reason": "forbidden_admin_required"}
    finally:
        auth._caller.reset(tok)
    assert s.seen == []


def test_admin_triage_and_ingest_send_patch_and_post_with_actor_and_redaction(reload_server, stub):
    reload_server("1")
    s = stub(
        {
            ("PATCH", "/workbench/signals/sig-0123456789abcdef01234567"): (200, TRIAGE_BODY),
            ("POST", "/workbench/signals/ingest"): (201, INGEST_BODY),
        }
    )
    tok_caller = auth._caller.set(frozenset({"lab-admins"}))
    tok_actor = auth._actor.set("mcp:steward")
    try:
        triage_res = server.signals_triage("sig-0123456789abcdef01234567", "triaged")
        assert triage_res["ok"] is True and triage_res["result"]["signal"]["status"] == "saved"
        ingest_res = server.signals_ingest("arxiv-cs-ai", max_items=15, index_rag=True)
        assert ingest_res["ok"] is True and ingest_res["status"] == 201 and ingest_res["result"]["ingested"] == 2
    finally:
        auth._actor.reset(tok_actor)
        auth._caller.reset(tok_caller)

    assert s.seen == [
        (
            "PATCH",
            "/workbench/signals/sig-0123456789abcdef01234567",
            f"Bearer {TOKEN}",
            "mcp:steward",
            {"status": "saved"},
        ),
        (
            "POST",
            "/workbench/signals/ingest",
            f"Bearer {TOKEN}",
            "mcp:steward",
            {"source_id": "arxiv-cs-ai", "max_items": 15, "index_rag": True},
        ),
    ]
    assert TOKEN not in json.dumps(triage_res)
    assert TOKEN not in json.dumps(ingest_res)


def test_unconfigured_and_argument_validation_and_bad_response_handling(reload_server, stub, monkeypatch):
    reload_server("1")
    monkeypatch.delenv(loop_control.URL_ENV, raising=False)
    assert server.signals_list() == {"available": False, "reason": "loop_control_not_configured"}
    assert server.signals_sources() == {"available": False, "reason": "loop_control_not_configured"}
    assert server.signals_triage("sig-1234", "promoted") == {"available": False, "reason": "loop_control_not_configured"}
    assert server.signals_ingest("arxiv-cs-ai") == {"available": False, "reason": "loop_control_not_configured"}

    s = stub(
        {
            ("GET", "/workbench/signals"): (200, {"unexpected": True}),
            ("GET", "/workbench/signals/sources"): (503, {"error": "signals radar is off"}),
        }
    )
    tok = auth._caller.set(frozenset({"lab-admins"}))
    try:
        for bad_list in (
            {"limit": 0},
            {"limit": 201},
            {"limit": True},
            {"category": "BAD/CAT"},
            {"status": "bogus"},
            {"source_id": "-bad"},
            {"q": "bad\x00char"},
        ):
            with pytest.raises(ValueError):
                server.signals_list(**bad_list)

        for bad_triage in (("x", "promoted"), ("../bad", "saved"), ("sig-1234", "archived")):
            with pytest.raises(ValueError):
                server.signals_triage(*bad_triage)

        for bad_ingest in (
            ("-bad", 10, False),
            ("arxiv-cs-ai", 0, False),
            ("arxiv-cs-ai", 51, False),
            ("arxiv-cs-ai", True, False),
            ("arxiv-cs-ai", 10, "yes"),
        ):
            with pytest.raises(ValueError):
                server.signals_ingest(*bad_ingest)

        assert s.seen == []

        assert server.signals_list() == {"available": False, "reason": "loop_api_bad_response"}
        unavailable = server.signals_sources()
        assert unavailable["ok"] is False and unavailable["status"] == 503 and unavailable["reason"] == "loop_api_unavailable"
    finally:
        auth._caller.reset(tok)
