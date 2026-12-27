"""`QdrantMemoryProvider`: strict-FOSS Apache-2.0 Qdrant REST API memory provider.

Pure Python 3 standard library (`urllib.request`) only — zero new dependencies.
Selected with `HUB_MCP_MEMORY_PROVIDER=qdrant` + `HUB_MCP_MEMORY_QDRANT_URL=https://...` (or loopback /
in-cluster `http://`). `search` and `stats` are read-only; `remember` is enabled only when
`HUB_MCP_MEMORY_QDRANT_WRITE=1`.

Invariants: strict URL validation (no userinfo/query/fragment/control chars); no ambient env proxy
(`ProxyHandler({})`); 3xx redirects refused (`_NoRedirectHandler`); bounded response body (`<= mb.MAX_BODY`);
API key read from `HUB_MCP_MEMORY_QDRANT_API_KEY_FILE` (preferred) or `HUB_MCP_MEMORY_QDRANT_API_KEY` and
always redacted; fixed reason codes, never leaking URLs, API keys, or raw error text.
"""

from __future__ import annotations

import http.client
import json
import math
import os
import re
import stat
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any

MAX_TEXT_CHARS = 2000
DEFAULT_TIMEOUT_SECONDS = 5.0
MIN_TIMEOUT_SECONDS = 0.05
MAX_TIMEOUT_SECONDS = 10.0

_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Never follow 3xx redirects so API keys and requests cannot be rerouted."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _build_opener() -> urllib.request.OpenerDirector:
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirectHandler())


