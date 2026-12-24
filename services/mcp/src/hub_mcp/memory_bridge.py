"""Opt-in pure-stdlib read-only cross-harness memory bridge (`memory_search`, `memory_stats`).

Off by default: `server.py` registers these two tools only when `HUB_MCP_MEMORY_ENABLED=1` AND
`HUB_MCP_MEMORY_UPSTREAM_URL` is set to a non-empty value, preserving `hub-mcp`'s exact default 39-tool inventory.

Proxies strictly read-only semantic search and collection stats requests to a configured upstream memory facade
(`POST <upstream>/v1/memory/search` and `GET <upstream>/v1/memory/stats`) without exposing Qdrant directly or
sharing Qdrant API keys off the memory host.

Security invariants:
- Pure Python 3 standard library only (STD-0006).
- Read-only (`admin=False`, any signed-in caller; unknown HTTP callers receive `forbidden_sign_in_required`).
- Strict upstream URL validation: `https://`, or `http://` only on explicit loopback (`127.0.0.1`, `localhost`, `::1`)
  or an in-cluster Service (`*.svc`, `*.svc.cluster.local`), with no userinfo, query, fragment, or control chars.
- No ambient environment proxies (`ProxyHandler({})` by default); optional explicit `HUB_MCP_MEMORY_PROXY_URL`
  (`http://` to loopback or `*.svc.cluster.local:<port>` only, HTTPS upstreams only) configures
  `ProxyHandler({"https": proxy_url})`. No HTTP redirects followed (`_NoRedirect`; 3xx returns
  `memory_upstream_redirect_refused`).
- Zero caller headers/cookies/OIDC tokens/actor headers forwarded upstream; uses only an optional dedicated bearer
  token from `HUB_MCP_MEMORY_TOKEN_FILE` (preferred) or `HUB_MCP_MEMORY_TOKEN`.
- Strict collection syntax (`^[a-z0-9][a-z0-9_-]{0,63}$`) and allowlist (`HUB_MCP_MEMORY_COLLECTIONS`, default
  `shared_cross_harness,hermes_default,hermes_researcher,hermes_curator`); stats responses are also filtered strictly
  to allowlisted collections.
- Bounded inputs (`query <= 500` chars, `1 <= limit <= 25`), bounded response body (`<= 256 KiB`), and bounded total
  request timeout (`<= 10s`).
- Recursive credential scrubbing (`CREDENTIAL_RE`) plus literal redaction of configured upstream tokens, URLs, and
  token paths across all returned strings and keys.
- Fixed reason codes on every failure; never leaks upstream tokens, URLs, token paths, or raw host stack traces.
"""

from __future__ import annotations

import http.client
import ipaddress
import json
import math
import os
import re
import socket
import stat
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Mapping
from typing import Any

from hub_mcp import auth, loop_control, memory_providers

ENABLED_ENV = "HUB_MCP_MEMORY_ENABLED"
UPSTREAM_URL_ENV = "HUB_MCP_MEMORY_UPSTREAM_URL"
PROXY_URL_ENV = "HUB_MCP_MEMORY_PROXY_URL"
COLLECTIONS_ENV = "HUB_MCP_MEMORY_COLLECTIONS"
TOKEN_FILE_ENV = "HUB_MCP_MEMORY_TOKEN_FILE"
TOKEN_ENV = "HUB_MCP_MEMORY_TOKEN"
TIMEOUT_ENV = "HUB_MCP_MEMORY_TIMEOUT_SECONDS"
PROVIDER_ENV = memory_providers.PROVIDER_ENV
SQLITE_PATH_ENV = memory_providers.SQLITE_PATH_ENV
SQLITE_WRITE_ENV = memory_providers.SQLITE_WRITE_ENV

TOOLS = ("memory_search", "memory_stats")
WRITE_TOOLS = ("memory_remember",)

DEFAULT_COLLECTION = "shared_cross_harness"
DEFAULT_COLLECTIONS = (
    "shared_cross_harness",
    "hermes_default",
    "hermes_researcher",
    "hermes_curator",
)

COLLECTION_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")
_TOKEN_RE = re.compile(r"[\x21-\x7e]+")  # visible ASCII only; prevents header injection/folding

# Credential-shaped patterns scrubbed from returned snippets, metadata, and keys.
# Avoids matching plain 40/64-char hex commit or content digests.
CREDENTIAL_RE = re.compile(
    r"(?<![A-Za-z0-9_-])(?:"
    r"sk-[A-Za-z0-9_-]{8,}"
    r"|sk_(?:live|test)_[A-Za-z0-9_-]{4,}"
    r"|gh[pousr]_[A-Za-z0-9_]{4,}"
    r"|github_pat_[A-Za-z0-9_]{4,}"
    r"|xox[abprs]-[A-Za-z0-9-]{4,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|AIza[0-9A-Za-z_-]{20,}"
    r"|bearer\s+[A-Za-z0-9._~+/=-]{8,}"
    r"|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"
    r")|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----|[\s\S]*)",
    re.IGNORECASE,
)

