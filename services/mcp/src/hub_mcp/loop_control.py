"""Opt-in, admin-only loop control: the tools loop_start, loop_steer, loop_approve and loop_resume (spec 0024), and
the read-only loop_graphs, which lists the graphs loop_start can name (spec 0026).

Each tool is one call to `loop-engine serve`'s HTTP JSON API (spec 0021, 0023); this module never imports
loop-engine (AGENTS.md rule 9): the routes and bodies are the contract. Off by default: with HUB_MCP_LOOP_API_URL
unset every tool answers `{"available": false, "reason": "loop_control_not_configured"}` and makes no call, and
hub-mcp stays read-only. When it is set, a call goes through, in order:

1. the caller: over HTTP with sign-in on, the verified token must hold a group in HUB_MCP_ADMIN_GROUPS (default
   lab-admins), else `forbidden_admin_required`; over stdio or the unauthenticated loopback app there is no token to
   ask, so setting HUB_MCP_LOOP_API_URL is the opt-in. A request served by an HTTP app whose caller is missing is
   refused as well, never taken for stdio. loop_graphs only reads, so any signed-in caller hub-mcp admits
   (lab-viewers or lab-admins by default) may call it; the same unknown caller is refused (forbidden_sign_in_required);
2. the arguments, checked here (ValueError, as the read tools do);
3. the setting: HUB_MCP_LOOP_API_URL is https, or http on loopback or to a cluster Service (`*.svc`,
   `*.svc.cluster.local`), with no user, password, query or fragment; HUB_MCP_LOOP_API_TOKEN_FILE holds the bearer
   token, needed for any host but loopback. Anything else is `loop_control_misconfigured`;
4. one request (GET /graphs, or a POST for the others): no proxy, no redirect followed, a 10-second timeout (a chat turn
   CHAT_TIMEOUT_SECONDS), at most MAX_BODY bytes read back. Spec 0078: with a verified caller it carries
   `X-Central-Hub-Actor: mcp:<preferred_username|sub>` (auth.current_actor), so loop-engine records who asked (a chat
   message's sender, an approval's decider) rather than `api`, and refuses an approval by the one who requested it.

Every reason is a fixed code (REASONS); no answer holds the URL, the token, the token file's path or an exception's
text. loop-engine's answer comes back with the token, URL and token path cut out wherever they appear: its result
whole, its refusal sentence as `detail`, clipped.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

from hub_mcp import auth

URL_ENV = "HUB_MCP_LOOP_API_URL"
TOKEN_FILE_ENV = "HUB_MCP_LOOP_API_TOKEN_FILE"
ADMIN_GROUPS_ENV = "HUB_MCP_ADMIN_GROUPS"
DEFAULT_ADMIN_GROUPS = "lab-admins"

TIMEOUT_SECONDS = 10
CHAT_TIMEOUT_SECONDS = 120  # loop-engine's provider call (90 s) or harness wait (25 s), and the turn's keeping
DECIDE_TIMEOUT_SECONDS = 30  # an approve runs the connector's write (10 s) before it answers
ACTOR_HEADER = "X-Central-Hub-Actor"
MAX_BODY = 256 * 1024
TOKEN_MAX = 4096
DETAIL_MAX = 300
ERRORS_MAX = 20

GRAPH_FILE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json")
RUN_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
INPUT_KEY = re.compile(r"[a-z][a-z0-9_]{0,63}")
INPUTS_MAX = 32
INPUT_MAX = 4000
MESSAGE_MAX = 2000
# loop-engine's own rule for POST /runs' changed_files (spec 0023), restated here, not imported (AGENTS.md rule 9).
CHANGED_MAX = 200
CHANGED_PATH_MAX = 256
CHANGED_PATH = re.compile(r"[\x20-\x5b\x5d-\x7e]{1,%d}" % CHANGED_PATH_MAX)  # printable ASCII but the backslash
# POST /runs' force_reason (spec 0028): loop-engine takes 1 to 500 characters once trimmed; hub-mcp also refuses a
# control character, so the audited reason is one plain line (spec 0031).
FORCE_REASON_MAX = 500
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
ANSWERS = ("YES", "NO")
_TOKEN = re.compile(r"[\x21-\x7e]+")  # visible ASCII: nothing that could end or fold a header

NOT_CONFIGURED = "loop_control_not_configured"
MISCONFIGURED = "loop_control_misconfigured"
FORBIDDEN = "forbidden_admin_required"
FORBIDDEN_ACTOR = "forbidden_verified_actor_required"
FORBIDDEN_READER = "forbidden_sign_in_required"
UNREACHABLE = "loop_api_unreachable"
TIMEOUT = "loop_api_timeout"
REDIRECT = "loop_api_redirect_refused"
BAD_RESPONSE = "loop_api_bad_response"
# loop-engine's HTTP status, as a code: what each refusal of spec 0021 and 0023 means.
STATUS_REASONS = {
    400: "bad_request",
    401: "loop_api_unauthorized",
    403: "loop_api_forbidden",
    404: "not_found",
    405: "bad_request",
    409: "conflict",
    411: "bad_request",
    413: "bad_request",
    415: "bad_request",
    422: "invalid_graph",
    429: "too_many_runs",
    503: "loop_api_unavailable",
}
LOOP_API_ERROR = "loop_api_error"
# loop-engine's refusal codes passed on as `code` (spec 0059: Paperclip's adapter switched off there; spec 0078: an
# approval decided already or by its own requester, and a chat thread's refusals); any other is dropped.
PASSED_CODES = frozenset({"paperclip_disabled", "approval_not_pending", "self_approval_forbidden", "thread_not_found",
                          "thread_archived", "thread_agent_mismatch", "agent_not_found", "harness_unavailable",
                          # spec 0082: the lease registry's refusals
                          "protected_branch_write_refused", "branch_lease_conflict", "path_overlap_conflict",
                          "lease_holder_mismatch", "stale_fencing_token", "lease_upgrade_refused", "lease_mismatch",
                          # D-0073 rule 5: scoped MCP token and verified actor enforcement
                          "mcp_token_route_forbidden", "verified_actor_required",
                          # W23-S2: a connector read never runs a write
                          "write_action_refused"})
# Spec 0082: a lease refusal also names the lease in the way (each a short id, label, path or time, scrubbed).
LEASE_CODES = frozenset({"branch_lease_conflict", "path_overlap_conflict", "lease_holder_mismatch",
                         "stale_fencing_token", "lease_upgrade_refused", "lease_mismatch"})
LEASE_FIELDS = ("lease_id", "holder_actor", "task_id", "expires_at", "branch", "path", "held_path")
REASONS = frozenset({NOT_CONFIGURED, MISCONFIGURED, FORBIDDEN, FORBIDDEN_ACTOR, FORBIDDEN_READER, UNREACHABLE, TIMEOUT,
                     REDIRECT, BAD_RESPONSE, LOOP_API_ERROR, *STATUS_REASONS.values()})


class _Absent(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _absent(reason: str) -> dict:
    return {"available": False, "reason": reason}


def configured() -> bool:
    """Whether HUB_MCP_LOOP_API_URL is set: hub-mcp's mode is then read+loop-control."""
    return bool(os.environ.get(URL_ENV, "").strip())


