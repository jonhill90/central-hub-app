"""Opt-in constrained 5-tool Studio Layout API wrappers for hub-mcp (SPEC-0091).

Registered only when ``HUB_MCP_STUDIO_ENABLED=1``, preserving the default
39-tool inventory contract.
"""

from __future__ import annotations

import os
import urllib.parse
from typing import Any

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_STUDIO_ENABLED"


def enabled() -> bool:
    return os.environ.get(ENABLED_ENV, "").strip() == "1"


def _room_path(room_id: str) -> str:
    return f"/api/v1/studio/rooms/{urllib.parse.quote(room_id, safe='')}/layout"


def _noop() -> None:
    return None


def list_widgets(room_id: str) -> dict[str, Any]:
    return loop_control._control(_noop, lambda: (_room_path(room_id), None), admin=False)


def add_widget(room_id: str, widget: dict[str, Any]) -> dict[str, Any]:
    return loop_control._control(
        _noop,
        lambda: (_room_path(room_id), {"op": "add_widget", "widget": widget}),
        admin=True,
    )


def move_resize_widget(room_id: str, widget_id: str, x: int, y: int, w: int, h: int) -> dict[str, Any]:
    return loop_control._control(
        _noop,
        lambda: (
            _room_path(room_id),
            {"op": "move_resize_widget", "widget_id": widget_id, "x": x, "y": y, "w": w, "h": h},
        ),
        admin=True,
    )


def remove_widget(room_id: str, widget_id: str) -> dict[str, Any]:
    return loop_control._control(
        _noop,
        lambda: (_room_path(room_id), {"op": "remove_widget", "widget_id": widget_id}),
        admin=True,
    )


def set_widget_props(room_id: str, widget_id: str, props: dict[str, Any]) -> dict[str, Any]:
    return loop_control._control(
        _noop,
        lambda: (_room_path(room_id), {"op": "set_widget_props", "widget_id": widget_id, "props": props}),
        admin=True,
    )


def undo_layout(room_id: str) -> dict[str, Any]:
    return loop_control._control(
        _noop,
        lambda: (_room_path(room_id), {"op": "undo_layout"}),
        admin=True,
    )