# Diagnostic/host-leak patterns scrubbed from upstream payloads.
_TRACEBACK_RE = re.compile(r"Traceback \(most recent call last\):[\s\S]*", re.IGNORECASE)
_HOST_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_./:-])(?:"
    r"/(?:[A-Za-z0-9._-]+(?: [A-Za-z0-9._-]+)*/)+[A-Za-z0-9._-]+"
    r"|/(?:app|bin|boot|data|dev|etc|home|lib|media|mnt|opt|private|proc|root|run|sbin|srv|sys|tmp|usr|var|workspace|Users|Volumes)\b"
    r")",
)
_URL_RE = re.compile(
    r"\bhttps?://(?:\[[0-9a-fA-F:.%]+\][^\s\"'<>)\]},;]*|[^\s\"'<>)\]},;]+)",
    re.IGNORECASE,
)
_HOSTNAME_RE = re.compile(
    r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$"
)
_SAFE_INT_ABS_MAX = 10**18

QUERY_MAX = 500
LIMIT_MIN = 1
LIMIT_MAX = 25
DEFAULT_LIMIT = 10

MAX_BODY = 256 * 1024  # 256 KiB ceiling
TOKEN_MAX = 4096
DEFAULT_TIMEOUT_SECONDS = 10.0
MIN_TIMEOUT_SECONDS = 0.05
MAX_TIMEOUT_SECONDS = 10.0

MAX_SNIPPET_CHARS = 2000
MAX_FIELD_CHARS = 256
MAX_META_KEYS = 20
MAX_META_LIST_ITEMS = 20
MAX_SCRUB_DEPTH = 6

NOT_CONFIGURED = "memory_bridge_not_configured"
MISCONFIGURED = "memory_bridge_misconfigured"
COLLECTION_NOT_ALLOWED = "collection_not_allowed"
REDIRECT = "memory_upstream_redirect_refused"
TOO_LARGE = "memory_upstream_too_large"
TIMEOUT = "memory_upstream_timeout"
UNREACHABLE = "memory_upstream_unreachable"
BAD_RESPONSE = "memory_upstream_bad_response"
UPSTREAM_ERROR = "memory_upstream_error"
WRITE_DISABLED = "memory_write_disabled"
STORE_ERROR = "memory_store_error"
STORE_FULL = "memory_store_full"

STATUS_REASONS: dict[int, str] = {
    400: "bad_request",
    401: "memory_upstream_unauthorized",
    403: "memory_upstream_forbidden",
    404: "not_found",
    429: "rate_limited",
    503: "memory_upstream_unavailable",
}

REASONS = frozenset({
    NOT_CONFIGURED,
    MISCONFIGURED,
    COLLECTION_NOT_ALLOWED,
    loop_control.FORBIDDEN_READER,
    REDIRECT,
    TOO_LARGE,
    TIMEOUT,
    UNREACHABLE,
    BAD_RESPONSE,
    UPSTREAM_ERROR,
    WRITE_DISABLED,
    STORE_ERROR,
    STORE_FULL,
    loop_control.FORBIDDEN,
    loop_control.FORBIDDEN_ACTOR,
    *STATUS_REASONS.values(),
})

_SAFE_STAT_STR_FIELDS = ("status", "backend", "embedding_model", "distance", "updated_at")
_SAFE_STAT_INT_FIELDS = ("points_count", "vectors_count", "indexed_vectors_count", "vector_size", "embedding_dims")


