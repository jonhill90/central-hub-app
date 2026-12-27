"""Tests for W54-S1a: production trigger subscribers API, screen probe honesty,
PG/Valkey protocol probes, pack actions API, and graph authoring save endpoint.
"""

from __future__ import annotations

import http.client
import json
import socket
import threading
from pathlib import Path
from unittest.mock import patch

from loop_engine import api, pack_actions, pack_probes, pack_telemetry
from loop_engine.checkpoint import CheckpointStore
from loop_engine.dispatch import Dispatcher
from loop_engine.trigger_bus import TriggerBus
from loop_engine.trigger_subscribers import PRODUCTION_EVENT_TYPES, register_production_subscribers
from loop_engine.workbench import SqliteWorkbenchStore

ADMIN_TOKEN = "admin-token-0123456789abcdef"


def _http(
    port: int,
    method: str,
    path: str,
    body: dict | None = None,
    token: str | None = ADMIN_TOKEN,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict | None]:
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    req_headers: dict[str, str] = {"Accept": "application/json"}
    if token is not None:
        req_headers["Authorization"] = f"Bearer {token}"
    if headers:
        req_headers.update(headers)
    data = None
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
    conn.request(method, path, body=data, headers=req_headers)
    resp = conn.getresponse()
    raw = resp.read()
    conn.close()
    parsed = json.loads(raw.decode("utf-8")) if raw else None
    return resp.status, parsed


def _valid_graph(graph_id: str = "w54-author-test") -> dict:
    return {
        "format": "loop-engine-graph/v1",
        "graph": f"{graph_id}/v1",
        "description": "W54 authoring smoke graph.",
        "entry": "build",
        "connections": {
            "c1": {"adapter": "openai-compatible", "description": "Test model runner."},
        },
        "nodes": [
            {"id": "build", "kind": "worker", "runner": {"connection": "c1", "model": "m1"}},
            {"id": "check", "kind": "script", "check": "unit_tests"},
            {"id": "ship", "kind": "deliver", "action": "publish"},
            {"id": "stop", "kind": "abort", "reason": "check_failed"},
        ],
        "edges": [
            {"from": "build", "to": "check"},
            {"from": "check", "to": "ship", "on": "PASS"},
            {"from": "check", "to": "stop", "on": "FAIL"},
            {"from": "check", "to": "stop", "on": "BLOCKED"},
        ],
    }


def _serve_one_shot(reply_bytes: bytes) -> tuple[int, threading.Thread, list[bytes]]:
    received: list[bytes] = []
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    srv.settimeout(3.0)
    port = srv.getsockname()[1]

    def _run() -> None:
        try:
            conn, _addr = srv.accept()
            with conn:
                conn.settimeout(2.0)
                received.append(conn.recv(128))
                conn.sendall(reply_bytes)
        finally:
            srv.close()

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return port, t, received


def test_screen_probe_honesty_never_fakes_session_from_cli(monkeypatch) -> None:
    monkeypatch.setattr(pack_probes.shutil, "which", lambda name: "/usr/bin/ttyd" if name == "ttyd" else None)
    monkeypatch.setattr(pack_probes, "_run_cmd", lambda _argv, _timeout: (0, "ttyd version 1.7.7", "", 2))
    monkeypatch.delenv("TTYD_URL", raising=False)
    res = pack_probes.run_declarative_probe("ttyd-terminal", pack_probes.PROBE_SPECS["ttyd-terminal"], 0.5)
    assert res["status"] == "unconfigured"
    assert res["cli_ready"] is True
    assert res["service_live"] is False
    assert res["mode"] == "terminal"
    assert res["session_active"] is False
    assert res["embed_url"] is None
    assert res["sessions"] == []

    # Even if TTYD_URL is set, an unreachable endpoint must NOT mark session_active.
    monkeypatch.setenv("TTYD_URL", "http://127.0.0.1:1")
    with patch.object(pack_probes, "_call_http_get_json", return_value=(None, None, "ConnectionRefusedError", 1)):
        res_down = pack_probes.run_declarative_probe("ttyd-terminal", pack_probes.PROBE_SPECS["ttyd-terminal"], 0.5)
    assert res_down["status"] == "offline"
    assert res_down["cli_ready"] is True
    assert res_down["service_live"] is False
    assert res_down["session_active"] is False
    assert res_down["sessions"] == []

    # Genuine HTTP readiness marks session_active True with session metadata.
    monkeypatch.setenv("TTYD_URL", "http://127.0.0.1:7681")
    with patch.object(pack_probes, "_call_http_get_json", return_value=(200, None, "", 4)):
        res_up = pack_probes.run_declarative_probe("ttyd-terminal", pack_probes.PROBE_SPECS["ttyd-terminal"], 0.5)
    assert res_up["status"] == "live"
    assert res_up["service_live"] is True
    assert res_up["session_active"] is True
    assert len(res_up["sessions"]) == 1
    assert res_up["sessions"][0]["mode"] == "terminal"


