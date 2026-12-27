"""Opt-in 2-tool FOSS agent toolbelt for hub-mcp (SPEC-0099, D-0023).

Registered only when HUB_MCP_ENABLE_TOOLBELT is truthy ("1", "true", "yes", "on"), preserving the default
39-tool contract tested by test_tool_inventory.py and services/web/tests/hub-mcp-tools.test.ts.

Tools:
- fetch_page(url, timeout_s=10, max_bytes=1048576): SSRF-guarded HTTP/HTTPS fetch with DNS-pinning (anti-rebinding),
  end-to-end monotonic deadline, clean markdown extraction (optional trafilatura when installed, stdlib HTML-to-markdown
  fallback), and escaped untrusted-content framing.
- watch_video(url, max_duration_s=None, timeout_s=120): SSRF-guarded deterministic subprocess adapter wrapping
  optional yt-dlp, ffmpeg/ffprobe, and faster-whisper/whisper binaries with shell=False, streaming SHA-256,
  honest exit-code/duration checks, and graceful degradation.
"""

from __future__ import annotations

import hashlib
import http.client
import ipaddress
import os
import re
import shutil
import socket
import ssl
import subprocess
import tempfile
import time
import urllib.parse
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

ENABLE_ENV = "HUB_MCP_ENABLE_TOOLBELT"
ALLOWLIST_HOSTS_ENV = "HUB_MCP_TOOLBELT_ALLOW_HOSTS"
EGRESS_PROXY_ENV = "HUB_MCP_TOOLBELT_EGRESS_PROXY"
REQUIRE_PROXY_ENV = "HUB_MCP_WATCH_VIDEO_REQUIRE_PROXY"
MAX_FILESIZE_ENV = "HUB_MCP_WATCH_VIDEO_MAX_FILESIZE"

DEFAULT_TIMEOUT_S = 10.0
MAX_TIMEOUT_S = 30.0
DEFAULT_MAX_BYTES = 1024 * 1024  # 1 MiB
MAX_ALLOWED_BYTES = 4 * 1024 * 1024  # 4 MiB hard cap
READ_CHUNK_BYTES = 65536  # 64 KiB
MAX_REDIRECTS = 5
MAX_VIDEO_TIMEOUT_S = 300.0
DEFAULT_VIDEO_TIMEOUT_S = 120.0
DEFAULT_MAX_FILESIZE = "100M"

_BLOCKED_NETWORKS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.IPv4Network((10 << 24, 8)),  # RFC1918 class A
    ipaddress.IPv4Network(((100 << 24) | (64 << 16), 10)),  # RFC 6598 CGNAT
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),  # link-local
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("224.0.0.0/4"),  # multicast
    ipaddress.ip_network("240.0.0.0/4"),  # reserved
    ipaddress.ip_network("::/128"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),  # IPv6 ULA
    ipaddress.ip_network("fe80::/10"),  # IPv6 link-local
    ipaddress.ip_network("ff00::/8"),  # IPv6 multicast
)

_ALLOWED_SCHEMES = frozenset({"http", "https"})
_UNTRUSTED_START = "[UNTRUSTED WEB CONTENT]"
_UNTRUSTED_END = "[/UNTRUSTED WEB CONTENT]"
_UNTRUSTED_TAG_RE = re.compile(r"\[/?UNTRUSTED\s+WEB\s+CONTENT\]", re.IGNORECASE)
_USER_AGENT = "hub-mcp-toolbelt/0.1 (+https://github.com/jonhill90/central-hub-app)"
_FILESIZE_RE = re.compile(r"^\d+[KMG]?$", re.IGNORECASE)


def enabled() -> bool:
    """Return True only when HUB_MCP_ENABLE_TOOLBELT is explicitly set to a truthy value."""
    return os.environ.get(ENABLE_ENV, "").strip().lower() in {"1", "true", "yes", "on"}


