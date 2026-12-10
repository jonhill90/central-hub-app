"""Tests for the read-only stdlib `web_feed` connector (RSS 2.0, Atom 1.0, JSON Feed 1.0/1.1).

Every network test uses either a stub transport, a mocked resolver (proving SSRF refusal via `safe_fetch`), or a
loopback-only `HTTPServer` (conftest refuses non-loopback sockets).
"""

from __future__ import annotations

import datetime
import http.server
import json
import sqlite3
import threading
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit

import pytest
from conftest import SERVICE

from loop_engine import connector_feeds
from loop_engine.connector_actions import Unsupported
from loop_engine.connector_exec import CATALOG, ConnectorExecutor, ConnectorRefused, catalog
from loop_engine.connector_feeds import MAX_FEED_BYTES, WEB_FEED_ACTIONS, parse_feed
from loop_engine.reachability import c1_egress
from loop_engine.workbench import (
    CONNECTOR_KINDS,
    CONNECTOR_PROBE_PATHS,
    SqliteWorkbenchStore,
    probe_connector,
)

NOW = datetime.datetime(2026, 12, 10, 8, 0, tzinfo=datetime.timezone.utc)
FEED_TOKEN = "feedtok_" + "F" * 32 + "_secret"


def clock():
    return NOW


RSS_SAMPLE = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Lab &amp; Release Feed</title>
    <link>https://feeds.example.com/releases</link>
    <item>
      <title>Release &lt;b&gt;v1.2.0&lt;/b&gt;</title>
      <link>https://feeds.example.com/releases/v1.2.0</link>
      <pubDate>Wed, 09 Dec 2026 14:30:00 +0000</pubDate>
      <dc:creator>Release Bot</dc:creator>
      <description><![CDATA[<p>Added <b>native feeds</b>.</p><script>alert(1)</script><style>.x{color:red}</style><p>Zero deps &amp; fast.</p>]]></description>
    </item>
    <item>
      <title>Older Release v1.1.0</title>
      <link>https://feeds.example.com/releases/v1.1.0</link>
      <pubDate>Mon, 07 Dec 2026 09:00:00 +0000</pubDate>
      <author>ops@example.com</author>
      <description>Initial release notes.</description>
    </item>
  </channel>
</rss>
"""

ATOM_SAMPLE = b"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from central-hub</title>
  <link rel="self" href="https://github.com/org/repo/releases.atom"/>
  <link rel="alternate" href="https://github.com/org/repo/releases"/>
  <entry>
    <title>v2.0.0</title>
    <link rel="alternate" type="text/html" href="https://github.com/org/repo/releases/tag/v2.0.0"/>
    <updated>2026-12-08T10:00:00Z</updated>
    <author><name>octocat</name></author>
    <content type="html">&lt;div&gt;Major &lt;em&gt;upgrade&lt;/em&gt;&lt;/div&gt;&lt;p&gt;Includes Atom support.&lt;/p&gt;</content>
  </entry>
  <entry>
    <title>v2.1.0</title>
    <link href="https://github.com/org/repo/releases/tag/v2.1.0"/>
    <published>2026-12-10T01:15:00Z</published>
    <author><name>hub-bot</name></author>
    <summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>XHTML <b>summary</b> text.</p></div></summary>
  </entry>
</feed>
"""

JSON_FEED_SAMPLE = json.dumps({
    "version": "https://jsonfeed.org/version/1.1",
    "title": "Self-Hosted Bridge Feed",
    "home_page_url": "https://bridge.example.com",
    "feed_url": "https://bridge.example.com/feed.json",
    "items": [
        {
            "id": "1",
            "title": "Post One",
            "url": "https://bridge.example.com/posts/1",
            "date_published": "2026-12-09T18:00:00Z",
            "authors": [{"name": "Alice"}, {"name": "Bob"}],
            "content_html": "<p>First paragraph</p><p>Second <b>paragraph</b></p>",
        },
        {
            "id": "2",
            "title": "Post Two",
            "external_url": "https://bridge.example.com/posts/2",
            "date_modified": "2026-12-08T12:00:00Z",
            "author": {"name": "Legacy Author"},
            "summary": "Plain summary text.",
        },
    ],
}).encode("utf-8")


