"""Wave 60 surgical security closure regression tests:
1. Dispatcher.start() and Dispatcher.resume() enforce persisted emergency-stop states
   (draining / quarantined / hard_kill) and hard_exclusion rules across Scheduler.tick(),
   Scheduler.trigger() (Run Now), and operational recovery resume/restart.
2. agent-box-entrypoint.sh injects the mounted chbx1 token into HTTP_PROXY/HTTPS_PROXY/
   http_proxy/https_proxy at container runtime (never logging the token) so ordinary
   HTTP/HTTPS clients authenticate cleanly to BoxEgressProxyServer (200 allowlisted, 403 denied).
"""

from __future__ import annotations

import base64
import datetime
import http.client
import json
import os
import shutil
import subprocess
import threading
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

from loop_engine.agent_governance import AgentGovernanceStore
from loop_engine.api import make_server
from loop_engine.box_auth import BoxTokens
from loop_engine.box_egress_proxy import (
    ALLOWED_HOSTS_ENV,
    BoxEgressProxyServer,
    BrokeredEgressConfig,
)
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import MAX_INPUTS, Dispatcher, DispatchRefused
from loop_engine.operational import OpsExecutor, OpsContext
from loop_engine.providers import NodeRequest, StubExecutor
from loop_engine.runner import graph_sha256
from loop_engine.scheduler import Scheduler
from loop_engine.workbench import SqliteWorkbenchStore

REPO_ROOT = Path(__file__).resolve().parents[3]
ENTRYPOINT = REPO_ROOT / "services" / "agent-box" / "agent-box-entrypoint.sh"

MINIMAL_GRAPH: dict[str, Any] = {
    "format": "loop-engine-graph/v1",
    "graph": "w60-minimal/v1",
    "description": "Minimal single-node graph for W60 governance regression tests",
    "entry": "step1",
    "nodes": [
        {"id": "step1", "kind": "script", "description": "No-op script check", "check": "w60_noop"},
        {"id": "done", "kind": "deliver", "description": "Delivered", "action": "deliver"},
        {"id": "failed", "kind": "abort", "description": "Aborted", "reason": "failed"},
    ],
    "edges": [
        {"from": "step1", "to": "done", "on": "PASS"},
        {"from": "step1", "to": "failed", "on": "FAIL"},
        {"from": "step1", "to": "failed", "on": "BLOCKED"},
    ],
}


def _write_graph(graphs_dir: Path, name: str = "w60-minimal.json") -> dict[str, Any]:
    graphs_dir.mkdir(parents=True, exist_ok=True)
    (graphs_dir / name).write_text(json.dumps(MINIMAL_GRAPH), encoding="utf-8")
    return MINIMAL_GRAPH


def _seed_agent(wb_path: Path, agent_id: str = "agent-w60") -> None:
    wb = SqliteWorkbenchStore(wb_path)
    try:
        wb.upsert_agent(
            {
                "agent_id": agent_id,
                "display_name": "Agent W60",
                "role": "builder",
                "box_runtime": "k8s-job",
                "box_target": "c1",
                "box_gui_vnc": False,
            },
            mode="upsert",
            actor="tester",
        )
    finally:
        wb.close()


# --- 1. Dispatcher.start() and Dispatcher.resume() governance gate ---


