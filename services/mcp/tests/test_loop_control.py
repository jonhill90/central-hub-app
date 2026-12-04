"""Spec 0024: the opt-in, admin-only loop control tools loop_start, loop_steer, loop_approve and loop_resume; spec 0026:
the read-only loop_graphs, open to every signed-in caller.

A mock of `loop-engine serve` on loopback stands in for loop-engine (this service never imports it): it checks the
bearer token and answers with spec 0021 and 0023's statuses. The sign-in tests go over a real uvicorn server through
BearerAuthMiddleware with signed tokens, as test_http_auth.py does.
"""

import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx2
import pytest

from hub_mcp import auth, loop_control, orient, server
from test_http_auth import KEY, _config, _http, _token, _Uvicorn

LOOP_TOKEN = "loop-api-token-0123456789abcdef"
CONTROL_TOOLS = ("loop_start", "loop_steer", "loop_approve", "loop_resume")
SAMPLE_ARGS = {
    "loop_start": {"graph": "hello.json", "run_id": "run-1"},
    "loop_steer": {"run_id": "run-1", "message": "look at the tests first"},
    "loop_approve": {"run_id": "run-1", "answer": "YES"},
    "loop_resume": {"run_id": "run-1"},
}
# What loop-engine serve's GET /graphs answers over its six starter graphs (specs 0026, 0028), as hub-mcp sees it.
GRAPH_NAMES = ("bugfix-reproduce-loop.json", "deep-research-verify-loop.json", "high-risk-security-audit-loop.json",
               "pr-review-loop.json", "scheduled-eval-loop.json", "supervised-lane-loop.json")
CATALOG = {
    "graphs_dir_configured": True,
    "graphs": [{"name": n, "valid": True, "id": n.removesuffix(".json") + "/v1", "description": f"the {n} graph",
                "node_count": 8, "max_rounds": 2} for n in GRAPH_NAMES],
}
CALLS = {
    "loop_start": lambda a: loop_control.start(**a),
    "loop_steer": lambda a: loop_control.steer(**a),
    "loop_approve": lambda a: loop_control.approve(**a),
    "loop_resume": lambda a: loop_control.resume(**a),
}


