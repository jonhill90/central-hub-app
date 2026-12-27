"""Event-driven Feature Intake store, validator, and classifier (W26-S1).

Pure Python stdlib + SQLite (WAL mode). Persists submitted intake items and emits an immediate
``intake_events`` row inside the same transaction so downstream harnesses consume events without
cron polling.

Classification runs locally in <5ms via deterministic keyword/route rules. When
``LOOP_ENGINE_SYSTEM1_URL`` is configured, an optional short-timeout (0.5s) HTTP call enriches the
classification and fails open cleanly to the deterministic local result on any error or timeout.
"""

from __future__ import annotations

import json
import os
import re
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SYSTEM1_URL_ENV = "LOOP_ENGINE_SYSTEM1_URL"
DEFAULT_SYSTEM1_TIMEOUT = 0.5
LIST_DEFAULT = 50
LIST_MAX = 200

TITLE_MAX = 200
PROMPT_MAX = 8000
REPO_MAX = 128
TAGS_MAX = 20
TAG_LEN_MAX = 48

ALLOWED_PRIORITIES = ("p0", "p1", "p2", "p3")
ALLOWED_STATUSES = ("new", "triaged", "queued", "dismissed", "promoted", "shipped")
_OPEN_STATUSES = frozenset({"new", "triaged", "queued"})
_SHIPPED_STATUSES = frozenset({"promoted", "shipped"})
_OWNER_GATED_TAGS = frozenset({"owner-gated", "needs-you", "needs_you"})
DEDUPE_JACCARD_THRESHOLD = 0.75
_TOKEN_RE = re.compile(r"\w+")
HARNESS_RE = re.compile(r"^[a-zA-Z0-9._-]{1,64}$")
SAFE_SLUG_RE = re.compile(r"^[a-z0-9_-]{1,32}$")
SYSTEM1_MAX_BYTES = 8192
CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")

