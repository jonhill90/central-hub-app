"""Tests for SPEC-0099 / D-0023: opt-in 2-tool FOSS agent toolbelt (fetch_page, watch_video)."""

from __future__ import annotations

import hashlib
import io
import socket
import urllib.error
from pathlib import Path
from unittest.mock import MagicMock

import pytest

from hub_mcp import server, toolbelt


def _fake_addrinfo(ip: str):
    family = socket.AF_INET6 if ":" in ip else socket.AF_INET
    return [(family, socket.SOCK_STREAM, 6, "", (ip, 80))]


class _FakeResponse:
    def __init__(self, body: bytes, status: int = 200, headers: dict[str, str] | None = None):
        self._buf = io.BytesIO(body)
        self.status = status
        self.headers = headers or {"Content-Type": "text/html; charset=utf-8"}

    def read(self, n: int = -1) -> bytes:
        return self._buf.read(n)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_toolbelt_disabled_by_default(monkeypatch):
    monkeypatch.delenv(toolbelt.ENABLE_ENV, raising=False)
    assert toolbelt.enabled() is False
    monkeypatch.setenv(toolbelt.ENABLE_ENV, "1")
    assert toolbelt.enabled() is True


@pytest.mark.parametrize(
    "bad_url",
    [
        "",
        "   ",
        "file:///etc/passwd",
        "gopher://example.com/1",
        "ftp://example.com/file",
        "javascript:alert(1)",
        "http://127.0.0.1/admin",
        "http://127.0.0.2:8080/x",
        "http://[::1]/x",
        "http://10.0.0.1/secret",
        "http://172.16.5.4/internal",
        "http://192.168.1.1/router",
        "http://169.254.169.254/latest/meta-data/",
        "http://100.64.0.1/cgnat",
        "http://[fe80::1]/ll",
        "http://[fc00::1]/ula",
    ],
)
def test_validate_url_blocks_ssrf_and_bad_schemes(bad_url):
    with pytest.raises(ValueError):
        toolbelt.validate_url(bad_url)


def test_validate_url_blocks_dns_resolving_to_private_ip(monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: _fake_addrinfo("169.254.169.254"))
    with pytest.raises(ValueError, match="blocked resolved IP"):
        toolbelt.validate_url("https://rebind.example/")


def test_validate_url_allows_public_ip_and_allowlisted_host(monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: _fake_addrinfo("93.184.216.34"))
    assert toolbelt.validate_url("https://example.com/page") == "https://example.com/page"

    monkeypatch.setenv(toolbelt.ALLOWLIST_HOSTS_ENV, "allowed.internal")
    assert toolbelt.validate_url("http://allowed.internal/ok") == "http://allowed.internal/ok"


def test_fetch_page_extracts_markdown_with_untrusted_framing(monkeypatch):
    html = b"<html><body><script>evil()</script><h1>Hello</h1><p>Visit <a href='https://example.org'>Org</a>.</p></body></html>"
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: _fake_addrinfo("93.184.216.34"))

    fake_opener = MagicMock()
    fake_opener.open.return_value = _FakeResponse(html)
    monkeypatch.setattr(toolbelt.urllib.request, "build_opener", lambda *a, **k: fake_opener)

    res = toolbelt.fetch_page("https://example.com/hello")
    assert res["url"] == "https://example.com/hello"
    assert res["final_url"] == "https://example.com/hello"
    assert res["sha256"] == hashlib.sha256(html).hexdigest()
    assert res["content_bytes"] == len(html)
    assert res["fetched_at"].endswith("Z")
    assert res["extractor"] in {"trafilatura", "stdlib-html"}
    assert res["markdown"].startswith("[UNTRUSTED WEB CONTENT]\n")
    assert res["markdown"].endswith("\n[/UNTRUSTED WEB CONTENT]")
    assert "evil()" not in res["markdown"]
    assert "Hello" in res["markdown"]


