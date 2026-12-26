"""Opt-in 2-tool FOSS agent toolbelt for hub-mcp (SPEC-0099, D-0023).

Registered only when HUB_MCP_ENABLE_TOOLBELT is truthy ("1", "true", "yes", "on"), preserving the default
39-tool contract tested by test_tool_inventory.py and services/web/tests/hub-mcp-tools.test.ts.

Tools:
- fetch_page(url, timeout_s=10, max_bytes=1048576): SSRF-guarded HTTP/HTTPS fetch with clean markdown extraction
  (optional trafilatura when installed, stdlib HTML-to-markdown fallback) and untrusted-content framing.
- watch_video(url, max_duration_s=None, timeout_s=120): SSRF-guarded deterministic subprocess adapter wrapping
  optional yt-dlp, ffmpeg, and faster-whisper/whisper binaries with shell=False and graceful degradation.
"""

from __future__ import annotations

import hashlib
import ipaddress
import os
import re
import shutil
import socket
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path

ENABLE_ENV = "HUB_MCP_ENABLE_TOOLBELT"
ALLOWLIST_HOSTS_ENV = "HUB_MCP_TOOLBELT_ALLOW_HOSTS"

DEFAULT_TIMEOUT_S = 10.0
MAX_TIMEOUT_S = 30.0
DEFAULT_MAX_BYTES = 1024 * 1024  # 1 MiB
MAX_ALLOWED_BYTES = 4 * 1024 * 1024  # 4 MiB hard cap
MAX_REDIRECTS = 5
MAX_VIDEO_TIMEOUT_S = 300.0
DEFAULT_VIDEO_TIMEOUT_S = 120.0

_BLOCKED_NETWORKS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),  # CGNAT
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
_USER_AGENT = "hub-mcp-toolbelt/0.1 (+https://github.com/jonhill90/central-hub-app)"


