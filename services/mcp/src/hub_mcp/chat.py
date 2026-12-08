"""/chat's threads and the connector approval queue, for an agent harness (spec 0078): chat_list_threads,
chat_read_thread, chat_send, approval_list and approval_decide.

Threads and approvals live only in loop-engine (spec 0043, spec 0059); the web app's /chat on a phone or a desk and
these tools are two stateless doors to the same rows, so a harness such as Rex sees every thread a person started on
the web and continues it, and a write queued anywhere is listed and decided once. Nothing is kept here and no token is
passed between surfaces: the only thing that crosses is a `ct-...` or `apr-...` id.

Each tool is loop_control.py's `_control`: off until HUB_MCP_LOOP_API_URL is set (`loop_control_not_configured`, no
call), then the caller, then the arguments (ValueError), then one request (two for chat_send on a kept thread: its read,
then the turn) with no proxy, no redirect, a bounded timeout and the answer redacted. All five need a caller in
HUB_MCP_ADMIN_GROUPS (`forbidden_admin_required`), as the web app's /chat and approvals need an admin: a transcript and
the approval queue are an admin's to read. The three reads change nothing.

Every request carries `X-Central-Hub-Actor: mcp:<user>` from the verified token (auth.current_actor), so loop-engine
keeps the sender on a chat message and the decider on an approval, and refuses an approve by the actor who requested
the write (403, `code: self_approval_forbidden`): an agent cannot approve its own queued write through this door.
"""

from __future__ import annotations

import re
import urllib.parse

from hub_mcp import loop_control

AGENT_ID = re.compile(r"[a-z0-9][a-z0-9_-]{0,63}")
THREAD_ID = re.compile(r"ct-[0-9a-f]{8,64}")
APPROVAL_ID = re.compile(r"apr-[0-9a-f]{24}")
MODEL_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/@-]{0,255}")
THREADS_MAX = 200
APPROVALS_MAX = 200
APPROVAL_STATUSES = ("pending", "approved", "rejected", "executed", "failed", "all")
DECISIONS = ("approve", "reject")
MESSAGE_MAX = 32_000  # loop-engine's MAX_CONTENT
HISTORY_MAX = 39  # loop-engine takes 40 messages; the last is the new turn
HISTORY_CHARS = 200_000  # loop-engine's MAX_TOTAL
NOTE_MAX = 500
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")  # control characters but tab and line breaks
TOOLS = ("chat_list_threads", "chat_read_thread", "chat_send", "approval_list", "approval_decide")


def _check_agent(agent_id: object) -> None:
    if not isinstance(agent_id, str) or not AGENT_ID.fullmatch(agent_id):
        raise ValueError("agent_id is 1 to 64 lower-case letters, digits, '_' or '-'")


def _check_thread(thread_id: object) -> None:
    if not isinstance(thread_id, str) or not THREAD_ID.fullmatch(thread_id):
        raise ValueError("thread_id is ct- and 8 to 64 lower-case hex digits")


def _check_limit(limit: object, high: int) -> None:
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= high:
        raise ValueError(f"limit is a whole number from 1 to {high}")


def _thread_path(thread_id: str) -> str:
    return "/workbench/chat/threads/" + urllib.parse.quote(thread_id, safe="")


