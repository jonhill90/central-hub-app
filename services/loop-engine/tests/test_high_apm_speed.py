"""Tests for W27-S2 High-APM Speed Engine (effort_router + trigger_bus + HTTP API)."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from loop_engine import api
from loop_engine.effort_router import D0005_PILLARS, EffortRouterInvalid, route_effort
from loop_engine.trigger_bus import CORE_EVENT_TYPES, TriggerBus, TriggerBusInvalid


class _DummyCheckpointStore:
    def close(self) -> None:
        pass


def _start_api_server(
    tmp_path: Path,
    *,
    token: str = "test-bearer-token-123456",
    with_bus: bool = True,
) -> tuple[ThreadingHTTPServer, str, TriggerBus | None]:
    bus = TriggerBus(tmp_path / "events.sqlite") if with_bus else None
    handler_cls = api.make_handler(
        store_factory=_DummyCheckpointStore,  # type: ignore[arg-type]
        token=token,
        quiet=True,
        trigger_bus=bus,
    )
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address
    return server, f"http://{host}:{port}", bus


def _http_json(
    url: str,
    *,
    method: str = "GET",
    body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Accept": "application/json", **(headers or {})}
    if data is not None:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


# --- Effort Auto-Shifter tests --------------------------------------------------------------------------------------


def test_effort_router_all_complexity_tiers() -> None:
    none_res = route_effort({"description": "Fix typo in comment", "task_class": "typo", "file_count": 1})
    assert none_res["complexity_tier"] == "none"
    assert none_res["recommended_effort"] == "none"
    assert none_res["recommended_model"] == "gemini-helium-low"
    assert none_res["downshift_warning"] is None

    low_res = route_effort({"description": "Update config flag for health check", "file_count": 1})
    assert low_res["complexity_tier"] == "low"
    assert low_res["recommended_effort"] == "low"
    assert low_res["recommended_model"] == "gemini-helium-low"
    assert low_res["downshift_warning"] is None

    med_res = route_effort({"description": "Refactor adapter across modules", "file_count": 5})
    assert med_res["complexity_tier"] == "med"
    assert med_res["recommended_effort"] == "med"
    assert med_res["recommended_model"] == "gemini-helium-med"
    assert med_res["downshift_warning"] is None

    high_res = route_effort({"description": "Design distributed protocol", "novel_architecture": True})
    assert high_res["complexity_tier"] == "high"
    assert high_res["recommended_effort"] == "high"
    assert high_res["recommended_model"] == "gemini-neon"
    assert high_res["downshift_warning"] is None


def test_effort_router_downshift_warning_on_over_allocated_high() -> None:
    for payload, expected_tier in (
        ({"description": "Lint formatting", "task_class": "lint", "requested_effort": "high"}, "none"),
        ({"description": "Fix small bug in helper", "file_count": 1, "requested_effort": "high"}, "low"),
    ):
        res = route_effort(payload)
        assert res["complexity_tier"] == expected_tier
        assert res["downshift_warning"] is not None
        assert "over-allocated" in res["downshift_warning"]
        assert "downshift" in res["downshift_warning"]


def test_effort_router_has_all_d0005_pillars() -> None:
    res = route_effort({"description": "Small routine check"})
    assert set(res["pillar_checks"].keys()) == set(D0005_PILLARS)
    assert len(res["pillar_checks"]) == 8
    assert all(isinstance(v, str) and v for v in res["pillar_checks"].values())


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"requested_effort": "extreme"},
        {"file_count": -1},
        {"file_count": True},
        {"novel_architecture": "yes"},
        {"unknown_key": 123},
    ],
)
def test_effort_router_validation(bad_payload: dict) -> None:
    with pytest.raises(EffortRouterInvalid):
        route_effort(bad_payload)


# --- Trigger Bus tests ----------------------------------------------------------------------------------------------


def test_trigger_bus_sqlite_persistence_and_sync_subscribers(tmp_path: Path) -> None:
    bus = TriggerBus(tmp_path / "events.sqlite")
    seen: list[dict] = []
    wildcard_seen: list[str] = []
    try:
        bus.subscribe("worker.stopped", lambda ev: seen.append(ev))
        bus.subscribe("*", lambda ev: wildcard_seen.append(ev["event_type"]))

        for ev_type in CORE_EVENT_TYPES:
            res = bus.emit(ev_type, {"source": "test"}, actor="agent:tester")
            assert res["event_type"] == ev_type
            assert res["event_id"].startswith("tevt-")
            assert res["dispatch_ms"] < 50.0, f"expected <50ms dispatch, got {res['dispatch_ms']}ms"
            expected_subs = 2 if ev_type == "worker.stopped" else 1
            assert res["dispatched_subscribers"] == expected_subs

        assert len(seen) == 1
        assert seen[0]["event_type"] == "worker.stopped"
        assert wildcard_seen == list(CORE_EVENT_TYPES)

        recent = bus.list_recent(limit=10)
        assert recent["count"] == len(CORE_EVENT_TYPES)
        filtered = bus.list_recent(event_type="gate.passed", limit=10)
        assert filtered["count"] == 1
        assert filtered["events"][0]["event_type"] == "gate.passed"
    finally:
        bus.close()


def test_trigger_bus_validation(tmp_path: Path) -> None:
    bus = TriggerBus(tmp_path / "events.sqlite")
    try:
        with pytest.raises(TriggerBusInvalid):
            bus.emit("INVALID EVENT!", {})
        with pytest.raises(TriggerBusInvalid):
            bus.emit("worker.stopped", {"big": "x" * 20_000})
        for bad_payload in ([], "", 0, False, {"bad": float("nan")}, {"bad": float("inf")}):
            with pytest.raises(TriggerBusInvalid):
                bus.emit("worker.stopped", bad_payload)  # type: ignore[arg-type]
        with pytest.raises(TriggerBusInvalid):
            bus.list_recent(limit=0)
    finally:
        bus.close()


def test_trigger_bus_persist_first_and_subscriber_isolation(tmp_path: Path) -> None:
    bus = TriggerBus(tmp_path / "events.sqlite")
    seen: list[str] = []
    try:
        def _boom(_ev: dict) -> None:
            raise RuntimeError("subscriber crashed")

        bus.subscribe("gate.passed", _boom)
        bus.subscribe("gate.passed", lambda ev: seen.append(ev["event_id"]))

        res = bus.emit("gate.passed", {"step": 1})
        assert res["dispatched_subscribers"] == 1
        assert res["failed_subscribers"] == 1
        assert seen == [res["event_id"]]

        recent = bus.list_recent(event_type="gate.passed", limit=5)
        assert recent["count"] == 1
        assert recent["events"][0]["event_id"] == res["event_id"]
        assert recent["events"][0]["failed_subscribers"] == 1
    finally:
        bus.close()


def test_effort_router_explicit_low_class_not_escalated_by_description() -> None:
    for task_class in ("typo", "lint", "rename"):
        res = route_effort(
            {
                "task_class": task_class,
                "description": "Fix architecture diagram label spelling",
                "file_count": 1,
                "requested_effort": "high",
            }
        )
        assert res["complexity_tier"] == "none"
        assert res["downshift_warning"] is not None


def test_effort_router_inflected_stems() -> None:
    assert route_effort({"description": "architectural review"})["complexity_tier"] == "high"
    assert route_effort({"description": "migrating db"})["complexity_tier"] == "med"
    assert route_effort({"description": "integrating billing"})["complexity_tier"] == "med"
    assert route_effort({"description": "fix typos"})["complexity_tier"] == "none"


def test_cli_wires_trigger_bus(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace
    from loop_engine import cli

    db = tmp_path / "cli-events.sqlite"
    monkeypatch.setenv("LOOP_ENGINE_TRIGGER_BUS_DB", str(db))
    bus = cli._trigger_bus(SimpleNamespace(db=str(tmp_path / "fallback.sqlite")))
    try:
        res = bus.emit("intake.created", {"ok": True})
        assert res["event_type"] == "intake.created"
    finally:
        bus.close()


# --- HTTP API end-to-end tests --------------------------------------------------------------------------------------


def test_http_routing_and_events_endpoints(tmp_path: Path) -> None:
    token = "test-bearer-token-123456"
    headers = {"Authorization": f"Bearer {token}", "X-Central-Hub-Actor": "agent:w27-s2"}
    server, base_url, bus = _start_api_server(tmp_path, token=token, with_bus=True)
    received: list[dict] = []
    assert bus is not None
    bus.subscribe("verifier.passed", lambda ev: received.append(ev))

    try:
        status, routing = _http_json(
            f"{base_url}/api/v1/routing/effort",
            method="POST",
            body={"description": "Small helper fix", "task_class": "routine", "requested_effort": "high"},
            headers=headers,
        )
        assert status == 200
        assert routing["complexity_tier"] == "low"
        assert routing["recommended_model"] == "gemini-helium-low"
        assert routing["downshift_warning"] is not None
        assert set(routing["pillar_checks"].keys()) == set(D0005_PILLARS)

        status, emitted = _http_json(
            f"{base_url}/api/v1/events/emit",
            method="POST",
            body={"event_type": "verifier.passed", "payload": {"pr": 123}},
            headers=headers,
        )
        assert status == 201
        assert emitted["event_type"] == "verifier.passed"
        assert emitted["dispatched_subscribers"] == 1
        assert emitted["dispatch_ms"] < 50.0
        assert len(received) == 1

        status, bad = _http_json(
            f"{base_url}/api/v1/events/emit",
            method="POST",
            body={"event_type": "verifier.passed", "paylod": {"pr": 123}},
            headers=headers,
        )
        assert status == 400
        assert "unknown fields" in bad["error"]

        status, recent = _http_json(
            f"{base_url}/api/v1/events/recent?event_type=verifier.passed&limit=5",
            method="GET",
            headers=headers,
        )
        assert status == 200
        assert recent["count"] == 1
        assert recent["events"][0]["payload"] == {"pr": 123}
    finally:
        server.shutdown()
        server.server_close()
        bus.close()
