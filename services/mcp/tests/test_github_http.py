import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlparse

import pytest

from hub_mcp import remote

TOKEN = "ghp_TESTTOKEN_must_never_leak_0123456789"

PULLS = [
    {"number": 1, "title": "open pr", "state": "open", "merged_at": None, "user": {"login": "a"},
     "html_url": "https://example.com/x/pull/1", "updated_at": "2026-11-30T00:00:00Z", "body": "SENSITIVE"},
    {"number": 2, "title": "merged pr", "state": "closed", "merged_at": "2026-11-29T00:00:00Z",
     "user": {"login": "b"}, "html_url": "https://example.com/x/pull/2", "updated_at": "2026-11-29T00:00:00Z"},
    {"number": 3, "title": "closed pr", "state": "closed", "merged_at": None, "user": {"login": "c"},
     "html_url": "https://example.com/x/pull/3", "updated_at": "2026-11-28T00:00:00Z"},
]
ISSUES = [
    {"number": 10, "title": "real issue", "state": "open", "user": {"login": "d"},
     "html_url": "https://example.com/x/issues/10", "updated_at": "2026-11-30T00:00:00Z"},
    {"number": 11, "title": "a pr in issues", "state": "open", "pull_request": {}, "user": {"login": "e"},
     "html_url": "https://example.com/x/pull/11", "updated_at": "2026-11-30T00:00:00Z"},
]
COMMITS = [
    {"sha": "abcdef0123456789", "html_url": "https://example.com/x/commit/abc",
     "commit": {"message": "first line\n\nbody", "author": {"name": "Jon", "date": "2026-11-30T00:00:00Z"}}},
]


def _pr(n, merged):
    return {"number": n, "title": f"pr {n}", "state": "closed", "merged_at": "2026-11-01T00:00:00Z" if merged else None,
            "user": {"login": "u"}, "html_url": f"https://example.com/x/pull/{n}", "updated_at": "2026-11-01T00:00:00Z"}


def _issue(n, is_pr):
    item = {"number": n, "title": f"item {n}", "state": "open", "user": {"login": "u"},
            "html_url": f"https://example.com/x/issues/{n}", "updated_at": "2026-11-01T00:00:00Z"}
    if is_pr:
        item["pull_request"] = {}
    return item


# Page 1 holds no matches at all; the real matches only appear on page 2.
# Set per test: where the stub's 302 points (another origin).
REDIRECT = {"target": None}

PAGED = {
    "/repos/jonhill90/central-hub-app/pulls": [
        [_pr(n, merged=False) for n in range(100, 200)],
        [_pr(7, merged=True), _pr(8, merged=False), _pr(9, merged=True)],
    ],
    "/repos/jonhill90/central-hub-app/issues": [
        [_issue(n, is_pr=True) for n in range(100, 200)],
        [_issue(41, is_pr=False), _issue(42, is_pr=True), _issue(43, is_pr=False)],
    ],
}


@pytest.fixture
def gh_stub(monkeypatch):
    requests = []

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            url = urlparse(self.path)
            requests.append({"path": url.path, "query": parse_qs(url.query), "headers": dict(self.headers)})
            routes = {
                "/repos/jonhill90/central-hub/pulls": PULLS,
                "/repos/jonhill90/central-hub/issues": ISSUES,
                "/repos/jonhill90/central-hub/commits": COMMITS,
            }
            if url.path == "/repos/example-org/notes/pulls":
                self.send_response(403)
                self.end_headers()
                self.wfile.write(f"rate limited for token {self.headers.get('Authorization')}".encode())
                return
            if url.path == "/repos/jonhill90/central-hub-app/commits" and REDIRECT["target"]:
                self.send_response(302)
                self.send_header("Location", REDIRECT["target"] + "/repos/jonhill90/central-hub-app/commits")
                self.end_headers()
                return
            if url.path in PAGED:
                pages = PAGED[url.path]
                n = int(parse_qs(url.query).get("page", ["1"])[0])
                body = json.dumps(pages[n - 1] if n <= len(pages) else []).encode()
                self.send_response(200)
                if n < len(pages):
                    # Points off-origin on purpose: the client must never fetch this URL.
                    self.send_header("Link", f'<http://evil.invalid/next?page={n + 1}>; rel="next"')
                self.end_headers()
                self.wfile.write(body)
                return
            if url.path == "/repos/example-org/notes/issues":
                # Endless pagination with no real issues: client must stop at GITHUB_MAX_PAGES.
                self.send_response(200)
                self.send_header("Link", '<http://evil.invalid/next>; rel="next", <http://evil.invalid/last>; rel="last"')
                self.end_headers()
                self.wfile.write(json.dumps([{"number": 1, "pull_request": {}}]).encode())
                return
            if url.path not in routes:
                self.send_response(404)
                self.end_headers()
                return
            body = json.dumps(routes[url.path]).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    httpd = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
    monkeypatch.setenv("HUB_MCP_GITHUB_MODE", "http")
    monkeypatch.setenv("HUB_MCP_GITHUB_REPOS", "jonhill90/central-hub,jonhill90/central-hub-app,example-org/notes")
    monkeypatch.setenv("HUB_MCP_GITHUB_API_URL", f"http://127.0.0.1:{httpd.server_address[1]}")
    monkeypatch.setenv("GITHUB_TOKEN", TOKEN)
    monkeypatch.delenv("HUB_MCP_GITHUB_TOKEN_FILE", raising=False)
    monkeypatch.setattr(remote.subprocess, "run", lambda *a, **k: pytest.fail("gh must not run in http mode"))
    yield requests
    httpd.shutdown()