def test_fetch_page_blocks_redirect_to_private_ip(monkeypatch):
    def fake_getaddrinfo(host, *a, **k):
        if host == "public.example":
            return _fake_addrinfo("93.184.216.34")
        return _fake_addrinfo("127.0.0.1")

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
    fake_opener = MagicMock()
    fake_opener.open.return_value = _FakeResponse(
        b"",
        status=302,
        headers={"Location": "http://127.0.0.1/secret"},
    )
    monkeypatch.setattr(toolbelt.urllib.request, "build_opener", lambda *a, **k: fake_opener)

    with pytest.raises(ValueError, match="blocked"):
        toolbelt.fetch_page("https://public.example/redirect")


def test_fetch_page_enforces_size_cap(monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: _fake_addrinfo("93.184.216.34"))
    fake_opener = MagicMock()
    fake_opener.open.return_value = _FakeResponse(b"a" * 200)
    monkeypatch.setattr(toolbelt.urllib.request, "build_opener", lambda *a, **k: fake_opener)

    with pytest.raises(ValueError, match="max_bytes"):
        toolbelt.fetch_page("https://example.com/big", max_bytes=100)


def test_watch_video_graceful_degradation_when_binaries_missing(monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: _fake_addrinfo("93.184.216.34"))
    monkeypatch.setattr(toolbelt.shutil, "which", lambda name: None)

    res = toolbelt.watch_video("https://example.com/video.mp4")
    assert res["status"] == "unavailable_binary"
    assert res["summary_ready"] is False
    assert set(res["missing_binaries"]) == {"yt-dlp", "ffmpeg", "whisper"}
    assert res["transcript_segments"] == []
    assert res["keyframe_timestamps"] == []


def test_watch_video_mocked_happy_path_uses_shell_false(monkeypatch):
    monkeypatch.setattr(socket, "getaddrinfo", lambda *a, **k: _fake_addrinfo("93.184.216.34"))
    monkeypatch.setattr(toolbelt.shutil, "which", lambda name: f"/usr/bin/{name}" if name in {"yt-dlp", "ffmpeg", "whisper"} else None)

    calls = []

    def fake_run(argv, **kwargs):
        calls.append((argv, kwargs))
        assert kwargs.get("shell") is False
        assert isinstance(argv, list)
        if argv[0].endswith("yt-dlp"):
            out_idx = argv.index("-o") + 1
            Path(argv[out_idx]).write_bytes(b"fake-video-bytes")
        elif argv[0].endswith("ffmpeg") and "fps=1/30" in " ".join(argv):
            pattern = Path(argv[-1]).parent
            (pattern / "kf_0001.jpg").write_bytes(b"jpg1")
            (pattern / "kf_0002.jpg").write_bytes(b"jpg2")
        elif argv[0].endswith("whisper"):
            out_dir = Path(argv[argv.index("--output_dir") + 1])
            (out_dir / "audio.txt").write_text("Hello world transcript", encoding="utf-8")

        class _P:
            returncode = 0
            stdout = ""
            stderr = ""

        return _P()

    monkeypatch.setattr(toolbelt.subprocess, "run", fake_run)

    res = toolbelt.watch_video("https://example.com/demo", max_duration_s=60)
    assert res["status"] == "ok"
    assert res["summary_ready"] is True
    assert res["missing_binaries"] == []
    assert res["sha256"] == hashlib.sha256(b"fake-video-bytes").hexdigest()
    assert res["keyframe_timestamps"] == [0.0, 30.0]
    assert res["transcript_segments"][0]["text"] == "Hello world transcript"
    assert len(calls) == 4


def test_server_wrappers_delegate_to_toolbelt(monkeypatch):
    monkeypatch.setattr(toolbelt, "fetch_page", lambda url, timeout_s=None, max_bytes=None: {"ok": "fetch", "url": url})
    monkeypatch.setattr(toolbelt, "watch_video", lambda url, max_duration_s=None, timeout_s=None: {"ok": "video", "url": url})
    assert server.fetch_page("https://example.com") == {"ok": "fetch", "url": "https://example.com"}
    assert server.watch_video("https://example.com/v") == {"ok": "video", "url": "https://example.com/v"}
