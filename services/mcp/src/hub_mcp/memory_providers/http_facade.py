"""`HttpFacadeMemoryProvider`: read-only adapter for the upstream memory facade (today's Shared Brain).

All transport, URL/proxy/token validation, redirect refusal, size/time bounds and scrubbing invariants live
unchanged in `hub_mcp.memory_bridge` (`HUB_MCP_MEMORY_UPSTREAM_URL`, `HUB_MCP_MEMORY_TOKEN_FILE`,
`HUB_MCP_MEMORY_PROXY_URL`, `HUB_MCP_MEMORY_COLLECTIONS`); this adapter only delegates to them.
"""

from __future__ import annotations

from typing import Any


class HttpFacadeMemoryProvider:
    name = "http_facade"
    writable = False

    def search(self, query: str, collection: str, limit: int, allowed: tuple[str, ...]) -> dict[str, Any]:
        from hub_mcp import memory_bridge

        return memory_bridge._http_search(query, collection, limit, allowed)

    def stats(self, collection: str | None, allowed: tuple[str, ...]) -> dict[str, Any]:
        from hub_mcp import memory_bridge

        return memory_bridge._http_stats(collection, allowed)

    def remember(self, text: str, collection: str, metadata: dict[str, Any] | None) -> dict[str, Any]:
        from hub_mcp import memory_bridge

        return memory_bridge._absent(memory_bridge.WRITE_DISABLED)
