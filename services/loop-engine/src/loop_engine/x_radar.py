"""X Knowledge Distiller & Noise Filter (X Signal Radar).

Offline-first, deterministic ingestion and classification of public X posts
and bookmark JSON into 3 buckets:
  - ``signal``:  actionable engineering/knowledge item with no overlap
  - ``overlap``: matches already-built Central Hub / Hub-Brain items
  - ``noise``:   hype, giveaway, promo, or preference-suppressed content

All untrusted text passes through ``tool_sanitizer.sanitize_tool_output``
before scoring or storage. Public HTTP fetches use bounded timeouts
(<= 6.0s) with zero CAPTCHA or anti-bot bypasses.
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from .tool_sanitizer import sanitize_tool_output

_X_URL_RE = re.compile(
    r"^https?://(?:www\.|mobile\.)?(?:x\.com|twitter\.com)/([A-Za-z0-9_]{1,30})/status/(\d+)"
)
_GITHUB_REPO_RE = re.compile(
    r"(?:https?://(?:www\.)?github\.com/)?([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)"
)
_GITHUB_URL_RE = re.compile(
    r"https?://(?:www\.)?github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)"
)

ALLOWED_LICENSES = frozenset(
    {
        "MIT",
        "Apache-2.0",
        "BSD-2-Clause",
        "BSD-3-Clause",
        "ISC",
        "Unlicense",
        "CC0-1.0",
        "MPL-2.0",
        "GPL-2.0",
        "GPL-3.0",
        "LGPL-3.0",
        "AGPL-3.0",
    }
)
BLOCKED_LICENSES = frozenset(
    {
        "SSPL-1.0",
        "BSL-1.1",
        "BUSL-1.1",
        "ELv2",
        "PROPRIETARY",
        "COMMERCIAL",
        "PolyForm-Noncommercial-1.0.0",
        "CC-BY-NC-4.0",
    }
)

_NOISE_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("giveaway", re.compile(r"(?i)\b(?:giveaway|drop your email|comment\s+[\"']?\w+[\"']?\s+and\s+i['’]?ll\s+dm)\b")),
    ("engagement_bait", re.compile(r"(?i)\b(?:retweet\s+to\s+win|like\s+and\s+rt|bookmark\s+this\s+before\s+it['’]?s\s+deleted)\b")),
    ("promo_hype", re.compile(r"(?i)\b(?:10x\s+your\s+income|make\s+\$\d+k|limited\s+time\s+discount|link\s+in\s+bio\s+to\s+buy)\b")),
)

_SIGNAL_KEYWORDS = frozenset(
    {
        "open-source",
        "opensource",
        "mit",
        "apache",
        "benchmark",
        "architecture",
        "sanitizer",
        "mcp",
        "agent",
        "rag",
        "postgres",
        "sqlite",
        "kubernetes",
        "cli",
        "sdk",
        "api",
        "paper",
        "eval",
        "latency",
        "memory",
        "security",
        "foss",
        "typescript",
        "python",
        "rust",
        "go",
    }
)

_VALID_BUCKETS = frozenset({"signal", "overlap", "noise"})
_VALID_ACTIONS = frozenset({"promote_signal", "dismiss_noise", "export_markdown"})


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _stable_item_id(key: str) -> str:
    digest = hashlib.sha256(key.encode("utf-8")).hexdigest()[:16]
    return f"xr_{digest}"


def parse_x_url(url: str) -> dict[str, str] | None:
    """Extract canonical ``handle``, ``status_id``, and ``url`` from an X/Twitter URL."""
    if not isinstance(url, str):
        return None
    m = _X_URL_RE.match(url.strip())
    if not m:
        return None
    handle, status_id = m.group(1), m.group(2)
    return {
        "handle": handle,
        "status_id": status_id,
        "url": f"https://x.com/{handle}/status/{status_id}",
    }


def extract_github_repos(text: str, urls: list[str] | None = None) -> list[str]:
    """Extract unique ``owner/repo`` identifiers from GitHub URLs in text or link lists."""
    seen: set[str] = set()
    repos: list[str] = []
    sources = [text or ""] + list(urls or [])
    for blob in sources:
        for m in _GITHUB_URL_RE.finditer(blob):
            owner = m.group(1).strip()
            repo = re.sub(r"\.git$", "", m.group(2).strip()).rstrip(".,);:")
            if owner.lower() in {"topics", "settings", "orgs", "features", "marketplace", "explore"}:
                continue
            slug = f"{owner}/{repo}"
            if slug.lower() not in seen:
                seen.add(slug.lower())
                repos.append(slug)
    return repos


def check_license_std0006(spdx: str | None) -> str:
    """Evaluate an SPDX license identifier against STD-0006 strict-FOSS policy."""
    if not spdx:
        return "unknown"
    norm = spdx.strip()
    if norm in ALLOWED_LICENSES:
        return "allowed"
    upper = norm.upper()
    if any(b.upper() == upper for b in BLOCKED_LICENSES):
        return "blocked"
    if upper in {"NOASSERTION", "NONE", "UNKNOWN"}:
        return "unknown"
    return "unknown"


def _default_json_fetch(url: str, timeout_s: float) -> dict[str, Any]:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "central-hub-x-radar/1.0", "Accept": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=min(6.0, max(0.5, timeout_s))) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def fetch_public_x_post(
    url: str,
    *,
    timeout_s: float = 6.0,
    fetcher: Callable[[str, float], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Fetch public X post metadata via fxtwitter with a bounded 6s timeout.

    Returns ``{"ok": True, ...}`` on success or ``{"ok": False, "error": ...}``
    on failure without retrying past anti-bot gates.
    """
    parsed = parse_x_url(url)
    if not parsed:
        return {"ok": False, "error": "invalid_x_url"}
    api_url = f"https://api.fxtwitter.com/{urllib.parse.quote(parsed['handle'])}/status/{parsed['status_id']}"
    do_fetch = fetcher or _default_json_fetch
    try:
        payload = do_fetch(api_url, min(6.0, timeout_s))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as exc:
        return {"ok": False, "error": f"fetch_failed:{type(exc).__name__}", **parsed}

    tweet = payload.get("tweet") if isinstance(payload, dict) else None
    if not isinstance(tweet, dict):
        return {"ok": False, "error": "empty_tweet_payload", **parsed}

    author_info = tweet.get("author") if isinstance(tweet.get("author"), dict) else {}
    raw_text = str(tweet.get("text") or "")
    urls: list[str] = []
    media = tweet.get("media") if isinstance(tweet.get("media"), dict) else {}
    for item in media.get("all") or []:
        if isinstance(item, dict) and item.get("url"):
            urls.append(str(item["url"]))
    return {
        "ok": True,
        "url": parsed["url"],
        "status_id": parsed["status_id"],
        "handle": str(author_info.get("screen_name") or parsed["handle"]),
        "author": str(author_info.get("name") or parsed["handle"]),
        "text": raw_text,
        "urls": urls,
        "likes": int(tweet.get("likes") or 0),
        "retweets": int(tweet.get("retweets") or 0),
        "bookmarks": int(tweet.get("bookmarks") or 0),
    }


