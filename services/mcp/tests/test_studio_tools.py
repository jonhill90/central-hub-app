"""Tests for opt-in Studio Layout API tools in hub-mcp (SPEC-0091)."""

from __future__ import annotations

import asyncio
import importlib

from hub_mcp import auth, loop_control, server, studio


def test_studio_tools_hidden_by_default():
    names = {t.name for t in asyncio.run(server.mcp.list_tools())}
    for tool_name in (
        "studio_list_widgets",
        "studio_add_widget",
        "studio_move_resize_widget",
        "studio_remove_widget",
        "studio_set_widget_props",
        "studio_undo_layout",
    ):
        assert tool_name not in names


def test_studio_tools_register_and_dispatch_when_enabled(monkeypatch):
    calls: list[tuple[str, object]] = []
    monkeypatch.setenv(studio.ENABLED_ENV, "1")
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.setattr(loop_control, "_call", lambda path, body, *a, **k: calls.append((path, body)) or {"ok": True})

    reloaded = importlib.reload(server)
    tok = auth._caller.set(frozenset({"lab-admins"}))
    try:
        names = {t.name for t in asyncio.run(reloaded.mcp.list_tools())}
        expected = {
            "studio_list_widgets",
            "studio_add_widget",
            "studio_move_resize_widget",
            "studio_remove_widget",
            "studio_set_widget_props",
            "studio_undo_layout",
        }
        assert expected <= names

        assert studio.list_widgets("room-a") == {"ok": True}
        assert studio.add_widget("room-a", {"id": "w1", "type": "stat-strip", "title": "A"}) == {"ok": True}
        assert studio.move_resize_widget("room-a", "w1", 0, 0, 6, 2) == {"ok": True}
        assert studio.set_widget_props("room-a", "w1", {"k": "v"}) == {"ok": True}
        assert studio.remove_widget("room-a", "w1") == {"ok": True}
        assert studio.undo_layout("room-a") == {"ok": True}
        assert len(calls) == 6
        assert calls[0] == ("/api/v1/studio/rooms/room-a/layout", None)
        assert calls[1][1] == {"op": "add_widget", "widget": {"id": "w1", "type": "stat-strip", "title": "A"}}
        assert calls[5][1] == {"op": "undo_layout"}
    finally:
        auth._caller.reset(tok)
        monkeypatch.delenv(studio.ENABLED_ENV, raising=False)
        importlib.reload(server)


def test_studio_tools_enforce_configured_and_admin_checks(monkeypatch):
    monkeypatch.delenv(loop_control.URL_ENV, raising=False)
    calls: list[tuple[str, object]] = []
    monkeypatch.setattr(loop_control, "_call", lambda path, body, *a, **k: calls.append((path, body)) or {"ok": True})

    assert studio.list_widgets("room-a") == {"available": False, "reason": "loop_control_not_configured"}
    assert studio.add_widget("room-a", {"id": "w1", "type": "stat-strip", "title": "A"}) == {
        "available": False,
        "reason": "loop_control_not_configured",
    }
    assert calls == []

    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.delenv(loop_control.ADMIN_GROUPS_ENV, raising=False)
    token = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        assert studio.list_widgets("room-a") == {"ok": True}
        for fn, args in (
            (studio.add_widget, ("room-a", {"id": "w1", "type": "stat-strip", "title": "A"})),
            (studio.move_resize_widget, ("room-a", "w1", 0, 0, 6, 2)),
            (studio.remove_widget, ("room-a", "w1")),
            (studio.set_widget_props, ("room-a", "w1", {"k": "v"})),
            (studio.undo_layout, ("room-a",)),
        ):
            assert fn(*args) == {"available": False, "reason": "forbidden_admin_required"}, fn.__name__
    finally:
        auth._caller.reset(token)
    assert calls == [("/api/v1/studio/rooms/room-a/layout", None)]