def test_pack_telemetry_preserves_screen_metadata(tmp_path: Path) -> None:
    store = pack_telemetry.PackTelemetryStore(path=tmp_path / "tel.json", ttl_seconds=60.0)
    receipt = store.record_snapshot({
        "worker_id": "w1",
        "packs": [
            {
                "pack_id": "ttyd-terminal",
                "status": "live",
                "latency_ms": 5,
                "summary": "ttyd reachable",
                "mode": "terminal",
                "session_active": True,
                "cli_ready": True,
                "service_live": True,
                "embed_url": "https://terminal.example.test/",
                "sessions": [{"id": "s1", "mode": "terminal", "active": True, "embed_url": "https://terminal.example.test/"}],
                "metrics": [],
                "items": [],
            }
        ],
    })
    assert receipt["accepted"] == 1
    snap = store.get_pack_telemetry("ttyd-terminal")
    assert snap is not None
    assert snap["mode"] == "terminal"
    assert snap["cli_ready"] is True
    assert snap["service_live"] is True
    assert len(snap["sessions"]) == 1
    assert snap["sessions"][0]["id"] == "s1"


def test_pg_and_valkey_protocol_probes(monkeypatch) -> None:
    pg_port, pg_thread, pg_seen = _serve_one_shot(b"S")
    monkeypatch.setenv("POSTGRES_URL", f"postgres://127.0.0.1:{pg_port}/db")
    pg_res = pack_probes.run_declarative_probe("postgresql-facts", pack_probes.PROBE_SPECS["postgresql-facts"], 1.0)
    pg_thread.join(timeout=2.0)
    assert pg_res["status"] == "live"
    assert pg_res["service_live"] is True
    assert pg_seen[0] == b"\x00\x00\x00\x08\x04\xd2\x16\x2f"

    pg_bad_port, pg_bad_thread, _ = _serve_one_shot(b"X")
    monkeypatch.setenv("POSTGRES_URL", f"postgres://127.0.0.1:{pg_bad_port}/db")
    pg_bad = pack_probes.run_declarative_probe("postgresql-facts", pack_probes.PROBE_SPECS["postgresql-facts"], 1.0)
    pg_bad_thread.join(timeout=2.0)
    assert pg_bad["status"] == "degraded"
    assert pg_bad["service_live"] is False

    vk_port, vk_thread, vk_seen = _serve_one_shot(b"+PONG\r\n")
    monkeypatch.setenv("VALKEY_URL", f"redis://127.0.0.1:{vk_port}/0")
    vk_res = pack_probes.run_declarative_probe("valkey", pack_probes.PROBE_SPECS["valkey"], 1.0)
    vk_thread.join(timeout=2.0)
    assert vk_res["status"] == "live"
    assert vk_res["service_live"] is True
    assert vk_seen[0] == b"PING\r\n"

    vk_auth_port, vk_auth_thread, _ = _serve_one_shot(b"-NOAUTH Authentication required.\r\n")
    monkeypatch.setenv("VALKEY_URL", f"redis://127.0.0.1:{vk_auth_port}/0")
    vk_auth = pack_probes.run_declarative_probe("valkey", pack_probes.PROBE_SPECS["valkey"], 1.0)
    vk_auth_thread.join(timeout=2.0)
    assert vk_auth["status"] == "live"
    assert vk_auth["service_live"] is True


