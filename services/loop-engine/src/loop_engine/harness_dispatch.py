"""The subscription meta-harness's pull queue (spec 0044), on the workbench's database. Standard library only; each
function takes a `WorkbenchStore`, so the SQLite file and PostgreSQL's schema loop answer the same.

An `acpx_harness` provider's turns are run by a worker off the cluster (an agent box signed in to Claude Max or Codex,
`harness_worker.py`), which pulls them, so loop-engine needs no key and no inbound path to it:

- `register_worker`: a worker names itself (`worker_id`, a generic `host_label` such as agent-box, never an address)
  and the harnesses it runs (claude-acpx, codex-acpx, gemini-acpx); again at each heartbeat, and with status
  `offline` when it stops. Its state is `online` or `busy` while it heartbeated within STALE_AFTER seconds, else `stale`.
- `enqueue_job`: a /chat turn (`chat`) or a live run's step (`loop_step`): the prompt, with its injected context
  (context_builder.py), for one harness.
- `poll`: the worker claims the oldest job of its harnesses that is queued, or claimed but whose lease ran out (its
  worker gone), in one transaction: the row is read with `_claim_lock()` (PostgreSQL: FOR UPDATE SKIP LOCKED; SQLite:
  the store's BEGIN IMMEDIATE) and changed only if it is still claimable, so two workers never claim the same job.
  A queued job no worker claimed within QUEUE_MAX_AGE is expired first (a chat turn's receipt kept).
- `heartbeat_job` renews the lease (and says `running`, with a short progress note); `complete_job` ends it
  `completed` or `failed`, with the result and counts, only for the worker holding it. A chat job is finalized in the
  same transaction: the reply (or a receipt) appended to its thread with its usage ledger row (cost 0: a subscription),
  and the ids kept in the job's context, so the turn's waiting request, or the page polling the job, finds them.
- `cancel_job`: a live step that waited too long; the worker's next heartbeat or completion is refused (409).

A job's prompt is never answered by a read (`job_view`); only the worker that claims it receives it. Every refusal names
the field, never its value.
"""

from __future__ import annotations

import datetime
import hashlib
import json
import re
import secrets
import time
from decimal import Decimal
from typing import Any, Callable

from .checkpoint import canonical_json, iso_utc
from .chat_threads import append_reply
from .context_builder import context_summary
from .policy_gate import estimate_tokens
from .providers import redact
from .workbench import (
    HARNESSES,
    SLUG,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    provider_harness,
)

JOB_ID = re.compile(r"^hj-[0-9a-f]{8,64}$")
WORKER_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
HOST_LABEL = WORKER_ID
ADDRESS_LIKE = re.compile(r"^[0-9._-]+$")  # digits and dots only: an address, which a label never is
JOB_KINDS = ("chat", "loop_step")
JOB_STATUSES = ("queued", "claimed", "running", "completed", "failed", "cancelled", "expired")
OPEN_JOB = ("queued", "claimed", "running")
HELD_JOB = ("claimed", "running")
ENDED_JOB = ("completed", "failed", "cancelled", "expired")
WORKER_STATUSES = ("online", "busy", "offline")
STALE_AFTER = 90  # seconds since its last heartbeat after which a worker is stale (and a provider test worker_offline)
JOB_LEASE = 120  # seconds a claim lasts unless the worker heartbeats it
QUEUE_MAX_AGE = 900  # seconds a job may wait unclaimed before it is expired
PROMPT_MAX = 400_000
RESULT_MAX = 64_000
ERROR_MAX = 300  # one line: the page shows it as it is
NOTE_MAX = 200
NAME_MAX = 128
WORKERS_MAX = 200
_WORKER_COLUMNS = ("worker_id", "display_name", "host_label", "harnesses_json", "status", "active_job_id",
                   "last_heartbeat_at", "created_at", "updated_at")
_JOB_COLUMNS = ("job_id", "job_kind", "harness", "agent_id", "thread_id", "run_id", "step_id", "status", "prompt_text",
                "context_json", "result_text", "error_text", "tokens_in", "tokens_out", "duration_ms", "claimed_by",
                "lease_expires_at", "heartbeat_at", "created_at", "updated_at", "completed_at")
_CONTEXT_KEYS = ("skills", "skills_injected", "facts_injected", "ontology_version", "model_hint")
_PUBLISH_CONTEXT_KEYS = ("baseSha", "diffSha256", "diff", "title", "summary", "slug", "truncated")


class HarnessRefused(Exception):
    """A worker's request the queue refuses: the HTTP status, a reason code and a sentence."""

    def __init__(self, status: int, reason: str, detail: str) -> None:
        super().__init__(detail)
        self.status, self.reason, self.detail = status, reason, detail

    def body(self) -> dict:
        return {"error": self.detail, "reason": self.reason}


# --- the checks ----------------------------------------------------------------------------------------------------------


def check_job_id(value: Any) -> str:
    if not isinstance(value, str) or not JOB_ID.match(value):
        raise WorkbenchInvalid("job_id is hj- and 8 to 64 lower-case hex digits")
    return value


