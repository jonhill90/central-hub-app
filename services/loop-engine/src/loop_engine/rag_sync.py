"""Idempotent Markdown corpus sync to `POST /workbench/rag/ingest`. Standard library only.

    python -m loop_engine rag-sync --url https://hub.example --token-file /path/to/token \\
        --root central-hub:docs=/path/to/central-hub/docs \\
        --root agent-notebook:01-notes=/path/to/agent-notebook/01-notes

Walks each `--root PREFIX=DIR` deterministically (sorted relative `.md` paths), ignoring hidden
directories (such as `.git` and `.obsidian`) and refusing any symlink whose resolved target escapes
its root directory. Posts each document as `{"source_ref", "title", "text"}` with a bearer token
read from `--token-file` or `--token-env` (never printed or logged).

Exit codes:
  0  all documents ingested or cleanly skipped (`created`, `unchanged`, `skipped_*`, or `--dry-run`)
  1  one or more HTTP or transport failures occurred (`failed > 0`)
  2  usage or configuration error (missing URL/token/root, bad URL scheme, unreadable root/token)
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import stat
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Sequence

DEFAULT_TIMEOUT = 30.0
DEFAULT_MAX_CHARS = 195_000
MAX_TITLE = 512
MAX_SOURCE_REF = 2048
MAX_ERROR_BODY = 4096

ENV_NAME = re.compile(r"^[A-Z_][A-Z0-9_]{0,127}$")
_FM_TITLE = re.compile(r"^title[ \t]*:[ \t]*(.*)$")
_H1 = re.compile(r"^#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$")
_FENCE = re.compile(r"^[ \t]*(```+|~~~+)")
_DOUBLE_ESCAPE = re.compile(r"\\([\\\"'nt])")
_YAML_EMPTY = frozenset({"|", ">", "|-", ">-", "|+", ">+", "null", "~", "Null", "NULL"})


class RagSyncUsageError(Exception):
    """A CLI usage or configuration error (exit 2); never carries secret values."""


@dataclass(frozen=True)
class RootSpec:
    prefix: str
    directory: Path


@dataclass(frozen=True)
class DiscoveredFile:
    source_ref: str
    path: Path
    rel_posix: str


@dataclass
class SyncSummary:
    created: int = 0
    unchanged: int = 0
    skipped_credential: int = 0
    skipped_oversize: int = 0
    skipped_invalid: int = 0
    failed: int = 0
    would_send: int = 0
    dry_run: bool = False
    errors: list[tuple[str, str]] = field(default_factory=list)

    @property
    def total(self) -> int:
        if self.dry_run:
            return (
                self.would_send
                + self.skipped_credential
                + self.skipped_oversize
                + self.skipped_invalid
                + self.failed
            )
        return (
            self.created
            + self.unchanged
            + self.skipped_credential
            + self.skipped_oversize
            + self.skipped_invalid
            + self.failed
        )

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "created": self.created,
            "unchanged": self.unchanged,
            "skipped_credential": self.skipped_credential,
            "skipped_oversize": self.skipped_oversize,
            "skipped_invalid": self.skipped_invalid,
            "failed": self.failed,
            "total": self.total,
        }
        if self.dry_run:
            out["dry_run"] = True
            out["would_send"] = self.would_send
        return out


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse HTTP redirects so bearer tokens are never forwarded elsewhere."""

    def http_error_302(self, req: Any, fp: Any, code: int, msg: str, headers: Any) -> Any:
        raise urllib.error.HTTPError(req.full_url, code, "redirect refused", headers, fp)

    http_error_301 = http_error_303 = http_error_307 = http_error_308 = http_error_302


def _has_control_chars(value: str) -> bool:
    return any(unicodedata.category(ch) in ("Cc", "Cs") for ch in value)


def _valid_source_ref(source_ref: str) -> bool:
    if not 1 <= len(source_ref) <= MAX_SOURCE_REF or _has_control_chars(source_ref):
        return False
    try:
        source_ref.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True


def format_source_ref(prefix: str, rel_posix: str) -> str:
    """Join a root prefix and relative POSIX path preserving `:` / `/` authority markers."""
    rel = rel_posix.lstrip("/")
    if prefix.endswith(":"):
        return f"{prefix}{rel}"
    clean_prefix = prefix.rstrip("/")
    return f"{clean_prefix}/{rel}"