def fetch_github_repo_meta(
    repo: str,
    *,
    timeout_s: float = 6.0,
    fetcher: Callable[[str, float], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Fetch public GitHub repository metadata (stars, license, description)."""
    m = _GITHUB_REPO_RE.fullmatch(repo.strip())
    if not m:
        return {"repo": repo, "ok": False, "license_status": "unknown", "error": "invalid_repo"}
    slug = f"{m.group(1)}/{m.group(2)}"
    api_url = f"https://api.github.com/repos/{slug}"
    do_fetch = fetcher or _default_json_fetch
    try:
        data = do_fetch(api_url, min(6.0, timeout_s))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError) as exc:
        return {"repo": slug, "ok": False, "license_status": "unknown", "error": f"fetch_failed:{type(exc).__name__}"}

    lic_obj = data.get("license") if isinstance(data, dict) else None
    spdx = str(lic_obj.get("spdx_id")) if isinstance(lic_obj, dict) and lic_obj.get("spdx_id") else None
    return {
        "repo": slug,
        "ok": True,
        "stars": int(data.get("stargazers_count") or 0),
        "spdx": spdx,
        "license_status": check_license_std0006(spdx),
        "description": str(data.get("description") or "")[:240],
        "url": f"https://github.com/{slug}",
    }


def _find_overlaps(text: str, existing_titles: list[str] | None) -> list[str]:
    if not existing_titles:
        return []
    text_tokens = set(re.findall(r"[a-z0-9_-]{4,}", text.lower()))
    matches: list[str] = []
    for title in existing_titles:
        title_tokens = set(re.findall(r"[a-z0-9_-]{4,}", title.lower()))
        if not title_tokens:
            continue
        shared = text_tokens & title_tokens
        if len(shared) >= 2 or (len(title_tokens) == 1 and shared):
            matches.append(title)
    return matches[:5]


def score_and_classify(
    *,
    url: str,
    text: str,
    author: str = "",
    handle: str = "",
    urls: list[str] | None = None,
    github_repos: list[dict[str, Any]] | None = None,
    existing_titles: list[str] | None = None,
    preferences: dict[str, Any] | None = None,
    source: str = "x_radar",
) -> dict[str, Any]:
    """Sanitize, score, and classify an X post into ``signal``, ``overlap``, or ``noise``."""
    san = sanitize_tool_output(text, source=source)
    clean_text = san["text"]
    lower = clean_text.lower()
    reasons: list[str] = []

    prefs = preferences or {}
    boost_terms = [str(t).lower() for t in prefs.get("boost_terms", []) if t]
    suppress_terms = [str(t).lower() for t in prefs.get("suppress_terms", []) if t]

    repo_slugs = extract_github_repos(clean_text, urls)
    repo_meta = list(github_repos or [])
    if not repo_meta and repo_slugs:
        repo_meta = [{"repo": slug, "license_status": "unknown", "url": f"https://github.com/{slug}"} for slug in repo_slugs]

    # License summary across linked repos.
    statuses = [r.get("license_status", "unknown") for r in repo_meta]
    if "blocked" in statuses:
        license_status = "blocked"
        reasons.append("std0006_blocked_license")
    elif "allowed" in statuses:
        license_status = "allowed"
        reasons.append("std0006_allowed_license")
    else:
        license_status = "unknown"

    # Base score in [0, 100].
    score = 40
    if repo_meta:
        score += 20
        reasons.append("has_github_repo")

    kw_hits = sorted(kw for kw in _SIGNAL_KEYWORDS if kw in lower)
    if kw_hits:
        score += min(25, len(kw_hits) * 6)
        reasons.append(f"signal_keywords:{','.join(kw_hits[:4])}")

    for term in boost_terms:
        if term in lower:
            score += 12
            reasons.append(f"pref_boost:{term}")

    noise_hit = False
    for label, pattern in _NOISE_PATTERNS:
        if pattern.search(clean_text):
            score -= 35
            noise_hit = True
            reasons.append(f"noise_pattern:{label}")

    for raw_term in suppress_terms:
        term = raw_term.strip().lower()
        if term.startswith("x-radar dismissed:"):
            term = term[len("x-radar dismissed:"):].strip()
        if term and term in lower:
            score -= 25
            noise_hit = True
            reasons.append(f"pref_suppress:{term}")

    if san["stripped_directives"] > 0:
        score -= 15
        reasons.append("prompt_injection_stripped")

    score = max(0, min(100, score))

    # Overlap check against Hub-Brain titles.
    overlaps = _find_overlaps(clean_text, existing_titles)
    if overlaps:
        bucket = "overlap"
        reasons.append("hub_brain_overlap")
    elif noise_hit or license_status == "blocked" or score < 45:
        bucket = "noise"
    else:
        bucket = "signal"

    title_line = clean_text.splitlines()[0].strip() if clean_text else f"X post by @{handle or author or 'unknown'}"
    title = title_line[:96] + ("…" if len(title_line) > 96 else "")
    summary = clean_text[:280]

    parsed = parse_x_url(url)
    safe_author = sanitize_tool_output(author or handle or "unknown", source="x_radar_author", max_chars=120)["text"] or "unknown"
    safe_handle = sanitize_tool_output(handle, source="x_radar_handle", max_chars=80)["text"]
    raw_url = (parsed["url"] if parsed else url) or ""
    raw_url_s = raw_url.strip() if isinstance(raw_url, str) else ""
    safe_url = (
        raw_url_s
        if raw_url_s.lower().startswith(("http://", "https://")) and not any(c.isspace() for c in raw_url_s)
        else ""
    )
    safe_repos: list[dict[str, Any]] = []
    for rm in repo_meta:
        clean_rm = dict(rm)
        if isinstance(clean_rm.get("description"), str) and clean_rm["description"]:
            clean_rm["description"] = sanitize_tool_output(
                clean_rm["description"], source="x_radar_repo", max_chars=400
            )["text"]
        safe_repos.append(clean_rm)
    item_key = parsed["url"] if parsed else f"{safe_url}|{clean_text[:80]}"

    return {
        "item_id": _stable_item_id(item_key),
        "bucket": bucket,
        "score": score,
        "title": title,
        "summary": summary,
        "text": clean_text,
        "author": safe_author,
        "handle": safe_handle,
        "url": safe_url,
        "github_repos": safe_repos,
        "license_status": license_status,
        "overlap_matches": overlaps,
        "reasons": reasons,
        "sanitizer_audit": {
            "sanitized": san["sanitized"],
            "stripped_directives": san["stripped_directives"],
            "stripped_tags": san["stripped_tags"],
            "stripped_zero_width": san["stripped_zero_width"],
            "risk_score": san["risk_score"],
            "findings": san["findings"],
        },
        "action": None,
        "created_at": _utc_now_iso(),
    }


def export_notebook_markdown(card: dict[str, Any]) -> str:
    """Render an X Radar card as a clean Markdown note for agent-notebook."""
    lines = [
        f"# {card.get('title', 'X Signal Note')}",
        "",
        f"- **Source:** {card.get('url', '')}",
        f"- **Author:** @{card.get('handle') or card.get('author') or 'unknown'}",
        f"- **Bucket:** `{card.get('bucket', 'noise')}` (score: `{card.get('score', 0)}`)",
        f"- **STD-0006 License:** `{card.get('license_status', 'unknown')}`",
        "",
        "## Summary",
        "",
        str(card.get("summary") or card.get("text") or "").strip(),
    ]
    repos = card.get("github_repos") or []
    if repos:
        lines.extend(["", "## Linked Repositories", ""])
        for repo in repos:
            slug = repo.get("repo", "")
            lic = repo.get("license_status", "unknown")
            stars = repo.get("stars")
            star_part = f" — {stars} stars" if isinstance(stars, int) else ""
            lines.append(f"- `{slug}` (`{lic}`){star_part}")
    overlaps = card.get("overlap_matches") or []
    if overlaps:
        lines.extend(["", "## Existing Overlap", ""])
        for match in overlaps:
            lines.append(f"- {match}")
    return "\n".join(lines).strip() + "\n"


class XRadarStore:
    """Lightweight SQLite store for X Signal Radar cards and actions."""

    def __init__(self, db_path: str | Path = ":memory:") -> None:
        self._db_path = str(db_path)
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        self._conn.execute(
            """
            CREATE TABLE IF NOT EXISTS x_radar_items (
                item_id TEXT PRIMARY KEY,
                bucket TEXT NOT NULL,
                score INTEGER NOT NULL,
                url TEXT NOT NULL,
                action TEXT,
                payload_json TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()

    def upsert_item(self, card: dict[str, Any]) -> dict[str, Any]:
        self._conn.execute(
            """
            INSERT INTO x_radar_items (item_id, bucket, score, url, action, payload_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(item_id) DO UPDATE SET
                bucket = CASE
                    WHEN x_radar_items.action = 'dismiss_noise' THEN 'noise'
                    ELSE excluded.bucket
                END,
                score = excluded.score,
                url = excluded.url,
                action = COALESCE(excluded.action, x_radar_items.action),
                payload_json = excluded.payload_json
            """,
            (
                card["item_id"],
                card["bucket"],
                int(card["score"]),
                card.get("url", ""),
                card.get("action"),
                json.dumps(card),
                card.get("created_at", _utc_now_iso()),
            ),
        )
        self._conn.commit()
        return self.get_item(card["item_id"]) or dict(card)

    def get_item(self, item_id: str) -> dict[str, Any] | None:
        row = self._conn.execute(
            "SELECT payload_json, action, bucket FROM x_radar_items WHERE item_id = ?",
            (item_id,),
        ).fetchone()
        if not row:
            return None
        data = json.loads(row["payload_json"])
        data["action"] = row["action"]
        data["bucket"] = row["bucket"]
        return data

    def list_items(self, *, bucket: str = "all", limit: int = 50) -> list[dict[str, Any]]:
        safe_limit = max(1, min(200, int(limit)))
        if bucket in _VALID_BUCKETS:
            rows = self._conn.execute(
                "SELECT payload_json, action, bucket FROM x_radar_items "
                "WHERE bucket = ? ORDER BY score DESC, created_at DESC LIMIT ?",
                (bucket, safe_limit),
            ).fetchall()
        else:
            rows = self._conn.execute(
                "SELECT payload_json, action, bucket FROM x_radar_items "
                "ORDER BY score DESC, created_at DESC LIMIT ?",
                (safe_limit,),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for row in rows:
            data = json.loads(row["payload_json"])
            data["action"] = row["action"]
            data["bucket"] = row["bucket"]
            out.append(data)
        return out

    def record_action(self, item_id: str, action: str) -> dict[str, Any] | None:
        if action not in _VALID_ACTIONS:
            raise ValueError(f"unsupported action: {action}")
        item = self.get_item(item_id)
        if not item:
            return None
        if action == "export_markdown":
            item["markdown"] = export_notebook_markdown(item)
            return item
        new_bucket = item["bucket"]
        if action == "promote_signal":
            new_bucket = "signal"
        elif action == "dismiss_noise":
            new_bucket = "noise"
        item["bucket"] = new_bucket
        item["action"] = action
        self._conn.execute(
            "UPDATE x_radar_items SET bucket = ?, action = ?, payload_json = ? WHERE item_id = ?",
            (new_bucket, action, json.dumps(item), item_id),
        )
        self._conn.commit()
        return item


def distill_x_item(
    raw: str | dict[str, Any],
    *,
    store: XRadarStore | None = None,
    existing_titles: list[str] | None = None,
    preferences: dict[str, Any] | None = None,
    fetch_remote: bool = False,
    fetcher: Callable[[str, float], dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Distill a single X URL or bookmark dict into a sanitized 3-bucket card."""
    if isinstance(raw, str):
        parsed = parse_x_url(raw)
        url = parsed["url"] if parsed else raw.strip()
        handle = parsed["handle"] if parsed else ""
        author = handle
        text = ""
        urls: list[str] = []
        if fetch_remote and parsed:
            fetched = fetch_public_x_post(url, fetcher=fetcher)
            if fetched.get("ok"):
                text = fetched.get("text", "")
                author = fetched.get("author", author)
                handle = fetched.get("handle", handle)
                urls = list(fetched.get("urls") or [])
    else:
        url = str(raw.get("url") or "")
        parsed = parse_x_url(url)
        handle = str(raw.get("handle") or (parsed["handle"] if parsed else ""))
        author = str(raw.get("author") or handle)
        text = str(raw.get("text") or raw.get("full_text") or "")
        urls = [str(u) for u in (raw.get("urls") or [])]

    repo_slugs = extract_github_repos(text, urls)
    repo_meta: list[dict[str, Any]] = []
    if fetch_remote and repo_slugs:
        for slug in repo_slugs[:3]:
            repo_meta.append(fetch_github_repo_meta(slug, fetcher=fetcher))

    card = score_and_classify(
        url=url,
        text=text,
        author=author,
        handle=handle,
        urls=urls,
        github_repos=repo_meta or None,
        existing_titles=existing_titles,
        preferences=preferences,
    )
    if store is not None:
        card = store.upsert_item(card)
    return card
