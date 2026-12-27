"""Unit tests for the brokered egress proxy (`box_egress_proxy.py`)."""

from __future__ import annotations

import http.client
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from loop_engine.box_auth import BoxTokens
from loop_engine.box_egress_proxy import (
    ALLOWED_HOSTS_ENV,
    BoxEgressProxyServer,
    BrokeredEgressConfig,
    parse_allowed_hosts,
)


class _EchoHandler(BaseHTTPRequestHandler):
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

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8")
        payload = json.dumps({
            "path": self.path,
            "body": body,
            "headers": {k.lower(): v for k, v in self.headers.items()},
        }).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def _start_server(server: ThreadingHTTPServer) -> threading.Thread:
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return thread


@pytest.fixture
def env_fixture():
    tokens = BoxTokens(b"x" * 32)
    upstream = ThreadingHTTPServer(("127.0.0.1", 0), _EchoHandler)
    upstream_port = upstream.server_address[1]
    _start_server(upstream)

    config = BrokeredEgressConfig.from_env(
        tokens,
        environ={ALLOWED_HOSTS_ENV: "127.0.0.1"},
        upstream_headers={"127.0.0.1": {"Authorization": "Bearer upstream-brokered-secret"}},
        allowed_connect_ports=frozenset({upstream_port}),
        allowed_http_ports=frozenset({upstream_port}),
    )
    proxy = BoxEgressProxyServer(("127.0.0.1", 0), config)
    proxy_port = proxy.server_address[1]
    _start_server(proxy)

    token, _ = tokens.mint("bx-1234abcd", "agent-a", run_id="run-1")
    try:
        yield {
            "tokens": tokens,
            "token": token,
            "upstream_port": upstream_port,
            "proxy_port": proxy_port,
        }
    finally:
        proxy.shutdown()
        proxy.server_close()
        upstream.shutdown()
        upstream.server_close()


def test_parse_allowed_hosts():
    assert parse_allowed_hosts(None) == frozenset()
    assert parse_allowed_hosts("") == frozenset()
    assert parse_allowed_hosts(" API.Example.COM., llm.hill90.com , ") == frozenset({
        "api.example.com",
        "llm.hill90.com",
    })


def test_missing_and_invalid_box_token_returns_401(env_fixture):
    proxy_port = env_fixture["proxy_port"]
    upstream_port = env_fixture["upstream_port"]

    conn = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=5)
    try:
        conn.request("GET", f"http://127.0.0.1:{upstream_port}/ping")
        resp = conn.getresponse()
        body = json.loads(resp.read().decode("utf-8"))
        assert resp.status == 401
        assert body["code"] == "missing_token"

        conn.request(
            "GET",
            f"http://127.0.0.1:{upstream_port}/ping",
            headers={"Proxy-Authorization": "Bearer chbx1.invalid.invalid"},
        )
        resp = conn.getresponse()
        body = json.loads(resp.read().decode("utf-8"))
        assert resp.status == 401
        assert body["error"] == "unauthorized"
    finally:
        conn.close()


def test_disallowed_host_returns_403_for_http_and_connect(env_fixture):
    proxy_port = env_fixture["proxy_port"]
    token = env_fixture["token"]

    conn = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=5)
    try:
        conn.request(
            "GET",
            "http://evil.example.com/secret",
            headers={"Proxy-Authorization": f"Bearer {token}"},
        )
        resp = conn.getresponse()
        body = json.loads(resp.read().decode("utf-8"))
        assert resp.status == 403
        assert body["error"] == "host_not_allowed"
        assert body["host"] == "evil.example.com"

        conn.request(
            "CONNECT",
            "evil.example.com:443",
            headers={"Proxy-Authorization": f"Bearer {token}"},
        )
        resp = conn.getresponse()
        body = json.loads(resp.read().decode("utf-8"))
        assert resp.status == 403
        assert body["error"] == "host_not_allowed"
    finally:
        conn.close()


