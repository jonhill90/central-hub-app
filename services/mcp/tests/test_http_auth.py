import asyncio
import json
import socket
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

import httpx2
import jwt
import pytest
import uvicorn
from cryptography.hazmat.primitives.asymmetric import rsa

from hub_mcp import auth, c1, remote, server
from test_hub_mcp import nb  # noqa: F401  (shared notebook fixture)

ISSUER = "https://sso.example.com/realms/lab"
AUDIENCE = "hub-mcp"


def _rsa_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


KEY = _rsa_key()
OTHER_KEY = _rsa_key()


def _token(key=KEY, *, iss=ISSUER, aud=AUDIENCE, azp=None, groups=("lab-viewers",), exp_in=300, alg="RS256"):
    now = int(time.time())
    claims = {"sub": "user-1", "iss": iss, "iat": now, "exp": now + exp_in, "groups": list(groups)}
    if aud is not None:
        claims["aud"] = aud
    if azp is not None:
        claims["azp"] = azp
    return jwt.encode(claims, key, algorithm=alg, headers={"kid": "k1"})


def _config(**kw):
    base = dict(
        issuer=ISSUER, audience=AUDIENCE, allowed_groups=frozenset({"lab-admins", "lab-viewers"}),
        jwks_url=f"{ISSUER}/protocol/openid-connect/certs",
    )
    base.update(kw)
    return auth.OIDCConfig(**base)


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class _Uvicorn:
    def __init__(self, app):
        self.port = _free_port()
        self.server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=self.port, log_level="warning"))
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    def __enter__(self):
        self.thread.start()
        deadline = time.time() + 15
        while not self.server.started:
            if time.time() > deadline or not self.thread.is_alive():
                raise RuntimeError("uvicorn did not start")
            time.sleep(0.02)
        return f"http://127.0.0.1:{self.port}"

    def __exit__(self, *exc):
        self.server.should_exit = True
        self.thread.join(timeout=10)


def _http(method, url, headers=None, body=None):
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, dict(exc.headers), exc.read()


INIT_BODY = json.dumps({
    "jsonrpc": "2.0", "id": 1, "method": "initialize",
    "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "0"}},
}).encode()
MCP_HEADERS = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}


# ---------- fail-closed startup ----------

def test_startup_refuses_http_without_oidc_or_flag():
    with pytest.raises(auth.StartupError):
        auth.resolve_auth("streamable-http", "127.0.0.1", False, env={})


@pytest.mark.parametrize("host", ["0.0.0.0", "::", "192.0.2.31", "hub-mcp.example.com"])
def test_startup_refuses_insecure_flag_off_loopback(host):
    with pytest.raises(auth.StartupError):
        auth.resolve_auth("streamable-http", host, True, env={})


@pytest.mark.parametrize("host", ["127.0.0.1", "localhost", "::1"])
def test_startup_allows_insecure_flag_on_loopback(host):
    assert auth.resolve_auth("streamable-http", host, True, env={}) is None


def test_startup_stdio_needs_no_auth():
    assert auth.resolve_auth("stdio", "0.0.0.0", False, env={}) is None


@pytest.mark.parametrize("env", [
    {"HUB_MCP_OIDC_ISSUER": ISSUER},
    {"HUB_MCP_OIDC_AUDIENCE": AUDIENCE},
    {"HUB_MCP_OIDC_JWKS_URL": "https://x/certs"},
    {"HUB_MCP_OIDC_ISSUER": "http://sso.example.com/realms/lab", "HUB_MCP_OIDC_AUDIENCE": AUDIENCE},
    # Plain http only for the JWKS of an in-cluster Service, never for the issuer or another host.
    {"HUB_MCP_OIDC_ISSUER": "http://sso-service.identity.svc:8080/realms/lab", "HUB_MCP_OIDC_AUDIENCE": AUDIENCE},
    {"HUB_MCP_OIDC_ISSUER": ISSUER, "HUB_MCP_OIDC_AUDIENCE": AUDIENCE, "HUB_MCP_OIDC_JWKS_URL": "http://sso.example.com/certs"},
    {"HUB_MCP_OIDC_ISSUER": ISSUER, "HUB_MCP_OIDC_AUDIENCE": AUDIENCE, "HUB_MCP_OIDC_JWKS_URL": "http://evil.svc.example.com/certs"},
    {"HUB_MCP_OIDC_ISSUER": ISSUER, "HUB_MCP_OIDC_AUDIENCE": AUDIENCE, "HUB_MCP_ALLOWED_GROUPS": " , "},
    {"HUB_MCP_OIDC_ISSUER": ISSUER, "HUB_MCP_OIDC_AUDIENCE": AUDIENCE, "HUB_MCP_OIDC_CA_BUNDLE": "/nonexistent/ca.pem"},
])
def test_startup_refuses_partial_or_insecure_oidc(env):
    with pytest.raises(auth.StartupError):
        auth.resolve_auth("streamable-http", "0.0.0.0", True, env=env)