class MockLoopEngine:
    """loop-engine serve's control routes, scripted: a run's status moves as the real one's does."""

    def __init__(self, token: str | None = LOOP_TOKEN, redirect_to: str | None = None):
        self.token, self.redirect_to = token, redirect_to
        self.requests: list[dict] = []
        self.runs: dict[str, str] = {}
        self.catalog: object = CATALOG
        mock = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *a):
                pass

            def _send(self, status, body, extra=None):
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                for k, v in (extra or {}).items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):  # noqa: N802
                mock.requests.append({"method": "GET", "path": self.path, "headers": dict(self.headers), "body": None})
                if mock.token and self.headers.get("Authorization") != f"Bearer {mock.token}":
                    return self._send(401, {"error": "unauthorized"})
                if mock.redirect_to:
                    return self._send(307, {}, {"Location": mock.redirect_to + self.path})
                if self.path != "/graphs":
                    return self._send(404, {"error": "not found"})
                self._send(200, mock.catalog)

            def do_POST(self):  # noqa: N802
                raw = self.rfile.read(int(self.headers.get("Content-Length", "0")))
                body = json.loads(raw) if raw else None
                mock.requests.append({"path": self.path, "headers": dict(self.headers), "body": body})
                if mock.token and self.headers.get("Authorization") != f"Bearer {mock.token}":
                    return self._send(401, {"error": "unauthorized"})
                if mock.redirect_to:
                    return self._send(307, {}, {"Location": mock.redirect_to + self.path})
                status, answer = mock.route(self.path, body)
                self._send(status, answer)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"

    def route(self, path: str, body: dict):
        parts = path.split("/")[1:]
        if parts == ["runs"]:
            graph = body.get("graph")
            if graph == "invalid.json":
                return 422, {"error": "the graph is invalid", "errors": ["V03: node x has no exit"]}
            if graph == "busy.json":
                return 429, {"error": "the server's limit of 2 runs at once is reached; try again later"}
            if graph == "collide.json" and "force_reason" not in body:  # an open run changes the same file
                return 409, {"error": "a changed file is also changed by an open run; nothing was started",
                             "reason": "changed_files_conflict",
                             "conflicts": [{"run_id": "busy-1", "files": body.get("changed_files", [])}]}
            if graph == "leaky.json":
                return 400, {"error": f"echo {LOOP_TOKEN} at {self.url}"}
            if graph == "leaky-ok.json":
                return 202, {"run_id": "leaky", "note": f"{self.url}/runs/leaky",
                             "nested": [{LOOP_TOKEN: f"Bearer {LOOP_TOKEN}"}]}
            run_id = body.get("run_id") or "generated-1"
            if run_id in self.runs:
                return 409, {"error": "the run already exists"}
            self.runs[run_id] = "PAUSED_ASK"
            return 202, {"run_id": run_id, "graph_id": "hello", "status": "RUNNING"}
        run_id, action = parts[1], parts[2]
        if run_id not in self.runs:
            return 404, {"error": "no such run"}
        status = self.runs[run_id]
        if action == "steer":
            return 202, {"run_id": run_id, "steer_id": 1, "queued": True}
        if action == "answer":
            if status != "PAUSED_ASK":
                return 409, {"error": f"the run is {status} with no question waiting for an answer"}
            self.runs[run_id] = "ANSWERED"
            return 202, {"run_id": run_id, "answer": body["answer"], "recorded": True}
        if action == "resume":
            if status != "ANSWERED":
                return 409, {"error": "the run's question has no answer yet; answer it first"}
            self.runs[run_id] = "RUNNING"
            return 202, {"run_id": run_id, "graph_id": "hello", "status": "RUNNING"}
        return 404, {"error": "not found"}

    def __enter__(self):
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *exc):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def env(monkeypatch):
    for var in (loop_control.URL_ENV, loop_control.TOKEN_FILE_ENV, loop_control.ADMIN_GROUPS_ENV,
                "HUB_MCP_GRAPH_DB", "HUB_MCP_GRAPH_DSN", "HUB_MCP_LOOP_DB", "HUB_MCP_NOTEBOOK_DIR"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("HUB_MCP_C1_MODE", "disabled")
    # Other test modules build HTTP apps in this process; a direct call here is the stdio case.
    monkeypatch.setattr(auth, "_http_app_built", False)
    return monkeypatch


@pytest.fixture
def no_network(env):
    calls = []
    env.setattr(loop_control, "_opener", lambda: calls.append(1) or pytest.fail("no call may be made"))
    return calls


@pytest.fixture
def token_file(tmp_path):
    path = tmp_path / "loop-token"
    path.write_text(LOOP_TOKEN + "\n")
    return str(path)


@pytest.fixture
def engine(env, token_file):
    with MockLoopEngine() as mock:
        env.setenv(loop_control.URL_ENV, mock.url)
        env.setenv(loop_control.TOKEN_FILE_ENV, token_file)
        yield mock


def _leaks(answer: dict, *secrets: str) -> bool:
    text = json.dumps(answer)
    return any(s in text for s in secrets if s)


# ---------- off by default ----------

def test_unconfigured_tools_answer_not_configured_and_make_no_call(no_network):
    for name in CONTROL_TOOLS:
        assert CALLS[name](SAMPLE_ARGS[name]) == {"available": False, "reason": "loop_control_not_configured"}
    # Bad arguments too: nothing is checked, nothing is called, while the tools are off.
    assert loop_control.start("../evil.json") == {"available": False, "reason": "loop_control_not_configured"}
    assert no_network == []
    p = orient.orient()
    assert p["mode"] == "read-only" and not {*CONTROL_TOOLS, "loop_graphs"} & set(p["tools"])


def test_unconfigured_healthz_and_orient_say_read_only_over_http(env):
    with _Uvicorn(server.build_http_app()) as base:
        status, _, body = _http("GET", base + "/healthz")
    assert status == 200 and json.loads(body) == {"status": "ok", "mode": "read-only"}


def test_configured_healthz_and_orient_say_read_plus_loop_control(engine):
    with _Uvicorn(server.build_http_app()) as base:
        status, _, body = _http("GET", base + "/healthz")
    assert status == 200 and json.loads(body) == {"status": "ok", "mode": "read+loop-control"}
    p = orient.orient()
    assert p["mode"] == "read+loop-control" and {*CONTROL_TOOLS, "loop_graphs"} <= set(p["tools"])
    assert orient.rendered_size(p) <= orient.BUDGET_BYTES
    assert engine.requests == []  # neither healthz nor orient calls loop-engine


def test_the_server_registers_the_control_tools_and_loop_graphs(env):
    async def run():
        return {t.name: t for t in await server.mcp.list_tools()}

    tools = asyncio.run(run())
    assert {*CONTROL_TOOLS, "loop_graphs"} <= set(tools) and len(tools) == 14
    graphs_schema = tools["loop_graphs"].input_schema if hasattr(tools["loop_graphs"], "input_schema") \
        else tools["loop_graphs"].inputSchema
    assert not graphs_schema.get("properties") and not graphs_schema.get("required")
    schema = tools["loop_start"].input_schema if hasattr(tools["loop_start"], "input_schema") \
        else tools["loop_start"].inputSchema
    assert schema["properties"]["dry_run"]["default"] is True and schema["required"] == ["graph"]
    assert schema["properties"]["changed_files"]["default"] is None
    assert schema["properties"]["force_reason"]["default"] is None


# ---------- the proxy, end to end over loopback ----------

def test_start_steer_approve_resume_lifecycle_over_loopback(engine):
    started = loop_control.start("hello.json", "run-1", {"topic": "docs"})
    assert started == {"available": True, "ok": True, "status": 202,
                       "result": {"run_id": "run-1", "graph_id": "hello", "status": "RUNNING"}}
    steered = loop_control.steer("run-1", "look at the tests first")
    assert steered["ok"] is True and steered["result"]["queued"] is True
    approved = loop_control.approve("run-1", "YES")
    assert approved["ok"] is True and approved["result"] == {"run_id": "run-1", "answer": "YES", "recorded": True}
    resumed = loop_control.resume("run-1")
    assert resumed["ok"] is True and resumed["status"] == 202 and resumed["result"]["status"] == "RUNNING"

    assert [(r["path"], r["body"]) for r in engine.requests] == [
        ("/runs", {"graph": "hello.json", "dry_run": True, "run_id": "run-1", "inputs": {"topic": "docs"}}),
        ("/runs/run-1/steer", {"message": "look at the tests first"}),
        ("/runs/run-1/answer", {"answer": "YES"}),
        ("/runs/run-1/resume", {}),
    ]
    for r in engine.requests:
        assert r["headers"]["Authorization"] == f"Bearer {LOOP_TOKEN}"
        assert r["headers"]["Content-Type"] == "application/json"


def test_dry_run_defaults_to_true_and_false_is_sent_as_given(engine):
    loop_control.start("hello.json")
    loop_control.start("hello.json", "run-live", dry_run=False)
    assert engine.requests[0]["body"] == {"graph": "hello.json", "dry_run": True}
    assert engine.requests[1]["body"]["dry_run"] is False


def test_changed_files_are_forwarded_as_given_and_omitted_when_none(engine):
    """A dry run's changed paths go into POST /runs' body as a list; None (the default) sends no key, so a caller
    that names none gets the body it always did."""
    paths = ["hosts/x.yaml", ".github/workflows/ci.yml", "a b/c-d_e.f", "x..y"]
    assert loop_control.start("hello.json", "run-cf", changed_files=paths)["status"] == 202
    assert loop_control.start("hello.json", "run-cf-2", changed_files=[])["status"] == 202
    assert loop_control.start("hello.json", "run-cf-3", changed_files=["p"] * 200)["status"] == 202  # inclusive
    assert loop_control.start("hello.json", "run-cf-4", changed_files=["x" * 256])["status"] == 202
    assert loop_control.start("hello.json")["status"] == 202
    bodies = [r["body"] for r in engine.requests]
    assert bodies[0] == {"graph": "hello.json", "dry_run": True, "run_id": "run-cf", "changed_files": paths}
    assert bodies[1]["changed_files"] == [] and len(bodies[2]["changed_files"]) == 200
    assert bodies[4] == {"graph": "hello.json", "dry_run": True}


def test_force_reason_overrides_a_collision_and_is_sent_trimmed_only_when_given(engine):
    """Spec 0031: a 409 changed_files_conflict is ok false, reason conflict; the same start with force_reason goes
    through, and the reason reaches loop-engine trimmed, to be recorded as its collision_override event."""
    refused = loop_control.start("collide.json", "run-c", changed_files=["hosts/x.yaml"])
    assert refused["ok"] is False and (refused["status"], refused["reason"]) == (409, "conflict")
    assert "changed by an open run" in refused["detail"]
    forced = loop_control.start("collide.json", "run-c", changed_files=["hosts/x.yaml"],
                                force_reason="  reviewed: the other lane only reads it  ")
    assert forced["ok"] is True and forced["status"] == 202
    assert loop_control.start("hello.json", "run-r", force_reason="x" * 500)["status"] == 202  # inclusive
    bodies = [r["body"] for r in engine.requests]
    assert "force_reason" not in bodies[0]
    assert bodies[1] == {"graph": "collide.json", "dry_run": True, "run_id": "run-c", "changed_files": ["hosts/x.yaml"],
                         "force_reason": "reviewed: the other lane only reads it"}
    assert bodies[2]["force_reason"] == "x" * 500


@pytest.mark.parametrize("call,status,reason", [
    (lambda: loop_control.start("hello.json", "dup"), 409, "conflict"),
    (lambda: loop_control.start("busy.json"), 429, "too_many_runs"),
    (lambda: loop_control.steer("nope", "hi"), 404, "not_found"),
    (lambda: loop_control.resume("dup"), 409, "conflict"),
    (lambda: loop_control.approve("nope", "NO"), 404, "not_found"),
])
def test_loop_engine_refusals_map_to_fixed_reasons(engine, token_file, call, status, reason):
    engine.runs["dup"] = "PAUSED_ASK"
    answer = call()
    assert answer["available"] is True and answer["ok"] is False
    assert answer["status"] == status and answer["reason"] == reason and isinstance(answer["detail"], str)
    assert not _leaks(answer, LOOP_TOKEN, engine.url, token_file)


def test_invalid_graph_is_422_with_its_problems(engine):
    answer = loop_control.start("invalid.json")
    assert answer == {"available": True, "ok": False, "status": 422, "reason": "invalid_graph",
                      "detail": "the graph is invalid", "errors": ["V03: node x has no exit"]}


def test_a_backend_echoing_the_token_or_url_is_redacted(engine, token_file):
    answer = loop_control.start("leaky.json")
    assert answer["reason"] == "bad_request" and "[redacted]" in answer["detail"]
    assert not _leaks(answer, LOOP_TOKEN, engine.url, token_file)


def test_a_success_echoing_the_token_or_url_is_redacted_however_deep(engine, token_file):
    answer = loop_control.start("leaky-ok.json")
    assert answer["ok"] is True and answer["result"]["run_id"] == "leaky"
    assert answer["result"]["note"] == "[redacted]/runs/leaky"
    assert answer["result"]["nested"] == [{"[redacted]": "Bearer [redacted]"}]
    assert not _leaks(answer, LOOP_TOKEN, engine.url, token_file)


def test_a_wrong_token_is_loop_api_unauthorized_and_not_echoed(engine, env, tmp_path):
    wrong = tmp_path / "wrong"
    wrong.write_text("another-token-abcdefghijklmnop")
    env.setenv(loop_control.TOKEN_FILE_ENV, str(wrong))
    answer = loop_control.resume("run-1")
    assert answer["status"] == 401 and answer["reason"] == "loop_api_unauthorized"
    assert not _leaks(answer, "another-token-abcdefghijklmnop", engine.url, str(wrong))


@pytest.mark.parametrize("code", [301, 302, 307, 308])
def test_redirects_are_refused_and_the_token_never_follows(env, token_file, code):
    with MockLoopEngine(token=None) as target, MockLoopEngine(redirect_to=None) as first:
        first.redirect_to = target.url
        env.setenv(loop_control.URL_ENV, first.url)
        env.setenv(loop_control.TOKEN_FILE_ENV, token_file)
        answer = loop_control.start("hello.json")
        assert answer == {"available": False, "reason": "loop_api_redirect_refused"}
        assert len(first.requests) == 1 and target.requests == []


def test_no_proxy_from_the_environment_is_used(engine, env):
    with MockLoopEngine(token=None) as proxy:
        for var in ("http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"):
            env.setenv(var, proxy.url)
        env.setenv("no_proxy", "")
        env.setenv("NO_PROXY", "")
        assert loop_control.start("hello.json")["ok"] is True
        assert proxy.requests == [] and len(engine.requests) == 1


def test_an_unreachable_api_is_a_fixed_reason(env):
    with MockLoopEngine() as mock:
        url = mock.url  # closed once the block ends
    env.setenv(loop_control.URL_ENV, url)
    answer = loop_control.steer("run-1", "hello")
    assert answer == {"available": False, "reason": "loop_api_unreachable"}


def test_a_non_json_oversized_or_malformed_answer_is_bad_response(env, token_file):
    big = b"x" * (loop_control.MAX_BODY + 10)
    replies = {
        "big": b"HTTP/1.1 202 Accepted\r\nContent-Length: %d\r\n\r\n%s" % (len(big), big),
        "html": b"HTTP/1.1 202 Accepted\r\nContent-Length: 6\r\n\r\n<html>",
        "garbled": b"NOT HTTP\r\n\r\n",
        "bad-chunk-size": b"HTTP/1.1 202 Accepted\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\n",
        "cut-chunked": b"HTTP/1.1 202 Accepted\r\nTransfer-Encoding: chunked\r\n\r\n10\r\nshort",
    }
    # A refusal whose body is cut off keeps its status's reason, with no detail.
    cut_refusal = b"HTTP/1.1 409 Conflict\r\nTransfer-Encoding: chunked\r\n\r\n10\r\nshort"

    class Bad(BaseHTTPRequestHandler):
        def do_POST(self):  # noqa: N802
            # Read the request body first: closing with it unread makes the kernel reset the connection,
            # which can reach the client mid-read as loop_api_unreachable instead of the answer under test.
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
            self.close_connection = True
            try:
                self.wfile.write(replies.get(self.path.split("/")[2], cut_refusal))
            except (BrokenPipeError, ConnectionResetError):
                pass  # the client stops after MAX_BODY + 1 bytes and may hang up before the rest is sent

        def log_message(self, *a):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Bad)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        env.setenv(loop_control.URL_ENV, f"http://127.0.0.1:{httpd.server_address[1]}")
        for run_id in replies:
            assert loop_control.resume(run_id) == {"available": False, "reason": "loop_api_bad_response"}, run_id
        assert loop_control.resume("cut-refusal") == {"available": True, "ok": False, "status": 409,
                                                      "reason": "conflict"}
    finally:
        httpd.shutdown()
        httpd.server_close()


