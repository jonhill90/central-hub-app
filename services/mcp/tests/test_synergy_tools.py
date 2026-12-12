"""Spec 0082: opt-in zero-collision synergy MCP tools (`HUB_MCP_SYNERGY_ENABLED=1`).

Verifies:
1. Off by default (`None`, `""`, `"0"`, `"true"`, `"yes"`, `" 1"`): `hub-mcp` keeps its exact 37-tool contract.
2. On: `lease_list`, `lease_acquire`, `lease_release`, `handoff_create`, `session_resume`, `id_mint` and
   `glossary_check` register after the 37 default tools, with `Admin only` exactly on the four mutating tools; with
   signals and synergy both on, both groups register.
3. Read tools allow admitted viewers and refuse unknown HTTP callers before any upstream call; admin tools refuse
   viewers before checking arguments or calling upstream.
4. Admin tools validate arguments before network I/O, send the right method, path and body with the bearer token
   and `X-Central-Hub-Actor`, and redact the token.
5. Lease refusals keep their stable `code` and the conflicting lease (`lease_id`, `holder_actor`, `expires_at`).
6. `docs/reference/images/build.py` still counts 37 top-level tools (no top-level `@mcp.tool()` was added).
"""

import ast
import asyncio
import importlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
from test_tool_inventory import ORDER

from hub_mcp import auth, loop_control, server, signals, synergy

TOKEN = "stub-synergy-loop-token-0123456789abcdef"
LEASE_ID = "ls-0123456789abcdef"
HANDOFF_ID = "hp-fedcba9876543210"
SHA_A, SHA_B, DIFF = "a" * 40, "b" * 40, "c" * 64


def _names() -> list[str]:
    return [t.name for t in asyncio.run(server.mcp.list_tools())]


@pytest.fixture
def reload_server(monkeypatch):
    """Reload `hub_mcp.server` under a `HUB_MCP_SYNERGY_ENABLED` value, restoring the default unset state afterwards."""

    def load(value: str | None, *, signals_on: bool = False):
        monkeypatch.delenv("HUB_MCP_PAPERCLIP_ENABLED", raising=False)
        if signals_on:
            monkeypatch.setenv(signals.ENABLED_ENV, "1")
        else:
            monkeypatch.delenv(signals.ENABLED_ENV, raising=False)
        if value is None:
            monkeypatch.delenv(synergy.ENABLED_ENV, raising=False)
        else:
            monkeypatch.setenv(synergy.ENABLED_ENV, value)
        importlib.reload(server)
        return server

    yield load
    monkeypatch.delenv(synergy.ENABLED_ENV, raising=False)
    monkeypatch.delenv(signals.ENABLED_ENV, raising=False)
    importlib.reload(server)


@pytest.mark.parametrize("value", [None, "", "0", "true", "yes", " 1"])
def test_off_by_default_the_server_keeps_its_exact_37_tools(reload_server, value):
    reload_server(value)
    names = _names()
    assert tuple(names) == ORDER and len(names) == 37
    assert not set(synergy.TOOLS) & set(names)


def test_on_registers_seven_synergy_tools_with_admin_marker_only_on_mutations(reload_server):
    reload_server("1")
    names = _names()
    assert tuple(names) == ORDER + synergy.TOOLS and len(names) == 44
    docs = {t.name: t.description or "" for t in asyncio.run(server.mcp.list_tools())}
    admin = {n for n in synergy.TOOLS if "Admin only" in docs[n]}
    assert admin == {"lease_acquire", "lease_release", "handoff_create", "id_mint"}


def test_signals_and_synergy_together_register_both_groups(reload_server):
    reload_server("1", signals_on=True)
    assert tuple(_names()) == ORDER + signals.TOOLS + synergy.TOOLS


def test_build_py_still_counts_37_top_level_tools():
    src = Path(server.__file__).read_text(encoding="utf-8")
    decorated = [n.name for n in ast.parse(src).body if isinstance(n, ast.FunctionDef)
                 and any(isinstance(d, ast.Call) and getattr(d.func, "attr", "") == "tool" for d in n.decorator_list)]
    assert len(decorated) == 37 and not set(synergy.TOOLS) & set(decorated)


class _Stub:
    """Loopback stub of `loop-engine serve` recording `(method, path, auth, actor, body)`."""

    def __init__(self, answers: dict):
        seen = self.seen = []

        class Handler(BaseHTTPRequestHandler):
            def _handle(self):
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b""
                seen.append((self.command, self.path, self.headers.get("Authorization"),
                             self.headers.get("X-Central-Hub-Actor"), json.loads(raw) if raw else None))
                status, body = answers.get((self.command, self.path.split("?")[0]), (404, {"error": "not found"}))
                data = json.dumps(body).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_PATCH = do_DELETE = _handle  # noqa: N815

            def log_message(self, *a):
                pass

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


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