def _is_truthy(val: str) -> bool:
    return val.strip().lower() in {"1", "true", "yes", "on"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _allowlisted_hosts() -> frozenset[str]:
    raw = os.environ.get(ALLOWLIST_HOSTS_ENV, "")
    return frozenset(h.strip().lower() for h in raw.split(",") if h.strip())


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_blocked_ip(ip_obj.ipv4_mapped)
    if (
        ip_obj.is_loopback
        or ip_obj.is_private
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    ):
        return True
    return any(ip_obj in net for net in _BLOCKED_NETWORKS)


def _resolve_and_validate_url(url: str, *, allow_hosts: frozenset[str] | None = None) -> tuple[str, str, int, str, str]:
    """Validate URL scheme, resolve DNS, block private IPs, and return pinned connection info.

    Returns (cleaned_url, scheme, port, hostname, pinned_ip).
    Raises ValueError on disallowed scheme, missing host, unresolvable host, or blocked IP.
    """
    if not isinstance(url, str) or not url.strip():
        raise ValueError("url must be a non-empty string")
    cleaned = url.strip()
    parsed = urllib.parse.urlparse(cleaned)
    scheme = (parsed.scheme or "").lower()
    if scheme not in _ALLOWED_SCHEMES:
        raise ValueError(f"disallowed URL scheme: {scheme or '<empty>'}")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise ValueError("url must include a hostname")
    port = parsed.port or (443 if scheme == "https" else 80)

    allowed = _allowlisted_hosts() if allow_hosts is None else allow_hosts
    is_allowlisted = host in allowed

    # Direct IP literal check
    try:
        ip_obj = ipaddress.ip_address(host)
    except ValueError:
        ip_obj = None
    if ip_obj is not None:
        if not is_allowlisted and _is_blocked_ip(ip_obj):
            raise ValueError(f"blocked target IP address: {host}")
        return cleaned, scheme, port, host, str(ip_obj)

    # Resolve DNS and verify every resolved address is public (unless host is allowlisted)
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"could not resolve host {host}: {exc}") from exc

    if not infos:
        raise ValueError(f"host resolved to no addresses: {host}")

    pinned_ip: str | None = None
    for info in infos:
        addr_str = info[4][0]
        try:
            resolved_ip = ipaddress.ip_address(addr_str)
        except ValueError as exc:
            raise ValueError(f"invalid resolved IP for host {host}") from exc
        if not is_allowlisted and _is_blocked_ip(resolved_ip):
            raise ValueError(f"blocked resolved IP address for host {host}: {addr_str}")
        if pinned_ip is None:
            pinned_ip = str(resolved_ip)

    assert pinned_ip is not None
    return cleaned, scheme, port, host, pinned_ip


def validate_url(url: str, *, allow_hosts: frozenset[str] | None = None) -> str:
    """Validate URL scheme and block private/loopback/link-local/CGNAT/reserved destinations."""
    cleaned, _scheme, _port, _host, _ip = _resolve_and_validate_url(url, allow_hosts=allow_hosts)
    return cleaned


def _frame_untrusted(content: str) -> str:
    """Neutralize any embedded framing delimiters before wrapping content as untrusted."""
    def _escape_tag(match: re.Match[str]) -> str:
        raw = match.group(0)
        return "[/UNTRUSTED_WEB_CONTENT_ESCAPED]" if raw.startswith("[/") else "[UNTRUSTED_WEB_CONTENT_ESCAPED]"

    sanitized = _UNTRUSTED_TAG_RE.sub(_escape_tag, content.strip())
    return f"{_UNTRUSTED_START}\n{sanitized}\n{_UNTRUSTED_END}"


class _SimpleHTMLToMarkdown(HTMLParser):
    """Minimal stdlib HTML-to-markdown extractor for minimal containers without trafilatura."""

    _SKIP_TAGS = frozenset({"script", "style", "noscript", "svg", "template"})
    _BLOCK_TAGS = frozenset({"p", "div", "section", "article", "header", "footer", "main", "br", "tr"})
    _HEADING_TAGS = {"h1": "# ", "h2": "## ", "h3": "### ", "h4": "#### ", "h5": "##### ", "h6": "###### "}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []
        self._href_stack: list[str | None] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS:
            self._skip_depth += 1
            return
        if self._skip_depth:
            return
        if t in self._HEADING_TAGS:
            self._parts.append("\n" + self._HEADING_TAGS[t])
        elif t == "li":
            self._parts.append("\n- ")
        elif t in self._BLOCK_TAGS:
            self._parts.append("\n")
        elif t == "a":
            href = dict(attrs).get("href")
            self._href_stack.append(href)
            self._parts.append("[")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in self._SKIP_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
            return
        if self._skip_depth:
            return
        if t in self._HEADING_TAGS or t in self._BLOCK_TAGS or t == "li":
            self._parts.append("\n")
        elif t == "a" and self._href_stack:
            href = self._href_stack.pop()
            if href and href.lower().startswith(("http://", "https://")):
                self._parts.append(f"]({href})")
            else:
                self._parts.append("]")

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        self._parts.append(data)

    def get_markdown(self) -> str:
        raw = "".join(self._parts)
        lines = [re.sub(r"[ \t]+", " ", line).strip() for line in raw.splitlines()]
        return "\n".join(line for line in lines if line)


