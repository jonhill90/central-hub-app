"""Opt-in lean control-plane MCP wrappers (RB-0314 / SPEC-0108).

Off by default: gated behind ``HUB_MCP_CONTROL_PLANE_ENABLED=1`` so the default hub-mcp tool
inventory stays unchanged unless explicitly opted in. Every call routes through
``loop_control._control`` to enforce caller auth (read-only for signed-in callers, admin-only via
``HUB_MCP_ADMIN_GROUPS`` for mutations), ``X-Central-Hub-Actor`` forwarding, no-proxy opener,
bounded timeouts, and secret redaction.
"""

from __future__ import annotations

import os
import re
import urllib.parse
from typing import Any

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_CONTROL_PLANE_ENABLED"
TOOLS = (
    "events_emit",
    "events_recent",
    "preferences_list",
    "preferences_update",
    "decision_cards_list",
    "decision_cards_create",
    "pack_telemetry_summary",
    "harness_status",
    "capability_gap_report",
)

_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_TOPIC_RE = re.compile(r"^[a-z][a-z0-9._-]{1,63}$")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_PREF_ACTIONS = frozenset({"create", "update", "upsert", "retire"})
LIMIT_MAX = 200


def enabled() -> bool:
    """Whether ``HUB_MCP_CONTROL_PLANE_ENABLED`` is exactly ``1``."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def _check_nonempty(value: object, name: str, max_len: int) -> None:
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= max_len or _CONTROL.search(value):
        raise ValueError(f"{name} must be 1 to {max_len} characters with no control characters")


def _check_limit(limit: object) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIMIT_MAX:
        raise ValueError(f"limit must be an integer from 1 to {LIMIT_MAX}")


def events_emit(
    topic: str,
    summary: str,
    payload: dict[str, Any] | None = None,
    source: str = "hub-mcp",
) -> dict:
    """POST /api/v1/events/emit (admin-only)."""

    def check() -> None:
        if not isinstance(topic, str) or not _TOPIC_RE.fullmatch(topic.strip()):
            raise ValueError("topic must match ^[a-z0-9][a-z0-9._-]{0,63}$")
        _check_nonempty(summary, "summary", 500)
        _check_nonempty(source, "source", 64)
        if payload is not None and not isinstance(payload, dict):
            raise ValueError("payload must be a dict or None")

    def build() -> tuple[str, dict]:
        merged: dict[str, Any] = dict(payload) if payload is not None else {}
        merged.setdefault("summary", summary.strip())
        merged.setdefault("source", source.strip())
        return "/api/v1/events/emit", {
            "event_type": topic.strip(),
            "payload": merged,
        }

    return loop_control._control(check, build, admin=True)


def events_recent(limit: int = 20, topic: str | None = None) -> dict:
    """GET /api/v1/events/recent (read-only)."""

    def check() -> None:
        _check_limit(limit)
        if topic is not None and (not isinstance(topic, str) or not _TOPIC_RE.fullmatch(topic.strip())):
            raise ValueError("topic must match ^[a-z0-9][a-z0-9._-]{0,63}$")

    def build() -> tuple[str, None]:
        query: dict[str, str] = {"limit": str(limit)}
        if topic is not None:
            query["event_type"] = topic.strip()
        return "/api/v1/events/recent?" + urllib.parse.urlencode(query), None

    return loop_control._control(check, build, admin=False)


def _has_preferences_entries(result: Any) -> bool:
    if not isinstance(result, dict):
        return False
    for key in ("likes", "dislikes", "active_constraints", "preferences"):
        val = result.get(key)
        if isinstance(val, list) and len(val) > 0:
            return True
    return False


def preferences_list() -> dict:
    """GET /api/v1/preferences (read-only), always merging non-empty /workbench/operator-rules."""
    answer = loop_control._control(lambda: None, lambda: ("/api/v1/preferences", None), admin=False)
    if (
        isinstance(answer, dict)
        and answer.get("ok") is True
        and isinstance(answer.get("result"), dict)
    ):
        try:
            rules = loop_control._control(
                lambda: None,
                lambda: ("/workbench/operator-rules", None),
                admin=False,
            )
        except Exception:  # noqa: BLE001 - fail-open so /api/v1/preferences still returns cleanly
            rules = {}
        if isinstance(rules, dict) and rules.get("ok") is True and isinstance(rules.get("result"), dict):
            rules_data = rules["result"]
            digest = rules_data.get("digest") if isinstance(rules_data.get("digest"), str) else ""
            checks = rules_data.get("checks") if isinstance(rules_data.get("checks"), list) else []
            lines = [line.strip() for line in digest.splitlines() if line.strip()]
            if lines or checks:
                base = answer["result"]
                merged = dict(base)
                merged["operator_rules"] = {
                    "data_only": bool(rules_data.get("data_only", True)),
                    "digest": digest,
                    "checks": checks,
                }
                is_empty = base.get("total") == 0 and not _has_preferences_entries(base)
                if is_empty:
                    if lines:
                        merged["compiled_slice"] = digest
                        merged["compiled_slice_bytes"] = len(digest.encode("utf-8"))
                    merged["total"] = len(lines) if lines else len(checks)
                    merged["source"] = "operator_rules"
                else:
                    added_lines: list[str] = []
                    existing_slice = base.get("compiled_slice") if isinstance(base.get("compiled_slice"), str) else ""
                    if lines:
                        existing_set = {ln.strip() for ln in existing_slice.splitlines() if ln.strip()}
                        added_lines = [ln for ln in lines if ln not in existing_set]
                        if added_lines:
                            if existing_slice.strip():
                                new_slice = existing_slice.rstrip() + "\n\n## Operator Rules\n" + "\n".join(added_lines)
                            else:
                                new_slice = "\n".join(added_lines)
                            merged["compiled_slice"] = new_slice
                            merged["compiled_slice_bytes"] = len(new_slice.encode("utf-8"))
                    merged["operator_rules_count"] = len(lines) if lines else len(checks)
                    if isinstance(base.get("total"), int):
                        merged["total"] = base["total"] + (len(added_lines) if added_lines else 0)
                return {**answer, "result": merged}
    return answer


def preferences_update(
    action: str,
    preference_id: str | None = None,
    payload: dict[str, Any] | None = None,
) -> dict:
    """POST /api/v1/preferences or POST /api/v1/preferences/<id>/retire (admin-only)."""

    def check() -> None:
        if not isinstance(action, str) or action.lower() not in _PREF_ACTIONS:
            raise ValueError("action must be one of create, update, upsert, retire")
        if action.lower() == "retire":
            if not isinstance(preference_id, str) or not _ID_RE.fullmatch(preference_id.strip()):
                raise ValueError("preference_id is required and must match [A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
        elif payload is not None and not isinstance(payload, dict):
            raise ValueError("payload must be a dict or None")

    def build() -> tuple[str, dict]:
        act = action.lower()
        if act == "retire":
            safe_id = urllib.parse.quote((preference_id or "").strip(), safe="")
            return f"/api/v1/preferences/{safe_id}/retire", {}
        body: dict[str, Any] = dict(payload or {})
        if preference_id is not None and preference_id.strip():
            body.setdefault("id", preference_id.strip())
        return "/api/v1/preferences", body

    return loop_control._control(check, build, admin=True)


def decision_cards_list(status: str | None = None, limit: int = 25) -> dict:
    """GET /api/v1/decisions/cards (read-only)."""

    def check() -> None:
        _check_limit(limit)
        if status is not None:
            _check_nonempty(status, "status", 32)

    def build() -> tuple[str, None]:
        query: dict[str, str] = {"limit": str(limit)}
        if status is not None:
            query["status"] = status.strip()
        return "/api/v1/decisions/cards?" + urllib.parse.urlencode(query), None

    return loop_control._control(check, build, admin=False)


def decision_cards_create(
    title: str,
    summary: str,
    options: list[str] | None = None,
    recommended: str | None = None,
) -> dict:
    """POST /api/v1/decisions/cards (admin-only)."""

    def check() -> None:
        _check_nonempty(title, "title", 200)
        _check_nonempty(summary, "summary", 2000)
        if options is not None:
            if not isinstance(options, list) or len(options) > 12:
                raise ValueError("options must be a list of at most 12 strings")
            for idx, opt in enumerate(options):
                _check_nonempty(opt, f"options[{idx}]", 200)
        if recommended is not None:
            _check_nonempty(recommended, "recommended", 200)

    def build() -> tuple[str, dict]:
        body: dict[str, Any] = {
            "title": title.strip(),
            "summary": summary.strip(),
        }
        if options is not None:
            body["options"] = [opt.strip() for opt in options]
        if recommended is not None:
            body["recommended"] = recommended.strip()
        return "/api/v1/decisions/cards", body

    return loop_control._control(check, build, admin=True)


def pack_telemetry_summary() -> dict:
    """GET /api/v1/packs/widgets (read-only)."""
    return loop_control._control(lambda: None, lambda: ("/api/v1/packs/widgets", None), admin=False)


def harness_status() -> dict:
    """GET /api/v1/harnesses/status with fallback to /api/v1/harnesses/agy/status (read-only)."""
    primary = loop_control._control(lambda: None, lambda: ("/api/v1/harnesses/status", None), admin=False)
    if primary.get("status") == 404 or primary.get("reason") == "not_found":
        return loop_control._control(lambda: None, lambda: ("/api/v1/harnesses/agy/status", None), admin=False)
    return primary


def capability_gap_report(
    capability: str,
    context: str,
    source_harness: str = "hub-mcp",
    suggested_solution: str | None = None,
) -> dict:
    """POST /api/v1/capability-gaps (admin-only)."""

    def check() -> None:
        _check_nonempty(capability, "capability", 200)
        _check_nonempty(context, "context", 2000)
        _check_nonempty(source_harness, "source_harness", 64)
        if suggested_solution is not None:
            _check_nonempty(suggested_solution, "suggested_solution", 1000)

    def build() -> tuple[str, dict]:
        body: dict[str, Any] = {
            "capability": capability.strip(),
            "context": context.strip(),
            "source_harness": source_harness.strip(),
        }
        if suggested_solution is not None:
            body["suggested_solution"] = suggested_solution.strip()
        return "/api/v1/capability-gaps", body

    return loop_control._control(check, build, admin=True)


def register_control_plane_tools(mcp: Any) -> None:
    """Register all 9 control-plane MCP tools on ``mcp`` when enabled."""
    mcp.tool()(events_emit)
    mcp.tool()(events_recent)
    mcp.tool()(preferences_list)
    mcp.tool()(preferences_update)
    mcp.tool()(decision_cards_list)
    mcp.tool()(decision_cards_create)
    mcp.tool()(pack_telemetry_summary)
    mcp.tool()(harness_status)
    mcp.tool()(capability_gap_report)