LEASE = {"lease_id": LEASE_ID, "fencing_token": 7, "holder_actor": "mcp:builder", "repo": "example-org/central-hub-app",
         "branch": "feat/studio", "paths": ["services/web/**"], "mode": "exclusive_write",
         "expires_at": "2026-12-12T08:00:00.000000+00:00"}
RESUME = {"resume": {"handoff_id": HANDOFF_ID, "head_sha": SHA_B, "base_sha": SHA_A}, "resume_bytes": 120}


def _handoff_args(**over):
    args = dict(task_id="t-studio", to_agent="reviewer", repo="example-org/central-hub-app", branch="feat/studio",
                base_sha=SHA_A, head_sha=SHA_B, changed_files=["services/web/a.ts"], diff_sha256=DIFF,
                check_command="npm --prefix services/web test")
    args.update(over)
    return args


def test_read_tools_allow_viewers(reload_server, stub):
    reload_server("1")
    s = stub({
        ("GET", "/workbench/leases"): (200, {"leases": [LEASE], "count": 1}),
        ("GET", f"/workbench/handoffs/{HANDOFF_ID}"): (200, RESUME),
        ("POST", "/workbench/glossary/lint"): (200, {"ok": False, "findings": [{"deprecated": "workflow",
                                                                                 "use_instead": "loop graph"}]}),
    })
    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        assert server.lease_list("example-org/central-hub-app")["result"]["count"] == 1
        assert server.session_resume(HANDOFF_ID)["result"]["resume"]["head_sha"] == SHA_B
        lint = server.glossary_check("a workflow")
        assert lint["ok"] is True and lint["result"]["findings"][0]["use_instead"] == "loop graph"
    finally:
        auth._caller.reset(tok)
    assert s.seen == [
        ("GET", "/workbench/leases?limit=200&repo=example-org%2Fcentral-hub-app", f"Bearer {TOKEN}", None, None),
        ("GET", f"/workbench/handoffs/{HANDOFF_ID}", f"Bearer {TOKEN}", None, None),
        ("POST", "/workbench/glossary/lint", f"Bearer {TOKEN}", None, {"text": "a workflow", "mode": "advisory"}),
    ]


def test_admin_tools_refuse_viewers_before_checking_args_or_calling_upstream(reload_server, stub, monkeypatch):
    reload_server("1")
    s = stub({})
    monkeypatch.delenv(loop_control.ADMIN_GROUPS_ENV, raising=False)
    refused = {"available": False, "reason": "forbidden_admin_required"}
    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        assert server.lease_acquire("BAD REPO", "main", []) == refused
        assert server.lease_release("nope") == refused
        assert server.handoff_create(**_handoff_args(base_sha="bad")) == refused
        assert server.id_mint("ticket") == refused
    finally:
        auth._caller.reset(tok)
    assert s.seen == []


def test_unknown_http_caller_is_refused_on_reads(reload_server, stub, monkeypatch):
    reload_server("1")
    s = stub({})
    monkeypatch.setattr(auth, "http_app_built", lambda: True)
    tok = auth._caller.set(None)
    try:
        for got in (server.lease_list(), server.session_resume(HANDOFF_ID), server.glossary_check("x")):
            assert got == {"available": False, "reason": "forbidden_sign_in_required"}
    finally:
        auth._caller.reset(tok)
    assert s.seen == []


def test_admin_tools_send_method_path_body_actor_and_redact(reload_server, stub):
    reload_server("1")
    s = stub({
        ("POST", "/workbench/leases"): (201, {"lease": LEASE, "reclaimed": 0}),
        ("DELETE", f"/workbench/leases/{LEASE_ID}"): (200, {"released": True, "lease_id": LEASE_ID}),
        ("POST", "/workbench/handoffs"): (201, {"handoff": {"handoff_id": HANDOFF_ID, "note": f"x {TOKEN}"},
                                               "lease_transferred": "read_verify"}),
        ("POST", "/workbench/ids/mint"): (201, {"namespace": "note_id", "id": "2026121202150401"}),
    })
    tok_caller = auth._caller.set(frozenset({"lab-admins"}))
    tok_actor = auth._actor.set("mcp:builder")
    try:
        got = server.lease_acquire("example-org/central-hub-app", "feat/studio", ["services/web/**"], task_id="t-studio",
                                   ttl_seconds=900)
        assert got["ok"] is True and got["status"] == 201 and got["result"]["lease"]["lease_id"] == LEASE_ID
        assert server.lease_release(LEASE_ID)["result"]["released"] is True
        made = server.handoff_create(**_handoff_args(lease_id=LEASE_ID, task_version=2, summary_md="done"))
        assert made["result"]["lease_transferred"] == "read_verify"
        assert TOKEN not in json.dumps(made)
        assert server.id_mint()["result"]["id"] == "2026121202150401"
    finally:
        auth._actor.reset(tok_actor)
        auth._caller.reset(tok_caller)
    auth_hdr = f"Bearer {TOKEN}"
    assert s.seen == [
        ("POST", "/workbench/leases", auth_hdr, "mcp:builder",
         {"repo": "example-org/central-hub-app", "branch": "feat/studio", "paths": ["services/web/**"],
          "ttl_seconds": 900, "mode": "exclusive_write", "host_label": "mcp", "task_id": "t-studio"}),
        ("DELETE", f"/workbench/leases/{LEASE_ID}", auth_hdr, "mcp:builder", None),
        ("POST", "/workbench/handoffs", auth_hdr, "mcp:builder",
         {"task_id": "t-studio", "to_agent": "reviewer", "repo": "example-org/central-hub-app", "branch": "feat/studio",
          "base_sha": SHA_A, "head_sha": SHA_B, "changed_files": ["services/web/a.ts"], "diff_sha256": DIFF,
          "check_command": "npm --prefix services/web test", "next_action": "verify", "summary_md": "done",
          "task_version": 2, "lease_id": LEASE_ID}),
        ("POST", "/workbench/ids/mint", auth_hdr, "mcp:builder", {"namespace": "note_id"}),
    ]


