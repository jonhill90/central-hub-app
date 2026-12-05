"""loop-engine's read and control API over HTTP (spec 0021). Standard library only (`http.server`).

    GET  /healthz                 200 {"status": "ok", "live_enabled": bool}; never needs a token
    GET  /graphs                  the graphs in --graphs-dir, validated and summed up, no path (spec 0026), and
                                  whether this server starts live runs (`live_enabled`, spec 0040)
    GET  /graphs/<file>.json      one graph's entry, nodes, panels and edges, to draw it; no path (spec 0028)
    GET  /runs?limit=N&status=S   the newest runs (limit 1 to 50, default 20)
    GET  /runs/<run id>           one run: status, steps, events, frontier, pending ask, receipt and (spec 0040) its
                                  `diagnostics`: stall and fault localization (fault_localization.py)
    POST /runs/<run id>/steer     {"message": "..."}: a note for the run's next worker (enqueue_steer)
    POST /runs/<run id>/answer    {"answer": "YES" | "NO"}: the person's answer to a PAUSED_ASK run (answer_ask)
    POST /runs                    {"graph": "<file>.json", "run_id"?, "inputs"?, "dry_run"?, "changed_files"?,
                                  "force_reason"?}: start a run (spec 0023); changed_files, a dry run's paths, is
                                  checked in dispatch.py, as are the collision check and pressure gate (spec 0028)
    POST /runs/<run id>/resume    {} or {"dry_run": ...}: run an answered PAUSED_ASK or a FAILED run again (spec 0023)
    POST /runs/<run id>/reclaim   {} or {"evidence": {...}}: free an UNKNOWN run's slot on evidence (spec 0031)
    GET  /pressure                the pressure gate's verdict now, or enabled false and ok null when it is off

The workbench (spec 0035), on the store's own database (`workbench.py`), each answer the row as stored:

    GET    /workbench/agents                 every agent;  POST: a new one (201; 409 when its id is taken)
    GET    /workbench/agents/<id>            one agent;    PUT: change the fields named (version + 1); DELETE
    GET    /workbench/providers              every provider (a secret_ref and masked key_hint, never a key); POST
    PUT    /workbench/providers/<id>         change the fields named;  DELETE: it and its models
    POST   /workbench/providers/<id>/test    {}: probe its model list once, record status and latency_ms
    GET    /workbench/models                 every model;  POST: a new one of a provider that exists
    PATCH  /workbench/models/<id>            {"enabled": true | false};  DELETE
    GET    /workbench/usage                  today's (UTC) calls, tokens and reported cost from loop.usage_ledger
    GET    /workbench/changes?kind&id&limit  the append-only trail of agent, provider and model changes (spec 0040)
    POST   /workbench/chat                   {"agent_id", "messages", "model_id"?}: one live chat turn behind the
                                             policy gate, written to the usage ledger (spec 0038, workbench_chat.py)

The task board (spec 0039, `work_store.py`), on the same database: every write answers `{"task", "events"}`, the task as
stored and the events it appended, and every refusal is 400 (a field, never its value), 404 (no such task) or 409 (the
task changed since `expected_version`, or another agent holds it):

    GET    /workbench/tasks?status&assignee&priority&repo&label&limit   {"tasks", "count", "total", "limit",
                                             "counts_by_status"}, p0 first, then the last changed first
    POST   /workbench/tasks                  a new task and its `created` event (201)
    GET    /workbench/tasks/<id>             {"task", "events", "events_total"}: its newest 200 events, in order
    PATCH  /workbench/tasks/<id>             {"expected_version", ...the fields to change}: status_changed,
                                             run_linked or updated events
    POST   /workbench/tasks/<id>/claim       {"actor", "expected_version"?, "force"?, "force_reason"?}
    POST   /workbench/tasks/<id>/release     {"actor", "expected_version"?, "note"?, "force"?, "force_reason"?}
    POST   /workbench/tasks/<id>/handoff     {"actor", "to_agent", "note", "status"?, "expected_version"?}
    POST   /workbench/tasks/<id>/comment     {"actor", "body"} (201)

Spec 0040: a workbench change is recorded with its actor: the `X-Central-Hub-Actor` header the web app sends for its
signed-in person (1 to 128 letters, digits, '.', '_', ':', '@' or '-'; anything else is 400), or `api` for a direct
bearer call without it.

Spec 0038: each provider answer also carries `secret_status` (ready, not_required, not_mounted, missing_ref or
disallowed; secret_resolver.py), whether its key can be found now, never the key. Without a `chat` (no usage ledger)
POST /workbench/chat is 503. A chat refusal is `{"error": <sentence>, "refusal": {"code", "detail", ...}}`, its status
the one workbench_chat.py names.

Without a `dispatcher` (`serve` without `--graphs-dir`) it runs no step and resumes nothing, and the last two are
`403`: a steer waits in the run's inbox and an answer in its events until a controller resumes the run
(`loop-engine run --resume`), and so is a reclaim. With one, `dispatch.py` validates, creates and runs (`202`), and
reclaims (`200` freed, `409` kept). Every request opens its
own store from `store_factory` and closes it, so SQLite's one-thread connections and PostgreSQL's sessions are never
shared between threads.

Loopback by default. With `token` set, every path but /healthz needs `Authorization: Bearer <token>`, compared in
constant time; `check_bind` refuses a host other than loopback without a token. No answer, log line or error holds
the token, the DSN, a password, the driver's text or a stack trace: an unexpected failure is a fixed sentence.
"""

