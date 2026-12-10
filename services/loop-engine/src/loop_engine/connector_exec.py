"""A saved connector's actions, run with its key (spec 0046). Standard library only.

`ConnectorExecutor.execute(store, connector_id, body, actor)` runs one action of a connector saved on /connect and
answers `{connector_id, kind, action, status, http_status, latency_ms, reason, data}`:

- **GitHub** (`git_forge`, against `https://api.github.com` or a GitHub Enterprise `.../api/v3`): `repo_info`
  (`owner`, `repo`), `list_prs` and `list_issues` (`owner`, `repo`, `state` open, closed or all, default open,
  `limit` 1 to 20, default 10; the issues without the pull requests GitHub lists among them) and `read_file` (`owner`,
  `repo`, `path`, `ref`?; at most 32 KiB of UTF-8 text, a longer file cut and marked `truncated`, a binary one refused).
- **Obsidian** (`obsidian`, the Local REST API plugin): `list_folder` (`path`, default the vault's root), `read_note`
  (`path`; at most 32 KiB) and `search_notes` (`query`, `limit` 1 to 20, default 10).
- Spec 0059: the lab systems' reads (connector_reads.py: Proxmox, Grafana, OPNsense, Keycloak, OpenBao, Kubernetes,
  each key sent in its own scheme) and Paperclip's catalog (paperclip.py, behind LOOP_ENGINE_PAPERCLIP_ENABLED).
- Spec 0078: **Cloudflare** (`cloudflare`, against `https://api.cloudflare.com/client/v4`; connector_cloudflare.py):
  `verify_token`, `list_zones`, `list_dns_records` and the write `upsert_dns_record`.
- Writes (`comment_issue`, `create_pr`, `append_note`, Paperclip's two, `upsert_dns_record`) are never run on the call: on a `read_only`
  connector they are 403 `read_only_connector`; on an `approval_gated` one they are queued (connector_approvals.py,
  202 `queued` with the approval's id) and run once, with the key, when a person approves them (`run_approved`).
  Every other action is a read, which either mode allows.

The key is resolved at the call (secret_resolver.resolve_connector_secret: env:, openbao: or the workbench vault), sent
as `Authorization: Bearer` to the connector's own endpoint and nowhere else, and never kept: the answer, the change
trail and every refusal are redacted of it (`providers.redact_tree` with the key itself, then the key's shapes), and
no sentence names it, a path of the vault or the upstream's text. A GitHub connector may have no key (public
repositories, at GitHub's lower rate); an Obsidian one must.

The endpoint is checked again (`workbench.check_endpoint_url`: https, or http to loopback or a cluster Service with no
key; never an address literal; spec 0078: a `cloudflare` one is https://api.cloudflare.com/client/v4 and nothing
else), the action's path is built from checked segments, each percent-encoded, under it, and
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
import urllib.parse
from typing import Any, Callable, Mapping

from . import egress_proxy, paperclip, secret_vault
from .connector_actions import (
    LIMIT_DEFAULT,
    LIMIT_MAX,
    LIST_MAX,
    PATH_MAX,
    QUERY_MAX,
    TEXT_MAX,
    Action,
    ConnectorRefused,
    Request,
    Unsupported as _Unsupported,
    bad as _bad,
    check_path,
    cut as _cut,
    known as _known,
    limit as _limit,
    plain as _plain,
    quoted as _quoted,
)
from .connector_approvals import Approvals
from .connector_cloudflare import CLOUDFLARE_ACTIONS
from .connector_feeds import WEB_FEED_ACTIONS
from .connector_reads import READ_CATALOG
from .providers import redact_tree
from .safe_fetch import FetchError, SsrfBlockedError, safe_request
from .secret_resolver import SecretResolutionError, resolve_connector_secret
from .workbench import (
    MAX_INT,
    PINNED_CONNECTOR_ENDPOINTS,
    WorkbenchInvalid,
    WorkbenchNotFound,
    WorkbenchStore,
    check_endpoint_url,
    check_slug,
    is_local_host,
)

CA_FILE_ENV = "LOOP_ENGINE_CONNECTOR_CA_FILE"
K8S_CA_ENV = "LOOP_ENGINE_KUBERNETES_CA_FILE"
K8S_SA_CA = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"
TIMEOUT = 10.0
MAX_RESPONSE = 1_048_576
USER_AGENT = "central-hub-loop-engine/1"
OWNER = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$")
REPO = re.compile(r"^[A-Za-z0-9._-]{1,100}$")
REF = re.compile(r"^[A-Za-z0-9._/-]{1,128}$")
STATES = ("open", "closed", "all")
OUTCOMES = ("ok", "auth_required", "not_found", "rate_limited", "upstream_error", "unreachable", "unsupported", "queued")
BODY_MAX = 4000
TITLE_MAX = 256
# Spec 0059: the kinds whose key is not a bearer token, and how each is sent.
KEY_SCHEMES = {"proxmox": "pve", "opnsense": "basic", "openbao": "vault"}


# --- the parameters ------------------------------------------------------------------------------------------------------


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


def _state(params: Mapping[str, Any]) -> str:
    value = params.get("state", "open")
    if value not in STATES:
        raise _bad("state is open, closed or all")
    return value


# --- the actions ---------------------------------------------------------------------------------------------------------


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


def _number(params: Mapping[str, Any]) -> int:
    value = params.get("number")
    if type(value) is not int or not 1 <= value <= MAX_INT:
        raise _bad("number is an issue or pull request number: a whole number from 1")
    return value


def _json_body(body: dict) -> bytes:
    return json.dumps(body, ensure_ascii=False, sort_keys=True).encode("utf-8")


def _comment(params: Mapping[str, Any]) -> Request:
    text = _plain(params.get("body"), "body", BODY_MAX, multiline=True)
    return Request("POST", _gh(params, f"/issues/{_number(params)}/comments"), body=_json_body({"body": text}),
                   content_type="application/json")


def _branch(params: Mapping[str, Any], key: str) -> str:
    value = params.get(key)
    if not isinstance(value, str) or not REF.match(value) or ".." in value or value.startswith("/"):
        raise _bad(f"{key} is a branch: 1 to 128 letters, digits, '.', '_', '/' or '-'")
    return value


def _create_pr(params: Mapping[str, Any]) -> Request:
    body = {"title": _plain(params.get("title"), "title", TITLE_MAX), "head": _branch(params, "head"),
            "base": _branch(params, "base"), "draft": params.get("draft", False)}
    if type(body["draft"]) is not bool:
        raise _bad("draft is true or false")
    if "body" in params:
        body["body"] = _plain(params["body"], "body", BODY_MAX, multiline=True)
    return Request("POST", _gh(params, "/pulls"), body=_json_body(body), content_type="application/json")


def _append(params: Mapping[str, Any]) -> Request:
    text = _plain(params.get("text"), "text", BODY_MAX, multiline=True)
    # The Local REST API's POST /vault/<path> appends to the note (and makes it when it is missing); 204, no body.
    return Request("POST", "/vault/" + _quoted(check_path(params.get("path"))), body=text.encode("utf-8"),
                   content_type="text/markdown", empty_ok=True)


def _shape_comment(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    if not isinstance(raw, dict):
        raise ValueError("not an object")
    return {"id": raw.get("id"), "html_url": _cut(raw.get("html_url"), 500), "created_at": raw.get("created_at")}, False


def _shape_pr(raw: Any, _: Mapping[str, Any]) -> tuple[Any, bool]:
    if not isinstance(raw, dict):
        raise ValueError("not an object")
    return {"number": raw.get("number"), "state": raw.get("state"), "draft": bool(raw.get("draft")),
            "html_url": _cut(raw.get("html_url"), 500)}, False


def _shape_appended(raw: Any, params: Mapping[str, Any]) -> tuple[Any, bool]:
    return {"path": params.get("path"), "appended_characters": len(str(params.get("text", "")))}, False


GITHUB_ACTIONS: dict[str, Action] = {
    "repo_info": Action("A repository's name, default branch, visibility and counts", ("owner", "repo"), False,
                        lambda p: Request("GET", _gh(p, "")), _shape_repo, key="optional"),
    "list_prs": Action("A repository's pull requests, newest first", ("owner", "repo", "state", "limit"), False,
                       lambda p: Request("GET", _gh(p, "/pulls"), (("state", _state(p)), ("per_page", str(_limit(p))),
                                                                   ("sort", "updated"), ("direction", "desc"))),
                       _shape_prs, key="optional"),
    "list_issues": Action("A repository's issues (not its pull requests), newest first", ("owner", "repo", "state", "limit"),
                          False,
                          lambda p: Request("GET", _gh(p, "/issues"), (("state", _state(p)), ("per_page", str(min(100, _limit(p) * 3))),
                                                                       ("sort", "updated"), ("direction", "desc"))),
                          _shape_issues, key="optional"),
    "read_file": Action("One text file of a repository, at most 32 KiB", ("owner", "repo", "path", "ref"), False,
                        lambda p: Request("GET", _gh(p, "/contents/" + _quoted(check_path(p.get("path")))),
                                          (("ref", _ref(p)),) if "ref" in p else ()), _shape_file, key="optional"),
    "comment_issue": Action("Comment on an issue or pull request (a write: queued for a person's approval)",
                            ("owner", "repo", "number", "body"), True, _comment, _shape_comment),
    "create_pr": Action("Open a pull request from head to base (a write: queued for a person's approval)",
                        ("owner", "repo", "head", "base", "title", "body", "draft"), True, _create_pr, _shape_pr),
}
OBSIDIAN_ACTIONS: dict[str, Action] = {
    "list_folder": Action("The notes and folders in one vault folder", ("path",), False, _list_folder, _shape_folder),
    "read_note": Action("One note's Markdown, at most 32 KiB", ("path",), False, _read_note, _shape_note),
    "search_notes": Action("Notes matching a query, best first", ("query", "limit"), False, _search, _shape_search),
    "append_note": Action("Append to a note (a write: queued for a person's approval)", ("path", "text"), True,
                          _append, _shape_appended),
}
# Spec 0059: the lab systems' reads (connector_reads.py) and Paperclip's catalog (paperclip.py), beside spec 0046's;
# spec 0078: Cloudflare's (connector_cloudflare.py); plus read-only web feeds (connector_feeds.py).
CATALOG: dict[str, dict[str, Action]] = {"git_forge": GITHUB_ACTIONS, "obsidian": OBSIDIAN_ACTIONS, **READ_CATALOG,
                                         "paperclip": paperclip.ACTIONS, "cloudflare": CLOUDFLARE_ACTIONS,
                                         "web_feed": WEB_FEED_ACTIONS}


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


# A test's stand-in for the network: (method, url, headers, body) -> (status, body). Never set in serve.
Transport = Callable[[str, str, Mapping[str, str], "bytes | None"], tuple[int, bytes]]


# --- the executor ------------------------------------------------------------------------------------------------------


class ConnectorExecutor:
    """Runs connector actions. `resolver`, `connector` and `ssl_context` go to safe_request (tests pin a public name to
    loopback with them); `ca_file` (default LOOP_ENGINE_CONNECTOR_CA_FILE) is trusted besides the system's CAs.
    Spec 0059: `transport` replaces the network after every check (tests only); `approvals` is the queue a write goes
    to; `environ` holds the Paperclip switch and the egress proxy's settings."""

    def __init__(self, *, vault: secret_vault.Vault | None = None, environ: Mapping[str, str] | None = None,
                 resolver: Callable | None = None, connector: Callable | None = None, ca_file: str | None = None,
                 timeout: float = TIMEOUT, timer: Callable[[], float] = time.monotonic,
                 transport: Transport | None = None, approvals: Approvals | None = None) -> None:
        self._vault = vault
        self._env = os.environ if environ is None else environ
        self._resolver, self._connector, self._timeout, self._timer = resolver, connector, timeout, timer
        self._ca_file = ca_file if ca_file is not None else (str(self._env.get(CA_FILE_ENV, "") or "").strip() or None)
        self._transport = transport
        self.approvals = approvals if approvals is not None else Approvals()

    def _context(self, kind: str | None = None) -> ssl.SSLContext:
        context = ssl.create_default_context()
        files = [self._ca_file] if self._ca_file else []
        if kind == "kubernetes":  # the cluster's own CA: the named file, else the pod's ServiceAccount CA when mounted
            named = str(self._env.get(K8S_CA_ENV, "") or "").strip()
            files += [named] if named else ([K8S_SA_CA] if os.path.exists(K8S_SA_CA) else [])
        for path in files:
            try:
                context.load_verify_locations(cafile=path)
            except (OSError, ssl.SSLError):
                raise ConnectorRefused(503, "connector_ca_unreadable", "a connector CA file cannot be read") from None
        return context

    def _lookup(self, store: WorkbenchStore, connector_id: str, name: Any) -> tuple[dict, Action]:
        connector = store.get_connector(connector_id)
        if connector is None:
            raise WorkbenchNotFound("no such connector")
        kind = connector["kind"]
        actions = CATALOG.get(kind)
        if actions is None:
            raise ConnectorRefused(400, "action_not_supported", f"a {kind} connector has no actions (a probe only)")
        if not isinstance(name, str) or name not in actions:
            raise ConnectorRefused(400, "unknown_action", f"action is one of {', '.join(actions)}")
        if kind == "paperclip" and not paperclip.enabled(self._env):
            raise ConnectorRefused(503, "paperclip_disabled", paperclip.DISABLED)
        if not connector["enabled"]:
            raise ConnectorRefused(409, "connector_disabled", "the connector is switched off on /connect")
        return connector, actions[name]

    def execute(self, store: WorkbenchStore, connector_id: str, body: Any, actor: str | None = None, *,
                run_id: str | None = None) -> dict:
        """One action. A read runs now; a write on an approval-gated connector is queued (status `queued`, the
        approval's id in data) and runs only once a person approves it (`run_approved`)."""
        check_slug(connector_id, "id")
        if not isinstance(body, dict) or "action" not in body or set(body) - {"action", "params"}:
            raise _bad('the body is {"action", "params"?} and nothing else')
        connector, action = self._lookup(store, connector_id, body["action"])
        name = body["action"]
        if action.writes and connector["access_mode"] == "read_only":
            raise ConnectorRefused(403, "read_only_connector", f"{name} writes, and the connector is read-only")
        params = _known(body.get("params", {}), action.params)
        action.build(params)  # type: ignore[misc] - every action has a builder; a bad parameter is refused here
        if action.writes:
            row = self.approvals.enqueue(store, connector, name, dict(params), actor=actor or "api", run_id=run_id,
                                         ids=action.ids)
            return {"connector_id": connector["id"], "kind": connector["kind"], "action": name, "status": "queued",
                    "http_status": None, "latency_ms": None, "reason": "approval_required",
                    "data": {"approval_id": row["approval_id"], "approval_status": row["status"],
                             "payload_sha256": row["payload_sha256"]}, "truncated": False}
        return self._call(store, connector, name, action, params, actor)

    def run_approved(self, store: WorkbenchStore, approval: Mapping[str, Any], actor: str | None = None) -> dict:
        """An approved write, run now with the connector's key: the connector must still exist, be on, be the same
        kind and still be approval-gated. Called once, by the approval queue, after its compare-and-set."""
        connector, action = self._lookup(store, approval["connector_id"], approval["action"])
        if not action.writes or connector["kind"] != approval["kind"]:
            raise ConnectorRefused(409, "approval_failed", "the connector changed since the write was queued")
        if connector["access_mode"] != "approval_gated":
            raise ConnectorRefused(403, "read_only_connector", "the connector is read-only now")
        params = _known(approval["params"], action.params)
        return self._call(store, connector, approval["action"], action, params, actor)

    def _call(self, store: WorkbenchStore, connector: dict, name: str, action: Action, params: Mapping[str, Any],
              actor: str | None) -> dict:
        request = action.build(params)  # type: ignore[misc]
        token = self._token(connector, action)
        try:
            base = check_endpoint_url(connector["endpoint_url"], connector["secret_ref"], connector["kind"])
        except WorkbenchInvalid:
            if connector["kind"] in PINNED_CONNECTOR_ENDPOINTS:  # spec 0078: a row saved elsewhere; its key is not sent
                raise ConnectorRefused(409, "endpoint_not_allowed", f"a {connector['kind']} connector's endpoint_url is"
                                       f" {PINNED_CONNECTOR_ENDPOINTS[connector['kind']]}: save it again on /connect") from None
            if connector["kind"] != "paperclip":
                raise
            raise ConnectorRefused(409, "egress_not_allowed", "a Paperclip endpoint on the tailnet is reached only through"
                                   " the VPS egress proxy (LOOP_ENGINE_VPS_EGRESS_PROXY, LOOP_ENGINE_VPS_EGRESS_HOSTS)") from None
        url = base + request.path + ("?" + urllib.parse.urlencode(request.query) if request.query else "")
        answer = self._run(connector, name, action, params, request, url, token)
        secrets = _secret_forms(connector["kind"], token)
        answer = redact_tree(answer, secrets)
        if any(s in json.dumps(answer) for s in secrets):  # belt and braces: the key never leaves in an answer
            raise ConnectorRefused(502, "redaction_failed", "the answer could not be cleaned of the key; it is not passed on")
        summary = (f"action {name}; status {answer['status']}; http {answer['http_status'] or 'none'};"
                   f" {answer['latency_ms'] if answer['latency_ms'] is not None else '-'} ms")
        store.record_connector_execution(connector["id"], summary, actor=actor)
        return answer

    def _token(self, connector: dict, action: Action) -> str | None:
        ref = connector["secret_ref"]
        if ref is None:
            if action.key == "required":
                raise ConnectorRefused(409, "secret_ref_missing",
                                       f"a {connector['kind']} connector needs its key for this action: save one on /connect")
            return None  # GitHub answers public repositories, and each kind's health path, without a key
        try:
            token = resolve_connector_secret(ref, environ=self._env, vault=self._vault)
        except SecretResolutionError as exc:
            raise ConnectorRefused(409, exc.code, exc.detail) from None
        if connector["kind"] == "opnsense" and token is not None and ":" not in token:
            raise ConnectorRefused(409, "secret_invalid", "an OPNsense key is kept as <key>:<secret>")
        return token

    def _headers(self, kind: str, request: Request, token: str | None) -> dict:
        headers = {"User-Agent": USER_AGENT, "Accept": request.accept}
        if kind == "git_forge":
            headers.update({"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"})
        if request.content_type:
            headers["Content-Type"] = request.content_type
        if token:
            scheme = KEY_SCHEMES.get(kind)
            if scheme == "pve":
                headers["Authorization"] = "PVEAPIToken=" + token.removeprefix("PVEAPIToken=")
            elif scheme == "basic":
                headers["Authorization"] = "Basic " + base64.b64encode(token.encode("utf-8")).decode("ascii")
            elif scheme == "vault":
                headers["X-Vault-Token"] = token
            else:
                headers["Authorization"] = f"Bearer {token}"
        return headers

    def _run(self, connector: dict, name: str, action: Action, params: Mapping[str, Any], request: Request, url: str,
             token: str | None) -> dict:
        answer: dict[str, Any] = {"connector_id": connector["id"], "kind": connector["kind"], "action": name,
                                  "status": "ok", "http_status": None, "latency_ms": None, "reason": None,
                                  "data": None, "truncated": False}
        started = self._timer()
        try:
            status, data = self._send(connector["kind"], url, request, self._headers(connector["kind"], request, token))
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
            if request.as_text:
                raw: Any = data
            elif request.empty_ok and not data.strip():
                raw = None
            else:
                raw = json.loads(data.decode("utf-8"))
            shaped, truncated = action.shape(raw, params)  # type: ignore[misc]
        except _Unsupported as exc:
            return {**answer, "status": "unsupported", "reason": exc.reason}
        except (ValueError, UnicodeDecodeError, AttributeError, TypeError):
            return {**answer, "status": "upstream_error", "reason": "unexpected_answer"}
        return {**answer, "data": shaped, "truncated": truncated}

    def _send(self, kind: str, url: str, request: Request, headers: dict) -> tuple[int, bytes]:
        """One exchange, no redirect followed: (status, body up to MAX_RESPONSE). Spec 0059: through the VPS egress
        proxy for a host on its allowlist; a test's transport after every check; else a public host through
        safe_request and loopback or a cluster Service directly. FetchError when it cannot be had."""
        split = urllib.parse.urlsplit(url)
        body = request.body if request.body is not None else (b"" if request.method == "POST" else None)
        proxy = egress_proxy.proxy_for(url, self._env)
        if proxy is None and kind == "paperclip" and not is_local_host(split.hostname) and split.scheme == "http":
            raise ConnectorRefused(409, "egress_not_allowed", "a Paperclip endpoint over http is reached only through the"
                                   " VPS egress proxy (LOOP_ENGINE_VPS_EGRESS_PROXY, LOOP_ENGINE_VPS_EGRESS_HOSTS)")
        if self._transport is not None:
            return self._transport(request.method, url, dict(headers), body)
        if proxy is not None:
            return egress_proxy.send(proxy, url, request.method, headers, body, timeout=self._timeout,
                                     max_bytes=MAX_RESPONSE, ssl_context=self._context(kind))
        if not is_local_host(split.hostname):
            if request.method not in ("GET", "POST"):
                raise ConnectorRefused(409, "egress_not_allowed",
                                       f"{request.method} goes only to a proxied, loopback or cluster endpoint")
            page = safe_request(url, method=request.method, body=body, headers=headers, timeout=self._timeout,
                                max_bytes=MAX_RESPONSE, resolver=self._resolver, connector=self._connector,
                                ssl_context=self._context(kind))
            return page.status, page.body
        if split.scheme == "https":
            conn: http.client.HTTPConnection = http.client.HTTPSConnection(
                split.hostname, split.port or 443, timeout=self._timeout, context=self._context(kind))
        else:
            conn = http.client.HTTPConnection(split.hostname, split.port or 80, timeout=self._timeout)
        target = (split.path or "/") + ("?" + split.query if split.query else "")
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


def _secret_forms(kind: str, token: str | None) -> list[str]:
    """Every form of the key an answer must not carry: itself, and for a <key>:<secret> pair each half (8 characters or
    more) and its Basic encoding."""
    if not token:
        return []
    forms = [token]
    if kind == "opnsense" and ":" in token:
        forms += [part for part in token.split(":", 1) if len(part) >= 8]
        forms.append(base64.b64encode(token.encode("utf-8")).decode("ascii"))
    return forms


__all__ = ["CATALOG", "OUTCOMES", "ConnectorExecutor", "ConnectorRefused", "catalog", "check_path", "read_actions",
           "write_actions"]
