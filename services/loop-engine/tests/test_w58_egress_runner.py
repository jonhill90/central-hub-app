"""Wave 58 S1b tests: brokered egress proxy wiring in `box_runner.py` + end-to-end negative security tests."""

from __future__ import annotations

import copy
import http.client
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from loop_engine.box_auth import BoxTokens
from loop_engine.box_egress_proxy import (
    ALLOWED_HOSTS_ENV,
    BoxEgressProxyServer,
    BrokeredEgressConfig,
)
from loop_engine.box_runner import (
    EGRESS_NO_PROXY,
    EGRESS_PROXY_PORT_ENV,
    EGRESS_PROXY_URL_ENV,
    LOOP_ENGINE_EGRESS_PROXY_URL_ENV,
    LOOP_ENGINE_PORT,
    box_spec,
    security_checklist,
)

IMAGE = "ghcr.io/example/agent-box@sha256:" + "a" * 64
AGENT = {
    "agent_id": "builder_w58",
    "box_runtime": "k8s-job",
    "box_target": "c1",
    "box_gui_vnc": False,
    "skills": ["tdd"],
}
TEMPLATE = {
    "template_id": "bt-" + "5" * 16,
    "name": "Brokered egress box",
    "base_image": IMAGE,
    "command": ["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"],
    "cpu_millicores": 1000,
    "memory_mb": 1024,
    "ephemeral_mb": 2048,
    "timeout_seconds": 1800,
    "egress_policy": "https_allowlist",
    "allowed_hosts": ["api.github.com", "127.0.0.1"],
    "connector_ids": [],
}
UPSTREAM_SECRET = "brokered-upstream-token-value-987654"