# ---------- arguments, checked before any call ----------

@pytest.mark.parametrize("call", [
    lambda: loop_control.start("../evil.json"),
    lambda: loop_control.start("a/b.json"),
    lambda: loop_control.start("/etc/graph.json"),
    lambda: loop_control.start("a..b.json"),
    lambda: loop_control.start("graph.yaml"),
    lambda: loop_control.start(".hidden.json"),
    lambda: loop_control.start("x" * 129 + ".json"),
    lambda: loop_control.start(""),
    lambda: loop_control.start(None),
    lambda: loop_control.start("hello.json", run_id="../x"),
    lambda: loop_control.start("hello.json", run_id="a b"),
    lambda: loop_control.start("hello.json", inputs={"Bad-Key": "v"}),
    lambda: loop_control.start("hello.json", inputs={"k": 1}),
    lambda: loop_control.start("hello.json", inputs={"k": "a\x00b"}),
    lambda: loop_control.start("hello.json", inputs={f"k{i}": "v" for i in range(33)}),
    lambda: loop_control.start("hello.json", inputs=["k"]),
    lambda: loop_control.start("hello.json", dry_run="false"),
    lambda: loop_control.start("hello.json", dry_run=0),
    lambda: loop_control.start("hello.json", changed_files="hosts/x.yaml"),
    lambda: loop_control.start("hello.json", changed_files={"hosts/x.yaml": 1}),
    lambda: loop_control.start("hello.json", changed_files=("hosts/x.yaml",)),
    lambda: loop_control.start("hello.json", changed_files=[7]),
    lambda: loop_control.start("hello.json", changed_files=[None]),
    lambda: loop_control.start("hello.json", changed_files=["p"] * 201),
    lambda: loop_control.start("hello.json", changed_files=["/etc/passwd"]),
    lambda: loop_control.start("hello.json", changed_files=["../secret"]),
    lambda: loop_control.start("hello.json", changed_files=["a/../../secret"]),
    lambda: loop_control.start("hello.json", changed_files=["a/.."]),
    lambda: loop_control.start("hello.json", changed_files=["a\\b"]),
    lambda: loop_control.start("hello.json", changed_files=[""]),
    lambda: loop_control.start("hello.json", changed_files=["x" * 257]),
    lambda: loop_control.start("hello.json", changed_files=["a\x00b"]),
    lambda: loop_control.start("hello.json", changed_files=["a\nb"]),
    lambda: loop_control.start("hello.json", changed_files=["\x7f"]),
    lambda: loop_control.start("hello.json", changed_files=["é.txt"]),
    lambda: loop_control.start("hello.json", changed_files=["ok.txt", "/abs"]),
    lambda: loop_control.start("hello.json", dry_run=False, changed_files=["hosts/x.yaml"]),
    lambda: loop_control.start("hello.json", force_reason=""),
    lambda: loop_control.start("hello.json", force_reason="   "),
    lambda: loop_control.start("hello.json", force_reason="x" * 501),
    lambda: loop_control.start("hello.json", force_reason=" " + "x" * 501 + " "),
    lambda: loop_control.start("hello.json", force_reason="a\x00b"),
    lambda: loop_control.start("hello.json", force_reason="line one\nline two"),
    lambda: loop_control.start("hello.json", force_reason="tab\there"),
    lambda: loop_control.start("hello.json", force_reason="\x7f"),
    lambda: loop_control.start("hello.json", force_reason=7),
    lambda: loop_control.start("hello.json", force_reason=["why"]),
    lambda: loop_control.steer("run-1", ""),
    lambda: loop_control.steer("run-1", "   "),
    lambda: loop_control.steer("run-1", "x" * 2001),
    lambda: loop_control.steer("run-1", "a\x00b"),
    lambda: loop_control.steer("../runs", "hi"),
    lambda: loop_control.steer("run-1/answer", "hi"),
    lambda: loop_control.approve("run-1", "yes"),
    lambda: loop_control.approve("run-1", "MAYBE"),
    lambda: loop_control.approve("run-1", ""),
    lambda: loop_control.resume("run%2F1"),
    lambda: loop_control.resume("x" * 129),
    lambda: loop_control.resume(""),
])
def test_bad_arguments_are_refused_before_any_call(engine, call):
    with pytest.raises(ValueError):
        call()
    assert engine.requests == []