def test_http_prs(gh_stub):
    out = remote.github_read("jonhill90/central-hub", "prs", "open", 500)
    assert out["exit_code"] == 0 and out["kind"] == "prs"
    assert out["items"][0] == {"number": 1, "title": "open pr", "state": "OPEN", "author": {"login": "a"},
                               "url": "https://example.com/x/pull/1", "updatedAt": "2026-11-30T00:00:00Z"}
    assert gh_stub[0]["query"] == {"state": ["open"], "per_page": ["20"]}
    assert gh_stub[0]["headers"]["Authorization"] == f"Bearer {TOKEN}"
    assert "SENSITIVE" not in json.dumps(out) and TOKEN not in json.dumps(out)


def test_http_prs_merged_filter(gh_stub):
    out = remote.github_read("jonhill90/central-hub", "prs", "merged")
    assert [i["number"] for i in out["items"]] == [2]
    assert out["items"][0]["state"] == "MERGED"
    assert gh_stub[0]["query"]["state"] == ["closed"]


def test_http_issues_excludes_prs(gh_stub):
    out = remote.github_read("jonhill90/central-hub", "issues", "all", 5)
    assert [i["number"] for i in out["items"]] == [10]
    assert gh_stub[0]["path"] == "/repos/jonhill90/central-hub/issues"


def test_http_commits(gh_stub):
    out = remote.github_read("jonhill90/central-hub", "commits", limit=99)
    assert out["items"] == [{"sha": "abcdef012345", "message": "first line", "author": "Jon",
                             "date": "2026-11-30T00:00:00Z", "url": "https://example.com/x/commit/abc"}]
    assert gh_stub[0]["query"] == {"per_page": ["20"]}


def test_http_token_from_file_wins(gh_stub, tmp_path, monkeypatch):
    f = tmp_path / "tok"
    f.write_text("file-token\n")
    monkeypatch.setenv("HUB_MCP_GITHUB_TOKEN_FILE", str(f))
    remote.github_read("jonhill90/central-hub", "prs")
    assert gh_stub[0]["headers"]["Authorization"] == "Bearer file-token"


def test_http_no_token_sends_no_auth_header(gh_stub, monkeypatch):
    monkeypatch.delenv("GITHUB_TOKEN")
    assert remote.github_read("jonhill90/central-hub", "prs")["exit_code"] == 0
    assert "Authorization" not in gh_stub[0]["headers"]


def test_http_error_is_safe_and_does_not_leak_token(gh_stub, capsys):
    out = remote.github_read("example-org/notes", "prs")
    assert out["exit_code"] == 403 and out["stderr"] == "GitHub API returned HTTP 403"
    captured = capsys.readouterr()
    assert TOKEN not in json.dumps(out) + captured.out + captured.err


@pytest.mark.parametrize("args", [
    ("jonhill90/private-notes", "prs", "open"),
    ("other/notes", "prs", "open"),
    ("jonhill90/central-hub/../x", "prs", "open"),
    ("jonhill90/central-hub", "releases", "open"),
    ("jonhill90/central-hub", "issues", "merged"),
    ("jonhill90/central-hub", "prs", "open&per_page=1000"),
])
def test_http_rejects_non_allowlisted(gh_stub, args):
    with pytest.raises(ValueError):
        remote.github_read(*args)
    assert gh_stub == []


