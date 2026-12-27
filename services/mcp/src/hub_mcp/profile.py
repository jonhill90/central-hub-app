"""Lean hub-mcp tool profile filtering and tools/list_changed notification helper (W55).

Pure stdlib helper so ``full`` remains the default (preserving the 39-tool contract tested by
``test_tool_inventory.py``) while ``HUB_MCP_PROFILE=lean`` or ``?profile=lean`` exposes a curated
core set of 15 high-frequency tools (<= 18).
"""

from __future__ import annotations

import asyncio
import contextvars
import inspect
import os
import weakref
from collections.abc import Callable, Sequence
from typing import Any
from urllib.parse import parse_qs

PROFILE_ENV = "HUB_MCP_PROFILE"
DEFAULT_PROFILE = "full"
VALID_PROFILES = frozenset({"full", "lean"})

# Curated core set of 20 high-frequency tools registered on hub-mcp covering
# orient, fact graph/ontology, RAG/notebook, loops, work board, trust/brain/radar/box,
# and dynamic pack gateway. (15 default tools when opt-in flags are unset; <= 20 total.)
LEAN_TOOLS: tuple[str, ...] = (
    "hub_orient",
    "graph_query",
    "graph_stats",
    "ontology_read",
    "rag_search",
    "notebook_search",
    "notebook_read",
    "loop_runs",
    "loop_start",
    "loop_graphs",
    "work_list",
    "work_create",
    "work_claim",
    "gateway_list_tools",
    "gateway_invoke",
    "trust_ledger",
    "brain_search",
    "brain_radar",
    "x_distill",
    "box_delegate",
)

LEAN_TOOL_SET: frozenset[str] = frozenset(LEAN_TOOLS)

_active_profile: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "hub_mcp_profile", default=None
)

ToolsChangedListener = Callable[[dict[str, Any]], Any]
_tools_changed_listeners: list[ToolsChangedListener] = []
_active_sessions: list[Any] = []
_active_connections: weakref.WeakSet[Any] = weakref.WeakSet()
_in_stateless_http: contextvars.ContextVar[bool] = contextvars.ContextVar(
    "hub_mcp_stateless_http", default=False
)


def active_session_count() -> int:
    """Return count of currently tracked stateful MCP connections + manual sessions."""
    return len(_active_connections) + len(_active_sessions)


def _extract_connection(session: Any) -> Any | None:
    try:
        conn = vars(session).get("_connection")
    except TypeError:
        conn = getattr(session, "_connection", None)
    if conn is not None and hasattr(conn, "outbound"):
        return conn
    return None


def register_mcp_session(session: Any) -> None:
    """Track an active stateful MCP connection (weak-referenced, deduplicated 1 per connection).

    MCP 2.3.x creates a new ``ServerSession`` per inbound message sharing one ``_connection``
    whose ``outbound.notify(method, params)`` delivers server-to-client notifications. Storing
    only a weak reference to ``_connection`` in a ``WeakSet`` prevents memory leaks (auto-GC on
    disconnect) and guarantees at most 1 notification per live connection.
    """
    conn = _extract_connection(session)
    if conn is not None:
        try:
            _active_connections.add(conn)
            return
        except TypeError:
            pass
    if session not in _active_sessions:
        _active_sessions.append(session)


def unregister_mcp_session(session: Any) -> None:
    """Stop tracking a disconnected MCP connection or manual session."""
    conn = _extract_connection(session)
    if conn is not None:
        try:
            _active_connections.discard(conn)
        except TypeError:
            pass
    if session in _active_sessions:
        _active_sessions.remove(session)


class SessionTrackingMiddleware:
    """MCP 2.3.x low-level server middleware that records live stateful sessions.

    Skips stateless HTTP requests (where ``ProfileMiddleware`` marks the ContextVar) and
    deduplicates stateful stdio/HTTP sessions by ``session._connection`` via ``WeakKeyDictionary``.
    """

    async def __call__(self, ctx: Any, call_next: Any) -> Any:
        if not _in_stateless_http.get():
            session = getattr(ctx, "session", None)
            if session is not None:
                register_mcp_session(session)
        return await call_next(ctx)


def install_session_tracking(mcp_server: Any) -> bool:
    """Attach ``SessionTrackingMiddleware`` to an MCP 2.3.x ``MCPServer._lowlevel_server``."""
    low_level = getattr(mcp_server, "_lowlevel_server", None)
    middleware = getattr(low_level, "middleware", None) if low_level is not None else None
    if not isinstance(middleware, list):
        return False
    if not any(isinstance(m, SessionTrackingMiddleware) for m in middleware):
        middleware.append(SessionTrackingMiddleware())
    return True


def register_active_session_from_mcp(mcp_server: Any) -> bool:
    """Best-effort registration of the active request context's MCP session.

    Supports both MCP 2.3.x (``_lowlevel_server``) and MCP 1.x (``_mcp_server``).
    Safe to call outside a live MCP request (e.g. unit tests invoking ``list_tools()`` directly).
    Returns True when a live session was found and tracked.
    """
    low_level = getattr(mcp_server, "_lowlevel_server", None) or getattr(mcp_server, "_mcp_server", None)
    if low_level is None:
        return False
    try:
        ctx = getattr(low_level, "request_context", None)
    except LookupError:
        return False
    session = getattr(ctx, "session", None) if ctx is not None else None
    if session is None:
        return False
    register_mcp_session(session)
    return True