class Stub:
    def __init__(self, answers: dict[str, tuple[int, bytes]] | None = None):
        self.answers = dict(answers or {})
        self.calls: list[dict] = []

    def __call__(self, method: str, url: str, headers: dict, body: bytes | None):
        split = urlsplit(url)
        self.calls.append({"method": method, "url": url, "path": split.path, "headers": dict(headers), "body": body})
        if url in self.answers:
            return self.answers[url]
        if split.path in self.answers:
            return self.answers[split.path]
        return 404, b"not found"


def _store(tmp_path, name="feeds.sqlite"):
    return SqliteWorkbenchStore(str(tmp_path / name), clock=clock)


# --- registration, probe, reachability, migration ------------------------------------------------------------------------


def test_web_feed_is_registered_as_read_only_connector_kind():
    assert "web_feed" in CONNECTOR_KINDS
    assert set(CONNECTOR_PROBE_PATHS) == set(CONNECTOR_KINDS)
    assert CONNECTOR_PROBE_PATHS["web_feed"] == ""
    assert CATALOG["web_feed"] is WEB_FEED_ACTIONS
    shown = {a["action"]: (a["writes"], a["params"]) for a in catalog()["web_feed"]}
    assert shown == {
        "fetch_feed": (False, ["path", "limit"]),
        "inspect_feed": (False, ["path"]),
    }


def test_web_feed_c1_egress_and_keyless_probe(tmp_path):
    assert c1_egress("web_feed", "https://github.com/org/repo/releases.atom", {})["status"] == "reachable"
    assert c1_egress("web_feed", "https://feeds.example.lan/rss.xml", {})["status"] == "unreachable_from_c1"
    assert c1_egress("web_feed", "https://feeds.example.com:8443/rss.xml", {})["status"] == "unreachable_from_c1"

    with _store(tmp_path, "probe.sqlite") as store:
        store.create_connector({
            "id": "gh-releases",
            "name": "GitHub Releases",
            "kind": "web_feed",
            "endpoint_url": "https://github.com/org/repo/releases.atom",
        })
        asked = []
        ans = probe_connector(store, "gh-releases", lambda url, local: asked.append((url, local)) or 200)
        assert asked == [("https://github.com/org/repo/releases.atom", False)]
        assert ans["status"] == "connected"


def test_sqlite_old_file_migrates_to_allow_web_feed_kind(tmp_path):
    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path) as store:
        store.create_connector({"id": "cf", "name": "CF", "kind": "cloudflare",
                                "endpoint_url": "https://api.cloudflare.com/client/v4"})
    con = sqlite3.connect(path)
    sql = con.execute("SELECT sql FROM sqlite_master WHERE name = 'workbench_connectors'").fetchone()[0]
    con.executescript(
        "PRAGMA legacy_alter_table = ON; ALTER TABLE workbench_connectors RENAME TO wcn_old;"
        + sql.replace(", 'web_feed'", "")
        + "; INSERT INTO workbench_connectors SELECT * FROM wcn_old; DROP TABLE wcn_old;"
    )
    assert "'web_feed'" not in con.execute(
        "SELECT sql FROM sqlite_master WHERE name = 'workbench_connectors'"
    ).fetchone()[0]
    con.close()
    with SqliteWorkbenchStore(path) as store:
        store.create_connector({
            "id": "rss",
            "name": "RSS",
            "kind": "web_feed",
            "endpoint_url": "https://feeds.example.com/rss.xml",
        })
        assert sorted(c["id"] for c in store.list_connectors()) == ["cf", "rss"]


# --- RSS 2.0, Atom 1.0, JSON Feed parsing & sanitization -----------------------------------------------------------------