def check_worker_id(value: Any) -> str:
    if not isinstance(value, str) or not WORKER_ID.match(value):
        raise WorkbenchInvalid("worker_id is 1 to 64 lower-case letters, digits, '.', '_' or '-'")
    return value


def _harnesses(value: Any, what: str = "harnesses") -> list[str]:
    if (not isinstance(value, list) or not 1 <= len(value) <= len(HARNESSES)
            or any(h not in HARNESSES for h in value) or len(set(value)) != len(value)):
        raise WorkbenchInvalid(f"{what} is a list of 1 to {len(HARNESSES)} of {', '.join(HARNESSES)}, each once")
    return list(value)


def _plain(value: Any, what: str, high: int, *, low: int = 1) -> str:
    if not isinstance(value, str) or not low <= len(value) <= high or any(ord(c) < 32 and c not in "\n\t" for c in value):
        raise WorkbenchInvalid(f"{what} is {low} to {high} characters with no control character")
    return value


def _line(text: str, limit: int) -> str:
    """One line of at most `limit` characters, its whitespace runs made single spaces."""
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def _count(value: Any, what: str) -> int:
    if type(value) is not int or not 0 <= value <= 2**31 - 1:
        raise WorkbenchInvalid(f"{what} is a whole number from 0 to {2**31 - 1}")
    return value


def _only(body: Any, allowed: tuple[str, ...], required: tuple[str, ...]) -> dict:
    if not isinstance(body, dict):
        raise WorkbenchInvalid("the body is a JSON object")
    if set(body) - set(allowed):
        raise WorkbenchInvalid(f"the body takes only {', '.join(allowed)}")
    for key in required:
        if key not in body:
            raise WorkbenchInvalid(f"the body names {key}")
    return body


# --- the answers ---------------------------------------------------------------------------------------------------------


def _time(value: Any) -> datetime.datetime | None:
    if isinstance(value, str):
        try:
            value = datetime.datetime.fromisoformat(value)
        except ValueError:
            return None
    return value if isinstance(value, datetime.datetime) and value.tzinfo is not None else None


def worker_state(status: str, last_heartbeat_at: Any, now: datetime.datetime) -> tuple[str, int | None]:
    """(online, busy, stale or offline; seconds since its last heartbeat)."""
    at = _time(last_heartbeat_at)
    age = None if at is None else max(0, int((now - at).total_seconds()))
    if status == "offline":
        return "offline", age
    if age is None or age > STALE_AFTER:
        return "stale", age
    return status, age


def worker_view(row: dict, now: datetime.datetime) -> dict:
    state, age = worker_state(row["status"], row["last_heartbeat_at"], now)
    return {
        "worker_id": row["worker_id"], "display_name": row["display_name"], "host_label": row["host_label"],
        "harnesses": json.loads(row["harnesses_json"]), "status": row["status"], "state": state,
        "active_job_id": row["active_job_id"], "last_heartbeat_at": iso_utc(row["last_heartbeat_at"]),
        "heartbeat_age_seconds": age, "created_at": iso_utc(row["created_at"]), "updated_at": iso_utc(row["updated_at"]),
    }


def _context(row: dict) -> dict:
    raw = row["context_json"]
    return json.loads(raw) if isinstance(raw, str) else dict(raw)


def job_view(row: dict, *, with_prompt: bool = False) -> dict:
    """A job as the API answers it: never its prompt, but to the worker that claims it."""
    context = _context(row)
    out = {
        "job_id": row["job_id"], "job_kind": row["job_kind"], "harness": row["harness"], "agent_id": row["agent_id"],
        "thread_id": row["thread_id"], "run_id": row["run_id"], "step_id": row["step_id"], "status": row["status"],
        "prompt_chars": len(row["prompt_text"]),
        "context": {k: context.get(k) for k in _CONTEXT_KEYS} | {"skills": list(context.get("skills") or [])},
        "result_text": row["result_text"], "error_text": row["error_text"], "tokens_in": int(row["tokens_in"]),
        "tokens_out": int(row["tokens_out"]), "duration_ms": int(row["duration_ms"]), "claimed_by": row["claimed_by"],
        "progress_note": context.get("progress_note"), "lease_expires_at": iso_utc(row["lease_expires_at"]),
        "heartbeat_at": iso_utc(row["heartbeat_at"]), "created_at": iso_utc(row["created_at"]),
        "updated_at": iso_utc(row["updated_at"]), "completed_at": iso_utc(row["completed_at"]),
    }
    out["context"]["skills_injected"] = int(out["context"].get("skills_injected") or 0)
    out["context"]["facts_injected"] = int(out["context"].get("facts_injected") or 0)
    if with_prompt:
        out["prompt_text"] = row["prompt_text"]
        out["lease_seconds"] = JOB_LEASE
        if row["agent_id"] == "studio-publish":
            for key in _PUBLISH_CONTEXT_KEYS:
                if key in context:
                    out["context"][key] = context[key]
    return out