class QdrantMemoryProvider:
    name = "qdrant"
    writable = True

    # -- configuration -------------------------------------------------------------------------------------
    def _base_url(self) -> tuple[str, str]:
        from hub_mcp import auth, memory_bridge as mb

        raw_env = os.environ.get("HUB_MCP_MEMORY_QDRANT_URL", "")
        if not raw_env.strip():
            raise mb._BridgeError(mb.MISCONFIGURED)
        if mb._CONTROL_RE.search(raw_env):
            raise mb._BridgeError(mb.MISCONFIGURED)
        raw = raw_env.strip()
        if "?" in raw or "#" in raw or any(ch.isspace() for ch in raw):
            raise mb._BridgeError(mb.MISCONFIGURED)
        try:
            p = urllib.parse.urlsplit(raw)
            _ = p.port
        except ValueError:
            raise mb._BridgeError(mb.MISCONFIGURED) from None
        host = (p.hostname or "").lower()
        if (
            not mb._is_valid_host(host)
            or p.username is not None
            or p.password is not None
            or p.query
            or p.fragment
            or "@" in p.netloc
            or ".." in p.path.split("/")
        ):
            raise mb._BridgeError(mb.MISCONFIGURED)
        loopback = host in auth.LOOPBACK_HOSTS
        in_cluster = any(host.endswith(suffix) and len(host) > len(suffix) for suffix in auth.CLUSTER_SERVICE_SUFFIXES)
        if p.scheme == "https" or (p.scheme == "http" and (loopback or in_cluster)):
            return f"{p.scheme}://{p.netloc}{p.path.rstrip('/')}", p.netloc
        raise mb._BridgeError(mb.MISCONFIGURED)

    def _read_api_key(self) -> tuple[str | None, tuple[str, ...]]:
        from hub_mcp import memory_bridge as mb

        key_file = os.environ.get("HUB_MCP_MEMORY_QDRANT_API_KEY_FILE", "").strip()
        if key_file:
            fd = -1
            try:
                flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0)
                fd = os.open(key_file, flags)
                st = os.fstat(fd)
                if not stat.S_ISREG(st.st_mode):
                    raise mb._BridgeError(mb.MISCONFIGURED)
                with os.fdopen(fd, "rb") as fh:
                    fd = -1
                    data = fh.read(mb.TOKEN_MAX + 1)
            except mb._BridgeError:
                raise
            except OSError:
                raise mb._BridgeError(mb.MISCONFIGURED) from None
            finally:
                if fd >= 0:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
            try:
                key = data.decode("ascii").strip()
            except UnicodeDecodeError:
                raise mb._BridgeError(mb.MISCONFIGURED) from None
            if len(data) > mb.TOKEN_MAX or not key or not mb._TOKEN_RE.fullmatch(key):
                raise mb._BridgeError(mb.MISCONFIGURED)
            return key, (key, key_file)

        env_key = os.environ.get("HUB_MCP_MEMORY_QDRANT_API_KEY", "").strip()
        if env_key:
            if len(env_key) > mb.TOKEN_MAX or not mb._TOKEN_RE.fullmatch(env_key):
                raise mb._BridgeError(mb.MISCONFIGURED)
            return env_key, (env_key,)
        return None, ()

    def _timeout(self) -> float:
        raw = os.environ.get("HUB_MCP_MEMORY_QDRANT_TIMEOUT_SECONDS", "").strip()
        if not raw:
            return DEFAULT_TIMEOUT_SECONDS
        try:
            val = float(raw)
        except ValueError:
            return DEFAULT_TIMEOUT_SECONDS
        if not math.isfinite(val):
            return DEFAULT_TIMEOUT_SECONDS
        return max(MIN_TIMEOUT_SECONDS, min(MAX_TIMEOUT_SECONDS, val))

    def _write_enabled(self) -> bool:
        return os.environ.get("HUB_MCP_MEMORY_QDRANT_WRITE", "") == "1"

    def _request_json(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
    ) -> tuple[dict[str, Any], tuple[str, ...]]:
        from hub_mcp import memory_bridge as mb

        base, netloc = self._base_url()
        api_key, key_secrets = self._read_api_key()
        timeout = self._timeout()
        deadline = time.monotonic() + timeout
        secrets = tuple(sorted({s for s in (*key_secrets, base, netloc) if s}, key=len, reverse=True))

        headers: dict[str, str] = {
            "Accept": "application/json",
            "User-Agent": "hub-mcp-memory-qdrant",
        }
        data: bytes | None = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body, separators=(",", ":")).encode("utf-8")
        if api_key:
            headers["api-key"] = api_key

        req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
        resp = None
        try:
            resp = _build_opener().open(req, timeout=timeout)
            status = getattr(resp, "status", 200)
            if 300 <= status < 400:
                raise mb._BridgeError(mb.REDIRECT)
            raw = mb._read_bounded(resp, mb.MAX_BODY, deadline)
        except mb._BridgeError:
            raise
        except urllib.error.HTTPError as exc:
            status = exc.code
            exc.close()
            if 300 <= status < 400:
                raise mb._BridgeError(mb.REDIRECT) from None
            raise mb._BridgeError(
                mb.STATUS_REASONS.get(status, mb.STORE_ERROR),
                available=True,
                status=status,
            ) from None
        except TimeoutError:
            raise mb._BridgeError(mb.TIMEOUT) from None
        except urllib.error.URLError as exc:
            raise mb._BridgeError(mb.TIMEOUT if isinstance(exc.reason, TimeoutError) else mb.UNREACHABLE) from None
        except http.client.HTTPException:
            raise mb._BridgeError(mb.BAD_RESPONSE) from None
        except (OSError, ValueError):
            raise mb._BridgeError(mb.UNREACHABLE) from None
        finally:
            if resp is not None:
                mb._close_resp_socket(resp)

        if not 200 <= status < 300:
            raise mb._BridgeError(
                mb.STATUS_REASONS.get(status, mb.STORE_ERROR),
                available=True,
                status=status,
            )

        try:
            parsed = json.loads(raw.decode("utf-8")) if raw else {}
        except (UnicodeDecodeError, ValueError, RecursionError):
            raise mb._BridgeError(mb.BAD_RESPONSE) from None
        if not isinstance(parsed, dict):
            raise mb._BridgeError(mb.BAD_RESPONSE)
        return parsed, secrets

    # -- provider protocol ---------------------------------------------------------------------------------
    def search(self, query: str, collection: str, limit: int, allowed: tuple[str, ...]) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        payload_body = {
            "limit": limit + 1,
            "with_payload": True,
            "filter": {"must": [{"key": "text", "match": {"text": query}}]},
        }
        try:
            parsed, secrets = self._request_json(
                "POST",
                f"/collections/{urllib.parse.quote(collection, safe='')}/points/scroll",
                payload_body,
            )
        except mb._BridgeError as exc:
            if exc.available:
                return mb._failure(exc.reason, status=exc.status, collection=collection)
            return mb._absent(exc.reason)

        result = parsed.get("result")
        points = result.get("points", []) if isinstance(result, dict) else []
        if not isinstance(points, list):
            return mb._failure(mb.BAD_RESPONSE, collection=collection)

        allowed_set = frozenset(allowed)
        hits: list[dict[str, Any]] = []
        has_more = False
        for pt in points:
            if not isinstance(pt, dict):
                continue
            payload = pt.get("payload") if isinstance(pt.get("payload"), dict) else {}
            snippet = payload.get("snippet") if isinstance(payload.get("snippet"), str) else payload.get("text")
            if not isinstance(snippet, str):
                continue
            hit = mb._normalize_hit(
                {
                    "id": pt.get("id"),
                    "snippet": snippet,
                    "score": pt.get("score"),
                    "collection": payload.get("collection", collection),
                    "created_at": payload.get("created_at"),
                    "metadata": payload.get("metadata"),
                },
                collection,
                allowed_set,
                secrets,
            )
            if hit is None:
                continue
            if len(hits) < limit:
                hits.append(hit)
            else:
                has_more = True
        return {
            "available": True,
            "ok": True,
            "collection": collection,
            "query": mb.scrub_text(query, secrets),
            "limit": limit,
            "count": len(hits),
            "truncated": has_more,
            "hits": hits,
        }

    def stats(self, collection: str | None, allowed: tuple[str, ...]) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        names = (collection,) if collection is not None else allowed
        collections: list[dict[str, Any]] = []
        for name in names:
            try:
                parsed, secrets = self._request_json(
                    "GET",
                    f"/collections/{urllib.parse.quote(name, safe='')}",
                )
            except mb._BridgeError as exc:
                if exc.available:
                    return mb._failure(exc.reason, status=exc.status, collection=collection)
                return mb._absent(exc.reason)
            result = parsed.get("result") if isinstance(parsed.get("result"), dict) else {}
            status = result.get("status") if isinstance(result.get("status"), str) else "unknown"
            points_count = result.get("points_count") if isinstance(result.get("points_count"), int) else 0
            collections.append(
                mb._normalize_collection_stat(
                    name,
                    {
                        "status": status,
                        "backend": "qdrant",
                        "points_count": points_count,
                        "healthy": status == "green",
                    },
                    secrets,
                )
            )
        all_green = all(c.get("healthy", False) for c in collections)
        return {
            "available": True,
            "ok": True,
            "collection": collection,
            "allowed_collections": list(allowed),
            "collections": collections,
            "status": "green" if all_green else "degraded",
            "backend": "qdrant",
            "healthy": all_green,
            "total_points": sum(c.get("points_count", 0) for c in collections),
        }

    def remember(self, text: str, collection: str, metadata: dict[str, Any] | None) -> dict[str, Any]:
        from hub_mcp import memory_bridge as mb

        if not self._write_enabled():
            return mb._absent(mb.WRITE_DISABLED)
        if not isinstance(text, str) or not text.strip() or _CTRL_RE.search(text):
            raise ValueError(f"text must be a string of 1 to {MAX_TEXT_CHARS} characters with no control characters")
        if metadata is not None and not isinstance(metadata, dict):
            raise ValueError("metadata must be an object or null")
        try:
            base, netloc = self._base_url()
            _key, key_secrets = self._read_api_key()
        except mb._BridgeError as exc:
            return mb._absent(exc.reason)
        secrets = tuple(sorted({s for s in (*key_secrets, base, netloc) if s}, key=len, reverse=True))
        original = text.strip()
        if len(original) > MAX_TEXT_CHARS:
            raise ValueError(f"text must be at most {MAX_TEXT_CHARS} characters")
        clean = mb.scrub_text(original, secrets)
        meta = mb._sanitize_metadata(metadata or {}, secrets)
        now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        pid = str(uuid.uuid4())
        body = {
            "points": [
                {
                    "id": pid,
                    "vector": {},
                    "payload": {
                        "text": clean,
                        "collection": collection,
                        "metadata": meta,
                        "created_at": now,
                    },
                }
            ]
        }
        try:
            self._request_json(
                "PUT",
                f"/collections/{urllib.parse.quote(collection, safe='')}/points?wait=true",
                body,
            )
        except mb._BridgeError as exc:
            if exc.available:
                return mb._failure(exc.reason, status=exc.status, collection=collection)
            return mb._absent(exc.reason)
        return {
            "available": True,
            "ok": True,
            "id": pid,
            "collection": collection,
            "stored_chars": len(clean),
            "redacted": clean != original,
        }
