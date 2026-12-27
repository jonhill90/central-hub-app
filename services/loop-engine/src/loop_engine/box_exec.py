"""Scoped 1-tool Agent-Box execution contract (RB-0314 / SPEC-0108 / D-0031).

Pure Python stdlib only. Replaces large per-command MCP tool lists with one
strictly sandboxed, auditable, ``shell=False`` execution primitive backed by a
SQLite WAL audit log (``BoxExecStore``).

Design guarantees:
- Rejects host/local escape targets (``host``, ``local``, ``localhost``, ``mac``,
  ``zone2``, ``node``, ``host-*``, ``local-*``, ``..``, ``/``).
- Rejects unknown or non-running boxes via pluggable ``box_lookup(box_id)``.
- Strict ``argv: list[str]`` (1..64 non-empty strings, no NUL, <= 4096 chars each).
- Rejects shell interpreters as ``argv[0]`` unless explicitly allowlisted and
  rejects metacharacter injection in ``argv[0]``.
- Never calls host ``subprocess.run`` on Zone 2; executes strictly via a
  pluggable sandbox ``runner(box_id, argv, timeout_seconds, max_output_bytes, cwd)``.
- Hard bounds: ``timeout_seconds`` in ``1..120``, ``max_output_bytes`` in
  ``256..65536``.
- Secret scrubbing via ``agy_adapter.scrub_text`` on stdout, stderr, and logged
  ``argv`` before returning or persisting.
"""

from __future__ import annotations

import json
import math
import os
import re
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping

from .agy_adapter import scrub_text

BOX_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
FORBIDDEN_BOX_IDS = frozenset({"host", "local", "localhost", "mac", "zone2", "node"})
FORBIDDEN_BOX_PREFIXES = ("host-", "local-")
ACTIVE_BOX_STATES = frozenset({"running", "active", "ready"})

MAX_ARGV_LEN = 64
MAX_ARG_CHARS = 4096
MIN_TIMEOUT_SECONDS = 1
MAX_TIMEOUT_SECONDS = 120
DEFAULT_TIMEOUT_SECONDS = 30
MIN_OUTPUT_BYTES = 256
MAX_OUTPUT_BYTES = 65536
DEFAULT_OUTPUT_BYTES = 16384

SHELL_INTERPRETERS = frozenset({
    "sh",
    "bash",
    "zsh",
    "dash",
    "fish",
    "/bin/sh",
    "/bin/bash",
    "/bin/zsh",
    "cmd",
    "powershell",
    "pwsh",
})
ARGV0_METACHARS = frozenset(";|&$`><\n")

BoxLookup = Callable[[str], Mapping[str, Any] | bool | str | None]
BoxRunner = Callable[[str, list[str], float, int, str | None], Mapping[str, Any]]


class BoxExecInvalid(ValueError):
    """Raised when box_exec arguments fail validation or safety checks."""


class BoxExecForbidden(PermissionError):
    """Raised when a box target is forbidden, missing, or not running."""


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def validate_box_id(box_id: Any) -> str:
    if not isinstance(box_id, str):
        raise BoxExecInvalid("box_id must be a string")
    raw = box_id.strip()
    if not raw or ".." in raw or "/" in raw or "\\" in raw:
        raise BoxExecForbidden("host/path escape box_id rejected")
    low = raw.lower()
    if low in FORBIDDEN_BOX_IDS or low.startswith(FORBIDDEN_BOX_PREFIXES):
        raise BoxExecForbidden(f"host execution target rejected: {raw!r}")
    if not BOX_ID_RE.fullmatch(raw):
        raise BoxExecInvalid("box_id must match ^[a-z0-9][a-z0-9._-]{1,63}$")
    return raw


def _is_valid_audit_box_id(box_id: Any) -> bool:
    if not isinstance(box_id, str):
        return False
    return bool(BOX_ID_RE.fullmatch(box_id.strip()))


