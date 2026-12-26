"""Tests for opt-in Studio Layout API tools in hub-mcp (SPEC-0091)."""

from __future__ import annotations

import asyncio
import importlib

from hub_mcp import loop_control, server, studio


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
    monkeypatch.setattr(loop_control, "_call", lambda path, body: calls.append((path, body)) or {"ok": True})

    reloaded = importlib.reload(server)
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
        monkeypatch.delenv(studio.ENABLED_ENV, raising=False)
        importlib.reload(server)
