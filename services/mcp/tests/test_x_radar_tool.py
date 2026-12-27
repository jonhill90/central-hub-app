"""Tests for opt-in x_distill MCP tool (W56-S1a)."""

from __future__ import annotations

from hub_mcp import auth, loop_control, profile, x_radar


def test_x_distill_disabled_by_default(monkeypatch) -> None:
    monkeypatch.delenv(x_radar.ENABLED_ENV, raising=False)
    assert x_radar.enabled() is False
    monkeypatch.setenv(x_radar.ENABLED_ENV, "1")
    assert x_radar.enabled() is True
    # W61 (F-06): x_distill is now intentionally included in the curated LEAN_TOOL_SET (<= 20 tools).
    assert "x_distill" in profile.LEAN_TOOL_SET


def test_x_distill_list_and_ingest_routing(monkeypatch) -> None:
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.setenv(loop_control.ADMIN_GROUPS_ENV, "lab-admins")
    seen: list[tuple[str, dict | None]] = []

    def fake_call(path: str, body: dict | None = None, **_kwargs):
        seen.append((path, body))
        return {"ok": True, "result": {"items": [], "counts": {"signal": 0, "overlap": 0, "noise": 0, "total": 0}}}

    monkeypatch.setattr(loop_control, "_call", fake_call)

    # Read-only list works for non-admin viewer
    tok = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        res = x_radar.x_distill()
        assert res["ok"] is True
        assert seen[-1] == ("/api/v1/radar/x", None)

        # Ingest requires admin
        denied = x_radar.x_distill(url="https://x.com/builder/status/123", offline=True)
        assert denied == {"available": False, "reason": "forbidden_admin_required"}
    finally:
        auth._caller.reset(tok)

    # Admin can ingest
    tok = auth._caller.set(frozenset({"lab-admins"}))
    try:
        res = x_radar.x_distill(
            bookmarks=[{"url": "https://x.com/builder/status/123", "text": "Open-source MCP tool"}],
            offline=True,
        )
        assert res["ok"] is True
        assert seen[-1][0] == "/api/v1/radar/x/ingest"
        assert seen[-1][1]["offline"] is True
        assert len(seen[-1][1]["bookmarks"]) == 1
    finally:
        auth._caller.reset(tok)
