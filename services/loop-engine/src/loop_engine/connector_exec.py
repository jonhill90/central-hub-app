"""A saved connector's actions, run with its key (spec 0046). Standard library only.

`ConnectorExecutor.execute(store, connector_id, body, actor)` runs one action of a connector saved on /connect and
answers `{connector_id, kind, action, status, http_status, latency_ms, reason, data}`:

- **GitHub** (`git_forge`, against `https://api.github.com` or a GitHub Enterprise `.../api/v3`): `repo_info`
  (`owner`, `repo`), `list_prs` and `list_issues` (`owner`, `repo`, `state` open, closed or all, default open,
  `limit` 1 to 20, default 10; the issues without the pull requests GitHub lists among them) and `read_file` (`owner`,
  `repo`, `path`, `ref`?; at most 32 KiB of UTF-8 text, a longer file cut and marked `truncated`, a binary one refused).
- **Obsidian** (`obsidian`, the Local REST API plugin): `list_folder` (`path`, default the vault's root), `read_note`
  (`path`; at most 32 KiB) and `search_notes` (`query`, `limit` 1 to 20, default 10).
- Each kind also names one write (`comment_issue`, `append_note`) that is never run: on a `read_only` connector it is
  403 `read_only_connector`, on an `approval_gated` one 409 `approval_required`, since the hub has no approval queue
  yet. Every action above is a read, which either mode allows.

The key is resolved at the call (secret_resolver.resolve_connector_secret: env:, openbao: or the workbench vault), sent
as `Authorization: Bearer` to the connector's own endpoint and nowhere else, and never kept: the answer, the change
trail and every refusal are redacted of it (`providers.redact_tree` with the key itself, then the key's shapes), and
no sentence names it, a path of the vault or the upstream's text. A GitHub connector may have no key (public
repositories, at GitHub's lower rate); an Obsidian one must.

The endpoint is checked again (`workbench.check_endpoint_url`: https, or http to loopback or a cluster Service with no
key; never an address literal), the action's path is built from checked segments, each percent-encoded, under it, and
no redirect is followed. A public host goes through `safe_fetch.safe_request`: every address it resolves to must be
public and the first is pinned, so a name that resolves to a private or link-local address is refused
(`ssrf_blocked`). Loopback or a cluster Service (a self-hosted Obsidian beside loop-engine) is reached directly. The
CA in LOOP_ENGINE_CONNECTOR_CA_FILE is trusted besides the system's (a self-signed Local REST API). An answer is read up
to 1 MiB.

Each run, whatever its outcome, appends one `connector` `executed` row to the change trail (`action <a>; status <s>;
http <n>; <ms> ms`, never a parameter or the answer); a refusal before the call appends none.
"""

from __future__ import annotations

import base64
import http.client
import json
import os
import re
import ssl
import time
import unicodedata
import urllib.parse
from dataclasses import dataclass
from typing import Any, Callable, Mapping

from . import secret_vault
from .providers import redact_tree
from .safe_fetch import FetchError, SsrfBlockedError, safe_request
from .secret_resolver import SecretResolutionError, resolve_connector_secret
from .workbench import (
    MAX_INT,
    WorkbenchNotFound,
    WorkbenchStore,
    check_endpoint_url,
    check_slug,
    is_local_host,
)

CA_FILE_ENV = "LOOP_ENGINE_CONNECTOR_CA_FILE"
TIMEOUT = 10.0
MAX_RESPONSE = 1_048_576
TEXT_MAX = 32_768
LIMIT_DEFAULT = 10
LIMIT_MAX = 20
LIST_MAX = 200
PATH_MAX = 512
ENCODED_REFUSED = re.compile(r"%(?:2e|2f|5c|00)", re.IGNORECASE)
QUERY_MAX = 200
USER_AGENT = "central-hub-loop-engine/1"
OWNER = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
REPO = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
REF = re.compile(r"^[A-Za-z0-9._/-]{1,128}$")
STATES = ("open", "closed", "all")
OUTCOMES = ("ok", "auth_required", "not_found", "rate_limited", "upstream_error", "unreachable", "unsupported")