def test_parse_rss_atom_and_json_feed_with_html_stripping():
    rss = parse_feed(RSS_SAMPLE)
    assert rss["format"] == "rss"
    assert rss["feed_title"] == "Lab & Release Feed"
    assert rss["feed_url"] == "https://feeds.example.com/releases"
    assert len(rss["items"]) == 2
    assert rss["items"][0] == {
        "title": "Release v1.2.0",
        "link": "https://feeds.example.com/releases/v1.2.0",
        "published": "Wed, 09 Dec 2026 14:30:00 +0000",
        "author": "Release Bot",
        "summary": "Added native feeds. Zero deps & fast.",
    }
    assert "alert(1)" not in rss["items"][0]["summary"]
    assert "color:red" not in rss["items"][0]["summary"]

    atom = parse_feed(ATOM_SAMPLE)
    assert atom["format"] == "atom"
    assert atom["feed_title"] == "Release notes from central-hub"
    assert atom["feed_url"] == "https://github.com/org/repo/releases.atom"
    assert atom["items"][0] == {
        "title": "v2.0.0",
        "link": "https://github.com/org/repo/releases/tag/v2.0.0",
        "published": "2026-12-08T10:00:00Z",
        "author": "octocat",
        "summary": "Major upgrade Includes Atom support.",
    }
    assert atom["items"][1]["summary"] == "XHTML summary text."
    assert atom["items"][1]["author"] == "hub-bot"

    jf = parse_feed(JSON_FEED_SAMPLE)
    assert jf["format"] == "json_feed"
    assert jf["feed_title"] == "Self-Hosted Bridge Feed"
    assert jf["feed_url"] == "https://bridge.example.com/feed.json"
    assert jf["items"][0] == {
        "title": "Post One",
        "link": "https://bridge.example.com/posts/1",
        "published": "2026-12-09T18:00:00Z",
        "author": "Alice, Bob",
        "summary": "First paragraph Second paragraph",
    }
    assert jf["items"][1]["author"] == "Legacy Author"
    assert jf["items"][1]["link"] == "https://bridge.example.com/posts/2"


def test_field_truncation_and_unsafe_link_rejection():
    long_title = "T" * 400
    long_summary = "<p>" + ("S" * 1200) + "</p>"
    long_link = "https://feeds.example.com/" + ("a" * 600)
    payload = json.dumps({
        "version": "https://jsonfeed.org/version/1.1",
        "title": "F" * 400,
        "feed_url": "javascript:alert(1)",
        "home_page_url": "https://feeds.example.com/",
        "items": [
            {"id": "1", "title": long_title, "url": long_link, "summary": long_summary},
            {"id": "2", "title": "Bad Link", "url": "javascript:alert(1)", "external_url": "data:text/html,hi"},
            {"id": "3", "title": "Userinfo Pass", "url": "https://user:pass@feeds.example.com/item",
             "external_url": "https://user@feeds.example.com/alt"},
        ],
    }).encode("utf-8")
    parsed = parse_feed(payload)
    assert len(parsed["feed_title"]) == 256
    assert parsed["feed_url"] == "https://feeds.example.com/"
    assert len(parsed["items"][0]["title"]) == 256
    assert len(parsed["items"][0]["summary"]) == 800
    assert len(parsed["items"][0]["link"]) == 512
    assert parsed["items"][1]["link"] is None
    assert parsed["items"][2]["link"] is None

    rss_userinfo = (
        b'<?xml version="1.0"?><rss version="2.0"><channel>'
        b"<title>Auth Feed</title><link>https://user:secret@feeds.example.com/rss</link>"
        b"<item><title>One</title><link>https://alice:pw@feeds.example.com/1</link></item>"
        b"</channel></rss>"
    )
    parsed_rss = parse_feed(rss_userinfo)
    assert parsed_rss["feed_url"] is None
    assert parsed_rss["items"][0]["link"] is None


# --- hard XML security (XXE / DOCTYPE / ENTITY) --------------------------------------------------------------------------


@pytest.mark.parametrize("payload", [
    b'<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss><channel><title>&xxe;</title></channel></rss>',
    b'<?xml version="1.0"?><!doctype rss SYSTEM "http://evil.example/a.dtd"><rss><channel/></rss>',
    b'<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;">]><feed><title>&lol2;</title></feed>',
    b'<?xml version="1.0"?><!  ENTITY x "y"><rss><channel/></rss>',
    b'<!DOCTYPE html><html><body>not a feed</body></html>',
])
def test_xml_doctype_and_entity_rejected_before_elementtree(monkeypatch, payload):
    called = []

    def boom(*args, **kwargs):
        called.append(True)
        raise AssertionError("ET.fromstring must never be called on DTD/ENTITY payloads")

    monkeypatch.setattr(connector_feeds.ET, "fromstring", boom)
    with pytest.raises(Unsupported) as exc:
        parse_feed(payload)
    assert exc.value.reason == "xml_dtd_refused"
    assert called == []