def validate_argv(
    argv: Any,
    *,
    allowlisted_shells: frozenset[str] = frozenset(),
) -> list[str]:
    if isinstance(argv, str) or not isinstance(argv, list):
        raise BoxExecInvalid("argv must be a non-empty list of strings (shell=False)")
    if not 1 <= len(argv) <= MAX_ARGV_LEN:
        raise BoxExecInvalid(f"argv must contain between 1 and {MAX_ARGV_LEN} items")
    cleaned: list[str] = []
    for item in argv:
        if not isinstance(item, str) or not item:
            raise BoxExecInvalid("each argv item must be a non-empty string")
        if "\x00" in item:
            raise BoxExecInvalid("argv items must not contain NUL bytes")
        if len(item) > MAX_ARG_CHARS:
            raise BoxExecInvalid(f"each argv item must be <= {MAX_ARG_CHARS} characters")
        cleaned.append(item)

    program = cleaned[0]
    if any(ch in ARGV0_METACHARS for ch in program):
        raise BoxExecInvalid("shell metacharacters in argv[0] are forbidden")
    basename = program.rsplit("/", 1)[-1].lower()
    if (
        (program.lower() in SHELL_INTERPRETERS or basename in SHELL_INTERPRETERS)
        and program.lower() not in allowlisted_shells
        and basename not in allowlisted_shells
    ):
        raise BoxExecInvalid(f"shell interpreter {program!r} is forbidden in argv[0]")
    return cleaned


def validate_timeout(timeout_seconds: Any) -> float:
    if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, (int, float)):
        raise BoxExecInvalid("timeout_seconds must be a number between 1 and 120")
    if not math.isfinite(timeout_seconds):
        raise BoxExecInvalid("timeout_seconds must be a finite number between 1 and 120")
    if timeout_seconds < MIN_TIMEOUT_SECONDS or timeout_seconds > MAX_TIMEOUT_SECONDS:
        raise BoxExecInvalid(
            f"timeout_seconds must be between {MIN_TIMEOUT_SECONDS} and {MAX_TIMEOUT_SECONDS}"
        )
    return float(timeout_seconds)


def validate_max_output_bytes(max_output_bytes: Any) -> int:
    if isinstance(max_output_bytes, bool) or not isinstance(max_output_bytes, int):
        raise BoxExecInvalid("max_output_bytes must be an integer between 256 and 65536")
    if max_output_bytes < MIN_OUTPUT_BYTES or max_output_bytes > MAX_OUTPUT_BYTES:
        raise BoxExecInvalid(
            f"max_output_bytes must be between {MIN_OUTPUT_BYTES} and {MAX_OUTPUT_BYTES}"
        )
    return max_output_bytes


def validate_cwd(cwd: Any) -> str | None:
    if cwd is None:
        return None
    if not isinstance(cwd, str) or not cwd.strip():
        raise BoxExecInvalid("cwd must be a non-empty string or null")
    if "\x00" in cwd or "\n" in cwd or ".." in cwd.split("/"):
        raise BoxExecInvalid("cwd contains forbidden characters or path traversal")
    return cwd.strip()


def _truncate_utf8(text: str, max_bytes: int) -> tuple[str, bool]:
    raw = text.encode("utf-8", errors="replace")
    if len(raw) <= max_bytes:
        return text, False
    return raw[:max_bytes].decode("utf-8", errors="ignore"), True


def _check_box_running(box_id: str, box_lookup: BoxLookup | None) -> None:
    if box_lookup is None:
        raise BoxExecForbidden("no sandbox box lookup configured")
    info = box_lookup(box_id)
    if info is None or info is False:
        raise BoxExecForbidden(f"box {box_id!r} not found")
    if info is True:
        return
    if isinstance(info, str):
        if info.strip().lower() not in ACTIVE_BOX_STATES:
            raise BoxExecForbidden(f"box {box_id!r} is not running (state={info!r})")
        return
    if isinstance(info, Mapping):
        state = str(info.get("state") or info.get("status") or "").strip().lower()
        if state not in ACTIVE_BOX_STATES:
            raise BoxExecForbidden(f"box {box_id!r} is not running (state={state!r})")
        return
    raise BoxExecForbidden(f"box {box_id!r} is not running")


def _default_unavailable_runner(
    box_id: str,
    argv: list[str],
    timeout_seconds: float,
    max_output_bytes: int,
    cwd: str | None,
) -> Mapping[str, Any]:
    raise BoxExecForbidden(
        f"no sandbox runner attached for box {box_id!r}; host execution is forbidden"
    )


