"""Zero-collision multi-agent synergy opt-in MCP tools (spec 0082).

Off by default: `server.py` registers these seven tools only when `HUB_MCP_SYNERGY_ENABLED` is exactly `1`, preserving
`hub-mcp`'s default 37-tool contract (spec 0080), exactly as `paperclip.py` and `signals.py` do. Every call routes
through `loop_control._control`, keeping its `HUB_MCP_LOOP_API_URL` / `HUB_MCP_LOOP_API_TOKEN_FILE` checks, no-proxy
opener, no-redirect handler, bounded timeouts, `X-Central-Hub-Actor` forwarding (the lease holder and handoff sender),
and deep secret redaction.

Read-only (`admin=False`, any signed-in caller; unknown HTTP callers get `forbidden_sign_in_required`):
`lease_list`, `session_resume`, `glossary_check`. Mutating (`admin=True`, `HUB_MCP_ADMIN_GROUPS`,
`forbidden_admin_required`): `lease_acquire`, `lease_release`, `handoff_create`, `id_mint`.

Arguments are checked here before any network call, mirroring loop-engine's own checks (which stay authoritative).
"""

from __future__ import annotations

import os
import re
import urllib.parse

from hub_mcp import loop_control

ENABLED_ENV = "HUB_MCP_SYNERGY_ENABLED"
TOOLS = ("lease_list", "lease_acquire", "lease_release", "handoff_create", "session_resume", "id_mint",
         "glossary_check")

REPO = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:/[A-Za-z0-9][A-Za-z0-9._-]{0,99})?")
BRANCH = re.compile(r"[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}")
TASK_ID = re.compile(r"[a-z0-9][a-z0-9._-]{0,79}")
LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,63}")
AGENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}")
LEASE_ID = re.compile(r"ls-[0-9a-f]{16}")
HANDOFF_ID = re.compile(r"hp-[0-9a-f]{16}")
THREAD_ID = re.compile(r"ct-[0-9a-f]{8,64}")
SHA1 = re.compile(r"[0-9a-f]{40}")
SHA256 = re.compile(r"[0-9a-f]{64}")
PATH = re.compile(r"[\x20-\x5b\x5d-\x7e]{1,512}")  # printable ASCII but the backslash
MODES = ("exclusive_write", "read_verify")
NEXT_ACTIONS = ("build", "verify", "approve", "merge")
NAMESPACES = ("note_id", "spec_id", "decision_id")
TTL_MIN, TTL_MAX = 300, 7200
PATHS_MAX = 200
CHANGED_MAX = 500
SUMMARY_MAX = 4000
COMMAND_MAX = 1000
TEXT_MAX = 20_000
FORCE_REASON_MAX = 500
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


def enabled() -> bool:
    """Whether `HUB_MCP_SYNERGY_ENABLED` is exactly `1`."""
    return os.environ.get(ENABLED_ENV, "") == "1"


def _match(value: object, pattern: re.Pattern[str], message: str) -> None:
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError(message)


def _optional(value: object, pattern: re.Pattern[str], message: str) -> None:
    if value is not None:
        _match(value, pattern, message)


def _check_paths(paths: object, field: str, limit: int, *, allow_empty: bool) -> None:
    low = 0 if allow_empty else 1
    if not isinstance(paths, list) or not low <= len(paths) <= limit:
        raise ValueError(f"{field} is a list of {low} to {limit} repo-relative paths")
    for p in paths:
        if (not isinstance(p, str) or not PATH.fullmatch(p.strip() or "x") or not p.strip() or p.strip().startswith("/")
                or ".." in p.split("/")):
            raise ValueError(f"each of {field} is a repo-relative POSIX path of 1 to 512 printable ASCII characters: "
                             "no leading '/', no backslash and no '..' segment")


def _check_branch(branch: object) -> None:
    _match(branch, BRANCH, "branch is a git branch name of 1 to 200 letters, digits, '.', '_', '/', '+' or '-'")
    if ".." in branch or "//" in branch or branch.endswith(("/", ".", ".lock")):  # type: ignore[operator, union-attr]
        raise ValueError("branch has no '..' or '//' and does not end with '/', '.' or '.lock'")