def test_limits_are_inclusive(engine):
    assert loop_control.steer("run-1", "x" * 2000)["status"] == 404  # reached loop-engine
    assert loop_control.start("x" * 128 + ".json", "r" * 128)["status"] == 202


# ---------- the setting, checked before any call ----------

@pytest.mark.parametrize("url", [
    "http://example.com",                      # plain http off loopback
    "http://evil.svc.example.com",             # .svc not at the end
    "ftp://127.0.0.1/",
    "https://user:pw@loop.example.com",
    "http://user@127.0.0.1:8090",
    "https://loop.example.com/?x=1",
    "https://loop.example.com/#frag",
    "http://127.0.0.1:99999",
    "not a url",
    "https://",
])
def test_a_bad_url_is_misconfigured_with_no_call(no_network, env, token_file, url):
    env.setenv(loop_control.URL_ENV, url)
    env.setenv(loop_control.TOKEN_FILE_ENV, token_file)
    answer = loop_control.resume("run-1")
    assert answer == {"available": False, "reason": "loop_control_misconfigured"}
    assert no_network == []


@pytest.mark.parametrize("url,loopback", [
    ("https://loop.example.com", False),
    ("https://loop.example.com:8443/api/", False),
    ("http://loop-engine.loops.svc:8090", False),
    ("http://loop-engine.loops.svc.cluster.local:8090", False),
    ("http://127.0.0.1:8090", True),
    ("http://localhost:8090", True),
    ("http://[::1]:8090", True),
])
def test_allowed_urls(env, url, loopback):
    env.setenv(loop_control.URL_ENV, url)
    base, is_loopback = loop_control._base_url()
    assert is_loopback is loopback and not base.endswith("/")