def list_threads(agent_id: str | None = None, include_archived: bool = False, limit: int = 50) -> dict:
    """GET /workbench/chat/threads: the threads, the last changed first, from every surface (web, phone, harness)."""

    def check() -> None:
        if agent_id is not None:
            _check_agent(agent_id)
        if not isinstance(include_archived, bool):
            raise ValueError("include_archived is true or false")
        _check_limit(limit, THREADS_MAX)

    def path() -> tuple[str, None]:
        query = {"limit": str(limit), "include_archived": "true" if include_archived else "false"}
        if agent_id is not None:
            query["agent_id"] = agent_id
        return "/workbench/chat/threads?" + urllib.parse.urlencode(query), None

    answer = loop_control._control(check, path)
    if answer.get("ok") is True and not isinstance(answer["result"].get("threads"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def read_thread(thread_id: str) -> dict:
    """GET /workbench/chat/threads/<id>: the thread and its newest 1,000 messages in order, each with its sender
    (`metadata.actor`) when loop-engine was told it."""
    answer = loop_control._control(lambda: _check_thread(thread_id), lambda: (_thread_path(thread_id), None))
    if answer.get("ok") is True and not isinstance(answer["result"].get("messages"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def _history(messages: list, room: int) -> list[dict]:
    """The thread's kept conversation as loop-engine's chat takes it: user and assistant turns that went through (no
    system receipt), the newest HISTORY_MAX, fewer when their text passes `room` characters."""
    turns = [{"role": m["role"], "content": m["content"]} for m in messages
             if isinstance(m, dict) and m.get("role") in ("user", "assistant") and m.get("status", "ok") == "ok"
             and isinstance(m.get("content"), str) and m["content"].strip()]
    turns = turns[-HISTORY_MAX:]
    while turns and (sum(len(t["content"]) for t in turns) > room or turns[0]["role"] != "user"):
        turns.pop(0)
    return turns


def _check_send(message: object, agent_id: object, thread_id: object, model_id: object) -> None:
    if (not isinstance(message, str) or not 1 <= len(message) <= MESSAGE_MAX or not message.strip()
            or _CONTROL.search(message)):
        raise ValueError(f"message is 1 to {MESSAGE_MAX} characters, not only spaces, with no control character")
    if agent_id is None and thread_id is None:
        raise ValueError("name agent_id for a new thread, or thread_id to continue one")
    if agent_id is not None:
        _check_agent(agent_id)
    if thread_id is not None:
        _check_thread(thread_id)
    if model_id is not None and (not isinstance(model_id, str) or not MODEL_ID.fullmatch(model_id)):
        raise ValueError("model_id is 1 to 256 letters, digits, '.', '_', ':', '/', '@' or '-'")


def send(message: str, agent_id: str | None = None, thread_id: str | None = None, model_id: str | None = None) -> dict:
    """POST /workbench/chat: one turn to an agent, kept in its thread. With thread_id the thread is read first and its
    conversation sent before the new message, so the agent answers in context; its agent is the thread's unless
    agent_id names it (another agent's thread is loop-engine's 409 thread_agent_mismatch)."""
    if not loop_control.configured():
        return loop_control._absent(loop_control.NOT_CONFIGURED)
    try:
        loop_control._check_caller(True)
    except loop_control._Absent as exc:
        return loop_control._absent(exc.reason)
    _check_send(message, agent_id, thread_id, model_id)
    try:
        history: list[dict] = []
        agent = agent_id
        if thread_id is not None:
            read = loop_control._call(_thread_path(thread_id), None)
            if read.get("ok") is not True:
                return read
            thread, messages = read["result"].get("thread"), read["result"].get("messages")
            if not isinstance(thread, dict) or not isinstance(messages, list):
                return loop_control._absent(loop_control.BAD_RESPONSE)
            agent = agent or thread.get("agent_id")
            if not isinstance(agent, str) or not AGENT_ID.fullmatch(agent):
                return loop_control._absent(loop_control.BAD_RESPONSE)
            history = _history(messages, HISTORY_CHARS - len(message))
        body: dict = {"agent_id": agent, "messages": [*history, {"role": "user", "content": message}]}
        if thread_id is not None:
            body["thread_id"] = thread_id
        if model_id is not None:
            body["model_id"] = model_id
        return loop_control._call("/workbench/chat", body, timeout=loop_control.CHAT_TIMEOUT_SECONDS)
    except loop_control._Absent as exc:
        return loop_control._absent(exc.reason)


def list_approvals(status: str = "pending", limit: int = 50) -> dict:
    """GET /workbench/approvals: the connector writes queued for a person, the newest first, with the pending count."""

    def check() -> None:
        if status not in APPROVAL_STATUSES:
            raise ValueError(f"status is one of {', '.join(APPROVAL_STATUSES)}")
        _check_limit(limit, APPROVALS_MAX)

    path = lambda: ("/workbench/approvals?" + urllib.parse.urlencode({"status": status, "limit": str(limit)}), None)  # noqa: E731
    answer = loop_control._control(check, path)
    if answer.get("ok") is True and not isinstance(answer["result"].get("approvals"), list):
        return loop_control._absent(loop_control.BAD_RESPONSE)
    return answer


def decide(approval_id: str, decision: str, note: str | None = None) -> dict:
    """POST /workbench/approvals/<id>/approve or /reject: approve runs the write once with the connector's key; the
    requester's own approve is loop-engine's 403 self_approval_forbidden, a second decision its 409
    approval_not_pending."""

    def check() -> None:
        if not isinstance(approval_id, str) or not APPROVAL_ID.fullmatch(approval_id):
            raise ValueError("approval_id is apr- and 24 lower-case hex digits")
        if decision not in DECISIONS:
            raise ValueError("decision is approve or reject")
        if note is not None and (not isinstance(note, str) or len(note) > NOTE_MAX or _CONTROL.search(note)):
            raise ValueError(f"note is at most {NOTE_MAX} characters with no control character")

    def body() -> tuple[str, dict]:
        path = f"/workbench/approvals/{urllib.parse.quote(approval_id, safe='')}/{decision}"
        return path, ({} if note is None else {"note": note})

    return loop_control._control(check, body, timeout=loop_control.DECIDE_TIMEOUT_SECONDS)
