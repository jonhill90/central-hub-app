"""Research & Signal Radar: curated FOSS feed ingestion, safe parsers, System-1 triage, RAG indexing, and store.

Standard library only (`PgSignalStore` lives in `pg_checkpoint.py`, the only module importing `psycopg`).

Key safety & operational guarantees:
- **Zero new dependencies:** 100% Python stdlib (`xml.etree.ElementTree`, `json`, `html.parser`, `sqlite3`).
- **XXE / XML-bomb safe:** Rejects NUL bytes, payloads > 2 MiB (`MAX_FEED_BYTES`), and any `<!DOCTYPE` or `<!ENTITY`
  declarations fail-closed before `ElementTree.fromstring` runs; caps parsed items to <= 50 per fetch.
- **SSRF-safe transport:** `default_signal_transport` enforces `https://` public hosts only via `safe_fetch.safe_request`
  (every resolved IP validated public and pinned, redirects refused, body <= 2 MiB, timeout clamped `1.0..30.0s`).
  Callers and unit tests may inject a `transport` callable so CI never touches the network.
- **Fail-safe System-1 triage (`triage_signal`):** Enriches topics/relevance (`ModernBERT` / `classify`) and typed
  entities (`GLiNER` / `extract`) when an optional `System1Client` is provided, degrading gracefully without failing
  ingestion if System-1 is `None` or unreachable.
- **Hybrid Dense RAG bridge:** Converts `SignalItem` records into `ChunkedDocument` windows via `chunk_document` and
  ingests them idempotently into `RagStore`.
"""

from __future__ import annotations

import contextlib
import datetime
import email.utils
import hashlib
import inspect
import ipaddress
import json
import math
import re
import sqlite3
import threading
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
from dataclasses import dataclass, replace
from html.parser import HTMLParser
from typing import Any, Callable, Container, Iterator, Mapping, Sequence

from .checkpoint import iso_utc
from .ontology import looks_like_a_credential
from .policy_gate import utc_now
from .rag_chunker import (
    DEFAULT_OVERLAP_TOKENS,
    DEFAULT_TARGET_TOKENS,
    ChunkedDocument,
    ChunkError,
    chunk_document,
)
from .rag_store import IngestResult, RagError, RagStore
from .safe_fetch import (
    FetchError,
    FetchedPage,
    RedirectRefusedError,
    ResponseTooLargeError,
    SsrfBlockedError,
    UrlRefusedError,
    safe_request,
    validate_public_ip,
)
from .system1 import System1Client, System1Error
from .workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid, WorkbenchNotFound

SIGNAL_SOURCE_KINDS: tuple[str, ...] = ("rss", "atom", "arxiv", "hf_papers", "github_releases")
SIGNAL_STATUSES: tuple[str, ...] = ("new", "saved", "dismissed", "promoted")

MAX_FEED_BYTES = 2 * 1024 * 1024  # 2 MiB hard ceiling on XML/JSON payloads
MAX_ITEMS_PER_FETCH = 50
DEFAULT_ITEMS_PER_FETCH = 25
MIN_FETCH_TIMEOUT = 1.0
MAX_FETCH_TIMEOUT = 30.0
DEFAULT_FETCH_TIMEOUT = 10.0

LIST_SIGNALS_DEFAULT = 50
LIST_SIGNALS_MAX = 200
SOURCES_MAX = 200

SOURCE_ID_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{0,63}\Z")
SIGNAL_ID_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{1,63}\Z")
CATEGORY_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{0,63}\Z")

SOURCE_NAME_MAX = 120
TITLE_MAX = 512
URL_MAX = 1024
SUMMARY_MAX = 4000
PUBLISHED_MAX = 64
AUTHOR_MAX = 128
AUTHORS_MAX = 32
TOPIC_MAX = 64
TOPICS_MAX = 32
ENTITY_TEXT_MAX = 128
ENTITY_LABEL_MAX = 64
ENTITIES_MAX = 32
ETAG_MAX = 256
QUERY_FILTER_MAX = 200
DEPENDS_ON_MAX = 20
DONE_GATE_MAX = 240

FEED_ACCEPT = (
    "application/atom+xml, application/rss+xml, application/json, "
    "application/xml, text/xml;q=0.9, */*;q=0.1"
)

_DTD_BYTES_RE = re.compile(rb"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
_SKIP_HTML_TAGS = frozenset({"script", "style", "noscript", "template"})
_BLOCK_HTML_TAGS = frozenset({
    "p", "br", "div", "li", "tr", "td", "th", "blockquote", "pre", "hr",
    "h1", "h2", "h3", "h4", "h5", "h6", "section", "article",
})
_TRACKING_PARAMS = frozenset({
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
})
_PRIVATE_HOST_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa")

_DC_NS = "http://purl.org/dc/elements/1.1/"
_CONTENT_NS = "http://purl.org/rss/1.0/modules/content/"
_ATOM_NS = "http://www.w3.org/2005/Atom"
_ARXIV_NS = "http://arxiv.org/schemas/atom"

DEFAULT_SIGNAL_TOPIC_LABELS: tuple[str, ...] = (
    "llm_architecture",
    "quantization_inference",
    "agents_tool_use",
    "retrieval_rag",
    "evaluation_benchmarks",
    "security_alignment",
    "systems_infrastructure",
    "open_source_release",
    "low_signal_noise",
)

DEFAULT_SIGNAL_ENTITY_LABELS: tuple[str, ...] = (
    "model",
    "organization",
    "benchmark",
    "framework",
    "dataset",
)

_NOISE_LABELS = frozenset({"low_signal_noise", "noise", "irrelevant", "spam"})


# --- errors --------------------------------------------------------------------------------------------------------------


class SignalError(Exception):
    """Base error for signal radar operations."""

    def __init__(self, message: str, *, code: str = "signal_error", status: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.status = status


class SignalParseError(SignalError):
    """Raised when a feed payload is malformed, oversized, or contains disallowed XML constructs."""

    def __init__(self, message: str, *, code: str = "malformed_feed") -> None:
        super().__init__(message, code=code)


class SignalFetchError(SignalError):
    """Raised when fetching a signal feed is refused (SSRF/redirect/size) or fails over HTTP."""

    def __init__(self, message: str, *, code: str = "fetch_failed", status: int | None = None) -> None:
        super().__init__(message, code=code, status=status)


# --- data models ---------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class SignalSource:
    """One configured research or engineering signal feed."""

    source_id: str
    name: str
    kind: str
    url: str
    category: str
    enabled: bool = True
    etag: str | None = None
    last_fetched_at: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "source_id": self.source_id,
            "name": self.name,
            "kind": self.kind,
            "url": self.url,
            "category": self.category,
            "enabled": bool(self.enabled),
            "etag": self.etag,
            "last_fetched_at": self.last_fetched_at,
        }


@dataclass(frozen=True)
class SignalItem:
    """One normalized, deduplicated research paper, engineering blog post, or FOSS release signal."""

    signal_id: str
    source_id: str
    title: str
    url: str
    published_at: str | None
    summary: str
    authors: tuple[str, ...]
    category: str
    topics: tuple[str, ...]
    entities: tuple[dict[str, Any], ...]
    relevance_score: float | None
    status: str
    created_at: str
    depends_on: tuple[str, ...] = ()
    done_gate: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "signal_id": self.signal_id,
            "source_id": self.source_id,
            "title": self.title,
            "url": self.url,
            "published_at": self.published_at,
            "summary": self.summary,
            "authors": list(self.authors),
            "category": self.category,
            "topics": list(self.topics),
            "entities": [dict(e) for e in self.entities],
            "relevance_score": self.relevance_score,
            "status": self.status,
            "depends_on": list(self.depends_on),
            "done_gate": self.done_gate,
            "created_at": self.created_at,
        }


@dataclass(frozen=True)
class SignalFetchResponse:
    """Normalized HTTP response returned by a signal feed transport."""

    status: int
    body: bytes
    etag: str | None = None
    content_type: str | None = None


SignalTransport = Callable[..., Any]


# --- curated strict-FOSS public source catalog ---------------------------------------------------------------------------


DEFAULT_SIGNAL_SOURCES: tuple[SignalSource, ...] = (
    SignalSource(
        source_id="arxiv-cs-ai",
        name="arXiv cs.AI (Artificial Intelligence)",
        kind="arxiv",
        url="https://export.arxiv.org/api/query?search_query=cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=25",
        category="research",
    ),
    SignalSource(
        source_id="arxiv-cs-cl",
        name="arXiv cs.CL (Computation and Language)",
        kind="arxiv",
        url="https://export.arxiv.org/api/query?search_query=cat:cs.CL&sortBy=submittedDate&sortOrder=descending&max_results=25",
        category="research",
    ),
    SignalSource(
        source_id="arxiv-cs-se",
        name="arXiv cs.SE (Software Engineering)",
        kind="arxiv",
        url="https://export.arxiv.org/api/query?search_query=cat:cs.SE&sortBy=submittedDate&sortOrder=descending&max_results=25",
        category="research",
    ),
    SignalSource(
        source_id="hf-daily-papers",
        name="Hugging Face Daily Papers",
        kind="hf_papers",
        url="https://huggingface.co/api/daily_papers",
        category="research",
    ),
    SignalSource(
        source_id="google-research-blog",
        name="Google Research Blog",
        kind="rss",
        url="https://research.google/blog/rss/",
        category="ai_labs",
    ),
    SignalSource(
        source_id="google-deepmind-blog",
        name="Google DeepMind Blog",
        kind="rss",
        url="https://deepmind.google/blog/rss.xml",
        category="ai_labs",
    ),
    SignalSource(
        source_id="openai-news",
        name="OpenAI News",
        kind="rss",
        url="https://openai.com/news/rss.xml",
        category="ai_labs",
    ),
    SignalSource(
        source_id="anthropic-news",
        name="Anthropic News & Engineering",
        kind="rss",
        url="https://www.anthropic.com/rss.xml",
        category="ai_labs",
    ),
    SignalSource(
        source_id="microsoft-research",
        name="Microsoft Research Blog",
        kind="rss",
        url="https://www.microsoft.com/en-us/research/feed/",
        category="ai_labs",
    ),
    SignalSource(
        source_id="stanford-crfm",
        name="Stanford HAI & CRFM",
        kind="rss",
        url="https://crfm.stanford.edu/feed.xml",
        category="research",
    ),
    SignalSource(
        source_id="cerebras-blog",
        name="Cerebras Engineering Blog",
        kind="rss",
        url="https://www.cerebras.ai/blog/rss.xml",
        category="ai_labs",
    ),
    SignalSource(
        source_id="xai-news",
        name="xAI News",
        kind="rss",
        url="https://x.ai/blog/rss.xml",
        category="ai_labs",
    ),
    SignalSource(
        source_id="palantir-blog",
        name="Palantir Engineering Blog",
        kind="rss",
        url="https://blog.palantir.com/feed",
        category="engineering",
    ),
    SignalSource(
        source_id="llamacpp-releases",
        name="llama.cpp Releases",
        kind="github_releases",
        url="https://github.com/ggml-org/llama.cpp/releases.atom",
        category="releases",
    ),
    SignalSource(
        source_id="openclaw-releases",
        name="OpenClaw Releases",
        kind="github_releases",
        url="https://github.com/openclaw/openclaw/releases.atom",
        category="releases",
    ),
    SignalSource(
        source_id="hermes-agent-releases",
        name="Hermes Agent Releases",
        kind="github_releases",
        url="https://github.com/NousResearch/hermes-agent/releases.atom",
        category="releases",
    ),
    SignalSource(
        source_id="paperclip-releases",
        name="Paperclip Releases",
        kind="github_releases",
        url="https://github.com/paperclipai/paperclip/releases.atom",
        category="releases",
    ),
)


# --- text, URL, and identifier validation --------------------------------------------------------------------------------


class _HtmlTextExtractor(HTMLParser):
    """Strip HTML markup and drop `<script>`/`<style>` blocks into clean plain text."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if low in _SKIP_HTML_TAGS:
            self._skip_depth += 1
        elif self._skip_depth == 0 and low in _BLOCK_HTML_TAGS:
            self._parts.append(" ")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self._skip_depth == 0 and tag.lower() in _BLOCK_HTML_TAGS:
            self._parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if low in _SKIP_HTML_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
        elif self._skip_depth == 0 and low in _BLOCK_HTML_TAGS:
            self._parts.append(" ")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(data)

    def text(self) -> str:
        return "".join(self._parts)


def _collapse_text(text: str, max_len: int) -> str:
    cleaned = "".join(
        " " if ch in "\r\n\t" else ("" if unicodedata.category(ch) in ("Cc", "Cs") else ch)
        for ch in text
    )
    return " ".join(cleaned.split())[:max_len]


def _strip_html(value: Any, max_len: int) -> str:
    if not isinstance(value, str) or not value:
        return ""
    parser = _HtmlTextExtractor()
    parser.feed(value)
    parser.close()
    return _collapse_text(parser.text(), max_len)


def check_signal_source_id(value: Any, field: str = "source_id") -> str:
    if not isinstance(value, str) or not SOURCE_ID_RE.match(value):
        raise WorkbenchInvalid(
            f"{field} is 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit"
        )
    return value


def check_signal_id(value: Any, field: str = "signal_id") -> str:
    if not isinstance(value, str) or not SIGNAL_ID_RE.match(value):
        raise WorkbenchInvalid(
            f"{field} is 2 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit"
        )
    return value


def check_signal_category(value: Any, field: str = "category") -> str:
    if not isinstance(value, str) or not CATEGORY_RE.match(value):
        raise WorkbenchInvalid(
            f"{field} is 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit"
        )
    return value


def check_signal_status(value: Any, field: str = "status") -> str:
    if not isinstance(value, str) or value not in SIGNAL_STATUSES:
        raise WorkbenchInvalid(f"{field} is one of {', '.join(SIGNAL_STATUSES)}")
    return value


def check_signal_source_kind(value: Any, field: str = "kind") -> str:
    if not isinstance(value, str) or value not in SIGNAL_SOURCE_KINDS:
        raise WorkbenchInvalid(f"{field} is one of {', '.join(SIGNAL_SOURCE_KINDS)}")
    return value


def check_signal_depends_on(
    values: Any,
    *,
    self_id: str | None = None,
    allow_none: bool = False,
    field: str = "depends_on",
) -> tuple[str, ...]:
    """Validate a signal's `depends_on` list: <= 20 valid signal IDs, deduplicated, rejecting self-dependencies."""
    if values is None:
        if allow_none:
            return ()
        raise WorkbenchInvalid(f"{field} must be an array of at most {DEPENDS_ON_MAX} signal IDs")
    if not isinstance(values, Sequence) or isinstance(values, (str, bytes, bytearray)):
        raise WorkbenchInvalid(f"{field} must be an array of at most {DEPENDS_ON_MAX} signal IDs")
    if len(values) > DEPENDS_ON_MAX:
        raise WorkbenchInvalid(f"{field} may hold at most {DEPENDS_ON_MAX} signal IDs")
    out: list[str] = []
    seen: set[str] = set()
    for raw in values:
        dep_id = check_signal_id(raw, field=f"{field} entry")
        if looks_like_a_credential(dep_id):
            raise WorkbenchInvalid(f"{field} entry looks like it holds a credential")
        if self_id is not None and dep_id == self_id:
            raise WorkbenchInvalid(f"{field} cannot include the signal's own signal_id")
        if dep_id not in seen:
            seen.add(dep_id)
            out.append(dep_id)
    return tuple(out)


def check_signal_done_gate(value: Any, *, allow_none: bool = False, field: str = "done_gate") -> str:
    """Validate a signal's plain-English `done_gate` string (<= 240 chars, no control chars or credentials)."""
    if value is None:
        if allow_none:
            return ""
        raise WorkbenchInvalid(f"{field} must be a string of at most {DONE_GATE_MAX} characters")
    if not isinstance(value, str):
        raise WorkbenchInvalid(f"{field} must be a string of at most {DONE_GATE_MAX} characters")
    if len(value) > DONE_GATE_MAX * 2:
        raise WorkbenchInvalid(f"{field} is at most {DONE_GATE_MAX} characters")
    if any(unicodedata.category(ch) in ("Cc", "Cs") for ch in value):
        raise WorkbenchInvalid(f"{field} must not contain control characters")
    cleaned = " ".join(value.strip().split())
    if len(cleaned) > DONE_GATE_MAX:
        raise WorkbenchInvalid(f"{field} is at most {DONE_GATE_MAX} characters")
    if cleaned and looks_like_a_credential(cleaned):
        raise WorkbenchInvalid(f"{field} looks like it holds a credential")
    return cleaned


def _is_private_or_local_hostname(host: str) -> bool:
    low = host.strip().lower().rstrip(".")
    if not low or low == "localhost" or any(low.endswith(sfx) for sfx in _PRIVATE_HOST_SUFFIXES):
        return True
    try:
        ipaddress.ip_address(low)
    except ValueError:
        # Hostname must have at least one dot (no single-label cluster/intranet names).
        return "." not in low
    try:
        validate_public_ip(low)
    except SsrfBlockedError:
        return True
    return False


def check_public_feed_url(value: Any, field: str = "url") -> str:
    """Validate that a signal feed URL is a clean `https://` URL pointing to a public host."""
    if not isinstance(value, str) or not 1 <= len(value) <= URL_MAX:
        raise WorkbenchInvalid(f"{field} is an https URL of 1 to {URL_MAX} characters")
    if any(ord(ch) <= 0x20 or ord(ch) >= 0x7F for ch in value) or "\\" in value:
        raise WorkbenchInvalid(f"{field} holds only printable ASCII with no whitespace or backslash")
    try:
        split = urllib.parse.urlsplit(value)
        hostname = split.hostname
        port = split.port
    except ValueError:
        raise WorkbenchInvalid(f"{field} is not a valid URL") from None
    if split.scheme.lower() != "https":
        raise WorkbenchInvalid(f"{field} must use https://")
    if not hostname or "@" in split.netloc or split.username is not None or split.password is not None:
        raise WorkbenchInvalid(f"{field} must name a public host with no credentials")
    if split.fragment:
        raise WorkbenchInvalid(f"{field} must not include a URL fragment")
    if port is not None and not 1 <= port <= 65535:
        raise WorkbenchInvalid(f"{field} port must be between 1 and 65535")
    if _is_private_or_local_hostname(hostname):
        raise WorkbenchInvalid(f"{field} must name a public internet host")
    if looks_like_a_credential(value):
        raise WorkbenchInvalid(f"{field} looks like it holds a credential")
    return value


def canonicalize_signal_url(value: Any) -> str | None:
    """Normalize an item link into a canonical `http(s)://` URL without tracking params or fragments."""
    if not isinstance(value, str):
        return None
    cleaned = _collapse_text(value, URL_MAX + 128)
    if not cleaned or any(ord(ch) <= 0x20 or ord(ch) >= 0x7F for ch in cleaned) or "\\" in cleaned:
        return None
    try:
        split = urllib.parse.urlsplit(cleaned)
        hostname = split.hostname
        port = split.port
    except ValueError:
        return None
    scheme = split.scheme.lower()
    if scheme not in ("http", "https") or not hostname:
        return None
    if "@" in split.netloc or split.username is not None or split.password is not None:
        return None
    host_low = hostname.lower()
    if host_low in ("arxiv.org", "export.arxiv.org") and scheme == "http":
        scheme = "https"
    default_port = 443 if scheme == "https" else 80
    if ":" in host_low and not host_low.startswith("["):
        netloc = f"[{host_low}]"
    else:
        netloc = host_low
    if port is not None and port != default_port:
        netloc = f"{netloc}:{port}"
    path = split.path or "/"
    query = ""
    if split.query:
        kept = [
            (k, v)
            for k, v in urllib.parse.parse_qsl(split.query, keep_blank_values=True)
            if k.lower() not in _TRACKING_PARAMS
        ]
        if kept:
            query = urllib.parse.urlencode(kept, doseq=True)
    rebuilt = urllib.parse.urlunsplit((scheme, netloc, path, query, ""))
    if len(rebuilt) > URL_MAX or looks_like_a_credential(rebuilt):
        return None
    return rebuilt


def make_signal_id(source_id: str, canonical_url: str) -> str:
    """Deterministic URL-safe signal identifier from `(source_id, canonical_url)`."""
    digest = hashlib.sha256(f"{source_id}\x00{canonical_url}".encode("utf-8")).hexdigest()[:24]
    return f"sig-{digest}"


def normalize_published_at(value: Any) -> str | None:
    """Parse RFC 2822 or ISO-8601 dates to UTC ISO-8601 when possible, else clean bounded text."""
    if value is None:
        return None
    if isinstance(value, datetime.datetime):
        dt = value if value.tzinfo is not None else value.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc).isoformat(timespec="seconds")
    if not isinstance(value, str):
        return None
    raw = _collapse_text(value, PUBLISHED_MAX)
    if not raw:
        return None
    try:
        iso_candidate = raw.replace("Z", "+00:00") if raw.endswith("Z") else raw
        dt = datetime.datetime.fromisoformat(iso_candidate)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc).isoformat(timespec="seconds")
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
        return dt.astimezone(datetime.timezone.utc).isoformat(timespec="seconds")
    except (TypeError, ValueError, IndexError):
        pass
    return raw[:PUBLISHED_MAX]


def _normalize_string_list(values: Any, *, max_items: int, max_len: int) -> tuple[str, ...]:
    if values is None:
        return ()
    if isinstance(values, str):
        candidates = [p.strip() for p in values.split(",")]
    elif isinstance(values, Sequence) and not isinstance(values, (bytes, bytearray)):
        candidates = list(values)
    else:
        raise WorkbenchInvalid("list field must be an array of strings")
    out: list[str] = []
    seen: set[str] = set()
    for item in candidates:
        if not isinstance(item, str):
            raise WorkbenchInvalid("list entries must be strings")
        cleaned = _strip_html(item, max_len)
        if not cleaned:
            continue
        if looks_like_a_credential(cleaned):
            raise WorkbenchInvalid("list entry looks like it holds a credential")
        low = cleaned.lower()
        if low not in seen:
            seen.add(low)
            out.append(cleaned)
            if len(out) >= max_items:
                break
    return tuple(out)


def _normalize_entities(values: Any) -> tuple[dict[str, Any], ...]:
    if values is None:
        return ()
    if not isinstance(values, Sequence) or isinstance(values, (str, bytes, bytearray)):
        raise WorkbenchInvalid("entities must be an array")
    out: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for raw in values:
        if isinstance(raw, str):
            text = _strip_html(raw, ENTITY_TEXT_MAX)
            label = "entity"
            score = 1.0
        elif isinstance(raw, Mapping):
            raw_text = raw.get("text")
            raw_label = raw.get("label", "entity")
            raw_score = raw.get("score", 1.0)
            if not isinstance(raw_text, str) or not isinstance(raw_label, str):
                raise WorkbenchInvalid("each entity requires string text and label")
            text = _strip_html(raw_text, ENTITY_TEXT_MAX)
            label = _collapse_text(raw_label, ENTITY_LABEL_MAX) or "entity"
            if isinstance(raw_score, bool) or not isinstance(raw_score, (int, float)):
                raise WorkbenchInvalid("entity score must be a number between 0 and 1")
            score = float(raw_score)
            if not math.isfinite(score) or not 0.0 <= score <= 1.0:
                raise WorkbenchInvalid("entity score must be between 0.0 and 1.0")
        else:
            raise WorkbenchInvalid("each entity must be an object or string")
        if not text:
            continue
        if looks_like_a_credential(text):
            raise WorkbenchInvalid("entity text looks like it holds a credential")
        key = (label.lower(), text.lower())
        if key not in seen:
            seen.add(key)
            out.append({"text": text, "label": label, "score": round(score, 4)})
            if len(out) >= ENTITIES_MAX:
                break
    return tuple(out)


def _normalize_relevance_score(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise WorkbenchInvalid("relevance_score must be null or a number between 0.0 and 1.0")
    score = float(value)
    if not math.isfinite(score) or not 0.0 <= score <= 1.0:
        raise WorkbenchInvalid("relevance_score must be between 0.0 and 1.0")
    return round(score, 4)


# --- safe feed parsers (RSS 2.0, Atom / arXiv / GitHub Releases, HF Daily Papers JSON) -----------------------------------


def _local_tag(tag: str) -> str:
    if tag.startswith("{"):
        return tag.split("}", 1)[1]
    return tag


def _child_text(elem: ET.Element, *names: str) -> str:
    for target in names:
        for child in elem:
            if child.tag == target or _local_tag(child.tag) == target:
                if child.attrib.get("type") in ("xhtml", "html") or len(child) > 0:
                    text = "".join(child.itertext())
                else:
                    text = child.text or ""
                if text.strip():
                    return text
    return ""


def _rss_authors(node: ET.Element) -> tuple[str, ...]:
    authors: list[str] = []
    for child in node:
        if _local_tag(child.tag) in ("author", "creator") or child.tag == f"{{{_DC_NS}}}creator":
            cleaned = _strip_html(child.text or "", AUTHOR_MAX)
            if cleaned:
                authors.append(cleaned)
    return _normalize_string_list(authors, max_items=AUTHORS_MAX, max_len=AUTHOR_MAX)


def _rss_topics(node: ET.Element) -> tuple[str, ...]:
    topics: list[str] = []
    for child in node:
        if _local_tag(child.tag) == "category":
            cleaned = _strip_html(child.text or child.attrib.get("term") or "", TOPIC_MAX)
            if cleaned:
                topics.append(cleaned)
    return _normalize_string_list(topics, max_items=TOPICS_MAX, max_len=TOPIC_MAX)


def _atom_link(elem: ET.Element) -> str | None:
    links = [c for c in elem if _local_tag(c.tag) == "link"]
    for preferred in ("alternate", ""):
        for link in links:
            rel = (link.attrib.get("rel") or "alternate").strip().lower()
            if rel == (preferred or "alternate"):
                url = canonicalize_signal_url(link.attrib.get("href") or link.text)
                if url:
                    return url
    for link in links:
        if (link.attrib.get("rel") or "").strip().lower() in ("self", "hub"):
            continue
        url = canonicalize_signal_url(link.attrib.get("href") or link.text)
        if url:
            return url
    id_text = _child_text(elem, "id")
    return canonicalize_signal_url(id_text)


def _atom_authors(entry: ET.Element) -> tuple[str, ...]:
    names: list[str] = []
    for child in entry:
        if _local_tag(child.tag) != "author":
            continue
        name = _child_text(child, "name") or (child.text or "")
        cleaned = _strip_html(name, AUTHOR_MAX)
        if cleaned:
            names.append(cleaned)
    return _normalize_string_list(names, max_items=AUTHORS_MAX, max_len=AUTHOR_MAX)


def _atom_topics(entry: ET.Element) -> tuple[str, ...]:
    topics: list[str] = []
    for child in entry:
        local = _local_tag(child.tag)
        if local == "category" or child.tag == f"{{{_ARXIV_NS}}}primary_category":
            raw = child.attrib.get("term") or child.attrib.get("label") or child.text or ""
            cleaned = _strip_html(raw, TOPIC_MAX)
            if cleaned:
                topics.append(cleaned)
    return _normalize_string_list(topics, max_items=TOPICS_MAX, max_len=TOPIC_MAX)


def _parse_rss_elements(
    root: ET.Element,
    *,
    source_id: str,
    category: str,
    created_at: str,
    max_items: int,
) -> list[SignalItem]:
    root_local = _local_tag(root.tag).lower()
    if root_local == "rss":
        channel = next((c for c in root if _local_tag(c.tag) == "channel"), None)
        if channel is None:
            raise SignalParseError("RSS feed is missing <channel>", code="malformed_xml")
        item_parent: IterableItems = [c for c in channel if _local_tag(c.tag) == "item"]
    elif root_local == "rdf":
        item_parent = [c for c in root if _local_tag(c.tag) == "item"]
    else:
        raise SignalParseError(f"unsupported XML root element <{root_local}>", code="unsupported_format")

    items: list[SignalItem] = []
    for node in item_parent:
        if len(items) >= max_items:
            break
        title = _strip_html(_child_text(node, "title"), TITLE_MAX)
        link = canonicalize_signal_url(_child_text(node, "link"))
        if link is None:
            guid = next((c for c in node if _local_tag(c.tag) == "guid"), None)
            if guid is not None and guid.attrib.get("isPermaLink", "true").lower() != "false":
                link = canonicalize_signal_url(guid.text)
        if not title or not link or looks_like_a_credential(title):
            continue
        summary_raw = _child_text(node, "description", f"{{{_CONTENT_NS}}}encoded", "encoded")
        summary = _strip_html(summary_raw, SUMMARY_MAX)
        if looks_like_a_credential(summary):
            summary = ""
        published_raw = _child_text(node, "pubDate", f"{{{_DC_NS}}}date", "date")
        try:
            authors = _rss_authors(node)
            topics = _rss_topics(node)
        except WorkbenchInvalid:
            authors, topics = (), ()
        items.append(
            SignalItem(
                signal_id=make_signal_id(source_id, link),
                source_id=source_id,
                title=title,
                url=link,
                published_at=normalize_published_at(published_raw),
                summary=summary,
                authors=authors,
                category=category,
                topics=topics,
                entities=(),
                relevance_score=None,
                status="new",
                created_at=created_at,
            )
        )
    return items


IterableItems = list[ET.Element]


def _parse_atom_elements(
    root: ET.Element,
    *,
    source_id: str,
    category: str,
    created_at: str,
    max_items: int,
) -> list[SignalItem]:
    if _local_tag(root.tag).lower() != "feed":
        raise SignalParseError("Atom feed root must be <feed>", code="malformed_xml")
    items: list[SignalItem] = []
    for entry in root:
        if _local_tag(entry.tag) != "entry":
            continue
        if len(items) >= max_items:
            break
        title = _strip_html(_child_text(entry, "title"), TITLE_MAX)
        link = _atom_link(entry)
        if not title or not link or looks_like_a_credential(title):
            continue
        summary_raw = _child_text(entry, "summary", "content")
        summary = _strip_html(summary_raw, SUMMARY_MAX)
        if looks_like_a_credential(summary):
            summary = ""
        published_raw = _child_text(entry, "published", "updated")
        try:
            authors = _atom_authors(entry)
            topics = _atom_topics(entry)
        except WorkbenchInvalid:
            authors, topics = (), ()
        items.append(
            SignalItem(
                signal_id=make_signal_id(source_id, link),
                source_id=source_id,
                title=title,
                url=link,
                published_at=normalize_published_at(published_raw),
                summary=summary,
                authors=authors,
                category=category,
                topics=topics,
                entities=(),
                relevance_score=None,
                status="new",
                created_at=created_at,
            )
        )
    return items


def _parse_hf_papers_json(
    raw: bytes,
    *,
    source_id: str,
    category: str,
    created_at: str,
    max_items: int,
) -> list[SignalItem]:
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise SignalParseError("Hugging Face papers payload is not valid UTF-8", code="malformed_json") from None
    try:
        doc = json.loads(text)
    except (ValueError, RecursionError):
        raise SignalParseError("Hugging Face papers payload is not valid JSON", code="malformed_json") from None

    if isinstance(doc, list):
        entries = doc
    elif isinstance(doc, dict) and isinstance(doc.get("papers"), list):
        entries = doc["papers"]
    elif isinstance(doc, dict) and isinstance(doc.get("items"), list):
        entries = doc["items"]
    else:
        raise SignalParseError(
            "Hugging Face papers payload must be a JSON array or object with 'papers'",
            code="malformed_json",
        )

    items: list[SignalItem] = []
    for entry in entries:
        if len(items) >= max_items:
            break
        if not isinstance(entry, dict):
            raise SignalParseError("each Hugging Face paper entry must be a JSON object", code="malformed_json")
        paper = entry.get("paper") if isinstance(entry.get("paper"), dict) else entry
        paper_id = paper.get("id") if isinstance(paper.get("id"), str) else entry.get("id")
        raw_title = paper.get("title") if isinstance(paper.get("title"), str) else entry.get("title")
        title = _strip_html(raw_title, TITLE_MAX)
        raw_url = entry.get("url") or paper.get("url")
        if not isinstance(raw_url, str) and isinstance(paper_id, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,64}", paper_id):
            raw_url = f"https://huggingface.co/papers/{paper_id}"
        link = canonicalize_signal_url(raw_url)
        if not title or not link or looks_like_a_credential(title):
            continue

        raw_summary = (
            paper.get("summary")
            or entry.get("summary")
            or paper.get("ai_summary")
            or ""
        )
        summary = _strip_html(raw_summary if isinstance(raw_summary, str) else "", SUMMARY_MAX)
        if looks_like_a_credential(summary):
            summary = ""

        published_raw = (
            paper.get("publishedAt")
            or entry.get("publishedAt")
            or paper.get("published_at")
            or entry.get("published_at")
        )

        raw_authors = paper.get("authors") if "authors" in paper else entry.get("authors")
        author_names: list[str] = []
        if isinstance(raw_authors, list):
            for a in raw_authors[:AUTHORS_MAX]:
                if isinstance(a, dict) and isinstance(a.get("name"), str):
                    author_names.append(a["name"])
                elif isinstance(a, str):
                    author_names.append(a)

        raw_topics = (
            paper.get("ai_keywords")
            if isinstance(paper.get("ai_keywords"), list)
            else paper.get("keywords")
            if isinstance(paper.get("keywords"), list)
            else entry.get("topics")
            if isinstance(entry.get("topics"), list)
            else []
        )
        topic_names = [t for t in raw_topics[:TOPICS_MAX] if isinstance(t, str)]

        try:
            authors = _normalize_string_list(author_names, max_items=AUTHORS_MAX, max_len=AUTHOR_MAX)
            topics = _normalize_string_list(topic_names, max_items=TOPICS_MAX, max_len=TOPIC_MAX)
        except WorkbenchInvalid:
            authors, topics = (), ()

        items.append(
            SignalItem(
                signal_id=make_signal_id(source_id, link),
                source_id=source_id,
                title=title,
                url=link,
                published_at=normalize_published_at(published_raw),
                summary=summary,
                authors=authors,
                category=category,
                topics=topics,
                entities=(),
                relevance_score=None,
                status="new",
                created_at=created_at,
            )
        )
    return items


def parse_signal_feed(
    raw: bytes,
    *,
    kind: str,
    source_id: str,
    category: str = "research",
    max_items: int = MAX_ITEMS_PER_FETCH,
    created_at: str | None = None,
) -> list[SignalItem]:
    """Safely parse RSS 2.0, Atom (including arXiv & GitHub Releases), or HF Daily Papers JSON bytes.

    Enforces `len(raw) <= 2 MiB`, no NUL bytes, fail-closed DTD/ENTITY rejection on XML, and `max_items <= 50`.
    """
    check_signal_source_kind(kind)
    check_signal_source_id(source_id)
    check_signal_category(category)
    if isinstance(max_items, bool) or not isinstance(max_items, int) or max_items < 1:
        raise WorkbenchInvalid(f"max_items is an integer from 1 to {MAX_ITEMS_PER_FETCH}")
    clamped_items = min(max_items, MAX_ITEMS_PER_FETCH)
    if not isinstance(raw, (bytes, bytearray)):
        raise SignalParseError("feed payload must be bytes", code="invalid_payload")
    data = bytes(raw)
    if len(data) > MAX_FEED_BYTES:
        raise SignalParseError(
            f"feed payload exceeds {MAX_FEED_BYTES} bytes",
            code="payload_too_large",
        )
    if not data.strip():
        raise SignalParseError("feed payload is empty", code="empty_payload")
    if b"\x00" in data:
        raise SignalParseError("feed payload contains NUL bytes", code="binary_payload")

    stamp = created_at or utc_now().isoformat(timespec="microseconds")
    if kind == "hf_papers":
        return _parse_hf_papers_json(
            data,
            source_id=source_id,
            category=category,
            created_at=stamp,
            max_items=clamped_items,
        )

    if _DTD_BYTES_RE.search(data):
        raise SignalParseError("XML DTD and ENTITY declarations are refused", code="xml_dtd_refused")
    try:
        xml_text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise SignalParseError("XML feed is not valid UTF-8", code="malformed_xml") from None
    try:
        root = ET.fromstring(xml_text)
    except (ET.ParseError, RecursionError):
        raise SignalParseError("malformed XML feed", code="malformed_xml") from None

    root_local = _local_tag(root.tag).lower()
    if root_local == "feed":
        return _parse_atom_elements(
            root,
            source_id=source_id,
            category=category,
            created_at=stamp,
            max_items=clamped_items,
        )
    if root_local in ("rss", "rdf"):
        return _parse_rss_elements(
            root,
            source_id=source_id,
            category=category,
            created_at=stamp,
            max_items=clamped_items,
        )
    raise SignalParseError(f"unsupported XML feed root <{root_local}>", code="unsupported_format")


# --- SSRF-safe feed transport --------------------------------------------------------------------------------------------


def clamp_fetch_timeout(timeout: float = DEFAULT_FETCH_TIMEOUT) -> float:
    """Clamp feed fetch timeout into `[1.0, 30.0]` seconds."""
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not math.isfinite(timeout):
        raise ValueError("timeout must be a finite number of seconds")
    return max(MIN_FETCH_TIMEOUT, min(MAX_FETCH_TIMEOUT, float(timeout)))


def _clean_etag(etag: str | None) -> str | None:
    if not isinstance(etag, str):
        return None
    cleaned = etag.strip()
    if not cleaned or len(cleaned) > ETAG_MAX or any(ord(c) < 0x20 or ord(c) >= 0x7F for c in cleaned):
        return None
    return cleaned


def default_signal_transport(
    url: str,
    headers: Mapping[str, str] | None = None,
    *,
    timeout: float = DEFAULT_FETCH_TIMEOUT,
    max_bytes: int = MAX_FEED_BYTES,
) -> SignalFetchResponse:
    """Default SSRF-safe feed transport backed by `safe_fetch.safe_request`.

    Pins resolved public IPs, blocks private/loopback/Tailscale/metadata networks, refuses redirects, bounds body size
    to `<= 2 MiB`, and clamps timeout to `1.0..30.0s`.
    """
    try:
        checked_url = check_public_feed_url(url)
    except WorkbenchInvalid as exc:
        raise SignalFetchError(str(exc), code="url_refused") from None
    clamped_timeout = clamp_fetch_timeout(timeout)
    clamped_bytes = max(1, min(int(max_bytes), MAX_FEED_BYTES))
    sent_headers: dict[str, str] = {"Accept": FEED_ACCEPT}
    for k, v in (headers or {}).items():
        if isinstance(k, str) and isinstance(v, str) and not any(c in k + v for c in "\r\n\x00"):
            sent_headers[k] = v
    try:
        page = safe_request(
            checked_url,
            method="GET",
            headers=sent_headers,
            timeout=clamped_timeout,
            max_bytes=clamped_bytes,
            allow_http=False,
            allow_truncated=False,
            allow_not_modified=True,
        )
    except SsrfBlockedError:
        raise SignalFetchError("feed host resolved to a non-public IP address", code="ssrf_blocked") from None
    except RedirectRefusedError as exc:
        raise SignalFetchError("feed endpoint returned a redirect, which is refused", code="redirect_refused", status=exc.status) from None
    except ResponseTooLargeError:
        raise SignalFetchError(f"feed response exceeded {clamped_bytes} bytes", code="response_too_large") from None
    except UrlRefusedError:
        raise SignalFetchError("feed URL was refused", code="url_refused") from None
    except FetchError as exc:
        raise SignalFetchError("feed request failed", code=exc.reason) from None
    return SignalFetchResponse(status=page.status, body=page.body, content_type=page.content_type, etag=page.etag)


def _invoke_transport(
    transport: SignalTransport,
    url: str,
    headers: Mapping[str, str],
    *,
    timeout: float,
    max_bytes: int,
) -> SignalFetchResponse:
    try:
        sig = inspect.signature(transport)
        params = list(sig.parameters.values())
        accepts_varargs = any(p.kind == inspect.Parameter.VAR_POSITIONAL for p in params)
        positional = [
            p for p in params
            if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
        ]
        kw_names = {
            p.name for p in params
            if p.kind in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
        }
        accepts_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params)
        kwargs: dict[str, Any] = {}
        if "timeout" in kw_names or accepts_kwargs:
            kwargs["timeout"] = timeout
        if "max_bytes" in kw_names or accepts_kwargs:
            kwargs["max_bytes"] = max_bytes
        if accepts_varargs or len(positional) >= 2:
            raw = transport(url, dict(headers), **kwargs)
        elif "headers" in kw_names:
            raw = transport(url, headers=dict(headers), **kwargs)
        else:
            raw = transport(url, **kwargs)
    except SignalError:
        raise
    except SsrfBlockedError:
        raise SignalFetchError("feed host resolved to a non-public IP address", code="ssrf_blocked") from None
    except RedirectRefusedError as exc:
        raise SignalFetchError("feed endpoint returned a redirect, which is refused", code="redirect_refused", status=exc.status) from None
    except ResponseTooLargeError:
        raise SignalFetchError(f"feed response exceeded {max_bytes} bytes", code="response_too_large") from None
    except FetchError as exc:
        raise SignalFetchError("feed request failed", code=exc.reason) from None
    except Exception as exc:  # noqa: BLE001 - never leak internal URLs/headers in error strings
        raise SignalFetchError(f"feed transport failed ({exc.__class__.__name__})", code="transport_error") from None

    if isinstance(raw, SignalFetchResponse):
        resp = raw
    elif isinstance(raw, FetchedPage):
        resp = SignalFetchResponse(status=raw.status, body=raw.body, content_type=raw.content_type)
    elif isinstance(raw, (bytes, bytearray)):
        resp = SignalFetchResponse(status=200, body=bytes(raw))
    elif isinstance(raw, tuple) and len(raw) in (2, 3):
        status, body = raw[0], raw[1]
        if isinstance(status, bool) or not isinstance(status, int) or not isinstance(body, (bytes, bytearray)):
            raise SignalFetchError("feed transport returned invalid (status, body) tuple", code="transport_error")
        etag: str | None = None
        ctype: str | None = None
        if len(raw) == 3:
            third = raw[2]
            if isinstance(third, str):
                etag = _clean_etag(third)
            elif isinstance(third, Mapping):
                for hk, hv in third.items():
                    if isinstance(hk, str) and isinstance(hv, str):
                        if hk.lower() == "etag":
                            etag = _clean_etag(hv)
                        elif hk.lower() == "content-type":
                            ctype = hv[:128]
        resp = SignalFetchResponse(status=status, body=bytes(body), etag=etag, content_type=ctype)
    else:
        raise SignalFetchError("feed transport returned an unsupported response type", code="transport_error")

    if 300 <= resp.status < 400 and resp.status != 304:
        raise SignalFetchError("feed endpoint returned a redirect, which is refused", code="redirect_refused", status=resp.status)
    if len(resp.body) > max_bytes:
        raise SignalFetchError(f"feed response exceeded {max_bytes} bytes", code="response_too_large")
    if resp.status not in (200, 304):
        raise SignalFetchError(f"feed endpoint returned HTTP {resp.status}", code="http_error", status=resp.status)
    return replace(resp, etag=_clean_etag(resp.etag))