class ConnectorRefused(Exception):
    """An action refused before (or instead of) a call: `status` the HTTP status, `code` a fixed reason and `detail`
    a fixed sentence naming a field at most, never a value."""

    def __init__(self, status: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status, self.code, self.detail = status, code, detail

    def body(self) -> dict:
        return {"error": self.detail, "code": self.code}


def _bad(detail: str) -> ConnectorRefused:
    return ConnectorRefused(400, "invalid_params", detail)


# --- the parameters ------------------------------------------------------------------------------------------------------


def _plain(value: Any, what: str, high: int) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= high:
        raise _bad(f"{what} is a string of 1 to {high} characters")
    if any(unicodedata.category(ch) in ("Cc", "Cs") for ch in value):
        raise _bad(f"{what} has a control character")
    return value


def _owner(params: Mapping[str, Any]) -> str:
    value = params.get("owner")
    if not isinstance(value, str) or not OWNER.match(value):
        raise _bad("owner is a GitHub user or organisation: 1 to 39 letters, digits or '-'")
    return value


def _repo(params: Mapping[str, Any]) -> str:
    value = params.get("repo")
    if not isinstance(value, str) or not REPO.match(value) or value in (".", ".."):
        raise _bad("repo is a repository name: 1 to 100 letters, digits, '.', '_' or '-'")
    return value


def _limit(params: Mapping[str, Any]) -> int:
    value = params.get("limit", LIMIT_DEFAULT)
    if type(value) is not int or not 1 <= value <= LIMIT_MAX:
        raise _bad(f"limit is a whole number from 1 to {LIMIT_MAX}")
    return value


def _state(params: Mapping[str, Any]) -> str:
    value = params.get("state", "open")
    if value not in STATES:
        raise _bad("state is open, closed or all")
    return value


def check_path(value: Any, what: str = "path", *, folder: bool = False) -> list[str]:
    """A path inside the repository or vault, as its segments: no leading '/', no backslash, no control character, no
    empty, '.' or '..' segment (so nothing climbs out of the folder it names). A folder may be '' (the root) and may end
    with '/'. The same holds of the path percent-decoded (up to three times, until it stops changing), and no encoded
    '.', '/', '\\' or NUL is taken at all, so an upstream that decodes again still finds nothing that climbs."""
    if not isinstance(value, str) or len(value) > PATH_MAX:
        raise _bad(f"{what} is a string of at most {PATH_MAX} characters")
    if folder:
        value = value[:-1] if value.endswith("/") else value
        if value == "":
            return []
    forms = [value]
    for _ in range(3):
        decoded = urllib.parse.unquote(forms[-1])
        if decoded == forms[-1]:
            break
        forms.append(decoded)
    for form in forms:
        if ENCODED_REFUSED.search(form):
            raise _bad(f"{what} has no percent-encoded '.', '/', '\\' or NUL")
        if not form or form.startswith("/") or "\\" in form:
            raise _bad(f"{what} is relative: no leading '/' and no backslash")
        if any(unicodedata.category(ch) in ("Cc", "Cs") for ch in form):
            raise _bad(f"{what} has a control character")
        if any(s in ("", ".", "..") for s in form.split("/")):
            raise _bad(f"{what} has no empty, '.' or '..' segment")
    return value.split("/")


def _quoted(segments: list[str]) -> str:
    return "/".join(urllib.parse.quote(s, safe="") for s in segments)


def _known(params: Any, allowed: tuple[str, ...]) -> Mapping[str, Any]:
    if not isinstance(params, dict):
        raise _bad("params is a JSON object")
    unknown = sorted(k for k in params if k not in allowed)
    if unknown:
        raise _bad("unknown param: " + ", ".join(str(k)[:32] for k in unknown[:5]))
    return params


# --- the actions ---------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Request:
    method: str
    path: str
    query: tuple[tuple[str, str], ...] = ()
    accept: str = "application/json"
    as_text: bool = False


@dataclass(frozen=True)
class Action:
    summary: str
    params: tuple[str, ...]
    writes: bool
    build: Callable[[Mapping[str, Any]], Request] | None = None
    shape: Callable[[Any, Mapping[str, Any]], tuple[Any, bool]] | None = None


def _cut(value: Any, high: int) -> Any:
    return value[:high] if isinstance(value, str) else value


def _login(user: Any) -> str | None:
    return _cut(user.get("login"), 64) if isinstance(user, dict) else None


def _gh(params: Mapping[str, Any], tail: str) -> str:
    return f"/repos/{urllib.parse.quote(_owner(params), safe='')}/{urllib.parse.quote(_repo(params), safe='')}{tail}"


def _shape_repo(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    if not isinstance(raw, dict):
        raise ValueError("not an object")
    keys = ("full_name", "description", "default_branch", "private", "visibility", "archived", "language",
            "stargazers_count", "forks_count", "open_issues_count", "html_url", "pushed_at", "updated_at")
    return {k: _cut(raw.get(k), 500) for k in keys}, False


def _shape_prs(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    if not isinstance(raw, list):
        raise ValueError("not a list")
    items = [{
        "number": p.get("number"), "title": _cut(p.get("title"), 300), "state": p.get("state"),
        "draft": bool(p.get("draft")), "user": _login(p.get("user")),
        "head_ref": _cut((p.get("head") or {}).get("ref"), 200), "base_ref": _cut((p.get("base") or {}).get("ref"), 200),
        "html_url": _cut(p.get("html_url"), 500), "created_at": p.get("created_at"), "updated_at": p.get("updated_at"),
    } for p in raw if isinstance(p, dict)][: params.get("limit", LIMIT_DEFAULT)]
    return {"items": items, "count": len(items)}, False


def _shape_issues(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    if not isinstance(raw, list):
        raise ValueError("not a list")
    items = [{
        "number": i.get("number"), "title": _cut(i.get("title"), 300), "state": i.get("state"), "user": _login(i.get("user")),
        "labels": [_cut(lb.get("name"), 64) for lb in (i.get("labels") or []) if isinstance(lb, dict)][:10],
        "comments": i.get("comments"), "html_url": _cut(i.get("html_url"), 500), "updated_at": i.get("updated_at"),
    } for i in raw if isinstance(i, dict) and "pull_request" not in i][: params.get("limit", LIMIT_DEFAULT)]
    return {"items": items, "count": len(items)}, False


def _text(data: bytes) -> tuple[str, bool]:
    if b"\x00" in data[:8192]:
        raise _Unsupported("binary_file")
    return data[:TEXT_MAX].decode("utf-8", errors="replace"), len(data) > TEXT_MAX


class _Unsupported(Exception):
    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def _shape_file(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    if isinstance(raw, list) or (isinstance(raw, dict) and raw.get("type") != "file"):
        raise _Unsupported("not_a_file")
    if not isinstance(raw, dict) or raw.get("encoding") != "base64" or not isinstance(raw.get("content"), str):
        raise _Unsupported("no_inline_content")
    try:
        data = base64.b64decode(raw["content"], validate=False)
    except ValueError:
        raise ValueError("bad base64") from None
    text, truncated = _text(data)
    return {"path": _cut(raw.get("path"), PATH_MAX), "sha": raw.get("sha"), "size": len(data), "text": text,
            "truncated": truncated}, truncated


def _list_folder(params: Mapping[str, Any]) -> Request:
    segments = check_path(params.get("path", ""), folder=True)
    return Request("GET", "/vault/" + (_quoted(segments) + "/" if segments else ""))


def _read_note(params: Mapping[str, Any]) -> Request:
    return Request("GET", "/vault/" + _quoted(check_path(params.get("path"))), accept="text/markdown", as_text=True)


def _search(params: Mapping[str, Any]) -> Request:
    query = _plain(params.get("query"), "query", QUERY_MAX)
    _limit(params)
    return Request("POST", "/search/simple/", (("query", query), ("contextLength", "80")))


def _shape_folder(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    files = raw.get("files") if isinstance(raw, dict) else None
    if not isinstance(files, list):
        raise ValueError("no files")
    names = [_cut(f, PATH_MAX) for f in files if isinstance(f, str)]
    return {"path": params.get("path", ""), "files": names[:LIST_MAX], "count": len(names),
            "truncated": len(names) > LIST_MAX}, len(names) > LIST_MAX


def _shape_note(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    text, truncated = _text(raw)
    return {"path": params.get("path"), "bytes": len(raw), "text": text, "truncated": truncated}, truncated


def _shape_search(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    if not isinstance(raw, list):
        raise ValueError("not a list")
    items = []
    for hit in raw:
        if not isinstance(hit, dict):
            continue
        matches = [m for m in hit.get("matches") or [] if isinstance(m, dict)]
        items.append({"filename": _cut(hit.get("filename"), PATH_MAX), "score": hit.get("score"),
                      "matches": len(matches), "context": _cut(matches[0].get("context"), 300) if matches else None})
    limit = params.get("limit", LIMIT_DEFAULT)
    return {"query": params.get("query"), "items": items[:limit], "count": min(len(items), limit),
            "total": len(items)}, len(items) > limit


GITHUB_ACTIONS: dict[str, Action] = {
    "repo_info": Action("A repository's name, default branch, visibility and counts", ("owner", "repo"), False,
                        lambda p: Request("GET", _gh(p, "")), _shape_repo),
    "list_prs": Action("A repository's pull requests, newest first", ("owner", "repo", "state", "limit"), False,
                       lambda p: Request("GET", _gh(p, "/pulls"), (("state", _state(p)), ("per_page", str(_limit(p))),
                                                                   ("sort", "updated"), ("direction", "desc"))),
                       _shape_prs),
    "list_issues": Action("A repository's issues (not its pull requests), newest first", ("owner", "repo", "state", "limit"),
                          False,
                          lambda p: Request("GET", _gh(p, "/issues"), (("state", _state(p)), ("per_page", str(min(100, _limit(p) * 3))),
                                                                       ("sort", "updated"), ("direction", "desc"))),
                          _shape_issues),
    "read_file": Action("One text file of a repository, at most 32 KiB", ("owner", "repo", "path", "ref"), False,
                        lambda p: Request("GET", _gh(p, "/contents/" + _quoted(check_path(p.get("path")))),
                                          (("ref", _ref(p)),) if "ref" in p else ()), _shape_file),
    "comment_issue": Action("Comment on an issue (a write: never run without an approval queue)",
                            ("owner", "repo", "number", "body"), True),
}
OBSIDIAN_ACTIONS: dict[str, Action] = {
    "list_folder": Action("The notes and folders in one vault folder", ("path",), False, _list_folder, _shape_folder),
    "read_note": Action("One note's Markdown, at most 32 KiB", ("path",), False, _read_note, _shape_note),
    "search_notes": Action("Notes matching a query, best first", ("query", "limit"), False, _search, _shape_search),
    "append_note": Action("Append to a note (a write: never run without an approval queue)", ("path", "text"), True),
}
CATALOG: dict[str, dict[str, Action]] = {"git_forge": GITHUB_ACTIONS, "obsidian": OBSIDIAN_ACTIONS}


def _ref(params: Mapping[str, Any]) -> str:
    value = params.get("ref")
    if not isinstance(value, str) or not REF.match(value) or ".." in value or value.startswith("/"):
        raise _bad("ref is a branch, tag or commit: 1 to 128 letters, digits, '.', '_', '/' or '-'")
    return value


def read_actions(kind: str) -> list[str]:
    return [name for name, a in CATALOG.get(kind, {}).items() if not a.writes]


def write_actions(kind: str) -> list[str]:
    return [name for name, a in CATALOG.get(kind, {}).items() if a.writes]


def catalog() -> dict:
    """What each kind can run, for the pages: action, summary, params and whether it writes."""
    return {kind: [{"action": n, "summary": a.summary, "params": list(a.params), "writes": a.writes}
                   for n, a in actions.items()] for kind, actions in CATALOG.items()}


# --- the executor ------------------------------------------------------------------------------------------------------


class ConnectorExecutor:
    """Runs connector actions. `resolver`, `connector` and `ssl_context` go to safe_request (tests pin a public name to
    loopback with them); `ca_file` (default LOOP_ENGINE_CONNECTOR_CA_FILE) is trusted besides the system's CAs."""

    def __init__(self, *, vault: secret_vault.Vault | None = None, environ: Mapping[str, str] | None = None,
                 resolver: Callable | None = None, connector: Callable | None = None, ca_file: str | None = None,
                 timeout: float = TIMEOUT, timer: Callable[[], float] = time.monotonic) -> None:
        self._vault = vault
        self._env = os.environ if environ is None else environ
        self._resolver, self._connector, self._timeout, self._timer = resolver, connector, timeout, timer
        self._ca_file = ca_file if ca_file is not None else (str(self._env.get(CA_FILE_ENV, "") or "").strip() or None)

    def _context(self) -> ssl.SSLContext:
        context = ssl.create_default_context()
        if self._ca_file:
            try:
                context.load_verify_locations(cafile=self._ca_file)
            except (OSError, ssl.SSLError):
                raise ConnectorRefused(503, "connector_ca_unreadable", f"{CA_FILE_ENV} names a CA that cannot be read") from None
        return context

    def execute(self, store: WorkbenchStore, connector_id: str, body: Any, actor: str | None = None) -> dict:
        check_slug(connector_id, "id")
        if not isinstance(body, dict) or "action" not in body or set(body) - {"action", "params"}:
            raise _bad('the body is {"action", "params"?} and nothing else')
        connector = store.get_connector(connector_id)
        if connector is None:
            raise WorkbenchNotFound("no such connector")
        kind = connector["kind"]
        actions = CATALOG.get(kind)
        if actions is None:
            raise ConnectorRefused(400, "action_not_supported",
                                   f"a {kind} connector has no actions yet: GitHub (git_forge) and Obsidian connectors do")
        name = body["action"]
        if not isinstance(name, str) or name not in actions:
            raise ConnectorRefused(400, "unknown_action", f"action is one of {', '.join(actions)}")
        action = actions[name]
        if not connector["enabled"]:
            raise ConnectorRefused(409, "connector_disabled", "the connector is switched off on /connect")
        if action.writes:
            if connector["access_mode"] == "read_only":
                raise ConnectorRefused(403, "read_only_connector", f"{name} writes, and the connector is read-only")
            raise ConnectorRefused(409, "approval_required",
                                   f"{name} writes: an approval-gated connector waits for a person, and the hub has no"
                                   " approval queue yet, so it is not run")
        params = _known(body.get("params", {}), action.params)
        request = action.build(params)  # type: ignore[misc] - every read has a builder
        token = self._token(connector)
        base = check_endpoint_url(connector["endpoint_url"], connector["secret_ref"])
        url = base + request.path + ("?" + urllib.parse.urlencode(request.query) if request.query else "")
        answer = self._run(connector, name, action, params, request, url, token)
        secrets = [token] if token else []
        answer = redact_tree(answer, secrets)
        if token and token in json.dumps(answer):  # belt and braces: the key never leaves in an answer
            raise ConnectorRefused(502, "redaction_failed", "the answer could not be cleaned of the key; it is not passed on")
        summary = (f"action {name}; status {answer['status']}; http {answer['http_status'] or 'none'};"
                   f" {answer['latency_ms'] if answer['latency_ms'] is not None else '-'} ms")
        store.record_connector_execution(connector_id, summary, actor=actor)
        return answer

    def _token(self, connector: dict) -> str | None:
        ref = connector["secret_ref"]
        if ref is None:
            if connector["kind"] == "obsidian":
                raise ConnectorRefused(409, "secret_ref_missing",
                                       "an Obsidian connector needs its Local REST API key: save one on /connect")
            return None  # GitHub answers public repositories without a key
        try:
            return resolve_connector_secret(ref, environ=self._env, vault=self._vault)
        except SecretResolutionError as exc:
            raise ConnectorRefused(409, exc.code, exc.detail) from None

    def _headers(self, kind: str, request: Request, token: str | None) -> dict:
        headers = {"User-Agent": USER_AGENT, "Accept": request.accept}
        if kind == "git_forge":
            headers.update({"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"})
        if token:
            headers["Authorization"] = f"Bearer {token}"
        return headers

    def _run(self, connector: dict, name: str, action: Action, params: Mapping[str, Any], request: Request, url: str,
             token: str | None) -> dict:
        answer: dict[str, Any] = {"connector_id": connector["id"], "kind": connector["kind"], "action": name,
                                  "status": "ok", "http_status": None, "latency_ms": None, "reason": None,
                                  "data": None, "truncated": False}
        started = self._timer()
        try:
            status, data = self._send(url, request, self._headers(connector["kind"], request, token))
        except SsrfBlockedError:
            raise ConnectorRefused(403, "ssrf_blocked", "the connector's host resolves to an address that is not public")
        except FetchError as exc:
            return {**answer, "status": "unreachable", "reason": exc.reason}
        answer["latency_ms"] = max(0, min(MAX_INT, int(round((self._timer() - started) * 1000))))
        answer["http_status"] = status
        if not 200 <= status < 300:
            outcome = ("auth_required" if status in (401, 403) else "not_found" if status == 404
                       else "rate_limited" if status == 429 else "upstream_error")
            return {**answer, "status": outcome, "reason": f"http_{status}"}
        try:
            raw = data if request.as_text else json.loads(data.decode("utf-8"))
            shaped, truncated = action.shape(raw, params)  # type: ignore[misc]
        except _Unsupported as exc:
            return {**answer, "status": "unsupported", "reason": exc.reason}
        except (ValueError, UnicodeDecodeError, AttributeError, TypeError):
            return {**answer, "status": "upstream_error", "reason": "unexpected_answer"}
        return {**answer, "data": shaped, "truncated": truncated}

    def _send(self, url: str, request: Request, headers: dict) -> tuple[int, bytes]:
        """One exchange, no redirect followed: (status, body up to MAX_RESPONSE). A public host through safe_request,
        loopback or a cluster Service directly. FetchError when it cannot be had."""
        split = urllib.parse.urlsplit(url)
        body = b"" if request.method == "POST" else None
        if not is_local_host(split.hostname):
            page = safe_request(url, method=request.method, body=body, headers=headers, timeout=self._timeout,
                                max_bytes=MAX_RESPONSE, resolver=self._resolver, connector=self._connector,
                                ssl_context=self._context())
            return page.status, page.body
        if split.scheme == "https":
            conn: http.client.HTTPConnection = http.client.HTTPSConnection(
                split.hostname, split.port or 443, timeout=self._timeout, context=self._context())
        else:
            conn = http.client.HTTPConnection(split.hostname, split.port or 80, timeout=self._timeout)
        target = split.path + ("?" + split.query if split.query else "")
        try:
            conn.request(request.method, target, body=body, headers={**headers, "Connection": "close"})
            resp = conn.getresponse()
            if 300 <= resp.status < 400:
                raise FetchError("a redirect is never followed", "redirect_refused")
            data = resp.read(MAX_RESPONSE + 1)
            if len(data) > MAX_RESPONSE:
                raise FetchError("the answer is over 1 MiB", "response_too_large")
            return resp.status, data
        except FetchError:
            raise
        except TimeoutError:
            raise FetchError("the call ran past its timeout", "timeout") from None
        except ssl.SSLError:
            raise FetchError("TLS failed", "tls_failed") from None
        except OSError:
            raise FetchError("cannot connect", "connect_failed") from None
        except http.client.HTTPException:
            raise FetchError("the exchange failed", "protocol_error") from None
        finally:
            conn.close()