def test_parse_feed_rejects_oversize_binary_and_non_feed():
    with pytest.raises(Unsupported) as exc:
        parse_feed(b"x" * (MAX_FEED_BYTES + 1))
    assert exc.value.reason == "response_too_large"

    with pytest.raises(Unsupported) as exc:
        parse_feed(b"<rss>\x00</rss>")
    assert exc.value.reason == "binary_feed"

    with pytest.raises(Unsupported) as exc:
        parse_feed(b"<html><body>hello</body></html>")
    assert exc.value.reason == "unsupported_feed_format"

    with pytest.raises(Unsupported) as exc:
        parse_feed(json.dumps({"not": "a json feed"}).encode())
    assert exc.value.reason == "unsupported_feed_format"

    with pytest.raises(ValueError):
        parse_feed(b"<rss><channel><unclosed></rss>")


# --- executor actions: fetch_feed, inspect_feed, direct URL vs path, limits, traversal -----------------------------------


def test_fetch_feed_direct_url_and_base_url_with_relative_path(tmp_path):
    stub = Stub({
        "https://github.com/org/repo/releases.atom": (200, ATOM_SAMPLE),
        "https://rss.example.com/twitter/user/handle": (200, RSS_SAMPLE),
        "https://bridge.example.com/feed.json": (200, JSON_FEED_SAMPLE),
    })
    with _store(tmp_path) as store:
        store.create_connector({
            "id": "gh-atom",
            "name": "GH Releases",
            "kind": "web_feed",
            "endpoint_url": "https://github.com/org/repo/releases.atom",
        })
        store.create_connector({
            "id": "rsshub",
            "name": "RSSHub",
            "kind": "web_feed",
            "endpoint_url": "https://rss.example.com",
        })
        executor = ConnectorExecutor(transport=stub)

        # Direct feed URL (omitted path and empty path)
        res_direct = executor.execute(store, "gh-atom", {"action": "fetch_feed"})
        assert res_direct["status"] == "ok"
        assert res_direct["data"]["format"] == "atom"
        assert res_direct["data"]["count"] == 2
        assert res_direct["truncated"] is False
        assert stub.calls[-1]["url"] == "https://github.com/org/repo/releases.atom"
        assert "Authorization" not in stub.calls[-1]["headers"]

        res_empty = executor.execute(store, "gh-atom", {"action": "fetch_feed", "params": {"path": ""}})
        assert res_empty["status"] == "ok"
        assert stub.calls[-1]["url"] == "https://github.com/org/repo/releases.atom"

        # Base URL + relative path (both with and without leading '/')
        res_rel = executor.execute(store, "rsshub", {"action": "fetch_feed", "params": {"path": "twitter/user/handle", "limit": 1}})
        assert res_rel["status"] == "ok"
        assert res_rel["data"]["format"] == "rss"
        assert res_rel["data"]["count"] == 1
        assert res_rel["truncated"] is True
        assert stub.calls[-1]["url"] == "https://rss.example.com/twitter/user/handle"

        res_slash = executor.execute(store, "rsshub", {"action": "fetch_feed", "params": {"path": "/twitter/user/handle"}})
        assert res_slash["status"] == "ok"
        assert res_slash["data"]["count"] == 2
        assert stub.calls[-1]["url"] == "https://rss.example.com/twitter/user/handle"


def test_fetch_feed_rejects_path_traversal_and_invalid_limits(tmp_path):
    stub = Stub()
    with _store(tmp_path) as store:
        store.create_connector({
            "id": "rsshub",
            "name": "RSSHub",
            "kind": "web_feed",
            "endpoint_url": "https://rss.example.com",
        })
        executor = ConnectorExecutor(transport=stub)

        for bad_path in ("../secret", "/../secret", "a/../../b", "a/%2e%2e/b", "//evil.com/feed",
                         "a\\b", "a//b", "a\nb", 123):
            with pytest.raises(ConnectorRefused) as exc:
                executor.execute(store, "rsshub", {"action": "fetch_feed", "params": {"path": bad_path}})
            assert exc.value.status == 400 and exc.value.code == "invalid_params"

        for bad_limit in (0, -1, 21, True, "5"):
            with pytest.raises(ConnectorRefused) as exc:
                executor.execute(store, "rsshub", {"action": "fetch_feed", "params": {"limit": bad_limit}})
            assert exc.value.status == 400 and exc.value.code == "invalid_params"

        assert stub.calls == []