_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("openai_key", re.compile(r"\bsk-[A-Za-z0-9_-]{12,}")),
    ("github_token", re.compile(r"\bghp_[A-Za-z0-9]{16,}")),
    ("github_pat", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{16,}")),
    ("aws_access_key", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("private_key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("slack_token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}")),
)

_CLASSIFIER_RULES: tuple[tuple[str, str, float, tuple[str, ...]], ...] = (
    ("security", "security-review", 0.9, ("security", "auth", "oauth", "rbac", "secret", "vuln", "cve", "token", "tls", "xss", "csrf", "ssrf")),
    ("infra", "infra", 0.85, ("terraform", "tofu", "ansible", "k8s", "kubernetes", "docker", "dns", "caddy", "nginx", "proxmox", "opnsense", "tailscale", "deploy", "ci")),
    ("mcp", "hub-mcp", 0.85, ("mcp", "hub-mcp", "tool_inventory", "json-rpc", "streamable-http", "capability")),
    ("ui", "web", 0.8, ("ui", "ux", "css", "react", "nextjs", "overlay", "dashboard", "frontend", "button", "modal", "page")),
    ("bugfix", "triage", 0.8, ("bug", "fix", "crash", "error", "broken", "regression", "panic", "exception", "500", "404", "timeout", "fail")),
    ("docs", "docs", 0.8, ("doc", "docs", "readme", "adr", "spec", "guide", "markdown", "runbook", "changelog")),
    ("feature", "loop-engine", 0.75, ("feature", "add", "implement", "support", "create", "build", "intake", "endpoint", "api", "workflow")),
)

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS intake_items (
    intake_id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    prompt TEXT NOT NULL,
    source_harness TEXT NOT NULL,
    target_repo TEXT,
    priority TEXT NOT NULL DEFAULT 'p2',
    tags_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'new',
    category TEXT NOT NULL,
    route TEXT NOT NULL,
    confidence REAL NOT NULL,
    classifier_mode TEXT NOT NULL,
    actor TEXT,
    hit_count INTEGER NOT NULL DEFAULT 1,
    normalized_text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS intake_events (
    event_id TEXT PRIMARY KEY,
    intake_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (intake_id) REFERENCES intake_items(intake_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_intake_items_status_created
    ON intake_items(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_intake_items_harness_created
    ON intake_items(source_harness, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_intake_events_intake
    ON intake_events(intake_id, created_at ASC);
"""


class IntakeInvalid(ValueError):
    """Raised when an intake payload or query fails validation. Never echoes secret values."""


@dataclass(frozen=True)
class ClassificationResult:
    """Result of classifying an intake item."""

    category: str
    route: str
    confidence: float
    classifier_mode: str


@dataclass(frozen=True)
class IntakeItem:
    """Persisted feature intake record."""

    intake_id: str
    title: str
    prompt: str
    source_harness: str
    target_repo: str | None
    priority: str
    tags: list[str]
    status: str
    category: str
    route: str
    confidence: float
    classifier_mode: str
    actor: str | None
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class IntakeEvent:
    """Immediate event emitted when an intake item is persisted."""

    event_id: str
    intake_id: str
    event_type: str
    payload: dict[str, Any]
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def normalize_text(text: str) -> str:
    """Lowercase and collapse non-alphanumeric characters to single spaces."""
    return " ".join(_TOKEN_RE.findall(text.lower()))


def tokenize_text(text: str) -> set[str]:
    """Return normalized token set for fast pure-stdlib Jaccard similarity."""
    tokens = _TOKEN_RE.findall(text.lower())
    filtered = {t for t in tokens if len(t) >= 2}
    return filtered if filtered else set(tokens)


def token_jaccard(a: set[str], b: set[str]) -> float:
    """Compute Jaccard similarity in [0.0, 1.0] between two token sets."""
    if not a or not b:
        return 0.0
    intersection = len(a & b)
    union = len(a | b)
    return intersection / union if union else 0.0


def compute_similarity(title_a: str, prompt_a: str, title_b: str, prompt_b: str) -> float:
    """Deterministic exact normalized (title+prompt) match + token-Jaccard similarity (<5ms)."""
    norm_a = normalize_text(f"{title_a} {prompt_a}")
    norm_b = normalize_text(f"{title_b} {prompt_b}")
    if not norm_a or not norm_b:
        return 0.0
    if norm_a == norm_b:
        return 1.0
    return token_jaccard(tokenize_text(norm_a), tokenize_text(norm_b))


def _elapsed_seconds(created_at: str) -> int:
    try:
        dt = datetime.fromisoformat(created_at.replace("Z", "+00:00"))
        return max(0, int((datetime.now(timezone.utc) - dt).total_seconds()))
    except ValueError:
        return 0


def contains_secret_literal(text: str) -> str | None:
    """Return the matched secret rule name if ``text`` looks like a credential, else ``None``."""
    for name, pattern in _SECRET_PATTERNS:
        if pattern.search(text):
            return name
    return None


def _reject_secrets(value: str, field_name: str) -> None:
    match = contains_secret_literal(value)
    if match is not None:
        raise IntakeInvalid(f"{field_name} rejected: contains secret-like literal ({match})")


def validate_intake_payload(payload: Any) -> dict[str, Any]:
    """Validate and normalize an incoming ``POST /api/v1/intake`` JSON object."""
    if not isinstance(payload, dict):
        raise IntakeInvalid("body must be a JSON object")

    allowed_keys = {"title", "prompt", "source_harness", "target_repo", "priority", "tags"}
    unknown = set(payload) - allowed_keys
    if unknown:
        raise IntakeInvalid("unknown fields are not allowed")

    title = payload.get("title")
    if not isinstance(title, str):
        raise IntakeInvalid("title must be a non-empty string")
    title = title.strip()
    if not title or len(title) > TITLE_MAX or "\x00" in title or CONTROL_RE.search(title):
        raise IntakeInvalid(f"title must be 1 to {TITLE_MAX} characters with no control characters")
    _reject_secrets(title, "title")

    prompt = payload.get("prompt")
    if not isinstance(prompt, str):
        raise IntakeInvalid("prompt must be a non-empty string")
    prompt = prompt.strip()
    if not prompt or len(prompt) > PROMPT_MAX or "\x00" in prompt:
        raise IntakeInvalid(f"prompt must be 1 to {PROMPT_MAX} characters with no NUL byte")
    _reject_secrets(prompt, "prompt")

    source_harness = payload.get("source_harness")
    if not isinstance(source_harness, str) or not HARNESS_RE.fullmatch(source_harness.strip()):
        raise IntakeInvalid("source_harness must match [a-zA-Z0-9._-]{1,64}")
    source_harness = source_harness.strip()
    _reject_secrets(source_harness, "source_harness")

    target_repo = payload.get("target_repo")
    if target_repo is not None:
        if not isinstance(target_repo, str):
            raise IntakeInvalid("target_repo must be a string or null")
        target_repo = target_repo.strip() or None
        if target_repo is not None:
            if len(target_repo) > REPO_MAX or "\x00" in target_repo or CONTROL_RE.search(target_repo):
                raise IntakeInvalid(f"target_repo must be at most {REPO_MAX} characters with no control characters")
            _reject_secrets(target_repo, "target_repo")

    priority = payload.get("priority", "p2")
    if not isinstance(priority, str) or priority.lower() not in ALLOWED_PRIORITIES:
        raise IntakeInvalid(f"priority must be one of {', '.join(ALLOWED_PRIORITIES)}")
    priority = priority.lower()

    raw_tags = payload.get("tags", [])
    if raw_tags is None:
        raw_tags = []
    if not isinstance(raw_tags, list) or len(raw_tags) > TAGS_MAX:
        raise IntakeInvalid(f"tags must be a list of at most {TAGS_MAX} strings")
    tags: list[str] = []
    for idx, tag in enumerate(raw_tags):
        if not isinstance(tag, str):
            raise IntakeInvalid(f"tags[{idx}] must be a string")
        cleaned = tag.strip()
        if not cleaned or len(cleaned) > TAG_LEN_MAX or "\x00" in cleaned or CONTROL_RE.search(cleaned):
            raise IntakeInvalid(f"tags[{idx}] must be 1 to {TAG_LEN_MAX} characters with no control characters")
        _reject_secrets(cleaned, f"tags[{idx}]")
        if cleaned not in tags:
            tags.append(cleaned)

    return {
        "title": title,
        "prompt": prompt,
        "source_harness": source_harness,
        "target_repo": target_repo,
        "priority": priority,
        "tags": tags,
    }


def classify_deterministic(title: str, prompt: str, tags: list[str] | None = None) -> ClassificationResult:
    """Fast (<5ms) deterministic keyword/route classifier with zero network I/O."""
    text = " ".join([title, prompt, *(tags or [])]).lower()

    best_category = "general"
    best_route = "triage"
    best_confidence = 0.5
    best_hits = 0

    for category, route, base_conf, keywords in _CLASSIFIER_RULES:
        hits = sum(1 for kw in keywords if re.search(rf"\b{re.escape(kw)}\b", text))
        if hits > best_hits:
            best_hits = hits
            best_category = category
            best_route = route
            best_confidence = round(min(0.99, base_conf + 0.03 * (hits - 1)), 2)

    return ClassificationResult(
        category=best_category,
        route=best_route,
        confidence=best_confidence,
        classifier_mode="deterministic",
    )


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Refuse HTTP redirects on System-1 calls to prevent SSRF redirect chains."""

    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        raise urllib.error.HTTPError(req.full_url, code, "redirects disabled", headers, fp)


def _is_valid_system1_url(url: str) -> bool:
    parsed = urllib.parse.urlsplit(url)
    return parsed.scheme in ("http", "https") and bool(parsed.netloc)


def classify_intake(
    title: str,
    prompt: str,
    tags: list[str] | None = None,
    *,
    system1_url: str | None = None,
    timeout: float = DEFAULT_SYSTEM1_TIMEOUT,
) -> ClassificationResult:
    """Classify an intake item via optional System-1 HTTP endpoint, failing open to deterministic local rules."""
    fallback = classify_deterministic(title, prompt, tags)
    try:
        endpoint = (system1_url if system1_url is not None else os.environ.get(SYSTEM1_URL_ENV, "")).strip()
        if not endpoint or not _is_valid_system1_url(endpoint):
            return fallback

        effective_timeout = max(0.05, min(float(timeout), DEFAULT_SYSTEM1_TIMEOUT))
        deadline = time.monotonic() + effective_timeout
        body = json.dumps({"title": title, "prompt": prompt, "tags": tags or []}).encode("utf-8")
        req = urllib.request.Request(
            endpoint,
            data=body,
            headers={"Content-Type": "application/json", "Accept": "application/json"},
            method="POST",
        )
        import threading

        opener = urllib.request.build_opener(_NoRedirectHandler)
        result_box: list[bytes] = []

        def _fetch() -> None:
            try:
                with opener.open(req, timeout=effective_timeout) as resp:  # noqa: S310 - env-configured URL validated above
                    if 200 <= resp.status < 300:
                        result_box.append(resp.read(SYSTEM1_MAX_BYTES))
            except Exception:
                return

        worker = threading.Thread(target=_fetch, daemon=True)
        worker.start()
        worker.join(timeout=max(0.0, deadline - time.monotonic()))
        if worker.is_alive() or not result_box or time.monotonic() > deadline:
            return fallback
        raw = result_box[0]
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            return fallback
        category = data.get("category")
        route = data.get("route")
        confidence = data.get("confidence")
        if (
            isinstance(category, str)
            and SAFE_SLUG_RE.fullmatch(category.strip())
            and contains_secret_literal(category) is None
            and isinstance(route, str)
            and SAFE_SLUG_RE.fullmatch(route.strip())
            and contains_secret_literal(route) is None
            and isinstance(confidence, (int, float))
            and not isinstance(confidence, bool)
            and 0.0 <= float(confidence) <= 1.0
        ):
            return ClassificationResult(
                category=category.strip(),
                route=route.strip(),
                confidence=round(float(confidence), 3),
                classifier_mode="system1",
            )
    except Exception:  # noqa: BLE001 - fail open cleanly to deterministic local classifier
        return fallback
    return fallback


class IntakeStore:
    """SQLite-backed store for event-driven feature intake items and immediate events."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = str(db_path)
        self._conn = sqlite3.connect(self.db_path, timeout=30.0, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA busy_timeout=30000")
        for attempt in range(5):
            try:
                self._conn.execute("PRAGMA journal_mode=WAL")
                break
            except sqlite3.OperationalError as exc:
                if "locked" not in str(exc).lower() or attempt == 4:
                    raise
                time.sleep(0.05 * (attempt + 1))
        self._conn.execute("PRAGMA foreign_keys=ON")
        self._conn.executescript(_SCHEMA_SQL)
        # Lightweight additive migration for pre-W27 SQLite files (safe under concurrency).
        for col_sql in (
            "ALTER TABLE intake_items ADD COLUMN hit_count INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE intake_items ADD COLUMN normalized_text TEXT NOT NULL DEFAULT ''",
        ):
            try:
                self._conn.execute(col_sql)
            except sqlite3.OperationalError as exc:
                if "duplicate column name" not in str(exc).lower():
                    raise
        self._conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_intake_items_norm_text ON intake_items(normalized_text)"
        )
        # Backfill normalized_text for legacy rows so exact match works outside the 500-row Jaccard window.
        missing = self._conn.execute(
            "SELECT intake_id, title, prompt FROM intake_items WHERE normalized_text = ''"
        ).fetchall()
        if missing:
            self._conn.executemany(
                "UPDATE intake_items SET normalized_text = ? WHERE intake_id = ?",
                [(normalize_text(f"{r['title']} {r['prompt']}"), r["intake_id"]) for r in missing],
            )

    def close(self) -> None:
        self._conn.close()

    def _find_duplicate(
        self,
        title: str,
        prompt: str,
        target_repo: str | None,
        norm_text: str,
    ) -> tuple[sqlite3.Row, float] | None:
        if target_repo is None:
            repo_clause = "target_repo IS NULL"
            repo_params: tuple[Any, ...] = ()
        else:
            repo_clause = "target_repo = ?"
            repo_params = (target_repo,)

        # 1. Exact normalized match across ALL rows (no 500-row cap). Guard against empty normalized text.
        if norm_text:
            exact_row = self._conn.execute(
                f"""
                SELECT intake_id, title, prompt, source_harness, target_repo, priority,
                       tags_json, status, category, route, confidence, classifier_mode,
                       actor, hit_count, created_at
                FROM intake_items
                WHERE status IN ('new', 'triaged', 'queued', 'promoted', 'shipped')
                  AND {repo_clause}
                  AND normalized_text = ?
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (*repo_params, norm_text),
            ).fetchone()
            if exact_row is not None:
                return exact_row, 1.0

        # 2. Fallback: token-Jaccard similarity over recent items scoped to same target_repo.
        rows = self._conn.execute(
            f"""
            SELECT intake_id, title, prompt, source_harness, target_repo, priority,
                   tags_json, status, category, route, confidence, classifier_mode,
                   actor, hit_count, created_at
            FROM intake_items
            WHERE status IN ('new', 'triaged', 'queued', 'promoted', 'shipped')
              AND {repo_clause}
            ORDER BY created_at DESC
            LIMIT 500
            """,
            repo_params,
        ).fetchall()
        best_row: sqlite3.Row | None = None
        best_score = 0.0
        for row in rows:
            score = compute_similarity(title, prompt, row["title"], row["prompt"])
            if score >= DEDUPE_JACCARD_THRESHOLD and score > best_score:
                best_score = score
                best_row = row
                if score == 1.0:
                    break
        if best_row is None:
            return None
        return best_row, round(best_score, 4)

    def submit(
        self,
        payload: dict[str, Any],
        *,
        actor: str | None = None,
        system1_url: str | None = None,
        system1_timeout: float = DEFAULT_SYSTEM1_TIMEOUT,
    ) -> dict[str, Any]:
        """Validate, auto-dedupe, classify, persist one intake item, and emit its immediate event."""
        clean = validate_intake_payload(payload)
        if actor is not None:
            _reject_secrets(actor, "actor")
        now = _utc_now()
        norm_text = normalize_text(f"{clean['title']} {clean['prompt']}")

        # Classify outside the write transaction to avoid holding SQLite lock during optional System-1 HTTP call.
        classification = classify_intake(
            clean["title"],
            clean["prompt"],
            clean["tags"],
            system1_url=system1_url,
            timeout=system1_timeout,
        )

        self._conn.execute("BEGIN IMMEDIATE")
        try:
            dup = self._find_duplicate(clean["title"], clean["prompt"], clean["target_repo"], norm_text)
            if dup is not None:
                matched_row, sim_score = dup
                matched_id = matched_row["intake_id"]
                is_shipped = matched_row["status"] in _SHIPPED_STATUSES
                disposition = "dropped_already_shipped" if is_shipped else "merged_duplicate"
                self._conn.execute(
                    "UPDATE intake_items SET hit_count = hit_count + 1 WHERE intake_id = ?",
                    (matched_id,),
                )
                new_hit_count = int(
                    self._conn.execute(
                        "SELECT hit_count FROM intake_items WHERE intake_id = ?",
                        (matched_id,),
                    ).fetchone()["hit_count"]
                )
                event_id = f"ievt-{uuid.uuid4().hex[:16]}"
                event_payload = {
                    "intake_id": matched_id,
                    "disposition": disposition,
                    "matched_id": matched_id,
                    "similarity_score": sim_score,
                    "hit_count": new_hit_count,
                    "source_harness": clean["source_harness"],
                }
                event = IntakeEvent(
                    event_id=event_id,
                    intake_id=matched_id,
                    event_type=disposition,
                    payload=event_payload,
                    created_at=now,
                )
                self._conn.execute(
                    """
                    INSERT INTO intake_events (event_id, intake_id, event_type, payload_json, created_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (event.event_id, event.intake_id, event.event_type, json.dumps(event.payload), event.created_at),
                )
                self._conn.execute("COMMIT")
                matched_item = {
                    "intake_id": matched_id,
                    "title": matched_row["title"],
                    "prompt": matched_row["prompt"],
                    "source_harness": matched_row["source_harness"],
                    "target_repo": matched_row["target_repo"],
                    "priority": matched_row["priority"],
                    "tags": json.loads(matched_row["tags_json"]),
                    "status": matched_row["status"],
                    "category": matched_row["category"],
                    "route": matched_row["route"],
                    "confidence": matched_row["confidence"],
                    "classifier_mode": matched_row["classifier_mode"],
                    "actor": matched_row["actor"],
                    "hit_count": new_hit_count,
                    "created_at": matched_row["created_at"],
                }
                return {
                    "item": matched_item,
                    "event": event.to_dict(),
                    "disposition": disposition,
                    "matched_id": matched_id,
                    "similarity_score": sim_score,
                    "hit_count": new_hit_count,
                }

            intake_id = f"intk-{uuid.uuid4().hex[:16]}"
            event_id = f"ievt-{uuid.uuid4().hex[:16]}"
            item = IntakeItem(
                intake_id=intake_id,
                title=clean["title"],
                prompt=clean["prompt"],
                source_harness=clean["source_harness"],
                target_repo=clean["target_repo"],
                priority=clean["priority"],
                tags=clean["tags"],
                status="new",
                category=classification.category,
                route=classification.route,
                confidence=classification.confidence,
                classifier_mode=classification.classifier_mode,
                actor=actor,
                created_at=now,
            )
            event_payload = {
                "intake_id": intake_id,
                "source_harness": item.source_harness,
                "priority": item.priority,
                "category": item.category,
                "route": item.route,
                "classifier_mode": item.classifier_mode,
                "disposition": "queued",
            }
            event = IntakeEvent(
                event_id=event_id,
                intake_id=intake_id,
                event_type="submitted",
                payload=event_payload,
                created_at=now,
            )
            self._conn.execute(
                """
                INSERT INTO intake_items (
                    intake_id, title, prompt, source_harness, target_repo, priority,
                    tags_json, status, category, route, confidence, classifier_mode,
                    actor, hit_count, normalized_text, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
                """,
                (
                    item.intake_id,
                    item.title,
                    item.prompt,
                    item.source_harness,
                    item.target_repo,
                    item.priority,
                    json.dumps(item.tags),
                    item.status,
                    item.category,
                    item.route,
                    item.confidence,
                    item.classifier_mode,
                    item.actor,
                    norm_text,
                    item.created_at,
                ),
            )
            self._conn.execute(
                """
                INSERT INTO intake_events (event_id, intake_id, event_type, payload_json, created_at)
                VALUES (?, ?, ?, ?, ?)
                """,
                (event.event_id, event.intake_id, event.event_type, json.dumps(event.payload), event.created_at),
            )
            self._conn.execute("COMMIT")
        except Exception:
            self._conn.execute("ROLLBACK")
            raise
        item_dict = item.to_dict()
        item_dict["hit_count"] = 1
        return {
            "item": item_dict,
            "event": event.to_dict(),
            "disposition": "queued",
            "matched_id": None,
            "similarity_score": 0.0,
            "hit_count": 1,
        }

    def speedrun_summary(self) -> dict[str, Any]:
        """Return strictly 3 minimal sections for the ADHD Speedrun Cockpit."""
        active_rows = self._conn.execute(
            """
            SELECT intake_id, title, status, tags_json, hit_count, created_at
            FROM intake_items
            WHERE status IN ('new', 'triaged', 'queued')
            ORDER BY created_at DESC
            """
        ).fetchall()

        active_splits: list[dict[str, Any]] = []
        needs_you: list[dict[str, Any]] = []
        for row in active_rows:
            tags = {str(t).lower() for t in json.loads(row["tags_json"])}
            entry = {
                "id": row["intake_id"],
                "title": row["title"],
                "status": row["status"],
                "elapsed_seconds": _elapsed_seconds(row["created_at"]),
                "hit_count": int(row["hit_count"] or 1),
                "created_at": row["created_at"],
            }
            if len(active_splits) < 5:
                active_splits.append(entry)
            if tags & _OWNER_GATED_TAGS:
                needs_you.append(entry)

        event_counts = dict(
            self._conn.execute(
                """
                SELECT event_type, COUNT(*)
                FROM intake_events
                WHERE event_type IN ('submitted', 'merged_duplicate', 'dropped_already_shipped')
                GROUP BY event_type
                """
            ).fetchall()
        )
        return {
            "active_splits": active_splits,
            "needs_you": needs_you,
            "dedupe_stats": {
                "queued": int(event_counts.get("submitted", 0)),
                "merged": int(event_counts.get("merged_duplicate", 0)),
                "dropped": int(event_counts.get("dropped_already_shipped", 0)),
            },
        }

    def list_items(
        self,
        *,
        status: str | None = None,
        source_harness: str | None = None,
        limit: int = LIST_DEFAULT,
    ) -> dict[str, Any]:
        """List intake items newest first with optional ``status``, ``source_harness``, and ``limit`` filters."""
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIST_MAX:
            raise IntakeInvalid(f"limit must be an integer from 1 to {LIST_MAX}")
        if status is not None and status not in ALLOWED_STATUSES:
            raise IntakeInvalid(f"status must be one of {', '.join(ALLOWED_STATUSES)}")
        if source_harness is not None and not HARNESS_RE.fullmatch(source_harness):
            raise IntakeInvalid("source_harness must match [a-zA-Z0-9._-]{1,64}")

        clauses: list[str] = []
        params: list[Any] = []
        if status is not None:
            clauses.append("status = ?")
            params.append(status)
        if source_harness is not None:
            clauses.append("source_harness = ?")
            params.append(source_harness)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(limit)

        rows = self._conn.execute(
            f"""
            SELECT intake_id, title, prompt, source_harness, target_repo, priority,
                   tags_json, status, category, route, confidence, classifier_mode, actor, created_at
            FROM intake_items
            {where}
            ORDER BY created_at DESC
            LIMIT ?
            """,
            params,
        ).fetchall()
        items = [
            {
                "intake_id": row["intake_id"],
                "title": row["title"],
                "prompt": row["prompt"],
                "source_harness": row["source_harness"],
                "target_repo": row["target_repo"],
                "priority": row["priority"],
                "tags": json.loads(row["tags_json"]),
                "status": row["status"],
                "category": row["category"],
                "route": row["route"],
                "confidence": row["confidence"],
                "classifier_mode": row["classifier_mode"],
                "actor": row["actor"],
                "created_at": row["created_at"],
            }
            for row in rows
        ]
        return {
            "items": items,
            "count": len(items),
            "limit": limit,
            "filters": {"status": status, "source_harness": source_harness},
        }

    def list_events(self, intake_id: str | None = None, *, limit: int = LIST_DEFAULT) -> list[dict[str, Any]]:
        """List emitted intake events (all or for one ``intake_id``)."""
        if intake_id is not None:
            rows = self._conn.execute(
                """
                SELECT event_id, intake_id, event_type, payload_json, created_at
                FROM intake_events
                WHERE intake_id = ?
                ORDER BY created_at ASC
                LIMIT ?
                """,
                (intake_id, limit),
            ).fetchall()
        else:
            rows = self._conn.execute(
                """
                SELECT event_id, intake_id, event_type, payload_json, created_at
                FROM intake_events
                ORDER BY created_at DESC
                LIMIT ?
                """,
                (limit,),
            ).fetchall()
        return [
            {
                "event_id": row["event_id"],
                "intake_id": row["intake_id"],
                "event_type": row["event_type"],
                "payload": json.loads(row["payload_json"]),
                "created_at": row["created_at"],
            }
            for row in rows
        ]