def parse_root(spec: str) -> RootSpec:
    """Parse one `--root PREFIX=DIR` specification and verify that DIR is an existing directory."""
    if "=" not in spec:
        raise RagSyncUsageError("--root takes PREFIX=DIR")
    prefix, raw_dir = spec.split("=", 1)
    prefix = prefix.strip()
    raw_dir = raw_dir.strip()
    if not prefix or not prefix.strip("/") or _has_control_chars(prefix):
        raise RagSyncUsageError("--root PREFIX must be non-empty with no control characters")
    if not raw_dir:
        raise RagSyncUsageError("--root DIR must be non-empty")
    path = Path(os.path.expanduser(raw_dir))
    try:
        resolved = path.resolve(strict=True)
    except OSError:
        raise RagSyncUsageError(f"--root directory does not exist: {raw_dir}") from None
    if not resolved.is_dir():
        raise RagSyncUsageError(f"--root path is not a directory: {raw_dir}")
    return RootSpec(prefix=prefix, directory=resolved)


def check_url(url: str) -> str:
    """Validate `--url` is http or https with a host and no credentials, query, or fragment."""
    split = urllib.parse.urlsplit(url)
    if (
        split.scheme not in ("http", "https")
        or not split.hostname
        or split.query
        or split.fragment
        or "@" in split.netloc
    ):
        raise RagSyncUsageError("--url must be an http or https URL with a host and no user, query, or fragment")
    return url.rstrip("/")


def load_token(token_file: str | None, token_env: str | None) -> str:
    """Read and strip the bearer token from `--token-file` or `--token-env`; never leaks the value."""
    if token_file and token_env:
        raise RagSyncUsageError("pass --token-file or --token-env, not both")
    if not token_file and not token_env:
        raise RagSyncUsageError("missing bearer token: pass --token-file FILE or --token-env VAR")
    if token_file:
        path = os.path.expanduser(token_file)
        try:
            with open(path, encoding="utf-8") as handle:
                token = handle.read().strip()
        except (OSError, UnicodeDecodeError):
            raise RagSyncUsageError("--token-file cannot be read") from None
        if not token or _has_control_chars(token):
            raise RagSyncUsageError("--token-file holds no valid bearer token")
        return token
    assert token_env is not None
    if not ENV_NAME.match(token_env):
        raise RagSyncUsageError("--token-env takes the name of an environment variable, not a token")
    token = os.environ.get(token_env, "").strip()
    if not token or _has_control_chars(token):
        raise RagSyncUsageError(f"{token_env} is not set or holds no valid bearer token")
    return token


def _unescape_double(match: re.Match[str]) -> str:
    ch = match.group(1)
    if ch in ("n", "t"):
        return " "
    return ch


def _unquote_yaml_scalar(raw: str) -> str:
    value = raw.strip()
    if not value or value in _YAML_EMPTY:
        return ""
    if len(value) >= 2 and value[0] == '"' and value[-1] == '"':
        return _DOUBLE_ESCAPE.sub(_unescape_double, value[1:-1]).strip()
    if len(value) >= 2 and value[0] == "'" and value[-1] == "'":
        return value[1:-1].replace("''", "'").strip()
    return value


def _sanitize_title(raw: str) -> str:
    cleaned = "".join(" " if unicodedata.category(ch) in ("Cc", "Cs") else ch for ch in raw)
    cleaned = " ".join(cleaned.split()).strip()
    return cleaned[:MAX_TITLE]


def extract_title(text: str, fallback_stem: str) -> str | None:
    """Extract document title from YAML front-matter `title:`, else first `# ` heading, else file stem."""
    body = text.lstrip("\ufeff")
    lines = body.splitlines()
    idx = 0
    if lines and lines[0].rstrip() == "---":
        close_idx = None
        for i in range(1, len(lines)):
            stripped = lines[i].rstrip()
            if stripped in ("---", "..."):
                close_idx = i
                break
        if close_idx is not None:
            for fm_line in lines[1:close_idx]:
                match = _FM_TITLE.match(fm_line)
                if match:
                    candidate = _sanitize_title(_unquote_yaml_scalar(match.group(1)))
                    if candidate:
                        return candidate
                    break
            idx = close_idx + 1

    in_fence = False
    fence_char = ""
    fence_len = 0
    for line in lines[idx:]:
        fence_match = _FENCE.match(line)
        if fence_match:
            marker = fence_match.group(1)
            if not in_fence:
                in_fence = True
                fence_char = marker[0]
                fence_len = len(marker)
            elif marker[0] == fence_char and len(marker) >= fence_len and line.strip() == marker:
                in_fence = False
            continue
        if in_fence:
            continue
        h1_match = _H1.match(line)
        if h1_match:
            candidate = _sanitize_title(h1_match.group(1))
            if candidate:
                return candidate

    fallback = _sanitize_title(fallback_stem)
    return fallback or None


