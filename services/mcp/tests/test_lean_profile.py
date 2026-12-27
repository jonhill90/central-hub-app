"""Tests for W55 lean hub-mcp profile filtering and tools/list_changed emission."""

from __future__ import annotations

import asyncio

from hub_mcp import profile, server


def test_lean_profile_env_filters_to_at_most_18_tools(monkeypatch) -> None:
    monkeypatch.delenv(profile.PROFILE_ENV, raising=False)
    full_tools = asyncio.run(server.mcp.list_tools())
    assert len(full_tools) == 39

    monkeypatch.setenv(profile.PROFILE_ENV, "lean")
    lean_tools = asyncio.run(server.mcp.list_tools())
    assert len(lean_tools) == 15
    assert 1 <= len(lean_tools) <= 20
    assert len(lean_tools) < len(full_tools)
    for t in lean_tools:
        assert t.name in profile.LEAN_TOOL_SET


def test_lean_tool_catalog_is_curated_and_small() -> None:
    assert len(profile.LEAN_TOOLS) == 20
    assert len(profile.LEAN_TOOLS) == len(profile.LEAN_TOOL_SET)
    for required in ("trust_ledger", "brain_search", "brain_radar", "x_distill", "box_delegate"):
        assert required in profile.LEAN_TOOL_SET
    # Filtering full candidate list including opt-in tools stays <= 20
    all_candidates = list(profile.LEAN_TOOLS) + [f"extra_{i}" for i in range(40)]
    filtered = profile.filter_tools(all_candidates, profile="lean")
    assert len(filtered) == 20
    assert len(filtered) <= 20
    assert len(profile.filter_tools(all_candidates, profile="full")) == len(all_candidates)


def test_query_param_profile_extraction_and_middleware() -> None:
    assert profile.profile_from_query_string(b"profile=lean") == "lean"
    assert profile.profile_from_query_string("foo=1&profile=full") == "full"
    assert profile.profile_from_query_string("profile=unknown") is None
    assert profile.profile_from_query_string(b"") is None

    seen: list[str] = []

    async def dummy_app(scope, receive, send):
        seen.append(profile.current_profile())

    mw = profile.ProfileMiddleware(dummy_app)
    asyncio.run(mw({"type": "http", "query_string": b"profile=lean"}, None, None))
    asyncio.run(mw({"type": "http", "query_string": b""}, None, None))
    assert seen == ["lean", "full"]


def test_tools_list_changed_notification_emission() -> None:
    received: list[dict] = []

    def listener(payload: dict) -> None:
        received.append(payload)

    server.register_tools_changed_listener(listener)
    try:
        note = server.notify_tools_list_changed("pack_added")
        assert note == {
            "jsonrpc": "2.0",
            "method": "notifications/tools/list_changed",
            "params": {"reason": "pack_added"},
        }
        assert received == [note]
    finally:
        profile.unregister_tools_changed_listener(listener)


def test_tools_list_changed_awaits_async_mcp_session() -> None:
    from unittest.mock import AsyncMock

    session = AsyncMock()
    profile.register_mcp_session(session)
    try:
        profile.notify_tools_list_changed("pack_added")
        assert session.send_tool_list_changed.await_count == 1
        asyncio.run(profile.notify_tools_list_changed_async("pack_removed"))
        assert session.send_tool_list_changed.await_count == 2
    finally:
        profile.unregister_mcp_session(session)


def test_lowlevel_middleware_deduplicates_per_connection_gc_and_skips_stateless_http() -> None:
    import gc
    from unittest.mock import AsyncMock

    low_level = getattr(server.mcp, "_lowlevel_server", None)
    assert low_level is not None, "MCP 2.3.x MCPServer must expose _lowlevel_server"
    trackers = [m for m in low_level.middleware if isinstance(m, profile.SessionTrackingMiddleware)]
    assert len(trackers) == 1
    tracker = trackers[0]

    class _Outbound:
        def __init__(self, notify_fn):
            self.notify = notify_fn

    class _Conn:
        def __init__(self, notify_fn):
            self.outbound = _Outbound(notify_fn)

    class _PerMessageSession:
        def __init__(self, conn):
            self._connection = conn

    class _Ctx:
        def __init__(self, sess):
            self.session = sess

    async def _call_next(_ctx):
        return "ok"

    base_count = profile.active_session_count()
    shared_notify = AsyncMock()
    conn = _Conn(shared_notify)

    # Simulate 5 inbound messages on one connection (each with a fresh ServerSession instance)
    for _ in range(5):
        sess = _PerMessageSession(conn)
        assert asyncio.run(tracker(_Ctx(sess), _call_next)) == "ok"
    del sess

    assert profile.active_session_count() == base_count + 1
    server.notify_tools_list_changed("catalog_updated")
    assert shared_notify.await_count == 1
    shared_notify.assert_awaited_once_with("notifications/tools/list_changed", None)

    # Dropping the connection automatically cleans up via WeakSet (zero memory leak)
    del conn
    gc.collect()
    assert profile.active_session_count() == base_count

    # Stateless HTTP requests (marked by ProfileMiddleware) must NOT track sessions
    stateless_notify = AsyncMock()
    stateless_conn = _Conn(stateless_notify)

    async def _run_under_http():
        async def _inner_app(_scope, _receive, _send):
            await tracker(_Ctx(_PerMessageSession(stateless_conn)), _call_next)

        mw = profile.ProfileMiddleware(_inner_app)
        await mw({"type": "http", "query_string": b""}, None, None)

    asyncio.run(_run_under_http())
    assert profile.active_session_count() == base_count
    server.notify_tools_list_changed("stateless_check")
    assert stateless_notify.await_count == 0
