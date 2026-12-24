"""Pluggable memory providers for the `hub-mcp` memory bridge (`memory_search`, `memory_stats`, `memory_remember`).

A provider implements the `MemoryProvider` protocol and is selected by `HUB_MCP_MEMORY_PROVIDER`
(default `http_facade`). Providers receive already-validated inputs (caller auth, query, collection allowlist and
limit are enforced in `memory_bridge.py`) and return the normalized result dicts.
Pure Python 3 standard library only (STD-0006).

Built-ins:
- `http_facade`: backward-compatible read-only proxy to an upstream memory facade (`memory_providers.http_facade`).
- `sqlite`: zero-infra local SQLite + FTS5 store (`memory_providers.sqlite`), opt-in writes.

Register a custom provider with `register(name, factory)` (factory takes no args, returns a `MemoryProvider`).
"""

from __future__ import annotations

import os
import re
from collections.abc import Callable
from typing import Any, Protocol, runtime_checkable

PROVIDER_ENV = "HUB_MCP_MEMORY_PROVIDER"
SQLITE_PATH_ENV = "HUB_MCP_MEMORY_SQLITE_PATH"
SQLITE_WRITE_ENV = "HUB_MCP_MEMORY_SQLITE_WRITE"

HTTP_FACADE = "http_facade"
SQLITE = "sqlite"
DEFAULT_PROVIDER = HTTP_FACADE

_NAME_RE = re.compile(r"^[a-z][a-z0-9_]{0,31}$")


class ProviderConfigError(Exception):
    """Unknown or invalid provider selection (fail closed; mapped to `memory_bridge_misconfigured`)."""

    reason = "memory_bridge_misconfigured"


@runtime_checkable
class MemoryProvider(Protocol):
    name: str
    writable: bool

    def search(self, query: str, collection: str, limit: int, allowed: tuple[str, ...]) -> dict[str, Any]: ...

    def stats(self, collection: str | None, allowed: tuple[str, ...]) -> dict[str, Any]: ...

    def remember(self, text: str, collection: str, metadata: dict[str, Any] | None) -> dict[str, Any]: ...


def _make_http_facade() -> MemoryProvider:
    from hub_mcp.memory_providers.http_facade import HttpFacadeMemoryProvider

    return HttpFacadeMemoryProvider()


def _make_sqlite() -> MemoryProvider:
    from hub_mcp.memory_providers.sqlite import LocalSQLiteMemoryProvider

    return LocalSQLiteMemoryProvider()


_REGISTRY: dict[str, Callable[[], MemoryProvider]] = {
    HTTP_FACADE: _make_http_facade,
    SQLITE: _make_sqlite,
}


def register(name: str, factory: Callable[[], MemoryProvider]) -> None:
    """Register a custom provider factory under a new lowercase name."""
    if not isinstance(name, str) or not _NAME_RE.fullmatch(name) or name in _REGISTRY:
        raise ValueError("provider name must be a new identifier matching ^[a-z][a-z0-9_]{0,31}$")
    _REGISTRY[name] = factory


def available() -> tuple[str, ...]:
    return tuple(sorted(_REGISTRY))


def selected_name() -> str:
    """`HUB_MCP_MEMORY_PROVIDER` (blank -> `http_facade`); unknown names raise `ProviderConfigError`."""
    raw = os.environ.get(PROVIDER_ENV, "").strip().lower()
    if not raw:
        return DEFAULT_PROVIDER
    if raw not in _REGISTRY:
        raise ProviderConfigError(raw)
    return raw


def get_provider() -> MemoryProvider:
    return _REGISTRY[selected_name()]()


__all__ = [
    "DEFAULT_PROVIDER",
    "HTTP_FACADE",
    "PROVIDER_ENV",
    "SQLITE",
    "SQLITE_PATH_ENV",
    "SQLITE_WRITE_ENV",
    "MemoryProvider",
    "ProviderConfigError",
    "available",
    "get_provider",
    "register",
    "selected_name",
]
