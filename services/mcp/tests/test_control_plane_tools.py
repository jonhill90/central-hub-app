"""Tests for opt-in hub-mcp control-plane wrappers (RB-0314 / SPEC-0108)."""

from __future__ import annotations

import pytest

from hub_mcp import control_plane, loop_control


def test_enabled_flag(monkeypatch):
    monkeypatch.delenv(control_plane.ENABLED_ENV, raising=False)
    assert control_plane.enabled() is False
    monkeypatch.setenv(control_plane.ENABLED_ENV, "true")
    assert control_plane.enabled() is False
    monkeypatch.setenv(control_plane.ENABLED_ENV, "1")
    assert control_plane.enabled() is True


def test_control_plane_routes_and_auth_flags(monkeypatch):
    calls: list[tuple[str, dict | None, bool]] = []

    def fake_control(check, path_and_body, admin=True):
        check()
        path, body = path_and_body()
        calls.append((path, body, admin))
        return {"available": True, "ok": True, "status": 200, "result": {}}

    monkeypatch.setattr(loop_control, "_control", fake_control)

    control_plane.events_emit("wave.update", "W44 started", {"wave": 44}, source="agy")
    control_plane.events_recent(limit=10, topic="wave.update")
    control_plane.preferences_list()
    control_plane.preferences_update("update", preference_id="p-1", payload={"value": "concise"})
    control_plane.preferences_update("retire", preference_id="p-1")
    control_plane.decision_cards_list(status="open", limit=15)
    control_plane.decision_cards_create("Choose DB", "Pick one", options=["sqlite", "pg"], recommended="sqlite")
    control_plane.pack_telemetry_summary()
    control_plane.harness_status()
    control_plane.capability_gap_report("box_exec", "Need remote exec", source_harness="codex", suggested_solution="Add wrapper")

    assert calls == [
        ("/api/v1/events/emit", {"event_type": "wave.update", "payload": {"wave": 44, "summary": "W44 started", "source": "agy"}}, True),
        ("/api/v1/events/recent?limit=10&event_type=wave.update", None, False),
        ("/api/v1/preferences", None, False),
        ("/workbench/operator-rules", None, False),
        ("/api/v1/preferences", {"value": "concise", "id": "p-1"}, True),
        ("/api/v1/preferences/p-1/retire", {}, True),
        ("/api/v1/decisions/cards?limit=15&status=open", None, False),
        ("/api/v1/decisions/cards", {"title": "Choose DB", "summary": "Pick one", "options": ["sqlite", "pg"], "recommended": "sqlite"}, True),
        ("/api/v1/packs/widgets", None, False),
        ("/api/v1/harnesses/status", None, False),
        ("/api/v1/capability-gaps", {"capability": "box_exec", "context": "Need remote exec", "source_harness": "codex", "suggested_solution": "Add wrapper"}, True),
    ]


def test_harness_status_falls_back_on_404(monkeypatch):
    seen: list[str] = []

    def fake_control(check, path_and_body, admin=True):
        path, _ = path_and_body()
        seen.append(path)
        if path == "/api/v1/harnesses/status":
            return {"available": True, "ok": False, "status": 404, "reason": "not_found"}
        return {"available": True, "ok": True, "status": 200, "result": {"harness": "agy"}}

    monkeypatch.setattr(loop_control, "_control", fake_control)
    res = control_plane.harness_status()
    assert res["ok"] is True
    assert seen == ["/api/v1/harnesses/status", "/api/v1/harnesses/agy/status"]


def test_validation_errors(monkeypatch):
    monkeypatch.setattr(loop_control, "_control", lambda check, pb, admin=True: check())
    with pytest.raises(ValueError):
        control_plane.events_emit("bad topic with spaces", "ok")
    with pytest.raises(ValueError):
        control_plane.events_emit("Wave.Update", "uppercase rejected")
    with pytest.raises(ValueError):
        control_plane.events_emit("wave:update", "colon rejected")
    with pytest.raises(ValueError):
        control_plane.events_emit("wave/update", "slash rejected")
    with pytest.raises(ValueError):
        control_plane.events_recent(limit=10, topic="Wave:Update")
    with pytest.raises(ValueError):
        control_plane.preferences_update("retire", preference_id=None)
    with pytest.raises(ValueError):
        control_plane.events_recent(limit=0)
    with pytest.raises(ValueError):
        control_plane.decision_cards_list(limit=999)


