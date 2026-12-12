"""Seam 1 (spec 0082): workspace, branch and file-glob leases for every stateless client.

`dispatch.py`'s `_conflicts` guards only dry runs started through `POST /runs`; a builder editing a git worktree from
outside (Antigravity, Claude, Codex, Hermes, OpenClaw, Paperclip, a live box) bypasses it. A lease is a TTL-fenced
mutex any of them takes before writing: one `exclusive_write` lease per `(repo, branch)`, and no two `exclusive_write`
leases in one repo whose path globs can name the same file.

Rules, evaluated in one transaction (`BEGIN IMMEDIATE` in SQLite, `pg_advisory_xact_lock` in PostgreSQL):

1. `exclusive_write` on `main` or `master` is refused: 400 `protected_branch_write_refused`.
2. Leases whose `expires_at <= now` are reclaimed (deleted, with a `reclaimed` event) before any check.
3. Another active `exclusive_write` lease on the same `(repo, branch)`: 409 `branch_lease_conflict` (holder, task,
   expiry).
4. Another active `exclusive_write` lease in the same repo whose globs intersect (`globs_overlap`): 409
   `path_overlap_conflict`, unless the caller passes `force_reason`, which is kept on the lease and in a
   `collision_override` event.

`read_verify` leases (a verifier reading a builder's branch) never conflict. Every lease carries a `fencing_token`
from one monotonic sequence, so a stale holder's write can be told apart from the current holder's.

Standard library only; the SQLite and PostgreSQL stores live in `synergy.py` and `pg_checkpoint.py`.
"""

from __future__ import annotations

import datetime
import fnmatch
import json
import re
import secrets
from functools import lru_cache
from typing import Any, Mapping

from .checkpoint import iso_utc
from .workbench import WorkbenchInvalid, WorkbenchNotFound

LEASE_MODES = ("exclusive_write", "read_verify")
PROTECTED_BRANCHES = frozenset({"main", "master"})
TTL_MIN, TTL_MAX, TTL_DEFAULT = 300, 7200, 1800
GLOBS_MAX = 200
GLOB_MAX_LEN = 512
LIST_MAX = 200
FORCE_REASON_MAX = 500