def admin_groups() -> frozenset[str]:
    raw = os.environ.get(ADMIN_GROUPS_ENV, DEFAULT_ADMIN_GROUPS)
    return frozenset(g.strip().lstrip("/") for g in raw.split(",") if g.strip().lstrip("/"))


def _check_caller(admin: bool = True) -> None:
    """Admin tools need a group in HUB_MCP_ADMIN_GROUPS and, under OIDC HTTP auth, a verified caller principal
    (preferred_username, sub, or azp); a reader (admin=False) needs only a verified sign-in, whose groups
    BearerAuthMiddleware has already checked against HUB_MCP_ALLOWED_GROUPS."""
    refused = FORBIDDEN if admin else FORBIDDEN_READER
    caller = auth.current_caller()
    if isinstance(caller, frozenset):
        if admin and not caller & admin_groups():  # an empty HUB_MCP_ADMIN_GROUPS admits nobody
            raise _Absent(FORBIDDEN)
        if admin and auth.is_oidc_request() and not auth.is_valid_verified_actor(auth.current_actor()):
            raise _Absent(FORBIDDEN_ACTOR)
        return
    if caller == auth.LOCAL_CALLER:
        return
    if caller is None and not auth.http_app_built():
        return  # stdio: the process's own user, as for every other tool
    raise _Absent(refused)