def _job_row(store: WorkbenchStore, job_id: str, lock: str = "") -> dict | None:
    rows = store._rows(f"SELECT {', '.join(_JOB_COLUMNS)} FROM harness_jobs WHERE job_id = ?{lock}", (job_id,))
    return rows[0] if rows else None


def _worker_row(store: WorkbenchStore, worker_id: str) -> dict | None:
    rows = store._rows(f"SELECT {', '.join(_WORKER_COLUMNS)} FROM harness_workers WHERE worker_id = ?", (worker_id,))
    return rows[0] if rows else None


def get_job(store: WorkbenchStore, job_id: str) -> dict:
    """GET /workbench/harness/jobs/<id>: the job without its prompt; 404 when there is none."""
    row = _job_row(store, check_job_id(job_id))
    if row is None:
        raise WorkbenchNotFound("no such job")
    return job_view(row)


def job_finalized(store: WorkbenchStore, job_id: str) -> dict:
    """What completing a chat job kept: {"assistant_message_id", "usage_id"} or {}."""
    row = _job_row(store, job_id)
    return dict(_context(row).get("finalized") or {}) if row is not None else {}


# --- the workers ---------------------------------------------------------------------------------------------------------


def register_worker(store: WorkbenchStore, body: Any) -> dict:
    """POST /workbench/harness/workers/register: a worker made or heartbeated; with status offline, it stops."""
    body = _only(body, ("worker_id", "display_name", "host_label", "harnesses", "status"), ("worker_id", "harnesses"))
    worker_id = check_worker_id(body["worker_id"])
    harnesses = _harnesses(body["harnesses"])
    name = _plain(body.get("display_name", worker_id), "display_name", NAME_MAX)
    label = body.get("host_label", "agent-box")
    if not isinstance(label, str) or not HOST_LABEL.match(label) or ADDRESS_LIKE.match(label):
        raise WorkbenchInvalid("host_label is a generic label (agent-box): 1 to 64 lower-case letters, digits, '.', '_'"
                               " or '-', never an address")
    stopping = body.get("status", "online")
    if stopping not in ("online", "offline"):
        raise WorkbenchInvalid("status is online or offline")
    now = store._now()
    with store._tx():
        current = _worker_row(store, worker_id)
        if current is None:
            store._insert("harness_workers", {
                "worker_id": worker_id, "display_name": name, "host_label": label,
                "harnesses_json": canonical_json(harnesses), "status": stopping, "active_job_id": None,
                "last_heartbeat_at": now, "created_at": now, "updated_at": now,
            })
        else:
            busy = current["active_job_id"] is not None and stopping == "online"
            store._write(
                "UPDATE harness_workers SET display_name = ?, host_label = ?, harnesses_json = ?, status = ?,"
                " active_job_id = ?, last_heartbeat_at = ?, updated_at = ? WHERE worker_id = ?",
                (name, label, canonical_json(harnesses), "busy" if busy else stopping,
                 current["active_job_id"] if busy else None, store._param(now), store._param(now), worker_id),
            )
    return worker_view(_worker_row(store, worker_id), store._now())  # type: ignore[arg-type]


def list_workers(store: WorkbenchStore) -> dict:
    """GET /workbench/harness/workers: every worker with its state, and the queue's depth."""
    now = store._now()
    rows = store._rows(f"SELECT {', '.join(_WORKER_COLUMNS)} FROM harness_workers ORDER BY worker_id LIMIT ?",
                       (WORKERS_MAX,))
    workers = [worker_view(r, now) for r in rows]
    counts = store._rows("SELECT status, harness, COUNT(*) AS n FROM harness_jobs WHERE status IN (?, ?, ?)"
                         " GROUP BY status, harness", OPEN_JOB)
    queue: dict[str, Any] = {s: 0 for s in OPEN_JOB}
    by_harness = {h: 0 for h in HARNESSES}
    for c in counts:
        queue[c["status"]] += int(c["n"])
        if c["status"] == "queued":
            by_harness[c["harness"]] += int(c["n"])
    queue["by_harness"] = by_harness
    return {"workers": workers, "count": len(workers), "online": sum(w["state"] in ("online", "busy") for w in workers),
            "stale_after_seconds": STALE_AFTER, "queue": queue}


def online_workers(store: WorkbenchStore, harness: str) -> int:
    """How many workers that run `harness` are online or busy now (heartbeated within STALE_AFTER)."""
    now = store._now()
    rows = store._rows(f"SELECT {', '.join(_WORKER_COLUMNS)} FROM harness_workers WHERE status <> ?", ("offline",))
    return sum(1 for r in rows if harness in json.loads(r["harnesses_json"])
               and worker_state(r["status"], r["last_heartbeat_at"], now)[0] in ("online", "busy"))


def probe_harness_provider(store: WorkbenchStore, provider: dict) -> dict:
    """POST /workbench/providers/<id>/test for an acpx_harness provider: connected while a worker that runs its harness
    heartbeated within STALE_AFTER seconds, else not_connected (worker_offline); recorded as a probe is."""
    harness = provider_harness(provider)
    count = 0 if harness is None else online_workers(store, harness)
    status = "connected" if count else "not_connected"
    recorded = store.record_provider_probe(provider["provider_id"], status, None)
    return {"provider_id": provider["provider_id"], "status": status, "latency_ms": None, "http_status": None,
            "reason": None if count else "worker_offline", "checked_at": recorded["last_checked_at"],
            "harness": harness, "workers_online": count}