def test_startup_oidc_config_defaults():
    cfg = auth.resolve_auth(
        "streamable-http", "0.0.0.0", False,
        env={"HUB_MCP_OIDC_ISSUER": ISSUER + "/", "HUB_MCP_OIDC_AUDIENCE": AUDIENCE},
    )
    assert cfg.issuer == ISSUER
    assert cfg.jwks_url == f"{ISSUER}/protocol/openid-connect/certs"
    assert cfg.allowed_groups == {"lab-admins", "lab-viewers"}


@pytest.mark.parametrize("jwks", [
    "http://sso-service.identity.svc:8080/realms/lab/protocol/openid-connect/certs",
    "http://sso-service.identity.svc.cluster.local:8080/realms/lab/protocol/openid-connect/certs",
])
def test_startup_allows_in_cluster_http_jwks(jwks):
    cfg = auth.resolve_auth(
        "streamable-http", "0.0.0.0", False,
        env={"HUB_MCP_OIDC_ISSUER": ISSUER, "HUB_MCP_OIDC_AUDIENCE": AUDIENCE, "HUB_MCP_OIDC_JWKS_URL": jwks},
    )
    assert cfg.jwks_url == jwks and cfg.issuer == ISSUER


def test_main_exits_nonzero_on_public_bind_without_oidc(monkeypatch, capsys):
    for var in ("HUB_MCP_OIDC_ISSUER", "HUB_MCP_OIDC_AUDIENCE", "HUB_MCP_OIDC_JWKS_URL"):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(uvicorn, "run", lambda *a, **k: pytest.fail("server must not start"))
    with pytest.raises(SystemExit) as exc:
        server.main(["--transport", "streamable-http", "--host", "0.0.0.0", "--allow-insecure-local"])
    assert exc.value.code == 2
    with pytest.raises(SystemExit):
        server.main(["--transport", "streamable-http"])
    assert "refusing to start" in capsys.readouterr().err


def test_cli_defaults_to_stdio(monkeypatch):
    monkeypatch.delenv("HUB_MCP_TRANSPORT", raising=False)
    args = server.parse_args([])
    assert (args.transport, args.host, args.port, args.path) == ("stdio", "127.0.0.1", 8080, "/mcp")
    assert args.allow_insecure_local is False
    monkeypatch.setenv("HUB_MCP_TRANSPORT", "streamable-http")
    assert server.parse_args([]).transport == "streamable-http"


# ---------- JWT verification (unit) ----------

@pytest.fixture
def verifier():
    return auth.JWTVerifier(_config(), key_resolver=lambda token: KEY.public_key())


def test_verify_valid_token(verifier):
    assert verifier.verify(_token())["sub"] == "user-1"


def test_verify_accepts_azp_and_keycloak_group_paths(verifier):
    assert verifier.verify(_token(aud="account", azp=AUDIENCE, groups=["/lab-admins"]))["sub"] == "user-1"


@pytest.mark.parametrize("kw,status", [
    ({"exp_in": -3600}, 401),
    ({"iss": "https://evil.invalid/realms/lab"}, 401),
    ({"key": OTHER_KEY}, 401),
    ({"aud": "other-client"}, 401),
    ({"aud": None}, 401),
    ({"groups": ["lab-guests"]}, 403),
    ({"groups": []}, 403),
])
def test_verify_rejections(verifier, kw, status):
    with pytest.raises(auth.AuthError) as exc:
        verifier.verify(_token(**kw))
    assert exc.value.status == status


def test_verify_rejects_hs256_and_none(verifier):
    hs = jwt.encode({"iss": ISSUER, "aud": AUDIENCE, "exp": time.time() + 60, "groups": ["lab-admins"]}, "s" * 32, algorithm="HS256")
    none = jwt.encode({"iss": ISSUER, "aud": AUDIENCE, "exp": time.time() + 60, "groups": ["lab-admins"]}, None, algorithm="none")
    for tok in (hs, none, "garbage", ""):
        with pytest.raises(auth.AuthError) as exc:
            verifier.verify(tok)
        assert exc.value.status == 401