def resolve_profile(query_profile: str | None = None, env: dict[str, str] | None = None) -> str:
    """Resolve effective profile from request query param, ContextVar, or env var."""
    if query_profile:
        norm = query_profile.strip().lower()
        if norm in VALID_PROFILES:
            return norm
    ctx = _active_profile.get()
    if ctx in VALID_PROFILES:
        return ctx
    source = os.environ if env is None else env
    raw = source.get(PROFILE_ENV, "").strip().lower()
    if raw in VALID_PROFILES:
        return raw
    return DEFAULT_PROFILE


def current_profile() -> str:
    """Return the active profile for this request or process."""
    return resolve_profile()


def filter_tools(tools: Sequence[Any], profile: str | None = None) -> list[Any]:
    """Filter a list of MCP Tool objects (or tool name strings) by profile."""
    effective = resolve_profile(profile)
    if effective != "lean":
        return list(tools)
    out: list[Any] = []
    for item in tools:
        name = item if isinstance(item, str) else getattr(item, "name", "")
        if name in LEAN_TOOL_SET:
            out.append(item)
    return out


def profile_from_query_string(query_string: bytes | str) -> str | None:
    """Extract ``?profile=lean|full`` from an ASGI query string."""
    raw = query_string.decode("latin-1") if isinstance(query_string, bytes) else query_string
    if not raw:
        return None
    params = parse_qs(raw, keep_blank_values=False)
    values = params.get("profile")
    if not values:
        return None
    norm = values[0].strip().lower()
    return norm if norm in VALID_PROFILES else None


def register_tools_changed_listener(listener: ToolsChangedListener) -> None:
    """Register a callback invoked whenever dynamic pack tools change (RB-0314)."""
    if listener not in _tools_changed_listeners:
        _tools_changed_listeners.append(listener)


def unregister_tools_changed_listener(listener: ToolsChangedListener) -> None:
    """Remove a previously registered tools/list_changed listener."""
    if listener in _tools_changed_listeners:
        _tools_changed_listeners.remove(listener)


def _dispatch_awaitable(res: Any) -> None:
    if inspect.isawaitable(res):
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            asyncio.run(res)
        else:
            loop.create_task(res)


def _dispatch_connection_notify(conn: Any) -> None:
    outbound = getattr(conn, "outbound", None)
    notify = getattr(outbound, "notify", None)
    if not callable(notify):
        return
    try:
        _dispatch_awaitable(notify("notifications/tools/list_changed", None))
    except Exception:
        _active_connections.discard(conn)


def _dispatch_session_notify(session: Any) -> None:
    sender = getattr(session, "send_tool_list_changed", None)
    if not callable(sender):
        return
    try:
        _dispatch_awaitable(sender())
    except Exception:
        unregister_mcp_session(session)


def notify_tools_list_changed(reason: str = "packs_updated") -> dict[str, Any]:
    """Build and dispatch an MCP ``notifications/tools/list_changed`` notification."""
    payload: dict[str, Any] = {
        "jsonrpc": "2.0",
        "method": "notifications/tools/list_changed",
        "params": {"reason": reason},
    }
    for listener in list(_tools_changed_listeners):
        listener(payload)
    for conn in list(_active_connections):
        _dispatch_connection_notify(conn)
    for session in list(_active_sessions):
        _dispatch_session_notify(session)
    return payload


async def notify_tools_list_changed_async(reason: str = "packs_updated") -> dict[str, Any]:
    """Async variant that awaits every active MCP connection/session's tool-list-changed notification."""
    payload: dict[str, Any] = {
        "jsonrpc": "2.0",
        "method": "notifications/tools/list_changed",
        "params": {"reason": reason},
    }
    for listener in list(_tools_changed_listeners):
        res = listener(payload)
        if inspect.isawaitable(res):
            await res
    for conn in list(_active_connections):
        outbound = getattr(conn, "outbound", None)
        notify = getattr(outbound, "notify", None)
        if callable(notify):
            try:
                res = notify("notifications/tools/list_changed", None)
                if inspect.isawaitable(res):
                    await res
            except Exception:
                _active_connections.discard(conn)
    for session in list(_active_sessions):
        sender = getattr(session, "send_tool_list_changed", None)
        if callable(sender):
            try:
                res = sender()
                if inspect.isawaitable(res):
                    await res
            except Exception:
                unregister_mcp_session(session)
    return payload


class ProfileMiddleware:
    """Pure ASGI middleware that binds ``?profile=lean|full`` for the request lifecycle."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict[str, Any], receive: Any, send: Any) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        qp = profile_from_query_string(scope.get("query_string", b""))
        token = _active_profile.set(qp)
        http_token = _in_stateless_http.set(True)
        try:
            await self.app(scope, receive, send)
        finally:
            _in_stateless_http.reset(http_token)
            _active_profile.reset(token)