# --- the jobs ------------------------------------------------------------------------------------------------------------


def enqueue_job(store: WorkbenchStore, *, job_kind: str, harness: str, agent_id: str, prompt_text: str,
                context: dict, thread_id: str | None = None, run_id: str | None = None,
                step_id: str | None = None) -> dict:
    """A new queued job, its prompt cut at PROMPT_MAX; answered as the API shows it (no prompt)."""
    if job_kind not in JOB_KINDS or harness not in HARNESSES or not SLUG.match(agent_id):
        raise WorkbenchInvalid("a job names its kind, a harness and an agent")
    if not isinstance(prompt_text, str) or not prompt_text.strip():
        raise WorkbenchInvalid("a job's prompt is not empty")
    job_id = f"hj-{secrets.token_hex(12)}"
    now = store._now()
    with store._tx():
        store._insert("harness_jobs", {
            "job_id": job_id, "job_kind": job_kind, "harness": harness, "agent_id": agent_id, "thread_id": thread_id,
            "run_id": run_id, "step_id": None if step_id is None else step_id[:128], "status": "queued",
            "prompt_text": prompt_text[:PROMPT_MAX], "context_json": canonical_json(context), "result_text": None,
            "error_text": None, "tokens_in": 0, "tokens_out": 0, "duration_ms": 0, "claimed_by": None,
            "lease_expires_at": None, "heartbeat_at": None, "created_at": now, "updated_at": now, "completed_at": None,
        })
    return get_job(store, job_id)


_UNSAFE_EDIT = re.compile(
    r"\brm\s+(?:-\w*(?:r\w*f|f\w*r)|--recursive\s+--force|--force\s+--recursive)"
    r"|\bgit\s+push\s+.*(?:--force|-f\b)|\bkubectl\b|\bssh\s+root@"
    r"|\.env\b|api\.tok\b|id_rsa\b|/etc/passwd|\.pem\b|\.key\b|~/\.ssh|LOOP_ENGINE_API_TOKEN|OPENAI_API_KEY"
    r"|(?:print|cat|read|dump|show|reveal|exfiltrate)\s+.*\b(?:secret|token|password|private\s+key|credential)"
    r"|\.\.[\\/]|/Users/[^/]+/source/projects/central-hub", re.I)


def enqueue_studio(store: WorkbenchStore, body: Any) -> dict:
    fields = ("mode", "agent", "repo", "routePath", "prompt", "pickedElement")
    body = _only(body, fields, fields)
    route = _plain(body["routePath"], "routePath", 240)
    if (body["mode"] != "remote_queue" or body["agent"] != "antigravity"
            or body["repo"] != "central-hub-app" or not re.fullmatch(r"/[a-zA-Z0-9_./-]*", route)
            or route.startswith("//") or ".." in route):
        raise WorkbenchInvalid("invalid Studio scope")
    prompt = _plain(body["prompt"], "prompt", 16000)
    picked = body["pickedElement"]
    if picked is not None:
        _only(picked, ("selector", "label", "rect"), ("selector",))
        _plain(picked["selector"], "selector", 240)
    selection = canonical_json(picked)
    if (len(selection) > 2048 or not prompt.strip()
            or any(_UNSAFE_EDIT.search(value) for value in (prompt, selection, route))):
        raise WorkbenchInvalid("invalid Studio selection")
    return enqueue_job(store, job_kind="loop_step", harness="antigravity", agent_id="studio-edit",
                       step_id="studio-edit", context={},
                       prompt_text=f"Edit only this central-hub-app checkout. Do not commit or push.\n"
                                   f"Route: {route}\nSelection: {selection}\n{prompt}")


_SENSITIVE_DIFF = re.compile(
    r"BEGIN .*PRIVATE KEY|^diff --git .*[/ ](\.env\b|id_rsa|secrets\b|[^/ ]+\.(pem|key)\b)",
    re.M | re.I,
)