@pytest.mark.parametrize("stop_state", ["draining", "quarantined", "hard_kill"])
def test_scheduler_tick_and_run_now_blocked_by_stop_state_and_reenabled_on_resume(
    tmp_path: Path, stop_state: str
) -> None:
    graphs_dir = tmp_path / "graphs"
    _write_graph(graphs_dir)
    cp_path = tmp_path / "cp.sqlite"
    wb_path = tmp_path / "wb.sqlite"
    gov_path = tmp_path / "gov.sqlite"
    _seed_agent(wb_path, "agent-w60")

    now = [datetime.datetime(2026, 12, 27, 12, 0, 0, tzinfo=datetime.timezone.utc)]
    dispatcher = Dispatcher(
        lambda: CheckpointStore(cp_path),
        graphs_dir,
        max_concurrent=4,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(wb_path),
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )
    scheduler = Scheduler(
        lambda: SqliteWorkbenchStore(wb_path),
        dispatcher,
        enabled=True,
        clock=lambda: now[0],
        quiet=True,
    )

    with SqliteWorkbenchStore(wb_path) as wb:
        sched = scheduler.create(
            wb,
            {
                "name": "W60 Periodic",
                "graph_id": "w60-minimal.json",
                "agent_id": "agent-w60",
                "interval_seconds": 60,
                "enabled": True,
                "payload": {"dry_run": True, "inputs": {}},
            },
            actor="tester",
        )
    schedule_id = sched["schedule_id"]

    # Put agent into halting stop state
    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-w60", stop_state, actor="tester")
    finally:
        gov.close()

    # (a1) Scheduler.tick() refuses launch and records refusal in last_error
    now[0] = now[0] + datetime.timedelta(seconds=120)
    started = scheduler.tick()
    assert started == []
    with SqliteWorkbenchStore(wb_path) as wb:
        after_tick = scheduler.get(wb, schedule_id)
    assert after_tick["last_run_id"] is None
    assert after_tick["last_error"] is not None
    assert "409:" in after_tick["last_error"]
    assert stop_state in after_tick["last_error"]

    # (a2) Scheduler.trigger() (Run Now) raises DispatchRefused(409)
    with SqliteWorkbenchStore(wb_path) as wb:
        with pytest.raises(DispatchRefused) as exc_info:
            scheduler.trigger(wb, schedule_id, actor="tester")
    assert exc_info.value.status == 409
    assert exc_info.value.extra.get("reason") == "agent_stopped"
    assert exc_info.value.extra.get("state") == stop_state

    # (c) Resuming agent to running re-enables both Run Now and tick()
    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-w60", "running", actor="tester")
    finally:
        gov.close()

    with SqliteWorkbenchStore(wb_path) as wb:
        manual = scheduler.trigger(wb, schedule_id, actor="tester")
    assert manual["status"] == "RUNNING"
    dispatcher.join(5.0)

    now[0] = now[0] + datetime.timedelta(seconds=120)
    tick_started = scheduler.tick()
    assert len(tick_started) == 1
    dispatcher.join(5.0)


def test_hard_exclusion_blocks_scheduler_and_direct_dispatch(tmp_path: Path) -> None:
    graphs_dir = tmp_path / "graphs"
    _write_graph(graphs_dir)
    cp_path = tmp_path / "cp.sqlite"
    wb_path = tmp_path / "wb.sqlite"
    gov_path = tmp_path / "gov.sqlite"
    _seed_agent(wb_path, "agent-w60")

    gov = AgentGovernanceStore(gov_path)
    try:
        gov.add_anti_resume(
            "agent-w60",
            {
                "domain": "prod-deploy",
                "reason": "frozen during incident",
                "counter_check": "verify change freeze lifted",
                "hard_exclusion": True,
            },
            actor="tester",
        )
    finally:
        gov.close()

    dispatcher = Dispatcher(
        lambda: CheckpointStore(cp_path),
        graphs_dir,
        max_concurrent=4,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(wb_path),
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )

    with pytest.raises(DispatchRefused) as exc_info:
        dispatcher.start(
            {
                "graph": "w60-minimal.json",
                "inputs": {"agent_id": "agent-w60", "domain": "prod-deploy"},
                "dry_run": True,
            }
        )
    assert exc_info.value.status == 403
    assert exc_info.value.extra.get("reason") == "hard_exclusion"
    assert exc_info.value.extra.get("agent_id") == "agent-w60"

    # Non-matching domain is allowed
    res = dispatcher.start(
        {
            "graph": "w60-minimal.json",
            "inputs": {"agent_id": "agent-w60", "domain": "docs-only"},
            "dry_run": True,
        }
    )
    assert res["status"] == "RUNNING"
    dispatcher.join(5.0)