def walk_root(root: RootSpec) -> tuple[list[DiscoveredFile], int]:
    """Walk `root.directory` deterministically for `.md` files.

    Prunes hidden directories (`.git`, `.obsidian`, etc.) and symlinked directories.
    Refuses symlinked `.md` files whose resolved target escapes `root.directory` (or is broken)
    without opening them, returning `(discovered_files, skipped_invalid_count)`.
    """
    root_real = root.directory.resolve(strict=True)
    discovered: list[DiscoveredFile] = []
    skipped_invalid = 0

    for dirpath, dirnames, filenames in os.walk(root_real, followlinks=False):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if not d.startswith(".") and not os.path.islink(os.path.join(dirpath, d))
        )
        for name in sorted(filenames):
            if name.startswith(".") or not name.lower().endswith(".md"):
                continue
            full_path = Path(dirpath) / name
            rel_posix = full_path.relative_to(root_real).as_posix()
            try:
                resolved = full_path.resolve(strict=True)
            except OSError:
                skipped_invalid += 1
                continue
            if not resolved.is_relative_to(root_real) or not resolved.is_file():
                skipped_invalid += 1
                continue
            source_ref = format_source_ref(root.prefix, rel_posix)
            if not _valid_source_ref(source_ref):
                skipped_invalid += 1
                continue
            discovered.append(DiscoveredFile(source_ref=source_ref, path=resolved, rel_posix=rel_posix))

    discovered.sort(key=lambda item: item.rel_posix)
    return discovered, skipped_invalid


def _classify_http_error(status: int, error_message: str) -> tuple[str, str]:
    """Return `(bucket, error_label)` for an HTTP error response."""
    lower = error_message.lower()
    if status == 400:
        if "looks_like_a_credential" in lower or "credential" in lower:
            return "skipped_credential", "credential_rejected"
        if any(token in lower for token in ("oversize", "too large", "characters", "at most")):
            return "skipped_oversize", "oversize_rejected"
    if status == 413:
        return "skipped_oversize", "http_413"
    return "failed", f"http_{status}"


def _extract_error_message(raw_body: bytes) -> str:
    if not raw_body:
        return ""
    try:
        parsed = json.loads(raw_body.decode("utf-8", errors="replace"))
    except ValueError:
        return ""
    if isinstance(parsed, dict) and isinstance(parsed.get("error"), str):
        return parsed["error"]
    return ""