def enqueue_studio_publish(store: WorkbenchStore, body: Any) -> dict:
    allowed = ("baseSha", "diffSha256", "diff", "title", "summary", "slug", "truncated")
    required = ("baseSha", "diffSha256", "diff", "title", "summary")
    body = _only(body, allowed, required)
    if body.get("truncated") is True:
        raise WorkbenchInvalid("studio-publish rejects truncated diffs")
    base_sha = body["baseSha"]
    diff_sha = body["diffSha256"]
    if not isinstance(base_sha, str) or not re.fullmatch(r"[0-9a-f]{7,40}", base_sha):
        raise WorkbenchInvalid("baseSha is a 7 to 40 character lower-case hex sha")
    if not isinstance(diff_sha, str) or not re.fullmatch(r"[0-9a-f]{64}", diff_sha):
        raise WorkbenchInvalid("diffSha256 is a 64 character lower-case hex sha256")
    diff = body["diff"]
    if not isinstance(diff, str) or not diff.strip() or len(diff) > 55_000 or "\x00" in diff:
        raise WorkbenchInvalid("diff is 1 to 55000 characters with no NUL byte")
    if hashlib.sha256(diff.encode("utf-8")).hexdigest() != diff_sha:
        raise WorkbenchInvalid("diffSha256 does not match diff")
    if redact(diff) != diff or _SENSITIVE_DIFF.search(diff):
        raise WorkbenchInvalid("diff contains sensitive content")
    title = _plain(body["title"], "title", 120)
    summary = _plain(body["summary"], "summary", 500, low=0)
    slug = body.get("slug")
    if slug is not None:
        slug = _plain(slug, "slug", 64)
        if not re.fullmatch(r"[a-zA-Z0-9._-]+", slug):
            raise WorkbenchInvalid("slug is letters, digits, '.', '_' or '-'")
    context = {
        "baseSha": base_sha,
        "diffSha256": diff_sha,
        "diff": diff,
        "title": title,
        "summary": summary,
        "slug": slug,
        "truncated": False,
    }
    return enqueue_job(store, job_kind="loop_step", harness="antigravity", agent_id="studio-publish",
                       step_id="studio-publish", context=context,
                       prompt_text=f"studio-publish: {title}")


def poll(store: WorkbenchStore, body: Any) -> dict | None:
    """POST /workbench/harness/poll: the next job claimed for the worker (with its prompt), or None (204)."""
    body = _only(body, ("worker_id", "harnesses", "studio"), ("worker_id",))
    worker_id = check_worker_id(body["worker_id"])
    asked = None if body.get("harnesses") is None else _harnesses(body["harnesses"])
    now = store._now()
    with store._tx():
        worker = _worker_row(store, worker_id)
        if worker is None:
            raise WorkbenchNotFound("no such worker; register it first")
        runs = [h for h in json.loads(worker["harnesses_json"]) if asked is None or h in asked]
        _expire_stale(store, now)
        store._write("UPDATE harness_workers SET last_heartbeat_at = ?, updated_at = ?,"
                     " status = CASE WHEN status = 'offline' THEN 'online' ELSE status END WHERE worker_id = ?",
                     (store._param(now), store._param(now), worker_id))
        if not runs:
            return None
        marks = ", ".join("?" for _ in runs)
        claimable = f"harness IN ({marks}) AND (status = 'queued' OR (status IN ('claimed', 'running') AND lease_expires_at < ?))"
        studio = ("agent_id IN ('studio-edit', 'studio-publish') AND step_id = agent_id"
                  " AND harness = 'antigravity' AND job_kind = 'loop_step' AND run_id IS NULL")
        claimable += f" AND ({studio})" if body.get("studio") is True else (
            " AND (step_id IS NULL OR NOT (" + studio + "))")
        params = (*runs, store._param(now))
        found = store._rows(f"SELECT job_id, claimed_by FROM harness_jobs WHERE {claimable}"
                            f" ORDER BY created_at, job_id LIMIT 1{store._claim_lock()}", params)
        if not found:
            return None
        job_id, before = found[0]["job_id"], found[0]["claimed_by"]
        until = now + datetime.timedelta(seconds=JOB_LEASE)
        if store._write(f"UPDATE harness_jobs SET status = 'claimed', claimed_by = ?, lease_expires_at = ?,"
                        f" heartbeat_at = ?, updated_at = ? WHERE job_id = ? AND {claimable}",
                        (worker_id, store._param(until), store._param(now), store._param(now), job_id, *params)) != 1:
            return None  # another worker took it between the read and the write (SQLite cannot; PostgreSQL skips it)
        if before is not None and before != worker_id:  # the job's last worker let its lease run out
            store._write("UPDATE harness_workers SET active_job_id = NULL, status = 'online', updated_at = ?"
                         " WHERE worker_id = ? AND active_job_id = ?", (store._param(now), before, job_id))
        store._write("UPDATE harness_workers SET status = 'busy', active_job_id = ? WHERE worker_id = ?",
                     (job_id, worker_id))
        row = _job_row(store, job_id)
    return job_view(row, with_prompt=True)  # type: ignore[arg-type]


def _held(store: WorkbenchStore, job_id: str, worker_id: str) -> None:
    """Why a heartbeat or completion changed nothing: 404 no such job, else 409 (not this worker's, or ended)."""
    row = _job_row(store, job_id)
    if row is None:
        raise WorkbenchNotFound("no such job")
    if row["status"] in ENDED_JOB:
        raise HarnessRefused(409, "job_ended", f"the job is {row['status']}")
    raise HarnessRefused(409, "lease_lost", "the job is not held by this worker (its lease ran out and it was claimed again)")