@pytest.mark.parametrize("run_status,expected_action", [("FAILED", "resume"), ("ABORTED", "restart")])
def test_operational_recovery_resume_and_restart_blocked_when_stopped_and_reenabled(
    tmp_path: Path, run_status: str, expected_action: str
) -> None:
    graphs_dir = tmp_path / "graphs"
    graph = _write_graph(graphs_dir)
    cp_path = tmp_path / "cp.sqlite"
    gov_path = tmp_path / "gov.sqlite"

    # Seed a FAILED or ABORTED run belonging to agent-w60
    cp = CheckpointStore(cp_path)
    try:
        cp.create_run(
            "victim-run-1",
            graph["graph"],
            graph_sha256(graph),
            {"agent_id": "agent-w60"},
            dry_run=True,
        )
        cp.set_run_status("victim-run-1", run_status, None, None, None)
    finally:
        cp.close()

    dispatcher = Dispatcher(
        lambda: CheckpointStore(cp_path),
        graphs_dir,
        max_concurrent=4,
        quiet=True,
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )
    ops = OpsExecutor(
        StubExecutor(),
        OpsContext(store_factory=lambda: CheckpointStore(cp_path), dispatcher=dispatcher),
        dry_run=False,
    )

    # Quarantine agent -> operational recovery attempt MUST fail with 409 refusal
    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-w60", "quarantined", actor="tester")
    finally:
        gov.close()

    req = NodeRequest(
        run_id="recovery-run-1",
        node_id="recovery_attempt",
        kind="script",
        round_num=1,
        check="recovery_attempt",
        inputs={"failed_run_id": "victim-run-1"},
    )
    res_blocked = ops.execute(req)
    assert res_blocked.verdict == "FAIL"
    assert res_blocked.output["action"] == expected_action
    assert res_blocked.output["applied"] is False
    assert "409:" in res_blocked.output["refused"]
    assert "quarantined" in res_blocked.output["refused"]

    # Resume agent -> operational recovery attempt succeeds cleanly
    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-w60", "running", actor="tester")
    finally:
        gov.close()

    res_ok = ops.execute(req)
    assert res_ok.verdict == "PASS"
    assert res_ok.output["action"] == expected_action
    assert res_ok.output["applied"] is True
    dispatcher.join(5.0)


def test_make_server_autowires_governance_factory_into_dispatcher(tmp_path: Path) -> None:
    graphs_dir = tmp_path / "graphs"
    _write_graph(graphs_dir)
    cp_path = tmp_path / "cp.sqlite"
    gov_path = tmp_path / "gov.sqlite"

    dispatcher = Dispatcher(lambda: CheckpointStore(cp_path), graphs_dir, quiet=True)
    assert dispatcher.governance_factory is None
    gov_factory = lambda: AgentGovernanceStore(gov_path)
    server = make_server(
        lambda: CheckpointStore(cp_path),
        "127.0.0.1",
        0,
        None,
        dispatcher=dispatcher,
        agent_governance_factory=gov_factory,
    )
    try:
        assert dispatcher.governance_factory is gov_factory
    finally:
        server.server_close()


def test_dag_child_assignee_agent_id_blocked_on_start_and_resume(tmp_path: Path) -> None:
    graphs_dir = tmp_path / "graphs"
    graph = _write_graph(graphs_dir)
    cp_path = tmp_path / "cp.sqlite"
    gov_path = tmp_path / "gov.sqlite"

    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("dag-worker", "quarantined", actor="tester")
    finally:
        gov.close()

    dispatcher = Dispatcher(
        lambda: CheckpointStore(cp_path),
        graphs_dir,
        max_concurrent=4,
        quiet=True,
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )

    with pytest.raises(DispatchRefused) as exc_start:
        dispatcher.start(
            {
                "graph": "w60-minimal.json",
                "inputs": {"assignee_agent_id": "dag-worker"},
                "dry_run": True,
            }
        )
    assert exc_start.value.status == 409
    assert exc_start.value.extra.get("agent_id") == "dag-worker"

    # Seed a FAILED DAG child run carrying assignee_agent_id -> resume must also be refused
    cp = CheckpointStore(cp_path)
    try:
        cp.create_run(
            "dag-child-1",
            graph["graph"],
            graph_sha256(graph),
            {"assignee_agent_id": "dag-worker"},
            dry_run=True,
        )
        cp.set_run_status("dag-child-1", "FAILED", None, None, None)
    finally:
        cp.close()

    with pytest.raises(DispatchRefused) as exc_resume:
        dispatcher.resume("dag-child-1", {})
    assert exc_resume.value.status == 409
    assert exc_resume.value.extra.get("agent_id") == "dag-worker"


