"""Seam 2 (spec 0082): cross-client session handoff packets and their resume payload.

A builder on one client (say Antigravity on a Mac) hands a task to a verifier on another (Codex on the agent box, or
the owner approving on the phone) with the exact git state: repo, branch, `base_sha`, `head_sha`, changed files,
`diff_sha256`, the check command and its receipt hash, and the next action. Creating a packet can atomically turn the
builder's `exclusive_write` lease into `read_verify` in the same transaction.

`resume_payload` is deterministic and at most `RESUME_MAX_BYTES` (4,000) bytes as the API sends it: if the receiving
client's `git rev-parse HEAD` is not `head_sha`, it knows to fetch or stop before editing stale code.

`summary_md` is at most 4,000 characters and refused when it looks like it holds a credential (`ontology`'s check).
Standard library only.
"""

from __future__ import annotations

import json
import re
import secrets
from typing import Any, Mapping

from .checkpoint import iso_utc
from .leases import TASK_ID, check_branch, check_lease_id, check_repo, normalize_path
from .ontology import looks_like_a_credential
from .workbench import WorkbenchInvalid, WorkbenchNotFound

NEXT_ACTIONS = ("build", "verify", "approve", "merge")
SUMMARY_MAX = 4000
CHANGED_FILES_MAX = 500
CHECK_COMMAND_MAX = 1000
RESUME_MAX_BYTES = 4000
LIST_DEFAULT, LIST_MAX = 20, 100