class _UpstreamEcho(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        payload = json.dumps({
            "path": self.path,
            "headers": {k.lower(): v for k, v in self.headers.items()},
        }).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def _serve_bg(server: ThreadingHTTPServer) -> None:
    threading.Thread(target=server.serve_forever, daemon=True).start()


def test_box_spec_brokered_egress_closes_direct_443_and_injects_proxy_env():
    proxy_url = "http://loop-engine.agents-hub.svc.cluster.local:8091"
    spec = box_spec(
        AGENT,
        environ={"LOOP_ENGINE_NAMESPACE": "agents-hub"},
        template=TEMPLATE,
        box_token=True,
        egress_proxy_url=proxy_url,
    )
    job = spec["manifests"]["job"]
    policy = spec["manifests"]["network_policy"]
    annotations = job["spec"]["template"]["metadata"]["annotations"]
    box = job["spec"]["template"]["spec"]["containers"][0]
    env = {e["name"]: e["value"] for e in box["env"]}

    assert spec["egress_proxy_url"] == proxy_url
    assert annotations["hub-box/egress-proxy"] == "brokered"
    assert annotations["hub-box/allowed-hosts"] == "api.github.com,127.0.0.1"
    assert env[EGRESS_PROXY_URL_ENV] == proxy_url
    assert env["HTTP_PROXY"] == proxy_url
    assert env["HTTPS_PROXY"] == proxy_url
    assert env["NO_PROXY"] == EGRESS_NO_PROXY
    assert "HUB_BOX_TOKEN_FILE" in env
    assert UPSTREAM_SECRET not in json.dumps(spec["manifests"])

    # Direct 0.0.0.0/0:443 ipBlock rule MUST be closed when brokered egress is enabled.
    egress = policy["spec"]["egress"]
    assert not any("ipBlock" in t for rule in egress for t in rule.get("to", []))
    assert [[p["port"] for p in r["ports"]] for r in egress] == [[53, 53], [LOOP_ENGINE_PORT], [8091]]
    assert egress[2]["to"][0]["namespaceSelector"]["matchLabels"] == {
        "kubernetes.io/metadata.name": "agents-hub"
    }

    checks = {c["id"]: c["ok"] for c in spec["checklist"]}
    assert checks["default_deny_netpol"] is True
    assert checks["brokered_egress_no_direct_443"] is True
    assert spec["checks_passed"] == spec["checks_total"]

    # Re-introducing an ipBlock rule must fail both default_deny_netpol and brokered_egress_no_direct_443.
    tampered = copy.deepcopy(policy)
    tampered["spec"]["egress"].append({
        "to": [{"ipBlock": {"cidr": "0.0.0.0/0"}}],
        "ports": [{"protocol": "TCP", "port": 443}],
    })
    failed = {
        c["id"]
        for c in security_checklist(
            job,
            tampered,
            egress_policy="https_allowlist",
            deadline=TEMPLATE["timeout_seconds"],
            box_token=True,
            egress_proxy_port=8091,
        )
        if not c["ok"]
    }
    assert {"default_deny_netpol", "brokered_egress_no_direct_443"} <= failed


@pytest.mark.parametrize("env_key", [EGRESS_PROXY_URL_ENV, LOOP_ENGINE_EGRESS_PROXY_URL_ENV])
def test_box_spec_reads_proxy_url_and_port_from_env(env_key):
    proxy_url = "http://loop-engine.loop-engine.svc.cluster.local"
    spec = box_spec(
        AGENT,
        environ={env_key: proxy_url, EGRESS_PROXY_PORT_ENV: "9443"},
        template=TEMPLATE,
    )
    policy = spec["manifests"]["network_policy"]
    assert spec["egress_proxy_url"] == proxy_url
    assert not any("ipBlock" in t for rule in policy["spec"]["egress"] for t in rule.get("to", []))
    # Port resolved from LOOP_ENGINE_EGRESS_PROXY_PORT when URL has no explicit port.
    assert [[p["port"] for p in r["ports"]] for r in policy["spec"]["egress"]] == [
        [53, 53],
        [LOOP_ENGINE_PORT],
        [9443],
    ]
    assert spec["checks_passed"] == spec["checks_total"]


def test_box_spec_ignores_proxy_url_for_non_allowlist_policies():
    for policy_name in ("deny_all", "loop_engine_only"):
        tpl = {**TEMPLATE, "egress_policy": policy_name, "allowed_hosts": []}
        spec = box_spec(
            AGENT,
            environ={EGRESS_PROXY_URL_ENV: "http://loop-engine.loop-engine.svc.cluster.local:8091"},
            template=tpl,
        )
        assert spec["egress_proxy_url"] is None
        env = {e["name"] for e in spec["manifests"]["job"]["spec"]["template"]["spec"]["containers"][0]["env"]}
        assert EGRESS_PROXY_URL_ENV not in env
        assert "HTTP_PROXY" not in env
        assert spec["checks_passed"] == spec["checks_total"]


def test_end_to_end_brokered_egress_negative_security_checks():
    clock = [1_700_000_000.0]
    tokens = BoxTokens(b"s" * 32, ttl=60, clock=lambda: clock[0])

    upstream = ThreadingHTTPServer(("127.0.0.1", 0), _UpstreamEcho)
    upstream_port = upstream.server_address[1]
    _serve_bg(upstream)

    base_config = BrokeredEgressConfig.from_env(
        tokens,
        environ={ALLOWED_HOSTS_ENV: "127.0.0.1"},
        upstream_headers={f"http://127.0.0.1:{upstream_port}": {"Authorization": f"Bearer {UPSTREAM_SECRET}"}},
    )
    config = BrokeredEgressConfig(
        box_tokens=base_config.box_tokens,
        allowed_hosts=base_config.allowed_hosts,
        upstream_headers=base_config.upstream_headers,
        allowed_connect_ports=base_config.allowed_connect_ports,
        allowed_http_ports=frozenset({80, 443, upstream_port}),
    )
    proxy = BoxEgressProxyServer(("127.0.0.1", 0), config)
    proxy_port = proxy.server_address[1]
    _serve_bg(proxy)

    proxy_url = f"http://127.0.0.1:{proxy_port}"
    spec = box_spec(AGENT, environ={}, template=TEMPLATE, box_token=True, egress_proxy_url=proxy_url)
    # Sandbox manifest NEVER contains the raw upstream secret, and direct 443 egress is closed.
    serialized = json.dumps(spec["manifests"])
    assert UPSTREAM_SECRET not in serialized
    assert not any("ipBlock" in t for r in spec["manifests"]["network_policy"]["spec"]["egress"] for t in r.get("to", []))

    valid_token, _ = tokens.mint("bx-abcdef01", "builder_w58", run_id="run-1")
    revoked_token, revoked_claims = tokens.mint("bx-abcdef02", "builder_w58", run_id="run-2")
    tokens.revoke(jti=revoked_claims["jti"])
    expired_token, _ = tokens.mint("bx-abcdef03", "builder_w58", run_id="run-3")

    try:
        conn = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=5)
        try:
            # (a) Non-allowlisted host -> HTTP 403 (HTTP and CONNECT).
            conn.request(
                "GET",
                "http://blocked.example.com/data",
                headers={"Proxy-Authorization": f"Bearer {valid_token}"},
            )
            r = conn.getresponse()
            r.read()
            assert r.status == 403

            conn.request(
                "CONNECT",
                "blocked.example.com:443",
                headers={"Proxy-Authorization": f"Bearer {valid_token}"},
            )
            r = conn.getresponse()
            r.read()
            assert r.status == 403

            # (b) Missing, invalid, revoked, and expired chbx1 tokens -> HTTP 401.
            for bad_headers in (
                {},
                {"Proxy-Authorization": "Bearer chbx1.notvalid.signature"},
                {"Proxy-Authorization": f"Bearer {revoked_token}"},
            ):
                conn.request("GET", f"http://127.0.0.1:{upstream_port}/check", headers=bad_headers)
                r = conn.getresponse()
                r.read()
                assert r.status == 401

            # (c) Allowlisted host receives the brokered upstream Authorization header.
            conn.request(
                "GET",
                f"http://127.0.0.1:{upstream_port}/allowed",
                headers={"Proxy-Authorization": f"Bearer {valid_token}"},
            )
            r = conn.getresponse()
            data = json.loads(r.read().decode("utf-8"))
            assert r.status == 200
            assert data["path"] == "/allowed"
            assert data["headers"]["authorization"] == f"Bearer {UPSTREAM_SECRET}"
            assert "proxy-authorization" not in data["headers"]

            # Advance clock past TTL to verify expired token -> HTTP 401.
            clock[0] += 120.0
            conn.request(
                "GET",
                f"http://127.0.0.1:{upstream_port}/expired",
                headers={"Proxy-Authorization": f"Bearer {expired_token}"},
            )
            r = conn.getresponse()
            r.read()
            assert r.status == 401
        finally:
            conn.close()
    finally:
        proxy.shutdown()
        proxy.server_close()
        upstream.shutdown()
        upstream.server_close()