def test_verify_via_real_jwks_endpoint():
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(KEY.public_key()))
    jwk.update({"kid": "k1", "use": "sig", "alg": "RS256"})
    body = json.dumps({"keys": [jwk]}).encode()

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    httpd = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        cfg = _config(jwks_url=f"http://127.0.0.1:{httpd.server_address[1]}/certs")
        v = auth.JWTVerifier(cfg)
        assert v.verify(_token())["sub"] == "user-1"
        with pytest.raises(auth.AuthError) as exc:
            v.verify(_token(OTHER_KEY))
        assert exc.value.status == 401
    finally:
        httpd.shutdown()


@pytest.mark.parametrize("code", [301, 302, 307, 308])
def test_jwks_redirect_is_not_followed(code):
    # The JWKS endpoint answers with a redirect to another origin that serves valid keys: the client
    # must not follow it, so the token is rejected (fail closed) and the target is never contacted.
    jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(KEY.public_key()))
    jwk.update({"kid": "k1", "use": "sig", "alg": "RS256"})
    body = json.dumps({"keys": [jwk]}).encode()
    hits = []

    class Target(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    target = HTTPServer(("127.0.0.1", 0), Target)
    location = f"http://127.0.0.1:{target.server_address[1]}/certs"

    class Redirect(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(code)
            self.send_header("Location", location)
            self.end_headers()

        def log_message(self, *a):
            pass

    jwks = HTTPServer(("127.0.0.1", 0), Redirect)
    for s in (target, jwks):
        threading.Thread(target=s.serve_forever, daemon=True).start()
    try:
        client = auth._NoRedirectJWKClient(f"http://127.0.0.1:{jwks.server_address[1]}/certs", timeout=5)
        with pytest.raises(jwt.PyJWKClientConnectionError, match=f"HTTP {code}"):
            client.fetch_data()
        v = auth.JWTVerifier(_config(jwks_url=f"http://127.0.0.1:{jwks.server_address[1]}/certs"))
        with pytest.raises(auth.AuthError) as exc:
            v.verify(_token())
        assert exc.value.status == 401
        assert hits == []
    finally:
        target.shutdown()
        jwks.shutdown()


def test_jwks_response_size_is_bounded(monkeypatch):
    big = b'{"keys": [], "pad": "' + b"x" * (auth.JWKS_MAX_BYTES + 10) + b'"}'

    class Big(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(big)

        def log_message(self, *a):
            pass

    httpd = HTTPServer(("127.0.0.1", 0), Big)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        client = auth._NoRedirectJWKClient(f"http://127.0.0.1:{httpd.server_address[1]}/certs", timeout=5)
        with pytest.raises(jwt.PyJWKClientConnectionError, match="too large"):
            client.fetch_data()
    finally:
        httpd.shutdown()


# ---------- HTTP middleware over a live uvicorn loopback server ----------

@pytest.fixture
def oidc_server(nb):
    app = server.build_http_app(oidc=_config(), key_resolver=lambda token: KEY.public_key())
    with _Uvicorn(app) as base:
        yield base


def test_healthz_without_auth(oidc_server):
    status, _, body = _http("GET", oidc_server + "/healthz")
    assert status == 200
    assert json.loads(body) == {"status": "ok", "mode": "read-only"}


def test_missing_header_401(oidc_server):
    status, headers, body = _http("POST", oidc_server + "/mcp", MCP_HEADERS, INIT_BODY)
    assert status == 401
    assert {k.lower(): v for k, v in headers.items()}["www-authenticate"].startswith("Bearer")


@pytest.mark.parametrize("make", [
    lambda: _token(exp_in=-3600),
    lambda: _token(iss="https://evil.invalid/realms/lab"),
    lambda: _token(OTHER_KEY),
    lambda: "not.a.jwt",
])
def test_bad_token_401_without_echo(oidc_server, make):
    tok = make()
    status, headers, body = _http("POST", oidc_server + "/mcp", {**MCP_HEADERS, "Authorization": f"Bearer {tok}"}, INIT_BODY)
    assert status == 401
    assert "invalid_token" in {k.lower(): v for k, v in headers.items()}["www-authenticate"]
    assert tok.encode() not in body and tok not in json.dumps(headers)


def test_missing_group_403(oidc_server):
    tok = _token(groups=["lab-guests"])
    status, _, body = _http("POST", oidc_server + "/mcp", {**MCP_HEADERS, "Authorization": f"Bearer {tok}"}, INIT_BODY)
    assert status == 403
    assert tok.encode() not in body


def test_valid_token_200(oidc_server):
    tok = _token(groups=["lab-admins"])
    status, _, body = _http("POST", oidc_server + "/mcp", {**MCP_HEADERS, "Authorization": f"Bearer {tok}"}, INIT_BODY)
    assert status == 200
    assert json.loads(body)["result"]["serverInfo"]["name"] == "hub-mcp"


def _attr(obj, *names):
    for n in names:
        if hasattr(obj, n):
            return getattr(obj, n)
    raise AttributeError(names)


def test_live_streamable_http_mcp_session(oidc_server):
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    async def run():
        headers = {"Authorization": f"Bearer {_token()}"}
        async with httpx2.AsyncClient(headers=headers, timeout=30) as http:
            async with streamable_http_client(oidc_server + "/mcp", http_client=http) as streams:
                async with ClientSession(streams[0], streams[1]) as session:
                    init = await session.initialize()
                    assert _attr(init, "server_info", "serverInfo").name == "hub-mcp"
                    tools = {t.name for t in (await session.list_tools()).tools}
                    assert tools == {"hub_orient", "notebook_search", "notebook_read", "c1_read", "github_read", "graph_query", "graph_stats",
                             "loop_runs", "loop_run_detail", "loop_graphs", "loop_start", "loop_steer", "loop_approve", "loop_resume",
                             "work_list", "work_get", "work_create", "work_claim", "work_update", "work_handoff",
                             "work_release", "work_comment",
                             "ontology_read", "facts_neighbors", "facts_path", "facts_blast_radius", "facts_contradictions",
                             "rag_search", "facts_assert", "chat_list_threads", "chat_read_thread", "chat_send",
                             "approval_list", "approval_decide", "gateway_policy_status",  # spec 0078
                             "gateway_list_tools", "gateway_invoke",  # spec 0080
                             "hub_capability_list", "hub_capability_query"}  # ASK-25
                    res = await session.call_tool("notebook_search", {"query": "zebra", "limit": 25})
                    assert not _attr(res, "is_error", "isError")
                    text = "".join(c.text for c in res.content if c.type == "text")
                    assert "04-resources/04r-repos/repo1.md" in text
                    assert "frozen" not in text

    asyncio.run(asyncio.wait_for(run(), timeout=60))


def test_insecure_local_app_serves_without_auth(nb):
    with _Uvicorn(server.build_http_app()) as base:
        status, _, body = _http("POST", base + "/mcp", MCP_HEADERS, INIT_BODY)
        assert status == 200
        assert _http("GET", base + "/healthz")[0] == 200


def test_build_http_app_rejects_healthz_path():
    with pytest.raises(auth.StartupError):
        server.build_http_app(path="/healthz")


# ---------- c1 modes ----------

def test_c1_disabled_mode(monkeypatch, fake_run):
    monkeypatch.setenv("HUB_MCP_C1_MODE", "disabled")
    out = c1.c1_read("get", "pods")
    assert out["disabled"] is True and "disabled" in out["message"]
    assert fake_run == []


def test_c1_default_mode_is_jumpbox(monkeypatch, fake_run):
    monkeypatch.delenv("HUB_MCP_C1_MODE", raising=False)
    c1.c1_read("get", "pods", "default")
    assert fake_run[0][0][0] == "ssh"


def test_c1_unknown_mode_does_not_raise(monkeypatch, fake_run):
    monkeypatch.setenv("HUB_MCP_C1_MODE", "bogus")
    assert c1.c1_read("get", "pods")["disabled"] is True
    assert fake_run == []


@pytest.fixture
def incluster(monkeypatch):
    calls = []
    monkeypatch.setenv("HUB_MCP_C1_MODE", "incluster")

    def api_get(path):
        calls.append(path)
        return {"exit_code": 0, "data": {"items": [{
            "metadata": {"name": "web", "namespace": "default", "annotations": {"x": "SENSITIVE"}},
            "spec": {"containers": [{"env": [{"name": "T", "value": "SENSITIVE"}]}], "nodeName": "n1"},
            "status": {"phase": "Running", "conditions": [{"type": "Ready", "status": "True"}]},
        }]}}

    monkeypatch.setattr(c1, "_api_get", api_get)
    return calls


@pytest.mark.parametrize("res", [
    "secret", "secrets", "Secrets", "secrets/foo", "secrets.v1", "configmaps", "configmap", "cm",
    "tokenreviews", "subjectaccessreviews", "selfsubjectaccessreviews", "serviceaccounts", "sa",
    "clusterroles", "roles", "pods/exec", "pods/log", "nodes/proxy", "../secrets",
])
def test_incluster_rejects_sensitive_resources(incluster, res):
    with pytest.raises(ValueError):
        c1.c1_read("get", res, "default")
    assert incluster == []


@pytest.mark.parametrize("verb", ["describe", "top", "list", "watch", "delete", "create", "patch", "GET"])
def test_incluster_rejects_non_get_verbs(incluster, verb):
    with pytest.raises(ValueError):
        c1.c1_read(verb, "pods")
    assert incluster == []


@pytest.mark.parametrize("field,bad", [
    ("namespace", "../kube-system"), ("namespace", "Default"), ("namespace", "a/b"),
    ("name", "../secrets/x"), ("name", "a/b"), ("name", "a..b"), ("name", "x?watch=1"),
])
def test_incluster_rejects_path_injection(incluster, field, bad):
    args = {"verb": "get", "resource": "pods", "namespace": "default", "name": "web"}
    args[field] = bad
    with pytest.raises(ValueError):
        c1.c1_read(**args)
    assert incluster == []


def test_incluster_paths_and_summary(incluster):
    out = c1.c1_read("get", "po", "default")
    assert incluster[-1] == "/api/v1/namespaces/default/pods"
    assert out["items"] == [{"name": "web", "created": "", "namespace": "default", "phase": "Running",
                             "conditions": {"Ready": "True"}, "nodeName": "n1"}]
    assert "SENSITIVE" not in json.dumps(out)
    c1.c1_read("get", "deploy")
    assert incluster[-1] == "/apis/apps/v1/deployments"
    c1.c1_read("get", "nodes", "default")
    assert incluster[-1] == "/api/v1/nodes"
    c1.c1_read("get", "httproutes", "all")
    assert incluster[-1] == "/apis/gateway.networking.k8s.io/v1/httproutes"
    c1.c1_read("get", "es", "central-hub-app")
    assert incluster[-1] == "/apis/external-secrets.io/v1/namespaces/central-hub-app/externalsecrets"
    c1.c1_read("get", "applications", "argocd", "root")
    assert incluster[-1] == "/apis/argoproj.io/v1alpha1/namespaces/argocd/applications/root"


def test_incluster_unnamed_get_is_k8s_list_named_is_get(incluster):
    assert c1.c1_read("get", "pods", "default")["k8s_verb"] == "list"
    assert c1.c1_read("get", "pods", "default", "web")["k8s_verb"] == "get"
    assert incluster[-1] == "/api/v1/namespaces/default/pods/web"


def test_clusterrole_rules_are_get_list_only_on_safe_kinds():
    rules = c1.clusterrole_rules()
    resources = {r for rule in rules for r in rule["resources"]}
    assert all(rule["verbs"] == ["get", "list"] for rule in rules)
    assert resources == {plural for _, plural, _ in c1.INCLUSTER_RESOURCES.values()}
    assert not resources & {"secrets", "configmaps", "serviceaccounts", "tokenreviews", "subjectaccessreviews"}
    assert {r["apiGroups"][0] for r in rules} == {
        "", "apps", "batch", "networking.k8s.io", "storage.k8s.io", "gateway.networking.k8s.io",
        "external-secrets.io", "argoproj.io",
    }


def test_application_summary_keeps_health_and_sync_only():
    out = c1._summarize({
        "kind": "Application", "metadata": {"name": "root", "namespace": "argocd"},
        "spec": {"source": {"repoURL": "SENSITIVE"}},
        "status": {"health": {"status": "Healthy"}, "sync": {"status": "Synced", "revision": "abc"}},
    })
    assert out == {"name": "root", "created": "", "namespace": "argocd", "health": "Healthy", "sync": "Synced"}


def test_incluster_without_serviceaccount_returns_error(monkeypatch):
    monkeypatch.setenv("HUB_MCP_C1_MODE", "incluster")
    monkeypatch.delenv("KUBERNETES_SERVICE_HOST", raising=False)
    out = c1.c1_read("get", "pods", "default")
    assert out["exit_code"] is None and "not available" in out["stderr"]


@pytest.fixture
def fake_run(monkeypatch):
    calls = []

    class P:
        returncode = 0
        stdout = "[]"
        stderr = ""

    monkeypatch.setattr(remote.subprocess, "run", lambda argv, **kw: calls.append((argv, kw)) or P())
    monkeypatch.setenv("HUB_MCP_JUMPBOX_HOST", "192.0.2.31")
    monkeypatch.setenv("HUB_MCP_SSH_KEY", "/k/key")
    monkeypatch.setenv("HUB_MCP_KNOWN_HOSTS", "/k/kh")
    return calls