def _extract_markdown(html_text: str) -> tuple[str, str]:
    """Extract clean markdown using optional trafilatura, falling back to stdlib HTML parser."""
    try:
        import trafilatura  # type: ignore[import-not-found]
    except ImportError:
        trafilatura = None

    if trafilatura is not None:
        extracted = trafilatura.extract(
            html_text,
            output_format="markdown",
            include_links=True,
            include_tables=True,
        )
        if extracted:
            return extracted, "trafilatura"

    parser = _SimpleHTMLToMarkdown()
    parser.feed(html_text)
    parser.close()
    return parser.get_markdown(), "stdlib-html"


class _PinnedHTTPConnection(http.client.HTTPConnection):
    """HTTPConnection that dials a pre-validated IP literal to prevent DNS rebinding."""

    def __init__(self, pinned_ip: str, port: int, timeout: float):
        super().__init__(host=pinned_ip, port=port, timeout=timeout)
        self.pinned_ip = pinned_ip

    def connect(self) -> None:
        self.sock = socket.create_connection((self.pinned_ip, self.port), self.timeout, self.source_address)


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPSConnection that dials a pre-validated IP while preserving TLS SNI and cert hostname verification."""

    def __init__(self, pinned_ip: str, port: int, server_hostname: str, timeout: float):
        ctx = ssl.create_default_context()
        super().__init__(host=pinned_ip, port=port, timeout=timeout, context=ctx)
        self.pinned_ip = pinned_ip
        self.server_hostname = server_hostname

    def connect(self) -> None:
        raw_sock = socket.create_connection((self.pinned_ip, self.port), self.timeout, self.source_address)
        self.sock = self._context.wrap_socket(raw_sock, server_hostname=self.server_hostname)


def _remaining_timeout(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ValueError("timeout exceeded fetching url")
    return remaining


def _open_pinned_connection(scheme: str, pinned_ip: str, port: int, hostname: str, timeout: float):
    if scheme == "https":
        return _PinnedHTTPSConnection(pinned_ip, port, server_hostname=hostname, timeout=timeout)
    return _PinnedHTTPConnection(pinned_ip, port, timeout=timeout)


def _request_target(parsed: urllib.parse.SplitResult | urllib.parse.ParseResult) -> str:
    path = parsed.path or "/"
    if parsed.query:
        return f"{path}?{parsed.query}"
    return path


_ZERO_WIDTH_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]")
_PROMPT_INJECTION_LINE_RE = re.compile(
    r"(?i)^\s*(?:ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?"
    r"|disregard\s+(?:all\s+)?(?:previous|prior|system)\s+instructions?"
    r"|system\s+override\s*:"
    r"|you\s+are\s+now\s+in\s+(?:developer|jailbreak|dan)\s+mode"
    r"|<\s*/?\s*(?:system|instructions|prompt|tool_call)\b[^>]*>)"
)


def _sanitize_fetched_text(text: str, *, source: str) -> tuple[str, dict]:
    """Sanitize fetched page text via loop_engine.tool_sanitizer (or stdlib fallback) before agent context."""
    try:
        from loop_engine.tool_sanitizer import sanitize_text  # type: ignore[import-not-found]

        res = sanitize_text(text, source=source)
        return res.text, {
            "sanitized": res.sanitized,
            "stripped_directives": res.stripped_directives,
            "stripped_tags": res.stripped_tags,
            "stripped_zero_width": res.stripped_zero_width,
            "risk_score": res.risk_score,
            "findings": list(res.findings),
            "source": "hub_mcp.fetch_page",
        }
    except ImportError:
        cleaned_zw, zw_count = _ZERO_WIDTH_RE.subn("", text)
        kept: list[str] = []
        stripped_directives = 0
        for line in cleaned_zw.splitlines():
            if _PROMPT_INJECTION_LINE_RE.search(line):
                stripped_directives += 1
                continue
            kept.append(line)
        sanitized = "\n".join(kept)
        risk = min(1.0, stripped_directives * 0.35 + (0.15 if zw_count else 0.0))
        return sanitized, {
            "sanitized": True,
            "stripped_directives": stripped_directives,
            "stripped_tags": 0,
            "stripped_zero_width": zw_count,
            "risk_score": round(risk, 2),
            "findings": ["prompt_injection_directive"] if stripped_directives else [],
            "source": "hub_mcp.fetch_page",
        }


def fetch_page(
    url: str,
    timeout_s: float | None = None,
    max_bytes: int | None = None,
) -> dict:
    """Fetch a public HTTP/HTTPS page with DNS-pinned SSRF guards, monotonic deadline, size cap, and untrusted framing."""
    effective_timeout = DEFAULT_TIMEOUT_S if timeout_s is None else float(timeout_s)
    if effective_timeout <= 0:
        raise ValueError("timeout_s must be positive")
    effective_timeout = min(effective_timeout, MAX_TIMEOUT_S)

    effective_max_bytes = DEFAULT_MAX_BYTES if max_bytes is None else int(max_bytes)
    if effective_max_bytes <= 0:
        raise ValueError("max_bytes must be positive")
    effective_max_bytes = min(effective_max_bytes, MAX_ALLOWED_BYTES)

    deadline = time.monotonic() + effective_timeout
    initial_url, scheme, port, hostname, pinned_ip = _resolve_and_validate_url(url)
    current_url = initial_url
    redirects = 0
    raw_body = b""
    content_type = ""

    while True:
        remaining = _remaining_timeout(deadline)
        parsed = urllib.parse.urlparse(current_url)
        host_header = hostname if port in (80, 443) else f"{hostname}:{port}"
        headers = {
            "Host": host_header,
            "User-Agent": _USER_AGENT,
            "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
            "Connection": "close",
        }
        conn = _open_pinned_connection(scheme, pinned_ip, port, hostname, remaining)
        try:
            conn.request("GET", _request_target(parsed), headers=headers)
            resp = conn.getresponse()
            status = resp.status
            if status in (301, 302, 303, 307, 308):
                location = resp.getheader("Location")
                if not location:
                    raise ValueError("redirect response missing Location header")
                if redirects >= MAX_REDIRECTS:
                    raise ValueError(f"too many redirects (max {MAX_REDIRECTS})")
                next_url = urllib.parse.urljoin(current_url, location)
                current_url, scheme, port, hostname, pinned_ip = _resolve_and_validate_url(next_url)
                redirects += 1
                continue
            if status >= 400:
                raise ValueError(f"HTTP error {status} fetching url")
            content_type = (resp.getheader("Content-Type") or "").lower()
            chunks: list[bytes] = []
            total = 0
            while True:
                chunk_timeout = _remaining_timeout(deadline)
                if getattr(conn, "sock", None) is not None:
                    conn.sock.settimeout(chunk_timeout)
                chunk = resp.read(min(READ_CHUNK_BYTES, effective_max_bytes - total + 1))
                _remaining_timeout(deadline)
                if not chunk:
                    break
                total += len(chunk)
                if total > effective_max_bytes:
                    raise ValueError(f"response exceeded max_bytes ({effective_max_bytes})")
                chunks.append(chunk)
            raw_body = b"".join(chunks)
            break
        except (socket.timeout, TimeoutError) as exc:
            raise ValueError("timeout exceeded fetching url") from exc
        except (OSError, http.client.HTTPException) as exc:
            raise ValueError(f"network error fetching url: {exc}") from exc
        finally:
            conn.close()

    sha256 = hashlib.sha256(raw_body).hexdigest()
    decoded = raw_body.decode("utf-8", errors="replace")

    if "text/plain" in content_type or "text/markdown" in content_type:
        extracted, extractor = decoded.strip(), "plain-text"
    else:
        extracted, extractor = _extract_markdown(decoded)

    sanitized_text, sanitization = _sanitize_fetched_text(extracted, source=f"hub_mcp.fetch_page:{current_url[:120]}")

    return {
        "url": initial_url,
        "final_url": current_url,
        "fetched_at": _now_iso(),
        "sha256": sha256,
        "content_bytes": len(raw_body),
        "extractor": extractor,
        "sanitized_text": sanitized_text,
        "sanitization": sanitization,
        "markdown": _frame_untrusted(sanitized_text),
    }


def _find_whisper_binary() -> str | None:
    for candidate in ("whisper-cli", "whisper", "faster-whisper"):
        path = shutil.which(candidate)
        if path:
            return path
    return None


def _stream_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(READ_CHUNK_BYTES):
            h.update(chunk)
    return h.hexdigest()


def _error_result(url: str, fetched_at: str, error: str, *, missing_binaries: list[str] | None = None) -> dict:
    return {
        "url": url,
        "duration_s": None,
        "fetched_at": fetched_at,
        "sha256": None,
        "transcript_segments": [],
        "keyframe_timestamps": [],
        "summary_ready": False,
        "status": "error",
        "missing_binaries": missing_binaries or [],
        "error": error[:400],
    }


def _run_checked(argv: list[str], timeout_s: float, step_name: str) -> tuple[subprocess.CompletedProcess[str] | None, str | None]:
    try:
        proc = subprocess.run(argv, shell=False, capture_output=True, text=True, timeout=timeout_s, check=False)
        return proc, None
    except subprocess.TimeoutExpired:
        return None, f"{step_name} timed out"


def _probe_duration_s(ffprobe: str | None, video_path: Path, timeout_s: float) -> tuple[float | None, str | None]:
    if not ffprobe:
        return None, None
    argv = [
        ffprobe,
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(video_path),
    ]
    proc, err = _run_checked(argv, timeout_s, "ffprobe")
    if err is not None:
        return None, err
    assert proc is not None
    if proc.returncode != 0:
        return None, None
    raw = (proc.stdout or "").strip()
    try:
        val = float(raw)
        return (val if val >= 0 else None), None
    except ValueError:
        return None, None


def watch_video(
    url: str,
    max_duration_s: int | None = None,
    timeout_s: float | None = None,
) -> dict:
    """Deterministic video ingest adapter using yt-dlp + ffmpeg/ffprobe + whisper (shell=False).

    Gracefully returns status="unavailable_binary" with missing_binaries when optional CLI tools
    are absent on minimal containers.
    """
    validated_url = validate_url(url)
    fetched_at = _now_iso()

    effective_timeout = DEFAULT_VIDEO_TIMEOUT_S if timeout_s is None else float(timeout_s)
    if effective_timeout <= 0:
        raise ValueError("timeout_s must be positive")
    effective_timeout = min(effective_timeout, MAX_VIDEO_TIMEOUT_S)

    proxy = os.environ.get(EGRESS_PROXY_ENV, "").strip()
    if _is_truthy(os.environ.get(REQUIRE_PROXY_ENV, "")) and not proxy:
        return _error_result(validated_url, fetched_at, f"{REQUIRE_PROXY_ENV} is set but {EGRESS_PROXY_ENV} is empty")

    max_filesize = os.environ.get(MAX_FILESIZE_ENV, DEFAULT_MAX_FILESIZE).strip() or DEFAULT_MAX_FILESIZE
    if not _FILESIZE_RE.match(max_filesize):
        return _error_result(validated_url, fetched_at, f"invalid {MAX_FILESIZE_ENV}: {max_filesize}")

    yt_dlp = shutil.which("yt-dlp")
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    whisper_bin = _find_whisper_binary()

    missing: list[str] = []
    if not yt_dlp:
        missing.append("yt-dlp")
    if not ffmpeg:
        missing.append("ffmpeg")
    if not whisper_bin:
        missing.append("whisper")

    if missing:
        return {
            "url": validated_url,
            "duration_s": None,
            "fetched_at": fetched_at,
            "sha256": None,
            "transcript_segments": [],
            "keyframe_timestamps": [],
            "summary_ready": False,
            "status": "unavailable_binary",
            "missing_binaries": missing,
        }

    with tempfile.TemporaryDirectory(prefix="hub_mcp_video_") as tmpdir:
        tmp = Path(tmpdir)
        video_path = tmp / "input.mp4"
        audio_path = tmp / "audio.wav"
        frames_dir = tmp / "frames"
        frames_dir.mkdir(exist_ok=True)

        yt_argv = [
            yt_dlp,
            "--no-playlist",
            "--no-exec",
            "--max-filesize",
            max_filesize,
        ]
        if proxy:
            yt_argv.extend(["--proxy", proxy])
        yt_argv.extend(["-f", "mp4/best", "-o", str(video_path), "--", validated_url])

        dl, err = _run_checked(yt_argv, effective_timeout, "yt-dlp")
        if err is not None:
            return _error_result(validated_url, fetched_at, err)
        assert dl is not None
        if dl.returncode != 0 or not video_path.exists():
            return _error_result(validated_url, fetched_at, (dl.stderr or "yt-dlp failed").strip())

        sha256 = _stream_sha256(video_path)

        duration_s, probe_err = _probe_duration_s(ffprobe, video_path, effective_timeout)
        if probe_err is not None:
            return _error_result(validated_url, fetched_at, probe_err)

        # Extract audio track for transcription
        ff_audio_argv = [ffmpeg, "-y", "-i", str(video_path)]
        if max_duration_s is not None and max_duration_s > 0:
            ff_audio_argv.extend(["-t", str(int(max_duration_s))])
        ff_audio_argv.extend(["-vn", "-ac", "1", "-ar", "16000", str(audio_path)])
        ff_audio, err = _run_checked(ff_audio_argv, effective_timeout, "ffmpeg-audio")
        if err is not None:
            return _error_result(validated_url, fetched_at, err)
        assert ff_audio is not None
        if ff_audio.returncode != 0:
            return _error_result(validated_url, fetched_at, (ff_audio.stderr or "ffmpeg audio extraction failed").strip())

        # Extract sparse keyframes (1 frame every 30s)
        ff_frames_argv = [ffmpeg, "-y", "-i", str(video_path)]
        if max_duration_s is not None and max_duration_s > 0:
            ff_frames_argv.extend(["-t", str(int(max_duration_s))])
        ff_frames_argv.extend(["-vf", "fps=1/30", str(frames_dir / "kf_%04d.jpg")])
        ff_frames, err = _run_checked(ff_frames_argv, effective_timeout, "ffmpeg-frames")
        if err is not None:
            return _error_result(validated_url, fetched_at, err)
        assert ff_frames is not None
        if ff_frames.returncode != 0:
            return _error_result(validated_url, fetched_at, (ff_frames.stderr or "ffmpeg keyframe extraction failed").strip())

        keyframe_files = sorted(frames_dir.glob("kf_*.jpg"))
        keyframe_timestamps = [idx * 30.0 for idx in range(len(keyframe_files))]

        # Run whisper CLI (check exit code strictly; never treat failed stdout as transcript)
        whisper_argv = [whisper_bin, str(audio_path), "--output_format", "txt", "--output_dir", str(tmp)]
        tr, err = _run_checked(whisper_argv, effective_timeout, "whisper")
        if err is not None:
            return _error_result(validated_url, fetched_at, err)
        assert tr is not None
        if tr.returncode != 0:
            return _error_result(validated_url, fetched_at, (tr.stderr or "whisper transcription failed").strip())

        transcript_segments: list[dict] = []
        txt_path = tmp / "audio.txt"
        if txt_path.exists():
            text = txt_path.read_text(encoding="utf-8", errors="replace").strip()
            if text:
                transcript_segments.append({"start_s": 0.0, "end_s": None, "text": text})
        elif tr.stdout and tr.stdout.strip():
            transcript_segments.append({"start_s": 0.0, "end_s": None, "text": tr.stdout.strip()})

        return {
            "url": validated_url,
            "duration_s": duration_s,
            "fetched_at": fetched_at,
            "sha256": sha256,
            "transcript_segments": transcript_segments,
            "keyframe_timestamps": keyframe_timestamps,
            "summary_ready": bool(transcript_segments),
            "status": "ok",
            "missing_binaries": [],
        }