def _ok_shape(answer: dict, key: str, kind: type) -> dict:
    if answer.get("ok") is True and not isinstance(answer["result"].get(key), kind):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def list_leases(repo: str | None = None) -> dict:
    """GET /workbench/leases: active workspace leases (expired ones reclaimed first), optionally for one repo."""

    def path() -> tuple[str, None]:
        query = {"limit": "200"}
        if repo:
            query["repo"] = repo
        return "/workbench/leases?" + urllib.parse.urlencode(query), None

    answer = loop_control._control(
        lambda: _optional(repo or None, REPO, "repo is null or 'name' / 'owner/name'"), path, admin=False)
    return _ok_shape(answer, "leases", list)


def acquire(
    repo: str,
    branch: str,
    paths: list[str],
    task_id: str | None = None,
    ttl_seconds: int = 1800,
    mode: str = "exclusive_write",
    host_label: str = "mcp",
    force_reason: str | None = None,
) -> dict:
    """POST /workbench/leases: take an exclusive_write (or read_verify) lease on a repo branch and path globs."""

    def check() -> None:
        _match(repo, REPO, "repo is 'name' or 'owner/name': letters, digits, '.', '_' or '-'")
        _check_branch(branch)
        _check_paths(paths, "paths", PATHS_MAX, allow_empty=False)
        _optional(task_id, TASK_ID, "task_id is null or a task id")
        if isinstance(ttl_seconds, bool) or not isinstance(ttl_seconds, int) or not TTL_MIN <= ttl_seconds <= TTL_MAX:
            raise ValueError(f"ttl_seconds is a whole number from {TTL_MIN} to {TTL_MAX}")
        if mode not in MODES:
            raise ValueError(f"mode is one of {', '.join(MODES)}")
        _match(host_label, LABEL, "host_label is 1 to 64 letters, digits, '.', '_', ':' or '-'")
        if force_reason is not None and (not isinstance(force_reason, str)
                                         or not 1 <= len(force_reason.strip()) <= FORCE_REASON_MAX
                                         or _CONTROL.search(force_reason) or "\n" in force_reason):
            raise ValueError(f"force_reason is null or 1 to {FORCE_REASON_MAX} characters on one line")

    def path_and_body() -> tuple[str, dict]:
        body: dict = {"repo": repo, "branch": branch, "paths": paths, "ttl_seconds": ttl_seconds, "mode": mode,
                      "host_label": host_label}
        if task_id is not None:
            body["task_id"] = task_id
        if force_reason is not None:
            body["force_reason"] = force_reason
        return "/workbench/leases", body

    return _ok_shape(loop_control._control(check, path_and_body, admin=True), "lease", dict)