def test_schedule_with_max_inputs_cannot_drop_agent_id(tmp_path: Path) -> None:
    graphs_dir = tmp_path / "graphs"
    _write_graph(graphs_dir)
    cp_path = tmp_path / "cp.sqlite"
    wb_path = tmp_path / "wb.sqlite"
    gov_path = tmp_path / "gov.sqlite"
    _seed_agent(wb_path, "agent-w60")

    dispatcher = Dispatcher(
        lambda: CheckpointStore(cp_path),
        graphs_dir,
        max_concurrent=4,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(wb_path),
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )
    scheduler = Scheduler(lambda: SqliteWorkbenchStore(wb_path), dispatcher, quiet=True)
    full_inputs = {f"k_{i}": f"v{i}" for i in range(MAX_INPUTS)}
    fake_schedule = {
        "schedule_id": "sc-full",
        "graph_id": "w60-minimal.json",
        "agent_id": "agent-w60",
        "payload": {"inputs": full_inputs, "dry_run": True},
    }
    # F-09 (W61): agent_id is passed explicitly to Dispatcher.start(..., agent_id=...)
    # rather than stuffed as a 33rd key into inputs, so a 32-input schedule succeeds
    # while still enforcing governance on agent_id.
    res = scheduler._start(fake_schedule, "run-full-inputs")
    assert res["status"] == "RUNNING"
    dispatcher.join(5.0)

    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-w60", "quarantined", actor="tester")
    finally:
        gov.close()
    with pytest.raises(DispatchRefused) as exc_info:
        scheduler._start(fake_schedule, "run-full-inputs-blocked")
    assert exc_info.value.status == 409
    assert exc_info.value.extra.get("agent_id") == "agent-w60"


