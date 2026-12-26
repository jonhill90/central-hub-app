"""Opt-in Event-Driven Feature Intake MCP tools (`intake_submit`, `intake_list`).

Off by default: `server.py` registers these two tools only when `HUB_MCP_INTAKE_ENABLED` is exactly `1`,
preserving `hub-mcp`'s default 39-tool contract (`test_tool_inventory.py`). Every call routes through
`loop_control._control`, preserving its configuration checks, no-proxy opener, bounded timeouts,
`X-Central-Hub-Actor` forwarding, and deep secret redaction.
"""

from __future__ import annotations

import os
import re
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_INTAKE_ENABLED"
TOOLS = ("intake_submit", "intake_list")

HARNESS_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
ALLOWED_PRIORITIES = ("p0", "p1", "p2", "p3")
ALLOWED_STATUSES = ("new", "triaged", "queued", "dismissed", "promoted")
TITLE_MAX = 200
PROMPT_MAX = 8000
REPO_MAX = 128
TAGS_MAX = 20
TAG_LEN_MAX = 48
LIST_LIMIT_MAX = 200
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

_SECRET_PATTERNS: tuple[re.Pattern[str], ...] = (
    re.compile(r"\bsk-[A-Za-z0-9_-]{12,}"),
    re.compile(r"\bghp_[A-Za-z0-9]{16,}"),
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{16,}"),
    re.compile(r"\bAKIA[0-9A-Z]{16}\b"),
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"),
    re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}"),
)


def enabled() -> bool:
    """Whether `HUB_MCP_INTAKE_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def _reject_secret(value: str, field_name: str) -> None:
    for pattern in _SECRET_PATTERNS:
        if pattern.search(value):
            raise ValueError(f"{field_name} rejected: contains secret-like literal")


def _check_submit_args(
    title: object,
    prompt: object,
    source_harness: object,
    target_repo: object,
    priority: object,
    tags: object,
) -> None:
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= TITLE_MAX or "\x00" in title or _CONTROL.search(title):
        raise ValueError(f"title is 1 to {TITLE_MAX} characters with no control characters")
    _reject_secret(title, "title")

    if not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= PROMPT_MAX or "\x00" in prompt:
        raise ValueError(f"prompt is 1 to {PROMPT_MAX} characters with no NUL byte")
    _reject_secret(prompt, "prompt")

    if not isinstance(source_harness, str) or not HARNESS_RE.fullmatch(source_harness.strip()):
        raise ValueError("source_harness matches [a-zA-Z0-9._-]{1,64}")
    _reject_secret(source_harness, "source_harness")

    if target_repo is not None:
        if not isinstance(target_repo, str) or len(target_repo.strip()) > REPO_MAX or _CONTROL.search(target_repo):
            raise ValueError(f"target_repo is at most {REPO_MAX} characters with no control characters")
        _reject_secret(target_repo, "target_repo")

    if not isinstance(priority, str) or priority.lower() not in ALLOWED_PRIORITIES:
        raise ValueError(f"priority is one of {', '.join(ALLOWED_PRIORITIES)}")

    if tags is not None:
        if not isinstance(tags, list) or len(tags) > TAGS_MAX:
            raise ValueError(f"tags is a list of at most {TAGS_MAX} strings")
        for idx, tag in enumerate(tags):
            if not isinstance(tag, str) or not 1 <= len(tag.strip()) <= TAG_LEN_MAX or _CONTROL.search(tag):
                raise ValueError(f"tags[{idx}] is 1 to {TAG_LEN_MAX} characters with no control characters")
            _reject_secret(tag, f"tags[{idx}]")


def _check_list_args(status: object, source_harness: object, limit: object) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIST_LIMIT_MAX:
        raise ValueError(f"limit is a whole number from 1 to {LIST_LIMIT_MAX}")
    if status is not None and (not isinstance(status, str) or status not in ALLOWED_STATUSES):
        raise ValueError(f"status is one of {', '.join(ALLOWED_STATUSES)}")
    if source_harness is not None and (not isinstance(source_harness, str) or not HARNESS_RE.fullmatch(source_harness)):
        raise ValueError("source_harness matches [a-zA-Z0-9._-]{1,64}")


def submit(
    title: str,
    prompt: str,
    source_harness: str,
    target_repo: str | None = None,
    priority: str = "p2",
    tags: list[str] | None = None,
) -> dict:
    """POST /api/v1/intake: submit and classify a feature intake item (admin-only)."""

    def check() -> None:
        _check_submit_args(title, prompt, source_harness, target_repo, priority, tags)

    def path_and_body() -> tuple[str, dict]:
        body: dict = {
            "title": title.strip(),
            "prompt": prompt.strip(),
            "source_harness": source_harness.strip(),
            "priority": priority.lower(),
        }
        if target_repo is not None and target_repo.strip():
            body["target_repo"] = target_repo.strip()
        if tags is not None:
            body["tags"] = [t.strip() for t in tags if t.strip()]
        return "/api/v1/intake", body

    answer = loop_control._control(check, path_and_body, admin=True)
    if answer.get("ok") is True and not isinstance(answer["result"].get("item"), dict):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def list_items(
    status: str | None = None,
    source_harness: str | None = None,
    limit: int = 50,
) -> dict:
    """GET /api/v1/intake: list submitted feature intake items (read-only)."""

    def path() -> tuple[str, None]:
        query: dict[str, str] = {"limit": str(limit)}
        if status is not None:
            query["status"] = status
        if source_harness is not None:
            query["source_harness"] = source_harness
        return "/api/v1/intake?" + urllib.parse.urlencode(query), None

    answer = loop_control._control(
        lambda: _check_list_args(status, source_harness, limit),
        path,
        admin=False,
    )
    if answer.get("ok") is True and not isinstance(answer["result"].get("items"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer
