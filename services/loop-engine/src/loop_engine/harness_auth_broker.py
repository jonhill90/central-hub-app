"""SPEC-0130: the ephemeral, in-memory CLI sign-in broker behind the harness Connect drawer.

An admin starts a brokered login for one subscription harness (antigravity, claude-code or codex). A harness worker
on the agent box claims it, runs the harness's own headless login (`agy login --no-browser`, `claude auth login`,
`codex login`), reports the https sign-in URL it printed, waits for the one-time code the admin pastes back, writes it
to the CLI's stdin and reports `signed_in` or `failed`.

Nothing here is persisted (no PostgreSQL, no SQLite, no file) and nothing here logs. A session lives at most
SESSION_TTL_S seconds; the pasted code is held only until the worker takes it, then dropped, and is never part of any
answer except the single worker hand-off. The status view never carries the code.

    admin  POST /workbench/harness/auth-sessions               {"harness"}             -> 201 {"session"}
    admin  GET  /workbench/harness/auth-sessions/<id>                                   -> 200 {"session"}
    admin  POST /workbench/harness/auth-sessions/<id>/code      {"code"}                -> 202 {"session"}
    worker POST /workbench/harness/auth-sessions/claim          {"worker_id","harnesses"?} -> 200 {"session"} | 204
    worker POST /workbench/harness/auth-sessions/<id>/url       {"worker_id","auth_url"} -> 200 {"session"}
    worker POST /workbench/harness/auth-sessions/<id>/poll      {"worker_id"}            -> 200 {"code"} once | 204
    worker POST /workbench/harness/auth-sessions/<id>/complete  {"worker_id","state"}    -> 200 {"session"}
"""
from __future__ import annotations

import ipaddress
import queue
import re
import secrets
import subprocess
import threading
import time
import urllib.parse
from dataclasses import dataclass, field
from typing import Any, Callable

AUTH_HARNESSES: tuple[str, ...] = ("antigravity", "claude-code", "codex")
# The harness's own headless login, argv only (never a shell). agy is looked up in ~/.local/bin first by the worker.
LOGIN_COMMANDS: dict[str, tuple[str, ...]] = {
    "antigravity": ("agy", "login", "--no-browser"),
    "claude-code": ("claude", "auth", "login"),
    "codex": ("codex", "login"),
}
SESSION_TTL_S = 180
WORKER_FRESH_S = 30
MAX_OPEN_SESSIONS = 8
STATES = ("pending", "claimed", "awaiting_code", "verifying", "signed_in", "failed", "expired")
TERMINAL = frozenset({"signed_in", "failed", "expired"})
SESSION_ID = re.compile(r"^[0-9a-f]{32}$")
WORKER_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
CODE = re.compile(r"^[\x21-\x7e]{4,512}$")  # visible ASCII, no whitespace: one pasted token
URL_MAX = 2048
URL_IN_TEXT = re.compile(r"https://[^\s\"'<>`]+")


class AuthBrokerError(Exception):
    """A refusal with its HTTP status; the message is fixed text, never built from a code or a URL."""

    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status, self.message = status, message


def check_auth_url(value: Any) -> str:
    """An https sign-in URL with a DNS host: no credentials, no raw IP, no control characters, at most URL_MAX."""
    if not isinstance(value, str) or not 12 <= len(value) <= URL_MAX or any(ord(c) < 0x21 or ord(c) == 0x7F for c in value):
        raise AuthBrokerError(400, "auth_url is an https URL of at most 2048 visible characters")
    try:
        split = urllib.parse.urlsplit(value)
        port = split.port
    except ValueError:
        raise AuthBrokerError(400, "auth_url is not a URL") from None
    host = (split.hostname or "").lower()
    if split.scheme != "https" or not host or split.username or split.password or "." not in host:
        raise AuthBrokerError(400, "auth_url must be https with a DNS host and no credentials")
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        pass
    else:
        raise AuthBrokerError(400, "auth_url must name a DNS host, never a raw IP")
    if port not in (None, 443):
        raise AuthBrokerError(400, "auth_url must use the default https port")
    return value


def extract_auth_url(text: str) -> str | None:
    """The first https URL in a line of CLI output that passes check_auth_url, else None."""
    for match in URL_IN_TEXT.finditer(text):
        candidate = match.group(0).rstrip(".,;:)]}")
        try:
            return check_auth_url(candidate)
        except AuthBrokerError:
            continue
    return None


@dataclass
class _Session:
    session_id: str
    harness: str
    created: float
    expires_at: float
    state: str = "pending"
    auth_url: str | None = None
    worker_id: str | None = None
    error: str | None = None
    _code: str | None = field(default=None, repr=False)  # held only until the worker takes it

    def __repr__(self) -> str:  # never the code
        return f"_Session({self.session_id[:6]}…, {self.harness}, {self.state})"


class AuthSessionBroker:
    """The in-memory session table. Thread-safe; the clock is injectable so TTL expiry is testable."""

    def __init__(self, ttl_s: float = SESSION_TTL_S, clock: Callable[[], float] = time.monotonic,
                 worker_fresh_s: float = WORKER_FRESH_S) -> None:
        self.ttl_s = ttl_s
        self.worker_fresh_s = worker_fresh_s
        self._clock = clock
        self._lock = threading.Lock()
        self._sessions: dict[str, _Session] = {}
        self._workers: dict[str, tuple[float, tuple[str, ...]]] = {}

    def __repr__(self) -> str:
        return f"AuthSessionBroker({len(self._sessions)} session(s))"

    # --- housekeeping ------------------------------------------------------------------------------------------------

    def _sweep(self, now: float) -> None:
        for sid, s in list(self._sessions.items()):
            if now >= s.expires_at:
                s._code = None
                if s.state in TERMINAL:
                    del self._sessions[sid]
                else:
                    # Keep the expired row a short grace so a poller sees 'expired'; the next sweep drops it.
                    s.state, s.error, s.auth_url = "expired", "the sign-in window closed", None
                    s.expires_at = now + min(self.ttl_s, 30)
        for wid, (seen, _) in list(self._workers.items()):
            if now - seen > self.worker_fresh_s:
                del self._workers[wid]

    def _view(self, s: _Session, now: float) -> dict[str, Any]:
        return {
            "session_id": s.session_id,
            "harness": s.harness,
            "state": s.state,
            "auth_url": s.auth_url if s.state in ("awaiting_code", "verifying") else None,
            "expires_in_s": max(0, int(round(s.expires_at - now))) if s.state not in TERMINAL else 0,
            **({"error": s.error} if s.error else {}),
        }

    def _get(self, session_id: Any, now: float) -> _Session:
        if not isinstance(session_id, str) or not SESSION_ID.match(session_id):
            raise AuthBrokerError(404, "no such auth session")
        self._sweep(now)
        s = self._sessions.get(session_id)
        if s is None:
            raise AuthBrokerError(404, "no such auth session")
        return s

    def _worker(self, body: Any) -> str:
        wid = body.get("worker_id") if isinstance(body, dict) else None
        if not isinstance(wid, str) or not WORKER_ID.match(wid):
            raise AuthBrokerError(400, "worker_id is 1 to 128 letters, digits, '.', '_', ':' or '-'")
        return wid

    def workers_for(self, harness: str) -> int:
        with self._lock:
            now = self._clock()
            self._sweep(now)
            return sum(1 for _, hs in self._workers.values() if harness in hs)

    # --- admin -------------------------------------------------------------------------------------------------------

    def start(self, body: Any) -> dict[str, Any]:
        if not isinstance(body, dict) or set(body) != {"harness"}:
            raise AuthBrokerError(400, 'the body is {"harness"} and nothing else')
        harness = body["harness"]
        if harness not in AUTH_HARNESSES:
            raise AuthBrokerError(400, f"harness is one of {', '.join(AUTH_HARNESSES)}")
        with self._lock:
            now = self._clock()
            self._sweep(now)
            if not any(harness in hs for _, hs in self._workers.values()):
                raise AuthBrokerError(503, "no harness worker with the sign-in broker is connected for this harness")
            if sum(1 for s in self._sessions.values() if s.state not in TERMINAL) >= MAX_OPEN_SESSIONS:
                raise AuthBrokerError(429, "too many open sign-in sessions; finish or wait for one to expire")
            s = _Session(secrets.token_hex(16), harness, now, now + self.ttl_s)
            self._sessions[s.session_id] = s
            return self._view(s, now)

    def status(self, session_id: Any) -> dict[str, Any]:
        with self._lock:
            now = self._clock()
            return self._view(self._get(session_id, now), now)

    def submit_code(self, session_id: Any, body: Any) -> dict[str, Any]:
        if not isinstance(body, dict) or set(body) != {"code"}:
            raise AuthBrokerError(400, 'the body is {"code"} and nothing else')
        code = body["code"].strip() if isinstance(body["code"], str) else None
        if code is None or not CODE.match(code):
            raise AuthBrokerError(400, "code is one pasted token of 4 to 512 visible characters")
        with self._lock:
            now = self._clock()
            s = self._get(session_id, now)
            if s.state != "awaiting_code" or s._code is not None:
                raise AuthBrokerError(409, "this session is not waiting for a code")
            s._code = code
            return self._view(s, now)

    # --- worker ------------------------------------------------------------------------------------------------------

    def claim(self, body: Any) -> dict[str, Any] | None:
        wid = self._worker(body)
        wanted = body.get("harnesses", list(AUTH_HARNESSES))
        if not isinstance(wanted, list) or not wanted or any(h not in AUTH_HARNESSES for h in wanted):
            raise AuthBrokerError(400, f"harnesses is a non-empty list of {', '.join(AUTH_HARNESSES)}")
        if set(body) - {"worker_id", "harnesses"}:
            raise AuthBrokerError(400, 'the body is {"worker_id", "harnesses"?} and nothing else')
        with self._lock:
            now = self._clock()
            self._workers[wid] = (now, tuple(wanted))
            self._sweep(now)
            for s in sorted(self._sessions.values(), key=lambda x: x.created):
                if s.state == "pending" and s.harness in wanted:
                    s.state, s.worker_id = "claimed", wid
                    return {**self._view(s, now), "command": list(LOGIN_COMMANDS[s.harness])}
            return None

    def _owned(self, session_id: Any, body: Any, now: float) -> _Session:
        wid = self._worker(body)
        s = self._get(session_id, now)
        if s.worker_id != wid:
            raise AuthBrokerError(409, "this session is claimed by another worker")
        self._workers[wid] = (now, self._workers.get(wid, (now, (s.harness,)))[1])
        return s

    def report_url(self, session_id: Any, body: Any) -> dict[str, Any]:
        if not isinstance(body, dict) or set(body) != {"worker_id", "auth_url"}:
            raise AuthBrokerError(400, 'the body is {"worker_id", "auth_url"} and nothing else')
        url = check_auth_url(body["auth_url"])
        with self._lock:
            now = self._clock()
            s = self._owned(session_id, body, now)
            if s.state != "claimed":
                raise AuthBrokerError(409, "this session already has its sign-in URL")
            s.auth_url, s.state = url, "awaiting_code"
            return self._view(s, now)

    def take_code(self, session_id: Any, body: Any) -> str | None:
        """The pasted code, exactly once; it is dropped from memory as it is handed over."""
        if not isinstance(body, dict) or set(body) != {"worker_id"}:
            raise AuthBrokerError(400, 'the body is {"worker_id"} and nothing else')
        with self._lock:
            now = self._clock()
            s = self._owned(session_id, body, now)
            if s.state in TERMINAL:
                raise AuthBrokerError(409, f"this session is {s.state}")
            code, s._code = s._code, None
            if code is not None:
                s.state = "verifying"
            return code

    def complete(self, session_id: Any, body: Any) -> dict[str, Any]:
        if not isinstance(body, dict) or set(body) - {"worker_id", "state", "error"} or "state" not in body:
            raise AuthBrokerError(400, 'the body is {"worker_id", "state", "error"?} and nothing else')
        if body["state"] not in ("signed_in", "failed"):
            raise AuthBrokerError(400, "state is signed_in or failed")
        err = body.get("error")
        if err is not None and (not isinstance(err, str) or len(err) > 200):
            raise AuthBrokerError(400, "error is at most 200 characters")
        with self._lock:
            now = self._clock()
            s = self._owned(session_id, body, now)
            if s.state in TERMINAL:
                raise AuthBrokerError(409, f"this session is already {s.state}")
            s._code = None
            s.state = body["state"]
            s.auth_url = None
            s.error = (err or "the CLI did not finish signing in") if s.state == "failed" else None
            # A finished row stays briefly so the drawer can read the outcome, then it is swept.
            s.expires_at = min(s.expires_at, now + 30)
            return self._view(s, now)