def test_a_host_off_loopback_needs_a_token_file(no_network, env, tmp_path):
    env.setenv(loop_control.URL_ENV, "https://loop.example.com")
    assert loop_control.resume("run-1") == {"available": False, "reason": "loop_control_misconfigured"}
    for content in (b"", b"two words", b"\xff\xfe", b"x" * (loop_control.TOKEN_MAX + 1)):
        bad = tmp_path / "bad-token"
        bad.write_bytes(content)
        env.setenv(loop_control.TOKEN_FILE_ENV, str(bad))
        answer = loop_control.resume("run-1")
        assert answer == {"available": False, "reason": "loop_control_misconfigured"}
        assert str(bad) not in json.dumps(answer)
    env.setenv(loop_control.TOKEN_FILE_ENV, str(tmp_path / "missing"))
    assert loop_control.resume("run-1") == {"available": False, "reason": "loop_control_misconfigured"}
    assert no_network == []


def test_loopback_needs_no_token_file(env):
    with MockLoopEngine(token=None) as mock:
        env.setenv(loop_control.URL_ENV, mock.url)
        assert loop_control.start("hello.json")["ok"] is True
        assert "Authorization" not in mock.requests[0]["headers"]


def test_every_reason_is_a_fixed_code():
    assert all(isinstance(r, str) and r.replace("_", "").isalpha() for r in loop_control.REASONS)