def fetch_signal_source(
    source: SignalSource,
    *,
    transport: SignalTransport | None = None,
    timeout: float = DEFAULT_FETCH_TIMEOUT,
    max_bytes: int = MAX_FEED_BYTES,
) -> SignalFetchResponse:
    """Fetch `source.url` using `transport` (or `default_signal_transport`), enforcing public-URL & size bounds."""
    try:
        checked_url = check_public_feed_url(source.url)
    except WorkbenchInvalid as exc:
        raise SignalFetchError(str(exc), code="ssrf_blocked" if "public" in str(exc) else "url_refused") from None
    clamped_timeout = clamp_fetch_timeout(timeout)
    clamped_bytes = max(1, min(int(max_bytes), MAX_FEED_BYTES))
    headers: dict[str, str] = {"Accept": FEED_ACCEPT}
    clean_etag = _clean_etag(source.etag)
    if clean_etag:
        headers["If-None-Match"] = clean_etag
    active_transport = default_signal_transport if transport is None else transport
    return _invoke_transport(
        active_transport,
        checked_url,
        headers,
        timeout=clamped_timeout,
        max_bytes=clamped_bytes,
    )


# --- optional System-1 triage (`ModernBERT` classify + `GLiNER` extract) -------------------------------------------------


def triage_signal(
    item: SignalItem,
    system1: System1Client | None,
    *,
    topic_labels: Sequence[str] = DEFAULT_SIGNAL_TOPIC_LABELS,
    entity_labels: Sequence[str] = DEFAULT_SIGNAL_ENTITY_LABELS,
    topic_threshold: float = 0.35,
    entity_threshold: float = 0.4,
) -> SignalItem:
    """Enrich `item` via optional `System1Client` (`classify` + `extract`) with fail-safe degradation.

    Never raises when `system1` is `None`, unreachable, times out, or returns an error: existing item metadata is kept.
    """
    if system1 is None:
        return item
    text = f"{item.title}\n\n{item.summary}".strip()[:8000]
    if not text or "\x00" in text:
        return item

    topics = list(item.topics)
    seen_topics = {t.lower() for t in topics}
    relevance_score = item.relevance_score

    try:
        cls = system1.classify(text, topic_labels, multi_label=True)
        ranked = sorted(cls.scores.items(), key=lambda kv: (-kv[1], kv[0]))
        for label, score in ranked:
            low = label.lower()
            if low in _NOISE_LABELS:
                continue
            if score >= topic_threshold and low not in seen_topics and len(topics) < TOPICS_MAX:
                seen_topics.add(low)
                topics.append(label[:TOPIC_MAX])

        positive_scores = [s for lbl, s in cls.scores.items() if lbl.lower() not in _NOISE_LABELS]
        noise_score = max((s for lbl, s in cls.scores.items() if lbl.lower() in _NOISE_LABELS), default=0.0)
        if positive_scores:
            best_pos = max(positive_scores)
            if cls.label.lower() in _NOISE_LABELS:
                computed = max(0.0, min(best_pos, 1.0 - noise_score))
            else:
                computed = best_pos
            relevance_score = round(max(0.0, min(1.0, float(computed))), 4)
        elif cls.scores:
            relevance_score = round(max(0.0, min(1.0, 1.0 - float(noise_score))), 4)
    except (System1Error, ValueError, Exception):  # noqa: BLE001 - advisory fail-safe degradation
        pass

    entities = [dict(e) for e in item.entities]
    seen_entities = {(str(e.get("label", "")).lower(), str(e.get("text", "")).lower()) for e in entities}
    try:
        extracted = system1.extract(text, entity_labels, threshold=entity_threshold)
        for ent in sorted(extracted, key=lambda e: (-e.score, e.text)):
            cleaned_text = _strip_html(ent.text, ENTITY_TEXT_MAX)
            cleaned_label = _collapse_text(ent.label, ENTITY_LABEL_MAX) or "entity"
            if not cleaned_text or looks_like_a_credential(cleaned_text):
                continue
            key = (cleaned_label.lower(), cleaned_text.lower())
            if key not in seen_entities and len(entities) < ENTITIES_MAX:
                seen_entities.add(key)
                entities.append({
                    "text": cleaned_text,
                    "label": cleaned_label,
                    "score": round(float(ent.score), 4),
                })
    except (System1Error, ValueError, Exception):  # noqa: BLE001 - advisory fail-safe degradation
        pass

    return replace(
        item,
        topics=tuple(topics[:TOPICS_MAX]),
        entities=tuple(entities[:ENTITIES_MAX]),
        relevance_score=relevance_score,
    )


# --- optional Hybrid Dense RAG indexing ----------------------------------------------------------------------------------


def format_signal_for_rag(item: SignalItem) -> str:
    """Render a `SignalItem` into a structured plain-text document for chunking and hybrid retrieval."""
    lines = [
        f"Title: {item.title}",
        f"Source: {item.source_id} ({item.category})",
        f"URL: {item.url}",
    ]
    if item.published_at:
        lines.append(f"Published: {item.published_at}")
    if item.authors:
        lines.append(f"Authors: {', '.join(item.authors)}")
    if item.topics:
        lines.append(f"Topics: {', '.join(item.topics)}")
    if item.entities:
        rendered_entities = ", ".join(f"{e['text']} [{e['label']}]" for e in item.entities if e.get("text"))
        if rendered_entities:
            lines.append(f"Entities: {rendered_entities}")
    if item.depends_on:
        lines.append(f"Depends On: {', '.join(item.depends_on)}")
    if item.done_gate:
        lines.append(f"Done Gate: {item.done_gate}")
    if item.summary:
        lines.append("")
        lines.append(item.summary)
    return "\n".join(lines).strip()


def signal_to_chunked_document(
    item: SignalItem,
    *,
    target_tokens: int = DEFAULT_TARGET_TOKENS,
    overlap_tokens: int = DEFAULT_OVERLAP_TOKENS,
) -> ChunkedDocument:
    """Convert a `SignalItem` into a `ChunkedDocument` via `rag_chunker.chunk_document`."""
    text = format_signal_for_rag(item)
    if looks_like_a_credential(text):
        raise ChunkError("signal text looks like it holds a credential and cannot be indexed")
    source_ref = f"signal:{item.source_id}:{item.signal_id}"
    return chunk_document(
        text,
        source_ref,
        target_tokens=target_tokens,
        overlap_tokens=overlap_tokens,
    )


def index_signal_into_rag(
    item: SignalItem,
    rag_store: RagStore,
    *,
    target_tokens: int = DEFAULT_TARGET_TOKENS,
    overlap_tokens: int = DEFAULT_OVERLAP_TOKENS,
) -> IngestResult | None:
    """Chunk and ingest one `SignalItem` into `RagStore`; returns `None` if empty or credential-tainted."""
    try:
        doc = signal_to_chunked_document(
            item,
            target_tokens=target_tokens,
            overlap_tokens=overlap_tokens,
        )
    except ChunkError:
        return None
    if not doc.chunks:
        return None
    return rag_store.ingest(doc, title=item.title[:TITLE_MAX])


def index_signals_into_rag(
    items: Sequence[SignalItem],
    rag_store: RagStore,
    *,
    statuses: Container[str] | None = None,
    min_relevance: float | None = None,
    target_tokens: int = DEFAULT_TARGET_TOKENS,
    overlap_tokens: int = DEFAULT_OVERLAP_TOKENS,
) -> list[IngestResult]:
    """Chunk and ingest matching `SignalItem` records into `RagStore`."""
    results: list[IngestResult] = []
    for item in items:
        if statuses is not None and item.status not in statuses:
            continue
        if min_relevance is not None:
            if item.relevance_score is None or item.relevance_score < min_relevance:
                continue
        res = index_signal_into_rag(
            item,
            rag_store,
            target_tokens=target_tokens,
            overlap_tokens=overlap_tokens,
        )
        if res is not None:
            results.append(res)
    return results


# --- SignalStore ABC + SqliteSignalStore ---------------------------------------------------------------------------------


SOURCE_COLUMNS = "source_id, name, kind, url, category, enabled, etag, last_fetched_at"
SIGNAL_COLUMNS = (
    "signal_id, source_id, canonical_url, title, url, published_at, summary, "
    "authors_json, category, topics_json, entities_json, relevance_score, status, "
    "depends_on_json, done_gate, created_at"
)

SQLITE_SIGNALS_DDL = """
CREATE TABLE IF NOT EXISTS signal_sources (
    source_id       TEXT PRIMARY KEY,
    name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    kind            TEXT NOT NULL CHECK (kind IN ('rss', 'atom', 'arxiv', 'hf_papers', 'github_releases')),
    url             TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 1024),
    category        TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 64),
    enabled         INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    etag            TEXT,
    last_fetched_at TEXT
);

CREATE TABLE IF NOT EXISTS signals (
    signal_id       TEXT PRIMARY KEY,
    source_id       TEXT NOT NULL CHECK (length(source_id) BETWEEN 1 AND 64),
    canonical_url   TEXT NOT NULL CHECK (length(canonical_url) BETWEEN 1 AND 1024),
    title           TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 512),
    url             TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 1024),
    published_at    TEXT,
    summary         TEXT NOT NULL DEFAULT '',
    authors_json    TEXT NOT NULL DEFAULT '[]',
    category        TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 64),
    topics_json     TEXT NOT NULL DEFAULT '[]',
    entities_json   TEXT NOT NULL DEFAULT '[]',
    relevance_score REAL CHECK (relevance_score IS NULL OR (relevance_score >= 0.0 AND relevance_score <= 1.0)),
    status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'dismissed', 'promoted')),
    depends_on_json TEXT NOT NULL DEFAULT '[]',
    done_gate       TEXT NOT NULL DEFAULT '' CHECK (length(done_gate) <= 240),
    created_at      TEXT NOT NULL,
    UNIQUE (source_id, canonical_url)
);

CREATE INDEX IF NOT EXISTS signals_status_created_idx ON signals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS signals_category_created_idx ON signals (category, created_at DESC);
CREATE INDEX IF NOT EXISTS signals_source_created_idx ON signals (source_id, created_at DESC);
"""

_SQLITE_SIGNALS_ADDED: tuple[tuple[str, str, str], ...] = (
    ("signals", "depends_on_json", "TEXT NOT NULL DEFAULT '[]'"),
    ("signals", "done_gate", "TEXT NOT NULL DEFAULT '' CHECK (length(done_gate) <= 240)"),
)


def _escape_like(term: str) -> str:
    return term.replace("!", "!!").replace("%", "!%").replace("_", "!_")


def _row_to_source(row: Mapping[str, Any]) -> SignalSource:
    return SignalSource(
        source_id=str(row["source_id"]),
        name=str(row["name"]),
        kind=str(row["kind"]),
        url=str(row["url"]),
        category=str(row["category"]),
        enabled=bool(row["enabled"]),
        etag=row["etag"] if isinstance(row["etag"], str) else None,
        last_fetched_at=iso_utc(row["last_fetched_at"]) if row["last_fetched_at"] is not None else None,
    )


def _loads_json_list(raw: Any) -> list[Any]:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return parsed
        except ValueError:
            pass
    return []


def _row_to_signal(row: Mapping[str, Any]) -> SignalItem:
    sig_id = str(row["signal_id"])
    authors_raw = _loads_json_list(row["authors_json"])
    topics_raw = _loads_json_list(row["topics_json"])
    entities_raw = _loads_json_list(row["entities_json"])
    depends_on_raw = _loads_json_list(row.get("depends_on_json", "[]"))
    depends_on_clean: list[str] = []
    seen_deps: set[str] = set()
    for dep in depends_on_raw:
        if isinstance(dep, str) and SIGNAL_ID_RE.match(dep) and dep != sig_id and dep not in seen_deps:
            seen_deps.add(dep)
            depends_on_clean.append(dep)
            if len(depends_on_clean) >= DEPENDS_ON_MAX:
                break
    done_gate = str(row.get("done_gate") or "")[:DONE_GATE_MAX]
    score_raw = row["relevance_score"]
    score = round(float(score_raw), 4) if isinstance(score_raw, (int, float)) and not isinstance(score_raw, bool) else None
    created = iso_utc(row["created_at"]) or str(row["created_at"])
    return SignalItem(
        signal_id=sig_id,
        source_id=str(row["source_id"]),
        title=str(row["title"]),
        url=str(row["url"]),
        published_at=str(row["published_at"]) if row["published_at"] is not None else None,
        summary=str(row["summary"] or ""),
        authors=tuple(str(a) for a in authors_raw if isinstance(a, str)),
        category=str(row["category"]),
        topics=tuple(str(t) for t in topics_raw if isinstance(t, str)),
        entities=tuple(dict(e) for e in entities_raw if isinstance(e, Mapping)),
        relevance_score=score,
        status=str(row["status"]),
        created_at=created,
        depends_on=tuple(depends_on_clean),
        done_gate=done_gate,
    )


