"""Research & Signal Radar opt-in MCP tools (`signals_list`, `signals_sources`, `signals_triage`, `signals_ingest`).

Off by default: `server.py` registers these four tools only when `HUB_MCP_SIGNALS_ENABLED` is exactly `1`, preserving
`hub-mcp`'s default 37-tool contract (spec 0080). Every call routes through `loop_control._control`, keeping its
`HUB_MCP_LOOP_API_URL` / `HUB_MCP_LOOP_API_TOKEN_FILE` configuration checks, no-proxy opener, no-redirect handler,
bounded timeouts, `X-Central-Hub-Actor` forwarding, and deep secret redaction intact.

`signals_list` and `signals_sources` are read-only (`admin=False`, open to any signed-in caller admitted by `hub-mcp`,
refusing unauthenticated HTTP callers with `forbidden_sign_in_required`). `signals_triage` and `signals_ingest` mutate
loop-engine state and require `HUB_MCP_ADMIN_GROUPS` (`admin=True`, `forbidden_admin_required`).
"""

from __future__ import annotations

import os
import re
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_SIGNALS_ENABLED"
SOURCE_ID_RE = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
SIGNAL_ID_RE = re.compile(r"[a-z0-9][a-z0-9._-]{1,63}")
CATEGORY_RE = re.compile(r"[a-z0-9][a-z0-9._-]{0,63}")
STATUS_INPUTS = ("new", "saved", "triaged", "dismissed", "promoted")
LIST_LIMIT_MAX = 200
INGEST_MAX_ITEMS = 50
QUERY_MAX = 200
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")

TOOLS = ("signals_list", "signals_sources", "signals_triage", "signals_ingest")


def enabled() -> bool:
    """Whether `HUB_MCP_SIGNALS_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def _normalize_status(status: str) -> str:
    return "saved" if status == "triaged" else status


def _check_source_id(source_id: object) -> None:
    if not isinstance(source_id, str) or not SOURCE_ID_RE.fullmatch(source_id):
        raise ValueError(
            "source_id is 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit"
        )


def _check_signal_id(signal_id: object) -> None:
    if not isinstance(signal_id, str) or not SIGNAL_ID_RE.fullmatch(signal_id):
        raise ValueError(
            "signal_id is 2 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit"
        )


def _check_status(status: object) -> str:
    if not isinstance(status, str) or status not in STATUS_INPUTS:
        raise ValueError(f"status is one of {', '.join(STATUS_INPUTS)}")
    return _normalize_status(status)


def _check_list_args(
    category: object,
    status: object,
    q: object,
    source_id: object,
    limit: object,
) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIST_LIMIT_MAX:
        raise ValueError(f"limit is a whole number from 1 to {LIST_LIMIT_MAX}")
    if category is not None:
        if not isinstance(category, str) or (category not in ("", "all") and not CATEGORY_RE.fullmatch(category)):
            raise ValueError(
                "category is 'all' or 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit"
            )
    if status is not None:
        if not isinstance(status, str) or (status not in ("", "all") and status not in STATUS_INPUTS):
            raise ValueError(f"status is 'all' or one of {', '.join(STATUS_INPUTS)}")
    if source_id is not None:
        if not isinstance(source_id, str) or (source_id not in ("", "all") and not SOURCE_ID_RE.fullmatch(source_id)):
            raise ValueError(
                "source_id is 'all' or 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit"
            )
    if q is not None:
        if not isinstance(q, str) or len(q) > QUERY_MAX or _CONTROL.search(q):
            raise ValueError(f"q is at most {QUERY_MAX} characters with no control character")


def list_signals(
    category: str | None = None,
    status: str | None = None,
    q: str | None = None,
    source_id: str | None = None,
    limit: int = 25,
) -> dict:
    """GET /workbench/signals: list ingested signals filtered by category, status, keyword query, or source_id."""

    def path() -> tuple[str, None]:
        query: dict[str, str] = {"limit": str(limit)}
        if category is not None and category not in ("", "all"):
            query["category"] = category
        if status is not None and status not in ("", "all"):
            query["status"] = _normalize_status(status)
        if source_id is not None and source_id not in ("", "all"):
            query["source_id"] = source_id
        if q is not None and q.strip():
            query["q"] = q.strip()
        return "/workbench/signals?" + urllib.parse.urlencode(query), None

    answer = loop_control._control(
        lambda: _check_list_args(category, status, q, source_id, limit),
        path,
        admin=False,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("signals"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def list_sources() -> dict:
    """GET /workbench/signals/sources: list configured public RSS/Atom/arXiv/Hugging Face/GitHub release feeds."""
    answer = loop_control._control(
        lambda: None,
        lambda: ("/workbench/signals/sources", None),
        admin=False,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("sources"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def triage(signal_id: str, status: str) -> dict:
    """PATCH /workbench/signals/<signal_id>: update a signal's triage status (admin-only)."""

    def check() -> None:
        _check_signal_id(signal_id)
        _check_status(status)

    def path_and_body() -> tuple[str, dict, str]:
        safe_id = urllib.parse.quote(signal_id, safe="")
        return f"/workbench/signals/{safe_id}", {"status": _normalize_status(status)}, "PATCH"

    answer = loop_control._control(check, path_and_body, admin=True)
    if answer.get("ok") is True and not isinstance(answer["result"].get("signal"), dict):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def ingest(source_id: str, max_items: int = 25, index_rag: bool = False) -> dict:
    """POST /workbench/signals/ingest: fetch, parse, System-1 triage, and optionally RAG-index one feed source (admin-only)."""

    def check() -> None:
        _check_source_id(source_id)
        if isinstance(max_items, bool) or not isinstance(max_items, int) or not 1 <= max_items <= INGEST_MAX_ITEMS:
            raise ValueError(f"max_items is a whole number from 1 to {INGEST_MAX_ITEMS}")
        if not isinstance(index_rag, bool):
            raise ValueError("index_rag is true or false")

    def path_and_body() -> tuple[str, dict]:
        return (
            "/workbench/signals/ingest",
            {"source_id": source_id, "max_items": max_items, "index_rag": index_rag},
        )

    answer = loop_control._control(
        check,
        path_and_body,
        admin=True,
        timeout=loop_control.DECIDE_TIMEOUT_SECONDS,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("signals"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer
