"""Offline unit and HTTP integration tests for Research & Signal Radar (`signals.py`, `PgSignalStore`, `api.py`)."""

from __future__ import annotations

import datetime
import http.client
import json
import re
import subprocess
import threading
from pathlib import Path
from typing import Any

import pytest
from conftest import SERVICE

from loop_engine import api
from loop_engine.api import _logged_route
from loop_engine.box_auth import BoxTokens
from loop_engine.box_live import BoxController
from loop_engine.checkpoint import CheckpointStore
from loop_engine.embeddings import EmbeddingProducer
from loop_engine.rag_store import SqliteRagStore
from loop_engine.signals import (
    DEFAULT_SIGNAL_SOURCES,
    DEPENDS_ON_MAX,
    DONE_GATE_MAX,
    MAX_FEED_BYTES,
    MAX_ITEMS_PER_FETCH,
    SIGNAL_SOURCE_KINDS,
    SIGNAL_STATUSES,
    SignalFetchError,
    SignalFetchResponse,
    SignalItem,
    SignalParseError,
    SignalSource,
    SqliteSignalStore,
    canonicalize_signal_url,
    check_public_feed_url,
    check_signal_depends_on,
    check_signal_done_gate,
    clamp_fetch_timeout,
    default_signal_transport,
    fetch_signal_source,
    index_signal_into_rag,
    index_signals_into_rag,
    make_signal_id,
    parse_signal_feed,
    signal_to_chunked_document,
    triage_signal,
)
from loop_engine.system1 import (
    System1Client,
    System1Config,
    System1Request,
    System1Response,
)
from loop_engine.workbench import (
    SqliteWorkbenchStore,
    WorkbenchConflict,
    WorkbenchInvalid,
    WorkbenchNotFound,
)

ADMIN_TOKEN = "sig-admin-" + "a" * 24
WORKER_TOKEN = "sig-worker-" + "w" * 24
ACTOR = {"X-Central-Hub-Actor": "web:operator"}
T0 = datetime.datetime(2026, 12, 12, 5, 0, tzinfo=datetime.timezone.utc)


class ManualClock:
    def __init__(self, start: datetime.datetime = T0) -> None:
        self.now = start

    def __call__(self) -> datetime.datetime:
        return self.now

    def tick(self, seconds: int = 60) -> None:
        self.now += datetime.timedelta(seconds=seconds)


def _v4(*octets: int) -> str:
    """Build an IPv4 string at runtime so no private IP literal appears in source files."""
    return ".".join(str(o) for o in octets)


SAMPLE_RSS = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Google Research Blog</title>
    <link>https://research.google/blog/</link>
    <item>
      <title>Mixture-of-Depths &amp; Fast Speculative Decoding</title>
      <link>https://research.google/blog/mod-speculative-decoding/?utm_source=rss#intro</link>
      <pubDate>Fri, 11 Dec 2026 14:30:00 GMT</pubDate>
      <dc:creator>Alice Researcher</dc:creator>
      <category>Inference</category>
      <category>Transformers</category>
      <description><![CDATA[<p>Dynamic compute allocation cuts latency by <b>42%</b>.</p><script>alert(1)</script>]]></description>
    </item>
    <item>
      <title>Verifiable Reward Models for Code</title>
      <guid isPermaLink="true">https://research.google/blog/verifiable-code-rewards/</guid>
      <pubDate>2026-12-10T09:15:00Z</pubDate>
      <author>Bob Engineer</author>
      <description>Deterministic execution checks eliminate reward hacking.</description>
    </item>
  </channel>
</rss>
"""

SAMPLE_ARXIV_ATOM = b"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
  <title>ArXiv Query: cat:cs.AI</title>
  <entry>
    <id>http://arxiv.org/abs/2612.01234v1</id>
    <published>2026-12-11T18:00:00Z</published>
    <updated>2026-12-11T18:00:00Z</updated>
    <title>Sub-4-Bit Quantization for Sparse
      Mixture-of-Experts</title>
    <summary>We present an outlier-aware calibration method for 35B-A3B MoE models on 12 GB GPUs.</summary>
    <author><name>Clara Lin</name></author>
    <author><name>David Park</name></author>
    <arxiv:primary_category term="cs.AI"/>
    <category term="cs.AI"/>
    <category term="cs.LG"/>
    <link href="http://arxiv.org/abs/2612.01234v1" rel="alternate" type="text/html"/>
    <link title="pdf" href="http://arxiv.org/pdf/2612.01234v1" rel="related" type="application/pdf"/>
  </entry>
</feed>
"""

SAMPLE_GITHUB_RELEASES_ATOM = b"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>tag:github.com,2008:Repository/12345/releases</id>
  <title>Release notes from llama.cpp</title>
  <entry>
    <id>tag:github.com,2008:Repository/12345/b4500</id>
    <updated>2026-12-12T02:10:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/ggml-org/llama.cpp/releases/tag/b4500"/>
    <title>b4500: CUDA flash-attn kernel &amp; IQ2_XXS speedup</title>
    <content type="html">&lt;ul&gt;&lt;li&gt;Added IQ2_XXS kernel for Ampere GPUs (commit ba8551621627c15f5a804178e694f4ffbc6012ca)&lt;/li&gt;&lt;/ul&gt;</content>
    <author><name>ggerganov</name></author>
  </entry>