# ---------- the caller ----------

def _as_caller(caller):
    token = auth._caller.set(caller)
    return lambda: auth._caller.reset(token)


@pytest.mark.parametrize("groups,admins,allowed", [
    ({"lab-admins"}, None, True),
    ({"lab-viewers"}, None, False),
    (set(), None, False),
    ({"lab-viewers", "ops"}, "ops, /lab-admins", True),
    ({"lab-admins"}, "ops", False),
    ({"lab-admins"}, " , ", False),  # an empty admin list admits nobody
])
def test_admin_groups_decide_a_signed_in_caller(engine, env, groups, admins, allowed):
    if admins is not None:
        env.setenv(loop_control.ADMIN_GROUPS_ENV, admins)
    reset = _as_caller(frozenset(groups))
    try:
        answer = loop_control.start("hello.json")
    finally:
        reset()
    if allowed:
        assert answer["ok"] is True and len(engine.requests) == 1
    else:
        assert answer == {"available": False, "reason": "forbidden_admin_required"} and engine.requests == []


def test_a_viewer_is_refused_before_argument_checks_and_any_call(engine):
    reset = _as_caller(frozenset({"lab-viewers"}))
    try:
        assert loop_control.start("../evil.json") == {"available": False, "reason": "forbidden_admin_required"}
    finally:
        reset()
    assert engine.requests == []


def test_a_missing_caller_under_an_http_app_is_refused_not_taken_for_stdio(engine, env):
    env.setattr(auth, "_http_app_built", True)
    assert loop_control.resume("run-1") == {"available": False, "reason": "forbidden_admin_required"}
    reset = _as_caller(auth.LOCAL_CALLER)
    try:
        assert loop_control.start("hello.json")["ok"] is True
    finally:
        reset()
    assert len(engine.requests) == 1


def test_the_middlewares_set_the_caller_for_the_request_and_reset_it():
    seen = []

    async def app(scope, receive, send):
        seen.append(auth.current_caller())
        if scope["path"] == "/boom":
            raise RuntimeError("boom")

    verifier = auth.JWTVerifier(_config(), key_resolver=lambda token: KEY.public_key())
    bearer = auth.BearerAuthMiddleware(app, verifier)
    local = auth.LocalCallerMiddleware(app)
    headers = [(b"authorization", f"Bearer {_token(groups=['/lab-admins', 'lab-viewers'])}".encode())]

    async def run():
        await bearer({"type": "http", "path": "/mcp", "method": "POST", "headers": headers}, None, None)
        assert auth.current_caller() is None
        with pytest.raises(RuntimeError):
            await bearer({"type": "http", "path": "/boom", "method": "POST", "headers": headers}, None, None)
        assert auth.current_caller() is None
        await local({"type": "http", "path": "/mcp", "method": "POST", "headers": []}, None, None)
        assert auth.current_caller() is None

    asyncio.run(run())
    assert seen == [frozenset({"lab-admins", "lab-viewers"})] * 2 + [auth.LOCAL_CALLER]