class SignalStore:
    """Shared validation, deduplication, querying, and feed ingestion rules for SQLite and PostgreSQL stores.

    Concrete subclasses supply `_tx`, `_rows`, `_write`, `_param`, and `close`.
    """

    def __init__(self, clock: Callable[[], datetime.datetime] = utc_now) -> None:
        self._clock = clock

    def __enter__(self) -> SignalStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def close(self) -> None:  # pragma: no cover
        raise NotImplementedError

    def _now(self) -> datetime.datetime:
        now = self._clock()
        if now.tzinfo is None:
            return now.replace(tzinfo=datetime.timezone.utc)
        return now.astimezone(datetime.timezone.utc)

    # --- source catalog CRUD & toggle ------------------------------------------------------------------------------------

    def seed_default_sources(self, defaults: Sequence[SignalSource] = DEFAULT_SIGNAL_SOURCES) -> int:
        """Idempotently seed `DEFAULT_SIGNAL_SOURCES` (`ON CONFLICT (source_id) DO NOTHING`)."""
        inserted = 0
        with self._tx():
            for src in defaults:
                inserted += self._write(
                    f"INSERT INTO signal_sources ({SOURCE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
                    " ON CONFLICT (source_id) DO NOTHING",
                    (
                        src.source_id,
                        src.name,
                        src.kind,
                        src.url,
                        src.category,
                        self._param(bool(src.enabled)),
                        src.etag,
                        None,
                    ),
                )
        return inserted

    def list_sources(self, *, enabled_only: bool = False) -> list[SignalSource]:
        if enabled_only:
            rows = self._rows(
                f"SELECT {SOURCE_COLUMNS} FROM signal_sources WHERE enabled = ? ORDER BY category, source_id",
                (self._param(True),),
            )
        else:
            rows = self._rows(f"SELECT {SOURCE_COLUMNS} FROM signal_sources ORDER BY category, source_id", ())
        return [_row_to_source(r) for r in rows]

    def get_source(self, source_id: str) -> SignalSource | None:
        checked_id = check_signal_source_id(source_id)
        rows = self._rows(f"SELECT {SOURCE_COLUMNS} FROM signal_sources WHERE source_id = ?", (checked_id,))
        return _row_to_source(rows[0]) if rows else None

    def create_source(self, data: Mapping[str, Any]) -> SignalSource:
        if not isinstance(data, Mapping):
            raise WorkbenchInvalid("source body must be a JSON object")
        allowed = {"source_id", "name", "kind", "url", "category", "enabled"}
        if set(data) - allowed or not {"source_id", "name", "kind", "url", "category"} <= set(data):
            raise WorkbenchInvalid("a source requires source_id, name, kind, url, category (and optional enabled)")
        source_id = check_signal_source_id(data["source_id"])
        raw_name = data["name"]
        if not isinstance(raw_name, str) or not raw_name.strip() or len(raw_name.strip()) > SOURCE_NAME_MAX:
            raise WorkbenchInvalid(f"name is 1 to {SOURCE_NAME_MAX} non-empty characters")
        name = _collapse_text(raw_name, SOURCE_NAME_MAX)
        if not name or looks_like_a_credential(name):
            raise WorkbenchInvalid("name is invalid or looks like a credential")
        kind = check_signal_source_kind(data["kind"])
        url = check_public_feed_url(data["url"])
        category = check_signal_category(data["category"])
        enabled = data.get("enabled", True)
        if not isinstance(enabled, bool):
            raise WorkbenchInvalid("enabled must be a boolean")
        with self._tx():
            self._lock_sources_cap()
            count_rows = self._rows("SELECT COUNT(*) AS n FROM signal_sources", ())
            if int(count_rows[0]["n"]) >= SOURCES_MAX:
                raise WorkbenchInvalid(f"at most {SOURCES_MAX} signal sources may be configured")
            wrote = self._write(
                f"INSERT INTO signal_sources ({SOURCE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)"
                " ON CONFLICT (source_id) DO NOTHING",
                (source_id, name, kind, url, category, self._param(enabled)),
            )
            if wrote == 0:
                raise WorkbenchConflict("the source_id is already taken")
        return self.get_source(source_id)  # type: ignore[return-value]

    def update_source(self, source_id: str, patch: Mapping[str, Any]) -> SignalSource:
        checked_id = check_signal_source_id(source_id)
        if not isinstance(patch, Mapping) or not patch:
            raise WorkbenchInvalid("source update requires at least one field")
        allowed = {"name", "url", "category", "enabled"}
        if set(patch) - allowed:
            raise WorkbenchInvalid("only name, url, category, and enabled can be updated")
        sets: list[str] = []
        params: list[Any] = []
        if "name" in patch:
            raw_name = patch["name"]
            if not isinstance(raw_name, str) or not raw_name.strip() or len(raw_name.strip()) > SOURCE_NAME_MAX:
                raise WorkbenchInvalid(f"name is 1 to {SOURCE_NAME_MAX} non-empty characters")
            name = _collapse_text(raw_name, SOURCE_NAME_MAX)
            if not name or looks_like_a_credential(name):
                raise WorkbenchInvalid("name is invalid or looks like a credential")
            sets.append("name = ?")
            params.append(name)
        if "url" in patch:
            url = check_public_feed_url(patch["url"])
            sets.append("url = ?")
            params.append(url)
            sets.append("etag = CASE WHEN url = ? THEN etag ELSE NULL END")
            params.append(url)
        if "category" in patch:
            sets.append("category = ?")
            params.append(check_signal_category(patch["category"]))
        if "enabled" in patch:
            if not isinstance(patch["enabled"], bool):
                raise WorkbenchInvalid("enabled must be a boolean")
            sets.append("enabled = ?")
            params.append(self._param(patch["enabled"]))
        params.append(checked_id)
        with self._tx():
            wrote = self._write(
                f"UPDATE signal_sources SET {', '.join(sets)} WHERE source_id = ?",
                tuple(params),
            )
            if wrote == 0:
                raise WorkbenchNotFound("no such signal source")
            updated = self.get_source(checked_id)
        if updated is None:
            raise WorkbenchNotFound("no such signal source")
        return updated

    def set_source_enabled(self, source_id: str, enabled: bool) -> SignalSource:
        if not isinstance(enabled, bool):
            raise WorkbenchInvalid("enabled must be a boolean")
        return self.update_source(source_id, {"enabled": enabled})

    def delete_source(self, source_id: str) -> bool:
        checked_id = check_signal_source_id(source_id)
        deleted = self._write("DELETE FROM signal_sources WHERE source_id = ?", (checked_id,))
        if deleted == 0:
            raise WorkbenchNotFound("no such signal source")
        return True

    # --- signals persistence, deduplication & queries --------------------------------------------------------------------

    def build_explicit_item(
        self,
        raw: Mapping[str, Any],
        *,
        default_source_id: str | None = None,
        default_category: str | None = None,
    ) -> SignalItem:
        """Validate and normalize an explicit signal dictionary from an API caller or test."""
        if not isinstance(raw, Mapping):
            raise WorkbenchInvalid("each item must be a JSON object")
        allowed = {
            "signal_id", "source_id", "title", "url", "published_at", "summary",
            "authors", "category", "topics", "entities", "relevance_score", "status",
            "depends_on", "done_gate",
        }
        unknown = set(raw) - allowed
        if unknown:
            raise WorkbenchInvalid(f"item has unknown fields: {', '.join(sorted(unknown))}")
        if "title" not in raw or "url" not in raw:
            raise WorkbenchInvalid("each item requires title and url")

        source_id = check_signal_source_id(raw.get("source_id") or default_source_id or "manual")
        raw_title = raw["title"]
        if not isinstance(raw_title, str) or not raw_title.strip() or len(raw_title) > TITLE_MAX * 2:
            raise WorkbenchInvalid(f"title is 1 to {TITLE_MAX} non-empty characters")
        title = _strip_html(raw_title, TITLE_MAX)
        if not title or looks_like_a_credential(title):
            raise WorkbenchInvalid("title is empty or looks like it holds a credential")

        canonical_url = canonicalize_signal_url(raw["url"])
        if canonical_url is None:
            raise WorkbenchInvalid("url must be a valid http(s) URL with no credentials or control characters")

        signal_id = (
            check_signal_id(raw["signal_id"])
            if raw.get("signal_id") is not None
            else make_signal_id(source_id, canonical_url)
        )

        raw_summary = raw.get("summary", "")
        if raw_summary is None:
            raw_summary = ""
        if not isinstance(raw_summary, str):
            raise WorkbenchInvalid("summary must be a string")
        summary = _strip_html(raw_summary, SUMMARY_MAX)
        if looks_like_a_credential(summary):
            raise WorkbenchInvalid("summary looks like it holds a credential")

        published_at = None
        if raw.get("published_at") is not None:
            if not isinstance(raw["published_at"], str) or len(raw["published_at"]) > PUBLISHED_MAX * 2:
                raise WorkbenchInvalid("published_at must be a date/time string or null")
            published_at = normalize_published_at(raw["published_at"])

        raw_cat = raw.get("category") or default_category
        if raw_cat is None:
            src = self.get_source(source_id)
            raw_cat = src.category if src is not None else "research"
        category = check_signal_category(raw_cat)

        authors = _normalize_string_list(raw.get("authors"), max_items=AUTHORS_MAX, max_len=AUTHOR_MAX)
        topics = _normalize_string_list(raw.get("topics"), max_items=TOPICS_MAX, max_len=TOPIC_MAX)
        entities = _normalize_entities(raw.get("entities"))
        relevance_score = _normalize_relevance_score(raw.get("relevance_score"))
        status = check_signal_status(raw.get("status", "new"))
        depends_on = check_signal_depends_on(raw.get("depends_on"), self_id=signal_id, allow_none=True)
        done_gate = check_signal_done_gate(raw.get("done_gate"), allow_none=True)
        created_at = self._now().isoformat(timespec="microseconds")

        return SignalItem(
            signal_id=signal_id,
            source_id=source_id,
            title=title,
            url=canonical_url,
            published_at=published_at,
            summary=summary,
            authors=authors,
            category=category,
            topics=topics,
            entities=entities,
            relevance_score=relevance_score,
            status=status,
            created_at=created_at,
            depends_on=depends_on,
            done_gate=done_gate,
        )

    def store_items(
        self,
        items: Sequence[SignalItem],
        *,
        system1: System1Client | None = None,
    ) -> dict[str, Any]:
        """Idempotently persist `items`, running optional `triage_signal` only on items not yet in the store."""
        if len(items) > MAX_ITEMS_PER_FETCH:
            items = items[:MAX_ITEMS_PER_FETCH]
        now_dt = self._now()
        now_iso = now_dt.isoformat(timespec="microseconds")

        stored_signals: list[SignalItem] = []
        created_signals: list[SignalItem] = []
        ingested = 0
        duplicates = 0

        for item in items:
            canonical_url = canonicalize_signal_url(item.url)
            if canonical_url is None:
                raise WorkbenchInvalid("signal url is not valid")
            sig_id = check_signal_id(item.signal_id)
            checked_deps = check_signal_depends_on(item.depends_on, self_id=sig_id)
            checked_gate = check_signal_done_gate(item.done_gate)

            existing_rows = self._rows(
                f"SELECT {SIGNAL_COLUMNS} FROM signals WHERE signal_id = ? OR (source_id = ? AND canonical_url = ?)"
                " LIMIT 1",
                (sig_id, item.source_id, canonical_url),
            )
            if existing_rows:
                duplicates += 1
                stored_signals.append(_row_to_signal(existing_rows[0]))
                continue

            enriched = triage_signal(
                replace(item, url=canonical_url, created_at=now_iso, depends_on=checked_deps, done_gate=checked_gate),
                system1,
            )
            with self._tx():
                wrote = self._write(
                    f"INSERT INTO signals ({SIGNAL_COLUMNS})"
                    " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
                    " ON CONFLICT DO NOTHING",
                    (
                        sig_id,
                        enriched.source_id,
                        canonical_url,
                        enriched.title,
                        canonical_url,
                        enriched.published_at,
                        enriched.summary,
                        json.dumps(list(enriched.authors), ensure_ascii=False),
                        enriched.category,
                        json.dumps(list(enriched.topics), ensure_ascii=False),
                        json.dumps([dict(e) for e in enriched.entities], ensure_ascii=False),
                        enriched.relevance_score,
                        enriched.status,
                        json.dumps(list(enriched.depends_on), ensure_ascii=False),
                        enriched.done_gate,
                        self._param(now_dt),
                    ),
                )
                row = self._rows(
                    f"SELECT {SIGNAL_COLUMNS} FROM signals WHERE signal_id = ? OR (source_id = ? AND canonical_url = ?)"
                    " LIMIT 1",
                    (sig_id, enriched.source_id, canonical_url),
                )[0]
            saved_item = _row_to_signal(row)
            stored_signals.append(saved_item)
            if wrote == 1:
                ingested += 1
                created_signals.append(saved_item)
            else:
                duplicates += 1

        return {
            "ingested": ingested,
            "duplicates": duplicates,
            "total_processed": len(stored_signals),
            "signals": stored_signals,
            "created_signals": created_signals,
        }

    def ingest_source(
        self,
        source_id: str,
        *,
        transport: SignalTransport | None = None,
        system1: System1Client | None = None,
        max_items: int = DEFAULT_ITEMS_PER_FETCH,
        timeout: float = DEFAULT_FETCH_TIMEOUT,
    ) -> dict[str, Any]:
        """Fetch, parse, optionally System-1 triage, and idempotently store items for one configured source."""
        source = self.get_source(source_id)
        if source is None:
            raise WorkbenchNotFound("no such signal source")
        if not source.enabled:
            raise WorkbenchConflict("the signal source is disabled")
        if isinstance(max_items, bool) or not isinstance(max_items, int) or not 1 <= max_items <= MAX_ITEMS_PER_FETCH:
            raise WorkbenchInvalid(f"max_items is an integer from 1 to {MAX_ITEMS_PER_FETCH}")

        fetched = fetch_signal_source(source, transport=transport, timeout=timeout)
        now_dt = self._now()
        new_etag = fetched.etag if fetched.etag is not None else source.etag

        if fetched.status == 304:
            self._write(
                "UPDATE signal_sources SET etag = ?, last_fetched_at = ? WHERE source_id = ?",
                (new_etag, self._param(now_dt), source.source_id),
            )
            return {
                "mode": "source",
                "source_id": source.source_id,
                "not_modified": True,
                "fetched": 0,
                "ingested": 0,
                "duplicates": 0,
                "total_processed": 0,
                "signals": [],
                "created_signals": [],
            }

        parsed_items = parse_signal_feed(
            fetched.body,
            kind=source.kind,
            source_id=source.source_id,
            category=source.category,
            max_items=max_items,
            created_at=now_dt.isoformat(timespec="microseconds"),
        )
        stored = self.store_items(parsed_items, system1=system1)
        self._write(
            "UPDATE signal_sources SET etag = ?, last_fetched_at = ? WHERE source_id = ?",
            (new_etag, self._param(now_dt), source.source_id),
        )
        return {
            "mode": "source",
            "source_id": source.source_id,
            "not_modified": False,
            "fetched": len(parsed_items),
            **stored,
        }

    def get_signal(self, signal_id: str) -> SignalItem | None:
        checked_id = check_signal_id(signal_id)
        rows = self._rows(f"SELECT {SIGNAL_COLUMNS} FROM signals WHERE signal_id = ?", (checked_id,))
        return _row_to_signal(rows[0]) if rows else None

    def update_signal(
        self,
        signal_id: str,
        *,
        status: str | None = None,
        depends_on: Sequence[str] | None = None,
        done_gate: str | None = None,
    ) -> SignalItem:
        """Update one or more mutable fields (`status`, `depends_on`, `done_gate`) on an existing signal."""
        checked_id = check_signal_id(signal_id)
        sets: list[str] = []
        params: list[Any] = []
        if status is not None:
            sets.append("status = ?")
            params.append(check_signal_status(status))
        if depends_on is not None:
            checked_deps = check_signal_depends_on(depends_on, self_id=checked_id)
            sets.append("depends_on_json = ?")
            params.append(json.dumps(list(checked_deps), ensure_ascii=False))
        if done_gate is not None:
            sets.append("done_gate = ?")
            params.append(check_signal_done_gate(done_gate))
        if not sets:
            raise WorkbenchInvalid("signal update requires at least one of status, depends_on, or done_gate")
        params.append(checked_id)
        changed = self._write(
            f"UPDATE signals SET {', '.join(sets)} WHERE signal_id = ?",
            tuple(params),
        )
        if changed == 0:
            raise WorkbenchNotFound("no such signal")
        return self.get_signal(checked_id)  # type: ignore[return-value]

    def update_signal_status(self, signal_id: str, status: str) -> SignalItem:
        return self.update_signal(signal_id, status=status)

    def source_summary(self) -> dict[str, Any]:
        sources = self.list_sources()
        counts_rows = self._rows(
            "SELECT source_id, COUNT(*) AS n FROM signals GROUP BY source_id",
            (),
        )
        counts_map = {str(r["source_id"]): int(r["n"]) for r in counts_rows}
        categories = sorted({s.category for s in sources})
        by_source = [
            {
                "source_id": s.source_id,
                "name": s.name,
                "kind": s.kind,
                "category": s.category,
                "enabled": s.enabled,
                "last_fetched_at": s.last_fetched_at,
                "signal_count": counts_map.get(s.source_id, 0),
            }
            for s in sources
        ]
        return {
            "total_sources": len(sources),
            "enabled_sources": sum(1 for s in sources if s.enabled),
            "fetched_sources": sum(1 for s in sources if s.last_fetched_at is not None),
            "categories": categories,
            "by_source": by_source,
        }

    def list_signals(
        self,
        *,
        category: str | None = None,
        status: str | None = None,
        q: str | None = None,
        source_id: str | None = None,
        limit: int = LIST_SIGNALS_DEFAULT,
    ) -> dict[str, Any]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIST_SIGNALS_MAX:
            raise WorkbenchInvalid(f"limit is an integer from 1 to {LIST_SIGNALS_MAX}")

        clauses: list[str] = []
        params: list[Any] = []

        checked_category: str | None = None
        if category is not None and category != "":
            checked_category = check_signal_category(category)
            clauses.append("category = ?")
            params.append(checked_category)

        checked_status: str | None = None
        if status is not None and status != "":
            checked_status = check_signal_status(status)
            clauses.append("status = ?")
            params.append(checked_status)

        checked_source_id: str | None = None
        if source_id is not None and source_id != "":
            checked_source_id = check_signal_source_id(source_id)
            clauses.append("source_id = ?")
            params.append(checked_source_id)

        cleaned_q: str | None = None
        if q is not None:
            if not isinstance(q, str) or len(q) > QUERY_FILTER_MAX or any(unicodedata.category(c) == "Cc" for c in q):
                raise WorkbenchInvalid(f"q is at most {QUERY_FILTER_MAX} non-control characters")
            stripped_q = q.strip()
            if stripped_q:
                cleaned_q = stripped_q
                like_pat = f"%{_escape_like(cleaned_q.lower())}%"
                clauses.append(
                    "(LOWER(title) LIKE ? ESCAPE '!' OR LOWER(summary) LIKE ? ESCAPE '!'"
                    " OR LOWER(topics_json) LIKE ? ESCAPE '!' OR LOWER(entities_json) LIKE ? ESCAPE '!'"
                    " OR LOWER(authors_json) LIKE ? ESCAPE '!')"
                )
                params.extend([like_pat] * 5)

        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        rows = self._rows(
            f"SELECT {SIGNAL_COLUMNS} FROM signals{where}"
            " ORDER BY created_at DESC, COALESCE(published_at, '') DESC, signal_id ASC LIMIT ?",
            (*params, limit),
        )
        total_row = self._rows(f"SELECT COUNT(*) AS n FROM signals{where}", tuple(params))
        status_rows = self._rows("SELECT status, COUNT(*) AS n FROM signals GROUP BY status", ())
        counts_by_status = {s: 0 for s in SIGNAL_STATUSES}
        for sr in status_rows:
            st = str(sr["status"])
            if st in counts_by_status:
                counts_by_status[st] = int(sr["n"])

        items = [_row_to_signal(r) for r in rows]
        return {
            "signals": [item.to_dict() for item in items],
            "count": len(items),
            "total": int(total_row[0]["n"]),
            "limit": limit,
            "filters": {
                "category": checked_category,
                "status": checked_status,
                "q": cleaned_q,
                "source_id": checked_source_id,
            },
            "counts_by_status": counts_by_status,
            "source_summary": self.source_summary(),
        }

    # --- concrete store hooks --------------------------------------------------------------------------------------------

    def _tx(self) -> Any:  # pragma: no cover
        raise NotImplementedError

    def _rows(self, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:  # pragma: no cover
        raise NotImplementedError

    def _write(self, sql: str, params: tuple[Any, ...]) -> int:  # pragma: no cover
        raise NotImplementedError

    def _param(self, value: Any) -> Any:
        return value

    def _lock_sources_cap(self) -> None:
        """Serialize source-cap check+insert inside `_tx()` (no-op in SQLite `BEGIN IMMEDIATE`)."""
        return None


class SqliteSignalStore(SignalStore):
    """`SignalStore` backed by SQLite 3 (WAL mode for files, or `:memory:` for unit tests)."""

    def __init__(
        self,
        path: str = ":memory:",
        *,
        clock: Callable[[], datetime.datetime] = utc_now,
        seed_defaults: bool = True,
    ) -> None:
        super().__init__(clock)
        self.path = path
        self._lock = threading.RLock()
        self._depth = 0
        try:
            self._db = sqlite3.connect(path, isolation_level=None, check_same_thread=False)
            self._db.row_factory = sqlite3.Row
            if path != ":memory:":
                self._db.execute("PRAGMA journal_mode=WAL")
            self._db.execute("PRAGMA foreign_keys=ON")
            self._db.execute("PRAGMA busy_timeout=5000")
            self._db.executescript(SQLITE_SIGNALS_DDL)
            self._db.execute("BEGIN IMMEDIATE")
            try:
                for table, column, definition in _SQLITE_SIGNALS_ADDED:
                    existing_cols = {r["name"] for r in self._db.execute(f"PRAGMA table_info({table})")}
                    if column not in existing_cols:
                        try:
                            self._db.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
                        except sqlite3.OperationalError as exc:
                            if "duplicate column name" not in str(exc).lower():
                                raise
                self._db.execute("COMMIT")
            except BaseException:
                with contextlib.suppress(sqlite3.Error):
                    self._db.execute("ROLLBACK")
                raise
        except sqlite3.Error as exc:
            raise WorkbenchError(f"cannot open SQLite signal store ({exc.__class__.__name__})") from None
        if seed_defaults:
            self.seed_default_sources()

    def __repr__(self) -> str:
        return f"SqliteSignalStore({self.path!r})"

    def close(self) -> None:
        with contextlib.suppress(sqlite3.Error):
            self._db.close()

    def _param(self, value: Any) -> Any:
        if isinstance(value, bool):
            return 1 if value else 0
        if isinstance(value, datetime.datetime):
            dt = value if value.tzinfo is not None else value.replace(tzinfo=datetime.timezone.utc)
            return dt.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")
        return value

    @contextlib.contextmanager
    def _tx(self) -> Iterator[None]:
        with self._lock:
            if self._depth:
                self._depth += 1
                try:
                    yield
                finally:
                    self._depth -= 1
                return
            self._run(lambda: self._db.execute("BEGIN IMMEDIATE"))
            self._depth = 1
            try:
                yield
            except BaseException:
                self._depth = 0
                with contextlib.suppress(sqlite3.Error):
                    self._db.execute("ROLLBACK")
                raise
            self._depth = 0
            self._run(lambda: self._db.execute("COMMIT"))

    def _rows(self, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
        rows = self._run(lambda: self._db.execute(sql, params).fetchall())
        return [dict(r) for r in rows]

    def _write(self, sql: str, params: tuple[Any, ...]) -> int:
        cur = self._run(lambda: self._db.execute(sql, params))
        return int(cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0)

    def _run(self, work: Callable[[], Any]) -> Any:
        try:
            with self._lock:
                return work()
        except sqlite3.IntegrityError as exc:
            msg = str(exc).lower()
            if "unique" in msg or "primary key" in msg:
                raise WorkbenchConflict("the id or URL is already present") from None
            raise WorkbenchInvalid("the signal store refused a value") from None
        except sqlite3.Error as exc:
            raise WorkbenchError(f"the signal store failed ({exc.__class__.__name__})") from None


__all__ = [
    "DEFAULT_FETCH_TIMEOUT",
    "DEFAULT_ITEMS_PER_FETCH",
    "DEFAULT_SIGNAL_ENTITY_LABELS",
    "DEFAULT_SIGNAL_SOURCES",
    "DEFAULT_SIGNAL_TOPIC_LABELS",
    "DEPENDS_ON_MAX",
    "DONE_GATE_MAX",
    "LIST_SIGNALS_DEFAULT",
    "LIST_SIGNALS_MAX",
    "MAX_FEED_BYTES",
    "MAX_FETCH_TIMEOUT",
    "MAX_ITEMS_PER_FETCH",
    "MIN_FETCH_TIMEOUT",
    "SIGNAL_COLUMNS",
    "SIGNAL_SOURCE_KINDS",
    "SIGNAL_STATUSES",
    "SOURCE_COLUMNS",
    "SQLITE_SIGNALS_DDL",
    "SignalError",
    "SignalFetchError",
    "SignalFetchResponse",
    "SignalItem",
    "SignalParseError",
    "SignalSource",
    "SignalStore",
    "SignalTransport",
    "SqliteSignalStore",
    "canonicalize_signal_url",
    "check_public_feed_url",
    "check_signal_category",
    "check_signal_depends_on",
    "check_signal_done_gate",
    "check_signal_id",
    "check_signal_source_id",
    "check_signal_source_kind",
    "check_signal_status",
    "clamp_fetch_timeout",
    "default_signal_transport",
    "fetch_signal_source",
    "format_signal_for_rag",
    "index_signal_into_rag",
    "index_signals_into_rag",
    "make_signal_id",
    "normalize_published_at",
    "parse_signal_feed",
    "signal_to_chunked_document",
    "triage_signal",
]