def _base_url() -> tuple[str, bool]:
    """(base URL without a trailing '/', whether its host is loopback), or _Absent(MISCONFIGURED)."""
    raw = os.environ.get(URL_ENV, "").strip()
    try:
        p = urllib.parse.urlsplit(raw)
        p.port  # noqa: B018 - raises ValueError for a bad port
    except ValueError:
        raise _Absent(MISCONFIGURED) from None
    host = p.hostname or ""
    if not host or p.username is not None or p.password is not None or p.query or p.fragment or "@" in p.netloc:
        raise _Absent(MISCONFIGURED)
    loopback = host in auth.LOOPBACK_HOSTS
    if p.scheme == "https":
        pass
    elif p.scheme == "http" and (loopback or host.endswith(auth.CLUSTER_SERVICE_SUFFIXES)):
        pass
    else:
        raise _Absent(MISCONFIGURED)
    return f"{p.scheme}://{p.netloc}{p.path.rstrip('/')}", loopback


def _token(loopback: bool) -> str | None:
    path = os.environ.get(TOKEN_FILE_ENV, "").strip()
    if not path:
        if loopback:
            return None
        raise _Absent(MISCONFIGURED)
    try:
        with open(path, "rb") as fh:
            data = fh.read(TOKEN_MAX + 1)
    except OSError:
        raise _Absent(MISCONFIGURED) from None
    try:
        token = data.decode("ascii").strip()
    except UnicodeDecodeError:
        raise _Absent(MISCONFIGURED) from None
    if len(data) > TOKEN_MAX or not _TOKEN.fullmatch(token):
        raise _Absent(MISCONFIGURED)
    return token


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow 3xx, so the bearer token is never sent to the place a redirect names."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _opener() -> urllib.request.OpenerDirector:
    # ProxyHandler({}): no proxy from the environment ever sees the token.
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def _redact(value: object, secrets: tuple[str, ...]) -> object:
    """value with every secret in its strings (keys too) replaced by [redacted], however deep."""
    if isinstance(value, str):
        for s in secrets:
            value = value.replace(s, "[redacted]")
        return value
    if isinstance(value, dict):
        return {_redact(str(k), secrets): _redact(v, secrets) for k, v in value.items()}
    if isinstance(value, list):
        return [_redact(v, secrets) for v in value]
    return value


def _scrub(text: str, secrets: tuple[str, ...]) -> str:
    text = "".join(c if c.isprintable() else " " for c in _redact(text, secrets))
    return text[: DETAIL_MAX - 1] + "…" if len(text) > DETAIL_MAX else text