from __future__ import annotations

import contextlib
import hmac
import ipaddress
import json
import re
import sys
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable

from .checkpoint import (
    FINAL_STATUSES,
    LIST_MAX,
    MAX_STEER,
    RUN_ID,
    RUN_STATUSES,
    CheckpointError,
    CheckpointStore,
    RunLockedError,
)
from .dispatch import PRESSURE_OFF, Dispatcher, DispatchRefused
from .fault_localization import diagnose
from .workbench import (
    CHANGE_KINDS,
    CHANGES_DEFAULT,
    CHANGES_MAX,
    Probe,
    WorkbenchConflict,
    WorkbenchError,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    check_change_actor,
    check_model_id,
    check_slug,
    default_probe,
    probe_provider,
)
from .work_store import LIST_DEFAULT as TASKS_DEFAULT
from .work_store import LIST_MAX as TASKS_MAX
from .work_store import WorkStore, check_task_id
from .workbench_chat import MAX_BODY as CHAT_MAX_BODY
from .workbench_chat import ChatRefused, WorkbenchChat

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8090
MAX_BODY = 16 * 1024
WORKBENCH_MAX_BODY = 64 * 1024  # an agent's soul_md is up to 16,000 characters
DETAIL_MAX = 200
MIN_TOKEN = 16
STORE_UNAVAILABLE = "the checkpoint store is unavailable"
_PHRASES = frozenset(s.value for s in HTTPStatus)
INTERNAL = "internal error"


class StartupError(Exception):
    """A setting the server refuses to start with; its text names no value."""


def is_loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def check_bind(host: str, token: str | None) -> None:
    """Fail closed: a host other than loopback needs a token, and a token is long enough to guess at no rate."""
    if token is not None and len(token) < MIN_TOKEN:
        raise StartupError(f"the bearer token must be at least {MIN_TOKEN} characters")
    if not is_loopback(host) and not token:
        raise StartupError("a host other than loopback needs --bearer-token-env; refusing to start")