def test_entrypoint_heartbeat_bypasses_proxy_and_exec_mode_injects_proxy_auth(tmp_path: Path) -> None:
    text = ENTRYPOINT.read_text(encoding="utf-8")
    assert "curl --noproxy '*'" in text

    token_file = tmp_path / "box-token"
    raw_token = "chbx1.execpayload.execsig"
    token_file.write_text(raw_token, encoding="utf-8")
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HUB_BOX_TOKEN_FILE": str(token_file),
        "HTTP_PROXY": "http://127.0.0.1:8118",
        "HTTPS_PROXY": "http://127.0.0.1:8118",
    }
    proc = subprocess.run(
        [
            str(ENTRYPOINT),
            "--exec",
            "python3",
            "-c",
            'import json, os; print(json.dumps({k: os.environ.get(k) for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy")}))',
        ],
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert raw_token not in proc.stderr
    out = json.loads(proc.stdout.strip())
    assert out["HTTP_PROXY"] == f"http://box:{raw_token}@127.0.0.1:8118"
    assert out["HTTPS_PROXY"] == f"http://box:{raw_token}@127.0.0.1:8118"


# --- 2. agent-box-entrypoint.sh proxy auth injection & E2E BoxEgressProxyServer ---


def _run_configure_proxy_auth(env_overrides: dict[str, str]) -> subprocess.CompletedProcess[str]:
    env = {
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "HOME": os.environ.get("HOME", "/tmp"),
        **env_overrides,
    }
    script = (
        f'source "{ENTRYPOINT}"\n'
        "configure_proxy_auth\n"
        'python3 -c \'import json, os; print(json.dumps({k: os.environ.get(k) for k in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy")}))\'\n'
    )
    return subprocess.run(
        ["bash", "-c", script],
        env=env,
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )


def test_entrypoint_rewrites_proxy_env_with_url_encoded_token_without_logging(tmp_path: Path) -> None:
    token_file = tmp_path / "box-token"
    raw_token = "chbx1.payload+with/chars=.sig=="
    token_file.write_text(f"{raw_token}\n", encoding="utf-8")

    # 1. Rewrites HTTP_PROXY / HTTPS_PROXY and mirrors lowercase http_proxy / https_proxy
    proc = _run_configure_proxy_auth(
        {
            "HUB_BOX_TOKEN_FILE": str(token_file),
            "HTTP_PROXY": "http://127.0.0.1:8118",
            "HTTPS_PROXY": "http://proxy.internal:8443",
        }
    )
    assert proc.returncode == 0, proc.stderr
    assert raw_token not in proc.stderr
    data = json.loads(proc.stdout.strip())
    encoded = urllib.parse.quote(raw_token, safe="")
    assert data["HTTP_PROXY"] == f"http://box:{encoded}@127.0.0.1:8118"
    assert data["http_proxy"] == f"http://box:{encoded}@127.0.0.1:8118"
    assert data["HTTPS_PROXY"] == f"http://box:{encoded}@proxy.internal:8443"
    assert data["https_proxy"] == f"http://box:{encoded}@proxy.internal:8443"

    # 2. Preserves proxy URL that already carries userinfo
    proc_existing = _run_configure_proxy_auth(
        {
            "HUB_BOX_TOKEN_FILE": str(token_file),
            "HTTP_PROXY": "http://custom:secret@127.0.0.1:8118",
        }
    )
    assert proc_existing.returncode == 0
    data_existing = json.loads(proc_existing.stdout.strip())
    assert data_existing["HTTP_PROXY"] == "http://custom:secret@127.0.0.1:8118"

    # 3. Leaves env untouched when token file is absent
    proc_absent = _run_configure_proxy_auth(
        {
            "HUB_BOX_TOKEN_FILE": str(tmp_path / "does-not-exist"),
            "HTTP_PROXY": "http://127.0.0.1:8118",
        }
    )
    assert proc_absent.returncode == 0
    data_absent = json.loads(proc_absent.stdout.strip())
    assert data_absent["HTTP_PROXY"] == "http://127.0.0.1:8118"
    assert data_absent["http_proxy"] is None


class _UpstreamEchoHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        body = json.dumps(
            {
                "ok": True,
                "path": self.path,
                "headers": {k.lower(): v for k, v in self.headers.items()},
            }
        ).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def test_entrypoint_rewritten_http_proxy_e2e_with_box_egress_proxy(tmp_path: Path) -> None:
    tokens = BoxTokens(b"z" * 32, ttl=600)
    box_token, _ = tokens.mint("bx-1234abcd", "agent-w60", run_id="run-w60")
    token_file = tmp_path / "box-token"
    token_file.write_text(box_token, encoding="utf-8")

    upstream = ThreadingHTTPServer(("127.0.0.1", 0), _UpstreamEchoHandler)
    upstream_port = upstream.server_address[1]
    threading.Thread(target=upstream.serve_forever, daemon=True).start()

    config = BrokeredEgressConfig.from_env(
        tokens,
        environ={ALLOWED_HOSTS_ENV: "127.0.0.1"},
        upstream_headers={"127.0.0.1": {"Authorization": "Bearer brokered-upstream-token"}},
        allowed_connect_ports=frozenset({upstream_port}),
        allowed_http_ports=frozenset({upstream_port}),
    )
    proxy = BoxEgressProxyServer(("127.0.0.1", 0), config)
    proxy_port = proxy.server_address[1]
    threading.Thread(target=proxy.serve_forever, daemon=True).start()

    try:
        proc = _run_configure_proxy_auth(
            {
                "HUB_BOX_TOKEN_FILE": str(token_file),
                "HTTP_PROXY": f"http://127.0.0.1:{proxy_port}",
                "HTTPS_PROXY": f"http://127.0.0.1:{proxy_port}",
            }
        )
        assert proc.returncode == 0, proc.stderr
        rewritten_proxy = json.loads(proc.stdout.strip())["HTTP_PROXY"]
        assert rewritten_proxy.startswith("http://box:")
        assert box_token not in proc.stderr

        # Ordinary Python urllib client using the exact rewritten HTTP_PROXY
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": rewritten_proxy}))
        with opener.open(f"http://127.0.0.1:{upstream_port}/hello", timeout=5) as resp:
            assert resp.status == 200
            payload = json.loads(resp.read().decode("utf-8"))
        assert payload["ok"] is True
        assert payload["path"] == "/hello"
        assert payload["headers"].get("authorization") == "Bearer brokered-upstream-token"
        assert "proxy-authorization" not in payload["headers"]

        # Non-allowlisted host returns HTTP 403
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            opener.open("http://evil.example.com/blocked", timeout=5)
        assert exc_info.value.code == 403
        err_body = json.loads(exc_info.value.read().decode("utf-8"))
        assert err_body["error"] == "host_not_allowed"

        # Also verify ordinary curl client using rewritten http_proxy/HTTP_PROXY if curl is installed
        if shutil.which("curl"):
            curl_env = {
                "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
                "HTTP_PROXY": rewritten_proxy,
                "http_proxy": rewritten_proxy,
                "NO_PROXY": "",
            }
            ok_curl = subprocess.run(
                ["curl", "-sS", "-w", "\n%{http_code}", f"http://127.0.0.1:{upstream_port}/curl"],
                env=curl_env,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            assert ok_curl.returncode == 0
            curl_body, curl_code = ok_curl.stdout.rsplit("\n", 1)
            assert curl_code.strip() == "200"
            assert json.loads(curl_body)["headers"].get("authorization") == "Bearer brokered-upstream-token"

            deny_curl = subprocess.run(
                ["curl", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "http://evil.example.com/curl"],
                env=curl_env,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            assert deny_curl.stdout.strip() == "403"

        # Verify HTTPS_PROXY CONNECT tunnel using the rewritten HTTPS_PROXY userinfo
        rewritten_https_proxy = json.loads(proc.stdout.strip())["HTTPS_PROXY"]
        parsed = urllib.parse.urlsplit(rewritten_https_proxy)
        assert parsed.username == "box"
        decoded_pass = urllib.parse.unquote(parsed.password or "")
        basic_hdr = "Basic " + base64.b64encode(f"{parsed.username}:{decoded_pass}".encode("utf-8")).decode("ascii")

        conn_ok = http.client.HTTPConnection(parsed.hostname or "127.0.0.1", parsed.port or proxy_port, timeout=5)
        try:
            conn_ok.set_tunnel("127.0.0.1", upstream_port, headers={"Proxy-Authorization": basic_hdr})
            conn_ok.request("GET", "/connect-ok")
            resp_ok = conn_ok.getresponse()
            assert resp_ok.status == 200
            body_ok = json.loads(resp_ok.read().decode("utf-8"))
            assert body_ok["ok"] is True
            assert body_ok["path"] == "/connect-ok"
        finally:
            conn_ok.close()

        conn_deny = http.client.HTTPConnection(parsed.hostname or "127.0.0.1", parsed.port or proxy_port, timeout=5)
        try:
            conn_deny.request("CONNECT", "evil.example.com:443", headers={"Proxy-Authorization": basic_hdr})
            resp_deny = conn_deny.getresponse()
            assert resp_deny.status == 403
        finally:
            conn_deny.close()
    finally:
        proxy.shutdown()
        proxy.server_close()
        upstream.shutdown()
        upstream.server_close()