class _BridgeError(Exception):
    def __init__(self, reason: str, *, available: bool = False, status: int | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.available = available
        self.status = status


def provider_name() -> str:
    """Validated active provider name (`HUB_MCP_MEMORY_PROVIDER`, default `http_facade`)."""
    try:
        return memory_providers.selected_name()
    except memory_providers.ProviderConfigError:
        raise _BridgeError(MISCONFIGURED) from None


def enabled() -> bool:
    """Whether `HUB_MCP_MEMORY_ENABLED` is exactly `1` and the selected provider is configured.

    Default (`http_facade`) additionally needs a non-empty `HUB_MCP_MEMORY_UPSTREAM_URL`. Any other provider value
    registers the tools so a misconfiguration surfaces as `memory_bridge_misconfigured` (fail closed) at call time.
    """
    if os.environ.get(ENABLED_ENV, "") != "1":
        return False
    if os.environ.get(PROVIDER_ENV, "").strip().lower() in ("", memory_providers.HTTP_FACADE):
        return bool(os.environ.get(UPSTREAM_URL_ENV, "").strip())
    return True


def write_enabled() -> bool:
    """Whether the opt-in `memory_remember` tool is registered (`sqlite` provider + `HUB_MCP_MEMORY_SQLITE_WRITE=1`)."""
    return (
        enabled()
        and os.environ.get(PROVIDER_ENV, "").strip().lower() == memory_providers.SQLITE
        and os.environ.get(SQLITE_WRITE_ENV, "") == "1"
    )


def _absent(reason: str, **extra: Any) -> dict[str, Any]:
    out: dict[str, Any] = {"available": False, "reason": reason}
    out.update(extra)
    return out


def _failure(reason: str, *, status: int | None = None, **extra: Any) -> dict[str, Any]:
    out: dict[str, Any] = {"available": True, "ok": False, "reason": reason}
    if status is not None:
        out["status"] = status
    out.update(extra)
    return out


def _timeout_seconds() -> float:
    raw = os.environ.get(TIMEOUT_ENV, "").strip()
    if not raw:
        return DEFAULT_TIMEOUT_SECONDS
    try:
        val = float(raw)
    except ValueError:
        return DEFAULT_TIMEOUT_SECONDS
    if not math.isfinite(val):
        return DEFAULT_TIMEOUT_SECONDS
    return max(MIN_TIMEOUT_SECONDS, min(MAX_TIMEOUT_SECONDS, val))


def allowed_collections() -> tuple[str, ...]:
    """Configured collection allowlist, validated against `COLLECTION_RE`."""
    raw = os.environ.get(COLLECTIONS_ENV, "").strip()
    if not raw:
        return DEFAULT_COLLECTIONS
    items: list[str] = []
    seen: set[str] = set()
    for part in raw.split(","):
        name = part.strip()
        if not name:
            continue
        if not COLLECTION_RE.fullmatch(name):
            raise _BridgeError(MISCONFIGURED)
        if name not in seen:
            seen.add(name)
            items.append(name)
    if not items:
        raise _BridgeError(MISCONFIGURED)
    return tuple(items)


def _is_valid_host(host: str) -> bool:
    if not host or len(host) > 253 or "%" in host:
        return False
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return bool(_HOSTNAME_RE.fullmatch(host))


def _base_url() -> tuple[str, str]:
    """Validate `HUB_MCP_MEMORY_UPSTREAM_URL` and return `(normalized_base_url, netloc)`."""
    raw_env = os.environ.get(UPSTREAM_URL_ENV, "")
    if not raw_env.strip():
        raise _BridgeError(NOT_CONFIGURED)
    if _CONTROL_RE.search(raw_env):
        raise _BridgeError(MISCONFIGURED)
    raw = raw_env.strip()
    if "?" in raw or "#" in raw or any(ch.isspace() for ch in raw):
        raise _BridgeError(MISCONFIGURED)
    try:
        p = urllib.parse.urlsplit(raw)
        _ = p.port  # raises ValueError for invalid port
    except ValueError:
        raise _BridgeError(MISCONFIGURED) from None
    host = (p.hostname or "").lower()
    if (
        not _is_valid_host(host)
        or p.username is not None
        or p.password is not None
        or p.query
        or p.fragment
        or "@" in p.netloc
        or ".." in p.path.split("/")
    ):
        raise _BridgeError(MISCONFIGURED)
    loopback = host in auth.LOOPBACK_HOSTS
    in_cluster = any(host.endswith(suffix) and len(host) > len(suffix) for suffix in auth.CLUSTER_SERVICE_SUFFIXES)
    if p.scheme == "https":
        pass
    elif p.scheme == "http" and (loopback or in_cluster):
        pass
    else:
        raise _BridgeError(MISCONFIGURED)
    return f"{p.scheme}://{p.netloc}{p.path.rstrip('/')}", p.netloc


def _proxy_url() -> str | None:
    """Validate optional `HUB_MCP_MEMORY_PROXY_URL`.

    Returns `None` when unset or whitespace-only (so ambient `HTTP_PROXY`/`HTTPS_PROXY` remain ignored),
    or a normalized `http://<host>:<port>` string pointing to loopback or `*.svc.cluster.local`.
    """
    raw_env = os.environ.get(PROXY_URL_ENV, "")
    if _CONTROL_RE.search(raw_env):
        raise _BridgeError(MISCONFIGURED)
    raw = raw_env.strip()
    if not raw:
        return None
    if "?" in raw or "#" in raw or any(ch.isspace() for ch in raw):
        raise _BridgeError(MISCONFIGURED)
    try:
        p = urllib.parse.urlsplit(raw)
        port = p.port
    except ValueError:
        raise _BridgeError(MISCONFIGURED) from None
    host = (p.hostname or "").lower()
    raw_port = p.netloc.rsplit(":", 1)[-1] if ":" in p.netloc else ""
    if (
        p.scheme != "http"
        or not host
        or not _is_valid_host(host)
        or p.username is not None
        or p.password is not None
        or "@" in p.netloc
        or p.path not in ("", "/")
        or p.query
        or p.fragment
        or port is None
        or not (raw_port.isascii() and raw_port.isdigit())
        or not (1 <= port <= 65535)
    ):
        raise _BridgeError(MISCONFIGURED)
    loopback = host in auth.LOOPBACK_HOSTS
    cluster_svc = (
        host.endswith(".svc.cluster.local")
        and len(host) > len(".svc.cluster.local")
        and bool(_HOSTNAME_RE.fullmatch(host))
    )
    if not (loopback or cluster_svc):
        raise _BridgeError(MISCONFIGURED)
    host_part = f"[{host}]" if ":" in host else host
    return f"http://{host_part}:{port}"


def _read_token() -> tuple[str | None, tuple[str, ...]]:
    """Read optional dedicated upstream bearer token from `HUB_MCP_MEMORY_TOKEN_FILE` or `HUB_MCP_MEMORY_TOKEN`.

    Returns `(token_or_none, extra_secret_strings_to_redact)`.
    """
    token_file = os.environ.get(TOKEN_FILE_ENV, "").strip()
    if token_file:
        fd = -1
        try:
            flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)
            fd = os.open(token_file, flags)
            st = os.fstat(fd)
            if not stat.S_ISREG(st.st_mode):
                raise _BridgeError(MISCONFIGURED)
            with os.fdopen(fd, "rb") as fh:
                fd = -1
                data = fh.read(TOKEN_MAX + 1)
        except _BridgeError:
            raise
        except OSError:
            raise _BridgeError(MISCONFIGURED) from None
        finally:
            if fd >= 0:
                try:
                    os.close(fd)
                except OSError:
                    pass
        try:
            token = data.decode("ascii").strip()
        except UnicodeDecodeError:
            raise _BridgeError(MISCONFIGURED) from None
        if len(data) > TOKEN_MAX or not token or not _TOKEN_RE.fullmatch(token):
            raise _BridgeError(MISCONFIGURED)
        return token, (token, token_file)

    env_token = os.environ.get(TOKEN_ENV, "").strip()
    if env_token:
        if len(env_token) > TOKEN_MAX or not _TOKEN_RE.fullmatch(env_token):
            raise _BridgeError(MISCONFIGURED)
        return env_token, (env_token,)
    return None, ()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow 3xx redirects so bearer tokens and requests cannot be rerouted."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class _StrictHttpsProxyHandler(urllib.request.ProxyHandler):
    """Explicit HTTPS proxy handler that ignores ambient NO_PROXY / OS bypass lists."""

    def proxy_open(self, req, proxy, type):
        if req.type != "https":
            return None
        parsed = urllib.parse.urlsplit(proxy)
        req.set_proxy(parsed.netloc, "http")
        return None