def test_http_rejects_plain_http_non_loopback_api(gh_stub, monkeypatch):
    monkeypatch.setenv("HUB_MCP_GITHUB_API_URL", "http://api.github.com")
    with pytest.raises(ValueError):
        remote.github_read("jonhill90/central-hub", "prs")


def test_auto_mode_falls_back_to_http_without_gh(monkeypatch):
    monkeypatch.delenv("HUB_MCP_GITHUB_MODE", raising=False)
    monkeypatch.setattr(remote.shutil, "which", lambda name: None)
    assert remote.github_mode() == "http"
    monkeypatch.setattr(remote.shutil, "which", lambda name: "/usr/bin/gh")
    assert remote.github_mode() == "gh"
    monkeypatch.setenv("HUB_MCP_GITHUB_MODE", "gh")
    monkeypatch.setattr(remote.shutil, "which", lambda name: None)
    assert remote.github_mode() == "gh"
    monkeypatch.setenv("HUB_MCP_GITHUB_MODE", "bogus")
    with pytest.raises(ValueError):
        remote.github_mode()


def test_auto_mode_without_gh_never_spawns_gh(gh_stub, monkeypatch):
    monkeypatch.delenv("HUB_MCP_GITHUB_MODE")
    monkeypatch.setattr(remote.shutil, "which", lambda name: None)
    assert remote.github_read("jonhill90/central-hub", "prs")["exit_code"] == 0


# ---------- pagination ----------

def test_http_merged_prs_found_on_page_two(gh_stub):
    out = remote.github_read("jonhill90/central-hub-app", "prs", "merged", 10)
    assert [i["number"] for i in out["items"]] == [7, 9]
    assert all(i["state"] == "MERGED" for i in out["items"])
    assert [r["query"].get("page") for r in gh_stub] == [None, ["2"]]
    assert all(r["path"] == "/repos/jonhill90/central-hub-app/pulls" for r in gh_stub)
    assert all(r["query"]["state"] == ["closed"] and r["query"]["per_page"] == ["100"] for r in gh_stub)


def test_http_issues_found_on_page_two(gh_stub):
    out = remote.github_read("jonhill90/central-hub-app", "issues", "open", 10)
    assert [i["number"] for i in out["items"]] == [41, 43]
    assert len(gh_stub) == 2
    # Every request hit the configured stub with our own path, never the Link URL's host.
    assert all(r["headers"]["Host"].startswith("127.0.0.1:") for r in gh_stub)


def test_http_pagination_stops_once_limit_reached(gh_stub):
    out = remote.github_read("jonhill90/central-hub-app", "issues", "open", 1)
    assert [i["number"] for i in out["items"]] == [41]
    assert len(gh_stub) == 2


def test_http_pagination_is_capped(gh_stub):
    out = remote.github_read("example-org/notes", "issues", "open", 10)
    assert out["exit_code"] == 0 and out["items"] == []
    assert [r["query"].get("page", ["1"])[0] for r in gh_stub] == [str(n) for n in range(1, remote.GITHUB_MAX_PAGES + 1)]


def test_http_unfiltered_reads_fetch_one_page_only(gh_stub):
    remote.github_read("jonhill90/central-hub-app", "prs", "closed", 5)
    remote.github_read("jonhill90/central-hub", "commits", limit=5)
    assert len(gh_stub) == 2 and all("page" not in r["query"] for r in gh_stub)


def test_has_next_page_parsing():
    assert remote._has_next_page('<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=9>; rel="last"')
    assert not remote._has_next_page('<https://api.github.com/x?page=1>; rel="prev"')
    assert not remote._has_next_page(None)


# ---------- redirects ----------

def test_http_redirect_to_other_origin_is_not_followed(gh_stub, monkeypatch):
    hits = []

    class Target(BaseHTTPRequestHandler):
        def do_GET(self):
            hits.append({"path": self.path, "headers": dict(self.headers)})
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"[]")

        def log_message(self, *a):
            pass

    other = HTTPServer(("127.0.0.1", 0), Target)
    threading.Thread(target=other.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True).start()
    # Same IP, different port = different origin.
    monkeypatch.setitem(REDIRECT, "target", f"http://127.0.0.1:{other.server_address[1]}")
    try:
        out = remote.github_read("jonhill90/central-hub-app", "commits")
    finally:
        other.shutdown()
    assert out["exit_code"] == 302
    assert out["stderr"] == "GitHub API returned HTTP 302"
    assert "items" not in out and TOKEN not in json.dumps(out)
    assert hits == []
    assert len(gh_stub) == 1
