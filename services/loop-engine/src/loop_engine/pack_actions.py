"""Callable Integration Pack Action Adapters with Structured Audit Receipts (W54-S1a).

Provides safe, bounded, read-only callable action adapters for the 6 core packs:
``github``, ``docker``, ``kubernetes``, ``argocd``, ``obsidian-notebook``, and ``memory-providers``.

Designed to back ``POST /api/v1/packs/{pack_id}/actions/{action}`` and the ``hub-mcp``
``pack_action`` tool.

Security & Honesty Guarantees:
- Pure Python standard library only ($0 extra dependencies).
- Strict allowlist of ``(pack_id, action)`` adapters; unknown packs/actions fail closed (404).
- All built-in actions are read-only; mutating actions are refused unless explicitly allowlisted.
- Strict input validation (zero path traversal, zero control chars, strict slug/DNS/repo regexes).
- Strict ``shell=False`` on all CLI fallbacks with fixed binaries and validated arguments.
- Safe HTTP transport: disables env proxies, refuses HTTP redirects, rejects URL userinfo,
  enforces bounded timeout and 256 KiB response ceiling, never logs/returns auth headers.
- Honest status reporting (``ok``, ``not_configured``, ``offline``, ``auth_required``, ``error``):
  never fabricates live results when an upstream service or credential is missing/unreachable.
- Structured Audit Receipts with ``receipt_id``, ``audit_sha256``, ``params_keys`` (never raw
  values), wall-clock ``duration_ms``, and scrubbed output (via ``agy_adapter.scrub_text``).
"""

from __future__ import annotations

import collections
import datetime
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping

from .agy_adapter import scrub_text
from .connector_actions import check_path, scalar

DEFAULT_TIMEOUT_SECONDS = 3.0
MAX_TIMEOUT_SECONDS = 10.0
MAX_HTTP_BYTES = 262_144  # 256 KiB
DEFAULT_LIMIT = 10
MAX_LIMIT = 50
MAX_VAULT_SCAN = 5000
MAX_AUDIT_HISTORY = 200

CORE_ACTION_PACKS: tuple[str, ...] = (
    "github",
    "docker",
    "kubernetes",
    "argocd",
    "obsidian-notebook",
    "memory-providers",
)

_PACK_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
_ACTION_ID_RE = re.compile(r"^[a-z][a-z0-9_]{1,63}$")
_OWNER_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$")
_REPO_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,38}/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$")
_GIT_REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$")
_CONTAINER_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_NAMESPACE_RE = re.compile(r"^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$")
_ARGO_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,127}$")
_FTS_TOKEN_RE = re.compile(r"[A-Za-z0-9_.-]{1,64}")
_HEADING_RE = re.compile(r"^\s*#\s+(.+?)\s*$", re.MULTILINE)
_VAULT_SKIP_DIRS = frozenset({".git", ".obsidian", ".trash", "node_modules", "__pycache__", ".venv"})
_PRIVACY_EXCLUDED_SEGMENTS = ("profile", "jon")

_HOME_PATH_RE = re.compile(r"(?:/" + r"Users/[^/\s'\"]+|/home/[^/\s'\"]+|[A-Za-z]:\\Users\\[^\\\s'\"]+)")
_PRIVATE_DOMAIN_RE = re.compile(r"\b(?:[A-Za-z0-9-]+\.)+(?:internal|local|lan|home\.arpa)\b", re.I)


