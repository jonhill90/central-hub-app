"""Spec 0018: RFC 9728 protected resource metadata, the WWW-Authenticate challenge, and the smoke client."""

import asyncio
import json
import os

import pytest

from hub_mcp import auth, graph, server, smoke
from test_graph_read import db  # noqa: F401  (shared SQLite graph fixture)
from test_http_auth import INIT_BODY, ISSUER, KEY, MCP_HEADERS, OTHER_KEY, _config, _http, _token, _Uvicorn
from test_hub_mcp import nb  # noqa: F401  (shared notebook fixture)

JWKS_URL = "http://sso.example.svc:8080/realms/lab/protocol/openid-connect/certs"
CA_BUNDLE = "/etc/hub-mcp/private-ca/ca.pem"


def _lower(headers):
    return {k.lower(): v for k, v in headers.items()}


@pytest.fixture
def quiet_backends(monkeypatch):
    for var in ("HUB_MCP_GRAPH_DB", "HUB_MCP_GRAPH_DSN", "HUB_MCP_PUBLIC_URL"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("HUB_MCP_C1_MODE", "disabled")


@pytest.fixture
def oidc_server(nb, quiet_backends):
    # The config names an in-cluster JWKS URL and a CA bundle path; neither may ever reach a client.
    cfg = _config(jwks_url=JWKS_URL, ca_bundle=CA_BUNDLE)
    app = server.build_http_app(oidc=cfg, key_resolver=lambda token: KEY.public_key())
    with _Uvicorn(app) as base:
        yield base


@pytest.fixture
def open_server(nb, quiet_backends):
    with _Uvicorn(server.build_http_app()) as base:
        yield base


@pytest.fixture
def graph_server(nb, quiet_backends, db):  # noqa: F811
    monkeypatch = pytest.MonkeyPatch()
    monkeypatch.setenv(graph.GRAPH_DB_ENV, str(db))  # after quiet_backends, whatever the fixture order
    try:
        with _Uvicorn(server.build_http_app()) as base:
            yield base
    finally:
        monkeypatch.undo()


# ---------- the metadata document ----------

@pytest.mark.parametrize("path", ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"])
def test_metadata_with_oidc(oidc_server, path):
    status, headers, body = _http("GET", oidc_server + path)
    assert status == 200
    assert _lower(headers)["cache-control"] == "no-store"
    assert json.loads(body) == {
        "resource": oidc_server + "/mcp",
        "authorization_servers": [ISSUER],
        "bearer_methods_supported": ["header"],
        "scopes_supported": ["openid", "profile", "email", "offline_access"],
    }


def test_metadata_leaks_no_jwks_url_or_ca_path(oidc_server):
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
        _, headers, body = _http("GET", oidc_server + path)
        text = body.decode() + json.dumps(headers)
        for leak in (JWKS_URL, "svc", "certs", CA_BUNDLE, "ca.pem", "lab-admins", "lab-viewers"):
            assert leak not in text


def test_metadata_without_oidc_is_404(open_server):
    for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
        assert _http("GET", open_server + path)[0] == 404


def test_metadata_only_answers_get(oidc_server):
    status, headers, _ = _http("POST", oidc_server + "/.well-known/oauth-protected-resource", MCP_HEADERS, b"{}")
    assert status == 405 and _lower(headers)["allow"] == "GET, HEAD"


def test_metadata_does_not_open_other_well_known_paths(oidc_server):
    # Only the two metadata paths are exempt; any other path still needs a token.
    for path in ("/.well-known/openid-configuration", "/.well-known/oauth-protected-resource/other", "/.well-known/"):
        assert _http("GET", oidc_server + path)[0] == 401


def test_metadata_exposes_configured_required_scopes_and_enforces_403_challenge(nb, quiet_backends):
    cfg = _config(required_scopes=frozenset({"hub:read", "openid"}))
    app = server.build_http_app(oidc=cfg, key_resolver=lambda _t: KEY.public_key())
    with _Uvicorn(app) as base:
        for path in ("/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"):
            status, _, body = _http("GET", base + path)
            assert status == 200
            doc = json.loads(body)
            assert doc["scopes_supported"] == ["openid", "profile", "email", "offline_access", "hub:read"]

        # Token missing hub:read gets 403 insufficient_scope pointing at resource_metadata
        meta = f'resource_metadata="{base}/.well-known/oauth-protected-resource/mcp"'
        tok_missing = _token(scope="openid profile")
        status, headers, body = _http("POST", base + "/mcp", {**MCP_HEADERS, "Authorization": f"Bearer {tok_missing}"}, INIT_BODY)
        assert status == 403 and json.loads(body) == {"error": "forbidden"}
        assert _lower(headers)["www-authenticate"] == f'Bearer realm="hub-mcp", error="insufficient_scope", {meta}'

        # Token with hub:read succeeds
        tok_ok = _token(scope="openid hub:read")
        status, _, body = _http("POST", base + "/mcp", {**MCP_HEADERS, "Authorization": f"Bearer {tok_ok}"}, INIT_BODY)
        assert status == 200 and json.loads(body)["result"]["serverInfo"]["name"] == "hub-mcp"


# ---------- the challenge ----------

def test_401_names_the_metadata_and_keeps_the_body(oidc_server):
    status, headers, body = _http("POST", oidc_server + "/mcp", MCP_HEADERS, INIT_BODY)
    assert status == 401 and json.loads(body) == {"error": "unauthorized"}
    assert _lower(headers)["www-authenticate"] == (
        f'Bearer realm="hub-mcp", resource_metadata="{oidc_server}/.well-known/oauth-protected-resource/mcp"'
    )


def test_bad_token_and_missing_group_challenges_name_the_metadata(oidc_server):
    meta = f'resource_metadata="{oidc_server}/.well-known/oauth-protected-resource/mcp"'
    status, headers, _ = _http("POST", oidc_server + "/mcp", {**MCP_HEADERS, "Authorization": f"Bearer {_token(OTHER_KEY)}"}, INIT_BODY)
    assert status == 401
    assert _lower(headers)["www-authenticate"] == f'Bearer realm="hub-mcp", error="invalid_token", {meta}'
    status, headers, _ = _http("POST", oidc_server + "/mcp", {**MCP_HEADERS, "Authorization": f"Bearer {_token(groups=['x'])}"}, INIT_BODY)
    assert status == 403
    assert _lower(headers)["www-authenticate"] == f'Bearer realm="hub-mcp", error="insufficient_scope", {meta}'


def test_forwarded_https_host_is_the_public_origin(oidc_server):
    # Behind the c1 gateway: TLS ends at the edge, which sends Host and X-Forwarded-Proto.
    h = {"Host": "mcp.example.com", "X-Forwarded-Proto": "https"}
    status, _, body = _http("GET", oidc_server + "/.well-known/oauth-protected-resource", h)
    assert status == 200 and json.loads(body)["resource"] == "https://mcp.example.com/mcp"
    _, headers, _ = _http("POST", oidc_server + "/mcp", {**MCP_HEADERS, **h}, INIT_BODY)
    assert 'resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"' in _lower(headers)["www-authenticate"]


def test_plain_http_on_a_public_host_is_refused(oidc_server):
    h = {"Host": "mcp.example.com", "X-Forwarded-Proto": "http"}
    status, _, body = _http("GET", oidc_server + "/.well-known/oauth-protected-resource", h)
    assert status == 400 and json.loads(body) == {"error": "bad host"}
    status, headers, _ = _http("POST", oidc_server + "/mcp", {**MCP_HEADERS, **h}, INIT_BODY)
    assert status == 401 and _lower(headers)["www-authenticate"] == 'Bearer realm="hub-mcp"'


def test_public_url_overrides_the_request_headers(nb, quiet_backends):
    app = server.build_http_app(
        oidc=_config(), key_resolver=lambda t: KEY.public_key(), public_url="https://mcp.example.com",
    )
    with _Uvicorn(app) as base:
        _, _, body = _http("GET", base + "/.well-known/oauth-protected-resource", {"Host": "evil.example.net"})
        assert json.loads(body)["resource"] == "https://mcp.example.com/mcp"
        _, headers, _ = _http("POST", base + "/mcp", {**MCP_HEADERS, "Host": "evil.example.net"}, INIT_BODY)
        assert "evil" not in _lower(headers)["www-authenticate"]


# ---------- Host and X-Forwarded-Proto safety (ASGI level: urllib refuses to send CR/LF) ----------

def _call(app, scope_headers, path="/.well-known/oauth-protected-resource", method="GET", scheme="http"):
    sent = []

    async def send(msg):
        sent.append(msg)

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    scope = {"type": "http", "method": method, "path": path, "scheme": scheme, "headers": scope_headers}
    asyncio.run(app(scope, receive, send))
    start = sent[0]
    return start["status"], dict(start["headers"]), b"".join(m.get("body", b"") for m in sent[1:])


@pytest.fixture
def middleware():
    async def inner(scope, receive, send):
        raise AssertionError("inner app must not be reached")

    verifier = auth.JWTVerifier(_config(), key_resolver=lambda t: KEY.public_key())
    return auth.BearerAuthMiddleware(inner, verifier, frozenset({"/healthz"}), auth.ProtectedResource(ISSUER, "/mcp"))


@pytest.mark.parametrize("headers", [
    [(b"host", b"evil.example.com\r\nSet-Cookie: x=1")],
    [(b"host", b"evil.example.com\nX: y")],
    [(b"host", b'mcp.example.com", error="x')],
    [(b"host", b"a b")],
    [(b"host", b"mcp.example.com/path")],
    [(b"host", b"user@mcp.example.com")],
    [(b"host", b"mcp.example.com:99999")],
    [(b"host", b"mcp.example.com:0")],
    [(b"host", b"mcp.example.com:")],
    [(b"host", b"-bad.example.com")],
    [(b"host", b"")],
    [],
    [(b"host", "mcp.exämple.com".encode("utf-8"))],
    [(b"host", b"mcp.example.com"), (b"x-forwarded-proto", b"javascript")],
    [(b"host", b"mcp.example.com"), (b"x-forwarded-proto", b"https, http")],
    [(b"host", b"mcp.example.com"), (b"x-forwarded-proto", b"https\r\nX: y")],
    [(b"host", b"mcp.example.com")],  # plain http, not loopback
    [(b"host", b"192.0.2.7:8080")],  # plain http, not loopback
    [(b"host", b"[::::]")],  # brackets around something that is not an IPv6 address
    [(b"host", b"[1.2.3.4]:8080")],
    [(b"host", b"[abc:]")],
    [(b"host", b"mcp.example.com"), (b"x-forwarded-proto", b" https ")],
    [(b"host", b" mcp.example.com"), (b"x-forwarded-proto", b"https")],
])
def test_bad_host_or_proto_gives_no_origin(middleware, headers):
    status, out, body = _call(middleware, headers)
    assert status == 400 and json.loads(body) == {"error": "bad host"}
    status, out, body = _call(middleware, headers, path="/mcp", method="POST")
    assert status == 401 and out[b"www-authenticate"] == b'Bearer realm="hub-mcp"'
    assert json.loads(body) == {"error": "unauthorized"}


@pytest.mark.parametrize("headers,scheme,origin", [
    ([(b"host", b"mcp.example.com"), (b"x-forwarded-proto", b"https")], "http", "https://mcp.example.com"),
    ([(b"host", b"MCP.Example.com:8443")], "https", "https://mcp.example.com:8443"),
    ([(b"host", b"127.0.0.1:8080")], "http", "http://127.0.0.1:8080"),
    ([(b"host", b"localhost:8080")], "http", "http://localhost:8080"),
    ([(b"host", b"[::1]:8080")], "http", "http://[::1]:8080"),
])
def test_good_host_gives_origin(middleware, headers, scheme, origin):
    status, out, body = _call(middleware, headers, scheme=scheme)
    assert status == 200 and json.loads(body)["resource"] == origin + "/mcp"
    _, out, _ = _call(middleware, headers, path="/mcp", method="POST", scheme=scheme)
    assert out[b"www-authenticate"].decode() == (
        f'Bearer realm="hub-mcp", resource_metadata="{origin}/.well-known/oauth-protected-resource/mcp"'
    )


@pytest.mark.parametrize("value", [
    "http://mcp.example.com", "https://mcp.example.com/mcp", "https://user@mcp.example.com",
    "https://mcp.example.com?x=1", "https://mcp.example.com#x", "mcp.example.com", "ftp://mcp.example.com",
    "https://mcp.example.com\r\nX: y", "https://", "https://mcp.example.com:99999",
    "https://[::::]", "https://[1.2.3.4]", "https://mcp.example.com\r\n", " https://mcp.example.com",
])
def test_public_url_refuses_anything_but_an_origin(value):
    with pytest.raises(auth.StartupError):
        auth.load_public_url({"HUB_MCP_PUBLIC_URL": value})


@pytest.mark.parametrize("value,origin", [
    ("", None),
    ("https://mcp.example.com", "https://mcp.example.com"),
    ("https://MCP.example.com/", "https://mcp.example.com"),
    ("http://127.0.0.1:8080", "http://127.0.0.1:8080"),
])
def test_public_url_accepts_an_origin(value, origin):
    assert auth.load_public_url({"HUB_MCP_PUBLIC_URL": value}) == origin


@pytest.mark.parametrize("path", ["/.well-known/oauth-protected-resource", "/.well-known/x"])
def test_build_http_app_refuses_a_well_known_path(path):
    with pytest.raises(auth.StartupError):
        server.build_http_app(path=path)


def test_main_refuses_a_bad_public_url(monkeypatch, capsys):
    import uvicorn

    monkeypatch.setenv("HUB_MCP_OIDC_ISSUER", ISSUER)
    monkeypatch.setenv("HUB_MCP_OIDC_AUDIENCE", "hub-mcp")
    monkeypatch.setenv("HUB_MCP_PUBLIC_URL", "http://mcp.example.com")
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: pytest.fail("server must not start"))
    with pytest.raises(SystemExit) as exc:
        server.main(["--transport", "streamable-http", "--host", "0.0.0.0"])
    assert exc.value.code == 2 and "HUB_MCP_PUBLIC_URL" in capsys.readouterr().err


# ---------- the smoke client, end to end over loopback ----------

def _smoke(capsys, *argv):
    code = smoke.main(list(argv))
    return code, capsys.readouterr().out


def _receipt(out):
    data = json.loads(out)
    return data["verdict"], {s["step"]: s["result"] for s in data["steps"]}


ALL_STEPS = ("healthz", "oauth_metadata", "mcp_refuses_unauth", "initialize", "tools_list", "hub_orient", "graph_stats")


def test_smoke_passes_against_oidc_server_with_a_token(oidc_server, monkeypatch, capsys):
    tok = _token()
    monkeypatch.setenv("HUB_MCP_TOKEN", tok)
    code, out = _smoke(capsys, "--url", oidc_server, "--expect-oidc", "--token-env", "HUB_MCP_TOKEN", "--json")
    assert code == 0
    assert _receipt(out) == ("PASS", {s: "PASS" for s in ALL_STEPS})
    assert tok not in out and tok.split(".")[2] not in out
    steps = {s["step"]: s["detail"] for s in json.loads(out)["steps"]}
    assert steps["hub_orient"].startswith("hub-orient/v1")
    assert steps["graph_stats"].startswith("available false")


def test_smoke_table_receipt(oidc_server, monkeypatch, capsys):
    monkeypatch.setenv("HUB_MCP_TOKEN", _token())
    code, out = _smoke(capsys, "--url", oidc_server + "/mcp", "--expect-oidc", "--token-env", "HUB_MCP_TOKEN")
    assert code == 0
    lines = out.strip().splitlines()
    assert lines[0] == f"hub-mcp smoke: {oidc_server}/mcp" and lines[-1] == "verdict: PASS"
    assert [ln.split()[0] for ln in lines[1:-1]] == ["PASS"] * len(ALL_STEPS)


def test_smoke_without_a_token_checks_only_the_door(oidc_server, capsys):
    code, out = _smoke(capsys, "--url", oidc_server, "--expect-oidc", "--json")
    assert code == 0
    _, steps = _receipt(out)
    assert [steps[s] for s in ALL_STEPS] == ["PASS", "PASS", "PASS", "SKIP", "SKIP", "SKIP", "SKIP"]


@pytest.mark.parametrize("make,why", [
    (lambda: _token(OTHER_KEY), "HTTP 401"),
    (lambda: _token(exp_in=-3600), "HTTP 401"),
    (lambda: _token(groups=["lab-guests"]), "HTTP 403"),
    (lambda: "not.a.jwt", "HTTP 401"),
])
def test_smoke_fails_on_a_bad_token(oidc_server, monkeypatch, capsys, make, why):
    tok = make()
    monkeypatch.setenv("HUB_MCP_TOKEN", tok)
    code, out = _smoke(capsys, "--url", oidc_server, "--expect-oidc", "--token-env", "HUB_MCP_TOKEN", "--json")
    assert code == 1
    data = json.loads(out)
    assert data["verdict"] == "FAIL"
    steps = {s["step"]: s for s in data["steps"]}
    assert steps["initialize"]["result"] == "FAIL" and why in steps["initialize"]["detail"]
    assert all(steps[s]["result"] == "FAIL" for s in ("tools_list", "hub_orient", "graph_stats"))
    assert all(steps[s]["result"] == "PASS" for s in ("healthz", "oauth_metadata", "mcp_refuses_unauth"))
    assert tok not in out


def test_smoke_passes_against_unauth_loopback(open_server, capsys):
    code, out = _smoke(capsys, "--url", open_server, "--allow-unauth", "--json")
    assert code == 0
    _, steps = _receipt(out)
    assert [steps[s] for s in ALL_STEPS] == ["PASS", "SKIP", "SKIP", "PASS", "PASS", "PASS", "PASS"]


def test_smoke_passes_graph_stats_against_a_configured_graph(graph_server, capsys):
    # graph_stats with available: true: the smoke client must accept the keys graph.stats() really returns.
    assert smoke.STATS_KEYS <= set(graph.stats())
    code, out = _smoke(capsys, "--url", graph_server, "--allow-unauth", "--json")
    assert code == 0
    _, steps = _receipt(out)
    assert [steps[s] for s in ALL_STEPS] == ["PASS", "SKIP", "SKIP", "PASS", "PASS", "PASS", "PASS"]
    details = {s["step"]: s["detail"] for s in json.loads(out)["steps"]}
    assert details["graph_stats"] == "6 facts, 5 active"


def test_smoke_expecting_oidc_fails_on_an_open_server(open_server, capsys):
    # A server that answers /mcp without a token is not fail-closed: the smoke check must say so.
    code, out = _smoke(capsys, "--url", open_server, "--expect-oidc", "--json")
    assert code == 1
    _, steps = _receipt(out)
    assert steps["oauth_metadata"] == "FAIL" and steps["mcp_refuses_unauth"] == "FAIL"


def test_smoke_reports_a_dead_server(capsys):
    from test_http_auth import _free_port

    code, out = _smoke(capsys, "--url", f"http://127.0.0.1:{_free_port()}", "--json")
    assert code == 1 and _receipt(out)[1]["healthz"] == "FAIL"


@pytest.mark.parametrize("argv", [
    ["--url", "http://mcp.example.com"],  # plain http off loopback
    ["--url", "https://user:pw@mcp.example.com"],
    ["--url", "https://mcp.example.com?x=1"],
    ["--url", "ftp://mcp.example.com"],
    ["--url", "https://mcp.example.com", "--allow-unauth"],  # unauth only on loopback
    ["--url", "http://127.0.0.1:1", "--allow-unauth", "--token-env", "HUB_MCP_SMOKE_SET"],
    ["--url", "https://mcp.example.com", "--token-env", "HUB_MCP_SMOKE_UNSET"],
    ["--url", "https://mcp.example.com", "--token", "abc"],  # no way to pass a raw token
    ["--url", "https://mcp.example.com", "--ca-bundle", "/nonexistent/ca.pem"],
    ["--url", "https://mcp.example.com", "--path", "mcp"],
    [],
])
def test_smoke_usage_errors_exit_2(monkeypatch, capsys, argv):
    monkeypatch.delenv("HUB_MCP_SMOKE_UNSET", raising=False)
    monkeypatch.setenv("HUB_MCP_SMOKE_SET", "x")
    with pytest.raises(SystemExit) as exc:
        smoke.main(argv)
    assert exc.value.code == 2
    assert "abc" not in capsys.readouterr().out


def test_smoke_expect_oidc_defaults_on_for_https_only():
    assert smoke.parse_args(["--url", "https://mcp.example.com"]).expect_oidc is True
    assert smoke.parse_args(["--url", "http://127.0.0.1:8080"]).expect_oidc is False
    args = smoke.parse_args(["--url", "https://mcp.example.com/custom"])
    assert (args.origin, args.mcp_path) == ("https://mcp.example.com", "/custom")


def test_smoke_reads_sse_replies():
    raw = b'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n'
    assert smoke._jsonrpc_reply("text/event-stream", raw, 7)["result"] == {"ok": True}
    with pytest.raises(smoke.CheckFailed):
        smoke._jsonrpc_reply("text/event-stream", raw, 8)


def test_smoke_uses_only_the_standard_library():
    import subprocess
    import sys

    # In a fresh interpreter, importing smoke loads no third-party package, and its copied values equal auth's.
    code = (
        "import sys, hub_mcp.smoke; "
        "bad = sorted(m for m in sys.modules if m.split('.')[0] in {'jwt', 'anyio', 'starlette', 'uvicorn', 'mcp', "
        "'httpx', 'httpx2', 'cryptography', 'psycopg', 'pydantic'}); print(bad)"
    )
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60, check=True).stdout
    assert out.strip() == "[]"
    assert smoke.LOOPBACK_HOSTS == auth.LOOPBACK_HOSTS and smoke.METADATA_PATH == auth.METADATA_PATH


def test_smoke_module_runs_as_a_script(oidc_server):
    import subprocess
    import sys

    env = {k: v for k, v in os.environ.items() if not k.startswith("HUB_MCP_")}
    env["HUB_MCP_TOKEN"] = _token()
    proc = subprocess.run(
        [sys.executable, "-m", "hub_mcp.smoke", "--url", oidc_server, "--expect-oidc", "--token-env", "HUB_MCP_TOKEN"],
        capture_output=True, text=True, env=env, timeout=60,
    )
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert proc.stdout.strip().endswith("verdict: PASS") and env["HUB_MCP_TOKEN"] not in proc.stdout + proc.stderr