def _opener(proxy_url: str | None = None) -> urllib.request.OpenerDirector:
    if proxy_url is None:
        return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    return urllib.request.build_opener(_StrictHttpsProxyHandler({"https": proxy_url}), _NoRedirect())


def _set_resp_socket_timeout(resp: Any, remaining: float) -> None:
    raw_fp = getattr(resp, "fp", None)
    raw_io = getattr(raw_fp, "raw", None)
    for candidate in (getattr(raw_io, "_sock", None), raw_io, raw_fp):
        if candidate is not None and hasattr(candidate, "settimeout"):
            try:
                candidate.settimeout(remaining)
                return
            except OSError:
                pass


def _close_resp_socket(resp: Any) -> None:
    raw_fp = getattr(resp, "fp", None)
    raw_io = getattr(raw_fp, "raw", None)
    for candidate in (getattr(raw_io, "_sock", None), raw_io):
        if candidate is not None:
            if hasattr(candidate, "shutdown"):
                try:
                    candidate.shutdown(socket.SHUT_RDWR)
                except (OSError, ValueError, RuntimeError):
                    pass
            if hasattr(candidate, "close"):
                try:
                    candidate.close()
                except (OSError, ValueError, RuntimeError):
                    pass
    if hasattr(resp, "close"):
        try:
            resp.close()
        except (OSError, ValueError, RuntimeError):
            pass