</feed>
"""

SAMPLE_HF_PAPERS_JSON = json.dumps([
    {
        "paper": {
            "id": "2612.09999",
            "title": "Hybrid Dense-Lexical Retrieval with Hard-Anchor Gates",
            "summary": "Combining dense embeddings with BM25 hard-anchor OOV gating improves precision@5.",
            "publishedAt": "2026-12-11T12:00:00.000Z",
            "authors": [{"name": "Elena Vance"}, {"name": "Marcus Chen"}],
            "ai_keywords": ["RAG", "Embeddings", "BM25"],
        },
        "publishedAt": "2026-12-11T12:00:00.000Z",
    },
    {
        "id": "2612.08888",
        "title": "Self-Supervised Video World Models with V-JEPA",
        "url": "https://huggingface.co/papers/2612.08888",
        "summary": "Joint-embedding predictive architectures learn physical invariances without pixel reconstruction.",
        "authors": ["Yann Researcher"],
        "topics": ["JEPA", "World Models"],
    },
]).encode("utf-8")


# --- HTTP test client & server fixture -----------------------------------------------------------------------------------


class HttpClient:
    def __init__(self, port: int, token: str | None = ADMIN_TOKEN) -> None:
        self.port = port
        self.token = token

    def __call__(
        self,
        method: str,
        path: str,
        body: dict[str, Any] | None = None,
        *,
        raw: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, Any], dict[str, str]]:
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs: dict[str, str] = {}
        if self.token is not None:
            hdrs["Authorization"] = f"Bearer {self.token}"
        if headers:
            hdrs.update(headers)
        payload: bytes | None = None
        if raw is not None:
            payload = raw
            hdrs.setdefault("Content-Type", "application/json")
        elif body is not None:
            payload = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        con.request(method, path, body=payload, headers=hdrs)
        resp = con.getresponse()
        data = resp.read().decode("utf-8")
        resp_headers = dict(resp.getheaders())
        con.close()
        return resp.status, (json.loads(data) if data else {}), resp_headers


@pytest.fixture
def start_server():
    servers: list[Any] = []

    def _start(**kwargs: Any) -> HttpClient:
        token = kwargs.pop("token", ADMIN_TOKEN)
        server = api.make_server(
            kwargs.pop("store_factory", CheckpointStore),
            "127.0.0.1",
            0,
            token,
            quiet=kwargs.pop("quiet", True),
            **kwargs,
        )
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return HttpClient(server.server_address[1], token)

    yield _start
    for srv in servers:
        srv.shutdown()
        srv.server_close()


# --- 1. Feed Parsers & Adversary Rejection -------------------------------------------------------------------------------


def test_parse_rss2_strips_html_scripts_and_tracking_params():
    items = parse_signal_feed(
        SAMPLE_RSS,
        kind="rss",
        source_id="google-research-blog",
        category="ai_labs",
        created_at="2026-12-12T05:00:00+00:00",
    )
    assert len(items) == 2
    first, second = items
    assert first.title == "Mixture-of-Depths & Fast Speculative Decoding"
    assert first.url == "https://research.google/blog/mod-speculative-decoding/"
    assert first.published_at == "2026-12-11T14:30:00+00:00"
    assert first.authors == ("Alice Researcher",)
    assert first.topics == ("Inference", "Transformers")
    assert first.summary == "Dynamic compute allocation cuts latency by 42%."
    assert "alert" not in first.summary and "<" not in first.summary
    assert second.url == "https://research.google/blog/verifiable-code-rewards/"
    assert second.authors == ("Bob Engineer",)


def test_parse_arxiv_and_github_releases_atom():
    arxiv_items = parse_signal_feed(
        SAMPLE_ARXIV_ATOM,
        kind="arxiv",
        source_id="arxiv-cs-ai",
        category="research",
    )
    assert len(arxiv_items) == 1
    paper = arxiv_items[0]
    assert paper.title == "Sub-4-Bit Quantization for Sparse Mixture-of-Experts"
    assert paper.url == "https://arxiv.org/abs/2612.01234v1"
    assert paper.authors == ("Clara Lin", "David Park")
    assert paper.topics == ("cs.AI", "cs.LG")
    assert paper.published_at == "2026-12-11T18:00:00+00:00"

    gh_items = parse_signal_feed(
        SAMPLE_GITHUB_RELEASES_ATOM,
        kind="github_releases",
        source_id="llamacpp-releases",
        category="releases",
    )
    assert len(gh_items) == 1
    rel = gh_items[0]
    assert rel.title == "b4500: CUDA flash-attn kernel & IQ2_XXS speedup"
    assert rel.url == "https://github.com/ggml-org/llama.cpp/releases/tag/b4500"
    assert rel.authors == ("ggerganov",)
    assert "IQ2_XXS kernel for Ampere GPUs" in rel.summary
    assert "ba8551621627c15f5a804178e694f4ffbc6012ca" in rel.summary


def test_parse_hf_daily_papers_json_array_and_wrapped_object():
    items = parse_signal_feed(
        SAMPLE_HF_PAPERS_JSON,
        kind="hf_papers",
        source_id="hf-daily-papers",
        category="research",
    )
    assert len(items) == 2
    assert items[0].url == "https://huggingface.co/papers/2612.09999"
    assert items[0].authors == ("Elena Vance", "Marcus Chen")
    assert items[0].topics == ("RAG", "Embeddings", "BM25")
    assert items[1].url == "https://huggingface.co/papers/2612.08888"
    assert items[1].topics == ("JEPA", "World Models")

    wrapped = json.dumps({"papers": json.loads(SAMPLE_HF_PAPERS_JSON.decode("utf-8"))}).encode("utf-8")
    wrapped_items = parse_signal_feed(wrapped, kind="hf_papers", source_id="hf-daily-papers", category="research")
    assert [i.signal_id for i in wrapped_items] == [i.signal_id for i in items]


@pytest.mark.parametrize(
    "kind,payload,expected_code",
    [
        ("rss", b"x" * (MAX_FEED_BYTES + 1), "payload_too_large"),
        ("hf_papers", b"[" + b" " * MAX_FEED_BYTES + b"]", "payload_too_large"),
        ("rss", b"", "empty_payload"),
        ("rss", b"<rss>\x00</rss>", "binary_payload"),
        ("rss", b"<rss><channel><item><title>Unclosed", "malformed_xml"),
        ("atom", b"\xff\xfeinvalid-utf8", "malformed_xml"),
        ("rss", b"<html><body>Not a feed</body></html>", "unsupported_format"),
        ("rss", b'<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><rss/>', "xml_dtd_refused"),
        ("atom", b'<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]><feed/>', "xml_dtd_refused"),
        ("hf_papers", b"{not valid json", "malformed_json"),
        ("hf_papers", b'{"unexpected": 123}', "malformed_json"),
        ("hf_papers", b"[123]", "malformed_json"),
    ],
)
def test_feed_parser_rejects_malformed_xxe_and_oversized_payloads(kind: str, payload: bytes, expected_code: str):
    with pytest.raises(SignalParseError) as exc_info:
        parse_signal_feed(payload, kind=kind, source_id="test-src", category="research")
    assert exc_info.value.code == expected_code


def test_feed_parser_caps_items_at_50():
    entries = "".join(
        f"<item><title>Paper {i}</title><link>https://example.org/p/{i}</link></item>"
        for i in range(75)
    )
    xml_bytes = f"<rss version='2.0'><channel><title>Big</title>{entries}</channel></rss>".encode("utf-8")
    parsed = parse_signal_feed(xml_bytes, kind="rss", source_id="big-feed", category="research", max_items=999)
    assert len(parsed) == MAX_ITEMS_PER_FETCH == 50


# --- 2. Safe Transport & SSRF / Redirect / Timeout Bounds ----------------------------------------------------------------


def test_timeout_clamping_and_ssrf_url_validation():
    assert clamp_fetch_timeout(0.01) == 1.0
    assert clamp_fetch_timeout(12.5) == 12.5
    assert clamp_fetch_timeout(999.0) == 30.0
    with pytest.raises(ValueError):
        clamp_fetch_timeout(float("nan"))
    with pytest.raises(ValueError):
        clamp_fetch_timeout(True)  # type: ignore[arg-type]

    for bad_url in (
        "http://export.arxiv.org/api/query",
        "https://localhost/feed.xml",
        "https://intranet/feed.xml",
        "https://printer.local/feed.xml",
        "https://service.internal/feed.xml",
        "https://127.0.0.1/feed.xml",
        f"https://{_v4(192, 168, 1, 20)}/feed.xml",
        f"https://{_v4(169, 254, 169, 254)}/latest/meta-data",
        f"https://{_v4(172, 16, 5, 4)}/feed.xml",
        f"https://{_v4(10, 1, 2, 3)}/feed.xml",
        f"https://{_v4(100, 90, 1, 2)}/feed.xml",
        "https://user:pass@example.com/feed.xml",
        "https://example.com/feed.xml#frag",
    ):
        with pytest.raises(WorkbenchInvalid):
            check_public_feed_url(bad_url)

    src_redirect = SignalSource("s1", "Test", "rss", "https://example.com/rss.xml", "research")
    with pytest.raises(SignalFetchError) as redir_exc:
        fetch_signal_source(src_redirect, transport=lambda _u: (302, b""))
    assert redir_exc.value.code == "redirect_refused"

    with pytest.raises(SignalFetchError) as big_exc:
        fetch_signal_source(src_redirect, transport=lambda _u: (200, b"a" * (MAX_FEED_BYTES + 1)))
    assert big_exc.value.code == "response_too_large"


def test_default_signal_transport_uses_safe_request_with_clamped_timeout_and_bounds(monkeypatch):
    import loop_engine.signals as sig_mod
    from loop_engine.safe_fetch import FetchedPage, RedirectRefusedError, SsrfBlockedError

    captured: list[dict[str, Any]] = []

    def fake_safe_request(url: str, **kwargs: Any) -> FetchedPage:
        captured.append({"url": url, **kwargs})
        return FetchedPage(
            url=url,
            pinned_ip="93.184.216.34",
            status=200,
            content_type="application/atom+xml",
            body=SAMPLE_ARXIV_ATOM,
            content_sha256="a" * 64,
        )

    monkeypatch.setattr(sig_mod, "safe_request", fake_safe_request)
    resp = default_signal_transport(
        "https://export.arxiv.org/api/query",
        headers={"If-None-Match": '"v1"'},
        timeout=95.0,
        max_bytes=99_999_999,
    )
    assert resp.status == 200 and resp.body == SAMPLE_ARXIV_ATOM
    assert len(captured) == 1
    assert captured[0]["timeout"] == 30.0
    assert captured[0]["max_bytes"] == MAX_FEED_BYTES
    assert captured[0]["allow_http"] is False
    assert captured[0]["allow_truncated"] is False
    assert captured[0]["headers"]["If-None-Match"] == '"v1"'

    monkeypatch.setattr(sig_mod, "safe_request", lambda *_a, **_kw: (_ for _ in ()).throw(SsrfBlockedError("blocked")))
    with pytest.raises(SignalFetchError) as ssrf_exc:
        default_signal_transport("https://export.arxiv.org/api/query", timeout=0.1)
    assert ssrf_exc.value.code == "ssrf_blocked"

    monkeypatch.setattr(
        sig_mod,
        "safe_request",
        lambda *_a, **_kw: (_ for _ in ()).throw(RedirectRefusedError(301, "https://other.example/")),
    )
    with pytest.raises(SignalFetchError) as redir_exc:
        default_signal_transport("https://export.arxiv.org/api/query")
    assert redir_exc.value.code == "redirect_refused" and redir_exc.value.status == 301


# --- 3. Deduplication, Idempotency, Filters & SQLite / PG Parity ---------------------------------------------------------


def _exercise_signal_store_contract(store: Any, clock: ManualClock) -> None:
    sources = store.list_sources()
    assert len(sources) == len(DEFAULT_SIGNAL_SOURCES)

    # First ingest from RSS feed
    res1 = store.ingest_source("google-research-blog", transport=lambda _u, _h: (200, SAMPLE_RSS, '"etag-v1"'))
    assert res1["ingested"] == 2 and res1["duplicates"] == 0 and res1["not_modified"] is False
    src_after = store.get_source("google-research-blog")
    assert src_after.etag == '"etag-v1"' and src_after.last_fetched_at is not None

    # Mark first signal as 'saved'
    first_id = res1["signals"][0].signal_id
    saved = store.update_signal_status(first_id, "saved")
    assert saved.status == "saved"

    # Repeat ingest with same items (and slightly varied tracking params): 0 new, status 'saved' preserved!
    clock.tick(120)
    seen_headers: list[dict[str, str]] = []

    def repeat_transport(_url: str, headers: dict[str, str]):
        seen_headers.append(headers)
        return SignalFetchResponse(status=200, body=SAMPLE_RSS, etag='"etag-v2"')

    res2 = store.ingest_source("google-research-blog", transport=repeat_transport)
    assert seen_headers[0].get("If-None-Match") == '"etag-v1"'
    assert res2["ingested"] == 0 and res2["duplicates"] == 2
    assert store.get_signal(first_id).status == "saved"

    # 304 Not Modified response
    res304 = store.ingest_source("google-research-blog", transport=lambda _u, _h: (304, b""))
    assert res304["not_modified"] is True and res304["ingested"] == 0

    # Ingest arXiv source too
    store.ingest_source("arxiv-cs-ai", transport=lambda _u: (200, SAMPLE_ARXIV_ATOM))

    # Filtering by category, status, source_id, q (including '%' literal escaping!), and limit
    all_listed = store.list_signals()
    assert all_listed["total"] == 3 and all_listed["counts_by_status"]["saved"] == 1
    assert all_listed["counts_by_status"]["new"] == 2
    assert all_listed["source_summary"]["total_sources"] == len(DEFAULT_SIGNAL_SOURCES)

    by_cat = store.list_signals(category="research")
    assert by_cat["count"] == 1 and by_cat["signals"][0]["source_id"] == "arxiv-cs-ai"

    by_status = store.list_signals(status="saved")
    assert by_status["count"] == 1 and by_status["signals"][0]["signal_id"] == first_id

    # Literal '42%' matches ONLY the summary containing '42%', not every row!
    by_pct = store.list_signals(q="42%")
    assert by_pct["count"] == 1 and "42%" in by_pct["signals"][0]["summary"]

    by_author = store.list_signals(q="Clara Lin")
    assert by_author["count"] == 1 and by_author["signals"][0]["source_id"] == "arxiv-cs-ai"

    # Source CRUD & disable toggle
    custom = store.create_source({
        "source_id": "custom-freshrss",
        "name": "Self-Hosted Public Bridge",
        "kind": "atom",
        "url": "https://feeds.example.org/ai.atom",
        "category": "community",
        "enabled": True,
    })
    assert custom.source_id == "custom-freshrss"
    with pytest.raises(WorkbenchConflict):
        store.create_source({
            "source_id": "custom-freshrss",
            "name": "Duplicate",
            "kind": "atom",
            "url": "https://feeds.example.org/ai.atom",
            "category": "community",
        })

    disabled = store.set_source_enabled("custom-freshrss", False)
    assert disabled.enabled is False
    with pytest.raises(WorkbenchConflict):
        store.ingest_source("custom-freshrss", transport=lambda _u: (200, SAMPLE_ARXIV_ATOM))

    assert store.delete_source("custom-freshrss") is True
    with pytest.raises(WorkbenchNotFound):
        store.delete_source("custom-freshrss")

    # DAG persistence (`depends_on` + `done_gate`) round-trip & validation parity across SQLite and PostgreSQL
    root_item = store.build_explicit_item(
        {
            "signal_id": "sig-dag-root-0001",
            "source_id": "arxiv-cs-ai",
            "title": "Lock signal schema",
            "url": "https://example.org/signals/dag-root",
            "category": "research",
            "status": "promoted",
            "depends_on": [],
            "done_gate": "All schema and migration checks pass <= 5s.",
        }
    )
    child_item = store.build_explicit_item(
        {
            "signal_id": "sig-dag-child-0002",
            "source_id": "arxiv-cs-ai",
            "title": "Render persisted DAG",
            "url": "https://example.org/signals/dag-child",
            "category": "research",
            "status": "saved",
            "depends_on": ["sig-dag-root-0001", "sig-dag-root-0001"],
            "done_gate": "Execution graph renders persisted edges.",
        }
    )
    dag_res = store.store_items([root_item, child_item])
    assert dag_res["ingested"] == 2
    fetched_root = store.get_signal("sig-dag-root-0001")
    fetched_child = store.get_signal("sig-dag-child-0002")
    assert fetched_root is not None and fetched_root.depends_on == ()
    assert fetched_root.done_gate == "All schema and migration checks pass <= 5s."
    assert fetched_child is not None and fetched_child.depends_on == ("sig-dag-root-0001",)
    assert fetched_child.done_gate == "Execution graph renders persisted edges."

    # Partial updates preserve untouched columns
    patched_gate = store.update_signal("sig-dag-child-0002", done_gate="Updated verification gate.")
    assert patched_gate.status == "saved"
    assert patched_gate.depends_on == ("sig-dag-root-0001",)
    assert patched_gate.done_gate == "Updated verification gate."

    max_deps = [f"sig-dep-{i:02d}" for i in range(DEPENDS_ON_MAX)]
    patched_deps = store.update_signal("sig-dag-child-0002", depends_on=max_deps)
    assert patched_deps.depends_on == tuple(max_deps)
    assert patched_deps.done_gate == "Updated verification gate."

    cleared = store.update_signal("sig-dag-child-0002", depends_on=[], done_gate="")
    assert cleared.depends_on == () and cleared.done_gate == "" and cleared.status == "saved"

    # Validation rejections: self-loop, trailing newline bypass, invalid IDs, credential-shaped dep IDs, >20 deps, >240 done_gate, control chars, credentials
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", depends_on=["sig-dag-child-0002"])
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", depends_on=["sig-dag-child-0002\n"])
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", depends_on=["sig-valid-01\n"])
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", depends_on=["ghp_" + "a" * 30])
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", depends_on=["BAD ID"])
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", depends_on=[f"sig-dep-{i:02d}" for i in range(DEPENDS_ON_MAX + 1)])
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", done_gate="x" * (DONE_GATE_MAX + 1))
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", done_gate="bad\nline")
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002", done_gate="token ghp_" + "A" * 36)
    with pytest.raises(WorkbenchInvalid):
        store.update_signal("sig-dag-child-0002")


def test_sqlite_signal_store_migrates_legacy_table_without_dag_columns(tmp_path: Path):
    import sqlite3

    db_file = str(tmp_path / "legacy-signals.sqlite")
    con = sqlite3.connect(db_file)
    con.executescript(
        """
        CREATE TABLE signal_sources (
            source_id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            kind TEXT NOT NULL,
            url TEXT NOT NULL,
            category TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            etag TEXT,
            last_fetched_at TEXT
        );
        CREATE TABLE signals (
            signal_id TEXT PRIMARY KEY,
            source_id TEXT NOT NULL,
            canonical_url TEXT NOT NULL,
            title TEXT NOT NULL,
            url TEXT NOT NULL,
            published_at TEXT,
            summary TEXT NOT NULL DEFAULT '',
            authors_json TEXT NOT NULL DEFAULT '[]',
            category TEXT NOT NULL,
            topics_json TEXT NOT NULL DEFAULT '[]',
            entities_json TEXT NOT NULL DEFAULT '[]',
            relevance_score REAL,
            status TEXT NOT NULL DEFAULT 'new',
            created_at TEXT NOT NULL,
            UNIQUE (source_id, canonical_url)
        );
        INSERT INTO signals (
            signal_id, source_id, canonical_url, title, url, published_at, summary,
            authors_json, category, topics_json, entities_json, relevance_score, status, created_at
        ) VALUES (
            'sig-legacy-0001', 'arxiv-cs-ai', 'https://example.org/legacy-1',
            'Legacy Signal Row', 'https://example.org/legacy-1', NULL, 'Pre-migration row.',
            '[]', 'research', '[]', '[]', 0.75, 'saved', '2026-12-01T00:00:00+00:00'
        );
        """
    )
    con.commit()
    con.close()

    with SqliteSignalStore(db_file) as store:
        legacy = store.get_signal("sig-legacy-0001")
        assert legacy is not None
        assert legacy.depends_on == ()
        assert legacy.done_gate == ""

        updated = store.update_signal(
            "sig-legacy-0001",
            depends_on=["sig-upstream-0001"],
            done_gate="Migrated row accepts persisted DAG links.",
        )
        assert updated.depends_on == ("sig-upstream-0001",)
        assert updated.done_gate == "Migrated row accepts persisted DAG links."


def test_pg_signal_store_migrates_legacy_table_without_dag_columns(pg_db: str):
    import psycopg
    from loop_engine.pg_checkpoint import PgSignalStore

    with psycopg.connect(pg_db, autocommit=True) as con:
        con.execute(
            """
            DROP TABLE IF EXISTS loop.signals, loop.signal_sources;
            CREATE SCHEMA IF NOT EXISTS loop;
            CREATE TABLE loop.signal_sources (
              source_id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              kind TEXT NOT NULL,
              url TEXT NOT NULL,
              category TEXT NOT NULL,
              enabled BOOLEAN NOT NULL DEFAULT TRUE,
              etag TEXT,
              last_fetched_at TIMESTAMPTZ
            );
            CREATE TABLE loop.signals (
              signal_id TEXT PRIMARY KEY,
              source_id TEXT NOT NULL,
              canonical_url TEXT NOT NULL,
              title TEXT NOT NULL,
              url TEXT NOT NULL,
              published_at TEXT,
              summary TEXT NOT NULL DEFAULT '',
              authors_json TEXT NOT NULL DEFAULT '[]',
              category TEXT NOT NULL,
              topics_json TEXT NOT NULL DEFAULT '[]',
              entities_json TEXT NOT NULL DEFAULT '[]',
              relevance_score DOUBLE PRECISION,
              status TEXT NOT NULL DEFAULT 'new',
              created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
              UNIQUE (source_id, canonical_url)
            );
            INSERT INTO loop.signals (
              signal_id, source_id, canonical_url, title, url, summary, category, status
            ) VALUES (
              'sig-pg-legacy-01', 'arxiv-cs-ai', 'https://example.org/pg-legacy',
              'Legacy PG Signal', 'https://example.org/pg-legacy', 'Pre-migration PG row.',
              'research', 'saved'
            );
            """
        )

    with PgSignalStore(pg_db) as store:
        legacy = store.get_signal("sig-pg-legacy-01")
        assert legacy is not None
        assert legacy.depends_on == ()
        assert legacy.done_gate == ""

        updated = store.update_signal(
            "sig-pg-legacy-01",
            depends_on=["sig-pg-upstream-01"],
            done_gate="PG legacy row migrated cleanly.",
        )
        assert updated.depends_on == ("sig-pg-upstream-01",)
        assert updated.done_gate == "PG legacy row migrated cleanly."


def test_pg_signal_store_least_privilege_non_owner_role(pg_server, tmp_path: Path):
    """Production c1 runs loop-engine as a least-privilege role (USAGE on schema loop, DML on signal tables, NO CREATE
    or ALTER/owner rights). With sql/loop_schema.sql applied by the DB owner, PgSignalStore must initialize, seed
    defaults, ingest, patch depends_on/done_gate, and list without ever invoking CREATE TABLE or ALTER TABLE."""
    import os
    import secrets
    import psycopg
    from psycopg import sql as pg_sql
    from loop_engine.pg_checkpoint import PgSignalStore

    dbname = pg_server.fresh_db(schema=True)
    role = "sig_lp_" + secrets.token_hex(6)
    pw = "lp-" + secrets.token_hex(12)
    passfile = tmp_path / "lp_pgpass"
    passfile.write_text(f"*:*:*:{role}:{pw}\n", encoding="utf-8")
    os.chmod(passfile, 0o600)
    lp_dsn = pg_server.dsn(dbname, user=role, passfile=str(passfile))

    try:
        with psycopg.connect(pg_server.dsn(dbname), autocommit=True) as admin:
            admin.execute(
                pg_sql.SQL(
                    "CREATE ROLE {role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD {pw}"
                ).format(role=pg_sql.Identifier(role), pw=pg_sql.Literal(pw))
            )
            admin.execute(pg_sql.SQL("REVOKE ALL ON DATABASE {db} FROM PUBLIC").format(db=pg_sql.Identifier(dbname)))
            admin.execute(
                pg_sql.SQL("GRANT CONNECT ON DATABASE {db} TO {role}").format(
                    db=pg_sql.Identifier(dbname), role=pg_sql.Identifier(role)
                )
            )
            admin.execute(pg_sql.SQL("REVOKE ALL ON SCHEMA loop FROM {role}").format(role=pg_sql.Identifier(role)))
            admin.execute(pg_sql.SQL("GRANT USAGE ON SCHEMA loop TO {role}").format(role=pg_sql.Identifier(role)))
            admin.execute(
                pg_sql.SQL(
                    "GRANT SELECT, INSERT, UPDATE, DELETE ON loop.signal_sources, loop.signals TO {role}"
                ).format(role=pg_sql.Identifier(role))
            )

            # Confirm least-privilege boundary: USAGE=true, CREATE=false, and role does not own signal tables.
            has_usage, has_create = admin.execute(
                "SELECT has_schema_privilege(%s, 'loop', 'USAGE'), has_schema_privilege(%s, 'loop', 'CREATE')",
                (role, role),
            ).fetchone()
            assert has_usage is True and has_create is False

        # Direct DDL as the least-privilege role MUST fail with SQLSTATE 42501 (insufficient_privilege).
        with psycopg.connect(lp_dsn, autocommit=True) as lp_con:
            with pytest.raises(psycopg.errors.InsufficientPrivilege) as create_exc:
                lp_con.execute("CREATE TABLE loop.lp_forbidden (id INT)")
            assert create_exc.value.sqlstate == "42501"
            with pytest.raises(psycopg.errors.InsufficientPrivilege) as alter_exc:
                lp_con.execute("ALTER TABLE loop.signals ADD COLUMN lp_forbidden TEXT")
            assert alter_exc.value.sqlstate == "42501"

        # PgSignalStore (with default create_tables=True, seed_defaults=True) must succeed without DDL.
        clock = ManualClock()
        with PgSignalStore(lp_dsn, clock=clock) as store:
            sources = store.list_sources()
            assert len(sources) == len(DEFAULT_SIGNAL_SOURCES)

            ing = store.ingest_source("google-research-blog", transport=lambda _u, _h: (200, SAMPLE_RSS, '"lp-v1"'))
            assert ing["ingested"] == 2 and ing["duplicates"] == 0
            sig_a = ing["signals"][0].signal_id
            sig_b = ing["signals"][1].signal_id

            patched = store.update_signal(
                sig_b,
                status="saved",
                depends_on=[sig_a],
                done_gate="Least-privilege PG role verifies DAG persistence.",
            )
            assert patched.status == "saved"
            assert patched.depends_on == (sig_a,)
            assert patched.done_gate == "Least-privilege PG role verifies DAG persistence."

            listed = store.list_signals(status="saved")
            assert listed["count"] == 1
            assert listed["signals"][0]["signal_id"] == sig_b
            assert listed["signals"][0]["depends_on"] == [sig_a]
            assert listed["signals"][0]["done_gate"] == "Least-privilege PG role verifies DAG persistence."

        # Legacy upgrade path: a pre-DAG loop.signals table upgraded by sql/loop_schema.sql as DB owner
        # must also work for the least-privilege role without attempting ALTER TABLE.
        legacy_db = pg_server.fresh_db(schema=False)
        lp_legacy_dsn = pg_server.dsn(legacy_db, user=role, passfile=str(passfile))
        try:
            with psycopg.connect(pg_server.dsn(legacy_db), autocommit=True) as admin:
                admin.execute(
                    """
                    CREATE SCHEMA IF NOT EXISTS loop;
                    CREATE TABLE loop.signal_sources (
                      source_id TEXT PRIMARY KEY,
                      name TEXT NOT NULL,
                      kind TEXT NOT NULL,
                      url TEXT NOT NULL,
                      category TEXT NOT NULL,
                      enabled BOOLEAN NOT NULL DEFAULT TRUE,
                      etag TEXT,
                      last_fetched_at TIMESTAMPTZ
                    );
                    CREATE TABLE loop.signals (
                      signal_id TEXT PRIMARY KEY,
                      source_id TEXT NOT NULL,
                      canonical_url TEXT NOT NULL,
                      title TEXT NOT NULL,
                      url TEXT NOT NULL,
                      published_at TEXT,
                      summary TEXT NOT NULL DEFAULT '',
                      authors_json TEXT NOT NULL DEFAULT '[]',
                      category TEXT NOT NULL,
                      topics_json TEXT NOT NULL DEFAULT '[]',
                      entities_json TEXT NOT NULL DEFAULT '[]',
                      relevance_score DOUBLE PRECISION,
                      status TEXT NOT NULL DEFAULT 'new',
                      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                      UNIQUE (source_id, canonical_url)
                    );
                    INSERT INTO loop.signals (
                      signal_id, source_id, canonical_url, title, url, summary, category, status
                    ) VALUES (
                      'sig-lp-legacy-01', 'arxiv-cs-ai', 'https://example.org/lp-legacy',
                      'Legacy LP Signal', 'https://example.org/lp-legacy', 'Pre-DAG legacy row.',
                      'research', 'saved'
                    );
                    """
                )
                admin.execute((SERVICE / "sql" / "loop_schema.sql").read_text(encoding="utf-8"))
                admin.execute(
                    pg_sql.SQL("REVOKE ALL ON DATABASE {db} FROM PUBLIC").format(db=pg_sql.Identifier(legacy_db))
                )
                admin.execute(
                    pg_sql.SQL("GRANT CONNECT ON DATABASE {db} TO {role}").format(
                        db=pg_sql.Identifier(legacy_db), role=pg_sql.Identifier(role)
                    )
                )
                admin.execute(pg_sql.SQL("GRANT USAGE ON SCHEMA loop TO {role}").format(role=pg_sql.Identifier(role)))
                admin.execute(
                    pg_sql.SQL(
                        "GRANT SELECT, INSERT, UPDATE, DELETE ON loop.signal_sources, loop.signals TO {role}"
                    ).format(role=pg_sql.Identifier(role))
                )

            with PgSignalStore(lp_legacy_dsn, clock=clock) as legacy_store:
                row = legacy_store.get_signal("sig-lp-legacy-01")
                assert row is not None and row.depends_on == () and row.done_gate == ""
                patched_legacy = legacy_store.update_signal(
                    "sig-lp-legacy-01",
                    depends_on=["sig-lp-root-01"],
                    done_gate="Upgraded by owner loop_schema.sql; patched by least-privilege role.",
                )
                assert patched_legacy.depends_on == ("sig-lp-root-01",)
                assert patched_legacy.done_gate == "Upgraded by owner loop_schema.sql; patched by least-privilege role."
        finally:
            pg_server.drop_db(legacy_db)
    finally:
        pg_server.drop_db(dbname)
        with pg_server.admin() as admin:
            admin.execute(pg_sql.SQL("DROP ROLE IF EXISTS {role}").format(role=pg_sql.Identifier(role)))


def test_workbench_signals_dag_http_roundtrip_and_validation(tmp_path: Path, start_server):
    sig_db = str(tmp_path / "signals-dag-http.sqlite")
    call = start_server(signals_factory=lambda: SqliteSignalStore(sig_db))

    # 1. Ingest explicit items with depends_on + done_gate
    status, body, _ = call(
        "POST",
        "/workbench/signals/ingest",
        {
            "source_id": "manual-dag",
            "category": "engineering",
            "items": [
                {
                    "signal_id": "sig-step-1",
                    "title": "Define persisted signal schema",
                    "url": "https://example.org/dag/step-1",
                    "status": "promoted",
                    "depends_on": [],
                    "done_gate": "SQLite and Postgres migrations verified.",
                },
                {
                    "signal_id": "sig-step-2",
                    "title": "Render real persisted edges in UI",
                    "url": "https://example.org/dag/step-2",
                    "status": "saved",
                    "depends_on": ["sig-step-1"],
                    "done_gate": "Execution graph renders sig-step-1 -> sig-step-2.",
                },
            ],
        },
        headers=ACTOR,
    )
    assert status == 201 and body["ingested"] == 2
    by_id = {s["signal_id"]: s for s in body["signals"]}
    assert by_id["sig-step-1"]["depends_on"] == []
    assert by_id["sig-step-1"]["done_gate"] == "SQLite and Postgres migrations verified."
    assert by_id["sig-step-2"]["depends_on"] == ["sig-step-1"]
    assert by_id["sig-step-2"]["done_gate"] == "Execution graph renders sig-step-1 -> sig-step-2."

    # 2. GET list and GET single preserve depends_on + done_gate
    st_list, list_body, _ = call("GET", "/workbench/signals")
    assert st_list == 200 and list_body["count"] == 2
    listed = {s["signal_id"]: s for s in list_body["signals"]}
    assert listed["sig-step-2"]["depends_on"] == ["sig-step-1"]

    st_one, one_body, _ = call("GET", "/workbench/signals/sig-step-2")
    assert st_one == 200
    assert one_body["signal"]["depends_on"] == ["sig-step-1"]
    assert one_body["signal"]["done_gate"] == "Execution graph renders sig-step-1 -> sig-step-2."

    # 3. PATCH only depends_on + done_gate without status preserves existing status
    st_patch, patch_body, _ = call(
        "PATCH",
        "/workbench/signals/sig-step-2",
        {
            "depends_on": ["sig-step-1", "sig-extra-0"],
            "done_gate": "Both upstream gates verified <= 5 active.",
        },
        headers=ACTOR,
    )
    assert st_patch == 200
    assert patch_body["signal"]["status"] == "saved"
    assert patch_body["signal"]["depends_on"] == ["sig-step-1", "sig-extra-0"]
    assert patch_body["signal"]["done_gate"] == "Both upstream gates verified <= 5 active."

    # 4. PATCH status + depends_on + done_gate together
    st_patch2, patch_body2, _ = call(
        "PATCH",
        "/workbench/signals/sig-step-2",
        {"status": "promoted", "depends_on": ["sig-step-1"], "done_gate": "CI green and merged."},
        headers=ACTOR,
    )
    assert st_patch2 == 200
    assert patch_body2["signal"]["status"] == "promoted"
    assert patch_body2["signal"]["depends_on"] == ["sig-step-1"]
    assert patch_body2["signal"]["done_gate"] == "CI green and merged."

    # 5. Strict validation errors -> 400
    assert call("PATCH", "/workbench/signals/sig-step-2", {"depends_on": ["sig-step-2"]}, headers=ACTOR)[0] == 400
    assert call("PATCH", "/workbench/signals/sig-step-2", {"depends_on": ["INVALID ID"]}, headers=ACTOR)[0] == 400
    assert call("PATCH", "/workbench/signals/sig-step-2", {"depends_on": None}, headers=ACTOR)[0] == 400
    assert call("PATCH", "/workbench/signals/sig-step-2", {"done_gate": None}, headers=ACTOR)[0] == 400
    assert call("PATCH", "/workbench/signals/sig-step-2", {"index_rag": True}, headers=ACTOR)[0] == 400
    assert (
        call(
            "PATCH",
            "/workbench/signals/sig-step-2",
            {"depends_on": [f"sig-id-{i:02d}" for i in range(DEPENDS_ON_MAX + 1)]},
            headers=ACTOR,
        )[0]
        == 400
    )
    assert (
        call(
            "PATCH",
            "/workbench/signals/sig-step-2",
            {"done_gate": "z" * (DONE_GATE_MAX + 1)},
            headers=ACTOR,
        )[0]
        == 400
    )
    assert (
        call(
            "POST",
            "/workbench/signals/ingest",
            {
                "items": [
                    {
                        "signal_id": "sig-self-loop",
                        "title": "Self loop",
                        "url": "https://example.org/dag/self-loop",
                        "depends_on": ["sig-self-loop"],
                    }
                ]
            },
            headers=ACTOR,
        )[0]
        == 400
    )

    # 6. Helper sanity checks
    assert check_signal_depends_on(["sig-a1", "sig-a1", "sig-b2"]) == ("sig-a1", "sig-b2")
    assert check_signal_done_gate("  Verify   build <= 5s  ") == "Verify build <= 5s"
    assert SignalItem(
        signal_id="sig-default-check",
        source_id="manual",
        title="Default fields",
        url="https://example.org/default",
        published_at=None,
        summary="",
        authors=(),
        category="research",
        topics=(),
        entities=(),
        relevance_score=None,
        status="new",
        created_at="2026-12-12T00:00:00+00:00",
    ).to_dict()["depends_on"] == []


def test_sqlite_signal_store_deduplication_filters_and_source_crud(tmp_path: Path):
    clock = ManualClock()
    with SqliteSignalStore(str(tmp_path / "signals.sqlite"), clock=clock) as store:
        _exercise_signal_store_contract(store, clock)


def test_pg_signal_store_parity(pg_db: str):
    from loop_engine.pg_checkpoint import PgSignalStore

    clock = ManualClock()
    with PgSignalStore(pg_db, clock=clock) as store:
        _exercise_signal_store_contract(store, clock)


def test_canonicalize_url_and_signal_id_determinism():
    u1 = canonicalize_signal_url("https://ArXiv.org:443/abs/2612.01234v1?utm_source=x&utm_medium=y#abs")
    u2 = canonicalize_signal_url("http://arxiv.org/abs/2612.01234v1")
    assert u1 == u2 == "https://arxiv.org/abs/2612.01234v1"
    assert make_signal_id("arxiv-cs-ai", u1) == make_signal_id("arxiv-cs-ai", u2)


# --- 4. Optional System-1 Triage Enrichment & Fail-Safe Degradation ------------------------------------------------------


def _mock_system1_client(*, fail: bool = False) -> tuple[System1Client, list[str]]:
    calls: list[str] = []

    def transport(req: System1Request) -> System1Response:
        calls.append(req.url)
        if fail:
            return System1Response(503, b'{"error":"unavailable"}')
        if req.url.endswith("/classify"):
            payload = {
                "top_label": "quantization_inference",
                "scores": {
                    "quantization_inference": 0.93,
                    "llm_architecture": 0.64,
                    "low_signal_noise": 0.04,
                },
                "model": "ModernBERT-large-zeroshot",
            }
            return System1Response(200, json.dumps(payload).encode("utf-8"))
        if req.url.endswith("/extract"):
            payload = {
                "entities": [
                    {"text": "MoE", "label": "model", "score": 0.88, "start": 0, "end": 3},
                    {"text": "arXiv", "label": "organization", "score": 0.72, "start": 10, "end": 15},
                ]
            }
            return System1Response(200, json.dumps(payload).encode("utf-8"))
        return System1Response(200, b'{"ok":true,"status":"ok"}')

    cfg = System1Config(base_url="http://127.0.0.1:8082", policy_mode="advisory")
    return System1Client(cfg, transport=transport), calls


def test_system1_triage_enriches_and_skips_duplicates_and_degrades_safely():
    good_s1, calls = _mock_system1_client(fail=False)
    with SqliteSignalStore(":memory:") as store:
        res = store.ingest_source(
            "arxiv-cs-ai",
            transport=lambda _u: (200, SAMPLE_ARXIV_ATOM),
            system1=good_s1,
        )
        assert res["ingested"] == 1
        assert len(calls) == 2  # one /v1/classify + one /v1/extract
        item = res["signals"][0]
        assert item.relevance_score == 0.93
        assert "quantization_inference" in item.topics and "llm_architecture" in item.topics
        assert "cs.AI" in item.topics
        assert any(e["text"] == "MoE" and e["label"] == "model" for e in item.entities)

        # Duplicate ingest must NOT call System-1 again
        res_dup = store.ingest_source(
            "arxiv-cs-ai",
            transport=lambda _u: (200, SAMPLE_ARXIV_ATOM),
            system1=good_s1,
        )
        assert res_dup["ingested"] == 0 and res_dup["duplicates"] == 1
        assert len(calls) == 2

    # Failing System-1 never crashes ingest
    broken_s1, broken_calls = _mock_system1_client(fail=True)
    with SqliteSignalStore(":memory:") as store:
        res_fallback = store.ingest_source(
            "hf-daily-papers",
            transport=lambda _u: (200, SAMPLE_HF_PAPERS_JSON),
            system1=broken_s1,
        )
        assert res_fallback["ingested"] == 2
        assert len(broken_calls) == 4
        assert res_fallback["signals"][0].relevance_score is None
        assert res_fallback["signals"][0].topics == ("RAG", "Embeddings", "BM25")

    # None System-1 leaves item untouched
    raw_item = parse_signal_feed(SAMPLE_ARXIV_ATOM, kind="arxiv", source_id="arxiv-cs-ai", category="research")[0]
    assert triage_signal(raw_item, None) == raw_item

    # Low-signal noise classification depresses relevance_score and omits noise label from topics
    def noise_transport(req: System1Request) -> System1Response:
        if req.url.endswith("/classify"):
            return System1Response(
                200,
                json.dumps({
                    "top_label": "low_signal_noise",
                    "scores": {"low_signal_noise": 0.92, "open_source_release": 0.15},
                }).encode("utf-8"),
            )
        return System1Response(200, b'{"entities":[]}')

    noise_s1 = System1Client(System1Config(base_url="http://127.0.0.1:8082", policy_mode="advisory"), transport=noise_transport)
    triaged_noise = triage_signal(raw_item, noise_s1)
    assert triaged_noise.relevance_score == 0.08
    assert "low_signal_noise" not in triaged_noise.topics


# --- 5. Optional Hybrid Dense RAG Indexing -------------------------------------------------------------------------------


class FakeEmbedder(EmbeddingProducer):
    name = "fake-bge-small"

    def embed(self, texts: list[str]) -> list[list[float]]:
        vectors: list[list[float]] = []
        for t in texts:
            low = t.lower()
            vectors.append([
                1.0 if "quantization" in low or "moe" in low else 0.05,
                1.0 if "jepa" in low or "video" in low else 0.05,
                0.25,
            ])
        return vectors


def test_rag_indexing_makes_saved_signals_searchable_in_hybrid_rag():
    parsed = [
        *parse_signal_feed(SAMPLE_ARXIV_ATOM, kind="arxiv", source_id="arxiv-cs-ai", category="research"),
        *parse_signal_feed(SAMPLE_HF_PAPERS_JSON, kind="hf_papers", source_id="hf-daily-papers", category="research"),
    ]
    doc = signal_to_chunked_document(parsed[0])
    assert doc.source_ref.startswith("signal:arxiv-cs-ai:sig-") and len(doc.chunks) >= 1

    with SqliteRagStore(":memory:", embedder=FakeEmbedder()) as rag:
        results = index_signals_into_rag(parsed, rag)
        assert len(results) == 3
        assert all(r.created is True and r.embedded >= 1 for r in results)

        # Idempotent re-index
        again = index_signal_into_rag(parsed[0], rag)
        assert again is not None and again.created is False

        found = rag.search("Sub-4-Bit Quantization MoE", limit=3)
        assert found.vector_search_ok is True
        assert len(found.hits) >= 1
        assert found.hits[0].source_ref == f"signal:arxiv-cs-ai:{parsed[0].signal_id}"

    # Filtered RAG indexing by status and min_relevance
    from dataclasses import replace as dc_replace

    high_saved = dc_replace(parsed[0], status="saved", relevance_score=0.91)
    low_saved = dc_replace(parsed[1], status="saved", relevance_score=0.25)
    dismissed_high = dc_replace(parsed[2], status="dismissed", relevance_score=0.95)
    with SqliteRagStore(":memory:") as rag_filtered:
        filtered_res = index_signals_into_rag(
            [high_saved, low_saved, dismissed_high],
            rag_filtered,
            statuses={"saved", "promoted"},
            min_relevance=0.8,
        )
        assert len(filtered_res) == 1


# --- 6. Workbench Signals HTTP Routes, Validation & Admin-Gate Enforcement -----------------------------------------------


def test_workbench_signals_api_routes_end_to_end(tmp_path: Path, start_server):
    sig_db = str(tmp_path / "signals.sqlite")
    rag_db = str(tmp_path / "rag.sqlite")
    good_s1, _ = _mock_system1_client(fail=False)

    feeds_by_url = {
        "https://huggingface.co/api/daily_papers": SAMPLE_HF_PAPERS_JSON,
        "https://github.com/ggml-org/llama.cpp/releases.atom": SAMPLE_GITHUB_RELEASES_ATOM,
    }

    def offline_transport(url: str) -> tuple[int, bytes]:
        if url not in feeds_by_url:
            return 404, b"not mocked"
        return 200, feeds_by_url[url]

    call = start_server(
        signals_factory=lambda: SqliteSignalStore(sig_db),
        rag_factory=lambda: SqliteRagStore(rag_db, embedder=FakeEmbedder()),
        signal_transport=offline_transport,
        signal_system1=good_s1,
    )

    # 1. GET /workbench/signals/sources
    status, sources_body, _ = call("GET", "/workbench/signals/sources")
    assert status == 200
    assert sources_body["count"] == len(DEFAULT_SIGNAL_SOURCES)
    assert sources_body["enabled_count"] == len(DEFAULT_SIGNAL_SOURCES)

    # 2. POST /workbench/signals/ingest (source mode)
    status, ing_body, _ = call("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"}, headers=ACTOR)
    assert status == 201
    assert ing_body["mode"] == "source" and ing_body["ingested"] == 2 and ing_body["duplicates"] == 0
    assert ing_body["triage_enabled"] is True
    assert ing_body["signals"][0]["relevance_score"] == 0.93

    # Repeat ingest is idempotent (200, ingested=0, duplicates=2)
    status, dup_body, _ = call("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"}, headers=ACTOR)
    assert status == 200 and dup_body["ingested"] == 0 and dup_body["duplicates"] == 2

    # 3. POST /workbench/signals/ingest (explicit items mode + index_rag=True)
    status, explicit_body, _ = call(
        "POST",
        "/workbench/signals/ingest",
        {
            "source_id": "manual-radar",
            "category": "engineering",
            "index_rag": True,
            "items": [
                {
                    "title": "Zero-Copy Virtio-FS Shared Caches for Sandboxes",
                    "url": "https://engineering.example.com/posts/virtiofs-zero-copy",
                    "summary": "Shared page-cache mapping reduces microVM cold start memory footprint by 60 percent.",
                    "authors": ["S. Systems"],
                    "topics": ["virtualization"],
                }
            ],
        },
        headers=ACTOR,
    )
    assert status == 201 and explicit_body["ingested"] == 1 and explicit_body["rag_indexed"] == 1
    manual_sig_id = explicit_body["signals"][0]["signal_id"]

    # Verify RAG search endpoint immediately finds the indexed signal
    rag_status, rag_body, _ = call("POST", "/workbench/rag/search", {"query": "Virtio-FS Shared Caches microVM"})
    assert rag_status == 200 and rag_body["count"] >= 1
    assert any(manual_sig_id in h["source_ref"] for h in rag_body["hits"])

    # 4. GET /workbench/signals with filters & source_summary
    status, list_body, _ = call("GET", "/workbench/signals?category=research&limit=10")
    assert status == 200 and list_body["count"] == 2 and list_body["total"] == 2
    assert list_body["source_summary"]["total_sources"] == len(DEFAULT_SIGNAL_SOURCES)

    status, q_body, _ = call("GET", "/workbench/signals?q=V-JEPA")
    assert status == 200 and q_body["count"] == 1
    jepa_id = q_body["signals"][0]["signal_id"]

    # 5. PATCH /workbench/signals/<signal_id> -> saved / promoted / dismissed / new
    status, patch_body, _ = call("PATCH", f"/workbench/signals/{jepa_id}", {"status": "promoted"}, headers=ACTOR)
    assert status == 200
    assert patch_body["signal"]["status"] == "promoted"
    assert patch_body["rag_indexed"] is True

    status, get_one, _ = call("GET", f"/workbench/signals/{jepa_id}")
    assert status == 200 and get_one["signal"]["status"] == "promoted"

    status, promoted_list, _ = call("GET", "/workbench/signals?status=promoted")
    assert status == 200 and promoted_list["count"] == 1 and promoted_list["signals"][0]["signal_id"] == jepa_id
    assert promoted_list["counts_by_status"]["promoted"] == 1

    # 6. Source CRUD & toggle via HTTP endpoints
    status, created_src, src_hdrs = call(
        "POST",
        "/workbench/signals/sources",
        {
            "source_id": "custom-rsshub",
            "name": "Custom Public Bridge",
            "kind": "rss",
            "url": "https://rsshub.example.org/reddit/r/LocalLLaMA",
            "category": "community",
        },
        headers=ACTOR,
    )
    assert status == 201 and created_src["source"]["source_id"] == "custom-rsshub"
    assert src_hdrs.get("Location") == "/workbench/signals/sources/custom-rsshub"

    status, toggled_src, _ = call(
        "PATCH",
        "/workbench/signals/sources/custom-rsshub",
        {"enabled": False},
        headers=ACTOR,
    )
    assert status == 200 and toggled_src["source"]["enabled"] is False
    assert call("POST", "/workbench/signals/ingest", {"source_id": "custom-rsshub"}, headers=ACTOR)[0] == 409
    assert call("DELETE", "/workbench/signals/sources/custom-rsshub", headers=ACTOR)[0] == 200
    assert call("DELETE", "/workbench/signals/sources/custom-rsshub", headers=ACTOR)[0] == 404


def test_workbench_signals_transport_error_mapping(tmp_path: Path, start_server):
    sig_db = str(tmp_path / "signals.sqlite")
    mode = {"err": "ssrf"}

    def err_transport(_url: str) -> tuple[int, bytes]:
        if mode["err"] == "ssrf":
            raise SignalFetchError("blocked", code="ssrf_blocked")
        if mode["err"] == "big":
            raise SignalFetchError("too big", code="response_too_large")
        return 500, b"upstream down"

    call = start_server(
        signals_factory=lambda: SqliteSignalStore(sig_db),
        signal_transport=err_transport,
    )
    status, body, _ = call("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"}, headers=ACTOR)
    assert status == 403 and body["code"] == "ssrf_blocked"

    mode["err"] = "big"
    status, body, _ = call("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"}, headers=ACTOR)
    assert status == 413 and body["code"] == "response_too_large"

    mode["err"] = "500"
    status, body, _ = call("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"}, headers=ACTOR)
    assert status == 502 and body["code"] == "http_error"


def test_workbench_signals_admin_gate_and_validation(tmp_path: Path, start_server):
    wb_db = str(tmp_path / "wb.sqlite")
    sig_db = str(tmp_path / "signals.sqlite")
    box_tokens = BoxTokens(b"k" * 32)
    boxes = BoxController(tokens=box_tokens)

    call = start_server(
        workbench_factory=lambda: SqliteWorkbenchStore(wb_db),
        signals_factory=lambda: SqliteSignalStore(sig_db),
        worker_token=WORKER_TOKEN,
        box_controller=boxes,
        signal_transport=lambda _u: (200, b"<not-xml"),
    )

    # Unauthenticated -> 401
    unauth = HttpClient(call.port, None)
    assert unauth("GET", "/workbench/signals")[0] == 401
    assert unauth("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"})[0] == 401
    assert unauth("PATCH", "/workbench/signals/sig-000000000000000000000000", {"status": "saved"})[0] == 401

    # Wrong bearer token -> 401
    wrong = HttpClient(call.port, "wrong-bearer-token-value")
    assert wrong("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"})[0] == 401

    # Non-admin worker token -> 403
    worker_client = HttpClient(call.port, WORKER_TOKEN)
    assert worker_client("GET", "/workbench/signals")[0] == 403
    assert worker_client("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"})[0] == 403
    assert worker_client("PATCH", "/workbench/signals/sig-000000000000000000000000", {"status": "saved"})[0] == 403

    # Non-admin box token -> 403
    minted_box_tok, _ = box_tokens.mint("bx-0123456789abcdef", "agent-1", "run-1")
    box_client = HttpClient(call.port, minted_box_tok)
    assert box_client("POST", "/workbench/signals/ingest", {"source_id": "hf-daily-papers"})[0] == 403

    # Invalid actor header -> 400
    assert call(
        "POST",
        "/workbench/signals/ingest",
        {"source_id": "hf-daily-papers"},
        headers={"X-Central-Hub-Actor": "bad actor!"},
    )[0] == 400

    # Input validation -> 400 / 404 / 405 / 422
    assert call("GET", "/workbench/signals?unknown=1")[0] == 400
    assert call("GET", "/workbench/signals?status=invalid")[0] == 400
    assert call("GET", "/workbench/signals?limit=0")[0] == 400
    assert call("GET", "/workbench/signals?limit=999")[0] == 400
    assert call("GET", "/workbench/signals/sources?extra=1")[0] == 400
    assert call("POST", "/workbench/signals", {})[0] == 405
    assert call("GET", "/workbench/signals/ingest")[0] == 405
    assert call("POST", "/workbench/signals/ingest", {})[0] == 400
    assert call("POST", "/workbench/signals/ingest", {"items": []})[0] == 400
    assert call("POST", "/workbench/signals/ingest", {"source_id": "Bad Uppercase"})[0] == 400
    assert call("POST", "/workbench/signals/ingest", {"source_id": "no-such-source"})[0] == 404
    assert call("POST", "/workbench/signals/ingest", {"source_id": "google-research-blog"})[0] == 422
    assert call("PATCH", "/workbench/signals/BAD%20ID", {"status": "saved"})[0] == 400
    assert call("PATCH", "/workbench/signals/sig-000000000000000000000000", {"status": "archived"})[0] == 400
    assert call("PATCH", "/workbench/signals/sig-000000000000000000000000", {})[0] == 400
    assert call("PATCH", "/workbench/signals/sig-000000000000000000000000", {"status": "saved"})[0] == 404
    assert call("GET", "/workbench/signals/a/b/c")[0] == 404

    # Credential-tainted explicit item is rejected with 400 and not stored
    fake_secret = "ghp_" + "A" * 36
    cred_status, cred_body, _ = call(
        "POST",
        "/workbench/signals/ingest",
        {"items": [{"title": "Release notes", "url": "https://example.org/r1", "summary": f"token {fake_secret}"}]},
        headers=ACTOR,
    )
    assert cred_status == 400 and fake_secret not in json.dumps(cred_body)
    assert call("GET", "/workbench/signals")[1]["total"] == 0

    # Server without signals_factory -> 503
    off_client = start_server(signals_factory=None)
    assert off_client("GET", "/workbench/signals")[0] == 503

    # Log route redaction
    assert _logged_route("/workbench/signals?q=secret") == "/workbench/signals"
    assert _logged_route("/workbench/signals/sources") == "/workbench/signals/sources"
    assert _logged_route("/workbench/signals/sources/custom-id") == "/workbench/signals/sources/*"
    assert _logged_route("/workbench/signals/ingest") == "/workbench/signals/ingest"
    assert _logged_route("/workbench/signals/sig-abcdef123456") == "/workbench/signals/*"


# --- 7. Default Source Catalog Hygiene & Zero-Dependency Verification ----------------------------------------------------


def test_cli_signals_factory_sqlite(tmp_path: Path):
    import argparse
    from loop_engine.cli import _signals_factory

    db_path = str(tmp_path / "cli-signals.sqlite")
    factory = _signals_factory(argparse.Namespace(pg_dsn_env=None, db=db_path))
    with factory() as store:
        assert isinstance(store, SqliteSignalStore)
        assert len(store.list_sources()) == len(DEFAULT_SIGNAL_SOURCES)


def test_default_sources_are_public_https_foss_and_zero_private_leakage():
    assert len(DEFAULT_SIGNAL_SOURCES) >= 15
    seen_ids: set[str] = set()
    kinds_covered: set[str] = set()
    for src in DEFAULT_SIGNAL_SOURCES:
        assert src.source_id not in seen_ids
        seen_ids.add(src.source_id)
        assert src.kind in SIGNAL_SOURCE_KINDS
        kinds_covered.add(src.kind)
        assert check_public_feed_url(src.url) == src.url
        assert src.url.startswith("https://")
    assert {"arxiv", "hf_papers", "rss", "github_releases"} <= kinds_covered
    assert SIGNAL_STATUSES == ("new", "saved", "dismissed", "promoted")

    # Verify zero private hostnames, Tailscale/RFC1918 IP literals, or owner identifiers in new modules
    tailnet_sfx = "".join(("ts", r"\.", "net"))
    private_ip_re = re.compile(rf"(?:\b10\.\d+\.\d+\.\d+\b|\b100\.\d+\.\d+\.\d+\b|{tailnet_sfx})")
    forbidden_tokens = (
        "".join(("hill", "90")),
        "".join(("palap", "llm")),
        "".join(("daldt", "jump")),
        "".join(("pdehv", "prox")),
        "".join(("jon", "hill")),
    )
    for rel_path in (
        "src/loop_engine/signals.py",
        "tests/test_signals.py",
    ):
        content = (SERVICE / rel_path).read_text(encoding="utf-8")
        assert not private_ip_re.search(content), f"private IP or tailnet domain found in {rel_path}"
        low = content.lower()
        for tok in forbidden_tokens:
            assert tok not in low, f"private identifier found in {rel_path}"

    # Verify pyproject.toml has zero runtime dependencies and zero modifications
    import tomllib

    pyproject = tomllib.loads((SERVICE / "pyproject.toml").read_text(encoding="utf-8"))
    assert pyproject["project"]["dependencies"] == []
    assert list(pyproject["project"]["optional-dependencies"]) == ["pg"]
    proc = subprocess.run(
        ["git", "diff", "--name-only", "HEAD", "--", "pyproject.toml"],
        cwd=SERVICE,
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.stdout.strip() == ""


def test_default_signal_transport_preserves_etag_and_allows_304_without_redirects(monkeypatch):
    import time
    from loop_engine import safe_fetch as sf
    from loop_engine import signals as sig_mod

    # 1. Verify safe_fetch._read preserves ETag and permits 304 ONLY when allow_not_modified=True,
    #    while still refusing 302 redirects even when allow_not_modified=True.
    class _FakeResp:
        def __init__(self, status: int, body: bytes = b"", headers: dict[str, str] | None = None):
            self.status = status
            self._body = body
            self._pos = 0
            self._headers = {k.lower(): v for k, v in (headers or {}).items()}
            self.length = len(body)

        def getheader(self, name: str, default=None):
            return self._headers.get(name.lower(), default)

        def read(self, n: int = -1) -> bytes:
            if self._pos >= len(self._body):
                return b""
            chunk = self._body[self._pos : self._pos + n] if n > 0 else self._body[self._pos :]
            self._pos += len(chunk)
            return chunk

    class _FakeSock:
        def settimeout(self, t: float) -> None:
            pass

    page_200 = sf._read(
        _FakeResp(200, b"<rss/>", {"Content-Type": "application/xml", "ETag": '"v1-abc"'}),
        _FakeSock(),  # type: ignore[arg-type]
        "https://feeds.example.org/rss.xml",
        "93.184.216.34",
        time.monotonic() + 5.0,
        1024,
        False,
        allow_not_modified=True,
    )
    assert page_200.status == 200 and page_200.etag == '"v1-abc"'

    page_304 = sf._read(
        _FakeResp(304, b"", {"ETag": '"v1-abc"'}),
        _FakeSock(),  # type: ignore[arg-type]
        "https://feeds.example.org/rss.xml",
        "93.184.216.34",
        time.monotonic() + 5.0,
        1024,
        False,
        allow_not_modified=True,
    )
    assert page_304.status == 304 and page_304.etag == '"v1-abc"' and page_304.body == b""

    with pytest.raises(sf.RedirectRefusedError):
        sf._read(
            _FakeResp(302, b"", {"Location": "https://other.example.org/"}),
            _FakeSock(),  # type: ignore[arg-type]
            "https://feeds.example.org/rss.xml",
            "93.184.216.34",
            time.monotonic() + 5.0,
            1024,
            False,
            allow_not_modified=True,
        )

    # 2. Verify default_signal_transport passes allow_not_modified=True and forwards page.etag
    captured: dict[str, Any] = {}

    def fake_safe_request(url: str, **kwargs: Any) -> sf.FetchedPage:
        captured["url"] = url
        captured["kwargs"] = kwargs
        return sf.FetchedPage(
            url=url,
            pinned_ip="93.184.216.34",
            status=304,
            content_type=None,
            body=b"",
            content_sha256="",
            truncated=False,
            etag='"etag-304"',
        )

    monkeypatch.setattr(sig_mod, "safe_request", fake_safe_request)
    resp = sig_mod.default_signal_transport(
        "https://feeds.example.org/rss.xml",
        {"If-None-Match": '"etag-304"'},
        timeout=5.0,
        max_bytes=4096,
    )
    assert captured["kwargs"]["allow_not_modified"] is True
    assert captured["kwargs"]["headers"]["If-None-Match"] == '"etag-304"'
    assert resp.status == 304 and resp.etag == '"etag-304"'


def test_update_source_partial_fields_and_atomic_etag_clear_and_cap_lock():
    with SqliteSignalStore(seed_defaults=False) as store:
        store.create_source(
            {
                "source_id": "atomic-src",
                "name": "Initial Name",
                "kind": "rss",
                "url": "https://feeds.example.org/one.xml",
                "category": "research",
                "enabled": True,
            }
        )
        store.ingest_source(
            "atomic-src",
            transport=lambda url, headers: SignalFetchResponse(
                status=200,
                body=b"<rss><channel><title>Feed</title></channel></rss>",
                content_type="application/xml",
                etag='"e-1"',
            ),
        )
        assert store.get_source("atomic-src").etag == '"e-1"'  # type: ignore[union-attr]
        # Partial update touching only enabled preserves name & etag
        s1 = store.update_source("atomic-src", {"enabled": False})
        assert s1.enabled is False and s1.name == "Initial Name" and s1.etag == '"e-1"'
        # Partial update touching only name preserves enabled=False & etag
        s2 = store.update_source("atomic-src", {"name": "Renamed"})
        assert s2.enabled is False and s2.name == "Renamed" and s2.etag == '"e-1"'
        # Same URL keeps etag; different URL atomically clears etag
        s3 = store.update_source("atomic-src", {"url": "https://feeds.example.org/one.xml"})
        assert s3.etag == '"e-1"'
        s4 = store.update_source("atomic-src", {"url": "https://feeds.example.org/two.xml"})
        assert s4.url == "https://feeds.example.org/two.xml" and s4.etag is None and s4.enabled is False

    pg_src = (SERVICE / "src/loop_engine/pg_checkpoint.py").read_text(encoding="utf-8")
    assert "pg_advisory_xact_lock(hashtext('loop.signal_sources.cap'))" in pg_src