# --- the worker side: run the CLI's own headless login ---------------------------------------------------------------


Popen = Callable[..., Any]


def run_brokered_login(
    post: Callable[[str, dict], Any],
    worker_id: str,
    session: dict,
    *,
    command: list[str] | None = None,
    popen: Popen = subprocess.Popen,
    url_timeout_s: float = 30.0,
    finish_timeout_s: float = 60.0,
    poll_every_s: float = 1.0,
    clock: Callable[[], float] = time.monotonic,
    sleep: Callable[[float], None] = time.sleep,
) -> str:
    """Drive one claimed session to `signed_in` or `failed`. `post(path, body)` returns an object with .status and
    .body (HubClient.post). The CLI's output is scanned for the sign-in URL only and never logged or reported."""
    sid = session["session_id"]
    base = f"/workbench/harness/auth-sessions/{sid}"
    argv = list(command or session.get("command") or LOGIN_COMMANDS[session["harness"]])
    deadline = clock() + max(1, int(session.get("expires_in_s") or SESSION_TTL_S))

    def finish(state: str, error: str | None = None) -> str:
        body: dict[str, Any] = {"worker_id": worker_id, "state": state}
        if error:
            body["error"] = error
        post(base + "/complete", body)
        return state

    try:
        proc = popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                     bufsize=1)
    except OSError:
        return finish("failed", "the harness CLI could not be started on the worker")
    lines: queue.Queue[str | None] = queue.Queue()

    def pump() -> None:
        try:
            for line in proc.stdout:  # type: ignore[union-attr]
                lines.put(line)
        finally:
            lines.put(None)

    threading.Thread(target=pump, daemon=True).start()
    try:
        url, until = None, clock() + url_timeout_s
        while url is None and clock() < until:
            try:
                line = lines.get(timeout=0.2)
            except queue.Empty:
                continue
            if line is None:
                break
            url = extract_auth_url(line)
        if url is None:
            return finish("failed", "the CLI printed no https sign-in URL")
        answer = post(base + "/url", {"worker_id": worker_id, "auth_url": url})
        if getattr(answer, "status", 0) != 200:
            return finish("failed", "loop-engine refused the sign-in URL")
        code = None
        while code is None and clock() < deadline:
            answer = post(base + "/poll", {"worker_id": worker_id})
            status = getattr(answer, "status", 0)
            if status == 200 and isinstance(getattr(answer, "body", None), dict):
                code = answer.body.get("code")
                break
            if status not in (204,):
                return "failed" if status == 409 else finish("failed", "the session could not be polled")
            sleep(poll_every_s)
        if not isinstance(code, str):
            return finish("failed", "no code was pasted before the sign-in window closed")
        try:
            proc.stdin.write(code + "\n")  # type: ignore[union-attr]
            proc.stdin.flush()  # type: ignore[union-attr]
            proc.stdin.close()  # type: ignore[union-attr]
        except (OSError, ValueError):
            return finish("failed", "the CLI closed before it took the code")
        finally:
            code = None
        try:
            rc = proc.wait(timeout=finish_timeout_s)
        except subprocess.TimeoutExpired:
            return finish("failed", "the CLI did not finish signing in")
        return finish("signed_in") if rc == 0 else finish("failed", "the CLI refused the code")
    finally:
        if proc.poll() is None:
            proc.kill()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