def _read_bounded(resp: Any, max_bytes: int, deadline: float) -> bytes:
    """Read at most `max_bytes` bytes within a hard wall-clock `deadline`."""
    if deadline - time.monotonic() <= 0:
        _close_resp_socket(resp)
        raise TimeoutError

    result: dict[str, Any] = {}
    done = threading.Event()
    timed_out = threading.Event()

    def _worker() -> None:
        read_fn = getattr(resp, "read1", resp.read)
        chunks: list[bytes] = []
        total = 0
        try:
            while not timed_out.is_set():
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    result["err"] = TimeoutError()
                    return
                _set_resp_socket_timeout(resp, remaining)
                chunk = read_fn(min(16384, (max_bytes + 1) - total))
                if timed_out.is_set() or time.monotonic() > deadline:
                    result["err"] = TimeoutError()
                    return
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    result["err"] = _BridgeError(TOO_LARGE)
                    return
                chunks.append(chunk)
            result["data"] = b"".join(chunks)
        except Exception as exc:  # noqa: BLE001
            if timed_out.is_set():
                result["err"] = TimeoutError()
            else:
                result["err"] = exc
        finally:
            done.set()

    worker = threading.Thread(target=_worker, name="hub-mcp-memory-read", daemon=True)
    worker.start()
    if not done.wait(timeout=max(0.0, deadline - time.monotonic())):
        timed_out.set()
        _close_resp_socket(resp)
        raise TimeoutError
    if "err" in result:
        raise result["err"]
    return result["data"]


def _open_with_deadline(
    req: urllib.request.Request,
    timeout: float,
    deadline: float,
    *,
    proxy_url: str | None = None,
) -> Any:
    """Open `req` via `_opener()` while enforcing a hard wall-clock `deadline` across connect + response headers."""
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise TimeoutError

    result: dict[str, Any] = {}
    done = threading.Event()
    timed_out = threading.Event()

    def _worker() -> None:
        try:
            resp = _opener(proxy_url).open(req, timeout=min(timeout, max(0.01, remaining)))
            if timed_out.is_set():
                _close_resp_socket(resp)
                return
            result["resp"] = resp
        except Exception as exc:  # noqa: BLE001
            if timed_out.is_set():
                if isinstance(exc, urllib.error.HTTPError):
                    exc.close()
                return
            result["err"] = exc
        finally:
            done.set()

    worker = threading.Thread(target=_worker, name="hub-mcp-memory-open", daemon=True)
    worker.start()
    if not done.wait(timeout=max(0.0, deadline - time.monotonic())):
        timed_out.set()
        raise TimeoutError
    if "err" in result:
        raise result["err"]
    return result["resp"]


def scrub_text(text: str, secrets: tuple[str, ...] = ()) -> str:
    """Scrub tracebacks, URLs, credentials, literal secrets, and absolute POSIX host paths from a string."""
    out = _TRACEBACK_RE.sub("[redacted]", text)
    out = _URL_RE.sub("[redacted]", out)
    out = CREDENTIAL_RE.sub("[redacted]", out)
    for secret in secrets:
        if secret:
            out = out.replace(secret, "[redacted]")
    out = _HOST_PATH_RE.sub("[redacted]", out)
    return out


def _clip_scrub(value: Any, limit: int, secrets: tuple[str, ...]) -> str:
    if not isinstance(value, str):
        return ""
    cleaned = scrub_text(value, secrets)
    cleaned = "".join(c if (c.isprintable() or c in "\n\t") else " " for c in cleaned)
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: limit - 3] + "..."


def _sanitize_scalar(value: Any, secrets: tuple[str, ...]) -> Any:
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value if abs(value) <= _SAFE_INT_ABS_MAX else None
    if isinstance(value, float):
        return round(value, 6) if math.isfinite(value) else None
    if isinstance(value, str):
        return _clip_scrub(value, MAX_FIELD_CHARS, secrets)
    return None


def _sanitize_metadata(raw: Any, secrets: tuple[str, ...], depth: int = 0) -> dict[str, Any]:
    """Keep only bounded, credential-scrubbed metadata entries."""
    if not isinstance(raw, dict) or depth >= MAX_SCRUB_DEPTH:
        return {}
    out: dict[str, Any] = {}
    for k, v in raw.items():
        if len(out) >= MAX_META_KEYS:
            break
        if not isinstance(k, str):
            continue
        key = _clip_scrub(k.strip(), 64, secrets)
        if not key:
            continue
        if isinstance(v, (str, int, float, bool)) or v is None:
            out[key] = _sanitize_scalar(v, secrets)
        elif isinstance(v, list):
            items = []
            for elem in v[:MAX_META_LIST_ITEMS]:
                if isinstance(elem, (str, int, float, bool)):
                    sanitized = _sanitize_scalar(elem, secrets)
                    if sanitized is not None:
                        items.append(sanitized)
            out[key] = items
        elif isinstance(v, dict) and depth < 1:
            nested = _sanitize_metadata(v, secrets, depth + 1)
            if nested:
                out[key] = nested
    return out