class _Refused(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


DISPATCH_OFF = "starting runs is off: serve was started without --graphs-dir"
WORKBENCH_OFF = "the workbench is off: serve was started without a workbench store"
WORKBENCH_UNAVAILABLE = "the workbench store is unavailable"
# The workbench's paths and, for each, its methods: (collection, has an id, action).
WORKBENCH_ROUTES = {
    ("agents", False, None): ("GET", "POST"),
    ("agents", True, None): ("GET", "PUT", "DELETE"),
    ("providers", False, None): ("GET", "POST"),
    ("providers", True, None): ("PUT", "DELETE"),
    ("providers", True, "test"): ("POST",),
    ("models", False, None): ("GET", "POST"),
    ("models", True, None): ("PATCH", "DELETE"),
    ("usage", False, None): ("GET",),
    ("chat", False, None): ("POST",),
    ("changes", False, None): ("GET",),
}
ACTOR_HEADER = "X-Central-Hub-Actor"
CHANGE_FILTERS = ("kind", "id", "limit")
CHAT_OFF = "chat is off: serve was started without a usage ledger"
TASKS_OFF = "the task board is off: serve was started without a task store"
# The task board's paths (spec 0039): (has an id, action) and their methods.
TASK_ROUTES = {
    (False, None): ("GET", "POST"),
    (True, None): ("GET", "PATCH"),
    (True, "claim"): ("POST",),
    (True, "release"): ("POST",),
    (True, "handoff"): ("POST",),
    (True, "comment"): ("POST",),
}
TASK_FILTERS = ("status", "assignee", "priority", "repo", "label", "limit")


def _int(value: str, name: str, low: int, high: int) -> int:
    if not value.isdigit() or not low <= int(value) <= high:
        raise _Refused(400, f"{name} is an integer from {low} to {high}")
    return int(value)


def run_detail(store: CheckpointStore, run_id: str, graph: dict | None = None) -> dict | None:
    """What GET /runs/<id> answers: the run (without its inputs), its last DETAIL_MAX steps (without their output)
    and events, its frontier, its waiting question, its receipt and (spec 0040) its diagnostics, from its `graph`
    when the server has it."""
    summary = store.run_summary(run_id)
    if summary is None:
        return None
    run = store.get_run(run_id)
    frontier = store.load_frontier(run_id)
    steps = store.steps(run_id)
    events = store.events(run_id)
    ask = store.pending_ask(run_id)
    return {
        "run": {**summary, "graph_sha256": run.graph_sha256, "dry_run": run.dry_run},  # type: ignore[union-attr]
        "frontier": {
            "settled_steps": len(frontier.completed),
            "next_step_index": frontier.next_step_index,
            "next_node": frontier.next_node,
        },
        "pending_ask": None
        if ask is None
        else {"node_id": ask["node_id"], "step_index": ask["step_index"], "question": ask["body"].get("question")},
        "steps_total": len(steps),
        "steps": [
            {
                "seq": s.seq,
                "step_index": s.step_index,
                "node_id": s.node_id,
                "round": s.round_num,
                "status": s.status,
                "verdict": s.verdict,
                "settled": s.settled,
                "reviewed_diff_sha256": s.reviewed_diff_sha256,
                "receipt_sha256": s.receipt_sha256,
                "tokens_in": s.tokens_in,
                "tokens_out": s.tokens_out,
                "cost_usd": s.cost_usd,
                "next_node": s.next_node,
            }
            for s in steps[-DETAIL_MAX:]
        ],
        "events_total": len(events),
        "events": [dict(e) for e in events[-DETAIL_MAX:]],
        "receipt": run.receipt,  # type: ignore[union-attr]
        "diagnostics": diagnose(summary["status"], steps, events, frontier.next_node, graph),
    }


def make_handler(
    store_factory: Callable[[], CheckpointStore],
    token: str | None,
    quiet: bool = False,
    dispatcher: Dispatcher | None = None,
    workbench_factory: Callable[[], WorkbenchStore] | None = None,
    provider_probe: Probe = default_probe,
    chat: WorkbenchChat | None = None,
    work_factory: Callable[[], WorkStore] | None = None,
) -> type:
    expected = None if token is None else f"Bearer {token}".encode("utf-8")
    live_enabled = dispatcher is not None and dispatcher.live_enabled
    if chat is not None:
        secret_status = chat.secret_status
    else:
        from .secret_resolver import describe_provider_secret_status

        def secret_status(p: dict) -> str:
            return describe_provider_secret_status(p["kind"], p["base_url"], p["secret_ref"])

    class Handler(BaseHTTPRequestHandler):
        server_version = "loop-engine"
        sys_version = ""
        protocol_version = "HTTP/1.1"

        # --- plumbing ----------------------------------------------------------------------------------------------

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - the base class's name
            # The request line and status only (never a header, so never the token), the line rebuilt from its method,
            # route and version (spec 0038): an id, a query or a path the server has no route under is the client's text
            # and could carry anything, so none of them is written.
            if not quiet:
                text = format % args
                raw = getattr(self, "requestline", "")
                if raw:
                    text = text.replace(raw, _logged_line(raw))
                sys.stderr.write("loop-engine serve: %s %s\n" % (self.address_string(), re.sub(r"\?\S*", "", text)))

        def _send(self, status: int, body: dict, extra: dict | None = None) -> None:
            data = (json.dumps(body, sort_keys=True, default=str) + "\n").encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for key, value in (extra or {}).items():
                self.send_header(key, value)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(data)

        def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
            # http.server's own refusals (a malformed request line, an unknown method) as JSON with fixed text.
            self.close_connection = True
            self._send(code, {"error": HTTPStatus(code).phrase.lower() if code in _PHRASES else INTERNAL})

        def _authorized(self) -> bool:
            if expected is None:
                return True
            given = self.headers.get("Authorization", "").encode("utf-8", errors="replace")
            return hmac.compare_digest(given, expected)

        def _body(self, limit: int = MAX_BODY) -> dict:
            if self.headers.get_content_type() != "application/json":
                raise _Refused(415, "the body must be application/json")
            length = self.headers.get("Content-Length", "")
            if not length.isdigit():
                raise _Refused(411, "Content-Length is required")
            if int(length) > limit:
                raise _Refused(413, f"the body is at most {limit} bytes")
            raw = self.rfile.read(int(length))
            try:
                body = json.loads(raw.decode("utf-8"))
            except (UnicodeDecodeError, ValueError):
                raise _Refused(400, "the body is not JSON") from None
            if not isinstance(body, dict):
                raise _Refused(400, "the body must be a JSON object")
            return body

        def _dispatch(self, method: str) -> None:
            url = urllib.parse.urlsplit(self.path)
            parts = url.path.split("/")[1:]
            if method == "GET" and url.path == "/healthz":
                return self._send(200, {"status": "ok", "live_enabled": live_enabled})
            if not self._authorized():
                # Any body stays unread, so the connection closes after the answer.
                self.close_connection = True
                return self._send(401, {"error": "unauthorized"}, {"WWW-Authenticate": 'Bearer realm="loop-engine"'})
            if url.path == "/graphs":
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /graphs takes no query")
                return self._graphs()
            if parts[:1] == ["graphs"] and len(parts) >= 2:
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /graphs/<file> takes no query")
                if dispatcher is None:
                    raise _Refused(404, "no such graph: serve was started without --graphs-dir")
                # The whole rest of the path is the name, so a '/' in it is refused (400) as '%2F' is.
                return self._send(200, dispatcher.topology(urllib.parse.unquote("/".join(parts[1:]))))
            if url.path == "/pressure":
                if method != "GET":
                    raise _Refused(405, "method not allowed")
                if url.query:
                    raise _Refused(400, "GET /pressure takes no query")
                return self._send(200, PRESSURE_OFF if dispatcher is None else dispatcher.pressure_status())
            if parts[:2] == ["workbench", "tasks"]:
                return self._tasks(method, parts[2:], url.query)
            if parts[:1] == ["workbench"]:
                return self._workbench(method, parts[1:], url.query)
            if parts[:1] != ["runs"] or len(parts) > 3 or (len(parts) >= 2 and not parts[1]):
                raise _Refused(404, "not found")
            if len(parts) >= 2 and not RUN_ID.match(urllib.parse.unquote(parts[1])):
                raise _Refused(400, "a run id is 1 to 128 letters, digits, '.', '_' or '-'")
            run_id = urllib.parse.unquote(parts[1]) if len(parts) >= 2 else None
            action = parts[2] if len(parts) == 3 else None
            if method == "GET" and run_id is None:
                return self._list(urllib.parse.parse_qs(url.query, keep_blank_values=True))
            if method == "POST" and run_id is None:
                return self._start(self._body())
            if method == "POST" and action == "resume":
                return self._resume(run_id, self._body())  # type: ignore[arg-type]
            if method == "POST" and action == "reclaim":
                return self._reclaim(run_id, self._body())  # type: ignore[arg-type]
            if method == "GET" and action is None:
                return self._detail(run_id)  # type: ignore[arg-type]
            if method == "POST" and action == "steer":
                return self._steer(run_id, self._body())  # type: ignore[arg-type]
            if method == "POST" and action == "answer":
                return self._answer(run_id, self._body())  # type: ignore[arg-type]
            if action not in (None, "steer", "answer", "resume", "reclaim"):
                raise _Refused(404, "not found")
            raise _Refused(405, "method not allowed")

        def _handle(self, method: str) -> None:
            try:
                self._dispatch(method)
            except _Refused as exc:
                self._send(exc.status, {"error": exc.message})
            except DispatchRefused as exc:
                self._send(exc.status, {**exc.extra, "error": exc.message})
            except ChatRefused as exc:
                self._send(exc.status, exc.body())
            except RunLockedError:
                self._send(409, {"error": "a controller holds the run now; answer again once it stops"})
            except CheckpointError:
                # The store's own text is DSN-free, but a fixed sentence keeps the server's state out of answers.
                self._send(503, {"error": STORE_UNAVAILABLE})
            except WorkbenchInvalid as exc:
                self._send(400, {"error": str(exc)})  # names the field, never its value
            except WorkbenchNotFound as exc:
                self._send(404, {"error": str(exc)})
            except WorkbenchConflict as exc:
                self._send(409, {"error": str(exc)})
            except WorkbenchError:
                self._send(503, {"error": WORKBENCH_UNAVAILABLE})
            except Exception:  # noqa: BLE001 - never a stack trace to the client
                self.close_connection = True
                self._send(500, {"error": INTERNAL})

        def do_GET(self) -> None:  # noqa: N802 - http.server's names
            self._handle("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._handle("POST")

        def do_PUT(self) -> None:  # noqa: N802
            self._handle("PUT")

        def do_DELETE(self) -> None:  # noqa: N802
            self._handle("DELETE")

        def do_PATCH(self) -> None:  # noqa: N802
            self._handle("PATCH")

        # --- the routes ----------------------------------------------------------------------------------------------

        def _list(self, query: dict) -> None:
            unknown = set(query) - {"limit", "status"}
            if unknown or any(len(v) != 1 for v in query.values()):
                raise _Refused(400, "the query takes limit and status, once each")
            limit = _int(query["limit"][0], "limit", 1, LIST_MAX) if "limit" in query else 20
            status = query.get("status", [None])[0]
            if status is not None and status not in RUN_STATUSES:
                raise _Refused(400, f"status is one of {', '.join(RUN_STATUSES)}")
            with contextlib.closing(store_factory()) as store:
                runs = store.list_runs(limit, status)
            self._send(200, {"limit": limit, "status": status, "count": len(runs), "runs": runs})

        def _graphs(self) -> None:
            if dispatcher is None:
                return self._send(200, {"graphs": [], "graphs_dir_configured": False, "live_enabled": False})
            self._send(200, {"graphs": dispatcher.catalog(), "graphs_dir_configured": True, "live_enabled": live_enabled})

        def _detail(self, run_id: str) -> None:
            with contextlib.closing(store_factory()) as store:
                run = store.get_run(run_id)
                graph = None if run is None or dispatcher is None else dispatcher.graph_for(run.graph_sha256)
                detail = run_detail(store, run_id, graph)
            if detail is None:
                raise _Refused(404, "no such run")
            self._send(200, detail)

        def _steer(self, run_id: str, body: dict) -> None:
            message = body.get("message")
            if set(body) != {"message"} or not isinstance(message, str):
                raise _Refused(400, 'the body is {"message": "..."} and nothing else')
            if not 1 <= len(message) <= MAX_STEER or "\x00" in message:
                raise _Refused(400, f"a steer message is 1 to {MAX_STEER} characters with no NUL")
            with contextlib.closing(store_factory()) as store:
                summary = store.run_summary(run_id)
                if summary is None:
                    raise _Refused(404, "no such run")
                if summary["status"] in FINAL_STATUSES:
                    raise _Refused(409, f"the run is {summary['status']}, which is final; nothing to steer")
                steer_id = store.enqueue_steer(run_id, message)
            self._send(202, {"run_id": run_id, "steer_id": steer_id, "queued": True})

        def _answer(self, run_id: str, body: dict) -> None:
            answer = body.get("answer")
            if set(body) != {"answer"} or answer not in ("YES", "NO"):
                raise _Refused(400, 'the body is {"answer": "YES"} or {"answer": "NO"} and nothing else')
            with contextlib.closing(store_factory()) as store:
                summary = store.run_summary(run_id)
                if summary is None:
                    raise _Refused(404, "no such run")
                if summary["status"] != "PAUSED_ASK" or store.pending_ask(run_id) is None:
                    raise _Refused(409, f"the run is {summary['status']} with no question waiting for an answer")
                # A paused run has no controller; holding its lock while answering keeps a resume from racing us.
                store.lock_run(run_id)
                try:
                    if store.pending_ask(run_id) is None:
                        raise _Refused(409, "the question was answered meanwhile")
                    store.answer_ask(run_id, answer)
                finally:
                    store.unlock_run(run_id)
            self._send(202, {"run_id": run_id, "answer": answer, "recorded": True})

        def _start(self, body: dict) -> None:
            if dispatcher is None:
                raise _Refused(403, DISPATCH_OFF)
            started = dispatcher.start(body)
            self._send(202, started, {"Location": f"/runs/{started['run_id']}"})

        def _resume(self, run_id: str, body: dict) -> None:
            if dispatcher is None:
                raise _Refused(403, DISPATCH_OFF)
            started = dispatcher.resume(run_id, body)
            self._send(202, started, {"Location": f"/runs/{run_id}"})

        def _reclaim(self, run_id: str, body: dict) -> None:
            if dispatcher is None:
                raise _Refused(403, DISPATCH_OFF)
            self._send(200, dispatcher.reclaim(run_id, body))

        # --- the workbench (spec 0035) -------------------------------------------------------------------------------

        def _workbench(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PUT", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True  # a body a GET or DELETE never reads must not reach the next request
            if len(rest) > 3 or not rest or not all(rest):
                raise _Refused(404, "not found")
            route = (rest[0], len(rest) >= 2, rest[2] if len(rest) == 3 else None)
            methods = WORKBENCH_ROUTES.get(route)
            if methods is None:
                raise _Refused(404, "not found")
            if method not in methods:
                raise _Refused(405, "method not allowed")
            if workbench_factory is None:
                raise _Refused(503, WORKBENCH_OFF)
            if query and rest[0] != "changes":
                raise _Refused(400, "the workbench paths take no query")
            try:
                self._actor = check_change_actor(self.headers.get(ACTOR_HEADER))
            except WorkbenchInvalid:
                raise _Refused(400, f"{ACTOR_HEADER} is 1 to 128 letters, digits, '.', '_', ':', '@' or '-'") from None
            self._query = query
            collection = rest[0]
            key = None
            if len(rest) >= 2:
                key = urllib.parse.unquote(rest[1])
                if collection == "models":
                    check_model_id(key)
                else:
                    check_slug(key, "agent_id" if collection == "agents" else "provider_id")
            if collection == "chat" and chat is None:
                raise _Refused(503, CHAT_OFF)
            limit = CHAT_MAX_BODY if collection == "chat" else WORKBENCH_MAX_BODY
            body = self._body(limit) if method in ("POST", "PUT", "PATCH") else None
            with contextlib.closing(workbench_factory()) as store:
                status, answer, extra = getattr(self, f"_wb_{collection}")(store, method, key, body, route[2])
            self._send(status, answer, extra)

        # --- the task board (spec 0039) ------------------------------------------------------------------------------

        def _tasks(self, method: str, rest: list[str], query: str) -> None:
            if method not in ("POST", "PATCH") and self.headers.get("Content-Length", "0") not in ("", "0"):
                self.close_connection = True
            if len(rest) > 2 or not all(rest):
                raise _Refused(404, "not found")
            route = (len(rest) >= 1, rest[1] if len(rest) == 2 else None)
            methods = TASK_ROUTES.get(route)
            if methods is None:
                raise _Refused(404, "not found")
            if method not in methods:
                raise _Refused(405, "method not allowed")
            if work_factory is None:
                raise _Refused(503, TASKS_OFF)
            key = check_task_id(urllib.parse.unquote(rest[0])) if rest else None
            if query and not (key is None and method == "GET"):
                raise _Refused(400, "only the task list takes a query")
            body = self._body(WORKBENCH_MAX_BODY) if method in ("POST", "PATCH") else None
            filters = _task_filters(query) if key is None and method == "GET" else None
            with contextlib.closing(work_factory()) as store:
                if filters is not None:
                    return self._send(200, store.list_tasks(**filters))
                if key is None:
                    made = store.create_task(body)
                    return self._send(201, made, {"Location": f"/workbench/tasks/{made['task']['id']}"})
                if method == "GET":
                    detail = store.task_detail(key)
                    if detail is None:
                        raise WorkbenchNotFound("no such task")
                    return self._send(200, detail)
                if method == "PATCH":
                    return self._send(200, store.update_task(key, body))
                action = route[1]
                answer = getattr(store, action)(key, body)
                self._send(201 if action == "comment" else 200, answer)

        def _wb_agents(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, _: Any):
            if key is None and method == "GET":
                agents = store.list_agents()
                return 200, {"agents": agents, "count": len(agents)}, None
            if key is None:
                agent = store.upsert_agent(body, mode="create", actor=self._actor)
                return 201, {"agent": agent}, {"Location": f"/workbench/agents/{agent['agent_id']}"}
            if method == "GET":
                agent = store.get_agent(key)
                if agent is None:
                    raise WorkbenchNotFound("no such agent")
                return 200, {"agent": agent}, None
            if method == "PUT":
                return 200, {"agent": store.upsert_agent(_same_id(body, "agent_id", key), mode="update",
                                                         actor=self._actor)}, None
            store.delete_agent(key, actor=self._actor)
            return 200, {"deleted": True, "agent_id": key}, None

        def _wb_providers(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, action: Any):
            def shown(p: dict) -> dict:
                return {**p, "secret_status": secret_status(p)}

            if key is None and method == "GET":
                providers = [shown(p) for p in store.list_providers()]
                return 200, {"providers": providers, "count": len(providers)}, None
            if key is None:
                provider = shown(store.upsert_provider(body, mode="create", actor=self._actor))
                return 201, {"provider": provider}, {"Location": f"/workbench/providers/{provider['provider_id']}"}
            if action == "test":
                if body:
                    raise _Refused(400, "the body is {} and nothing else")
                return 200, probe_provider(store, key, provider_probe), None
            if method == "PUT":
                changed = store.upsert_provider(_same_id(body, "provider_id", key), mode="update", actor=self._actor)
                return 200, {"provider": shown(changed)}, None
            store.delete_provider(key, actor=self._actor)
            return 200, {"deleted": True, "provider_id": key}, None

        def _wb_models(self, store: WorkbenchStore, method: str, key: str | None, body: dict | None, _: Any):
            if key is None and method == "GET":
                models = store.list_models()
                return 200, {"models": models, "count": len(models)}, None
            if key is None:
                model = store.upsert_model(body, mode="create", actor=self._actor)
                return 201, {"model": model}, {"Location": f"/workbench/models/{urllib.parse.quote(model['model_id'], safe='')}"}
            if method == "PATCH":
                if set(body or {}) != {"enabled"}:
                    raise _Refused(400, 'the body is {"enabled": true | false} and nothing else')
                return 200, {"model": store.set_model_enabled(key, body["enabled"], actor=self._actor)}, None  # type: ignore[index]
            store.delete_model(key, actor=self._actor)
            return 200, {"deleted": True, "model_id": key}, None

        def _wb_usage(self, store: WorkbenchStore, *_: Any):
            return 200, store.usage_summary(), None

        def _wb_changes(self, store: WorkbenchStore, *_: Any):
            parsed = urllib.parse.parse_qs(self._query, keep_blank_values=True)
            if set(parsed) - set(CHANGE_FILTERS) or any(len(v) != 1 for v in parsed.values()):
                raise _Refused(400, f"the query takes {', '.join(CHANGE_FILTERS)}, once each")
            kind = parsed.get("kind", [None])[0]
            if kind is not None and kind not in CHANGE_KINDS:
                raise _Refused(400, f"kind is one of {', '.join(CHANGE_KINDS)}")
            limit = _int(parsed["limit"][0], "limit", 1, CHANGES_MAX) if "limit" in parsed else CHANGES_DEFAULT
            return 200, store.list_changes(entity_kind=kind, entity_id=parsed.get("id", [None])[0], limit=limit), None

        def _wb_chat(self, store: WorkbenchStore, method: str, key: Any, body: dict | None, _: Any):
            answer = chat.run(store, body)  # type: ignore[union-attr]
            if not answer["usage_recorded"] and not quiet:
                gaps = chat.gate.usage_write_gaps  # type: ignore[union-attr]
                sys.stderr.write(f"loop-engine serve: a chat's usage row was not written (usage_write_gaps {gaps})\n")
            return 200, answer, None

    return Handler


_LOG_ROOTS = frozenset({"healthz", "graphs", "runs", "pressure", "workbench"})
_LOG_COLLECTIONS = frozenset({*(c for c, _, _ in WORKBENCH_ROUTES), "tasks"})
_LOG_TASK_ACTIONS = frozenset(a for _, a in TASK_ROUTES if a)
_LOG_RUN_ACTIONS = frozenset({"steer", "answer", "resume", "reclaim"})
_LOG_METHODS = frozenset({"GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"})


def _logged_route(target: str) -> str:
    """The route a request went to, as the log shows it: each of the server's own path names only in its own place (a
    workbench collection second, a probe's `test` or a task's action fourth, a run's action third), every other segment (an id, or
    anything a client typed, even when it reads like a name) as '*', and no query. A path with no route is '/*'."""
    parts = target.split("?", 1)[0].split("#", 1)[0].split("/")
    if len(parts) < 2 or parts[0] or parts[1] not in _LOG_ROOTS:
        return "/*"
    root, shown = parts[1], [parts[1]]
    for i, p in enumerate(parts[2:]):
        tasks = root == "workbench" and parts[2:3] == ["tasks"]
        keep = (root == "workbench" and ((i == 0 and p in _LOG_COLLECTIONS) or (i == 2 and p == "test" and not tasks)
                                         or (i == 2 and tasks and p in _LOG_TASK_ACTIONS))) or (
            root == "runs" and i == 1 and p in _LOG_RUN_ACTIONS)
        shown.append(p if keep else "*")
    return "/" + "/".join(shown)


def _logged_line(requestline: str) -> str:
    """A request line as the log shows it: a known method, the route (`_logged_route`) and an HTTP version only."""
    words = requestline.split(" ")
    method = words[0] if words and words[0] in _LOG_METHODS else "-"
    version = words[-1] if len(words) >= 3 and re.fullmatch(r"HTTP/\d(\.\d)?", words[-1]) else ""
    return " ".join(w for w in (method, _logged_route(words[1]) if len(words) >= 2 else "/*", version) if w)


def _task_filters(query: str) -> dict:
    """GET /workbench/tasks's query: each filter at most once, limit 1 to TASKS_MAX (default TASKS_DEFAULT)."""
    parsed = urllib.parse.parse_qs(query, keep_blank_values=True)
    if set(parsed) - set(TASK_FILTERS) or any(len(v) != 1 for v in parsed.values()):
        raise _Refused(400, f"the query takes {', '.join(TASK_FILTERS)}, once each")
    out: dict[str, Any] = {k: v[0] for k, v in parsed.items() if k != "limit"}
    out["limit"] = _int(parsed["limit"][0], "limit", 1, TASKS_MAX) if "limit" in parsed else TASKS_DEFAULT
    return out


def _same_id(body: dict | None, field: str, key: str) -> dict:
    """A PUT's body with the path's id; an id in the body must be the same one."""
    body = dict(body or {})
    if field in body and body[field] != key:
        raise _Refused(400, f"{field} is the path's; it cannot be changed")
    return {**body, field: key}


def make_server(
    store_factory: Callable[[], CheckpointStore],
    host: str = DEFAULT_HOST,
    port: int = DEFAULT_PORT,
    token: str | None = None,
    quiet: bool = False,
    dispatcher: Dispatcher | None = None,
    workbench_factory: Callable[[], WorkbenchStore] | None = None,
    provider_probe: Probe = default_probe,
    chat: WorkbenchChat | None = None,
    work_factory: Callable[[], WorkStore] | None = None,
) -> ThreadingHTTPServer:
    """A bound, not yet serving, server; `serve_forever()` runs it. StartupError for a refused host or token."""
    check_bind(host, token)
    server_class = ThreadingHTTPServer
    if ":" in host:
        import socket

        class _V6(ThreadingHTTPServer):
            address_family = socket.AF_INET6

        server_class = _V6
    server = server_class(
        (host, port),
        make_handler(store_factory, token, quiet, dispatcher, workbench_factory, provider_probe, chat, work_factory),
    )
    server.daemon_threads = True
    return server