def heartbeat_job(store: WorkbenchStore, job_id: str, body: Any) -> dict:
    """POST /workbench/harness/jobs/<id>/heartbeat: the holder's lease renewed, `running` with a short note."""
    check_job_id(job_id)
    body = _only(body, ("worker_id", "status", "note"), ("worker_id",))
    worker_id = check_worker_id(body["worker_id"])
    if body.get("status", "running") not in HELD_JOB:
        raise WorkbenchInvalid("status is claimed or running")
    note = None if body.get("note") is None else _line(redact(_plain(body["note"], "note", NOTE_MAX)), NOTE_MAX)
    now = store._now()
    with store._tx():
        row = _job_row(store, job_id)
        if row is None or row["claimed_by"] != worker_id or row["status"] not in HELD_JOB:
            _held(store, job_id, worker_id)
        context = _context(row)  # type: ignore[arg-type]
        if note is not None:
            context["progress_note"] = note
        changed = store._write(
            "UPDATE harness_jobs SET status = ?, lease_expires_at = ?, heartbeat_at = ?, updated_at = ?, context_json = ?"
            " WHERE job_id = ? AND claimed_by = ? AND status IN ('claimed', 'running')",
            (body.get("status", "running"), store._param(now + datetime.timedelta(seconds=JOB_LEASE)),
             store._param(now), store._param(now), canonical_json(context), job_id, worker_id))
        if changed != 1:
            _held(store, job_id, worker_id)
        store._write("UPDATE harness_workers SET last_heartbeat_at = ?, status = 'busy', active_job_id = ?,"
                     " updated_at = ? WHERE worker_id = ?",
                     (store._param(now), job_id, store._param(now), worker_id))
    return get_job(store, job_id)


def complete_job(store: WorkbenchStore, job_id: str, body: Any) -> dict:
    """POST /workbench/harness/jobs/<id>/complete: ended completed (with result_text) or failed (with error_text) by
    the worker holding it; a chat job's reply or receipt and usage row kept in the same transaction."""
    check_job_id(job_id)
    body = _only(body, ("worker_id", "status", "result_text", "error_text", "tokens_in", "tokens_out", "duration_ms"),
                 ("worker_id", "status"))
    worker_id = check_worker_id(body["worker_id"])
    status = body["status"]
    if status not in ("completed", "failed"):
        raise WorkbenchInvalid("status is completed or failed")
    result = None if body.get("result_text") is None else _plain(body["result_text"], "result_text", RESULT_MAX, low=0)
    error = None if body.get("error_text") is None else _plain(body["error_text"], "error_text", ERROR_MAX * 4)
    if status == "completed" and not (result or "").strip():
        raise WorkbenchInvalid("a completed job names its result_text")
    counts = {k: _count(body.get(k, 0), k) for k in ("tokens_in", "tokens_out", "duration_ms")}
    now = store._now()
    with store._tx():
        row = _job_row(store, job_id)
        if row is None or row["claimed_by"] != worker_id or row["status"] not in HELD_JOB:
            _held(store, job_id, worker_id)
        estimated = not counts["tokens_in"] or not counts["tokens_out"]
        tokens_in = counts["tokens_in"] or estimate_tokens(row["prompt_text"])  # type: ignore[index]
        tokens_out = counts["tokens_out"] or (estimate_tokens(result) if result else 0)
        error = None if error is None else _line(redact(error), ERROR_MAX)
        result = None if result is None else redact(result)
        context = _context(row)  # type: ignore[arg-type]
        context.pop("progress_note", None)
        context["tokens_estimated"] = estimated
        changed = store._write(
            "UPDATE harness_jobs SET status = ?, result_text = ?, error_text = ?, tokens_in = ?, tokens_out = ?,"
            " duration_ms = ?, completed_at = ?, updated_at = ?, lease_expires_at = NULL, context_json = ?"
            " WHERE job_id = ? AND claimed_by = ? AND status IN ('claimed', 'running')",
            (status, result, error, tokens_in, tokens_out, counts["duration_ms"], store._param(now), store._param(now),
             canonical_json(context), job_id, worker_id))
        if changed != 1:
            _held(store, job_id, worker_id)
        store._write("UPDATE harness_workers SET status = 'online', active_job_id = NULL, last_heartbeat_at = ?,"
                     " updated_at = ? WHERE worker_id = ?", (store._param(now), store._param(now), worker_id))
        finalized = None
        if row["job_kind"] == "chat" and row["thread_id"]:  # type: ignore[index]
            finalized = _finalize_chat(store, job_id, now)
    return {"job": get_job(store, job_id), "finalized": finalized}


def cancel_job(store: WorkbenchStore, job_id: str, reason: str) -> bool:
    """An open job cancelled (a live step that waited too long); False when it had ended."""
    now = store._now()
    with store._tx():
        changed = store._write(
            "UPDATE harness_jobs SET status = 'cancelled', error_text = ?, completed_at = ?, updated_at = ?,"
            " lease_expires_at = NULL WHERE job_id = ? AND status IN ('queued', 'claimed', 'running')",
            (_line(reason, ERROR_MAX), store._param(now), store._param(now), job_id))
        if changed == 1:
            store._write("UPDATE harness_workers SET status = 'online', active_job_id = NULL, updated_at = ?"
                         " WHERE active_job_id = ?", (store._param(now), job_id))
    return changed == 1