def enabled() -> bool:
    """Return True only when HUB_MCP_ENABLE_TOOLBELT is explicitly set to a truthy value."""
    return os.environ.get(ENABLE_ENV, "").strip().lower() in {"1", "true", "yes", "on"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _allowlisted_hosts() -> frozenset[str]:
    raw = os.environ.get(ALLOWLIST_HOSTS_ENV, "")
    return frozenset(h.strip().lower() for h in raw.split(",") if h.strip())


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_blocked_ip(ip_obj.ipv4_mapped)
    if ip_obj.is_loopback or ip_obj.is_private or ip_obj.is_link_local or ip_obj.is_multicast or ip_obj.is_reserved or ip_obj.is_unspecified:
        return True
    return any(ip_obj in net for net in _BLOCKED_NETWORKS)


def validate_url(url: str, *, allow_hosts: frozenset[str] | None = None) -> str:
    """Validate URL scheme and block private/loopback/link-local/CGNAT/reserved destinations.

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

    allowed = _allowlisted_hosts() if allow_hosts is None else allow_hosts
    if host in allowed:
        return cleaned

    # Direct IP literal check
    try:
        ip_obj = ipaddress.ip_address(host)
    except ValueError:
        ip_obj = None
    if ip_obj is not None:
        if _is_blocked_ip(ip_obj):
            raise ValueError(f"blocked target IP address: {host}")
        return cleaned

    # Resolve DNS and verify every resolved address is public
    try:
        infos = socket.getaddrinfo(host, parsed.port or (443 if scheme == "https" else 80), type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"could not resolve host {host}: {exc}") from exc

    if not infos:
        raise ValueError(f"host resolved to no addresses: {host}")

    for info in infos:
        addr_str = info[4][0]
        try:
            resolved_ip = ipaddress.ip_address(addr_str)
        except ValueError as exc:
            raise ValueError(f"invalid resolved IP for host {host}") from exc
        if _is_blocked_ip(resolved_ip):
            raise ValueError(f"blocked resolved IP address for host {host}: {addr_str}")

    return cleaned


def _frame_untrusted(content: str) -> str:
    return f"{_UNTRUSTED_START}\n{content.strip()}\n{_UNTRUSTED_END}"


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
        compact = "\n".join(line for line in lines if line)
        return compact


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


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def fetch_page(
    url: str,
    timeout_s: float | None = None,
    max_bytes: int | None = None,
) -> dict:
    """Fetch a public HTTP/HTTPS page with SSRF guards, size cap, and untrusted-content framing."""
    initial_url = validate_url(url)

    effective_timeout = DEFAULT_TIMEOUT_S if timeout_s is None else float(timeout_s)
    if effective_timeout <= 0:
        raise ValueError("timeout_s must be positive")
    effective_timeout = min(effective_timeout, MAX_TIMEOUT_S)

    effective_max_bytes = DEFAULT_MAX_BYTES if max_bytes is None else int(max_bytes)
    if effective_max_bytes <= 0:
        raise ValueError("max_bytes must be positive")
    effective_max_bytes = min(effective_max_bytes, MAX_ALLOWED_BYTES)

    opener = urllib.request.build_opener(_NoRedirectHandler())
    current_url = initial_url
    redirects = 0
    raw_body = b""
    content_type = ""

    while True:
        req = urllib.request.Request(
            current_url,
            headers={"User-Agent": _USER_AGENT, "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1"},
            method="GET",
        )
        try:
            with opener.open(req, timeout=effective_timeout) as resp:
                status = getattr(resp, "status", 200)
                if status in (301, 302, 303, 307, 308):
                    location = resp.headers.get("Location")
                    if not location:
                        raise ValueError("redirect response missing Location header")
                    if redirects >= MAX_REDIRECTS:
                        raise ValueError(f"too many redirects (max {MAX_REDIRECTS})")
                    next_url = urllib.parse.urljoin(current_url, location)
                    current_url = validate_url(next_url)
                    redirects += 1
                    continue
                content_type = (resp.headers.get("Content-Type") or "").lower()
                raw_body = resp.read(effective_max_bytes + 1)
                if len(raw_body) > effective_max_bytes:
                    raise ValueError(f"response exceeded max_bytes ({effective_max_bytes})")
                break
        except urllib.error.HTTPError as exc:
            if exc.code in (301, 302, 303, 307, 308):
                location = exc.headers.get("Location") if exc.headers else None
                if not location:
                    raise ValueError("redirect response missing Location header") from exc
                if redirects >= MAX_REDIRECTS:
                    raise ValueError(f"too many redirects (max {MAX_REDIRECTS})") from exc
                next_url = urllib.parse.urljoin(current_url, location)
                current_url = validate_url(next_url)
                redirects += 1
                continue
            raise ValueError(f"HTTP error {exc.code} fetching url") from exc
        except urllib.error.URLError as exc:
            raise ValueError(f"network error fetching url: {exc.reason}") from exc

    sha256 = hashlib.sha256(raw_body).hexdigest()
    decoded = raw_body.decode("utf-8", errors="replace")

    if "text/plain" in content_type or "text/markdown" in content_type:
        extracted, extractor = decoded.strip(), "plain-text"
    else:
        extracted, extractor = _extract_markdown(decoded)

    return {
        "url": initial_url,
        "final_url": current_url,
        "fetched_at": _now_iso(),
        "sha256": sha256,
        "content_bytes": len(raw_body),
        "extractor": extractor,
        "markdown": _frame_untrusted(extracted),
    }


def _find_whisper_binary() -> str | None:
    for candidate in ("whisper-cli", "whisper", "faster-whisper"):
        path = shutil.which(candidate)
        if path:
            return path
    return None


def watch_video(
    url: str,
    max_duration_s: int | None = None,
    timeout_s: float | None = None,
) -> dict:
    """Deterministic video ingest adapter using yt-dlp + ffmpeg + whisper (shell=False).

    Gracefully returns status="unavailable_binary" with missing_binaries when optional CLI tools
    are absent on minimal containers.
    """
    validated_url = validate_url(url)
    fetched_at = _now_iso()

    effective_timeout = DEFAULT_VIDEO_TIMEOUT_S if timeout_s is None else float(timeout_s)
    if effective_timeout <= 0:
        raise ValueError("timeout_s must be positive")
    effective_timeout = min(effective_timeout, MAX_VIDEO_TIMEOUT_S)

    yt_dlp = shutil.which("yt-dlp")
    ffmpeg = shutil.which("ffmpeg")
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
            "-f",
            "mp4/best",
            "-o",
            str(video_path),
            "--",
            validated_url,
        ]
        try:
            dl = subprocess.run(yt_argv, shell=False, capture_output=True, text=True, timeout=effective_timeout, check=False)
        except subprocess.TimeoutExpired:
            return {
                "url": validated_url,
                "duration_s": None,
                "fetched_at": fetched_at,
                "sha256": None,
                "transcript_segments": [],
                "keyframe_timestamps": [],
                "summary_ready": False,
                "status": "error",
                "missing_binaries": [],
                "error": "yt-dlp timed out",
            }
        if dl.returncode != 0 or not video_path.exists():
            return {
                "url": validated_url,
                "duration_s": None,
                "fetched_at": fetched_at,
                "sha256": None,
                "transcript_segments": [],
                "keyframe_timestamps": [],
                "summary_ready": False,
                "status": "error",
                "missing_binaries": [],
                "error": (dl.stderr or "yt-dlp failed").strip()[:400],
            }

        sha256 = hashlib.sha256(video_path.read_bytes()).hexdigest()

        # Extract audio track for transcription
        ff_audio_argv = [ffmpeg, "-y", "-i", str(video_path)]
        if max_duration_s is not None and max_duration_s > 0:
            ff_audio_argv.extend(["-t", str(int(max_duration_s))])
        ff_audio_argv.extend(["-vn", "-ac", "1", "-ar", "16000", str(audio_path)])
        subprocess.run(ff_audio_argv, shell=False, capture_output=True, text=True, timeout=effective_timeout, check=False)

        # Extract sparse keyframes (1 frame every 30s)
        ff_frames_argv = [ffmpeg, "-y", "-i", str(video_path)]
        if max_duration_s is not None and max_duration_s > 0:
            ff_frames_argv.extend(["-t", str(int(max_duration_s))])
        ff_frames_argv.extend(["-vf", "fps=1/30", str(frames_dir / "kf_%04d.jpg")])
        subprocess.run(ff_frames_argv, shell=False, capture_output=True, text=True, timeout=effective_timeout, check=False)

        keyframe_files = sorted(frames_dir.glob("kf_*.jpg"))
        keyframe_timestamps = [idx * 30.0 for idx in range(len(keyframe_files))]

        # Run whisper CLI (best-effort deterministic argv)
        whisper_argv = [whisper_bin, str(audio_path), "--output_format", "txt", "--output_dir", str(tmp)]
        tr = subprocess.run(whisper_argv, shell=False, capture_output=True, text=True, timeout=effective_timeout, check=False)
        transcript_segments: list[dict] = []
        txt_path = tmp / "audio.txt"
        if tr.returncode == 0 and txt_path.exists():
            text = txt_path.read_text(encoding="utf-8", errors="replace").strip()
            if text:
                transcript_segments.append({"start_s": 0.0, "end_s": None, "text": text})
        elif tr.stdout and tr.stdout.strip():
            transcript_segments.append({"start_s": 0.0, "end_s": None, "text": tr.stdout.strip()})

        duration_s = float(keyframe_timestamps[-1]) if keyframe_timestamps else None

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