# ---------- RBAC over real OIDC HTTP ----------

async def _session_calls(base: str, token: str | None, calls: list[tuple[str, dict]]) -> list[tuple[bool, dict]]:
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    headers = {"Authorization": f"Bearer {token}"} if token else {}
    out = []
    async with httpx2.AsyncClient(headers=headers, timeout=30) as http:
        async with streamable_http_client(base + "/mcp", http_client=http) as streams:
            async with ClientSession(streams[0], streams[1]) as session:
                await session.initialize()
                for name, args in calls:
                    res = await session.call_tool(name, args)
                    is_error = res.is_error if hasattr(res, "is_error") else res.isError
                    text = "".join(c.text for c in res.content if c.type == "text")
                    out.append((is_error, json.loads(text) if not is_error else {"error": text}))
    return out


def _all_tools_calls():
    return [("loop_runs", {"limit": 1})] + [(name, SAMPLE_ARGS[name]) for name in CONTROL_TOOLS]


@pytest.fixture
def oidc_app(engine):
    app = server.build_http_app(oidc=_config(), key_resolver=lambda token: KEY.public_key())
    with _Uvicorn(app) as base:
        yield base


def test_a_viewer_reads_but_every_control_tool_is_refused_over_oidc(oidc_app, engine):
    results = asyncio.run(asyncio.wait_for(
        _session_calls(oidc_app, _token(groups=["lab-viewers"]), _all_tools_calls()), timeout=60))
    read_error, read = results[0]
    assert read_error is False and read == {"available": False, "reason": "not_configured"}
    for is_error, answer in results[1:]:
        assert is_error is False and answer == {"available": False, "reason": "forbidden_admin_required"}
    assert engine.requests == []


def test_an_admin_runs_all_four_control_tools_over_oidc(oidc_app, engine):
    results = asyncio.run(asyncio.wait_for(
        _session_calls(oidc_app, _token(groups=["/lab-admins"]), _all_tools_calls()), timeout=60))
    assert results[0][0] is False
    answers = [answer for _, answer in results[1:]]
    assert all(a["available"] is True and a["ok"] is True and a["status"] == 202 for a in answers), answers
    assert [r["path"] for r in engine.requests] == ["/runs", "/runs/run-1/steer", "/runs/run-1/answer",
                                                    "/runs/run-1/resume"]
    assert all(r["headers"]["Authorization"] == f"Bearer {LOOP_TOKEN}" for r in engine.requests)


def test_an_admin_with_a_bad_argument_gets_a_tool_error_and_no_call(oidc_app, engine):
    results = asyncio.run(asyncio.wait_for(_session_calls(
        oidc_app, _token(groups=["lab-admins"]),
        [("loop_start", {"graph": "../evil.json"}), ("loop_approve", {"run_id": "run-1", "answer": "maybe"}),
         ("loop_start", {"graph": "hello.json", "changed_files": ["../secret"]}),
         ("loop_start", {"graph": "hello.json", "changed_files": ["/etc/passwd"]}),
         ("loop_start", {"graph": "hello.json", "changed_files": "hosts/x.yaml"})]),
        timeout=60))
    assert len(results) == 5 and all(is_error for is_error, _ in results)
    assert not any(LOOP_TOKEN in a["error"] or engine.url in a["error"] for _, a in results)
    assert engine.requests == []


def test_an_admin_forwards_changed_files_over_oidc(oidc_app, engine):
    results = asyncio.run(asyncio.wait_for(_session_calls(
        oidc_app, _token(groups=["lab-admins"]),
        [("loop_start", {"graph": "hello.json", "run_id": "run-cf", "changed_files": ["hosts/x.yaml"]})]), timeout=60))
    assert results[0][0] is False and results[0][1]["status"] == 202
    assert [r["body"] for r in engine.requests] == [
        {"graph": "hello.json", "dry_run": True, "run_id": "run-cf", "changed_files": ["hosts/x.yaml"]}]


def test_the_unauthenticated_loopback_app_runs_control_tools_once_configured(engine):
    with _Uvicorn(server.build_http_app()) as base:
        results = asyncio.run(asyncio.wait_for(_session_calls(base, None, [("loop_start", SAMPLE_ARGS["loop_start"])]),
                                               timeout=60))
    assert results[0][1]["ok"] is True and len(engine.requests) == 1


# ---------- the smoke client stays read-only ----------