def test_inspect_feed_returns_metadata_and_latest_published_without_items(tmp_path):
    stub = Stub({
        "https://github.com/org/repo/releases.atom": (200, ATOM_SAMPLE),
        "https://rss.example.com/feed.json": (200, JSON_FEED_SAMPLE),
    })
    with _store(tmp_path) as store:
        store.create_connector({
            "id": "gh-atom",
            "name": "GH Releases",
            "kind": "web_feed",
            "endpoint_url": "https://github.com/org/repo/releases.atom",
        })
        store.create_connector({
            "id": "rsshub",
            "name": "RSSHub",
            "kind": "web_feed",
            "endpoint_url": "https://rss.example.com",
        })
        executor = ConnectorExecutor(transport=stub)

        # ATOM_SAMPLE has v2.0.0 (2026-12-08) before v2.1.0 (2026-12-10); inspect picks the newer date!
        info = executor.execute(store, "gh-atom", {"action": "inspect_feed"})
        assert info["status"] == "ok"
        assert info["truncated"] is False
        assert info["data"] == {
            "feed_title": "Release notes from central-hub",
            "feed_url": "https://github.com/org/repo/releases.atom",
            "format": "atom",
            "item_count": 2,
            "latest_published": "2026-12-10T01:15:00Z",
        }
        assert "items" not in info["data"]

        jinfo = executor.execute(store, "rsshub", {"action": "inspect_feed", "params": {"path": "/feed.json"}})
        assert jinfo["status"] == "ok"
        assert jinfo["data"] == {
            "feed_title": "Self-Hosted Bridge Feed",
            "feed_url": "https://bridge.example.com/feed.json",
            "format": "json_feed",
            "item_count": 2,
            "latest_published": "2026-12-09T18:00:00Z",
        }


def test_xxe_via_executor_returns_unsupported_xml_dtd_refused(tmp_path):
    xxe = b'<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><rss><channel><title>&e;</title></channel></rss>'
    stub = Stub({"https://feeds.example.com/evil.xml": (200, xxe)})
    with _store(tmp_path) as store:
        store.create_connector({
            "id": "evil",
            "name": "Evil",
            "kind": "web_feed",
            "endpoint_url": "https://feeds.example.com/evil.xml",
        })
        ans = ConnectorExecutor(transport=stub).execute(store, "evil", {"action": "fetch_feed"})
        assert ans["status"] == "unsupported"
        assert ans["reason"] == "xml_dtd_refused"
        assert ans["data"] is None


# --- SSRF protection via safe_fetch & Bearer secret redaction ------------------------------------------------------------


@pytest.mark.parametrize("private_ip", [
    "127.0.0.1",
    "169.254.169.254",
    ".".join(("10", "0", "0", "1")),
    ".".join(("100", "64", "0", "1")),
])
def test_ssrf_blocked_via_safe_fetch(tmp_path, private_ip):
    connected = []
    with _store(tmp_path) as store:
        store.create_connector({
            "id": "feed",
            "name": "Feed",
            "kind": "web_feed",
            "endpoint_url": "https://feeds.example.com/rss.xml",
        })
        executor = ConnectorExecutor(
            resolver=lambda host, port: [private_ip],
            connector=lambda ip, port, timeout: connected.append((ip, port)),
        )
        with pytest.raises(ConnectorRefused) as exc:
            executor.execute(store, "feed", {"action": "fetch_feed"})
        assert exc.value.status == 403 and exc.value.code == "ssrf_blocked"
        assert connected == []


