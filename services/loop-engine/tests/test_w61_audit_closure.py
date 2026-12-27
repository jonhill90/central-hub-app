"""Wave 61 backend P0/P1 & security closure regression tests.

Covers F-02, F-03, F-05, F-06, F-07, F-08, F-09, F-11, F-12 backend, F-15, and F-17
from ZERO_TRUST_AUDIT_2026-12-27.md.
"""

from __future__ import annotations

import datetime
import http.client
import json
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pytest

from loop_engine import pack_actions, preferences, trust_ledger
from loop_engine.agent_governance import AgentGovernanceStore
from loop_engine.api import make_server
from loop_engine.box_auth import BoxTokens
from loop_engine.box_egress_proxy import (
    ALLOWED_HOSTS_ENV,
    UPSTREAM_HEADERS_FILE_ENV,
    UPSTREAM_HEADERS_JSON_ENV,
    BoxEgressProxyServer,
    BrokeredEgressConfig,
)
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import MAX_INPUTS, Dispatcher, DispatchRefused
from loop_engine.pack_actions import PackActionExecutor
from loop_engine.pack_telemetry import PackTelemetryStore
from loop_engine.providers import NodeRequest
from loop_engine.scheduler import Scheduler
from loop_engine.screen_takeovers import ScreenTakeoverStore
from loop_engine.trigger_bus import TriggerBus
from loop_engine.trigger_subscribers import (
    TRIGGERS_DRY_RUN_ENV,
    TriggerSubscriberManager,
    triggers_dry_run_from_env,
)
from loop_engine.workbench import SqliteWorkbenchStore
from loop_engine.workbench_live import ReplyArtifact, WorkbenchNodeExecutor, _Refused
from loop_engine.x_radar import XRadarStore, distill_x_item

MINIMAL_GRAPH: dict[str, Any] = {
    "format": "loop-engine-graph/v1",
    "graph": "w61-minimal/v1",
    "description": "Minimal graph for W61 tests",
    "entry": "step1",
    "nodes": [
        {"id": "step1", "kind": "script", "description": "No-op script", "check": "w61_noop"},
        {"id": "done", "kind": "deliver", "description": "Delivered", "action": "deliver"},
        {"id": "failed", "kind": "abort", "description": "Aborted", "reason": "failed"},
    ],
    "edges": [
        {"from": "step1", "to": "done", "on": "PASS"},
        {"from": "step1", "to": "failed", "on": "FAIL"},
        {"from": "step1", "to": "failed", "on": "BLOCKED"},
    ],
}

AGENT_GRAPH: dict[str, Any] = {
    "format": "loop-engine-graph/v1",
    "graph": "w61-agent/v1",
    "description": "Graph with node-assigned agent",
    "entry": "work",
    "connections": {"omniroute": {"adapter": "openai-compatible", "description": "Test connection"}},
    "nodes": [
        {
            "id": "work",
            "kind": "worker",
            "description": "Run worker",
            "runner": {"connection": "omniroute", "model": "operator"},
            "agent": "agent-node-1",
        },
        {"id": "gate", "kind": "script", "description": "Verify", "check": "w61_noop"},
        {"id": "done", "kind": "deliver", "description": "Delivered", "action": "deliver"},
        {"id": "failed", "kind": "abort", "description": "Aborted", "reason": "failed"},
    ],
    "edges": [
        {"from": "work", "to": "gate"},
        {"from": "gate", "to": "done", "on": "PASS"},
        {"from": "gate", "to": "failed", "on": "FAIL"},
        {"from": "gate", "to": "failed", "on": "BLOCKED"},
    ],
}