def test_smoke_passes_in_loop_control_mode_and_calls_no_control_tool(oidc_app, engine, env, capsys):
    from hub_mcp import smoke

    assert {*CONTROL_TOOLS, "loop_graphs"} <= smoke.EXPECTED_TOOLS and len(smoke.EXPECTED_TOOLS) == 14
    env.setenv("HUB_MCP_TOKEN", _token(groups=["lab-admins"]))
    code = smoke.main(["--url", oidc_app, "--no-expect-oidc", "--token-env", "HUB_MCP_TOKEN", "--json"])
    receipt = json.loads(capsys.readouterr().out)
    steps = {s["step"]: s for s in receipt["steps"]}
    assert code == 0 and receipt["verdict"] == "PASS"
    assert steps["healthz"]["detail"] == "ok, read+loop-control" and steps["tools_list"]["detail"] == "14 tools"
    assert engine.requests == []


# ---------- loop_graphs (spec 0026): read-only, any signed-in caller ----------

def test_loop_graphs_unconfigured_answers_not_configured_and_makes_no_call(no_network):
    assert loop_control.graphs() == {"available": False, "reason": "loop_control_not_configured"}
    assert no_network == []


def test_loop_graphs_lists_all_six_graphs_with_one_get_over_loopback(engine):
    answer = loop_control.graphs()
    assert answer == {"available": True, "ok": True, "status": 200, "result": CATALOG}
    assert [g["name"] for g in answer["result"]["graphs"]] == list(GRAPH_NAMES)
    [request] = engine.requests
    assert (request["method"], request["path"], request["body"]) == ("GET", "/graphs", None)
    assert request["headers"]["Authorization"] == f"Bearer {LOOP_TOKEN}" and "Content-Type" not in request["headers"]


@pytest.mark.parametrize("groups", [{"lab-viewers"}, {"lab-admins"}, {"/lab-viewers", "ops"}])
def test_loop_graphs_admits_viewers_and_admins(engine, groups):
    reset = _as_caller(frozenset(groups))
    try:
        answer = loop_control.graphs()
    finally:
        reset()
    assert answer["ok"] is True and len(answer["result"]["graphs"]) == 6 and len(engine.requests) == 1


def test_loop_graphs_refuses_a_missing_caller_under_an_http_app(engine, env):
    env.setattr(auth, "_http_app_built", True)
    assert loop_control.graphs() == {"available": False, "reason": "forbidden_sign_in_required"}
    assert engine.requests == []


def test_loop_graphs_redacts_the_token_url_and_token_path(engine, token_file):
    engine.catalog = {"graphs_dir_configured": True, "graphs": [
        {"name": "x.json", "valid": True, "description": f"Bearer {LOOP_TOKEN} at {engine.url} from {token_file}"}]}
    answer = loop_control.graphs()
    assert answer["ok"] is True and not _leaks(answer, LOOP_TOKEN, engine.url, token_file)
    assert "[redacted]" in answer["result"]["graphs"][0]["description"]


@pytest.mark.parametrize("catalog", [{"graphs": "all"}, {"graphs_dir_configured": True}, ["a.json"]])
def test_loop_graphs_refuses_an_answer_without_a_graph_list(engine, catalog):
    engine.catalog = catalog
    assert loop_control.graphs() == {"available": False, "reason": "loop_api_bad_response"}


def test_loop_graphs_maps_a_wrong_token_and_a_redirect_to_fixed_reasons(env, token_file):
    with MockLoopEngine(token="another-token-0123456789abcdef") as mock:
        env.setenv(loop_control.URL_ENV, mock.url)
        env.setenv(loop_control.TOKEN_FILE_ENV, token_file)
        answer = loop_control.graphs()
    assert (answer["ok"], answer["reason"]) == (False, "loop_api_unauthorized")
    with MockLoopEngine(redirect_to="http://127.0.0.1:9") as mock:
        env.setenv(loop_control.URL_ENV, mock.url)
        assert loop_control.graphs() == {"available": False, "reason": "loop_api_redirect_refused"}
        assert len(mock.requests) == 1


def test_loop_graphs_over_oidc_viewers_and_admins_read_it_and_no_token_is_401(oidc_app, engine):
    for groups in (["lab-viewers"], ["/lab-admins"]):
        [(is_error, answer)] = asyncio.run(asyncio.wait_for(
            _session_calls(oidc_app, _token(groups=groups), [("loop_graphs", {})]), timeout=60))
        assert is_error is False and answer["ok"] is True
        assert [g["name"] for g in answer["result"]["graphs"]] == list(GRAPH_NAMES)
        assert not _leaks(answer, LOOP_TOKEN, engine.url)
    assert [r["path"] for r in engine.requests] == ["/graphs", "/graphs"]
    call = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/call",
                       "params": {"name": "loop_graphs", "arguments": {}}}).encode()
    status, _, _ = _http("POST", oidc_app + "/mcp", {"Content-Type": "application/json",
                                                     "Accept": "application/json, text/event-stream"}, call)
    assert status == 401 and len(engine.requests) == 2