def test_lease_conflicts_keep_their_code_and_the_lease_in_the_way(reload_server, stub):
    reload_server("1")
    stub({("POST", "/workbench/leases"): (409, {
        "error": "another client holds an exclusive_write lease on this branch", "code": "branch_lease_conflict",
        "lease_id": LEASE_ID, "holder_actor": "mcp:builder", "task_id": "t-studio",
        "expires_at": "2026-12-12T08:00:00.000000+00:00", "unexpected": {"nested": TOKEN}})})
    tok = auth._caller.set(frozenset({"lab-admins"}))
    try:
        got = server.lease_acquire("example-org/central-hub-app", "feat/studio", ["docs/**"])
    finally:
        auth._caller.reset(tok)
    assert got["ok"] is False and got["status"] == 409 and got["reason"] == "conflict"
    assert got["code"] == "branch_lease_conflict"
    assert got["lease"] == {"lease_id": LEASE_ID, "holder_actor": "mcp:builder", "task_id": "t-studio",
                            "expires_at": "2026-12-12T08:00:00.000000+00:00"}
    assert TOKEN not in json.dumps(got)


def test_argument_validation_before_network_and_bad_response_and_unconfigured(reload_server, stub, monkeypatch):
    reload_server("1")
    monkeypatch.delenv(loop_control.URL_ENV, raising=False)
    off = {"available": False, "reason": "loop_control_not_configured"}
    assert server.lease_list() == off
    assert server.id_mint() == off
    assert server.glossary_check("x") == off

    s = stub({("GET", "/workbench/leases"): (200, {"unexpected": True}),
              ("POST", "/workbench/ids/mint"): (201, {"id": 7})})
    tok = auth._caller.set(frozenset({"lab-admins"}))
    try:
        for bad in (
            dict(repo="bad repo", branch="feat/x", paths=["a"]),
            dict(repo="r", branch="feat/../x", paths=["a"]),
            dict(repo="r", branch="feat/x", paths=[]),
            dict(repo="r", branch="feat/x", paths=["/abs"]),
            dict(repo="r", branch="feat/x", paths=["../up"]),
            dict(repo="r", branch="feat/x", paths=["a\\b"]),
            dict(repo="r", branch="feat/x", paths=["a"], ttl_seconds=299),
            dict(repo="r", branch="feat/x", paths=["a"], ttl_seconds=True),
            dict(repo="r", branch="feat/x", paths=["a"], mode="write"),
            dict(repo="r", branch="feat/x", paths=["a"], host_label="bad label"),
            dict(repo="r", branch="feat/x", paths=["a"], force_reason="two\nlines"),
        ):
            with pytest.raises(ValueError):
                server.lease_acquire(**bad)
        for bad_id in ("ls-123", "../x", LEASE_ID.upper()):
            with pytest.raises(ValueError):
                server.lease_release(bad_id)
        for bad in (dict(base_sha="x"), dict(diff_sha256="0" * 63), dict(next_action="deploy"),
                    dict(summary_md="x" * 4001), dict(check_command="a\nb"), dict(thread_id="t1"),
                    dict(changed_files=["../x"]), dict(task_version=-1), dict(lease_id="ls-x")):
            with pytest.raises(ValueError):
                server.handoff_create(**_handoff_args(**bad))
        with pytest.raises(ValueError):
            server.session_resume("hp-short")
        for bad in (dict(namespace="ticket"), dict(namespace="spec_id"), dict(namespace="note_id", repo_slug="x"),
                    dict(namespace="spec_id", repo_slug="x", after=-1), dict(task_id="BAD")):
            with pytest.raises(ValueError):
                server.id_mint(**bad)
        with pytest.raises(ValueError):
            server.glossary_check("x" * 20_001)
        with pytest.raises(ValueError):
            server.glossary_check("x", mode="loud")
        assert s.seen == []
        assert server.lease_list() == {"available": False, "reason": "loop_api_bad_response"}
        assert server.id_mint() == {"available": False, "reason": "loop_api_bad_response"}
    finally:
        auth._caller.reset(tok)