def _check_query(query: object) -> str:
    if not isinstance(query, str) or _CONTROL_RE.search(query):
        raise ValueError(f"query must be a string of 1 to {QUERY_MAX} characters with no control characters")
    cleaned = query.strip()
    if not cleaned or len(cleaned) > QUERY_MAX:
        raise ValueError(f"query must be 1 to {QUERY_MAX} non-whitespace characters")
    return cleaned


def _check_collection_syntax(collection: object) -> str:
    if not isinstance(collection, str) or not COLLECTION_RE.fullmatch(collection):
        raise ValueError("collection must match ^[a-z0-9][a-z0-9_-]{0,63}$")
    return collection


def _check_limit(limit: object) -> int:
    if isinstance(limit, bool) or not isinstance(limit, int) or not (LIMIT_MIN <= limit <= LIMIT_MAX):
        raise ValueError(f"limit must be an integer between {LIMIT_MIN} and {LIMIT_MAX}")
    return limit


def _request_json(
    method: str,
    path: str,
    body: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], tuple[str, ...]]:
    """Send one bounded, no-redirect HTTP JSON request to the configured memory upstream."""
    base, netloc = _base_url()
    proxy_url = _proxy_url()
    if proxy_url is not None and not base.startswith("https://"):
        raise _BridgeError(MISCONFIGURED)
    token, token_secrets = _read_token()
    timeout = _timeout_seconds()
    deadline = time.monotonic() + timeout

    headers: dict[str, str] = {
        "Accept": "application/json",
        "User-Agent": "hub-mcp-memory-bridge",
    }
    data: bytes | None = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body, separators=(",", ":")).encode("utf-8")
    if token:
        headers["Authorization"] = f"Bearer {token}"

    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    resp = None
    try:
        resp = _open_with_deadline(req, timeout, deadline, proxy_url=proxy_url)
        if time.monotonic() > deadline:
            raise TimeoutError
        status = resp.status
        if 300 <= status < 400:
            raise _BridgeError(REDIRECT)
        raw = _read_bounded(resp, MAX_BODY, deadline)
    except _BridgeError:
        raise
    except urllib.error.HTTPError as exc:
        status = exc.code
        exc.close()
        if 300 <= status < 400:
            raise _BridgeError(REDIRECT) from None
        raise _BridgeError(
            STATUS_REASONS.get(status, UPSTREAM_ERROR),
            available=True,
            status=status,
        ) from None
    except TimeoutError:
        raise _BridgeError(TIMEOUT) from None
    except urllib.error.URLError as exc:
        raise _BridgeError(TIMEOUT if isinstance(exc.reason, TimeoutError) else UNREACHABLE) from None
    except http.client.HTTPException:
        raise _BridgeError(BAD_RESPONSE) from None
    except (OSError, ValueError):
        raise _BridgeError(UNREACHABLE) from None
    finally:
        if resp is not None:
            _close_resp_socket(resp)

    if not 200 <= status < 300:
        raise _BridgeError(
            STATUS_REASONS.get(status, UPSTREAM_ERROR),
            available=True,
            status=status,
        )

    try:
        parsed = json.loads(raw.decode("utf-8")) if raw else {}
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise _BridgeError(BAD_RESPONSE) from None
    if not isinstance(parsed, dict):
        raise _BridgeError(BAD_RESPONSE)

    extra_secrets: list[str] = [*token_secrets, base, netloc]
    if proxy_url is not None:
        extra_secrets.extend((proxy_url, urllib.parse.urlsplit(proxy_url).netloc))
    secrets = tuple(
        sorted(
            {s for s in extra_secrets if s},
            key=len,
            reverse=True,
        )
    )
    return parsed, secrets


def _normalize_hit(
    item: Any,
    expected_collection: str,
    allowed_set: frozenset[str],
    secrets: tuple[str, ...],
) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    col = item.get("collection")
    if col is not None:
        if (
            not isinstance(col, str)
            or not COLLECTION_RE.fullmatch(col)
            or col not in allowed_set
            or col != expected_collection
        ):
            return None
        hit_collection = col
    else:
        hit_collection = expected_collection

    raw_snippet = None
    for key in ("snippet", "memory", "text", "content"):
        if isinstance(item.get(key), str):
            raw_snippet = item[key]
            break
    if raw_snippet is None:
        return None

    hit: dict[str, Any] = {}
    if isinstance(item.get("id"), (str, int)) and not isinstance(item.get("id"), bool):
        hit["id"] = _clip_scrub(str(item["id"]), 128, secrets)
    hit["snippet"] = _clip_scrub(raw_snippet, MAX_SNIPPET_CHARS, secrets)

    score = item.get("score")
    if isinstance(score, (int, float)) and not isinstance(score, bool):
        try:
            fscore = float(score)
        except OverflowError:
            fscore = float("nan")
        if math.isfinite(fscore):
            hit["score"] = round(fscore, 4)

    hit["collection"] = hit_collection

    for ts_key in ("created_at", "updated_at"):
        val = item.get(ts_key)
        if isinstance(val, str) and val.strip():
            hit[ts_key] = _clip_scrub(val.strip(), 64, secrets)

    meta = _sanitize_metadata(item.get("metadata"), secrets)
    if meta:
        hit["metadata"] = meta
    return hit


