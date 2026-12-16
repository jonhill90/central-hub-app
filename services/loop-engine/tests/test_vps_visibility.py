"""VPS Paperclip live visibility tests (agents, routines, overview routes)."""
from __future__ import annotations

import datetime as dt
import json
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from loop_engine import api, paperclip
from loop_engine.connector_exec import ConnectorExecutor
from loop_engine.workbench import SqliteWorkbenchStore

KEYS = {"LOOP_ENGINE_CONNECTOR_PAPERCLIP": "pc_test_token_value_1234567890"}


def _clock() -> dt.datetime:
    return dt.datetime(2026, 12, 16, 1, 0, 0, tzinfo=dt.timezone.utc)


class _StubTransport:
    def __init__(self, responses: dict[tuple[str, str], tuple[int, dict]]):
        self.responses = responses
        self.calls: list[dict] = []

    def __call__(self, method: str, url: str, headers: dict, body: bytes | None = None):
        parsed = urllib.parse.urlparse(url)
        self.calls.append({"method": method, "path": parsed.path, "query": urllib.parse.parse_qs(parsed.query)})
        status, payload = self.responses.get((method, parsed.path), (404, {"error": "not found"}))
        return status, json.dumps(payload).encode("utf-8")


def test_paperclip_list_agents_and_routines_cut_fields(tmp_path: Path):
    store = SqliteWorkbenchStore(str(tmp_path / "wb.sqlite"), clock=_clock)
    store.create_connector({
        "id": "clip",
        "name": "Paperclip",
        "kind": "paperclip",
        "endpoint_url": "https://clip.example.test",
        "secret_ref": "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP",
        "access_mode": "read_only",
    })
    stub = _StubTransport({
        ("GET", "/api/companies/co1/agents"): (200, {
            "agents": [
                {
                    "id": "a1",
                    "name": "Builder Agent",
                    "role": "engineer",
                    "adapterType": "openclaw_gateway",
                    "status": "idle",
                    "updatedAt": "2026-12-16T00:00:00Z",
                    "secretToken": "internal-secret-value-dropped",
                }
            ]
        }),
        ("GET", "/api/companies/co1/routines"): (200, {
            "routines": [
                {
                    "id": "r1",
                    "title": "Weekly Control-Plane Audit",
                    "status": "active",
                    "assigneeAgentId": "a1",
                    "cronExpression": "0 8 * * 1",
                    "updatedAt": "2026-12-16T00:00:00Z",
                    "internalSecret": "never-pass-through",
                }
            ]
        }),
    })
    executor = ConnectorExecutor(environ={**KEYS, paperclip.ENABLED_ENV: "1"}, transport=stub)
    agents = executor.execute(store, "clip", {"action": "paperclip_list_agents", "params": {"company": "co1", "limit": 5}})
    routines = executor.execute(store, "clip", {"action": "paperclip_list_routines", "params": {"company": "co1", "limit": 5}})

    assert agents["status"] == "ok"
    assert agents["data"]["items"][0]["name"] == "Builder Agent"
    assert "secretToken" not in agents["data"]["items"][0]

    assert routines["status"] == "ok"
    assert routines["data"]["items"][0]["title"] == "Weekly Control-Plane Audit"
    assert "internalSecret" not in routines["data"]["items"][0]
    store.close()


def test_paperclip_overview_agents_routines_http_routes(tmp_path: Path):
    db_path = str(tmp_path / "wb.sqlite")
    with SqliteWorkbenchStore(db_path, clock=_clock) as store:
        store.create_connector({
            "id": "clip",
            "name": "Paperclip",
            "kind": "paperclip",
            "endpoint_url": "https://clip.example.test",
            "secret_ref": "env:LOOP_ENGINE_CONNECTOR_PAPERCLIP",
            "access_mode": "read_only",
        })

    stub = _StubTransport({
        ("GET", "/api/companies/co1/agents"): (200, {"agents": [{"id": "a1", "name": "Ops Agent", "role": "ops", "adapterType": "hermes_gateway", "status": "running", "updatedAt": "2026-12-16T01:00:00Z"}]}),
        ("GET", "/api/companies/co1/issues"): (200, {"issues": [{"id": "t1", "identifier": "HUB-1", "title": "Verify graph", "status": "in_progress", "priority": "high", "assigneeAgentId": "a1", "createdAt": "2026-12-16T00:00:00Z", "updatedAt": "2026-12-16T01:00:00Z"}]}),
        ("GET", "/api/companies/co1/routines"): (200, {"routines": [{"id": "r1", "title": "Watchdog Sweep", "status": "active", "assigneeAgentId": "a1", "cronExpression": "*/15 * * * *", "updatedAt": "2026-12-16T01:00:00Z"}]}),
    })

    env = dict(KEYS)
    executor = ConnectorExecutor(environ=env, transport=stub)
    tok = "test-token-vps-visibility-001"
    srv = api.make_server(
        tmp_path,
        host="127.0.0.1",
        port=0,
        token=tok,
        workbench_factory=lambda: SqliteWorkbenchStore(db_path, clock=_clock),
        connector_executor=executor,
    )
    port = srv.server_address[1]
    th = threading.Thread(target=srv.serve_forever, daemon=True)
    th.start()

    def call(path: str):
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"Authorization": f"Bearer {tok}"})
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    try:
        st, body = call("/workbench/paperclip/overview")
        assert (st, body["code"]) == (503, "paperclip_disabled")

        env[paperclip.ENABLED_ENV] = "1"
        env[paperclip.COMPANY_ENV] = "co1"

        st, body = call("/workbench/paperclip/agents?connector_id=clip")
        assert st == 200 and body["data"]["items"][0]["name"] == "Ops Agent"

        st, body = call("/workbench/paperclip/routines?connector_id=clip")
        assert st == 200 and body["data"]["items"][0]["title"] == "Watchdog Sweep"

        st, body = call("/workbench/paperclip/overview?limit=5")
        assert st == 200 and body["enabled"] is True
        assert body["connector_id"] == "clip"
        assert len(body["agents"]) == 1 and body["agents"][0]["status"] == "running"
        assert len(body["tasks"]) == 1 and body["tasks"][0]["identifier"] == "HUB-1"
        assert len(body["routines"]) == 1 and body["routines"][0]["title"] == "Watchdog Sweep"
    finally:
        srv.shutdown()
        srv.server_close()


def test_logged_route_preserves_paperclip_visibility_endpoints():
    assert api._logged_route("/workbench/paperclip/overview?limit=20") == "/workbench/paperclip/overview"
    assert api._logged_route("/workbench/paperclip/agents?connector_id=clip") == "/workbench/paperclip/agents"
    assert api._logged_route("/workbench/paperclip/routines?connector_id=clip") == "/workbench/paperclip/routines"
    assert api._logged_route("/workbench/paperclip/status") == "/workbench/paperclip/status"
    assert api._logged_route("/workbench/paperclip/tasks?connector_id=clip") == "/workbench/paperclip/tasks"
    assert api._logged_route("/workbench/paperclip/unknown-slug") == "/workbench/paperclip/*"
