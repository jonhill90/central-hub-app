"""Read-only web feed connector (RSS 2.0, Atom 1.0, JSON Feed 1.0/1.1). Standard library only.

A `web_feed` connector watches external feeds — GitHub Releases (`.atom`), arXiv, blogs, and X/social feeds bridged via
self-hosted RSSHub, Miniflux or FreshRSS — with zero external Python dependencies and full SSRF protection via
`connector_exec.py` / `safe_fetch.safe_request`.

| action | call | writes |
|---|---|---|
| `fetch_feed` | GET `<endpoint_url>[/<path>]`: feed metadata and up to `limit` (1..20, default 10) normalized items | no |
| `inspect_feed` | GET `<endpoint_url>[/<path>]`: feed metadata, item count and latest timestamp without item bodies | no |

Both actions are strictly read-only (`writes=False`) and key-optional (`key="optional"`): public feeds run without a
key, while authenticated self-hosted feed bridges can attach a Bearer token through `secret_ref`. Any XML payload
containing `<!DOCTYPE` or `<!ENTITY` (case-insensitive) is rejected fail-closed before calling
`xml.etree.ElementTree.fromstring`.
"""

from __future__ import annotations

import datetime
import email.utils
import json
import re
import unicodedata
import urllib.parse
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from typing import Any, Mapping

from .connector_actions import Action, Request, Unsupported, bad, check_path, limit, quoted

MAX_FEED_BYTES = 1_048_576
TITLE_MAX = 256
SUMMARY_MAX = 800
LINK_MAX = 512
AUTHOR_MAX = 128
PUBLISHED_MAX = 64

FEED_ACCEPT = (
    "application/atom+xml, application/rss+xml, application/feed+json, "
    "application/xml, text/xml, application/json;q=0.9, */*;q=0.1"
)