def test_allowlisted_http_returns_200_and_injects_brokered_header(env_fixture):
    proxy_port = env_fixture["proxy_port"]
    upstream_port = env_fixture["upstream_port"]
    token = env_fixture["token"]

    conn = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=5)
    try:
        conn.request(
            "POST",
            f"http://127.0.0.1:{upstream_port}/v1/chat?foo=bar",
            body='{"hello":"world"}',
            headers={
                "Content-Type": "application/json",
                "Proxy-Authorization": f"Bearer {token}",
                "X-Hub-Box-Token": token,
            },
        )
        resp = conn.getresponse()
        data = json.loads(resp.read().decode("utf-8"))
        assert resp.status == 200
        assert data["path"] == "/v1/chat?foo=bar"
        assert data["body"] == '{"hello":"world"}'
        # Brokered upstream auth header is injected outside the sandbox.
        assert data["headers"]["authorization"] == "Bearer upstream-brokered-secret"
        # Sandbox box token headers are never forwarded upstream.
        assert "proxy-authorization" not in data["headers"]
        assert "x-hub-box-token" not in data["headers"]
    finally:
        conn.close()


def test_connect_tunnel_allowlisted_relays_traffic(env_fixture):
    proxy_port = env_fixture["proxy_port"]
    upstream_port = env_fixture["upstream_port"]
    token = env_fixture["token"]

    with socket.create_connection(("127.0.0.1", proxy_port), timeout=5) as sock:
        connect_req = (
            f"CONNECT 127.0.0.1:{upstream_port} HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{upstream_port}\r\n"
            f"Proxy-Authorization: Bearer {token}\r\n\r\n"
        ).encode("ascii")
        sock.sendall(connect_req)
        resp_head = sock.recv(4096).decode("ascii")
        assert resp_head.startswith("HTTP/1.1 200 Connection Established")

        sock.sendall(f"GET /tunneled HTTP/1.1\r\nHost: 127.0.0.1:{upstream_port}\r\nConnection: close\r\n\r\n".encode("ascii"))
        chunks = []
        while True:
            chunk = sock.recv(4096)
            if not chunk:
                break
            chunks.append(chunk)
        raw = b"".join(chunks).decode("utf-8")
        assert "200 OK" in raw
        assert "/tunneled" in raw


def test_default_ports_block_connect_80_and_loopback_bypass():
    tokens = BoxTokens(b"y" * 32)
    upstream = ThreadingHTTPServer(("127.0.0.1", 0), _EchoHandler)
    upstream_port = upstream.server_address[1]
    _start_server(upstream)

    config = BrokeredEgressConfig.from_env(
        tokens,
        environ={ALLOWED_HOSTS_ENV: "127.0.0.1,api.example.test"},
    )
    assert config.allowed_connect_ports == frozenset({443})
    assert config.allowed_http_ports == frozenset({80, 443})

    proxy = BoxEgressProxyServer(("127.0.0.1", 0), config)
    proxy_port = proxy.server_address[1]
    _start_server(proxy)
    token, _ = tokens.mint("bx-1234abcd", "agent-a", run_id="run-1")
    try:
        conn = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=5)
        try:
            # CONNECT to port 80 must be rejected under default config
            conn.request(
                "CONNECT",
                "api.example.test:80",
                headers={"Proxy-Authorization": f"Bearer {token}"},
            )
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            assert resp.status == 403
            assert body["error"] == "connect_port_not_allowed"

            # Plain HTTP to non-allowlisted loopback port must be rejected (no loopback bypass)
            conn.request(
                "GET",
                f"http://127.0.0.1:{upstream_port}/ping",
                headers={"Proxy-Authorization": f"Bearer {token}"},
            )
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            assert resp.status == 403
            assert body["error"] == "connect_port_not_allowed"

            # CONNECT to non-allowlisted loopback port must be rejected (no loopback bypass)
            conn.request(
                "CONNECT",
                f"127.0.0.1:{upstream_port}",
                headers={"Proxy-Authorization": f"Bearer {token}"},
            )
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            assert resp.status == 403
            assert body["error"] == "connect_port_not_allowed"
        finally:
            conn.close()
    finally:
        proxy.shutdown()
        proxy.server_close()
        upstream.shutdown()
        upstream.server_close()