def test_http_triggers_subscriptions_and_test_fire_with_dedup(tmp_path: Path) -> None:
    db = tmp_path / "hub.db"
    bus = TriggerBus(tmp_path / "triggers.db")
    dispatched: list[dict] = []

    def _fake_dispatch(body: dict, actor: str | None) -> dict:
        dispatched.append({"body": body, "actor": actor})
        return {"run_id": body["run_id"], "graph_id": body["graph"]}

    manager = register_production_subscribers(bus, dispatch_fn=_fake_dispatch)
    server = api.make_server(
        lambda: CheckpointStore(db),
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        quiet=True,
        trigger_bus=bus,
        trigger_subscribers=manager,
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        for route in ("/triggers/subscriptions", "/api/v1/triggers/subscriptions"):
            status, body = _http(port, "GET", route)
            assert status == 200
            assert body is not None
            event_types = {s["event_type"] for s in body["subscriptions"]}
            assert event_types == set(PRODUCTION_EVENT_TYPES)
            assert body["count"] == len(PRODUCTION_EVENT_TYPES)

        fire_payload = {
            "event_type": "pr.merged",
            "idempotency_key": "pr-205-merge",
            "payload": {"pr": 205, "repo": "example/app"},
        }
        status1, res1 = _http(port, "POST", "/triggers/test-fire", fire_payload)
        assert status1 == 200
        assert res1 is not None and res1["dispatched_count"] == 1
        assert res1["deduplicated_count"] == 0

        status2, res2 = _http(port, "POST", "/api/v1/triggers/test-fire", fire_payload)
        assert status2 == 200
        assert res2 is not None and res2["dispatched_count"] == 0
        assert res2["deduplicated_count"] == 1
        assert len(dispatched) == 1
    finally:
        server.shutdown()
        server.server_close()
        bus.close()


def test_http_pack_actions_and_graph_authoring_save(tmp_path: Path) -> None:
    db = tmp_path / "hub.db"
    graphs_dir = tmp_path / "graphs"
    graphs_dir.mkdir()
    vault_dir = tmp_path / "vault"
    vault_dir.mkdir()
    (vault_dir / "note.md").write_text("# Hello W54\ncontent\n", encoding="utf-8")

    executor = pack_actions.PackActionExecutor(vault_root=vault_dir)
    dispatcher = Dispatcher(lambda: CheckpointStore(db), graphs_dir)
    server = api.make_server(
        lambda: CheckpointStore(db),
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        quiet=True,
        dispatcher=dispatcher,
        workbench_factory=lambda: SqliteWorkbenchStore(db),
        pack_actions=executor,
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        # Catalog endpoints
        st, cat = _http(port, "GET", "/api/v1/packs/actions")
        assert st == 200 and cat is not None and cat["count"] >= 10
        st, ob_cat = _http(port, "GET", "/api/v1/packs/obsidian-notebook/actions")
        assert st == 200 and ob_cat is not None and ob_cat["pack_id"] == "obsidian-notebook"

        # Execute callable action via both /api/v1/packs/... and /packs/...
        st, receipt = _http(port, "POST", "/api/v1/packs/obsidian-notebook/actions/notebook_stats", {"params": {}})
        assert st == 200 and receipt is not None
        assert receipt["ok"] is True
        assert receipt["status"] == "ok"
        assert receipt["receipt_id"].startswith("pact-")
        assert len(receipt["audit_sha256"]) == 64

        st_alias, receipt_alias = _http(port, "POST", "/packs/obsidian-notebook/actions/notebook_stats", {})
        assert st_alias == 200 and receipt_alias is not None and receipt_alias["ok"] is True

        # Unknown pack/action fails closed with 404
        st_404, _ = _http(port, "POST", "/api/v1/packs/nonexistent/actions/nope", {})
        assert st_404 == 404

        # Legacy /graphs remains read-only (405)
        st_405, _ = _http(port, "POST", "/graphs", _valid_graph("w54-legacy-405"))
        assert st_405 == 405

        # Invalid graph rejected with 400 + structured errors
        st_bad, bad_body = _http(port, "POST", "/api/v1/graphs", {"id": "bad-graph", "nodes": [], "edges": []})
        assert st_bad == 400 and bad_body is not None
        assert bad_body["valid"] is False
        assert len(bad_body["errors"]) >= 1

        # Valid DAG saved atomically via POST /api/v1/graphs
        st_ok, ok_body = _http(port, "POST", "/api/v1/graphs", _valid_graph("w54-save-one"))
        assert st_ok == 201 and ok_body is not None
        assert ok_body["saved"] is True
        assert ok_body["valid"] is True
        assert ok_body["filename"] == ok_body["file"]
        assert (graphs_dir / ok_body["filename"]).is_file()

        st_cat, cat_body = _http(port, "GET", "/api/v1/graphs")
        assert st_cat == 200 and cat_body is not None
        catalog_files = {g["name"] for g in cat_body["graphs"]}
        assert ok_body["filename"] in catalog_files

        st_ok2, ok_body2 = _http(port, "POST", "/api/v1/graphs", _valid_graph("w54-save-two"))
        assert st_ok2 == 201 and ok_body2 is not None
        assert ok_body2["filename"] == ok_body2["file"]
        assert (graphs_dir / ok_body2["filename"]).is_file()
    finally:
        server.shutdown()
        server.server_close()