def test_preferences_list_falls_back_to_operator_rules_when_empty(monkeypatch):
    seen: list[str] = []

    def fake_control(check, path_and_body, admin=True):
        check()
        path, _ = path_and_body()
        seen.append(path)
        if path == "/api/v1/preferences":
            return {
                "available": True,
                "ok": True,
                "status": 200,
                "result": {
                    "likes": [],
                    "dislikes": [],
                    "active_constraints": [],
                    "retired_constraints": [],
                    "compiled_slice": "# Operator Preferences & Active Constraints",
                    "compiled_slice_bytes": 43,
                    "total": 0,
                    "source": "postgres",
                },
            }
        return {
            "available": True,
            "ok": True,
            "status": 200,
            "result": {
                "data_only": True,
                "digest": "Ship live fixes\nLead with a table",
                "checks": [{"id": "g1", "rule_key": "no_promises", "regex_check": "(?i)promise"}],
            },
        }

    monkeypatch.setattr(loop_control, "_control", fake_control)
    res = control_plane.preferences_list()
    assert seen == ["/api/v1/preferences", "/workbench/operator-rules"]
    assert res["result"]["source"] == "operator_rules"
    assert res["result"]["total"] == 2
    assert "Lead with a table" in res["result"]["compiled_slice"]
    assert res["result"]["operator_rules"]["checks"][0]["rule_key"] == "no_promises"


def test_preferences_list_merges_operator_rules_when_non_empty_and_clears(monkeypatch):
    current_digest = ["Always include concise tables"]

    def fake_control(check, path_and_body, admin=True):
        check()
        path, _ = path_and_body()
        if path == "/api/v1/preferences":
            return {
                "available": True,
                "ok": True,
                "status": 200,
                "result": {
                    "likes": [{"id": "l1", "text": "Use Mermaid diagrams"}],
                    "dislikes": [],
                    "active_constraints": [],
                    "retired_constraints": [],
                    "compiled_slice": "# Operator Preferences & Active Constraints\n\n## Likes\n- [global] Use Mermaid diagrams",
                    "compiled_slice_bytes": 91,
                    "total": 1,
                    "source": "postgres",
                },
            }
        return {
            "available": True,
            "ok": True,
            "status": 200,
            "result": {
                "data_only": True,
                "digest": "\n".join(current_digest),
                "checks": [],
            },
        }

    monkeypatch.setattr(loop_control, "_control", fake_control)

    merged = control_plane.preferences_list()
    assert merged["result"]["source"] == "postgres"
    assert merged["result"]["total"] == 2
    assert merged["result"]["operator_rules_count"] == 1
    assert "Always include concise tables" in merged["result"]["compiled_slice"]
    assert merged["result"]["operator_rules"]["data_only"] is True

    # Clearing /workbench/operator-rules removes the rule from preferences_list.
    current_digest.clear()
    cleared = control_plane.preferences_list()
    assert cleared["result"]["total"] == 1
    assert "Always include concise tables" not in cleared["result"]["compiled_slice"]
    assert "operator_rules" not in cleared["result"]


def test_orient_preferences_active_section_preserves_operator_rules_under_truncation(monkeypatch):
    from hub_mcp import orient

    monkeypatch.setattr(orient, "_control_plane_orient_enabled", lambda: True)
    large_text = "x" * 2600
    rule_line = "Keep operator rules visible before truncation"

    def fake_control(check, path_and_body, admin=True):
        path, _ = path_and_body()
        if path == "/api/v1/preferences":
            return {
                "available": True,
                "ok": True,
                "status": 200,
                "result": {
                    "likes": [{"id": "l1", "text": large_text}],
                    "dislikes": [],
                    "active_constraints": [],
                    "retired_constraints": [],
                    "compiled_slice": f"# Operator Preferences\n{large_text}",
                    "total": 1,
                    "source": "postgres",
                },
            }
        return {
            "available": True,
            "ok": True,
            "status": 200,
            "result": {
                "data_only": True,
                "digest": rule_line,
                "checks": [],
            },
        }

    monkeypatch.setattr(loop_control, "_control", fake_control)
    section = orient.preferences_active_section()
    assert isinstance(section, str)
    assert len(section.encode("utf-8")) <= orient.PREFERENCES_MAX_BYTES
    assert rule_line in section


def test_register_control_plane_tools():
    registered: list[str] = []

    class FakeMCP:
        def tool(self):
            def decorator(fn):
                registered.append(fn.__name__)
                return fn
            return decorator

    control_plane.register_control_plane_tools(FakeMCP())
    assert tuple(registered) == control_plane.TOOLS
    assert len(registered) == 9
