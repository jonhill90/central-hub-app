"""/chat's threads and their turns, kept on the workbench's database (specs 0043, 0083). Standard library only; each
function takes a `WorkbenchStore`, so the SQLite file and PostgreSQL's schema loop answer the same, as `probe_provider`
does.

A thread (`chat_threads`) is either a 1:1 conversation with one workbench agent (`mode='direct'`, the default) or a
multi-agent topic room (`mode='room'`) scoped to a `project_id` (default `'general'`), optionally forked from a
`parent_thread_id`, with `participants_json` tracking participating agents and actors. A thread changes in place
(renamed, linked, moved across projects/modes, archived); it is never deleted. Its messages (`chat_messages`) are
append-only, numbered 1, 2, 3... in the thread (`seq`, unique per thread), each a user prompt, an assistant reply, or a
`system` receipt of a turn that was refused (`blocked`) or failed (`error`). A message may carry `sender_agent_id` and
an optional per-thread `idempotency_key` so retried turns return the original `cm-...` receipt without duplicating rows.

- `list_threads`, `thread_detail`, `create_thread`, `update_thread`: the routes' reads and changes;
- `resolve_thread`: what POST /workbench/chat checks before a turn (a thread that exists, is not archived, and matches
  the agent when `mode == 'direct'`; `mode == 'room'` allows multiple agents and actors in sequence), else
  ChatThreadRefused;
- `find_idempotent_turn`: looks up an existing turn by `(thread_id, idempotency_key)` before calling any provider;
- `append_turn`: the user's prompt and the reply (or the receipt) appended in one transaction with the thread's counts
  and room participants, and, when `usage` is given, the reply's usage ledger row too;
- `append_prompt` and `append_reply` (spec 0044): the same in two halves for a subscription harness turn.

What is kept is redacted first (`providers.redact`: a key's prefix, a token, a credential in a URL or an assignment), so a
key pasted into a prompt is not stored; a title is refused when it looks like a key. Every refusal names the field,
never its value.
"""

from __future__ import annotations

import json
import re
import secrets
import unicodedata
from decimal import Decimal
from typing import Any

from .checkpoint import canonical_json, iso_utc
from .policy_gate import check_usage
from .providers import redact
from .workbench import (
    SLUG,
    WorkbenchError,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    check_slug,
    looks_like_a_key,
)

THREAD_ID = re.compile(r"^ct-[0-9a-f]{8,64}$")
MESSAGE_ID = re.compile(r"^cm-[0-9a-f]{8,64}$")
TASK_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,79}$")  # work_store.TASK_ID
RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
PROJECT_ID = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
PARTICIPANT_ID = re.compile(r"^[A-Za-z0-9@][A-Za-z0-9._:@-]{0,127}$")
SENDER_AGENT_ID = re.compile(r"^[A-Za-z0-9@][A-Za-z0-9._:@-]{0,63}$")
IDEMPOTENCY_KEY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
DEFAULT_PROJECT_ID = "general"
THREAD_MODES = ("direct", "room")
DEFAULT_THREAD_MODE = "direct"
PARTICIPANTS_MAX = 32
TITLE_MAX = 120
AUTO_TITLE_MAX = 60
CONTENT_MAX = 32_000
ROLES = ("user", "assistant", "system")
STATUSES = ("ok", "blocked", "error")
LIST_DEFAULT = 100
LIST_MAX = 200
DETAIL_MAX = 1000  # the newest messages a thread's read answers
THREAD_FIELDS = ("agent_id", "title", "task_id", "run_id", "project_id", "mode", "parent_thread_id", "participants")
PATCH_FIELDS = ("title", "archived", "task_id", "run_id", "project_id", "mode", "parent_thread_id", "participants")
THREAD_COLUMNS = ("thread_id", "agent_id", "title", "task_id", "run_id", "archived", "message_count", "last_message_at",
                  "created_at", "updated_at", "project_id", "mode", "parent_thread_id", "participants_json")
MESSAGE_COLUMNS = ("message_id", "thread_id", "seq", "role", "content", "provider_id", "model_id", "usage_id",
                   "tokens_in", "tokens_out", "cost_usd", "status", "metadata_json", "created_at", "sender_agent_id",
                   "idempotency_key")
_THREAD_SELECT = f"SELECT {', '.join(THREAD_COLUMNS)} FROM chat_threads"