def _normalize_collection_stat(
    name: str,
    raw: Mapping[str, Any],
    secrets: tuple[str, ...],
) -> dict[str, Any]:
    out: dict[str, Any] = {"name": name}
    for key in _SAFE_STAT_STR_FIELDS:
        val = raw.get(key)
        if isinstance(val, str) and val.strip():
            out[key] = _clip_scrub(val.strip(), MAX_FIELD_CHARS, secrets)
    for key in _SAFE_STAT_INT_FIELDS:
        val = raw.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and 0 <= val <= _SAFE_INT_ABS_MAX:
            out[key] = val
    if isinstance(raw.get("healthy"), bool):
        out["healthy"] = raw["healthy"]
    return out


# --- MCP tool entry points ----------------------------------------------------------------------------------


def search(
    query: str,
    collection: str = DEFAULT_COLLECTION,
    limit: int = DEFAULT_LIMIT,
) -> dict[str, Any]:
    """Read-only semantic search against the configured upstream memory facade (`POST /v1/memory/search`)."""
    try:
        loop_control._check_caller(admin=False)
    except loop_control._Absent as exc:
        return _absent(exc.reason)
    if not enabled():
        return _absent(NOT_CONFIGURED)

    query_clean = _check_query(query)
    collection_clean = _check_collection_syntax(collection)
    limit_clean = _check_limit(limit)

    try:
        allowed = allowed_collections()
        provider = memory_providers.get_provider()
    except (_BridgeError, memory_providers.ProviderConfigError) as exc:
        return _absent(getattr(exc, "reason", MISCONFIGURED))

    if collection_clean not in allowed:
        return _failure(
            COLLECTION_NOT_ALLOWED,
            collection=collection_clean,
            allowed_collections=list(allowed),
        )
    return provider.search(query_clean, collection_clean, limit_clean, allowed)


def _http_search(
    query_clean: str,
    collection_clean: str,
    limit_clean: int,
    allowed: tuple[str, ...],
) -> dict[str, Any]:
    """`HttpFacadeMemoryProvider.search` body: validated inputs in, normalized result out."""
    try:
        answer, secrets = _request_json(
            "POST",
            "/v1/memory/search",
            {"query": query_clean, "collection": collection_clean, "limit": limit_clean},
        )
    except _BridgeError as exc:
        if exc.available:
            return _failure(exc.reason, status=exc.status, collection=collection_clean)
        return _absent(exc.reason)

    raw_hits = None
    for key in ("results", "hits", "items"):
        if key in answer:
            raw_hits = answer[key]
            break
    if not isinstance(raw_hits, list):
        return _absent(BAD_RESPONSE)

    allowed_set = frozenset(allowed)
    normalized: list[dict[str, Any]] = []
    has_more = False
    for item in raw_hits:
        hit = _normalize_hit(item, collection_clean, allowed_set, secrets)
        if hit is None:
            continue
        if len(normalized) < limit_clean:
            normalized.append(hit)
        else:
            has_more = True
            break

    truncated = bool(answer.get("truncated") is True or has_more)
    return {
        "available": True,
        "ok": True,
        "collection": collection_clean,
        "query": scrub_text(query_clean, secrets),
        "limit": limit_clean,
        "count": len(normalized),
        "truncated": truncated,
        "hits": normalized,
    }


def stats(collection: str | None = None) -> dict[str, Any]:
    """Read-only collection counts, health, and embedding metadata (`GET /v1/memory/stats`)."""
    try:
        loop_control._check_caller(admin=False)
    except loop_control._Absent as exc:
        return _absent(exc.reason)
    if not enabled():
        return _absent(NOT_CONFIGURED)

    collection_clean: str | None = None
    if collection is not None:
        collection_clean = _check_collection_syntax(collection)

    try:
        allowed = allowed_collections()
        provider = memory_providers.get_provider()
    except (_BridgeError, memory_providers.ProviderConfigError) as exc:
        return _absent(getattr(exc, "reason", MISCONFIGURED))

    if collection_clean is not None and collection_clean not in allowed:
        return _failure(
            COLLECTION_NOT_ALLOWED,
            collection=collection_clean,
            allowed_collections=list(allowed),
        )
    out = provider.stats(collection_clean, allowed)
    if out.get("ok") is True:
        out["provider"] = provider.name
        out["writable"] = bool(write_enabled() and provider.writable)
    return out


