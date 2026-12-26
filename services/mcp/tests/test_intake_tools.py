"""Tests for W26-S1 opt-in Feature Intake MCP tools (`intake_submit`, `intake_list`)."""

from __future__ import annotations

import asyncio
import importlib

import pytest

from hub_mcp import auth, intake, loop_control, server


def test_intake_tools_disabled_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(intake.ENABLED_ENV, raising=False)
    assert intake.enabled() is False
    names = {t.name for t in asyncio.run(server.mcp.list_tools())}
    assert "intake_submit" not in names
    assert "intake_list" not in names


def test_intake_tools_registered_when_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(intake.ENABLED_ENV, "1")
    reloaded = importlib.reload(server)
    try:
        assert intake.enabled() is True
        names = {t.name for t in asyncio.run(reloaded.mcp.list_tools())}
        assert "intake_submit" in names
        assert "intake_list" in names
    finally:
        monkeypatch.delenv(intake.ENABLED_ENV, raising=False)
        importlib.reload(server)


def test_intake_submit_validation_and_secret_rejection(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    token_file = tmp_path / "token"
    token_file.write_text("stub-loop-token-0123456789abcdef")
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
    monkeypatch.delenv(loop_control.ADMIN_GROUPS_ENV, raising=False)
    calls: list[tuple] = []
    monkeypatch.setattr(loop_control, "_call", lambda *a, **k: calls.append(a) or {"ok": True, "result": {"item": {"intake_id": "intk-1"}}})

    # Non-admin refused before validation or call.
    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        res = intake.submit("Title", "Prompt", "agy")
        assert res == {"available": False, "reason": "forbidden_admin_required"}
        assert calls == []
    finally:
        auth._caller.reset(tok)

    # Admin secret-literal rejected before HTTP call.
    admin_tok = auth._caller.set(auth.LOCAL_CALLER)
    try:
        with pytest.raises(ValueError, match="secret"):
            intake.submit("Title", "leak sk-1234567890abcdef", "agy")
        assert calls == []

        # Admin valid submit routes to POST /api/v1/intake.
        res_ok = intake.submit("Add intake", "Implement endpoint", "codex", target_repo="central-hub-app", priority="p1", tags=["api"])
        assert res_ok["ok"] is True
        assert len(calls) == 1
        assert calls[0][0] == "/api/v1/intake"
        assert calls[0][1]["source_harness"] == "codex"
        assert calls[0][1]["priority"] == "p1"
    finally:
        auth._caller.reset(admin_tok)


def test_intake_list_forwarding(monkeypatch: pytest.MonkeyPatch, tmp_path) -> None:
    token_file = tmp_path / "token"
    token_file.write_text("stub-loop-token-0123456789abcdef")
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
    calls: list[tuple] = []
    monkeypatch.setattr(
        loop_control,
        "_call",
        lambda *a, **k: calls.append(a) or {"ok": True, "result": {"items": [], "count": 0}},
    )
    tok = auth._caller.set(auth.LOCAL_CALLER)
    try:
        res = intake.list_items(status="new", source_harness="agy", limit=15)
        assert res["ok"] is True
        assert calls == [("/api/v1/intake?limit=15&status=new&source_harness=agy", None)]

        with pytest.raises(ValueError, match="status"):
            intake.list_items(status="bogus")
    finally:
        auth._caller.reset(tok)