def test_optional_bearer_secret_is_sent_and_redacted_from_feed_output(tmp_path):
    echoed_feed = json.dumps({
        "version": "https://jsonfeed.org/version/1.1",
        "title": f"Private feed token={FEED_TOKEN}",
        "feed_url": "https://miniflux.example.com/feed.json",
        "items": [
            {
                "id": "1",
                "title": "Alert",
                "url": "https://miniflux.example.com/items/1",
                "summary": f"Leaked {FEED_TOKEN} in body",
            }
        ],
    }).encode("utf-8")
    stub = Stub({"https://miniflux.example.com/feed.json": (200, echoed_feed)})
    with _store(tmp_path) as store:
        store.create_connector({
            "id": "miniflux",
            "name": "Miniflux",
            "kind": "web_feed",
            "endpoint_url": "https://miniflux.example.com/feed.json",
            "secret_ref": "env:LOOP_ENGINE_CONNECTOR_FEED_TOKEN",
        })
        executor = ConnectorExecutor(
            environ={"LOOP_ENGINE_CONNECTOR_FEED_TOKEN": FEED_TOKEN},
            transport=stub,
        )
        res = executor.execute(store, "miniflux", {"action": "fetch_feed"})
        assert res["status"] == "ok"
        assert stub.calls[0]["headers"]["Authorization"] == f"Bearer {FEED_TOKEN}"
        assert FEED_TOKEN not in json.dumps(res)
        assert "[redacted]" in res["data"]["feed_title"]
        assert "[redacted]" in res["data"]["items"][0]["summary"]


def test_loopback_feed_root_url_without_path(tmp_path):
    """Real loopback HTTPServer at root URL (no path) confirms target falls back to '/' cleanly."""
    seen_paths: list[str] = []

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            seen_paths.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "application/feed+json")
            self.end_headers()
            self.wfile.write(JSON_FEED_SAMPLE)

        def log_message(self, format, *args):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with _store(tmp_path) as store:
            store.create_connector({
                "id": "local-feed",
                "name": "Local Feed",
                "kind": "web_feed",
                "endpoint_url": f"http://127.0.0.1:{port}",
            })
            res = ConnectorExecutor().execute(store, "local-feed", {"action": "fetch_feed"})
            assert res["status"] == "ok"
            assert res["data"]["format"] == "json_feed"
            assert res["data"]["count"] == 2
            assert seen_paths == ["/"]
    finally:
        server.shutdown()
        server.server_close()


def test_postgres_old_connectors_table_migrates_to_web_feed(pg_server):
    """Idempotent PG migration upgrades an older loop.workbench_connectors CHECK to allow `web_feed`."""
    import psycopg

    def pg(dsn: str, statement: str, *params):
        with psycopg.connect(dsn, autocommit=True) as con:
            cur = con.execute(statement, params or None)
            return cur.fetchall() if cur.description else []

    schema_sql = (SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8")
    old_schema_sql = schema_sql.replace(", 'web_feed'", "")
    assert "'web_feed'" not in old_schema_sql

    name = pg_server.fresh_db(schema=False)
    dsn = pg_server.dsn(name)
    try:
        pg(dsn, old_schema_sql)
        pg(dsn, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES"
                " ('cf', 'Cloudflare', 'cloudflare', 'https://api.cloudflare.com/client/v4')")
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(dsn, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES"
                    " ('gh-atom', 'GH Atom', 'web_feed', 'https://github.com/org/repo/releases.atom')")
        for _ in range(2):  # idempotent on re-run
            pg(dsn, schema_sql)
        assert pg(dsn, "SELECT id, kind FROM loop.workbench_connectors") == [("cf", "cloudflare")]
        pg(dsn, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES"
                " ('gh-atom', 'GH Atom', 'web_feed', 'https://github.com/org/repo/releases.atom')")
        assert pg(dsn, "SELECT id, kind FROM loop.workbench_connectors ORDER BY id") == [
            ("cf", "cloudflare"),
            ("gh-atom", "web_feed"),
        ]
        with pytest.raises(psycopg.errors.CheckViolation):
            pg(dsn, "INSERT INTO loop.workbench_connectors (id, name, kind, endpoint_url) VALUES"
                    " ('bad', 'Bad', 'bogus_kind', 'https://feeds.example.com/rss.xml')")
    finally:
        pg_server.drop_db(name)