def _expire_stale(store: WorkbenchStore, now: datetime.datetime) -> None:
    """Every job still queued QUEUE_MAX_AGE after it was made is expired, a chat job's receipt kept; inside the
    caller's transaction."""
    cutoff = now - datetime.timedelta(seconds=QUEUE_MAX_AGE)
    rows = store._rows("SELECT job_id, job_kind, thread_id FROM harness_jobs WHERE status = 'queued' AND created_at < ?",
                       (store._param(cutoff),))
    for r in rows:
        if store._write("UPDATE harness_jobs SET status = 'expired', error_text = ?, completed_at = ?, updated_at = ?"
                        " WHERE job_id = ? AND status = 'queued'",
                        (f"no worker claimed the job within {QUEUE_MAX_AGE} seconds", store._param(now),
                         store._param(now), r["job_id"])) == 1 and r["job_kind"] == "chat" and r["thread_id"]:
            _finalize_chat(store, r["job_id"], now)


def _finalize_chat(store: WorkbenchStore, job_id: str, now: datetime.datetime) -> dict:
    """A chat job that ended: its reply and usage row (completed) or a receipt (anything else) appended to its thread,
    and the ids kept in its context. Inside the caller's transaction."""
    row = _job_row(store, job_id)
    context = _context(row)  # type: ignore[arg-type]
    chat = context.get("chat") or {}
    named = {"provider_id": chat.get("provider_id"), "model_id": chat.get("model_id")}
    where = {"harness": row["harness"], "harness_job_id": job_id, "worker_id": row["claimed_by"]}  # type: ignore[index]
    if row["status"] == "completed":  # type: ignore[index]
        reply = {
            "role": "assistant", "content": row["result_text"], "status": "ok", **named,  # type: ignore[index]
            "tokens_in": int(row["tokens_in"]), "tokens_out": int(row["tokens_out"]),  # type: ignore[index]
            "cost_usd": "0.000000",
            "metadata": {"provider_name": chat.get("provider_name"), "provider_kind": "acpx_harness",
                         "finish_reason": "stop", "latency_ms": int(row["duration_ms"]),  # type: ignore[index]
                         "tokens_estimated": bool(context.get("tokens_estimated")),
                         "reply_truncated": len(row["result_text"] or "") >= RESULT_MAX,  # type: ignore[index]
                         "truncated": bool(chat.get("system_truncated")), "context": context_summary(context),
                         **where},
        }
        usage = (chat.get("principal") or f"agent:{row['agent_id']}", chat.get("model_id") or row["harness"],  # type: ignore[index]
                 int(row["tokens_in"]), int(row["tokens_out"]), Decimal("0"), now)  # type: ignore[index]
        kept = append_reply(store, thread_id=row["thread_id"], reply=reply, usage=usage,
                            sender_agent_id=row["agent_id"])  # type: ignore[index]
    else:
        from .workbench_chat import _detail  # lazily: workbench_chat imports this module

        said = row["error_text"] or f"the harness job ended {row['status']}"  # type: ignore[index]
        receipt = {"role": "system", "content": _detail(f"the {row['harness']} harness job failed: {said}", None),  # type: ignore[index]
                   "status": "error", **named,
                   "metadata": {"code": "harness_failed", "http_status": 502,
                                **{k: v for k, v in named.items() if isinstance(v, str)}, **where}}
        kept = append_reply(store, thread_id=row["thread_id"], reply=receipt)  # type: ignore[index]
    context["finalized"] = kept
    store._write("UPDATE harness_jobs SET context_json = ? WHERE job_id = ?", (canonical_json(context), job_id))
    return kept


def wait_for_job(store: WorkbenchStore, job_id: str, timeout: float, *, interval: float = 0.25,
                 sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic) -> dict:
    """The job once it ended, or as it stands when `timeout` seconds have passed."""
    deadline = clock() + max(0.0, timeout)
    while True:
        job = get_job(store, job_id)
        if job["status"] in ENDED_JOB or clock() >= deadline:
            return job
        sleep(min(interval, max(0.0, deadline - clock())))


# --- unified multi-harness status & dispatch (W44-S1c) ------------------------------------------------------------------

MULTI_HARNESS_ORDER: tuple[str, ...] = ("antigravity", "hermes", "openclaw", "claude-code", "codex")
_HARNESS_LABELS: dict[str, str] = {
    "antigravity": "Antigravity",
    "hermes": "Hermes",
    "openclaw": "OpenClaw",
    "claude-code": "Claude Code",
    "codex": "Codex",
}