_DTD_BYTES_RE = re.compile(rb"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
_DTD_TEXT_RE = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b", re.IGNORECASE)
_SKIP_TAGS = frozenset({"script", "style", "noscript", "template"})
_BLOCK_TAGS = frozenset({
    "p", "br", "div", "li", "tr", "td", "th", "blockquote", "pre", "hr",
    "h1", "h2", "h3", "h4", "h5", "h6", "section", "article",
})

_DC_NS = "http://purl.org/dc/elements/1.1/"
_CONTENT_NS = "http://purl.org/rss/1.0/modules/content/"
_ATOM_NS = "http://www.w3.org/2005/Atom"


# --- text & URL cleaning -------------------------------------------------------------------------------------------------


class _TextExtractor(HTMLParser):
    """Strip HTML tags and drop <script>/<style> bodies, returning plain text."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._parts: list[str] = []
        self._skip_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        low = tag.lower()
        if low in _SKIP_TAGS:
            self._skip_depth += 1
        elif self._skip_depth == 0 and low in _BLOCK_TAGS:
            self._parts.append(" ")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self._skip_depth == 0 and tag.lower() in _BLOCK_TAGS:
            self._parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        low = tag.lower()
        if low in _SKIP_TAGS:
            if self._skip_depth > 0:
                self._skip_depth -= 1
        elif self._skip_depth == 0 and low in _BLOCK_TAGS:
            self._parts.append(" ")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(data)

    def text(self) -> str:
        return "".join(self._parts)


def _collapse(text: str, max_len: int) -> str:
    cleaned = "".join(
        " " if ch in "\r\n\t" else ("" if unicodedata.category(ch) in ("Cc", "Cs") else ch)
        for ch in text
    )
    return " ".join(cleaned.split())[:max_len]


def _strip_html(value: Any, max_len: int) -> str:
    if not isinstance(value, str) or not value:
        return ""
    parser = _TextExtractor()
    parser.feed(value)
    parser.close()
    return _collapse(parser.text(), max_len)


def _clean_optional(value: Any, max_len: int) -> str | None:
    text = _strip_html(value, max_len)
    return text if text else None


def _clean_url(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    raw = _collapse(value, LINK_MAX + 64)
    if not raw:
        return None
    try:
        split = urllib.parse.urlsplit(raw)
    except ValueError:
        return None
    if split.scheme.lower() not in ("http", "https") or not split.netloc:
        return None
    if split.username is not None or split.password is not None or "@" in split.netloc:
        return None
    return raw[:LINK_MAX]


# --- XML helpers ---------------------------------------------------------------------------------------------------------


def _local(tag: str) -> str:
    if tag.startswith("{"):
        return tag.split("}", 1)[1]
    return tag


def _child_text(elem: ET.Element, *names: str) -> str:
    """First direct child matching any local name or Clark-notated tag, returning its text."""
    for target in names:
        for child in elem:
            if child.tag == target or _local(child.tag) == target:
                if child.attrib.get("type") == "xhtml" or len(child) > 0:
                    text = "".join(child.itertext())
                else:
                    text = child.text or ""
                if text.strip():
                    return text
    return ""


def _parse_rss(root: ET.Element) -> dict[str, Any]:
    channel = next((c for c in root if _local(c.tag) == "channel"), None)
    if channel is None:
        raise ValueError("rss feed has no channel element")
    feed_title = _strip_html(_child_text(channel, "title"), TITLE_MAX)
    feed_url = _clean_url(_child_text(channel, "link"))
    if feed_url is None:
        for child in channel:
            if child.tag == f"{{{_ATOM_NS}}}link" or _local(child.tag) == "link":
                href = _clean_url(child.attrib.get("href"))
                if href:
                    feed_url = href
                    if child.attrib.get("rel") == "self":
                        break
    items: list[dict[str, Any]] = []
    for node in channel:
        if _local(node.tag) != "item":
            continue
        link = _clean_url(_child_text(node, "link"))
        if link is None:
            guid_node = next((c for c in node if _local(c.tag) == "guid"), None)
            if guid_node is not None and guid_node.attrib.get("isPermaLink", "true").lower() != "false":
                link = _clean_url(guid_node.text)
        summary_raw = _child_text(node, "description", f"{{{_CONTENT_NS}}}encoded")
        author_raw = _child_text(node, "author", f"{{{_DC_NS}}}creator")
        published_raw = _child_text(node, "pubDate", f"{{{_DC_NS}}}date")
        items.append({
            "title": _strip_html(_child_text(node, "title"), TITLE_MAX),
            "link": link,
            "published": _clean_optional(published_raw, PUBLISHED_MAX),
            "author": _clean_optional(author_raw, AUTHOR_MAX),
            "summary": _strip_html(summary_raw, SUMMARY_MAX),
        })
    return {"feed_title": feed_title, "feed_url": feed_url, "format": "rss", "items": items}


def _atom_link(elem: ET.Element, preferred_rels: tuple[str, ...]) -> str | None:
    links = [c for c in elem if _local(c.tag) == "link"]
    for rel in preferred_rels:
        for link in links:
            actual = (link.attrib.get("rel") or "alternate").lower()
            if actual == rel:
                href = _clean_url(link.attrib.get("href") or link.text)
                if href:
                    return href
    for link in links:
        href = _clean_url(link.attrib.get("href") or link.text)
        if href:
            return href
    return None


def _atom_author(entry: ET.Element) -> str | None:
    names: list[str] = []
    for child in entry:
        if _local(child.tag) != "author":
            continue
        name = _child_text(child, "name") or (child.text or "")
        cleaned = _strip_html(name, AUTHOR_MAX)
        if cleaned:
            names.append(cleaned)
    return _collapse(", ".join(names), AUTHOR_MAX) if names else None


def _parse_atom(root: ET.Element) -> dict[str, Any]:
    feed_title = _strip_html(_child_text(root, "title"), TITLE_MAX)
    feed_url = _atom_link(root, ("self", "alternate"))
    items: list[dict[str, Any]] = []
    for entry in root:
        if _local(entry.tag) != "entry":
            continue
        summary_raw = _child_text(entry, "summary", "content")
        published_raw = _child_text(entry, "published", "updated")
        items.append({
            "title": _strip_html(_child_text(entry, "title"), TITLE_MAX),
            "link": _atom_link(entry, ("alternate",)),
            "published": _clean_optional(published_raw, PUBLISHED_MAX),
            "author": _atom_author(entry),
            "summary": _strip_html(summary_raw, SUMMARY_MAX),
        })
    return {"feed_title": feed_title, "feed_url": feed_url, "format": "atom", "items": items}


# --- JSON Feed 1.0 / 1.1 -------------------------------------------------------------------------------------------------


def _json_author(item: Mapping[str, Any]) -> str | None:
    names: list[str] = []
    authors = item.get("authors")
    if isinstance(authors, list):
        for entry in authors:
            if isinstance(entry, dict) and isinstance(entry.get("name"), str):
                cleaned = _strip_html(entry["name"], AUTHOR_MAX)
                if cleaned:
                    names.append(cleaned)
    if not names and isinstance(item.get("author"), dict):
        name = item["author"].get("name")
        if isinstance(name, str):
            cleaned = _strip_html(name, AUTHOR_MAX)
            if cleaned:
                names.append(cleaned)
    return _collapse(", ".join(names), AUTHOR_MAX) if names else None


def _parse_json_feed(text: str) -> dict[str, Any]:
    raw = json.loads(text)
    if not isinstance(raw, dict):
        raise Unsupported("unsupported_feed_format")
    version = raw.get("version")
    if not isinstance(version, str) or not version.startswith("https://jsonfeed.org/version/"):
        raise Unsupported("unsupported_feed_format")
    raw_items = raw.get("items")
    if not isinstance(raw_items, list):
        raise ValueError("json feed items must be a list")
    feed_title = _strip_html(raw.get("title"), TITLE_MAX)
    feed_url = _clean_url(raw.get("feed_url")) or _clean_url(raw.get("home_page_url"))
    items: list[dict[str, Any]] = []
    for entry in raw_items:
        if not isinstance(entry, dict):
            continue
        link = _clean_url(entry.get("url")) or _clean_url(entry.get("external_url"))
        published = _clean_optional(entry.get("date_published") or entry.get("date_modified"), PUBLISHED_MAX)
        summary_raw = entry.get("summary") or entry.get("content_text") or entry.get("content_html")
        items.append({
            "title": _strip_html(entry.get("title"), TITLE_MAX),
            "link": link,
            "published": published,
            "author": _json_author(entry),
            "summary": _strip_html(summary_raw, SUMMARY_MAX),
        })
    return {"feed_title": feed_title, "feed_url": feed_url, "format": "json_feed", "items": items}


# --- unified parser & timestamp helper -----------------------------------------------------------------------------------


def parse_feed(raw: bytes) -> dict[str, Any]:
    """Parse RSS 2.0, Atom 1.0 or JSON Feed 1.0/1.1 bytes with fail-closed DTD/ENTITY rejection."""
    if not isinstance(raw, (bytes, bytearray)):
        raise ValueError("feed payload must be bytes")
    if len(raw) > MAX_FEED_BYTES:
        raise Unsupported("response_too_large")
    if b"\x00" in raw:
        raise Unsupported("binary_feed")
    text = bytes(raw).decode("utf-8-sig")
    stripped = text.lstrip()
    if not stripped:
        raise ValueError("empty feed")
    if stripped.startswith("{"):
        return _parse_json_feed(stripped)
    if stripped.startswith("<"):
        if _DTD_BYTES_RE.search(raw) or _DTD_TEXT_RE.search(text):
            raise Unsupported("xml_dtd_refused")
        try:
            root = ET.fromstring(stripped)
        except ET.ParseError:
            raise ValueError("malformed xml feed") from None
        root_name = _local(root.tag).lower()
        if root_name == "rss":
            return _parse_rss(root)
        if root_name == "feed":
            return _parse_atom(root)
        raise Unsupported("unsupported_feed_format")
    raise Unsupported("unsupported_feed_format")


def _parse_timestamp(value: str) -> datetime.datetime | None:
    try:
        iso = value[:-1] + "+00:00" if value.endswith("Z") else value
        dt = datetime.datetime.fromisoformat(iso)
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=datetime.timezone.utc)
    except ValueError:
        pass
    try:
        dt = email.utils.parsedate_to_datetime(value)
        return dt if dt.tzinfo is not None else dt.replace(tzinfo=datetime.timezone.utc)
    except (TypeError, ValueError, IndexError):
        return None


def _latest_published(items: list[dict[str, Any]]) -> str | None:
    first_raw: str | None = None
    best_dt: datetime.datetime | None = None
    best_raw: str | None = None
    for item in items:
        pub = item.get("published")
        if not isinstance(pub, str) or not pub:
            continue
        if first_raw is None:
            first_raw = pub
        dt = _parse_timestamp(pub)
        if dt is not None and (best_dt is None or dt > best_dt):
            best_dt = dt
            best_raw = pub
    return best_raw if best_raw is not None else first_raw


# --- request builders & answer shapers -----------------------------------------------------------------------------------


def _feed_path(params: Mapping[str, Any]) -> str:
    raw = params.get("path")
    if raw is None or raw == "":
        return ""
    if not isinstance(raw, str):
        raise bad("path is a string of at most 512 characters")
    if raw == "/":
        return ""
    trimmed = raw[1:] if raw.startswith("/") and not raw.startswith("//") else raw
    return "/" + quoted(check_path(trimmed, "path"))


def _build_fetch(params: Mapping[str, Any]) -> Request:
    limit(params)
    return Request("GET", _feed_path(params), accept=FEED_ACCEPT, as_text=True)


def _build_inspect(params: Mapping[str, Any]) -> Request:
    return Request("GET", _feed_path(params), accept=FEED_ACCEPT, as_text=True)


def _shape_fetch(raw: Any, params: Mapping[str, Any]) -> tuple[dict[str, Any], bool]:
    parsed = parse_feed(raw)
    high = limit(params)
    all_items = parsed["items"]
    shown = all_items[:high]
    truncated = len(all_items) > high
    return {
        "feed_title": parsed["feed_title"],
        "feed_url": parsed["feed_url"],
        "format": parsed["format"],
        "count": len(shown),
        "items": shown,
    }, truncated


def _shape_inspect(raw: Any, _: Mapping[str, Any]) -> tuple[dict[str, Any], bool]:
    parsed = parse_feed(raw)
    items = parsed["items"]
    return {
        "feed_title": parsed["feed_title"],
        "feed_url": parsed["feed_url"],
        "format": parsed["format"],
        "item_count": len(items),
        "latest_published": _latest_published(items),
    }, False


WEB_FEED_ACTIONS: dict[str, Action] = {
    "fetch_feed": Action(
        "Fetch and parse an RSS 2.0, Atom 1.0 or JSON Feed (read-only)",
        ("path", "limit"),
        False,
        _build_fetch,
        _shape_fetch,
        key="optional",
    ),
    "inspect_feed": Action(
        "Inspect feed metadata, format, item count and latest timestamp without item bodies",
        ("path",),
        False,
        _build_inspect,
        _shape_inspect,
        key="optional",
    ),
}

__all__ = ["FEED_ACCEPT", "MAX_FEED_BYTES", "WEB_FEED_ACTIONS", "parse_feed"]
