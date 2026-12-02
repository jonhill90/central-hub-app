"""Read-only c1 (via SSH jumpbox wrapper) and GitHub (via gh CLI or REST API) calls.

All commands are built as argv lists and run with shell=False. Every argument
is validated against a strict allowlist regex before it leaves this process,
because ssh joins remote args into a single string for the remote shell.

GitHub backend (HUB_MCP_GITHUB_MODE): "gh" uses the gh CLI; "http" uses stdlib
HTTPS GETs against the GitHub REST API; unset/"auto" uses gh when it is on PATH,
otherwise http (e.g. the container image, which ships no gh). The optional http
token comes from HUB_MCP_GITHUB_TOKEN_FILE or GITHUB_TOKEN and is never echoed.

Nothing private is a default here (AGENTS.md rule 3): the jumpbox host, SSH key and
known_hosts file come only from HUB_MCP_JUMPBOX_HOST, HUB_MCP_SSH_KEY and
HUB_MCP_KNOWN_HOSTS, and the repo allowlist from HUB_MCP_GITHUB_REPOS
(comma-separated owner/name; default: the two public central-hub repos).
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import urllib.error
import urllib.parse
import urllib.request

ARG_RE = re.compile(r"^[a-zA-Z0-9._/-]{1,128}$")
TIMEOUT_SECONDS = 30

C1_VERBS = frozenset({"get", "describe", "top"})
C1_WRAPPER = "/usr/local/libexec/agent-box/c1-read.sh"
# Cluster-scoped kinds never get -n/-A.
CLUSTER_SCOPED = frozenset({
    "node", "nodes", "no",
    "namespace", "namespaces", "ns",
    "persistentvolume", "persistentvolumes", "pv",
    "storageclass", "storageclasses", "sc",
    "clusterrole", "clusterroles",
    "clusterrolebinding", "clusterrolebindings",
    "customresourcedefinition", "customresourcedefinitions", "crd", "crds",
    "priorityclass", "priorityclasses", "pc",
    "ingressclass", "ingressclasses",
    "apiservice", "apiservices",
})

DEFAULT_GITHUB_REPOS = "jonhill90/central-hub,jonhill90/central-hub-app"
REPO_RE = re.compile(r"^[A-Za-z0-9-]{1,39}/[A-Za-z0-9._-]{1,100}$")
GITHUB_KINDS = frozenset({"prs", "issues", "commits"})
GITHUB_STATES = {"prs": frozenset({"open", "closed", "merged", "all"}), "issues": frozenset({"open", "closed", "all"})}
GITHUB_LIMIT_MAX = 20
GITHUB_MODES = frozenset({"auto", "gh", "http"})
GITHUB_API_URL = "https://api.github.com"
GITHUB_PAGE_MAX = 100  # per_page used when results are filtered client-side
GITHUB_MAX_PAGES = 5  # hard cap on pages fetched per filtered call
GITHUB_RESPONSE_MAX_BYTES = 5 * 1024 * 1024
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def _check_arg(label: str, value: str) -> str:
    if not isinstance(value, str) or not ARG_RE.fullmatch(value):
        raise ValueError(f"{label} must match {ARG_RE.pattern}")
    if value.startswith("-"):
        raise ValueError(f"{label} must not start with '-'")
    return value


def _is_secret_resource(resource: str) -> bool:
    # Catches secret, secrets, Secrets, secrets/foo, secrets.v1, secret.v1.core ...
    head = re.split(r"[/.]", resource.lower(), maxsplit=1)[0]
    return head in ("secret", "secrets")


def github_repos() -> frozenset[str]:
    """The repo allowlist: HUB_MCP_GITHUB_REPOS, or the default when it is unset or empty."""
    raw = os.environ.get("HUB_MCP_GITHUB_REPOS", "").strip() or DEFAULT_GITHUB_REPOS
    repos = frozenset(r.strip() for r in raw.split(",") if r.strip())
    bad = [r for r in repos if not REPO_RE.fullmatch(r) or ".." in r]
    if bad:
        raise ValueError("HUB_MCP_GITHUB_REPOS must list owner/name entries only")
    return repos


def _require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise ValueError(f"c1_read jumpbox mode is not configured ({name} is not set)")
    return value


def _run(argv: list[str]) -> dict:
    try:
        proc = subprocess.run(argv, shell=False, capture_output=True, text=True, timeout=TIMEOUT_SECONDS, stdin=subprocess.DEVNULL)
    except subprocess.TimeoutExpired:
        return {"exit_code": None, "stdout": "", "stderr": f"timed out after {TIMEOUT_SECONDS}s"}
    except FileNotFoundError as exc:
        return {"exit_code": None, "stdout": "", "stderr": f"command not found: {exc.filename}"}
    return {"exit_code": proc.returncode, "stdout": proc.stdout, "stderr": proc.stderr}


def build_c1_argv(verb: str, resource: str, namespace: str | None = None, name: str | None = None) -> list[str]:
    _check_arg("verb", verb)
    if verb not in C1_VERBS:
        raise ValueError(f"verb must be one of {sorted(C1_VERBS)}")
    _check_arg("resource", resource)
    if _is_secret_resource(resource):
        raise ValueError("reading Kubernetes secrets is not allowed")
    if namespace is not None:
        _check_arg("namespace", namespace)
    if name is not None:
        _check_arg("name", name)

    host = _check_arg("HUB_MCP_JUMPBOX_HOST", _require_env("HUB_MCP_JUMPBOX_HOST"))
    key = os.path.expanduser(_require_env("HUB_MCP_SSH_KEY"))
    known_hosts = os.path.expanduser(_require_env("HUB_MCP_KNOWN_HOSTS"))

    argv = [
        "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5",
        "-i", key,
        "-o", f"UserKnownHostsFile={known_hosts}",
        "-o", "StrictHostKeyChecking=yes",
        f"admin@{host}",
        "sudo", "-n", "-u", "keys", C1_WRAPPER, verb, resource,
    ]
    if name is not None:
        argv.append(name)
    if resource.lower().split("/")[0] not in CLUSTER_SCOPED:
        if namespace is None or namespace == "all":
            if name is None:
                argv.append("-A")
        else:
            argv += ["-n", namespace]
    return argv


def c1_read(verb: str, resource: str, namespace: str | None = None, name: str | None = None) -> dict:
    argv = build_c1_argv(verb, resource, namespace, name)
    result = _run(argv)
    result["command"] = argv[argv.index(C1_WRAPPER):]
    return result


def _validate_github(repo: str, kind: str, state: str, limit: int) -> int:
    """Shared allowlist checks for both backends; returns the capped limit."""
    repos = github_repos()
    if repo not in repos:
        raise ValueError(f"repo must be one of {sorted(repos)}")
    if kind not in GITHUB_KINDS:
        raise ValueError(f"kind must be one of {sorted(GITHUB_KINDS)}")
    limit = max(1, min(int(limit), GITHUB_LIMIT_MAX))
    if kind != "commits" and state not in GITHUB_STATES[kind]:
        raise ValueError(f"state for {kind} must be one of {sorted(GITHUB_STATES[kind])}")
    return limit


def build_github_argv(repo: str, kind: str = "prs", state: str = "open", limit: int = 10) -> list[str]:
    limit = _validate_github(repo, kind, state, limit)
    if kind == "commits":
        return ["gh", "api", "--method", "GET", f"repos/{repo}/commits", "-f", f"per_page={limit}"]
    sub = "pr" if kind == "prs" else "issue"
    fields = "number,title,state,author,url,updatedAt"
    return ["gh", sub, "list", "--repo", repo, "--state", state, "--limit", str(limit), "--json", fields]


def _summarize_commit(c: dict) -> dict:
    commit = c.get("commit") or {}
    author = commit.get("author") or {}
    message = commit.get("message") or ""
    return {
        "sha": (c.get("sha") or "")[:12],
        "message": message.splitlines()[0] if message else "",
        "author": author.get("name", ""),
        "date": author.get("date", ""),
        "url": c.get("html_url", ""),
    }


def github_mode() -> str:
    mode = os.environ.get("HUB_MCP_GITHUB_MODE", "auto").strip().lower() or "auto"
    if mode not in GITHUB_MODES:
        raise ValueError(f"HUB_MCP_GITHUB_MODE must be one of {sorted(GITHUB_MODES)}")
    if mode == "auto":
        return "gh" if shutil.which("gh") else "http"
    return mode


def build_github_http_path(repo: str, kind: str = "prs", state: str = "open", limit: int = 10, page: int = 1) -> str:
    """Validate and return the REST path + query (relative to the API base URL)."""
    limit = _validate_github(repo, kind, state, limit)
    if kind == "commits":
        return f"/repos/{repo}/commits?" + urllib.parse.urlencode({"per_page": limit})
    endpoint = "pulls" if kind == "prs" else "issues"
    # "merged" has no REST state, and /issues also returns PRs: fetch full pages, filter, then trim.
    api_state = "closed" if state == "merged" else state
    per_page = GITHUB_PAGE_MAX if _github_filtered(kind, state) else limit
    query = {"state": api_state, "per_page": per_page}
    if page > 1:
        query["page"] = max(1, min(int(page), GITHUB_MAX_PAGES))
    return f"/repos/{repo}/{endpoint}?" + urllib.parse.urlencode(query)


def _github_filtered(kind: str, state: str) -> bool:
    return kind == "issues" or (kind == "prs" and state == "merged")


def _has_next_page(link_header: str | None) -> bool:
    # Only used as a "there is more" signal; the URL inside is never fetched, so
    # pagination can never leave the configured API base (no SSRF via Link).
    return any('rel="next"' in part for part in (link_header or "").split(","))


def _github_api_base() -> str:
    base = os.environ.get("HUB_MCP_GITHUB_API_URL", GITHUB_API_URL).rstrip("/")
    parsed = urllib.parse.urlparse(base)
    if not parsed.hostname or not (
        parsed.scheme == "https" or (parsed.scheme == "http" and parsed.hostname in LOOPBACK_HOSTS)
    ):
        raise ValueError("HUB_MCP_GITHUB_API_URL must be https:// (http only for loopback)")
    return base


def _github_token() -> str | None:
    token_file = os.environ.get("HUB_MCP_GITHUB_TOKEN_FILE", "").strip()
    if token_file:
        try:
            with open(token_file, encoding="utf-8") as fh:
                return fh.read().strip() or None
        except OSError:
            return None
    return os.environ.get("GITHUB_TOKEN", "").strip() or None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow 3xx: urlopen then raises HTTPError, which we report as a safe error."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_GITHUB_OPENER = urllib.request.build_opener(_NoRedirect())


def _github_http_get(path: str) -> dict:
    req = urllib.request.Request(
        _github_api_base() + path,
        headers={
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "hub-mcp",
        },
        method="GET",
    )
    token = _github_token()
    if token:
        # Redirects are never followed (_NoRedirect); unredirected header is belt-and-braces.
        req.add_unredirected_header("Authorization", f"Bearer {token}")
    try:
        with _GITHUB_OPENER.open(req, timeout=TIMEOUT_SECONDS) as resp:
            body = resp.read(GITHUB_RESPONSE_MAX_BYTES + 1)
            has_next = _has_next_page(resp.headers.get("Link"))
    except urllib.error.HTTPError as exc:
        return {"exit_code": exc.code, "stdout": "", "stderr": f"GitHub API returned HTTP {exc.code}"}
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return {"exit_code": None, "stdout": "", "stderr": f"GitHub API request failed: {type(exc).__name__}"}
    if len(body) > GITHUB_RESPONSE_MAX_BYTES:
        return {"exit_code": None, "stdout": "", "stderr": "GitHub API response too large"}
    try:
        data = json.loads(body)
    except json.JSONDecodeError:
        return {"exit_code": None, "stdout": "", "stderr": "GitHub API returned invalid JSON"}
    if not isinstance(data, list):
        return {"exit_code": None, "stdout": "", "stderr": "GitHub API returned an unexpected payload"}
    return {"exit_code": 0, "data": data, "has_next": has_next}


def _summarize_issue(item: dict) -> dict:
    # Same fields/shape as `gh pr|issue list --json number,title,state,author,url,updatedAt`.
    state = (item.get("state") or "").upper()
    if item.get("merged_at"):
        state = "MERGED"
    user = item.get("user") or {}
    return {
        "number": item.get("number"),
        "title": item.get("title", ""),
        "state": state,
        "author": {"login": user.get("login", "")},
        "url": item.get("html_url", ""),
        "updatedAt": item.get("updated_at", ""),
    }


def github_read_http(repo: str, kind: str = "prs", state: str = "open", limit: int = 10) -> dict:
    limit = _validate_github(repo, kind, state, limit)
    max_pages = GITHUB_MAX_PAGES if _github_filtered(kind, state) else 1
    data: list[dict] = []
    for page in range(1, max_pages + 1):
        result = _github_http_get(build_github_http_path(repo, kind, state, limit, page))
        if result["exit_code"] != 0:
            return result
        page_items = [i for i in result["data"] if isinstance(i, dict)]
        if kind == "issues":
            page_items = [i for i in page_items if "pull_request" not in i]
        if kind == "prs" and state == "merged":
            page_items = [i for i in page_items if i.get("merged_at")]
        data.extend(page_items)
        if len(data) >= limit or not result["data"] or not result["has_next"]:
            break
    if kind == "commits":
        items = [_summarize_commit(c) for c in data[:limit]]
    else:
        items = [_summarize_issue(i) for i in data[:limit]]
    return {"exit_code": 0, "repo": repo, "kind": kind, "items": items}


def github_read(repo: str, kind: str = "prs", state: str = "open", limit: int = 10) -> dict:
    _validate_github(repo, kind, state, limit)
    if github_mode() == "http":
        return github_read_http(repo, kind, state, limit)
    argv = build_github_argv(repo, kind, state, limit)
    result = _run(argv)
    if result["exit_code"] == 0:
        try:
            data = json.loads(result["stdout"] or "[]")
        except json.JSONDecodeError:
            return result
        if kind == "commits":
            data = [_summarize_commit(c) for c in data[:limit]]
        return {"exit_code": 0, "repo": repo, "kind": kind, "items": data}
    return result