def release(lease_id: str) -> dict:
    """DELETE /workbench/leases/<lease_id>: release the caller's own lease."""

    def path_and_body() -> tuple[str, None, str]:
        return f"/workbench/leases/{urllib.parse.quote(lease_id, safe='')}", None, "DELETE"

    answer = loop_control._control(
        lambda: _match(lease_id, LEASE_ID, "lease_id is 'ls-' and 16 lower-case hex digits"), path_and_body,
        admin=True)
    if answer.get("ok") is True and answer["result"].get("released") is not True:
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def create_handoff(
    task_id: str,
    to_agent: str,
    repo: str,
    branch: str,
    base_sha: str,
    head_sha: str,
    changed_files: list[str],
    diff_sha256: str,
    check_command: str,
    next_action: str = "verify",
    summary_md: str = "",
    task_version: int | None = None,
    thread_id: str | None = None,
    check_receipt_sha256: str | None = None,
    lease_id: str | None = None,
) -> dict:
    """POST /workbench/handoffs: store an `hp-*` handoff packet (optionally downgrading `lease_id` to read_verify)."""

    def check() -> None:
        _match(task_id, TASK_ID, "task_id is a task id: lower-case letters, digits, '.', '_' or '-'")
        _match(to_agent, AGENT, "to_agent is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'")
        _match(repo, REPO, "repo is 'name' or 'owner/name'")
        _check_branch(branch)
        _match(base_sha, SHA1, "base_sha is 40 lower-case hex digits")
        _match(head_sha, SHA1, "head_sha is 40 lower-case hex digits")
        _check_paths(changed_files, "changed_files", CHANGED_MAX, allow_empty=True)
        _match(diff_sha256, SHA256, "diff_sha256 is 64 lower-case hex digits")
        if (not isinstance(check_command, str) or not 1 <= len(check_command.strip()) <= COMMAND_MAX
                or _CONTROL.search(check_command) or "\n" in check_command):
            raise ValueError(f"check_command is one line of 1 to {COMMAND_MAX} characters")
        if next_action not in NEXT_ACTIONS:
            raise ValueError(f"next_action is one of {', '.join(NEXT_ACTIONS)}")
        if not isinstance(summary_md, str) or len(summary_md) > SUMMARY_MAX or _CONTROL.search(summary_md):
            raise ValueError(f"summary_md is at most {SUMMARY_MAX} characters with no control character")
        if task_version is not None and (isinstance(task_version, bool) or not isinstance(task_version, int)
                                         or task_version < 0):
            raise ValueError("task_version is null or a whole number")
        _optional(thread_id, THREAD_ID, "thread_id is null or a chat thread id ('ct-' and hex digits)")
        _optional(check_receipt_sha256, SHA256, "check_receipt_sha256 is null or 64 lower-case hex digits")
        _optional(lease_id, LEASE_ID, "lease_id is null or 'ls-' and 16 lower-case hex digits")

    def path_and_body() -> tuple[str, dict]:
        body: dict = {"task_id": task_id, "to_agent": to_agent, "repo": repo, "branch": branch, "base_sha": base_sha,
                      "head_sha": head_sha, "changed_files": changed_files, "diff_sha256": diff_sha256,
                      "check_command": check_command, "next_action": next_action, "summary_md": summary_md}
        for key, value in (("task_version", task_version), ("thread_id", thread_id),
                           ("check_receipt_sha256", check_receipt_sha256), ("lease_id", lease_id)):
            if value is not None:
                body[key] = value
        return "/workbench/handoffs", body

    return _ok_shape(loop_control._control(check, path_and_body, admin=True), "handoff", dict)


def resume(handoff_id: str) -> dict:
    """GET /workbench/handoffs/<handoff_id>: the deterministic resume payload (at most 4,000 bytes)."""
    answer = loop_control._control(
        lambda: _match(handoff_id, HANDOFF_ID, "handoff_id is 'hp-' and 16 lower-case hex digits"),
        lambda: (f"/workbench/handoffs/{urllib.parse.quote(handoff_id, safe='')}", None),
        admin=False,
    )
    return _ok_shape(answer, "resume", dict)


def mint(namespace: str = "note_id", repo_slug: str | None = None, task_id: str | None = None,
         after: int | None = None) -> dict:
    """POST /workbench/ids/mint: a collision-free note_id, or the next spec_id / decision_id for a repo."""

    def check() -> None:
        if namespace not in NAMESPACES:
            raise ValueError(f"namespace is one of {', '.join(NAMESPACES)}")
        if namespace == "note_id":
            if repo_slug is not None or after is not None:
                raise ValueError("note_id takes no repo_slug or after")
        else:
            _match(repo_slug, REPO, f"{namespace} needs repo_slug: 'name' or 'owner/name'")
            if after is not None and (isinstance(after, bool) or not isinstance(after, int) or not 0 <= after < 9999):
                raise ValueError("after is null or a whole number from 0 to 9998")
        _optional(task_id, TASK_ID, "task_id is null or a task id")

    def path_and_body() -> tuple[str, dict]:
        body: dict = {"namespace": namespace}
        for key, value in (("repo_slug", repo_slug), ("task_id", task_id), ("after", after)):
            if value is not None:
                body[key] = value
        return "/workbench/ids/mint", body

    return _ok_shape(loop_control._control(check, path_and_body, admin=True), "id", str)


def glossary_check(text: str, mode: str = "advisory") -> dict:
    """POST /workbench/glossary/lint: deprecated glossary and banned role-playing-game terms, with replacements."""

    def check() -> None:
        if not isinstance(text, str) or len(text) > TEXT_MAX:
            raise ValueError(f"text is at most {TEXT_MAX} characters")
        if mode not in ("advisory", "strict"):
            raise ValueError("mode is advisory or strict")

    answer = loop_control._control(check, lambda: ("/workbench/glossary/lint", {"text": text, "mode": mode}),
                                   admin=False)
    return _ok_shape(answer, "findings", list)