def _http_stats(collection_clean: str | None, allowed: tuple[str, ...]) -> dict[str, Any]:
    """`HttpFacadeMemoryProvider.stats` body: validated inputs in, normalized result out."""
    path = "/v1/memory/stats"
    if collection_clean is not None:
        path += "?" + urllib.parse.urlencode({"collection": collection_clean})

    try:
        answer, secrets = _request_json("GET", path, None)
    except _BridgeError as exc:
        if exc.available:
            extra = {"collection": collection_clean} if collection_clean is not None else {}
            return _failure(exc.reason, status=exc.status, **extra)
        return _absent(exc.reason)

    allowed_set = frozenset({collection_clean} if collection_clean is not None else allowed)
    raw_collections = answer.get("collections")
    if raw_collections is None and not isinstance(answer.get("status"), str):
        return _absent(BAD_RESPONSE)
    normalized_collections: list[dict[str, Any]] = []

    if isinstance(raw_collections, list):
        for entry in raw_collections:
            if not isinstance(entry, dict):
                continue
            name = entry.get("name") or entry.get("collection")
            if isinstance(name, str) and name in allowed_set:
                normalized_collections.append(_normalize_collection_stat(name, entry, secrets))
    elif isinstance(raw_collections, dict):
        for name, entry in raw_collections.items():
            if isinstance(name, str) and name in allowed_set and isinstance(entry, dict):
                normalized_collections.append(_normalize_collection_stat(name, entry, secrets))
    elif raw_collections is not None:
        return _absent(BAD_RESPONSE)

    # Sort deterministically in allowlist order.
    order = {name: idx for idx, name in enumerate(allowed)}
    normalized_collections.sort(key=lambda c: order.get(c["name"], len(order)))

    out: dict[str, Any] = {
        "available": True,
        "ok": True,
        "collection": collection_clean,
        "allowed_collections": list(allowed),
        "collections": normalized_collections,
    }
    for key in ("status", "backend", "embedding_model", "updated_at"):
        val = answer.get(key)
        if isinstance(val, str) and val.strip():
            out[key] = _clip_scrub(val.strip(), MAX_FIELD_CHARS, secrets)
    if isinstance(answer.get("healthy"), bool):
        out["healthy"] = answer["healthy"]
    for key in ("embedding_dims", "vector_size"):
        val = answer.get(key)
        if isinstance(val, int) and not isinstance(val, bool) and 0 < val <= _SAFE_INT_ABS_MAX:
            out[key] = val
    out["total_points"] = sum(
        c["points_count"] for c in normalized_collections if isinstance(c.get("points_count"), int)
    )
    return out


def remember(
    text: str,
    collection: str = DEFAULT_COLLECTION,
    metadata: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Opt-in write (`sqlite` provider + `HUB_MCP_MEMORY_SQLITE_WRITE=1`); admin callers only."""
    try:
        loop_control._check_caller(admin=True)
    except loop_control._Absent as exc:
        return _absent(exc.reason)
    if not write_enabled():
        return _absent(WRITE_DISABLED)
    collection_clean = _check_collection_syntax(collection)
    try:
        allowed = allowed_collections()
        provider = memory_providers.get_provider()
    except (_BridgeError, memory_providers.ProviderConfigError) as exc:
        return _absent(getattr(exc, "reason", MISCONFIGURED))
    if collection_clean not in allowed:
        return _failure(
            COLLECTION_NOT_ALLOWED,
            collection=collection_clean,
            allowed_collections=list(allowed),
        )
    return provider.remember(text, collection_clean, metadata)


__all__ = [
    "PROVIDER_ENV",
    "SQLITE_PATH_ENV",
    "SQLITE_WRITE_ENV",
    "WRITE_TOOLS",
    "provider_name",
    "remember",
    "write_enabled",
    "COLLECTIONS_ENV",
    "COLLECTION_NOT_ALLOWED",
    "COLLECTION_RE",
    "CREDENTIAL_RE",
    "DEFAULT_COLLECTION",
    "DEFAULT_COLLECTIONS",
    "ENABLED_ENV",
    "MAX_BODY",
    "MAX_TIMEOUT_SECONDS",
    "PROXY_URL_ENV",
    "REASONS",
    "TIMEOUT_ENV",
    "TOKEN_ENV",
    "TOKEN_FILE_ENV",
    "TOOLS",
    "UPSTREAM_URL_ENV",
    "allowed_collections",
    "enabled",
    "scrub_text",
    "search",
    "stats",
]