def _call(path: str, body: dict | None, method: str | None = None, timeout: float = TIMEOUT_SECONDS) -> dict:
    """POST body as JSON to loop-engine at path (or `method`, such as PATCH, spec 0039), or GET it when body is None;
    the tool's answer. Never raises for loop-engine's state."""
    base, loopback = _base_url()
    token = _token(loopback)
    headers = {"Accept": "application/json", "User-Agent": "hub-mcp"}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    actor = auth.current_actor()
    if actor:  # spec 0078: already cut to loop-engine's actor alphabet, so nothing in it can end or fold a header
        headers[ACTOR_HEADER] = actor
    data = None if body is None else json.dumps(body).encode("utf-8")
    method = method or ("GET" if body is None else "POST")
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with _opener().open(req, timeout=timeout) as resp:
            status, raw = resp.status, resp.read(MAX_BODY + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        try:
            raw = exc.read(MAX_BODY + 1)
        except (OSError, http.client.HTTPException):  # a refusal's body cut off: its status still decides
            raw = b""
        finally:
            exc.close()
    except TimeoutError:
        raise _Absent(TIMEOUT) from None
    except urllib.error.URLError as exc:
        raise _Absent(TIMEOUT if isinstance(exc.reason, TimeoutError) else UNREACHABLE) from None
    except http.client.HTTPException:
        # Not an OSError: a garbled status line or a cut-off chunked body is loop-engine answering badly.
        raise _Absent(BAD_RESPONSE) from None
    except (OSError, ValueError):
        raise _Absent(UNREACHABLE) from None
    if 300 <= status < 400:
        raise _Absent(REDIRECT)
    if len(raw) > MAX_BODY:
        raise _Absent(BAD_RESPONSE)
    try:
        answer = json.loads(raw.decode("utf-8")) if raw else {}
    except (UnicodeDecodeError, ValueError):
        answer = None
    # Longest first, so the base URL is cut whole before any shorter secret inside it.
    secrets = tuple(sorted({s for s in (token, base, os.environ.get(TOKEN_FILE_ENV, "").strip()) if s},
                           key=len, reverse=True))
    if 200 <= status < 300:
        if not isinstance(answer, dict):
            raise _Absent(BAD_RESPONSE)
        return {"available": True, "ok": True, "status": status, "result": _redact(answer, secrets)}
    out: dict = {"available": True, "ok": False, "status": status,
                 "reason": STATUS_REASONS.get(status, LOOP_API_ERROR)}
    if isinstance(answer, dict) and isinstance(answer.get("error"), str):
        out["detail"] = _scrub(answer["error"], secrets)
    if isinstance(answer, dict):
        # A connector refusal names its code at the top; a chat refusal under `refusal` (spec 0078).
        refusal = answer.get("refusal") if isinstance(answer.get("refusal"), dict) else {}
        code = answer.get("code") if answer.get("code") in PASSED_CODES else refusal.get("code")
        if code in PASSED_CODES:
            out["code"] = code
        if code in LEASE_CODES:
            out["lease"] = {k: _scrub(answer[k], secrets) for k in LEASE_FIELDS if isinstance(answer.get(k), str)}
    if isinstance(answer, dict) and isinstance(answer.get("errors"), list):
        out["errors"] = [_scrub(str(e), secrets) for e in answer["errors"][:ERRORS_MAX]]
    return out


def _control(check_args, path_and_body, admin: bool = True, timeout: float = TIMEOUT_SECONDS) -> dict:
    """The fixed order: configured, then the caller, then the arguments, then the setting and the one request."""
    if not configured():
        return _absent(NOT_CONFIGURED)
    try:
        _check_caller(admin)
    except _Absent as exc:
        return _absent(exc.reason)
    check_args()
    path, body, *method = path_and_body()
    try:
        return _call(path, body, *method, timeout=timeout)
    except _Absent as exc:
        return _absent(exc.reason)


def _check_run_id(run_id: object) -> None:
    if not isinstance(run_id, str) or not RUN_ID.fullmatch(run_id):
        raise ValueError("run_id is 1 to 128 letters, digits, '.', '_' or '-', starting with a letter or digit")


def _check_changed_files(changed_files: object) -> None:
    if not isinstance(changed_files, list) or len(changed_files) > CHANGED_MAX:
        raise ValueError(f"changed_files is a list of at most {CHANGED_MAX} paths")
    for path in changed_files:
        if (not isinstance(path, str) or not CHANGED_PATH.fullmatch(path) or path.startswith("/")
                or ".." in path.split("/")):
            raise ValueError(f"a changed file is a relative path of 1 to {CHANGED_PATH_MAX} printable ASCII "
                             "characters: no leading '/', no backslash and no '..' segment")


def _check_force_reason(force_reason: object) -> None:
    if (not isinstance(force_reason, str) or not 1 <= len(force_reason.strip()) <= FORCE_REASON_MAX
            or _CONTROL.search(force_reason)):
        raise ValueError(f"force_reason is 1 to {FORCE_REASON_MAX} characters once trimmed, with no control "
                         "character or NUL")


def _check_start(graph: object, run_id: object, inputs: object, dry_run: object,
                 changed_files: object = None, force_reason: object = None) -> None:
    if not isinstance(graph, str) or not GRAPH_FILE.fullmatch(graph) or ".." in graph:
        raise ValueError("graph is a file name ending .json: letters, digits, '.', '_' or '-', no '/' or '..'")
    if run_id is not None:
        _check_run_id(run_id)
    if inputs is not None:
        if not isinstance(inputs, dict) or len(inputs) > INPUTS_MAX:
            raise ValueError(f"inputs is an object of at most {INPUTS_MAX} entries")
        for key, value in inputs.items():
            if not isinstance(key, str) or not INPUT_KEY.fullmatch(key):
                raise ValueError("an input's name is lower-case snake_case, 1 to 64 characters")
            if not isinstance(value, str) or len(value) > INPUT_MAX or "\x00" in value:
                raise ValueError(f"an input's value is a string of at most {INPUT_MAX} characters with no NUL")
    if not isinstance(dry_run, bool):
        raise ValueError("dry_run is true or false")
    if changed_files is not None:
        _check_changed_files(changed_files)
        if changed_files and not dry_run:
            raise ValueError("changed_files is for a dry run; a live run reads its own change")
    if force_reason is not None:
        _check_force_reason(force_reason)


def start(graph: str, run_id: str | None = None, inputs: dict[str, str] | None = None, dry_run: bool = True,
          changed_files: list[str] | None = None, force_reason: str | None = None) -> dict:
    """POST /runs: start a run of a graph file in loop-engine's --graphs-dir; a dry run may name its changed paths,
    and force_reason starts it despite an open run changing one of them, which loop-engine records (spec 0031)."""

    def body() -> tuple[str, dict]:
        out: dict = {"graph": graph, "dry_run": dry_run}
        if run_id is not None:
            out["run_id"] = run_id
        if inputs:
            out["inputs"] = dict(inputs)
        if changed_files is not None:
            out["changed_files"] = list(changed_files)
        if force_reason is not None:
            out["force_reason"] = force_reason.strip()
        return "/runs", out

    return _control(lambda: _check_start(graph, run_id, inputs, dry_run, changed_files, force_reason), body)


def _run_path(run_id: str, action: str) -> str:
    return f"/runs/{urllib.parse.quote(run_id, safe='')}/{action}"


def steer(run_id: str, message: str) -> dict:
    """POST /runs/<run_id>/steer: a note for the run's next worker."""

    def check() -> None:
        _check_run_id(run_id)
        if not isinstance(message, str) or not message.strip() or len(message) > MESSAGE_MAX or "\x00" in message:
            raise ValueError(f"message is 1 to {MESSAGE_MAX} characters, not only spaces, with no NUL")

    return _control(check, lambda: (_run_path(run_id, "steer"), {"message": message}))


def approve(run_id: str, answer: str) -> dict:
    """POST /runs/<run_id>/answer: YES or NO to a PAUSED_ASK run's question."""

    def check() -> None:
        _check_run_id(run_id)
        if answer not in ANSWERS:
            raise ValueError("answer is YES or NO")

    return _control(check, lambda: (_run_path(run_id, "answer"), {"answer": answer}))


def resume(run_id: str) -> dict:
    """POST /runs/<run_id>/resume with an empty body: loop-engine resumes it as a dry run."""
    return _control(lambda: _check_run_id(run_id), lambda: (_run_path(run_id, "resume"), {}))


def graphs() -> dict:
    """GET /graphs: the graph files in loop-engine's --graphs-dir, each with its id, description, node count, largest
    max_rounds and whether it is valid (spec 0026). Read-only: any signed-in caller."""
    answer = _control(lambda: None, lambda: ("/graphs", None), admin=False)
    if answer.get("ok") is True and not isinstance(answer["result"].get("graphs"), list):
        return _absent(BAD_RESPONSE)
    return answer