LEASE_ID = re.compile(r"^ls-[0-9a-f]{16}$")
REPO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:/[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$")
BRANCH = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$")
TASK_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")  # work_store.TASK_ID
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
LABEL = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")
_GLOB_CHARS = re.compile(r"^[\x20-\x7e]+$")
_WILD = re.compile(r"[*?\[]")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")

LEASE_COLUMNS = (
    "lease_id, fencing_token, task_id, run_id, holder_actor, host_label, repo, branch, worktree_id, "
    "path_globs_json, mode, ttl_seconds, force_reason, expires_at, heartbeat_at, created_at"
)


class SynergyRefused(Exception):
    """A synergy request refused with a status, a stable `code`, a fixed sentence and safe extra fields."""

    def __init__(self, status: int, code: str, message: str, extra: Mapping[str, Any] | None = None) -> None:
        super().__init__(message)
        self.status, self.code, self.message, self.extra = status, code, message, dict(extra or {})

    def body(self) -> dict[str, Any]:
        return {**self.extra, "error": self.message, "code": self.code}


# --- validation ------------------------------------------------------------------------------------------------------


def check_repo(value: Any, field: str = "repo") -> str:
    if not isinstance(value, str) or not REPO.match(value):
        raise WorkbenchInvalid(f"{field} is 'name' or 'owner/name': letters, digits, '.', '_' or '-'")
    return value


def check_branch(value: Any, field: str = "branch") -> str:
    if (not isinstance(value, str) or not BRANCH.match(value) or ".." in value or "//" in value or "@{" in value
            or value.endswith(("/", ".", ".lock"))):
        raise WorkbenchInvalid(f"{field} is a git branch name of 1 to 200 characters (no '..', '//' or '@{{')")
    return value


def check_optional(value: Any, pattern: re.Pattern[str], field: str, what: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not pattern.match(value):
        raise WorkbenchInvalid(f"{field} is null or {what}")
    return value


def check_lease_id(value: Any) -> str:
    if not isinstance(value, str) or not LEASE_ID.match(value):
        raise WorkbenchInvalid("a lease id is 'ls-' and 16 lower-case hex digits")
    return value


def check_ttl(value: Any) -> int:
    if type(value) is not int or not TTL_MIN <= value <= TTL_MAX:
        raise WorkbenchInvalid(f"ttl_seconds is a whole number from {TTL_MIN} to {TTL_MAX}")
    return value


def check_force_reason(value: Any) -> str | None:
    if value is None:
        return None
    if (not isinstance(value, str) or not 1 <= len(value.strip()) <= FORCE_REASON_MAX or _CONTROL.search(value)):
        raise WorkbenchInvalid(f"force_reason is null or 1 to {FORCE_REASON_MAX} characters with no control character")
    return value.strip()


def normalize_path(value: Any, *, allow_glob: bool = True, field: str = "path") -> str:
    """One repo-relative POSIX path or glob, normalized: no leading '/', no '\\', no '..', no '.' or empty segment.

    A literal path (no `*`, `?` or `[`) names that file or everything below that directory, so it is stored as
    `<path>/**` (and `**` matches zero segments, so the file itself is still covered). A trailing `/` means the same.
    """
    if not isinstance(value, str) or not value.strip():
        raise WorkbenchInvalid(f"a {field} is a non-empty repo-relative POSIX path")
    text = value.strip()
    if len(text) > GLOB_MAX_LEN or not _GLOB_CHARS.match(text) or "\\" in text:
        raise WorkbenchInvalid(f"a {field} is 1 to {GLOB_MAX_LEN} printable ASCII characters with no backslash")
    if text.startswith("/"):
        raise WorkbenchInvalid(f"a {field} is relative to the repo root (no leading '/')")
    trailing = text.endswith("/")
    segments = [s for s in text.split("/") if s not in ("", ".")]
    if not segments or any(s == ".." for s in segments):
        raise WorkbenchInvalid(f"a {field} has no '..' segment and names something under the repo root")
    wild = any(_WILD.search(s) for s in segments)
    if wild and not allow_glob:
        raise WorkbenchInvalid(f"a {field} is a plain path, not a glob")
    if allow_glob:
        segments = ["**" if "**" in s and s.replace("*", "") == "" else s for s in segments]
        if (not wild or trailing) and segments[-1] != "**":
            segments.append("**")
        collapsed: list[str] = []
        for s in segments:
            if not (s == "**" and collapsed and collapsed[-1] == "**"):
                collapsed.append(s)
        segments = collapsed
    return "/".join(segments)


def normalize_globs(values: Any, field: str = "paths") -> tuple[str, ...]:
    if not isinstance(values, list) or not 1 <= len(values) <= GLOBS_MAX:
        raise WorkbenchInvalid(f"{field} is a list of 1 to {GLOBS_MAX} repo-relative paths or globs")
    out: list[str] = []
    for v in values:
        g = normalize_path(v, field="path or glob")
        if g not in out:
            out.append(g)
    return tuple(sorted(out))


# --- deterministic glob intersection ---------------------------------------------------------------------------------


def _segment_overlap(a: str, b: str) -> bool:
    a_wild, b_wild = bool(_WILD.search(a)), bool(_WILD.search(b))
    if not a_wild and not b_wild:
        return a == b
    if not a_wild:
        return fnmatch.fnmatchcase(a, b)
    if not b_wild:
        return fnmatch.fnmatchcase(b, a)
    # Both wild: they can share a name unless their literal heads or tails already disagree (conservative).
    head_a, head_b = _WILD.split(a, 1)[0], _WILD.split(b, 1)[0]
    tail_a, tail_b = re.split(r"[*?\]]", a)[-1], re.split(r"[*?\]]", b)[-1]
    if not (head_a.startswith(head_b) or head_b.startswith(head_a)):
        return False
    return tail_a.endswith(tail_b) or tail_b.endswith(tail_a)


def globs_overlap(a: str, b: str) -> bool:
    """Whether some repo path can match both normalized globs (`**` spans zero or more whole segments).

    Exact for literal-vs-glob segments; conservative (it may answer True) when two wild segments meet.
    """
    sa, sb = tuple(a.split("/")), tuple(b.split("/"))

    @lru_cache(maxsize=None)
    def walk(i: int, j: int) -> bool:
        if i == len(sa) and j == len(sb):
            return True
        if i < len(sa) and sa[i] == "**":
            return walk(i + 1, j) or (j < len(sb) and walk(i, j + 1))
        if j < len(sb) and sb[j] == "**":
            return walk(i, j + 1) or (i < len(sa) and walk(i + 1, j))
        if i == len(sa) or j == len(sb):
            return False
        return _segment_overlap(sa[i], sb[j]) and walk(i + 1, j + 1)

    return walk(0, 0)


def first_overlap(mine: tuple[str, ...], theirs: tuple[str, ...]) -> tuple[str, str] | None:
    for x in mine:
        for y in theirs:
            if globs_overlap(x, y):
                return x, y
    return None


# --- the store mixin ---------------------------------------------------------------------------------------------------


def new_lease_id() -> str:
    return "ls-" + secrets.token_hex(8)


def lease_row(row: Mapping[str, Any]) -> dict[str, Any]:
    try:
        globs = json.loads(row["path_globs_json"]) if isinstance(row["path_globs_json"], str) else []
    except ValueError:
        globs = []
    return {
        "lease_id": row["lease_id"],
        "fencing_token": int(row["fencing_token"]),
        "task_id": row["task_id"],
        "run_id": row["run_id"],
        "holder_actor": row["holder_actor"],
        "host_label": row["host_label"],
        "repo": row["repo"],
        "branch": row["branch"],
        "worktree_id": row["worktree_id"],
        "paths": [g for g in globs if isinstance(g, str)],
        "mode": row["mode"],
        "ttl_seconds": int(row["ttl_seconds"]),
        "force_reason": row["force_reason"],
        "expires_at": iso_utc(row["expires_at"]),
        "heartbeat_at": iso_utc(row["heartbeat_at"]),
        "created_at": iso_utc(row["created_at"]),
    }


class LeaseMixin:
    """Lease rules over a store's `_tx`, `_rows`, `_write`, `_now`, `_lock_synergy`, `_next_sequence`, `_event`."""

    def _reclaim_expired(self, now: datetime.datetime) -> list[str]:
        gone = self._rows(  # type: ignore[attr-defined]
            "SELECT lease_id, holder_actor FROM workspace_leases WHERE expires_at <= ? ORDER BY lease_id", (now,))
        for row in gone:
            self._write("DELETE FROM workspace_leases WHERE lease_id = ?", (row["lease_id"],))  # type: ignore[attr-defined]
            self._event("reclaimed", row["lease_id"], "system", {"holder_actor": row["holder_actor"]})  # type: ignore[attr-defined]
        return [r["lease_id"] for r in gone]

    def _active_lease(self, lease_id: str) -> dict[str, Any]:
        rows = self._rows(f"SELECT {LEASE_COLUMNS} FROM workspace_leases WHERE lease_id = ?", (lease_id,))  # type: ignore[attr-defined]
        if not rows:
            raise WorkbenchNotFound("no such active lease (released, expired or never taken)")
        return rows[0]

    def list_leases(self, *, repo: str | None = None, task_id: str | None = None, limit: int = 100) -> dict[str, Any]:
        now = self._now()  # type: ignore[attr-defined]
        with self._tx():  # type: ignore[attr-defined]
            self._lock_synergy("leases")  # type: ignore[attr-defined]
            reclaimed = self._reclaim_expired(now)
            where, params = ["1 = 1"], []
            if repo is not None:
                where.append("repo = ?")
                params.append(check_repo(repo))
            if task_id is not None:
                where.append("task_id = ?")
                params.append(check_optional(task_id, TASK_ID, "task_id", "a task id"))
            rows = self._rows(  # type: ignore[attr-defined]
                f"SELECT {LEASE_COLUMNS} FROM workspace_leases WHERE {' AND '.join(where)} "
                f"ORDER BY repo, branch, fencing_token LIMIT ?", (*params, limit))
        leases = [lease_row(r) for r in rows]
        return {"leases": leases, "count": len(leases), "reclaimed": len(reclaimed), "now": iso_utc(now)}

    def acquire_lease(self, data: Mapping[str, Any], *, actor: str) -> dict[str, Any]:
        allowed = {"repo", "branch", "paths", "task_id", "run_id", "host_label", "worktree_id", "mode", "ttl_seconds",
                   "force_reason"}
        if not isinstance(data, Mapping) or set(data) - allowed:
            raise WorkbenchInvalid(f"the body takes {', '.join(sorted(allowed))}")
        repo = check_repo(data.get("repo"))
        branch = check_branch(data.get("branch"))
        globs = normalize_globs(data.get("paths"))
        mode = data.get("mode", "exclusive_write")
        if mode not in LEASE_MODES:
            raise WorkbenchInvalid(f"mode is one of {', '.join(LEASE_MODES)}")
        ttl = check_ttl(data.get("ttl_seconds", TTL_DEFAULT))
        task_id = check_optional(data.get("task_id"), TASK_ID, "task_id", "a task id")
        run_id = check_optional(data.get("run_id"), RUN_ID, "run_id", "a run id")
        host_label = check_optional(data.get("host_label", "unknown"), LABEL, "host_label", "a short label") or "unknown"
        worktree_id = check_optional(data.get("worktree_id"), LABEL, "worktree_id", "a short label")
        force_reason = check_force_reason(data.get("force_reason"))
        if mode == "exclusive_write" and branch in PROTECTED_BRANCHES:
            raise SynergyRefused(400, "protected_branch_write_refused",
                                 "exclusive_write on main or master is refused; lease a feature branch",
                                 {"branch": branch})
        now = self._now()  # type: ignore[attr-defined]
        overrides: list[tuple[str, tuple[str, str]]] = []
        with self._tx():  # type: ignore[attr-defined]
            self._lock_synergy("leases")  # type: ignore[attr-defined]
            reclaimed = self._reclaim_expired(now)
            if mode == "exclusive_write":
                held = self._rows(  # type: ignore[attr-defined]
                    f"SELECT {LEASE_COLUMNS} FROM workspace_leases WHERE repo = ? AND mode = 'exclusive_write' "
                    "ORDER BY fencing_token", (repo,))
                for row in held:
                    if row["branch"] == branch:
                        raise SynergyRefused(409, "branch_lease_conflict",
                                             "another client holds an exclusive_write lease on this branch",
                                             _holder(row))
                for row in held:
                    hit = first_overlap(globs, tuple(lease_row(row)["paths"]))
                    if hit is not None and force_reason is None:
                        raise SynergyRefused(409, "path_overlap_conflict",
                                             "another exclusive_write lease in this repo covers an overlapping path; "
                                             "pass force_reason to override",
                                             {**_holder(row), "branch": row["branch"], "path": hit[0],
                                              "held_path": hit[1]})
                    if hit is not None:
                        overrides.append((row["lease_id"], hit))  # recorded once the new lease id exists
            token = self._next_sequence("lease_fencing_token")  # type: ignore[attr-defined]
            lease_id = new_lease_id()
            expires = now + datetime.timedelta(seconds=ttl)
            self._write(  # type: ignore[attr-defined]
                f"INSERT INTO workspace_leases ({LEASE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (lease_id, token, task_id, run_id, actor, host_label, repo, branch, worktree_id,
                 json.dumps(list(globs)), mode, ttl, force_reason, expires, now, now))
            self._event("acquired", lease_id, actor, {"repo": repo, "branch": branch, "mode": mode,  # type: ignore[attr-defined]
                                                      "fencing_token": token})
            for overridden, hit in overrides:
                self._event("collision_override", lease_id, actor,  # type: ignore[attr-defined]
                            {"overridden_lease_id": overridden, "path": hit[0], "held_path": hit[1],
                             "force_reason": force_reason})
            made = lease_row(self._active_lease(lease_id))
        return {"lease": made, "reclaimed": len(reclaimed)}

    def _check_holder(self, row: Mapping[str, Any], actor: str, fencing_token: Any, force_reason: str | None) -> None:
        if fencing_token is not None:
            if type(fencing_token) is not int or fencing_token < 1:
                raise WorkbenchInvalid("fencing_token is null or a positive whole number")
            if int(row["fencing_token"]) != fencing_token:
                raise SynergyRefused(409, "stale_fencing_token", "the fencing token is not this lease's current one",
                                     {"lease_id": row["lease_id"]})
        if row["holder_actor"] != actor and force_reason is None:
            raise SynergyRefused(403, "lease_holder_mismatch",
                                 "only the lease's holder may change it; pass force_reason to override",
                                 {"lease_id": row["lease_id"], "holder_actor": row["holder_actor"]})

    def update_lease(self, lease_id: str, data: Mapping[str, Any], *, actor: str) -> dict[str, Any]:
        """Heartbeat (extend by `ttl_seconds`, default the lease's own) and/or downgrade to `read_verify`."""
        check_lease_id(lease_id)
        allowed = {"ttl_seconds", "mode", "fencing_token", "force_reason"}
        if not isinstance(data, Mapping) or set(data) - allowed:
            raise WorkbenchInvalid(f"the body takes {', '.join(sorted(allowed))}")
        mode = data.get("mode")
        if mode is not None and mode not in LEASE_MODES:
            raise WorkbenchInvalid(f"mode is one of {', '.join(LEASE_MODES)}")
        ttl = check_ttl(data["ttl_seconds"]) if "ttl_seconds" in data else None
        force_reason = check_force_reason(data.get("force_reason"))
        now = self._now()  # type: ignore[attr-defined]
        with self._tx():  # type: ignore[attr-defined]
            self._lock_synergy("leases")  # type: ignore[attr-defined]
            self._reclaim_expired(now)
            row = self._active_lease(lease_id)
            self._check_holder(row, actor, data.get("fencing_token"), force_reason)
            if mode == "exclusive_write" and row["mode"] != "exclusive_write":
                raise SynergyRefused(400, "lease_upgrade_refused",
                                     "a read_verify lease is not upgraded; acquire a new exclusive_write lease",
                                     {"lease_id": lease_id})
            new_mode = mode or row["mode"]
            new_ttl = ttl if ttl is not None else int(row["ttl_seconds"])
            self._write(  # type: ignore[attr-defined]
                "UPDATE workspace_leases SET mode = ?, ttl_seconds = ?, expires_at = ?, heartbeat_at = ? "
                "WHERE lease_id = ?", (new_mode, new_ttl, now + datetime.timedelta(seconds=new_ttl), now, lease_id))
            kind = "downgraded" if new_mode != row["mode"] else "heartbeat"
            self._event(kind, lease_id, actor, {"mode": new_mode, "force_reason": force_reason})  # type: ignore[attr-defined]
            made = lease_row(self._active_lease(lease_id))
        return {"lease": made}

    def release_lease(self, lease_id: str, data: Mapping[str, Any] | None = None, *, actor: str) -> dict[str, Any]:
        check_lease_id(lease_id)
        data = data or {}
        allowed = {"fencing_token", "force_reason"}
        if not isinstance(data, Mapping) or set(data) - allowed:
            raise WorkbenchInvalid(f"the body takes {', '.join(sorted(allowed))}")
        force_reason = check_force_reason(data.get("force_reason"))
        now = self._now()  # type: ignore[attr-defined]
        with self._tx():  # type: ignore[attr-defined]
            self._lock_synergy("leases")  # type: ignore[attr-defined]
            self._reclaim_expired(now)
            row = self._active_lease(lease_id)
            self._check_holder(row, actor, data.get("fencing_token"), force_reason)
            self._write("DELETE FROM workspace_leases WHERE lease_id = ?", (lease_id,))  # type: ignore[attr-defined]
            self._event("released", lease_id, actor, {"force_reason": force_reason})  # type: ignore[attr-defined]
        return {"released": True, "lease_id": lease_id, "fencing_token": int(row["fencing_token"])}

    def downgrade_lease_in_tx(self, lease_id: str, *, actor: str, repo: str, branch: str,
                              now: datetime.datetime) -> dict[str, Any]:
        """Inside a caller's transaction: turn the holder's lease on `(repo, branch)` into `read_verify`."""
        check_lease_id(lease_id)
        self._lock_synergy("leases")  # type: ignore[attr-defined]
        self._reclaim_expired(now)
        row = self._active_lease(lease_id)
        self._check_holder(row, actor, None, None)
        if row["repo"] != repo or row["branch"] != branch:
            raise SynergyRefused(400, "lease_mismatch", "the lease is for another repo or branch than the handoff",
                                 {"lease_id": lease_id})
        self._write("UPDATE workspace_leases SET mode = 'read_verify', heartbeat_at = ? WHERE lease_id = ?",  # type: ignore[attr-defined]
                    (now, lease_id))
        self._event("downgraded", lease_id, actor, {"mode": "read_verify", "via": "handoff"})  # type: ignore[attr-defined]
        return lease_row(self._active_lease(lease_id))


def _holder(row: Mapping[str, Any]) -> dict[str, Any]:
    return {"lease_id": row["lease_id"], "holder_actor": row["holder_actor"], "task_id": row["task_id"],
            "expires_at": iso_utc(row["expires_at"])}


__all__ = [
    "GLOBS_MAX",
    "LEASE_COLUMNS",
    "LEASE_MODES",
    "LIST_MAX",
    "LeaseMixin",
    "PROTECTED_BRANCHES",
    "SynergyRefused",
    "TTL_DEFAULT",
    "TTL_MAX",
    "TTL_MIN",
    "check_branch",
    "check_lease_id",
    "check_repo",
    "first_overlap",
    "globs_overlap",
    "lease_row",
    "normalize_globs",
    "normalize_path",
]
