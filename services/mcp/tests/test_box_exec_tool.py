"""Unit tests for the hub-mcp box_exec tool wrapper."""

from __future__ import annotations

from unittest.mock import patch

from hub_mcp import auth, box_exec as box_exec_mod, loop_control


def test_feature_flag_off_returns_disabled(monkeypatch) -> None:
    monkeypatch.delenv(box_exec_mod.ENABLED_ENV, raising=False)
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:8090")
    res = box_exec_mod.box_exec("box-01", ["echo", "hi"])
    assert res == {"available": False, "reason": "box_exec_disabled"}


def test_viewer_refused_and_admin_allowed(monkeypatch) -> None:
    monkeypatch.setenv(box_exec_mod.ENABLED_ENV, "1")
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:8090")
    monkeypatch.setenv(loop_control.ADMIN_GROUPS_ENV, "lab-admins")

    # Viewer refused
    with patch.object(auth, "current_caller", return_value=frozenset({"lab-viewers"})):
        res = box_exec_mod.box_exec("box-01", ["echo", "hi"])
    assert res["available"] is False
    assert res["reason"] == loop_control.FORBIDDEN

    # Admin allowed and payload forwarded
    captured: dict = {}

    def fake_call(path, body, method=None, timeout=10):
        captured["path"] = path
        captured["body"] = body
        captured["timeout"] = timeout
        return {"available": True, "ok": True, "status": 200, "result": {"status": "completed", "exit_code": 0}}

    with (
        patch.object(auth, "current_caller", return_value=frozenset({"lab-admins"})),
        patch.object(auth, "is_oidc_request", return_value=True),
        patch.object(auth, "current_actor", return_value="mcp:alice"),
        patch.object(loop_control, "_call", side_effect=fake_call),
    ):
        res = box_exec_mod.box_exec(
            box_id="box-01",
            argv=["ls", "-la"],
            timeout_seconds=20,
            max_output_bytes=4096,
            cwd="/workspace",
            snapshot_ref="snap-99",
        )

    assert res["ok"] is True
    assert captured["path"] == "/api/v1/boxes/box-01/exec"
    assert captured["body"] == {
        "argv": ["ls", "-la"],
        "timeout_seconds": 20,
        "max_output_bytes": 4096,
        "cwd": "/workspace",
        "snapshot_ref": "snap-99",
    }
    assert captured["timeout"] == 25.0
