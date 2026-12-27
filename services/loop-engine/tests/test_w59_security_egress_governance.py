"""W59-S1a unit tests: emergency-stop/hard-exclusion enforcement, egress proxy hardening,
fail-closed box_runner, optional proxy startup in api.make_server, and real canary subscriber."""

from __future__ import annotations

import base64
import http.client
import json
import threading
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from loop_engine.agent_governance import AgentGovernanceStore, check_launch_allowed
from loop_engine.api import StartupError, make_server
from loop_engine.box_auth import BoxTokens, attenuate_allowed_hosts
from loop_engine.box_egress_proxy import (
    ALLOWED_HOSTS_ENV,
    BoxEgressProxyServer,
    BrokeredEgressConfig,
    extract_box_token,
)
from loop_engine.box_live import BoxController, BoxRefused
from loop_engine.box_runner import box_spec
from loop_engine.box_score import BoxScoreStore
from loop_engine.trigger_bus import TriggerBus
from loop_engine.trigger_subscribers import register_canary_subscriber
from loop_engine.workbench import SqliteWorkbenchStore

IMAGE = "ghcr.io/example/agent-box@sha256:" + "a" * 64
AGENT = {
    "agent_id": "worker-w59",
    "box_runtime": "k8s-job",
    "box_target": "c1",
    "box_gui_vnc": False,
    "skills": ["tdd"],
}
TEMPLATE_ALLOWLIST = {
    "template_id": "bt-" + "9" * 16,
    "name": "W59 Allowlist",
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


class _EchoHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        body = json.dumps({
            "path": self.path,
            "headers": {k.lower(): v for k, v in self.headers.items()},
        }).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def _http_json(url: str, method: str = "GET", body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"Accept": "application/json"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def _receipt(agent_id: str, config_hash: str, run_id: str) -> dict[str, Any]:
    return {
        "run_id": run_id,
        "agent_id": agent_id,
        "config_hash": config_hash,
        "task_class": "coding",
        "claimed_done": True,
        "verified_done": True,
        "first_pass_ci": True,
        "builder_family": "google",
        "verifier_family": "openai",
        "verifier_verdict": "PASS",
        "wall_clock_sec": 3.0,
        "tokens_used": 500,
        "cost_usd": 0.005,
    }


def _seed_agent(wb_path: Path, agent_id: str = "worker-w59") -> None:
    wb = SqliteWorkbenchStore(wb_path)
    try:
        wb.upsert_agent({
            "agent_id": agent_id,
            "display_name": "Worker W59",
            "role": "builder",
            "box_runtime": "k8s-job",
            "box_target": "c1",
            "box_gui_vnc": False,
        }, mode="upsert", actor="tester")
    finally:
        wb.close()


# --- 1. Emergency Stop & Hard Exclusions ---


@pytest.mark.parametrize("stop_state", ["draining", "quarantined", "hard_kill"])
def test_emergency_stop_states_block_box_launch_and_resume_reenables(tmp_path: Path, stop_state: str) -> None:
    wb_path = tmp_path / "wb.sqlite"
    gov_path = tmp_path / "gov.sqlite"
    _seed_agent(wb_path, "worker-w59")

    tokens = BoxTokens(b"k" * 32, ttl=600)
    boxes = BoxController(tokens=tokens, governance_factory=lambda: AgentGovernanceStore(gov_path))
    server = make_server(
        lambda: None,  # type: ignore[arg-type]
        "127.0.0.1",
        0,
        None,
        workbench_factory=lambda: SqliteWorkbenchStore(wb_path),
        box_controller=boxes,
        agent_governance_factory=lambda: AgentGovernanceStore(gov_path),
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        # Persist stop state
        status, res = _http_json(
            f"{base}/api/v1/agents/worker-w59/emergency-stop",
            method="POST",
            body={"state": stop_state},
        )
        assert status == 200
        assert res["state"] == stop_state

        # API launch route rejects with HTTP 409 + structured reason
        status, blocked = _http_json(
            f"{base}/workbench/boxes",
            method="POST",
            body={"agent_id": "worker-w59", "dry_run": True},
        )
        assert status == 409
        assert blocked["error"] == "agent_stopped"
        assert blocked["state"] == stop_state
        assert blocked["agent_id"] == "worker-w59"

        # BoxController.launch() directly also rejects with BoxRefused(409)
        wb = SqliteWorkbenchStore(wb_path)
        try:
            with pytest.raises(BoxRefused) as exc_info:
                boxes.launch(wb, {"agent_id": "worker-w59", "dry_run": True}, actor="tester")
            assert exc_info.value.status == 409
            assert exc_info.value.code == "agent_stopped"
            assert exc_info.value.body()["state"] == stop_state
        finally:
            wb.close()

        # Resume -> launch succeeds again
        status, resumed = _http_json(
            f"{base}/api/v1/agents/worker-w59/emergency-stop",
            method="POST",
            body={"state": "running"},
        )
        assert status == 200
        assert resumed["state"] == "running"

        status, launched = _http_json(
            f"{base}/workbench/boxes",
            method="POST",
            body={"agent_id": "worker-w59", "dry_run": True},
        )
        assert status == 201
        assert launched["box"]["agent_id"] == "worker-w59"
    finally:
        server.shutdown()
        server.server_close()


def test_hard_exclusion_blocks_box_launch_and_delegate_with_403(tmp_path: Path) -> None:
    wb_path = tmp_path / "wb.sqlite"
    gov_path = tmp_path / "gov.sqlite"
    _seed_agent(wb_path, "worker-excl")

    tokens = BoxTokens(b"e" * 32, ttl=600)
    boxes = BoxController(tokens=tokens, governance_factory=lambda: AgentGovernanceStore(gov_path))
    server = make_server(
        lambda: None,  # type: ignore[arg-type]
        "127.0.0.1",
        0,
        None,
        workbench_factory=lambda: SqliteWorkbenchStore(wb_path),
        box_controller=boxes,
        agent_governance_factory=lambda: AgentGovernanceStore(gov_path),
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        status, _ = _http_json(
            f"{base}/api/v1/agents/worker-excl/anti-resume",
            method="POST",
            body={"domain": "prod-deploy", "reason": "no prod deploys", "hard_exclusion": True},
        )
        assert status == 201

        # Launch blocked with HTTP 403 + structured rule
        status, blocked = _http_json(
            f"{base}/workbench/boxes",
            method="POST",
            body={"agent_id": "worker-excl", "dry_run": True},
        )
        assert status == 403
        assert blocked["error"] == "hard_exclusion"
        assert blocked["rule"]["domain"] == "prod-deploy"
        assert blocked["agent_id"] == "worker-excl"

        # Delegate blocked with HTTP 403 too
        parent_tok, _ = tokens.mint("bx-00001111", "worker-excl")
        status, del_blocked = _http_json(
            f"{base}/api/v1/boxes/delegate",
            method="POST",
            body={
                "parent_token": parent_tok,
                "box_id": "bx-00002222",
                "agent_id": "worker-excl",
                "requested_scopes": ["box:read"],
            },
        )
        assert status == 403
        assert del_blocked["error"] == "hard_exclusion"

        # Direct domain mismatch check allows unrelated domain
        gov = AgentGovernanceStore(gov_path)
        try:
            assert check_launch_allowed(gov, "worker-excl", domain="docs-edit") is None
            assert check_launch_allowed(gov, "worker-excl", domain="prod-deploy") is not None
        finally:
            gov.close()
    finally:
        server.shutdown()
        server.server_close()


# --- 2. Brokered Egress Proxy Hardening & Fail-Closed box_runner ---


def test_box_egress_scope_and_allowed_hosts_attenuation() -> None:
    tokens = BoxTokens(b"z" * 32, ttl=600)
    hb_tok, hb_claims = tokens.mint("bx-1111aaaa", "agent-a", scopes=("box:heartbeat",))
    assert "box:egress" not in hb_claims["scopes"]
    assert tokens.verify(hb_tok)["scopes"] == ["box:heartbeat"]

    parent_tok, parent_claims = tokens.mint(
        "bx-2222aaaa",
        "agent-a",
        scopes=("box:egress", "box:read"),
        allowed_hosts=["API.GitHub.COM.", "pypi.org"],
    )
    assert parent_claims["allowed_hosts"] == ["api.github.com", "pypi.org"]

    # Child inherits or narrows allowed_hosts
    child_tok, child_claims = tokens.mint_child(
        parent_tok,
        "bx-3333aaaa",
        requested_scopes=["box:egress"],
        allowed_hosts=["api.github.com"],
    )
    assert tokens.verify(child_tok)["allowed_hosts"] == ["api.github.com"]

    # Child requesting host outside parent raises ValueError
    with pytest.raises(ValueError, match="allowed_hosts escalation denied"):
        tokens.mint_child(
            parent_tok,
            "bx-4444aaaa",
            requested_scopes=["box:egress"],
            allowed_hosts=["evil.example.com"],
        )

    assert attenuate_allowed_hosts(["a.com", "b.com"], ["b.com"]) == ["b.com"]


def test_egress_proxy_enforces_scope_per_box_hosts_and_basic_auth() -> None:
    tokens = BoxTokens(b"p" * 32, ttl=600)
    upstream = ThreadingHTTPServer(("127.0.0.1", 0), _EchoHandler)
    upstream_port = upstream.server_address[1]
    threading.Thread(target=upstream.serve_forever, daemon=True).start()

    base_config = BrokeredEgressConfig.from_env(
        tokens,
        environ={ALLOWED_HOSTS_ENV: "127.0.0.1,localhost"},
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
    threading.Thread(target=proxy.serve_forever, daemon=True).start()

    hb_tok, _ = tokens.mint("bx-aaaa0001", "agent-a", scopes=("box:heartbeat",))
    no_host_tok, _ = tokens.mint("bx-aaaa0002", "agent-a", scopes=("box:egress",), allowed_hosts=["localhost"])
    ok_tok, _ = tokens.mint("bx-aaaa0003", "agent-a", scopes=("box:egress",), allowed_hosts=["127.0.0.1"])

    basic_ok = "Basic " + base64.b64encode(f"box:{ok_tok}".encode("utf-8")).decode("ascii")
    assert extract_box_token({"Proxy-Authorization": basic_ok}) == ok_tok

    try:
        conn = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=5)
        try:
            # Missing box:egress scope -> 403 missing_egress_scope
            conn.request(
                "GET",
                f"http://127.0.0.1:{upstream_port}/hb",
                headers={"Proxy-Authorization": f"Bearer {hb_tok}"},
            )
            r = conn.getresponse()
            body = json.loads(r.read().decode("utf-8"))
            assert r.status == 403
            assert body == {"error": "missing_egress_scope"}

            # Global allowlist allows 127.0.0.1, but per-box allowed_hosts only has localhost -> 403
            conn.request(
                "GET",
                f"http://127.0.0.1:{upstream_port}/blocked-by-box",
                headers={"Proxy-Authorization": f"Bearer {no_host_tok}"},
            )
            r = conn.getresponse()
            r.read()
            assert r.status == 403

            # Basic auth (standard HTTP_PROXY=http://box:<chbx1>@host:port) -> 200
            conn.request(
                "GET",
                f"http://127.0.0.1:{upstream_port}/via-basic",
                headers={"Proxy-Authorization": basic_ok},
            )
            r = conn.getresponse()
            data = json.loads(r.read().decode("utf-8"))
            assert r.status == 200
            assert data["path"] == "/via-basic"
            assert "proxy-authorization" not in data["headers"]
        finally:
            conn.close()
    finally:
        proxy.shutdown()
        proxy.server_close()
        upstream.shutdown()
        upstream.server_close()


def test_box_runner_fails_closed_for_https_allowlist_without_proxy() -> None:
    with pytest.raises(ValueError, match="https_allowlist requires HUB_BOX_EGRESS_PROXY_URL"):
        box_spec(AGENT, environ={}, template=TEMPLATE_ALLOWLIST)

    spec = box_spec(
        AGENT,
        environ={},
        template=TEMPLATE_ALLOWLIST,
        allow_unbrokered_443=True,
    )
    assert spec["egress_policy"] == "https_allowlist"


def test_make_server_wires_optional_egress_proxy(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HUB_BOX_EGRESS_PROXY_BIND", "127.0.0.1:0")
    monkeypatch.setenv("HUB_BOX_ALLOWED_HOSTS", "127.0.0.1")

    # Fails closed when box tokens are disabled
    with pytest.raises(StartupError, match="HUB_BOX_EGRESS_PROXY_BIND requires LOOP_ENGINE_BOX_TOKENS=1"):
        make_server(lambda: None, "127.0.0.1", 0, None)  # type: ignore[arg-type]

    tokens = BoxTokens(b"m" * 32, ttl=600)
    boxes = BoxController(tokens=tokens)
    server = make_server(lambda: None, "127.0.0.1", 0, None, box_controller=boxes)  # type: ignore[arg-type]
    try:
        assert hasattr(server, "egress_proxy_server")
        assert server.egress_proxy_server.server_address[1] > 0  # type: ignore[attr-defined]
    finally:
        server.server_close()


# --- 3. Real Canary Subscriber ---


def test_canary_triggered_subscriber_updates_status(tmp_path: Path) -> None:
    score_path = tmp_path / "score.sqlite"
    bus_path = tmp_path / "bus.sqlite"
    bus = TriggerBus(bus_path)
    server = make_server(
        lambda: None,  # type: ignore[arg-type]
        "127.0.0.1",
        0,
        None,
        trigger_bus=bus,
        box_score_factory=lambda: BoxScoreStore(score_path),
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        s1, _ = _http_json(f"{base}/api/v1/receipts/run", method="POST", body=_receipt("agent-c", "hash-v1", "r-1"))
        assert s1 == 201
        s2, r2 = _http_json(f"{base}/api/v1/receipts/run", method="POST", body=_receipt("agent-c", "hash-v2", "r-2"))
        assert s2 == 201
        assert r2["canary_run"]["status"] == "passed"
        assert r2["canary_run"]["sample_size"] == 1

        score_store = BoxScoreStore(score_path)
        try:
            rows = score_store.list_canary_runs(agent_id="agent-c")
            assert len(rows) == 1
            assert rows[0]["status"] == "passed"
        finally:
            score_store.close()
    finally:
        server.shutdown()
        server.server_close()
        bus.close()


def test_canary_subscriber_records_failed_when_check_fails(tmp_path: Path) -> None:
    score_path = tmp_path / "score.sqlite"
    bus_path = tmp_path / "bus.sqlite"
    score_store = BoxScoreStore(score_path)
    bus = TriggerBus(bus_path)
    try:
        score_store.record_receipt(_receipt("agent-f", "v1", "rf-1"))
        r2 = score_store.record_receipt(_receipt("agent-f", "v2", "rf-2"))
        canary = r2["canary_run"]
        assert canary["status"] == "triggered"

        register_canary_subscriber(
            bus,
            box_score_factory=lambda: BoxScoreStore(score_path),
            canary_check_fn=lambda _rec: (False, 3),
        )
        bus.emit("canary.triggered", canary, actor="test")

        rows = score_store.list_canary_runs(agent_id="agent-f")
        assert rows[0]["status"] == "failed"
        assert rows[0]["sample_size"] == 3
    finally:
        bus.close()
        score_store.close()