class RagIngestClient:
    """Stdlib HTTP client for `POST /workbench/rag/ingest`; never logs or prints its token."""

    def __init__(self, base_url: str, token: str, *, timeout: float = DEFAULT_TIMEOUT) -> None:
        self._base_url = check_url(base_url)
        self._endpoint = f"{self._base_url}/workbench/rag/ingest"
        self._token = token
        self._timeout = timeout
        self._opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            _NoRedirectHandler(),
        )

    def __repr__(self) -> str:
        return f"RagIngestClient({self._base_url})"

    def ingest(self, source_ref: str, title: str | None, text: str) -> tuple[str, str | None]:
        """POST one document and return `(bucket, error_label)`."""
        payload: dict[str, Any] = {"source_ref": source_ref, "text": text}
        if title is not None:
            payload["title"] = title
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        request = urllib.request.Request(
            self._endpoint,
            data=body,
            headers={
                "Authorization": f"Bearer {self._token}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
            method="POST",
        )
        try:
            with self._opener.open(request, timeout=self._timeout) as response:
                status = response.status
                response.read(MAX_ERROR_BODY)
            if status == 201:
                return "created", None
            if status == 200:
                return "unchanged", None
            return "failed", f"http_{status}"
        except urllib.error.HTTPError as err:
            try:
                raw = err.read(MAX_ERROR_BODY)
            except OSError:
                raw = b""
            finally:
                try:
                    err.close()
                except Exception:  # noqa: BLE001
                    pass
            bucket, label = _classify_http_error(err.code, _extract_error_message(raw))
            return bucket, label if bucket == "failed" else None
        except TimeoutError:
            return "failed", "timeout"
        except urllib.error.URLError as err:
            reason = err.reason
            if isinstance(reason, TimeoutError):
                return "failed", "timeout"
            return "failed", f"transport_error:{reason.__class__.__name__}"
        except OSError as err:
            return "failed", f"transport_error:{err.__class__.__name__}"


def _read_markdown(path: Path, max_chars: int) -> tuple[str | None, str | None]:
    """Read and validate a UTF-8 Markdown file with O_NOFOLLOW + bounded read. Returns `(text, skip_bucket)`."""
    max_bytes = max(max_chars * 4, 4 * 1024 * 1024)
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(path, flags)
    except OSError:
        return None, "skipped_invalid"
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            os.close(fd)
            return None, "skipped_invalid"
        if info.st_size > max_bytes:
            os.close(fd)
            return None, "skipped_oversize"
        with os.fdopen(fd, "rb") as handle:
            raw = handle.read(max_bytes + 1)
    except OSError:
        return None, "skipped_invalid"
    if len(raw) > max_bytes:
        return None, "skipped_oversize"
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        return None, "skipped_invalid"
    if "\x00" in text or not text.strip():
        return None, "skipped_invalid"
    if len(text) > max_chars:
        return None, "skipped_oversize"
    return text, None


def sync_roots(
    roots: Sequence[RootSpec],
    *,
    client: RagIngestClient | None = None,
    max_chars: int = DEFAULT_MAX_CHARS,
    dry_run: bool = False,
    poster: Callable[[str, str | None, str], tuple[str, str | None]] | None = None,
) -> SyncSummary:
    """Walk `roots` deterministically and sync Markdown files via `client` (or dry-run)."""
    summary = SyncSummary(dry_run=dry_run)
    send = poster if poster is not None else (client.ingest if client is not None else None)
    if not dry_run and send is None:
        raise RagSyncUsageError("an ingest client is required when --dry-run is not set")

    for root in roots:
        files, skipped_walk = walk_root(root)
        summary.skipped_invalid += skipped_walk
        for item in files:
            text, skip_bucket = _read_markdown(item.path, max_chars)
            if skip_bucket is not None:
                setattr(summary, skip_bucket, getattr(summary, skip_bucket) + 1)
                continue
            assert text is not None
            title = extract_title(text, item.path.stem)
            if dry_run:
                summary.would_send += 1
                continue
            assert send is not None
            bucket, error_label = send(item.source_ref, title, text)
            setattr(summary, bucket, getattr(summary, bucket) + 1)
            if bucket == "failed":
                summary.errors.append((item.source_ref, error_label or "unknown_error"))

    return summary


def add_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--url", help="loop-engine base URL (http or https); required unless --dry-run")
    parser.add_argument("--token-file", metavar="FILE", help="file holding the bearer token (stripped)")
    parser.add_argument("--token-env", metavar="VAR", help="environment variable holding the bearer token (stripped)")
    parser.add_argument(
        "--root",
        action="append",
        default=[],
        metavar="PREFIX=DIR",
        help="corpus root mapping PREFIX=DIR (repeatable); source_ref uses PREFIX/rel_path or PREFIXrel_path if PREFIX ends with ':'",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT,
        help=f"HTTP request timeout in seconds (default {int(DEFAULT_TIMEOUT)})",
    )
    parser.add_argument(
        "--max-chars",
        type=int,
        default=DEFAULT_MAX_CHARS,
        help=f"skip files longer than this many characters (default {DEFAULT_MAX_CHARS})",
    )
    parser.add_argument("--dry-run", action="store_true", help="walk and validate files without making HTTP calls")
    parser.add_argument("--json", action="store_true", help="print compact JSON summary to stdout")


def main(args: argparse.Namespace) -> int:
    try:
        if not args.root:
            raise RagSyncUsageError("at least one --root PREFIX=DIR is required")
        if not math.isfinite(args.timeout) or args.timeout <= 0:
            raise RagSyncUsageError("--timeout must be a finite number greater than 0")
        if args.max_chars < 1:
            raise RagSyncUsageError("--max-chars must be at least 1")
        roots = [parse_root(spec) for spec in args.root]
        client: RagIngestClient | None = None
        if args.dry_run:
            if args.url:
                check_url(args.url)
        else:
            if not args.url:
                raise RagSyncUsageError("--url is required unless --dry-run is set")
            base_url = check_url(args.url)
            token = load_token(args.token_file, args.token_env)
            client = RagIngestClient(base_url, token, timeout=args.timeout)
    except RagSyncUsageError as exc:
        print(f"loop-engine rag-sync: {exc}", file=sys.stderr)
        return 2

    summary = sync_roots(roots, client=client, max_chars=args.max_chars, dry_run=bool(args.dry_run))
    if args.json:
        sys.stdout.write(json.dumps(summary.to_dict(), separators=(",", ":")) + "\n")
    elif summary.dry_run:
        print(
            f"loop-engine rag-sync (dry-run): would_send={summary.would_send} "
            f"skipped_oversize={summary.skipped_oversize} skipped_invalid={summary.skipped_invalid} "
            f"total={summary.total}"
        )
    else:
        print(
            f"loop-engine rag-sync: created={summary.created} unchanged={summary.unchanged} "
            f"skipped_credential={summary.skipped_credential} skipped_oversize={summary.skipped_oversize} "
            f"skipped_invalid={summary.skipped_invalid} failed={summary.failed} total={summary.total}"
        )
    for source_ref, label in summary.errors:
        print(f"loop-engine rag-sync: failed {source_ref}: {label}", file=sys.stderr)
    return 1 if summary.failed else 0