class BoxExecStore:
    """SQLite WAL audit store for ``box_exec`` invocations."""

    def __init__(self, db_path: str | os.PathLike[str] = ":memory:") -> None:
        self._db_path = str(db_path)
        self._lock = threading.Lock()
        if self._db_path != ":memory:":
            Path(self._db_path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA busy_timeout=5000")
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS box_exec_audit (
                    exec_id TEXT PRIMARY KEY,
                    box_id TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    argv_scrubbed TEXT NOT NULL,
                    cwd TEXT,
                    started_at TEXT NOT NULL,
                    ended_at TEXT NOT NULL,
                    duration_ms INTEGER NOT NULL,
                    exit_code INTEGER,
                    timed_out INTEGER NOT NULL,
                    truncated INTEGER NOT NULL,
                    snapshot_ref TEXT,
                    status TEXT NOT NULL
                )
                """
            )
            self._conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_box_exec_audit_box_started "
                "ON box_exec_audit (box_id, started_at DESC)"
            )
            self._conn.commit()

    def record(
        self,
        *,
        exec_id: str,
        box_id: str,
        actor: str,
        argv_scrubbed: list[str],
        cwd: str | None,
        started_at: str,
        ended_at: str,
        duration_ms: int,
        exit_code: int | None,
        timed_out: bool,
        truncated: bool,
        snapshot_ref: str | None,
        status: str,
    ) -> None:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO box_exec_audit (
                    exec_id, box_id, actor, argv_scrubbed, cwd,
                    started_at, ended_at, duration_ms, exit_code,
                    timed_out, truncated, snapshot_ref, status
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    exec_id,
                    box_id,
                    actor,
                    json.dumps(argv_scrubbed),
                    cwd,
                    started_at,
                    ended_at,
                    int(max(0, duration_ms)),
                    exit_code,
                    1 if timed_out else 0,
                    1 if truncated else 0,
                    snapshot_ref,
                    status,
                ),
            )
            self._conn.commit()

    def list_audit(self, box_id: str | None = None, limit: int = 50) -> dict[str, Any]:
        bounded = min(max(int(limit), 1), 200)
        with self._lock:
            if box_id is not None:
                rows = self._conn.execute(
                    """
                    SELECT * FROM box_exec_audit
                    WHERE box_id = ?
                    ORDER BY started_at DESC, rowid DESC
                    LIMIT ?
                    """,
                    (box_id, bounded),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    """
                    SELECT * FROM box_exec_audit
                    ORDER BY started_at DESC, rowid DESC
                    LIMIT ?
                    """,
                    (bounded,),
                ).fetchall()
        records = [
            {
                "exec_id": row["exec_id"],
                "box_id": row["box_id"],
                "actor": row["actor"],
                "argv_scrubbed": json.loads(row["argv_scrubbed"]),
                "cwd": row["cwd"],
                "started_at": row["started_at"],
                "ended_at": row["ended_at"],
                "duration_ms": row["duration_ms"],
                "exit_code": row["exit_code"],
                "timed_out": bool(row["timed_out"]),
                "truncated": bool(row["truncated"]),
                "snapshot_ref": row["snapshot_ref"],
                "status": row["status"],
            }
            for row in rows
        ]
        return {"records": records, "count": len(records)}


def execute_box_command(
    *,
    box_id: str,
    argv: Any,
    actor: str = "system",
    timeout_seconds: int | float = DEFAULT_TIMEOUT_SECONDS,
    max_output_bytes: int = DEFAULT_OUTPUT_BYTES,
    cwd: str | None = None,
    snapshot_ref: str | None = None,
    box_lookup: BoxLookup | None = None,
    runner: BoxRunner | None = None,
    store: BoxExecStore | None = None,
    allowlisted_shells: frozenset[str] = frozenset(),
) -> dict[str, Any]:
    """Validate, execute in a sandboxed box, scrub output, and persist audit telemetry."""
    exec_id = f"bexec_{uuid.uuid4().hex[:16]}"
    started_at = _utc_now_iso()
    t0 = time.monotonic()
    actor_clean = scrub_text(str(actor or "system"))[:128]
    snap_clean = scrub_text(str(snapshot_ref))[:128] if snapshot_ref else None
    argv_scrubbed: list[str] = (
        [scrub_text(str(a)) for a in argv]
        if isinstance(argv, list)
        else [scrub_text(str(argv))]
    )

    def _audit_rejection(valid_box: str, cwd_val: str | None) -> None:
        if store is not None:
            ended_at = _utc_now_iso()
            duration_ms = int((time.monotonic() - t0) * 1000)
            store.record(
                exec_id=exec_id,
                box_id=valid_box,
                actor=actor_clean,
                argv_scrubbed=argv_scrubbed,
                cwd=cwd_val,
                started_at=started_at,
                ended_at=ended_at,
                duration_ms=duration_ms,
                exit_code=None,
                timed_out=False,
                truncated=False,
                snapshot_ref=snap_clean,
                status="rejected",
            )

    try:
        valid_box_id = validate_box_id(box_id)
    except (BoxExecInvalid, BoxExecForbidden):
        if _is_valid_audit_box_id(box_id):
            _audit_rejection(box_id.strip(), None)
        raise

    try:
        valid_argv = validate_argv(argv, allowlisted_shells=allowlisted_shells)
        argv_scrubbed = [scrub_text(a) for a in valid_argv]
        valid_timeout = validate_timeout(timeout_seconds)
        valid_max_bytes = validate_max_output_bytes(max_output_bytes)
        valid_cwd = validate_cwd(cwd)
        _check_box_running(valid_box_id, box_lookup)
    except (BoxExecInvalid, BoxExecForbidden):
        _audit_rejection(valid_box_id, cwd if isinstance(cwd, str) else None)
        raise

    active_runner = runner or _default_unavailable_runner
    timed_out = False
    exit_code: int | None = None
    raw_stdout = ""
    raw_stderr = ""
    try:
        result = active_runner(valid_box_id, list(valid_argv), valid_timeout, valid_max_bytes, valid_cwd)
        raw_stdout = str(result.get("stdout") or "")
        raw_stderr = str(result.get("stderr") or "")
        timed_out = bool(result.get("timed_out", False))
        exit_val = result.get("exit_code")
        exit_code = int(exit_val) if exit_val is not None else None
    except TimeoutError:
        timed_out = True
        exit_code = None
    except BoxExecForbidden:
        _audit_rejection(valid_box_id, valid_cwd)
        raise

    scrubbed_stdout = scrub_text(raw_stdout)
    scrubbed_stderr = scrub_text(raw_stderr)
    out_raw_len = len(scrubbed_stdout.encode("utf-8", errors="replace"))
    err_raw_len = len(scrubbed_stderr.encode("utf-8", errors="replace"))
    if out_raw_len + err_raw_len <= valid_max_bytes:
        out_text, out_trunc = scrubbed_stdout, False
        err_text, err_trunc = scrubbed_stderr, False
    else:
        err_budget = min(err_raw_len, valid_max_bytes // 4) if err_raw_len > 0 else 0
        out_budget = max(0, valid_max_bytes - err_budget)
        out_text, out_trunc = _truncate_utf8(scrubbed_stdout, out_budget)
        remaining_bytes = max(0, valid_max_bytes - len(out_text.encode("utf-8")))
        err_text, err_trunc = _truncate_utf8(scrubbed_stderr, remaining_bytes)
    truncated = out_trunc or err_trunc

    ended_at = _utc_now_iso()
    duration_ms = int((time.monotonic() - t0) * 1000)

    if timed_out:
        status = "timeout"
    elif exit_code == 0:
        status = "completed"
    else:
        status = "failed"

    if store is not None:
        store.record(
            exec_id=exec_id,
            box_id=valid_box_id,
            actor=actor_clean,
            argv_scrubbed=argv_scrubbed,
            cwd=valid_cwd,
            started_at=started_at,
            ended_at=ended_at,
            duration_ms=duration_ms,
            exit_code=exit_code,
            timed_out=timed_out,
            truncated=truncated,
            snapshot_ref=snap_clean,
            status=status,
        )

    return {
        "exec_id": exec_id,
        "box_id": valid_box_id,
        "actor": actor_clean,
        "argv_scrubbed": argv_scrubbed,
        "cwd": valid_cwd,
        "started_at": started_at,
        "ended_at": ended_at,
        "duration_ms": duration_ms,
        "exit_code": exit_code,
        "stdout": out_text,
        "stderr": err_text,
        "timed_out": timed_out,
        "truncated": truncated,
        "snapshot_ref": snap_clean,
        "status": status,
    }