class PackActionError(Exception):
    """Base error for pack action validation, authorization, or lookup failures."""

    def __init__(self, status_code: int, code: str, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.code = code
        self.detail = detail

    def to_dict(self) -> dict[str, Any]:
        return {"error": self.detail, "code": self.code, "status_code": self.status_code}


class PackActionNotFound(PackActionError):
    """Raised when a pack or action is not in the allowlisted catalog (HTTP 404)."""

    def __init__(self, detail: str, *, code: str = "pack_action_not_found") -> None:
        super().__init__(404, code, detail)


class PackActionInvalidParams(PackActionError):
    """Raised when action parameters fail strict validation (HTTP 400)."""

    def __init__(self, detail: str, *, code: str = "invalid_params") -> None:
        super().__init__(400, code, detail)


class PackActionForbidden(PackActionError):
    """Raised when a mutating action is invoked without explicit write allowance (HTTP 403)."""

    def __init__(self, detail: str, *, code: str = "action_forbidden") -> None:
        super().__init__(403, code, detail)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ARG002
        raise urllib.error.HTTPError(req.full_url, code, "redirects disabled", headers, fp)


def _utc_now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


def _clean_text(text: Any, limit: int = 240) -> str:
    if text is None:
        return ""
    raw = " ".join(str(text).split())
    scrubbed = _HOME_PATH_RE.sub("[PATH_REDACTED]", scrub_text(raw))
    scrubbed = _PRIVATE_DOMAIN_RE.sub("[HOST_REDACTED]", scrubbed)
    return scrubbed[:limit]


def _default_http_get(
    url: str,
    timeout: float,
    headers: dict[str, str] | None = None,
) -> tuple[int | None, Any, str]:
    """Bounded pure-stdlib HTTP GET that disables proxies and refuses redirects."""
    parsed = urllib.parse.urlsplit(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        return None, None, "invalid_url"
    bounded_timeout = min(max(float(timeout), 0.1), MAX_TIMEOUT_SECONDS)
    req_headers = {"Accept": "application/json", "User-Agent": "central-hub-pack-actions/1"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers, method="GET")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirectHandler())
    try:
        with opener.open(req, timeout=bounded_timeout) as resp:
            raw = resp.read(MAX_HTTP_BYTES + 1)
            if len(raw) > MAX_HTTP_BYTES:
                return resp.status, None, "response_too_large"
            text = raw.decode("utf-8", errors="replace")
            try:
                return resp.status, json.loads(text), ""
            except ValueError:
                return resp.status, text, ""
    except urllib.error.HTTPError as exc:
        return exc.code, None, f"http_{exc.code}"
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        return None, None, type(exc).__name__


def _default_run_cmd(argv: list[str], timeout: float) -> tuple[int | None, str, str]:
    bounded_timeout = min(max(float(timeout), 0.1), MAX_TIMEOUT_SECONDS)
    try:
        proc = subprocess.run(
            argv,
            shell=False,
            capture_output=True,
            text=True,
            timeout=bounded_timeout,
            check=False,
        )
        return proc.returncode, proc.stdout or "", proc.stderr or ""
    except subprocess.TimeoutExpired:
        return None, "", "timeout"
    except OSError as exc:
        return None, "", type(exc).__name__


def _validate_params_keys(params: Any, allowed: tuple[str, ...]) -> dict[str, Any]:
    if params is None:
        return {}
    if not isinstance(params, dict):
        raise PackActionInvalidParams("params must be a JSON object")
    unknown = sorted(str(k) for k in params if k not in allowed)
    if unknown:
        raise PackActionInvalidParams("unknown param(s): " + ", ".join(unknown[:5]))
    return dict(params)


def _param_limit(params: Mapping[str, Any], *, default: int = DEFAULT_LIMIT, maximum: int = MAX_LIMIT) -> int:
    val = params.get("limit", default)
    if isinstance(val, bool) or not isinstance(val, int) or not 1 <= val <= maximum:
        raise PackActionInvalidParams(f"limit must be an integer from 1 to {maximum}")
    return val


def _param_bool(params: Mapping[str, Any], key: str, *, default: bool = False) -> bool:
    if key not in params:
        return default
    val = params[key]
    if not isinstance(val, bool):
        raise PackActionInvalidParams(f"{key} must be a boolean")
    return val


def _param_regex(
    params: Mapping[str, Any],
    key: str,
    pattern: re.Pattern[str],
    *,
    required: bool = True,
    default: str | None = None,
    hint: str = "",
) -> str | None:
    if key not in params or params[key] is None:
        if required and default is None:
            raise PackActionInvalidParams(f"{key} is required")
        return default
    val = params[key]
    if not isinstance(val, str) or not pattern.fullmatch(val) or ".." in val:
        detail = hint or f"{key} has an invalid format"
        raise PackActionInvalidParams(detail)
    return val


def _http_outcome(
    status_code: int | None,
    err: str,
    *,
    label: str,
) -> tuple[str, bool, bool, str, str]:
    if status_code in (401, 403):
        return "auth_required", False, True, f"{label} requires valid authentication (HTTP {status_code})", f"http_{status_code}"
    if status_code is None:
        return "offline", False, False, f"{label} unreachable ({_clean_text(err, 80)})", _clean_text(err, 80) or "unreachable"
    return "error", False, True, f"{label} returned HTTP {status_code}", _clean_text(err, 80) or f"http_{status_code}"


@dataclass(frozen=True)
class ActionOutcome:
    """Internal result returned by a pack action handler before audit receipt wrapping."""

    status: str  # "ok" | "not_configured" | "offline" | "auth_required" | "error"
    ok: bool
    measured: bool
    summary: str
    data: dict[str, Any]
    error: str | None = None


@dataclass(frozen=True)
class PackActionSpec:
    """Metadata and handler for one allowlisted pack action."""

    pack_id: str
    action: str
    summary: str
    read_only: bool
    params: tuple[str, ...]
    required_params: tuple[str, ...]
    handler: Callable[["PackActionExecutor", Mapping[str, Any]], ActionOutcome]

    def to_catalog_entry(self) -> dict[str, Any]:
        return {
            "pack_id": self.pack_id,
            "action": self.action,
            "summary": self.summary,
            "read_only": self.read_only,
            "params": list(self.params),
            "required_params": list(self.required_params),
        }


# ---------------------------------------------------------------------------
# 1. GitHub Pack Actions
# ---------------------------------------------------------------------------


def _github_headers(ex: PackActionExecutor) -> dict[str, str]:
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    token = (ex.env_get("GITHUB_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _github_list_repos(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("owner", "limit"))
    owner = _param_regex(params, "owner", _OWNER_RE, required=False, hint="owner must be a valid GitHub username/org")
    limit = _param_limit(params)
    token = (ex.env_get("GITHUB_TOKEN") or "").strip()

    if token or owner:
        base = ex.github_api_base.rstrip("/")
        path = f"/users/{urllib.parse.quote(owner, safe='')}/repos" if owner else "/user/repos"
        url = f"{base}{path}?per_page={limit}&sort=updated"
        code, body, err = ex.http_get(url, ex.timeout, _github_headers(ex))
        if code == 200 and isinstance(body, list):
            repos = [
                {
                    "full_name": _clean_text(r.get("full_name"), 140),
                    "private": bool(r.get("private", False)),
                    "default_branch": _clean_text(r.get("default_branch"), 64),
                    "updated_at": _clean_text(r.get("updated_at"), 64),
                    "open_issues_count": int(r.get("open_issues_count", 0)) if isinstance(r.get("open_issues_count"), int) else 0,
                }
                for r in body[:limit]
                if isinstance(r, dict)
            ]
            return ActionOutcome("ok", True, True, f"Listed {len(repos)} GitHub repositories", {"repos": repos, "count": len(repos), "source": "github_api"})
        status, ok, measured, summary, error = _http_outcome(code, err, label="GitHub API")
        return ActionOutcome(status, ok, measured, summary, {"repos": [], "count": 0}, error=error)

    gh_bin = ex.which("gh")
    if not gh_bin:
        return ActionOutcome("not_configured", False, False, "GITHUB_TOKEN is unset and gh CLI is not installed", {"repos": [], "count": 0}, error="not_configured")
    rc, out, err = ex.run_cmd([gh_bin, "repo", "list", "--limit", str(limit), "--json", "nameWithOwner,isPrivate,updatedAt"], ex.timeout)
    if rc == 0:
        try:
            parsed = json.loads(out)
        except ValueError:
            parsed = []
        repos = [
            {
                "full_name": _clean_text(r.get("nameWithOwner"), 140),
                "private": bool(r.get("isPrivate", False)),
                "updated_at": _clean_text(r.get("updatedAt"), 64),
            }
            for r in (parsed if isinstance(parsed, list) else [])[:limit]
            if isinstance(r, dict)
        ]
        return ActionOutcome("ok", True, True, f"Listed {len(repos)} GitHub repositories via gh CLI", {"repos": repos, "count": len(repos), "source": "gh_cli"})
    return ActionOutcome("auth_required" if "auth" in err.lower() else "error", False, True, "gh repo list failed", {"repos": [], "count": 0}, error=_clean_text(err, 120) or f"exit_{rc}")


def _github_list_pull_requests(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("repo", "state", "limit"))
    repo = _param_regex(params, "repo", _REPO_RE, required=True, hint="repo must be 'owner/name'")
    state = params.get("state", "open")
    if state not in ("open", "closed", "all"):
        raise PackActionInvalidParams("state must be one of: open, closed, all")
    limit = _param_limit(params)
    assert repo is not None
    owner, name = repo.split("/", 1)
    token = (ex.env_get("GITHUB_TOKEN") or "").strip()

    if token or ex.github_api_base != "https://api.github.com":
        base = ex.github_api_base.rstrip("/")
        url = f"{base}/repos/{urllib.parse.quote(owner, safe='')}/{urllib.parse.quote(name, safe='')}/pulls?state={state}&per_page={limit}"
        code, body, err = ex.http_get(url, ex.timeout, _github_headers(ex))
        if code == 200 and isinstance(body, list):
            prs = [
                {
                    "number": int(pr["number"]) if isinstance(pr.get("number"), int) else None,
                    "title": _clean_text(pr.get("title"), 160),
                    "state": _clean_text(pr.get("state"), 32),
                    "draft": bool(pr.get("draft", False)),
                    "author": _clean_text((pr.get("user") or {}).get("login") if isinstance(pr.get("user"), dict) else None, 64),
                    "head_ref": _clean_text((pr.get("head") or {}).get("ref") if isinstance(pr.get("head"), dict) else None, 120),
                    "updated_at": _clean_text(pr.get("updated_at"), 64),
                }
                for pr in body[:limit]
                if isinstance(pr, dict)
            ]
            return ActionOutcome("ok", True, True, f"Listed {len(prs)} pull requests for {repo}", {"repo": repo, "state": state, "pull_requests": prs, "count": len(prs), "source": "github_api"})
        status, ok, measured, summary, error = _http_outcome(code, err, label="GitHub API")
        return ActionOutcome(status, ok, measured, summary, {"repo": repo, "pull_requests": [], "count": 0}, error=error)

    gh_bin = ex.which("gh")
    if not gh_bin:
        return ActionOutcome("not_configured", False, False, "GITHUB_TOKEN is unset and gh CLI is not installed", {"repo": repo, "pull_requests": [], "count": 0}, error="not_configured")
    rc, out, err = ex.run_cmd(
        [gh_bin, "pr", "list", "--repo", repo, "--state", state, "--limit", str(limit), "--json", "number,title,state,isDraft,updatedAt"],
        ex.timeout,
    )
    if rc == 0:
        try:
            parsed = json.loads(out)
        except ValueError:
            parsed = []
        prs = [
            {
                "number": int(pr["number"]) if isinstance(pr.get("number"), int) else None,
                "title": _clean_text(pr.get("title"), 160),
                "state": _clean_text(pr.get("state"), 32),
                "draft": bool(pr.get("isDraft", False)),
                "updated_at": _clean_text(pr.get("updatedAt"), 64),
            }
            for pr in (parsed if isinstance(parsed, list) else [])[:limit]
            if isinstance(pr, dict)
        ]
        return ActionOutcome("ok", True, True, f"Listed {len(prs)} pull requests for {repo} via gh CLI", {"repo": repo, "state": state, "pull_requests": prs, "count": len(prs), "source": "gh_cli"})
    return ActionOutcome("error", False, True, f"gh pr list failed for {repo}", {"repo": repo, "pull_requests": [], "count": 0}, error=_clean_text(err, 120) or f"exit_{rc}")


def _github_get_ci_status(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("repo", "ref", "limit"))
    repo = _param_regex(params, "repo", _REPO_RE, required=True, hint="repo must be 'owner/name'")
    ref = _param_regex(params, "ref", _GIT_REF_RE, required=False, default="main", hint="ref must be a valid git ref")
    limit = _param_limit(params)
    assert repo is not None and ref is not None
    owner, name = repo.split("/", 1)
    token = (ex.env_get("GITHUB_TOKEN") or "").strip()

    if token or ex.github_api_base != "https://api.github.com":
        base = ex.github_api_base.rstrip("/")
        url = (
            f"{base}/repos/{urllib.parse.quote(owner, safe='')}/{urllib.parse.quote(name, safe='')}"
            f"/commits/{urllib.parse.quote(ref, safe='')}/check-runs?per_page={limit}"
        )
        code, body, err = ex.http_get(url, ex.timeout, _github_headers(ex))
        if code == 200 and isinstance(body, dict):
            raw_runs = body.get("check_runs") if isinstance(body.get("check_runs"), list) else []
            checks = [
                {
                    "name": _clean_text(c.get("name"), 120),
                    "status": _clean_text(c.get("status"), 32),
                    "conclusion": _clean_text(c.get("conclusion"), 32) if c.get("conclusion") is not None else None,
                    "completed_at": _clean_text(c.get("completed_at"), 64) if c.get("completed_at") else None,
                }
                for c in raw_runs[:limit]
                if isinstance(c, dict)
            ]
            return ActionOutcome(
                "ok",
                True,
                True,
                f"Read {len(checks)} CI check runs for {repo}@{ref}",
                {"repo": repo, "ref": ref, "total_count": int(body.get("total_count", len(checks))), "check_runs": checks, "source": "github_api"},
            )
        status, ok, measured, summary, error = _http_outcome(code, err, label="GitHub CI API")
        return ActionOutcome(status, ok, measured, summary, {"repo": repo, "ref": ref, "check_runs": []}, error=error)

    return ActionOutcome("not_configured", False, False, "GITHUB_TOKEN is unset for GitHub CI check-runs query", {"repo": repo, "ref": ref, "check_runs": []}, error="not_configured")


# ---------------------------------------------------------------------------
# 2. Docker Pack Actions
# ---------------------------------------------------------------------------


def _docker_http_base(ex: PackActionExecutor) -> str | None:
    raw = (ex.env_get("DOCKER_HOST") or "").strip()
    if raw.startswith(("http://", "https://")):
        return raw.rstrip("/")
    return None


def _docker_list_containers(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("all", "limit"))
    include_all = _param_bool(params, "all", default=True)
    limit = _param_limit(params)
    base = _docker_http_base(ex)

    if base:
        url = f"{base}/containers/json?all={'1' if include_all else '0'}"
        code, body, err = ex.http_get(url, ex.timeout, None)
        if code == 200 and isinstance(body, list):
            containers = [
                {
                    "id": _clean_text(str(c.get("Id", ""))[:12], 12),
                    "names": [_clean_text(str(n).lstrip("/"), 80) for n in (c.get("Names") or []) if isinstance(n, str)][:4],
                    "image": _clean_text(c.get("Image"), 120),
                    "state": _clean_text(c.get("State"), 32),
                    "status": _clean_text(c.get("Status"), 80),
                }
                for c in body[:limit]
                if isinstance(c, dict)
            ]
            return ActionOutcome("ok", True, True, f"Listed {len(containers)} Docker containers", {"containers": containers, "count": len(containers), "source": "docker_api"})
        status, ok, measured, summary, error = _http_outcome(code, err, label="Docker API")
        return ActionOutcome(status, ok, measured, summary, {"containers": [], "count": 0}, error=error)

    docker_bin = ex.which("docker")
    if not docker_bin:
        return ActionOutcome("not_configured", False, False, "DOCKER_HOST HTTP URL unset and docker CLI not installed", {"containers": [], "count": 0}, error="not_configured")
    argv = [docker_bin, "ps", "--no-trunc=false", "--format", "{{json .}}"]
    if include_all:
        argv.insert(2, "-a")
    rc, out, err = ex.run_cmd(argv, ex.timeout)
    if rc == 0:
        containers: list[dict[str, Any]] = []
        for line in out.splitlines():
            if len(containers) >= limit:
                break
            line = line.strip()
            if not line:
                continue
            try:
                c = json.loads(line)
            except ValueError:
                continue
            if isinstance(c, dict):
                containers.append({
                    "id": _clean_text(c.get("ID"), 16),
                    "names": [_clean_text(c.get("Names"), 80)] if c.get("Names") else [],
                    "image": _clean_text(c.get("Image"), 120),
                    "state": _clean_text(c.get("State"), 32),
                    "status": _clean_text(c.get("Status"), 80),
                })
        return ActionOutcome("ok", True, True, f"Listed {len(containers)} Docker containers via CLI", {"containers": containers, "count": len(containers), "source": "docker_cli"})
    return ActionOutcome("offline", False, False, "Docker daemon unavailable", {"containers": [], "count": 0}, error=_clean_text(err, 120) or f"exit_{rc}")


def _shape_docker_inspect(raw: Mapping[str, Any]) -> dict[str, Any]:
    """Extract only safe non-secret metadata from a Docker container inspect payload."""
    state = raw.get("State") if isinstance(raw.get("State"), dict) else {}
    config = raw.get("Config") if isinstance(raw.get("Config"), dict) else {}
    health = state.get("Health") if isinstance(state.get("Health"), dict) else {}
    # Intentionally NEVER copies Config.Env or HostConfig mounts/secrets!
    return {
        "id": _clean_text(str(raw.get("Id", ""))[:12], 12),
        "name": _clean_text(str(raw.get("Name", "")).lstrip("/"), 120),
        "image": _clean_text(config.get("Image") or raw.get("Image"), 140),
        "created": _clean_text(raw.get("Created"), 64),
        "state": _clean_text(state.get("Status"), 32),
        "running": bool(state.get("Running", False)),
        "health": _clean_text(health.get("Status"), 32) if health.get("Status") else None,
        "restart_count": int(raw.get("RestartCount", 0)) if isinstance(raw.get("RestartCount"), int) else 0,
    }


def _docker_inspect_container(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("container_id",))
    cid = _param_regex(params, "container_id", _CONTAINER_ID_RE, required=True, hint="container_id must match ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
    assert cid is not None
    base = _docker_http_base(ex)

    if base:
        url = f"{base}/containers/{urllib.parse.quote(cid, safe='')}/json"
        code, body, err = ex.http_get(url, ex.timeout, None)
        if code == 200 and isinstance(body, dict):
            shaped = _shape_docker_inspect(body)
            return ActionOutcome("ok", True, True, f"Inspected container {shaped['name'] or cid}", {"container": shaped, "source": "docker_api"})
        status, ok, measured, summary, error = _http_outcome(code, err, label="Docker inspect API")
        return ActionOutcome(status, ok, measured, summary, {"container": None}, error=error)

    docker_bin = ex.which("docker")
    if not docker_bin:
        return ActionOutcome("not_configured", False, False, "DOCKER_HOST HTTP URL unset and docker CLI not installed", {"container": None}, error="not_configured")
    rc, out, err = ex.run_cmd([docker_bin, "inspect", "--type=container", cid], ex.timeout)
    if rc == 0:
        try:
            parsed = json.loads(out)
        except ValueError:
            parsed = []
        if isinstance(parsed, list) and parsed and isinstance(parsed[0], dict):
            shaped = _shape_docker_inspect(parsed[0])
            return ActionOutcome("ok", True, True, f"Inspected container {shaped['name'] or cid} via CLI", {"container": shaped, "source": "docker_cli"})
    return ActionOutcome("error", False, True, f"docker inspect failed for {cid}", {"container": None}, error=_clean_text(err, 120) or f"exit_{rc}")


def _docker_engine_info(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    _validate_params_keys(raw_params, ())
    base = _docker_http_base(ex)

    def _shape_info(raw: Mapping[str, Any], source: str) -> ActionOutcome:
        info = {
            "server_version": _clean_text(raw.get("ServerVersion"), 64),
            "operating_system": _clean_text(raw.get("OperatingSystem"), 80),
            "containers": scalar(raw.get("Containers")),
            "containers_running": scalar(raw.get("ContainersRunning")),
            "containers_stopped": scalar(raw.get("ContainersStopped")),
            "images": scalar(raw.get("Images")),
            "ncpu": scalar(raw.get("NCPU")),
            "mem_total": scalar(raw.get("MemTotal")),
            "source": source,
        }
        return ActionOutcome("ok", True, True, f"Docker Engine {info['server_version'] or 'ready'}", info)

    if base:
        code, body, err = ex.http_get(f"{base}/info", ex.timeout, None)
        if code == 200 and isinstance(body, dict):
            return _shape_info(body, "docker_api")
        status, ok, measured, summary, error = _http_outcome(code, err, label="Docker Engine API")
        return ActionOutcome(status, ok, measured, summary, {}, error=error)

    docker_bin = ex.which("docker")
    if not docker_bin:
        return ActionOutcome("not_configured", False, False, "DOCKER_HOST HTTP URL unset and docker CLI not installed", {}, error="not_configured")
    rc, out, err = ex.run_cmd([docker_bin, "info", "--format", "{{json .}}"], ex.timeout)
    if rc == 0:
        try:
            parsed = json.loads(out)
        except ValueError:
            parsed = None
        if isinstance(parsed, dict):
            return _shape_info(parsed, "docker_cli")
    return ActionOutcome("offline", False, False, "Docker Engine unreachable", {}, error=_clean_text(err, 120) or f"exit_{rc}")


# ---------------------------------------------------------------------------
# 3. Kubernetes Pack Actions
# ---------------------------------------------------------------------------


def _k8s_headers(ex: PackActionExecutor) -> dict[str, str]:
    headers = {"Accept": "application/json"}
    token = (ex.env_get("KUBE_API_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _shape_k8s_nodes(raw: Mapping[str, Any], limit: int) -> list[dict[str, Any]]:
    items = raw.get("items") if isinstance(raw.get("items"), list) else []
    nodes: list[dict[str, Any]] = []
    for item in items[:limit]:
        if not isinstance(item, dict):
            continue
        meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        status = item.get("status") if isinstance(item.get("status"), dict) else {}
        node_info = status.get("nodeInfo") if isinstance(status.get("nodeInfo"), dict) else {}
        conditions = status.get("conditions") if isinstance(status.get("conditions"), list) else []
        ready = None
        for cond in conditions:
            if isinstance(cond, dict) and cond.get("type") == "Ready":
                ready = cond.get("status") == "True"
                break
        nodes.append({
            "name": _clean_text(meta.get("name"), 120),
            "ready": ready,
            "kubelet_version": _clean_text(node_info.get("kubeletVersion"), 64),
            "os_image": _clean_text(node_info.get("osImage"), 80),
            "architecture": _clean_text(node_info.get("architecture"), 32),
        })
    return nodes


def _k8s_nodes(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("limit",))
    limit = _param_limit(params)
    api_url = (ex.env_get("KUBERNETES_API_URL") or "").strip().rstrip("/")

    if api_url:
        code, body, err = ex.http_get(f"{api_url}/api/v1/nodes", ex.timeout, _k8s_headers(ex))
        if code == 200 and isinstance(body, dict):
            nodes = _shape_k8s_nodes(body, limit)
            return ActionOutcome("ok", True, True, f"Listed {len(nodes)} Kubernetes nodes", {"nodes": nodes, "count": len(nodes), "source": "k8s_api"})
        status, ok, measured, summary, error = _http_outcome(code, err, label="Kubernetes API")
        return ActionOutcome(status, ok, measured, summary, {"nodes": [], "count": 0}, error=error)

    kubectl_bin = ex.which("kubectl")
    if not kubectl_bin:
        return ActionOutcome("not_configured", False, False, "KUBERNETES_API_URL unset and kubectl not installed", {"nodes": [], "count": 0}, error="not_configured")
    rc, out, err = ex.run_cmd([kubectl_bin, "get", "nodes", "-o", "json"], ex.timeout)
    if rc == 0:
        try:
            parsed = json.loads(out)
        except ValueError:
            parsed = None
        if isinstance(parsed, dict):
            nodes = _shape_k8s_nodes(parsed, limit)
            return ActionOutcome("ok", True, True, f"Listed {len(nodes)} Kubernetes nodes via kubectl", {"nodes": nodes, "count": len(nodes), "source": "kubectl"})
    return ActionOutcome("offline", False, False, "Kubernetes cluster unreachable", {"nodes": [], "count": 0}, error=_clean_text(err, 120) or f"exit_{rc}")


def _shape_k8s_pods(raw: Mapping[str, Any], limit: int) -> list[dict[str, Any]]:
    items = raw.get("items") if isinstance(raw.get("items"), list) else []
    pods: list[dict[str, Any]] = []
    for item in items[:limit]:
        if not isinstance(item, dict):
            continue
        meta = item.get("metadata") if isinstance(item.get("metadata"), dict) else {}
        status = item.get("status") if isinstance(item.get("status"), dict) else {}
        spec = item.get("spec") if isinstance(item.get("spec"), dict) else {}
        cstats = status.get("containerStatuses") if isinstance(status.get("containerStatuses"), list) else []
        ready_count = sum(1 for cs in cstats if isinstance(cs, dict) and cs.get("ready") is True)
        restarts = sum(int(cs.get("restartCount", 0)) for cs in cstats if isinstance(cs, dict) and isinstance(cs.get("restartCount"), int))
        # Intentionally NEVER copies spec.containers[].env, volumes, or metadata.annotations!
        pods.append({
            "name": _clean_text(meta.get("name"), 128),
            "namespace": _clean_text(meta.get("namespace"), 64),
            "phase": _clean_text(status.get("phase"), 32),
            "ready_containers": ready_count,
            "total_containers": len(cstats),
            "restarts": restarts,
            "node_name": _clean_text(spec.get("nodeName"), 80) if spec.get("nodeName") else None,
        })
    return pods


def _k8s_workloads(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("namespace", "limit"))
    namespace = _param_regex(params, "namespace", _NAMESPACE_RE, required=False, default="default", hint="namespace must be a valid DNS-1123 label")
    limit = _param_limit(params)
    assert namespace is not None
    api_url = (ex.env_get("KUBERNETES_API_URL") or "").strip().rstrip("/")

    if api_url:
        url = f"{api_url}/api/v1/namespaces/{urllib.parse.quote(namespace, safe='')}/pods"
        code, body, err = ex.http_get(url, ex.timeout, _k8s_headers(ex))
        if code == 200 and isinstance(body, dict):
            pods = _shape_k8s_pods(body, limit)
            return ActionOutcome("ok", True, True, f"Listed {len(pods)} workloads in namespace '{namespace}'", {"namespace": namespace, "workloads": pods, "count": len(pods), "source": "k8s_api"})
        status, ok, measured, summary, error = _http_outcome(code, err, label="Kubernetes API")
        return ActionOutcome(status, ok, measured, summary, {"namespace": namespace, "workloads": [], "count": 0}, error=error)

    kubectl_bin = ex.which("kubectl")
    if not kubectl_bin:
        return ActionOutcome("not_configured", False, False, "KUBERNETES_API_URL unset and kubectl not installed", {"namespace": namespace, "workloads": [], "count": 0}, error="not_configured")
    rc, out, err = ex.run_cmd([kubectl_bin, "get", "pods", "-n", namespace, "-o", "json"], ex.timeout)
    if rc == 0:
        try:
            parsed = json.loads(out)
        except ValueError:
            parsed = None
        if isinstance(parsed, dict):
            pods = _shape_k8s_pods(parsed, limit)
            return ActionOutcome("ok", True, True, f"Listed {len(pods)} workloads in '{namespace}' via kubectl", {"namespace": namespace, "workloads": pods, "count": len(pods), "source": "kubectl"})
    return ActionOutcome("offline", False, False, f"Unable to query workloads in '{namespace}'", {"namespace": namespace, "workloads": [], "count": 0}, error=_clean_text(err, 120) or f"exit_{rc}")


# ---------------------------------------------------------------------------
# 4. Argo CD Pack Actions
# ---------------------------------------------------------------------------


def _argocd_headers(ex: PackActionExecutor) -> dict[str, str]:
    headers = {"Accept": "application/json"}
    token = (ex.env_get("ARGOCD_AUTH_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _shape_argocd_app(raw: Mapping[str, Any]) -> dict[str, Any]:
    meta = raw.get("metadata") if isinstance(raw.get("metadata"), dict) else {}
    spec = raw.get("spec") if isinstance(raw.get("spec"), dict) else {}
    source = spec.get("source") if isinstance(spec.get("source"), dict) else {}
    status = raw.get("status") if isinstance(raw.get("status"), dict) else {}
    sync = status.get("sync") if isinstance(status.get("sync"), dict) else {}
    health = status.get("health") if isinstance(status.get("health"), dict) else {}
    return {
        "name": _clean_text(meta.get("name"), 128),
        "namespace": _clean_text(meta.get("namespace"), 64),
        "project": _clean_text(spec.get("project"), 64),
        "sync_status": _clean_text(sync.get("status"), 32),
        "health_status": _clean_text(health.get("status"), 32),
        "target_revision": _clean_text(source.get("targetRevision"), 80),
        "path": _clean_text(source.get("path"), 120),
    }


def _argocd_health(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    _validate_params_keys(raw_params, ())
    base = (ex.env_get("ARGOCD_URL") or "").strip().rstrip("/")
    if not base:
        return ActionOutcome("not_configured", False, False, "ARGOCD_URL is not configured", {}, error="not_configured")
    code, body, err = ex.http_get(f"{base}/healthz", ex.timeout, _argocd_headers(ex))
    if code == 200:
        return ActionOutcome("ok", True, True, "Argo CD /healthz responded HTTP 200", {"http_status": code, "body": _clean_text(body, 120)})
    status, ok, measured, summary, error = _http_outcome(code, err, label="Argo CD")
    return ActionOutcome(status, ok, measured, summary, {"http_status": code}, error=error)


def _argocd_list_applications(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("project", "limit"))
    project = _param_regex(params, "project", _ARGO_NAME_RE, required=False, hint="project must be a valid Argo CD project name")
    limit = _param_limit(params)
    base = (ex.env_get("ARGOCD_URL") or "").strip().rstrip("/")
    if not base:
        return ActionOutcome("not_configured", False, False, "ARGOCD_URL is not configured", {"applications": [], "count": 0}, error="not_configured")
    query = f"?projects={urllib.parse.quote(project, safe='')}" if project else ""
    code, body, err = ex.http_get(f"{base}/api/v1/applications{query}", ex.timeout, _argocd_headers(ex))
    if code == 200 and isinstance(body, dict):
        items = body.get("items") if isinstance(body.get("items"), list) else []
        apps = [_shape_argocd_app(a) for a in items[:limit] if isinstance(a, dict)]
        return ActionOutcome("ok", True, True, f"Listed {len(apps)} Argo CD applications", {"applications": apps, "count": len(apps)})
    status, ok, measured, summary, error = _http_outcome(code, err, label="Argo CD API")
    return ActionOutcome(status, ok, measured, summary, {"applications": [], "count": 0}, error=error)


def _argocd_get_application_status(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("name",))
    app_name = _param_regex(params, "name", _ARGO_NAME_RE, required=True, hint="name must match ^[a-z0-9][a-z0-9._-]{0,127}$")
    assert app_name is not None
    base = (ex.env_get("ARGOCD_URL") or "").strip().rstrip("/")
    if not base:
        return ActionOutcome("not_configured", False, False, "ARGOCD_URL is not configured", {"application": None}, error="not_configured")
    code, body, err = ex.http_get(f"{base}/api/v1/applications/{urllib.parse.quote(app_name, safe='')}", ex.timeout, _argocd_headers(ex))
    if code == 200 and isinstance(body, dict):
        shaped = _shape_argocd_app(body)
        return ActionOutcome("ok", True, True, f"Argo CD app '{app_name}': sync={shaped['sync_status']}, health={shaped['health_status']}", {"application": shaped})
    status, ok, measured, summary, error = _http_outcome(code, err, label=f"Argo CD app '{app_name}'")
    return ActionOutcome(status, ok, measured, summary, {"application": None}, error=error)


# ---------------------------------------------------------------------------
# 5. Obsidian Notebook Pack Actions
# ---------------------------------------------------------------------------


def _resolve_vault_root(ex: PackActionExecutor) -> Path | None:
    if ex.vault_root is not None:
        return Path(ex.vault_root)
    for var in ("OBSIDIAN_VAULT_PATH", "OBSIDIAN_NOTEBOOK_DIR"):
        raw = (ex.env_get(var) or "").strip()
        if raw:
            return Path(raw)
    return None


def _is_privacy_excluded(rel_parts: tuple[str, ...]) -> bool:
    lowered = tuple(p.lower() for p in rel_parts)
    for i in range(len(lowered) - 1):
        if lowered[i : i + 2] == _PRIVACY_EXCLUDED_SEGMENTS:
            return True
    if any(p in (".env", "secrets.env") or p.startswith(".env.") for p in lowered):
        return True
    return False


def _iter_vault_markdown(root: Path, base_dir: Path, max_files: int = MAX_VAULT_SCAN) -> tuple[list[Path], int, bool]:
    files: list[Path] = []
    folders = 0
    truncated = False
    root_resolved = root.resolve()
    for dirpath, dirnames, filenames in os.walk(base_dir):
        current = Path(dirpath).resolve()
        try:
            rel_dir = current.relative_to(root_resolved)
        except ValueError:
            dirnames[:] = []
            continue
        if _is_privacy_excluded(rel_dir.parts):
            dirnames[:] = []
            continue
        dirnames[:] = sorted(
            d for d in dirnames
            if d not in _VAULT_SKIP_DIRS and not d.startswith(".") and not _is_privacy_excluded(rel_dir.parts + (d,))
        )
        folders += len(dirnames)
        for fname in sorted(filenames):
            if not fname.lower().endswith(".md"):
                continue
            fpath = Path(dirpath) / fname
            try:
                resolved = fpath.resolve()
                rel = resolved.relative_to(root_resolved)
            except (OSError, ValueError):
                continue
            if _is_privacy_excluded(rel.parts):
                continue
            files.append(resolved)
            if len(files) >= max_files:
                truncated = True
                return files, folders, truncated
    return files, folders, truncated


def _obsidian_notebook_stats(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    _validate_params_keys(raw_params, ())
    vault = _resolve_vault_root(ex)
    if vault is None:
        return ActionOutcome("not_configured", False, False, "OBSIDIAN_VAULT_PATH is not configured", {"note_count": 0, "folder_count": 0}, error="not_configured")
    if not vault.is_dir():
        return ActionOutcome("offline", False, False, "Configured Obsidian vault directory does not exist", {"note_count": 0, "folder_count": 0}, error="vault_missing")
    files, folders, truncated = _iter_vault_markdown(vault, vault)
    total_bytes = 0
    for f in files:
        try:
            total_bytes += f.stat().st_size
        except OSError:
            continue
    return ActionOutcome(
        "ok",
        True,
        True,
        f"Scanned {len(files)} Markdown notes across {folders} folders",
        {"note_count": len(files), "folder_count": folders, "total_bytes": total_bytes, "truncated": truncated},
    )


def _obsidian_notebook_recent(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("subdir", "limit"))
    limit = _param_limit(params)
    subdir_raw = params.get("subdir", "")
    try:
        subdir_segments = check_path(subdir_raw, "subdir", folder=True)
    except Exception as exc:  # noqa: BLE001
        raise PackActionInvalidParams(str(exc)) from None

    vault = _resolve_vault_root(ex)
    if vault is None:
        return ActionOutcome("not_configured", False, False, "OBSIDIAN_VAULT_PATH is not configured", {"notes": [], "count": 0}, error="not_configured")
    if not vault.is_dir():
        return ActionOutcome("offline", False, False, "Configured Obsidian vault directory does not exist", {"notes": [], "count": 0}, error="vault_missing")

    vault_resolved = vault.resolve()
    target_dir = vault_resolved.joinpath(*subdir_segments).resolve() if subdir_segments else vault_resolved
    try:
        target_dir.relative_to(vault_resolved)
    except ValueError as exc:
        raise PackActionInvalidParams("subdir escapes configured vault root") from exc
    if not target_dir.is_dir():
        return ActionOutcome("error", False, True, "Requested vault subdir does not exist", {"notes": [], "count": 0}, error="subdir_not_found")

    files, _, truncated = _iter_vault_markdown(vault_resolved, target_dir)
    ranked: list[tuple[float, int, Path]] = []
    for f in files:
        try:
            st = f.stat()
            ranked.append((st.st_mtime, st.st_size, f))
        except OSError:
            continue
    ranked.sort(key=lambda t: t[0], reverse=True)

    notes: list[dict[str, Any]] = []
    for mtime, size_bytes, fpath in ranked[:limit]:
        rel = fpath.relative_to(vault_resolved).as_posix()
        title = fpath.stem
        try:
            head = fpath.read_text(encoding="utf-8", errors="replace")[:2048]
            m = _HEADING_RE.search(head)
            if m:
                title = m.group(1).strip()
        except OSError:
            pass
        notes.append({
            "path": _clean_text(rel, 200),
            "title": _clean_text(title, 120),
            "size_bytes": size_bytes,
            "modified_at": datetime.datetime.fromtimestamp(mtime, tz=datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        })
    return ActionOutcome(
        "ok",
        True,
        True,
        f"Returned {len(notes)} recently modified notes",
        {"notes": notes, "count": len(notes), "truncated": truncated},
    )


# ---------------------------------------------------------------------------
# 6. Memory Providers Pack Actions
# ---------------------------------------------------------------------------


def _resolve_memory_db(ex: PackActionExecutor) -> Path | None:
    if ex.memory_db_path is not None:
        return Path(ex.memory_db_path)
    for var in ("HUB_BRAIN_DB_PATH", "HUB_BRAIN_DB", "MEMORY_SQLITE_PATH"):
        raw = (ex.env_get(var) or "").strip()
        if raw:
            return Path(raw)
    return None


def _memory_sqlite_fts5_health(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    _validate_params_keys(raw_params, ())
    fts5_available = False
    try:
        conn = sqlite3.connect(":memory:")
        try:
            conn.execute("CREATE VIRTUAL TABLE _probe_fts USING fts5(content)")
            conn.execute("INSERT INTO _probe_fts(content) VALUES ('central hub memory probe')")
            row = conn.execute("SELECT count(*) FROM _probe_fts WHERE _probe_fts MATCH 'probe'").fetchone()
            fts5_available = bool(row and row[0] == 1)
        finally:
            conn.close()
    except sqlite3.Error as exc:
        return ActionOutcome("error", False, True, "SQLite FTS5 self-test failed", {"sqlite_version": sqlite3.sqlite_version, "fts5_available": False}, error=_clean_text(exc, 120))

    db_path = _resolve_memory_db(ex)
    db_configured = db_path is not None
    db_exists = bool(db_path and db_path.is_file())
    doc_count: int | None = None
    if db_exists and db_path is not None:
        try:
            ro_conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
            try:
                tables = {r[0] for r in ro_conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
                for candidate in ("documents", "brain_docs", "memories", "chunks"):
                    if candidate in tables:
                        doc_count = int(ro_conn.execute(f'SELECT count(*) FROM "{candidate}"').fetchone()[0])
                        break
            finally:
                ro_conn.close()
        except sqlite3.Error:
            doc_count = None

    return ActionOutcome(
        "ok" if fts5_available else "error",
        fts5_available,
        True,
        f"SQLite {sqlite3.sqlite_version} FTS5 {'ready' if fts5_available else 'unavailable'}",
        {
            "sqlite_version": sqlite3.sqlite_version,
            "fts5_available": fts5_available,
            "db_configured": db_configured,
            "db_exists": db_exists,
            "doc_count": doc_count,
        },
    )


def _memory_list_collections(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    _validate_params_keys(raw_params, ())
    providers: list[dict[str, Any]] = []
    db_path = _resolve_memory_db(ex)
    sqlite_collections: list[dict[str, Any]] = []
    if db_path and db_path.is_file():
        try:
            ro_conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
            try:
                rows = ro_conn.execute(
                    "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
                ).fetchall()
                for tbl_name, tbl_sql in rows:
                    if not isinstance(tbl_name, str) or any(tbl_name.endswith(s) for s in ("_data", "_idx", "_docsize", "_config", "_content")):
                        continue
                    is_fts = isinstance(tbl_sql, str) and "fts5" in tbl_sql.lower()
                    count = None
                    try:
                        count = int(ro_conn.execute(f'SELECT count(*) FROM "{tbl_name}"').fetchone()[0])
                    except sqlite3.Error:
                        count = None
                    sqlite_collections.append({"name": _clean_text(tbl_name, 80), "fts5": is_fts, "rows": count})
            finally:
                ro_conn.close()
            providers.append({"provider": "sqlite-fts5", "status": "ok", "collections": sqlite_collections})
        except sqlite3.Error as exc:
            providers.append({"provider": "sqlite-fts5", "status": "error", "error": _clean_text(exc, 120), "collections": []})
    else:
        providers.append({"provider": "sqlite-fts5", "status": "ok", "collections": [], "note": "built-in FTS5 available; no persistent DB file configured"})

    qdrant_url = (ex.env_get("QDRANT_URL") or "").strip().rstrip("/")
    if qdrant_url:
        q_headers: dict[str, str] = {}
        api_key = (ex.env_get("QDRANT_API_KEY") or "").strip()
        if api_key:
            q_headers["api-key"] = api_key
        code, body, err = ex.http_get(f"{qdrant_url}/collections", ex.timeout, q_headers)
        if code == 200 and isinstance(body, dict):
            result = body.get("result") if isinstance(body.get("result"), dict) else {}
            raw_cols = result.get("collections") if isinstance(result.get("collections"), list) else []
            q_cols = [{"name": _clean_text(c.get("name"), 80)} for c in raw_cols if isinstance(c, dict)]
            providers.append({"provider": "qdrant", "status": "ok", "collections": q_cols})
        else:
            q_status, _, _, _, q_err = _http_outcome(code, err, label="Qdrant")
            providers.append({"provider": "qdrant", "status": q_status, "error": q_err, "collections": []})
    else:
        providers.append({"provider": "qdrant", "status": "not_configured", "collections": []})

    total_collections = sum(len(p.get("collections", [])) for p in providers)
    return ActionOutcome("ok", True, True, f"Inspected {len(providers)} memory providers ({total_collections} collections)", {"providers": providers, "total_collections": total_collections})


def _memory_search_memories(ex: PackActionExecutor, raw_params: Mapping[str, Any]) -> ActionOutcome:
    params = _validate_params_keys(raw_params, ("query", "limit"))
    raw_query = params.get("query")
    if not isinstance(raw_query, str) or not 1 <= len(raw_query.strip()) <= 200:
        raise PackActionInvalidParams("query must be a non-empty string up to 200 characters")
    limit = _param_limit(params, default=10, maximum=25)

    tokens = _FTS_TOKEN_RE.findall(raw_query)
    if not tokens:
        raise PackActionInvalidParams("query must contain at least one searchable word")
    fts_expr = " ".join(f'"{t}"' for t in tokens[:12])

    db_path = _resolve_memory_db(ex)
    if db_path is None:
        return ActionOutcome("not_configured", False, False, "No SQLite FTS5 memory DB configured (HUB_BRAIN_DB / MEMORY_SQLITE_PATH)", {"query": _clean_text(raw_query, 120), "results": [], "count": 0}, error="not_configured")
    if not db_path.is_file():
        return ActionOutcome("offline", False, False, "Configured SQLite FTS5 memory DB file not found", {"query": _clean_text(raw_query, 120), "results": [], "count": 0}, error="db_missing")

    try:
        ro_conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=2.0)
        ro_conn.row_factory = sqlite3.Row
        try:
            fts_rows = ro_conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND lower(sql) LIKE '%using fts5%' ORDER BY name"
            ).fetchall()
            if not fts_rows:
                return ActionOutcome("error", False, True, "No FTS5 virtual table found in memory DB", {"query": _clean_text(raw_query, 120), "results": [], "count": 0}, error="no_fts5_table")
            fts_table = str(fts_rows[0]["name"])
            cols = [r[1] for r in ro_conn.execute(f'PRAGMA table_info("{fts_table}")').fetchall()]
            col_select = ", ".join(f'"{c}"' for c in cols[:6])
            sql = f'SELECT {col_select}, bm25("{fts_table}") AS _rank FROM "{fts_table}" WHERE "{fts_table}" MATCH ? ORDER BY _rank LIMIT ?'
            matches = ro_conn.execute(sql, (fts_expr, limit)).fetchall()
            results: list[dict[str, Any]] = []
            for row in matches:
                entry: dict[str, Any] = {"score": round(float(row["_rank"]), 4)}
                for c in cols[:6]:
                    entry[c] = _clean_text(row[c], 240)
                results.append(entry)
        finally:
            ro_conn.close()
    except sqlite3.Error as exc:
        return ActionOutcome("error", False, True, "SQLite FTS5 search failed", {"query": _clean_text(raw_query, 120), "results": [], "count": 0}, error=_clean_text(exc, 120))

    return ActionOutcome(
        "ok",
        True,
        True,
        f"Found {len(results)} memory matches in '{fts_table}'",
        {"query": _clean_text(raw_query, 120), "table": fts_table, "results": results, "count": len(results)},
    )


# ---------------------------------------------------------------------------
# Action Catalog & Executor
# ---------------------------------------------------------------------------


_ALL_SPECS: tuple[PackActionSpec, ...] = (
    # github
    PackActionSpec("github", "list_repos", "List accessible GitHub repositories (read-only).", True, ("owner", "limit"), (), _github_list_repos),
    PackActionSpec("github", "list_pull_requests", "List pull requests for a repository (read-only).", True, ("repo", "state", "limit"), ("repo",), _github_list_pull_requests),
    PackActionSpec("github", "get_ci_status", "Read CI check-runs for a repository ref (read-only).", True, ("repo", "ref", "limit"), ("repo",), _github_get_ci_status),
    # docker
    PackActionSpec("docker", "list_containers", "List running and stopped Docker containers (read-only).", True, ("all", "limit"), (), _docker_list_containers),
    PackActionSpec("docker", "inspect_container", "Inspect safe metadata for one Docker container (read-only).", True, ("container_id",), ("container_id",), _docker_inspect_container),
    PackActionSpec("docker", "engine_info", "Read Docker Engine version and resource summary (read-only).", True, (), (), _docker_engine_info),
    # kubernetes
    PackActionSpec("kubernetes", "k8s_nodes", "List Kubernetes cluster nodes and Ready state (read-only).", True, ("limit",), (), _k8s_nodes),
    PackActionSpec("kubernetes", "k8s_workloads", "List Kubernetes pods in a namespace (read-only, no env/secrets).", True, ("namespace", "limit"), (), _k8s_workloads),
    # argocd
    PackActionSpec("argocd", "health", "Check Argo CD /healthz endpoint readiness (read-only).", True, (), (), _argocd_health),
    PackActionSpec("argocd", "list_applications", "List Argo CD applications and sync/health state (read-only).", True, ("project", "limit"), (), _argocd_list_applications),
    PackActionSpec("argocd", "get_application_status", "Read sync and health status for one Argo CD application (read-only).", True, ("name",), ("name",), _argocd_get_application_status),
    # obsidian-notebook
    PackActionSpec("obsidian-notebook", "notebook_stats", "Count Markdown notes and folders in configured vault (read-only).", True, (), (), _obsidian_notebook_stats),
    PackActionSpec("obsidian-notebook", "notebook_recent", "List recently modified Markdown notes in configured vault (read-only).", True, ("subdir", "limit"), (), _obsidian_notebook_recent),
    # memory-providers
    PackActionSpec("memory-providers", "sqlite_fts5_health", "Verify SQLite FTS5 memory store availability (read-only).", True, (), (), _memory_sqlite_fts5_health),
    PackActionSpec("memory-providers", "list_collections", "List SQLite FTS5 and optional Qdrant memory collections (read-only).", True, (), (), _memory_list_collections),
    PackActionSpec("memory-providers", "search_memories", "Run read-only FTS5 search against configured memory DB.", True, ("query", "limit"), ("query",), _memory_search_memories),
)

PACK_ACTION_REGISTRY: dict[str, dict[str, PackActionSpec]] = {}
for _spec in _ALL_SPECS:
    PACK_ACTION_REGISTRY.setdefault(_spec.pack_id, {})[_spec.action] = _spec


def get_pack_action_spec(pack_id: str, action: str) -> PackActionSpec:
    """Resolve an allowlisted ``PackActionSpec`` or raise ``PackActionNotFound``."""
    if not isinstance(pack_id, str) or not _PACK_ID_RE.fullmatch(pack_id):
        raise PackActionNotFound(f"unknown pack: {pack_id!r}", code="pack_not_found")
    pack_actions = PACK_ACTION_REGISTRY.get(pack_id)
    if pack_actions is None:
        raise PackActionNotFound(f"pack has no callable actions: {pack_id}", code="pack_not_found")
    if not isinstance(action, str) or not _ACTION_ID_RE.fullmatch(action) or action not in pack_actions:
        raise PackActionNotFound(f"unknown action '{action}' for pack '{pack_id}'", code="action_not_found")
    return pack_actions[action]


def list_pack_actions(pack_id: str | None = None) -> dict[str, Any]:
    """Return the allowlisted callable pack action catalog (all core packs or one pack)."""
    if pack_id is not None:
        if not isinstance(pack_id, str) or not _PACK_ID_RE.fullmatch(pack_id) or pack_id not in PACK_ACTION_REGISTRY:
            raise PackActionNotFound(f"unknown pack: {pack_id!r}", code="pack_not_found")
        specs = [PACK_ACTION_REGISTRY[pack_id][k].to_catalog_entry() for k in sorted(PACK_ACTION_REGISTRY[pack_id])]
        return {"pack_id": pack_id, "actions": specs, "count": len(specs)}

    all_actions: list[dict[str, Any]] = []
    by_pack: dict[str, list[dict[str, Any]]] = {}
    for pid in sorted(PACK_ACTION_REGISTRY):
        entries = [PACK_ACTION_REGISTRY[pid][k].to_catalog_entry() for k in sorted(PACK_ACTION_REGISTRY[pid])]
        by_pack[pid] = entries
        all_actions.extend(entries)
    return {
        "packs": sorted(PACK_ACTION_REGISTRY),
        "by_pack": by_pack,
        "actions": all_actions,
        "count": len(all_actions),
    }


def _compute_audit_sha256(receipt_meta: Mapping[str, Any]) -> str:
    canonical = json.dumps(receipt_meta, separators=(",", ":"), sort_keys=True, default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class PackActionExecutor:
    """Executes allowlisted pack actions and produces structured, hash-sealed audit receipts."""

    def __init__(
        self,
        *,
        env: Mapping[str, str] | None = None,
        http_get: Callable[[str, float, dict[str, str] | None], tuple[int | None, Any, str]] | None = None,
        run_cmd: Callable[[list[str], float], tuple[int | None, str, str]] | None = None,
        which: Callable[[str], str | None] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        vault_root: Path | str | None = None,
        memory_db_path: Path | str | None = None,
        github_api_base: str = "https://api.github.com",
        allow_writes: bool = False,
        audit_history_limit: int = MAX_AUDIT_HISTORY,
    ) -> None:
        self._env = dict(env) if env is not None else None
        self.http_get = http_get or _default_http_get
        self.run_cmd = run_cmd or _default_run_cmd
        self.which = which or shutil.which
        self.timeout = min(max(float(timeout), 0.1), MAX_TIMEOUT_SECONDS)
        self.vault_root = Path(vault_root) if vault_root is not None else None
        self.memory_db_path = Path(memory_db_path) if memory_db_path is not None else None
        self.github_api_base = github_api_base
        self.allow_writes = bool(allow_writes)
        self._lock = threading.RLock()
        self._history: collections.deque[dict[str, Any]] = collections.deque(maxlen=max(1, int(audit_history_limit)))

    def env_get(self, key: str) -> str | None:
        if self._env is not None:
            return self._env.get(key)
        return os.environ.get(key)

    def execute(
        self,
        pack_id: str,
        action: str,
        params: Mapping[str, Any] | None = None,
        *,
        actor: str | None = None,
    ) -> dict[str, Any]:
        """Validate, execute, and return a structured audit receipt for ``(pack_id, action)``."""
        spec = get_pack_action_spec(pack_id, action)
        if not spec.read_only and not self.allow_writes:
            raise PackActionForbidden(f"action '{pack_id}.{action}' requires write authorization")
        if params is not None and not isinstance(params, Mapping):
            raise PackActionInvalidParams("params must be a JSON object")
        params_dict = dict(params or {})

        receipt_id = f"pact-{uuid.uuid4().hex[:16]}"
        started_at = _utc_now()
        t0 = time.perf_counter()

        # Validation errors (PackActionInvalidParams) propagate immediately as 400.
        outcome = spec.handler(self, params_dict)

        duration_ms = max(0, int(round((time.perf_counter() - t0) * 1000.0)))
        ended_at = _utc_now()
        params_keys = sorted(str(k) for k in params_dict)
        safe_actor = _clean_text(actor, 80) if actor else None

        audit_envelope = {
            "receipt_id": receipt_id,
            "pack_id": spec.pack_id,
            "action": spec.action,
            "read_only": spec.read_only,
            "status": outcome.status,
            "ok": outcome.ok,
            "measured": outcome.measured,
            "actor": safe_actor,
            "params_keys": params_keys,
            "started_at": started_at,
            "ended_at": ended_at,
            "duration_ms": duration_ms,
        }
        receipt: dict[str, Any] = {
            **audit_envelope,
            "summary": _clean_text(outcome.summary, 240),
            "data": outcome.data,
            "error": _clean_text(outcome.error, 200) if outcome.error else None,
            "audit_sha256": _compute_audit_sha256(audit_envelope),
        }
        with self._lock:
            self._history.appendleft(receipt)
        return receipt

    def recent_receipts(self, *, pack_id: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= MAX_AUDIT_HISTORY:
            raise PackActionInvalidParams(f"limit must be an integer from 1 to {MAX_AUDIT_HISTORY}")
        with self._lock:
            out: list[dict[str, Any]] = []
            for r in self._history:
                if pack_id is not None and r.get("pack_id") != pack_id:
                    continue
                out.append(dict(r))
                if len(out) >= limit:
                    break
            return out


_DEFAULT_EXECUTOR = PackActionExecutor()


def execute_pack_action(
    pack_id: str,
    action: str,
    params: Mapping[str, Any] | None = None,
    *,
    actor: str | None = None,
    executor: PackActionExecutor | None = None,
) -> dict[str, Any]:
    """Execute an allowlisted pack action using the supplied or default ``PackActionExecutor``."""
    target = executor or _DEFAULT_EXECUTOR
    return target.execute(pack_id, action, params, actor=actor)


__all__ = [
    "ActionOutcome",
    "CORE_ACTION_PACKS",
    "DEFAULT_TIMEOUT_SECONDS",
    "PACK_ACTION_REGISTRY",
    "PackActionError",
    "PackActionExecutor",
    "PackActionForbidden",
    "PackActionInvalidParams",
    "PackActionNotFound",
    "PackActionSpec",
    "execute_pack_action",
    "get_pack_action_spec",
    "list_pack_actions",
]