def _http_json(base_url: str, method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        f"{base_url}{path}",
        data=data,
        method=method,
        headers={"Content-Type": "application/json"} if data is not None else {},
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


# --- F-03: Safe shallow path helpers ---


def test_default_ledger_and_preferences_paths_no_index_error(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv("TRUSTED_LEDGER_PATH", raising=False)
    monkeypatch.delenv("HUB_TRUST_LEDGER_PATH", raising=False)
    monkeypatch.delenv(preferences.PREFERENCES_PATH_ENV, raising=False)

    # Simulate shallow container path (/app/src/loop_engine/mod.py -> only 4 parents)
    monkeypatch.setattr(trust_ledger, "__file__", "/app/src/loop_engine/trust_ledger.py")
    monkeypatch.setattr(preferences, "__file__", "/app/src/loop_engine/preferences.py")

    lp = trust_ledger._default_ledger_path()
    pp = preferences._default_preferences_path()
    assert isinstance(lp, Path)
    assert isinstance(pp, Path)

    custom_ledger = tmp_path / "ledger.json"
    monkeypatch.setenv("TRUSTED_LEDGER_PATH", str(custom_ledger))
    assert trust_ledger._default_ledger_path() == custom_ledger


# --- F-05 & F-08: Egress proxy port restriction, cred scoping, and env JSON/file loading ---


def test_egress_config_from_env_json_and_file(tmp_path: Path) -> None:
    tokens = BoxTokens(b"k" * 32)
    cfg_json = BrokeredEgressConfig.from_env(
        tokens,
        environ={
            ALLOWED_HOSTS_ENV: "api.example.test",
            UPSTREAM_HEADERS_JSON_ENV: json.dumps(
                {"api.example.test": {"Authorization": "Bearer secret-from-env"}}
            ),
        },
    )
    assert cfg_json.headers_for_host("api.example.test", scheme="https", port=443) == {
        "Authorization": "Bearer secret-from-env"
    }
    # Never inject HTTPS creds over plain HTTP or non-standard ports
    assert cfg_json.headers_for_host("api.example.test", scheme="http", port=80) == {}
    assert cfg_json.headers_for_host("api.example.test", scheme="https", port=8443) == {}

    hdr_file = tmp_path / "headers.json"
    hdr_file.write_text(
        json.dumps({"https://api.example.test:8443": {"X-Api-Key": "scoped-8443"}}),
        encoding="utf-8",
    )
    cfg_file = BrokeredEgressConfig.from_env(
        tokens,
        environ={
            ALLOWED_HOSTS_ENV: "api.example.test",
            UPSTREAM_HEADERS_FILE_ENV: str(hdr_file),
        },
    )
    assert cfg_file.headers_for_host("api.example.test", scheme="https", port=8443) == {
        "X-Api-Key": "scoped-8443"
    }
    assert cfg_file.headers_for_host("api.example.test", scheme="https", port=443) == {}
    assert cfg_file.headers_for_host("api.example.test", scheme="http", port=8443) == {}


def test_egress_proxy_blocks_disallowed_http_port_and_cleartext_secret() -> None:
    tokens = BoxTokens(b"z" * 32)
    token, _ = tokens.mint("bx-1234abcd", "agent-a", run_id="run-1")
    config = BrokeredEgressConfig.from_env(
        tokens,
        environ={
            ALLOWED_HOSTS_ENV: "api.example.test",
            UPSTREAM_HEADERS_JSON_ENV: json.dumps(
                {"api.example.test": {"Authorization": "Bearer top-secret"}}
            ),
        },
    )
    proxy = BoxEgressProxyServer(("127.0.0.1", 0), config)
    proxy_port = proxy.server_address[1]
    t = threading.Thread(target=proxy.serve_forever, daemon=True)
    t.start()
    try:
        conn = http.client.HTTPConnection("127.0.0.1", proxy_port, timeout=5)
        try:
            # Non-allowlisted port on plain HTTP must be rejected with 403
            conn.request(
                "GET",
                "http://api.example.test:8080/data",
                headers={"Proxy-Authorization": f"Bearer {token}"},
            )
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            assert resp.status == 403
            assert body["error"] == "connect_port_not_allowed"

            # Plain HTTP port 80 must refuse to leak HTTPS-scoped brokered secret
            conn.request(
                "GET",
                "http://api.example.test/data",
                headers={"Proxy-Authorization": f"Bearer {token}"},
            )
            resp = conn.getresponse()
            body = json.loads(resp.read().decode("utf-8"))
            assert resp.status == 403
            assert body["error"] == "https_required_for_brokered_secret"
        finally:
            conn.close()
    finally:
        proxy.shutdown()
        proxy.server_close()


# --- F-07: Governance gate blocks graph-node & fallback agents ---


def test_dispatcher_blocks_node_assigned_stopped_agent(tmp_path: Path) -> None:
    graphs_dir = tmp_path / "graphs"
    graphs_dir.mkdir()
    (graphs_dir / "agent.json").write_text(json.dumps(AGENT_GRAPH), encoding="utf-8")
    gov_path = tmp_path / "gov.sqlite"
    cp_path = tmp_path / "cp.sqlite"

    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-node-1", "quarantined", actor="tester")
    finally:
        gov.close()

    dispatcher = Dispatcher(
        lambda: CheckpointStore(cp_path),
        graphs_dir,
        max_concurrent=2,
        quiet=True,
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )

    with pytest.raises(DispatchRefused) as exc_info:
        dispatcher.start({"graph": "agent.json", "inputs": {}, "dry_run": True})
    assert exc_info.value.status == 409
    assert exc_info.value.extra.get("agent_id") == "agent-node-1"


def test_workbench_live_executor_blocks_quarantined_agent(tmp_path: Path) -> None:
    wb_path = tmp_path / "wb.sqlite"
    gov_path = tmp_path / "gov.sqlite"
    with SqliteWorkbenchStore(wb_path) as wb:
        wb.upsert_agent(
            {
                "agent_id": "agent-node-1",
                "display_name": "Node 1",
                "role": "builder",
                "box_runtime": "k8s-job",
                "box_target": "c1",
                "box_gui_vnc": False,
            },
            mode="upsert",
            actor="tester",
        )
    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-node-1", "hard_kill", actor="tester")
    finally:
        gov.close()

    executor = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(wb_path),
        gate=None,  # type: ignore[arg-type]
        artifact=ReplyArtifact(),
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )
    req = NodeRequest(
        run_id="r-w61",
        node_id="work",
        kind="worker",
        round_num=1,
        agent="agent-node-1",
        inputs={},
    )
    with pytest.raises(_Refused) as exc_info:
        executor._call(req)
    assert exc_info.value.code == "agent_stopped"
    assert exc_info.value.extra.get("state") == "hard_kill"


# --- F-09: Scheduler 32-input regression ---


def test_scheduler_allows_full_32_inputs_without_overflow(tmp_path: Path) -> None:
    graphs_dir = tmp_path / "graphs"
    graphs_dir.mkdir()
    (graphs_dir / "min.json").write_text(json.dumps(MINIMAL_GRAPH), encoding="utf-8")
    wb_path = tmp_path / "wb.sqlite"
    cp_path = tmp_path / "cp.sqlite"
    gov_path = tmp_path / "gov.sqlite"

    with SqliteWorkbenchStore(wb_path) as wb:
        wb.upsert_agent(
            {
                "agent_id": "agent-32",
                "display_name": "Agent 32",
                "role": "builder",
                "box_runtime": "k8s-job",
                "box_target": "c1",
                "box_gui_vnc": False,
            },
            mode="upsert",
            actor="tester",
        )

    dispatcher = Dispatcher(
        lambda: CheckpointStore(cp_path),
        graphs_dir,
        max_concurrent=2,
        quiet=True,
        workbench_factory=lambda: SqliteWorkbenchStore(wb_path),
        governance_factory=lambda: AgentGovernanceStore(gov_path),
    )
    scheduler = Scheduler(
        lambda: SqliteWorkbenchStore(wb_path),
        dispatcher,
        enabled=True,
        quiet=True,
    )
    full_inputs = {f"k{i}": f"v{i}" for i in range(MAX_INPUTS)}
    with SqliteWorkbenchStore(wb_path) as wb:
        sched = scheduler.create(
            wb,
            {
                "name": "W61 32-input schedule",
                "graph_id": "min.json",
                "agent_id": "agent-32",
                "interval_seconds": 60,
                "enabled": True,
                "payload": {"dry_run": True, "inputs": full_inputs},
            },
            actor="tester",
        )
        res = scheduler.trigger(wb, sched["schedule_id"], actor="tester")
    assert res["status"] == "RUNNING"
    dispatcher.join(5.0)

    # Owner agent_id persisted in created event (not inside 32-key inputs)
    with CheckpointStore(cp_path) as cp:
        run_rec = cp.get_run(res["run_id"])
        assert run_rec is not None
        assert len(run_rec.inputs) == MAX_INPUTS
        assert "agent_id" not in run_rec.inputs
        created_events = [e for e in cp.events(res["run_id"]) if e["kind"] == "created"]
        assert len(created_events) == 1
        assert created_events[0]["body"].get("owner_agent_id") == "agent-32"
        # Create a resumable FAILED run with 32 inputs and owner_agent_id to verify resume() governance
        resume_id = "w61-resume-owner-check"
        cp.create_run(
            resume_id,
            run_rec.graph_id,
            run_rec.graph_sha256,
            full_inputs,
            dry_run=True,
            owner_agent_id="agent-32",
        )
        cp.set_run_status(resume_id, "FAILED", None, None, None)

    gov = AgentGovernanceStore(gov_path)
    try:
        gov.set_stop_state("agent-32", "quarantined", actor="tester")
    finally:
        gov.close()

    with pytest.raises(DispatchRefused) as exc_info:
        dispatcher.resume(resume_id, {})
    assert exc_info.value.status == 409
    assert exc_info.value.extra.get("agent_id") == "agent-32"


# --- F-02: Writable authored graphs dir ---


def test_authored_graphs_dir_overrides_readonly_builtin(tmp_path: Path) -> None:
    builtin_dir = tmp_path / "builtin"
    authored_dir = tmp_path / "authored"
    builtin_dir.mkdir()
    (builtin_dir / "shared.json").write_text(json.dumps(MINIMAL_GRAPH), encoding="utf-8")

    dispatcher = Dispatcher(
        lambda: CheckpointStore(tmp_path / "cp.sqlite"),
        builtin_dir,
        max_concurrent=2,
        quiet=True,
        authored_graphs_dir=authored_dir,
    )
    server = make_server(
        lambda: CheckpointStore(tmp_path / "cp.sqlite"),
        "127.0.0.1",
        0,
        token=None,
        quiet=True,
        dispatcher=dispatcher,
    )
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        base_url = f"http://127.0.0.1:{port}"
        authored_graph = dict(MINIMAL_GRAPH)
        authored_graph["description"] = "Authored override description"
        status, body = _http_json(
            base_url,
            "POST",
            "/api/v1/graphs",
            {"filename": "shared.json", "graph": authored_graph},
        )
        assert status == 201
        assert body["saved"] is True
        assert (authored_dir / "shared.json").is_file()
        # Built-in copy remains untouched
        builtin_loaded = json.loads((builtin_dir / "shared.json").read_text(encoding="utf-8"))
        assert builtin_loaded["description"] == MINIMAL_GRAPH["description"]
        # Dispatcher resolves authored override
        loaded = dispatcher.load("shared.json")
        assert loaded["description"] == "Authored override description"
    finally:
        server.shutdown()
        server.server_close()


# --- F-11: HUB_TRIGGERS_DRY_RUN env configurability ---


def test_triggers_dry_run_env_config(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv(TRIGGERS_DRY_RUN_ENV, raising=False)
    assert triggers_dry_run_from_env() is True

    monkeypatch.setenv(TRIGGERS_DRY_RUN_ENV, "false")
    assert triggers_dry_run_from_env() is False

    bus = TriggerBus(tmp_path / "bus.sqlite")
    try:
        mgr = TriggerSubscriberManager(bus)
        subs = mgr.list_subscriptions()["subscriptions"]
        assert subs
        assert all(s["dry_run"] is False for s in subs)
    finally:
        bus.close()


# --- F-15: X-Radar dismissal prefix stripping ---


def test_x_radar_dismissal_prefix_suppresses_matching_post(tmp_path: Path) -> None:
    store = XRadarStore(tmp_path / "x.sqlite")
    try:
        card = distill_x_item(
            {
                "url": "https://x.com/user/status/1234567890",
                "author": "Alice",
                "handle": "alice",
                "text": "Introducing MegaFramework for agent loops and evals!",
            },
            store=store,
            preferences={
                "suppress_terms": ["x-radar dismissed: Introducing MegaFramework"],
            },
            fetch_remote=False,
        )
        assert card["bucket"] == "noise"
        assert any(r.startswith("pref_suppress:introducing megaframework") for r in card["reasons"])
    finally:
        store.close()


# --- F-17: pack_actions env var precedence ---


def test_pack_actions_prefers_hub_brain_db_path() -> None:
    ex = PackActionExecutor(
        env={
            "HUB_BRAIN_DB_PATH": "/custom/primary.sqlite",
            "HUB_BRAIN_DB": "/custom/fallback.sqlite",
        }
    )
    assert pack_actions._resolve_memory_db(ex) == Path("/custom/primary.sqlite")

    ex_fallback = PackActionExecutor(
        env={"HUB_BRAIN_DB": "/custom/fallback.sqlite"}
    )
    assert pack_actions._resolve_memory_db(ex_fallback) == Path("/custom/fallback.sqlite")


# --- F-06 & F-12 backend: Events compat schema + screen takeovers API ---


def test_events_compat_and_screen_takeovers_api(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("LOOP_ENGINE_DATA_DIR", str(tmp_path / "w44"))
    bus = TriggerBus(tmp_path / "triggers.sqlite")
    server = make_server(
        lambda: CheckpointStore(tmp_path / "cp.sqlite"),
        "127.0.0.1",
        0,
        token=None,
        quiet=True,
        trigger_bus=bus,
        pack_telemetry=PackTelemetryStore(),
    )
    port = server.server_address[1]
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        base_url = f"http://127.0.0.1:{port}"

        # F-06: Both hub-mcp compat schema and canonical schema accepted without 400
        st1, b1 = _http_json(
            base_url,
            "POST",
            "/api/v1/events/emit",
            {"topic": "wave/update", "summary": "W61 started", "source": "hub-mcp", "payload": {"wave": 61}},
        )
        assert st1 == 201
        assert b1["event_type"] == "wave.update"

        st2, b2 = _http_json(base_url, "GET", "/api/v1/events/recent?topic=wave/update&limit=5")
        assert st2 == 200
        assert b2["count"] >= 1

        # F-12 backend: Acquire, list, release screen takeover lease
        st_acq, acq = _http_json(
            base_url,
            "POST",
            "/api/v1/screens/tile-box-1/takeover",
            {"reason": "manual debug", "ttl_seconds": 300},
        )
        assert st_acq == 200
        assert acq["tile_id"] == "tile-box-1"
        assert acq["reason"] == "manual debug"

        st_list, listed = _http_json(base_url, "GET", "/api/v1/screens/takeovers")
        assert st_list == 200
        assert listed["count"] == 1
        assert listed["takeovers"][0]["tile_id"] == "tile-box-1"

        st_del, deleted = _http_json(base_url, "DELETE", "/api/v1/screens/tile-box-1/takeover")
        assert st_del == 200
        assert deleted["released"] is True

        st_list2, listed2 = _http_json(base_url, "GET", "/api/v1/screens/takeovers")
        assert st_list2 == 200
        assert listed2["count"] == 0

        # Verify audit events emitted on trigger bus
        recent = bus.list_recent(limit=20)
        event_types = {ev["event_type"] for ev in recent["events"]}
        assert "screen.takeover.acquired" in event_types
        assert "screen.takeover.released" in event_types

        # Verify screen takeover audit events persisted in harness_events store (F-12)
        st_he, he_body = _http_json(
            base_url, "GET", "/api/v1/workbench/harness/events?harness=loop-engine&limit=20"
        )
        assert st_he == 200
        takeover_events = [ev for ev in he_body["events"] if ev["event_type"] == "screen_takeover"]
        actions = {ev["metadata"]["action"] for ev in takeover_events if isinstance(ev.get("metadata"), dict)}
        assert "acquired" in actions
        assert "released" in actions
    finally:
        server.shutdown()
        server.server_close()
        bus.close()


def test_screen_takeover_store_expiry(tmp_path: Path) -> None:
    store = ScreenTakeoverStore(tmp_path / "takeovers.sqlite")
    try:
        store.acquire("tile-1", actor="jon", reason="test", ttl_seconds=60)
        assert len(store.list_active()) == 1
        # Force expiry in DB
        past = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(minutes=5)).isoformat().replace("+00:00", "Z")
        store._conn.execute("UPDATE screen_takeovers SET expires_at = ? WHERE tile_id = 'tile-1'", (past,))
        store._conn.commit()
        assert store.list_active() == []
    finally:
        store.close()