HANDOFF_ID = re.compile(r"^hp-[0-9a-f]{16}$")
THREAD_ID = re.compile(r"^ct-[0-9a-f]{8,64}$")  # chat_threads.THREAD_ID
AGENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$")
SHA1 = re.compile(r"^[0-9a-f]{40}$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
_CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")

HANDOFF_COLUMNS = (
    "handoff_id, task_id, task_version, thread_id, from_actor, to_agent, repo, branch, base_sha, head_sha, "
    "changed_files_json, diff_sha256, check_command, check_receipt_sha256, next_action, summary_md, lease_id, created_at"
)
_FIELDS = ("task_id", "task_version", "thread_id", "to_agent", "repo", "branch", "base_sha", "head_sha",
           "changed_files", "diff_sha256", "check_command", "check_receipt_sha256", "next_action", "summary_md",
           "lease_id")
_REQUIRED = ("task_id", "to_agent", "repo", "branch", "base_sha", "head_sha", "changed_files", "diff_sha256",
             "check_command", "next_action")


def check_handoff_id(value: Any) -> str:
    if not isinstance(value, str) or not HANDOFF_ID.match(value):
        raise WorkbenchInvalid("a handoff id is 'hp-' and 16 lower-case hex digits")
    return value


def _hex(value: Any, pattern: re.Pattern[str], field: str, digits: int) -> str:
    if not isinstance(value, str) or not pattern.match(value):
        raise WorkbenchInvalid(f"{field} is {digits} lower-case hex digits")
    return value


def check_packet(data: Any) -> dict[str, Any]:
    """The packet's fields, checked and normalized; raises WorkbenchInvalid naming a field, never its value."""
    if not isinstance(data, Mapping) or set(data) - set(_FIELDS):
        raise WorkbenchInvalid(f"the body takes {', '.join(_FIELDS)}")
    missing = [k for k in _REQUIRED if k not in data]
    if missing:
        raise WorkbenchInvalid(f"the body needs {', '.join(missing)}")
    task_id = data["task_id"]
    if not isinstance(task_id, str) or not TASK_ID.match(task_id):
        raise WorkbenchInvalid("task_id is a task id: lower-case letters, digits, '.', '_' or '-'")
    version = data.get("task_version")
    if version is not None and (type(version) is not int or version < 0):
        raise WorkbenchInvalid("task_version is null or a whole number")
    thread = data.get("thread_id")
    if thread is not None and (not isinstance(thread, str) or not THREAD_ID.match(thread)):
        raise WorkbenchInvalid("thread_id is null or a chat thread id ('ct-' and hex digits)")
    to_agent = data["to_agent"]
    if not isinstance(to_agent, str) or not AGENT.match(to_agent):
        raise WorkbenchInvalid("to_agent is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'")
    files = data["changed_files"]
    if not isinstance(files, list) or len(files) > CHANGED_FILES_MAX:
        raise WorkbenchInvalid(f"changed_files is a list of at most {CHANGED_FILES_MAX} repo-relative paths")
    changed = sorted({normalize_path(f, allow_glob=False, field="changed file") for f in files})
    command = data["check_command"]
    if (not isinstance(command, str) or not 1 <= len(command.strip()) <= CHECK_COMMAND_MAX
            or _CONTROL.search(command) or "\n" in command):
        raise WorkbenchInvalid(f"check_command is one line of 1 to {CHECK_COMMAND_MAX} characters")
    if looks_like_a_credential(command):
        raise WorkbenchInvalid("check_command looks like it holds a credential; it is not stored")
    receipt = data.get("check_receipt_sha256")
    if receipt is not None:
        _hex(receipt, SHA256, "check_receipt_sha256", 64)
    action = data["next_action"]
    if action not in NEXT_ACTIONS:
        raise WorkbenchInvalid(f"next_action is one of {', '.join(NEXT_ACTIONS)}")
    summary = data.get("summary_md", "")
    if not isinstance(summary, str) or len(summary) > SUMMARY_MAX or _CONTROL.search(summary):
        raise WorkbenchInvalid(f"summary_md is at most {SUMMARY_MAX} characters with no control character")
    if looks_like_a_credential(summary):
        raise WorkbenchInvalid("summary_md looks like it holds a credential; it is not stored")
    lease_id = data.get("lease_id")
    if lease_id is not None:
        check_lease_id(lease_id)
    return {
        "task_id": task_id,
        "task_version": version,
        "thread_id": thread,
        "to_agent": to_agent,
        "repo": check_repo(data["repo"]),
        "branch": check_branch(data["branch"]),
        "base_sha": _hex(data["base_sha"], SHA1, "base_sha", 40),
        "head_sha": _hex(data["head_sha"], SHA1, "head_sha", 40),
        "changed_files": changed,
        "diff_sha256": _hex(data["diff_sha256"], SHA256, "diff_sha256", 64),
        "check_command": command.strip(),
        "check_receipt_sha256": receipt,
        "next_action": action,
        "summary_md": summary,
        "lease_id": lease_id,
    }


def handoff_row(row: Mapping[str, Any]) -> dict[str, Any]:
    try:
        files = json.loads(row["changed_files_json"]) if isinstance(row["changed_files_json"], str) else []
    except ValueError:
        files = []
    return {
        "handoff_id": row["handoff_id"],
        "task_id": row["task_id"],
        "task_version": None if row["task_version"] is None else int(row["task_version"]),
        "thread_id": row["thread_id"],
        "from_actor": row["from_actor"],
        "to_agent": row["to_agent"],
        "repo": row["repo"],
        "branch": row["branch"],
        "base_sha": row["base_sha"],
        "head_sha": row["head_sha"],
        "changed_files": [f for f in files if isinstance(f, str)],
        "diff_sha256": row["diff_sha256"],
        "check_command": row["check_command"],
        "check_receipt_sha256": row["check_receipt_sha256"],
        "next_action": row["next_action"],
        "summary_md": row["summary_md"],
        "lease_id": row["lease_id"],
        "created_at": iso_utc(row["created_at"]),
    }


def _size(obj: Mapping[str, Any]) -> int:
    """Bytes as `api._send` writes the body: `json.dumps(sort_keys=True)` plus a newline (ASCII-escaped)."""
    return len(json.dumps(obj, sort_keys=True, default=str)) + 1


def resume_payload(packet: Mapping[str, Any], max_bytes: int = RESUME_MAX_BYTES) -> dict[str, Any]:
    """The packet as a deterministic resume body of at most `max_bytes`: changed files trimmed from the end first,
    then the summary, each trim reported (`changed_files_total`, `changed_files_truncated`, `summary_truncated`)."""
    files = list(packet["changed_files"])
    summary = str(packet.get("summary_md") or "")
    body: dict[str, Any] = {
        "resume": {
            "handoff_id": packet["handoff_id"],
            "task_id": packet["task_id"],
            "task_version": packet["task_version"],
            "thread_id": packet["thread_id"],
            "from_actor": packet["from_actor"],
            "to_agent": packet["to_agent"],
            "next_action": packet["next_action"],
            "repo": packet["repo"],
            "branch": packet["branch"],
            "base_sha": packet["base_sha"],
            "head_sha": packet["head_sha"],
            "diff_sha256": packet["diff_sha256"],
            "check_command": packet["check_command"],
            "check_receipt_sha256": packet["check_receipt_sha256"],
            "lease_id": packet["lease_id"],
            "created_at": packet["created_at"],
            "changed_files": files,
            "changed_files_total": len(files),
            "changed_files_truncated": False,
            "summary_md": summary,
            "summary_truncated": False,
            "verify_before_editing": "git fetch && git rev-parse HEAD must equal head_sha; otherwise stop",
        }
    }
    r = body["resume"]
    body["resume_bytes"] = 9999  # a 4-digit placeholder, so the real (smaller or equal) count never tips it over
    while _size(body) > max_bytes and r["changed_files"]:
        r["changed_files"] = r["changed_files"][:-1]
        r["changed_files_truncated"] = True
    if _size(body) > max_bytes:
        r["summary_truncated"] = True
        lo, hi = 0, len(summary)
        while lo < hi:  # the longest prefix that fits
            mid = (lo + hi + 1) // 2
            r["summary_md"] = summary[:mid]
            if _size(body) <= max_bytes:
                lo = mid
            else:
                hi = mid - 1
        r["summary_md"] = summary[:lo]
    body["resume_bytes"] = 0
    for _ in range(4):  # the count's own digits are part of the body: settle on the fixed point
        if body["resume_bytes"] == _size(body):
            break
        body["resume_bytes"] = _size(body)
    return body


def new_handoff_id() -> str:
    return "hp-" + secrets.token_hex(8)


class HandoffMixin:
    """Handoff packets over a store's `_tx`, `_rows`, `_write`, `_now`, `_event`, and `LeaseMixin`."""

    def create_handoff(self, data: Mapping[str, Any], *, actor: str) -> dict[str, Any]:
        packet = check_packet(data)
        now = self._now()  # type: ignore[attr-defined]
        handoff_id = new_handoff_id()
        lease = None
        with self._tx():  # type: ignore[attr-defined]
            if packet["lease_id"] is not None:
                lease = self.downgrade_lease_in_tx(  # type: ignore[attr-defined]
                    packet["lease_id"], actor=actor, repo=packet["repo"], branch=packet["branch"], now=now)
            self._write(  # type: ignore[attr-defined]
                f"INSERT INTO handoff_packets ({HANDOFF_COLUMNS}) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (handoff_id, packet["task_id"], packet["task_version"], packet["thread_id"], actor, packet["to_agent"],
                 packet["repo"], packet["branch"], packet["base_sha"], packet["head_sha"],
                 json.dumps(packet["changed_files"]), packet["diff_sha256"], packet["check_command"],
                 packet["check_receipt_sha256"], packet["next_action"], packet["summary_md"], packet["lease_id"], now))
            made = self.get_handoff(handoff_id)
        return {"handoff": made, "lease": lease, "lease_transferred": "read_verify" if lease is not None else None}

    def get_handoff(self, handoff_id: str) -> dict[str, Any]:
        check_handoff_id(handoff_id)
        rows = self._rows(f"SELECT {HANDOFF_COLUMNS} FROM handoff_packets WHERE handoff_id = ?", (handoff_id,))  # type: ignore[attr-defined]
        if not rows:
            raise WorkbenchNotFound("no such handoff packet")
        return handoff_row(rows[0])

    def list_handoffs(self, *, task_id: str | None = None, to_agent: str | None = None,
                      limit: int = LIST_DEFAULT) -> dict[str, Any]:
        where, params = ["1 = 1"], []
        if task_id is not None:
            if not TASK_ID.match(task_id):
                raise WorkbenchInvalid("task_id is a task id")
            where.append("task_id = ?")
            params.append(task_id)
        if to_agent is not None:
            if not AGENT.match(to_agent):
                raise WorkbenchInvalid("to_agent is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'")
            where.append("to_agent = ?")
            params.append(to_agent)
        rows = self._rows(  # type: ignore[attr-defined]
            f"SELECT {HANDOFF_COLUMNS} FROM handoff_packets WHERE {' AND '.join(where)} "
            "ORDER BY created_at DESC, handoff_id DESC LIMIT ?", (*params, limit))
        out = []
        for row in rows:
            packet = handoff_row(row)
            packet["changed_files_count"] = len(packet.pop("changed_files"))
            packet["summary_chars"] = len(packet.pop("summary_md") or "")
            out.append(packet)
        return {"handoffs": out, "count": len(out), "limit": limit}


__all__ = [
    "CHANGED_FILES_MAX",
    "HANDOFF_COLUMNS",
    "HandoffMixin",
    "NEXT_ACTIONS",
    "RESUME_MAX_BYTES",
    "SUMMARY_MAX",
    "check_handoff_id",
    "check_packet",
    "handoff_row",
    "resume_payload",
]