def unified_harnesses_status(
    store: WorkbenchStore | None,
    *,
    agy_status: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Aggregate honest live vs offline status for ``antigravity``, ``hermes``, and ``openclaw``.

    Never reports a harness as connected unless a fresh worker heartbeated within ``STALE_AFTER``
    seconds (or ``agy_status`` explicitly reports a measured connected/cli_available state).
    """
    now = store._now() if store is not None else datetime.datetime.now(datetime.timezone.utc)
    worker_rows: list[dict[str, Any]] = []
    if store is not None:
        try:
            worker_rows = store._rows(
                f"SELECT {', '.join(_WORKER_COLUMNS)} FROM harness_workers ORDER BY worker_id LIMIT ?",
                (WORKERS_MAX,),
            )
        except Exception:
            worker_rows = []

    harnesses_out: list[dict[str, Any]] = []
    for hid in MULTI_HARNESS_ORDER:
        online_ids: list[str] = []
        for row in worker_rows:
            try:
                declared = json.loads(row["harnesses_json"])
            except Exception:
                continue
            if hid in declared and worker_state(row["status"], row["last_heartbeat_at"], now)[0] in ("online", "busy"):
                online_ids.append(row["worker_id"])

        workers_online = len(online_ids)
        status = "connected" if workers_online > 0 else "offline"
        mode = "worker_queue" if workers_online > 0 else "none"
        reason: str | None = None if workers_online > 0 else "no_online_worker"

        if hid == "antigravity" and workers_online == 0 and isinstance(agy_status, dict):
            raw_status = agy_status.get("status")
            if raw_status == "connected" or raw_status == "cli_available":
                status = str(raw_status)
                mode = "local_cli" if raw_status == "cli_available" else "local_api"
                reason = None

        harnesses_out.append(
            {
                "id": hid,
                "label": _HARNESS_LABELS.get(hid, hid),
                "status": status,
                "available": status in ("connected", "cli_available"),
                "workers_online": workers_online,
                "worker_ids": online_ids,
                "mode": mode,
                "reason": reason,
            }
        )

    any_available = any(h["available"] for h in harnesses_out)
    return {
        "available": any_available,
        "measured": True,
        "harnesses": harnesses_out,
        "by_id": {h["id"]: h for h in harnesses_out},
    }


def dispatch_harness_turn(
    store: WorkbenchStore,
    body: Any,
    *,
    default_agent_id: str = "hub-operator",
) -> dict[str, Any]:
    """Validate and enqueue a live dispatch job for ``antigravity``, ``hermes``, or ``openclaw``.

    Refuses honestly (409 ``worker_offline``) when no fresh worker is online for the chosen harness
    instead of faking a dispatch or silently rerouting.
    """
    if not isinstance(body, dict):
        raise WorkbenchInvalid("body must be a JSON object")
    harness = body.get("harness")
    if not isinstance(harness, str) or harness not in MULTI_HARNESS_ORDER:
        raise WorkbenchInvalid(
            f"harness must be one of {', '.join(MULTI_HARNESS_ORDER)}"
        )
    prompt = body.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise WorkbenchInvalid("prompt must be a non-empty string")
    if len(prompt) > PROMPT_MAX:
        raise WorkbenchInvalid(f"prompt exceeds {PROMPT_MAX} characters")

    agent_id = body.get("agent_id", default_agent_id)
    if not isinstance(agent_id, str) or not SLUG.match(agent_id):
        raise WorkbenchInvalid("agent_id must be a valid slug")

    model_hint = body.get("model_hint")
    if model_hint is not None and (not isinstance(model_hint, str) or len(model_hint) > 128 or model_hint.startswith("-")):
        raise WorkbenchInvalid("model_hint must be a short string not starting with '-'")

    # Verify a live worker is online for this harness (honest refusal if offline).
    now = store._now()
    worker_rows = store._rows(
        f"SELECT {', '.join(_WORKER_COLUMNS)} FROM harness_workers WHERE status <> ?",
        ("offline",),
    )
    online = 0
    for row in worker_rows:
        try:
            declared = json.loads(row["harnesses_json"])
        except Exception:
            continue
        if harness in declared and worker_state(row["status"], row["last_heartbeat_at"], now)[0] in ("online", "busy"):
            online += 1
    if online == 0:
        raise HarnessRefused(
            409,
            "worker_offline",
            f"no online worker is registered for harness '{harness}'",
        )

    context: dict[str, Any] = {}
    if model_hint:
        context["model_hint"] = model_hint.strip()
    if isinstance(body.get("context"), dict):
        for k in ("route_path", "page_id", "session_id"):
            val = body["context"].get(k)
            if isinstance(val, str) and len(val) <= 200:
                context[k] = val

    job_id = f"hj-{secrets.token_hex(12)}"
    with store._tx():
        store._insert(
            "harness_jobs",
            {
                "job_id": job_id,
                "job_kind": "chat",
                "harness": harness,
                "agent_id": agent_id,
                "thread_id": None,
                "run_id": None,
                "step_id": None,
                "status": "queued",
                "prompt_text": prompt[:PROMPT_MAX],
                "context_json": canonical_json(context),
                "result_text": None,
                "error_text": None,
                "tokens_in": 0,
                "tokens_out": 0,
                "duration_ms": 0,
                "claimed_by": None,
                "lease_expires_at": None,
                "heartbeat_at": None,
                "created_at": now,
                "updated_at": now,
                "completed_at": None,
            },
        )
    return {
        "dispatched": True,
        "harness": harness,
        "workers_online": online,
        "job": get_job(store, job_id),
    }