class ChatThreadRefused(Exception):
    """A thread a chat turn cannot use: the HTTP status, a code and a sentence (workbench_chat turns it into a refusal)."""

    def __init__(self, status: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status, self.code, self.detail = status, code, detail


# --- the checks ----------------------------------------------------------------------------------------------------------


def check_thread_id(value: Any, what: str = "thread_id") -> str:
    if not isinstance(value, str) or not THREAD_ID.match(value):
        raise WorkbenchInvalid(f"{what} is ct- and 8 to 64 lower-case hex digits")
    return value


def check_title(value: Any) -> str:
    """A title: 1 to TITLE_MAX characters on one line, not only spaces, no control character, nothing like a key."""
    if not isinstance(value, str) or not 1 <= len(value) <= TITLE_MAX or not value.strip():
        raise WorkbenchInvalid(f"title is 1 to {TITLE_MAX} characters, not only spaces")
    if any(unicodedata.category(c) in ("Cc", "Cs") for c in value):
        raise WorkbenchInvalid("title is one line with no control character")
    if looks_like_a_key(value) or redact(value) != value:
        raise WorkbenchInvalid("title looks like it holds a key; it is not stored")
    return value.strip()


def _link(value: Any, what: str, pattern: re.Pattern, rule: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not pattern.match(value):
        raise WorkbenchInvalid(f"{what} is null or {rule}")
    return value


def check_task_link(value: Any) -> str | None:
    return _link(value, "task_id", TASK_ID, "a task id: 1 to 80 lower-case letters, digits, '.', '_' or '-'")


def check_run_link(value: Any) -> str | None:
    return _link(value, "run_id", RUN_ID, "a run id: 1 to 128 letters, digits, '.', '_' or '-'")


def check_project_id(value: Any) -> str:
    if not isinstance(value, str) or not PROJECT_ID.match(value):
        raise WorkbenchInvalid("project_id is 1 to 64 lower-case letters, digits, '.', '_' or '-'")
    if looks_like_a_key(value) or redact(value) != value:
        raise WorkbenchInvalid("project_id looks like it holds a key; it is not stored")
    return value


def check_thread_mode(value: Any) -> str:
    if not isinstance(value, str) or value not in THREAD_MODES:
        raise WorkbenchInvalid("mode is direct or room")
    return value


def check_parent_thread_link(value: Any) -> str | None:
    return _link(value, "parent_thread_id", THREAD_ID, "ct- and 8 to 64 lower-case hex digits")


def check_participants(value: Any) -> list[str]:
    if not isinstance(value, list) or len(value) > PARTICIPANTS_MAX:
        raise WorkbenchInvalid(f"participants is a list of at most {PARTICIPANTS_MAX} participant ids")
    out: list[str] = []
    seen: set[str] = set()
    for item in value:
        if not isinstance(item, str) or not PARTICIPANT_ID.match(item):
            raise WorkbenchInvalid("each participant is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'")
        if looks_like_a_key(item) or redact(item) != item:
            raise WorkbenchInvalid("participants looks like it holds a key; it is not stored")
        if item not in seen:
            seen.add(item)
            out.append(item)
    return out


def check_sender_agent_id(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not SENDER_AGENT_ID.match(value):
        raise WorkbenchInvalid("sender_agent_id is null or 1 to 64 letters, digits, '.', '_', ':', '@' or '-'")
    if looks_like_a_key(value) or redact(value) != value:
        raise WorkbenchInvalid("sender_agent_id looks like it holds a key; it is not stored")
    return value


def check_idempotency_key(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not IDEMPOTENCY_KEY.match(value):
        raise WorkbenchInvalid("idempotency_key is null or 1 to 128 letters, digits, '.', '_', ':' or '-'")
    if looks_like_a_key(value) or redact(value) != value:
        raise WorkbenchInvalid("idempotency_key looks like it holds a key; it is not stored")
    return value


def merge_participants(existing: list[str], *added: str | None) -> list[str]:
    """Ordered union of valid, non-credential participant identifiers, capped at PARTICIPANTS_MAX."""
    out: list[str] = []
    seen: set[str] = set()
    for item in [*existing, *added]:
        if not isinstance(item, str) or not item:
            continue
        if item in seen or not PARTICIPANT_ID.match(item) or looks_like_a_key(item) or redact(item) != item:
            continue
        seen.add(item)
        out.append(item)
        if len(out) >= PARTICIPANTS_MAX:
            break
    return out


def auto_title(prompt: str, agent_name: str) -> str:
    """A new thread's title from its first prompt: the first line with words, redacted, cut at AUTO_TITLE_MAX characters
    and said so; "Chat with <agent>" when nothing is left."""
    line = next((ln for ln in prompt.splitlines() if ln.strip()), "")
    words = ["[redacted]" if looks_like_a_key(w) else w for w in redact(" ".join(line.split())).split()]
    text = "".join(c for c in " ".join(words) if unicodedata.category(c) not in ("Cc", "Cs"))
    if len(text) > AUTO_TITLE_MAX:
        text = text[: AUTO_TITLE_MAX - 1].rstrip() + "…"
    return text or f"Chat with {agent_name}"[:TITLE_MAX]


def kept_text(text: str) -> str:
    """Text as a message keeps it: redacted of anything that looks like a credential, at most CONTENT_MAX characters."""
    return redact(text)[:CONTENT_MAX]


# --- the answers ---------------------------------------------------------------------------------------------------------


def _thread(row: dict) -> dict:
    out = {c: row[c] for c in THREAD_COLUMNS if c != "participants_json"}
    out["archived"] = bool(out["archived"])
    out["message_count"] = int(out["message_count"])
    out["project_id"] = out.get("project_id") or DEFAULT_PROJECT_ID
    out["mode"] = out.get("mode") or DEFAULT_THREAD_MODE
    raw_participants = row.get("participants_json")
    if isinstance(raw_participants, str):
        parsed = json.loads(raw_participants)
    elif isinstance(raw_participants, list):
        parsed = raw_participants
    else:
        parsed = []
    out["participants"] = [str(item) for item in parsed if isinstance(item, str)]
    for c in ("last_message_at", "created_at", "updated_at"):
        out[c] = None if out[c] is None else iso_utc(out[c])
    return out


def _message(row: dict) -> dict:
    out = {c: row[c] for c in MESSAGE_COLUMNS if c != "metadata_json"}
    out["seq"], out["tokens_in"], out["tokens_out"] = int(row["seq"]), int(row["tokens_in"]), int(row["tokens_out"])
    out["cost_usd"] = None if row["cost_usd"] is None else str(Decimal(str(row["cost_usd"])).quantize(Decimal("0.000001")))
    meta = row["metadata_json"]
    out["metadata"] = json.loads(meta) if isinstance(meta, str) else dict(meta)
    out["created_at"] = iso_utc(row["created_at"])
    out["sender_agent_id"] = row.get("sender_agent_id")
    out["idempotency_key"] = row.get("idempotency_key")
    return out


# --- the reads -----------------------------------------------------------------------------------------------------------


def get_thread(store: WorkbenchStore, thread_id: str) -> dict | None:
    check_thread_id(thread_id)
    rows = store._rows(_THREAD_SELECT + " WHERE thread_id = ?", (thread_id,))
    return _thread(rows[0]) if rows else None


def list_threads(store: WorkbenchStore, *, agent_id: str | None = None, include_archived: bool = False,
                 project_id: str | None = None, mode: str | None = None, limit: int = LIST_DEFAULT) -> dict:
    """The threads, the last changed first: {"threads", "count", "total", "limit", "filters"}."""
    if agent_id is not None:
        check_slug(agent_id, "agent_id")
    if project_id is not None:
        check_project_id(project_id)
    if mode is not None:
        check_thread_mode(mode)
    if type(limit) is not int or not 1 <= limit <= LIST_MAX:
        raise WorkbenchInvalid(f"limit is a whole number from 1 to {LIST_MAX}")
    clauses = ["(CAST(? AS TEXT) IS NULL OR agent_id = ?)"]
    params: list[Any] = [agent_id, agent_id]
    if not include_archived:
        clauses.append("archived = ?")
        params.append(store._param(False))
    if project_id is not None:
        clauses.append("project_id = ?")
        params.append(project_id)
    if mode is not None:
        clauses.append("mode = ?")
        params.append(mode)
    where = " WHERE " + " AND ".join(clauses)
    bound = tuple(params)
    rows = store._rows(_THREAD_SELECT + where + " ORDER BY updated_at DESC, thread_id LIMIT ?", (*bound, limit))
    total = store._rows("SELECT COUNT(*) AS n FROM chat_threads" + where, bound)[0]["n"]
    threads = [_thread(r) for r in rows]
    filters: dict[str, Any] = {"agent_id": agent_id, "include_archived": include_archived}
    if project_id is not None:
        filters["project_id"] = project_id
    if mode is not None:
        filters["mode"] = mode
    return {"threads": threads, "count": len(threads), "total": int(total), "limit": limit, "filters": filters}


def thread_detail(store: WorkbenchStore, thread_id: str) -> dict:
    """{"thread", "messages" (in seq order, the newest DETAIL_MAX), "messages_total", "truncated"}; 404 when none."""
    thread = get_thread(store, thread_id)
    if thread is None:
        raise WorkbenchNotFound("no such thread")
    rows = store._rows(f"SELECT {', '.join(MESSAGE_COLUMNS)} FROM chat_messages WHERE thread_id = ?"
                       " ORDER BY seq DESC LIMIT ?", (thread_id, DETAIL_MAX))
    total = store._rows("SELECT COUNT(*) AS n FROM chat_messages WHERE thread_id = ?", (thread_id,))[0]["n"]
    return {"thread": thread, "messages": [_message(r) for r in reversed(rows)], "messages_total": int(total),
            "truncated": int(total) > len(rows)}


def find_idempotent_turn(store: WorkbenchStore, thread_id: str, idempotency_key: str) -> dict | None:
    """An existing turn in `thread_id` matching `idempotency_key` (`{"user_message", "reply_message"}`), or None."""
    check_thread_id(thread_id)
    key = check_idempotency_key(idempotency_key)
    if key is None:
        return None
    rows = store._rows(
        f"SELECT {', '.join(MESSAGE_COLUMNS)} FROM chat_messages WHERE thread_id = ? AND idempotency_key = ?",
        (thread_id, key),
    )
    if not rows:
        return None
    user_msg = _message(rows[0])
    reply_rows = store._rows(
        f"SELECT {', '.join(MESSAGE_COLUMNS)} FROM chat_messages"
        " WHERE thread_id = ? AND seq = ? AND role IN ('assistant', 'system')",
        (thread_id, user_msg["seq"] + 1),
    )
    reply_msg = _message(reply_rows[0]) if reply_rows else None
    return {"user_message": user_msg, "reply_message": reply_msg}


# --- the changes ---------------------------------------------------------------------------------------------------------


def _new_id(prefix: str) -> str:
    return f"{prefix}-{secrets.token_hex(12)}"


def create_thread(store: WorkbenchStore, data: Any) -> dict:
    """A new, empty thread of an agent that exists; its title "Chat with <agent>" when none is given."""
    if not isinstance(data, dict):
        raise WorkbenchInvalid("the body is a JSON object")
    if set(data) - set(THREAD_FIELDS):
        raise WorkbenchInvalid(f"a thread takes only {', '.join(THREAD_FIELDS)}")
    if "agent_id" not in data:
        raise WorkbenchInvalid("a thread names agent_id")
    agent_id = check_slug(data["agent_id"], "agent_id")
    title = None if data.get("title") is None else check_title(data["title"])
    task_id, run_id = check_task_link(data.get("task_id")), check_run_link(data.get("run_id"))
    project_id = DEFAULT_PROJECT_ID if data.get("project_id") is None else check_project_id(data["project_id"])
    mode = DEFAULT_THREAD_MODE if data.get("mode") is None else check_thread_mode(data["mode"])
    parent_thread_id = check_parent_thread_link(data.get("parent_thread_id"))
    given_participants = [] if data.get("participants") is None else check_participants(data["participants"])
    participants = merge_participants([agent_id], *given_participants) if mode == "room" else given_participants
    agent = store.get_agent(agent_id)
    if agent is None:
        raise WorkbenchInvalid("agent_id names no workbench agent")
    now = store._now()
    thread_id = _new_id("ct")
    with store._tx():
        store._insert("chat_threads", {
            "thread_id": thread_id, "agent_id": agent_id, "title": title or f"Chat with {agent['display_name']}"[:TITLE_MAX],
            "task_id": task_id, "run_id": run_id, "archived": False, "message_count": 0, "last_message_at": None,
            "created_at": now, "updated_at": now, "project_id": project_id, "mode": mode,
            "parent_thread_id": parent_thread_id, "participants_json": json.dumps(participants),
        })
    return get_thread(store, thread_id)  # type: ignore[return-value]


def update_thread(store: WorkbenchStore, thread_id: str, data: Any) -> dict:
    """Rename, archive or restore, move project/mode/participants, or link (or unlink, with null) a task, run or parent."""
    check_thread_id(thread_id)
    if not isinstance(data, dict) or not data:
        raise WorkbenchInvalid(f"the body names at least one of {', '.join(PATCH_FIELDS)}")
    if set(data) - set(PATCH_FIELDS):
        raise WorkbenchInvalid(f"a thread's change takes only {', '.join(PATCH_FIELDS)}")
    changes: dict[str, Any] = {}
    if "title" in data:
        changes["title"] = check_title(data["title"])
    if "archived" in data:
        if not isinstance(data["archived"], bool):
            raise WorkbenchInvalid("archived is true or false")
        changes["archived"] = data["archived"]
    if "task_id" in data:
        changes["task_id"] = check_task_link(data["task_id"])
    if "run_id" in data:
        changes["run_id"] = check_run_link(data["run_id"])
    if "project_id" in data:
        changes["project_id"] = check_project_id(data["project_id"])
    if "mode" in data:
        changes["mode"] = check_thread_mode(data["mode"])
    if "parent_thread_id" in data:
        parent = check_parent_thread_link(data["parent_thread_id"])
        if parent == thread_id:
            raise WorkbenchInvalid("parent_thread_id cannot name the thread itself")
        changes["parent_thread_id"] = parent
    if "participants" in data:
        changes["participants_json"] = json.dumps(check_participants(data["participants"]))
    with store._tx():
        existing = get_thread(store, thread_id)
        if existing is None:
            raise WorkbenchNotFound("no such thread")
        if changes.get("mode") == "room" and "participants_json" not in changes and not existing["participants"]:
            changes["participants_json"] = json.dumps([existing["agent_id"]])
        changed = store._write(
            f"UPDATE chat_threads SET {', '.join(f'{c} = ?' for c in changes)}, updated_at = ? WHERE thread_id = ?",
            tuple(store._param(v) for v in changes.values()) + (store._param(store._now()), thread_id),
        )
        if changed != 1:
            raise WorkbenchNotFound("no such thread")
    return get_thread(store, thread_id)  # type: ignore[return-value]


def resolve_thread(store: WorkbenchStore, thread_id: str | None, agent_id: str) -> dict | None:
    """The thread a chat turn appends to: None for a new one; ChatThreadRefused when it is missing (404), archived
    (409) or another agent's on a `mode='direct'` thread (409). `mode='room'` accepts turns from any agent."""
    if thread_id is None:
        return None
    try:
        thread = get_thread(store, thread_id)
    except WorkbenchInvalid as exc:
        raise ChatThreadRefused(400, "bad_request", str(exc)) from None
    if thread is None:
        raise ChatThreadRefused(404, "thread_not_found", "no such thread")
    if thread["archived"]:
        raise ChatThreadRefused(409, "thread_archived", "the thread is archived; restore it or start a new one")
    if thread.get("mode", DEFAULT_THREAD_MODE) != "room" and thread["agent_id"] != agent_id:
        raise ChatThreadRefused(409, "thread_agent_mismatch", "the thread is another agent's")
    return thread


def _prompt_meta(prompt: str, actor: str | None) -> str:
    """The user message's metadata: whether its text was redacted and, spec 0078, who sent it (the serve request's
    X-Central-Hub-Actor: `web:<user>` from a page, `mcp:<user>` from hub-mcp) when it was named."""
    meta: dict[str, Any] = {"redacted": kept_text(prompt) != prompt[:CONTENT_MAX]}
    if actor:
        meta["actor"] = actor
    return canonical_json(meta)


def append_turn(store: WorkbenchStore, *, thread: dict | None, agent: dict, prompt: str, reply: dict,
                usage: tuple | None = None, usage_id: int | None = None, actor: str | None = None,
                sender_agent_id: str | None = None, idempotency_key: str | None = None,
                project_id: str | None = None, mode: str | None = None,
                parent_thread_id: str | None = None, participants: list[str] | None = None) -> dict:
    """The prompt and its reply (or receipt) appended to `thread`, or to a new thread of `agent` titled from the prompt,
    in one transaction with the thread's counts and room participants; with `usage` (principal, model, tokens_in,
    tokens_out, cost_usd, recorded_at), the reply's usage ledger row is written in that transaction too.

    When `idempotency_key` matches an existing message in `thread`, returns the original `cm-...` ids without inserting
    duplicate rows. Answers {"thread_id", "user_message_id", "assistant_message_id", "usage_id", "thread_created"}."""
    if reply["role"] not in ROLES[1:] or reply["status"] not in STATUSES:
        raise ValueError("a reply is an assistant's or a system receipt, ok, blocked or error")
    checked_sender = check_sender_agent_id(sender_agent_id)
    checked_idem = check_idempotency_key(idempotency_key)
    eff_project = check_project_id(project_id) if project_id is not None else (
        thread["project_id"] if thread is not None else DEFAULT_PROJECT_ID
    )
    eff_mode = check_thread_mode(mode) if (thread is None and mode is not None) else (
        thread.get("mode", DEFAULT_THREAD_MODE) if thread is not None else DEFAULT_THREAD_MODE
    )
    eff_parent = check_parent_thread_link(parent_thread_id) if (thread is None and parent_thread_id is not None) else (
        thread.get("parent_thread_id") if thread is not None else None
    )
    extra_participants = check_participants(participants) if participants is not None else []
    reply_sender = check_sender_agent_id(
        reply["sender_agent_id"] if "sender_agent_id" in reply else (agent["agent_id"] if reply["role"] == "assistant" else None)
    )
    now = store._now()
    thread_id = thread["thread_id"] if thread is not None else _new_id("ct")
    user_id, reply_id = _new_id("cm"), _new_id("cm")
    with store._tx():
        if thread is not None and checked_idem is not None:
            if store._write("UPDATE chat_threads SET updated_at = updated_at WHERE thread_id = ?", (thread_id,)) != 1:
                raise WorkbenchError("the thread is gone")
            existing = find_idempotent_turn(store, thread_id, checked_idem)
            if existing is not None:
                rep = existing["reply_message"]
                return {
                    "thread_id": thread_id,
                    "user_message_id": existing["user_message"]["message_id"],
                    "assistant_message_id": rep["message_id"] if rep is not None else None,
                    "usage_id": rep["usage_id"] if rep is not None else None,
                    "thread_created": False,
                    "deduplicated": True,
                }
        if usage is not None:
            cost, at = check_usage(*usage[:5], None, usage[5])
            usage_id = store._append_usage(usage[0], usage[1], usage[2], usage[3], cost, at)
        if thread is None:
            init_p = (
                merge_participants([agent["agent_id"]], *extra_participants, checked_sender or actor, reply_sender)
                if eff_mode == "room"
                else extra_participants
            )
            store._insert("chat_threads", {
                "thread_id": thread_id, "agent_id": agent["agent_id"], "title": auto_title(prompt, agent["display_name"]),
                "task_id": None, "run_id": None, "archived": False, "message_count": 0, "last_message_at": None,
                "created_at": now, "updated_at": now, "project_id": eff_project, "mode": eff_mode,
                "parent_thread_id": eff_parent, "participants_json": json.dumps(init_p),
            })
        # The UPDATE first: on PostgreSQL it holds the thread's row until the commit, so two turns at once take turns
        # and each reads the other's seq.
        current_thread = get_thread(store, thread_id)
        if current_thread is None:
            raise WorkbenchError("the thread is gone")
        cur_p = current_thread["participants"]
        next_p = (
            merge_participants(cur_p, *extra_participants, checked_sender or actor, agent["agent_id"], reply_sender)
            if current_thread["mode"] == "room" or extra_participants
            else cur_p
        )
        if store._write(
            "UPDATE chat_threads SET message_count = message_count + 2, last_message_at = ?, updated_at = ?,"
            " participants_json = ? WHERE thread_id = ?",
            (store._param(now), store._param(now), json.dumps(next_p), thread_id),
        ) != 1:
            raise WorkbenchError("the thread is gone")
        seq = int(store._rows("SELECT COALESCE(MAX(seq), 0) AS n FROM chat_messages WHERE thread_id = ?",
                              (thread_id,))[0]["n"])
        base = {"thread_id": thread_id, "provider_id": None, "model_id": None, "usage_id": None, "tokens_in": 0,
                "tokens_out": 0, "cost_usd": None, "created_at": now, "sender_agent_id": None, "idempotency_key": None}
        store._insert("chat_messages", {
            **base, "message_id": user_id, "seq": seq + 1, "role": "user",
            "content": kept_text(prompt), "status": "ok",
            "metadata_json": _prompt_meta(prompt, actor),
            "sender_agent_id": checked_sender,
            "idempotency_key": checked_idem,
        })
        content = reply["content"]
        meta = {**reply.get("metadata", {}), "redacted": kept_text(content) != content[:CONTENT_MAX]}
        store._insert("chat_messages", {
            **base, "message_id": reply_id, "seq": seq + 2, "role": reply["role"], "content": kept_text(content),
            "status": reply["status"], "provider_id": reply.get("provider_id"), "model_id": reply.get("model_id"),
            "usage_id": None if usage_id is None else str(usage_id), "tokens_in": reply.get("tokens_in") or 0,
            "tokens_out": reply.get("tokens_out") or 0,
            "cost_usd": None if reply.get("cost_usd") is None else Decimal(str(reply["cost_usd"])),
            "metadata_json": canonical_json(meta),
            "sender_agent_id": reply_sender,
            "idempotency_key": None,
        })
    return {"thread_id": thread_id, "user_message_id": user_id, "assistant_message_id": reply_id,
            "usage_id": None if usage_id is None else str(usage_id), "thread_created": thread is None}


def append_prompt(store: WorkbenchStore, *, thread: dict | None, agent: dict, prompt: str,
                  actor: str | None = None, sender_agent_id: str | None = None, idempotency_key: str | None = None,
                  project_id: str | None = None, mode: str | None = None,
                  parent_thread_id: str | None = None, participants: list[str] | None = None) -> dict:
    """Spec 0044: the user's prompt alone, appended to `thread` or to a new thread of `agent` titled from it, in one
    transaction with the thread's counts. Answers {"thread_id", "user_message_id", "thread_created"}."""
    checked_sender = check_sender_agent_id(sender_agent_id)
    checked_idem = check_idempotency_key(idempotency_key)
    eff_project = check_project_id(project_id) if project_id is not None else (
        thread["project_id"] if thread is not None else DEFAULT_PROJECT_ID
    )
    eff_mode = check_thread_mode(mode) if (thread is None and mode is not None) else (
        thread.get("mode", DEFAULT_THREAD_MODE) if thread is not None else DEFAULT_THREAD_MODE
    )
    eff_parent = check_parent_thread_link(parent_thread_id) if (thread is None and parent_thread_id is not None) else (
        thread.get("parent_thread_id") if thread is not None else None
    )
    extra_participants = check_participants(participants) if participants is not None else []
    now = store._now()
    thread_id = thread["thread_id"] if thread is not None else _new_id("ct")
    user_id = _new_id("cm")
    with store._tx():
        if thread is not None and checked_idem is not None:
            if store._write("UPDATE chat_threads SET updated_at = updated_at WHERE thread_id = ?", (thread_id,)) != 1:
                raise WorkbenchError("the thread is gone")
            existing = find_idempotent_turn(store, thread_id, checked_idem)
            if existing is not None:
                return {
                    "thread_id": thread_id,
                    "user_message_id": existing["user_message"]["message_id"],
                    "thread_created": False,
                    "deduplicated": True,
                }
        if thread is None:
            init_p = (
                merge_participants([agent["agent_id"]], *extra_participants, checked_sender or actor)
                if eff_mode == "room"
                else extra_participants
            )
            store._insert("chat_threads", {
                "thread_id": thread_id, "agent_id": agent["agent_id"], "title": auto_title(prompt, agent["display_name"]),
                "task_id": None, "run_id": None, "archived": False, "message_count": 0, "last_message_at": None,
                "created_at": now, "updated_at": now, "project_id": eff_project, "mode": eff_mode,
                "parent_thread_id": eff_parent, "participants_json": json.dumps(init_p),
            })
        seq = _next_seq(store, thread_id, 1, now)
        current_thread = get_thread(store, thread_id)
        if current_thread is not None and (current_thread["mode"] == "room" or extra_participants):
            next_p = merge_participants(
                current_thread["participants"], *extra_participants, checked_sender or actor, agent["agent_id"]
            )
            store._write("UPDATE chat_threads SET participants_json = ? WHERE thread_id = ?",
                         (json.dumps(next_p), thread_id))
        store._insert("chat_messages", {
            "thread_id": thread_id, "provider_id": None, "model_id": None, "usage_id": None, "tokens_in": 0,
            "tokens_out": 0, "cost_usd": None, "created_at": now, "message_id": user_id, "seq": seq, "role": "user",
            "content": kept_text(prompt), "status": "ok",
            "metadata_json": _prompt_meta(prompt, actor),
            "sender_agent_id": checked_sender,
            "idempotency_key": checked_idem,
        })
    return {"thread_id": thread_id, "user_message_id": user_id, "thread_created": thread is None}


def append_reply(store: WorkbenchStore, *, thread_id: str, reply: dict, usage: tuple | None = None,
                 sender_agent_id: str | None = None) -> dict:
    """Spec 0044: a reply (or receipt) alone, appended to an existing thread with its usage ledger row when `usage` is
    given, inside the caller's transaction when there is one (the harness job's completion). Answers
    {"assistant_message_id", "usage_id"}."""
    if reply["role"] not in ROLES[1:] or reply["status"] not in STATUSES:
        raise ValueError("a reply is an assistant's or a system receipt, ok, blocked or error")
    reply_sender = check_sender_agent_id(
        sender_agent_id if sender_agent_id is not None else reply.get("sender_agent_id")
    )
    now = store._now()
    reply_id, usage_id = _new_id("cm"), None
    with store._tx():
        if usage is not None:
            cost, at = check_usage(*usage[:5], None, usage[5])
            usage_id = store._append_usage(usage[0], usage[1], usage[2], usage[3], cost, at)
        seq = _next_seq(store, thread_id, 1, now)
        if reply_sender is not None:
            current_thread = get_thread(store, thread_id)
            if current_thread is not None and current_thread["mode"] == "room":
                next_p = merge_participants(current_thread["participants"], reply_sender)
                store._write("UPDATE chat_threads SET participants_json = ? WHERE thread_id = ?",
                             (json.dumps(next_p), thread_id))
        content = reply["content"]
        meta = {**reply.get("metadata", {}), "redacted": kept_text(content) != content[:CONTENT_MAX]}
        store._insert("chat_messages", {
            "thread_id": thread_id, "created_at": now, "message_id": reply_id, "seq": seq, "role": reply["role"],
            "content": kept_text(content), "status": reply["status"], "provider_id": reply.get("provider_id"),
            "model_id": reply.get("model_id"), "usage_id": None if usage_id is None else str(usage_id),
            "tokens_in": reply.get("tokens_in") or 0, "tokens_out": reply.get("tokens_out") or 0,
            "cost_usd": None if reply.get("cost_usd") is None else Decimal(str(reply["cost_usd"])),
            "metadata_json": canonical_json(meta),
            "sender_agent_id": reply_sender,
            "idempotency_key": None,
        })
    return {"assistant_message_id": reply_id, "usage_id": None if usage_id is None else str(usage_id)}


def _next_seq(store: WorkbenchStore, thread_id: str, count: int, now: Any) -> int:
    """The thread's counts moved on by `count` and the first seq they take. The UPDATE first, as append_turn does, so
    two writers on one thread take turns on PostgreSQL."""
    if store._write("UPDATE chat_threads SET message_count = message_count + ?, last_message_at = ?, updated_at = ?"
                    " WHERE thread_id = ?", (count, store._param(now), store._param(now), thread_id)) != 1:
        raise WorkbenchError("the thread is gone")
    return int(store._rows("SELECT COALESCE(MAX(seq), 0) AS n FROM chat_messages WHERE thread_id = ?",
                           (thread_id,))[0]["n"]) + 1


def thread_filters(query: dict) -> dict:
    """GET /workbench/chat/threads's parsed query: agent_id, include_archived, project_id, mode and limit, once each."""
    allowed = {"agent_id", "include_archived", "project_id", "mode", "limit"}
    if set(query) - allowed or any(len(v) != 1 for v in query.values()):
        raise WorkbenchInvalid("the query takes agent_id, include_archived, project_id, mode and limit, once each")
    out: dict[str, Any] = {}
    if "agent_id" in query:
        if not SLUG.match(query["agent_id"][0]):
            raise WorkbenchInvalid("agent_id is 1 to 64 lower-case letters, digits, '_' or '-'")
        out["agent_id"] = query["agent_id"][0]
    if "include_archived" in query:
        if query["include_archived"][0] not in ("true", "false"):
            raise WorkbenchInvalid("include_archived is true or false")
        out["include_archived"] = query["include_archived"][0] == "true"
    if "project_id" in query:
        out["project_id"] = check_project_id(query["project_id"][0])
    if "mode" in query:
        out["mode"] = check_thread_mode(query["mode"][0])
    if "limit" in query:
        raw = query["limit"][0]
        if not raw.isdigit() or not 1 <= int(raw) <= LIST_MAX:
            raise WorkbenchInvalid(f"limit is a whole number from 1 to {LIST_MAX}")
        out["limit"] = int(raw)
    return out
