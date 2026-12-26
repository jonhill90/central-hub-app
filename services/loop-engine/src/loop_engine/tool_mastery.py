"""Pure-stdlib Automated Tool Mastery Runner (4-stage pipeline + SQLite persistence).

Implements the structured mastery loop:
    ingest -> sandbox_probe -> distill_skill -> verdict_card

Each run persists a capability verdict card into SQLite and emits a clean
``<= 220``-line ``SKILL.md`` draft with valid YAML frontmatter (``name``, ``description``).
"""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

STAGES: tuple[str, ...] = ("ingest", "sandbox_probe", "distill_skill", "verdict_card")
VALID_VERDICTS: frozenset[str] = frozenset({"PASS", "FAIL", "CONDITIONAL", "PENDING"})
TOOL_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
MAX_SKILL_MD_LINES = 220
LIST_DEFAULT = 50
LIST_MAX = 200

_SECRET_LITERAL_RE = re.compile(
    r"(sk-[A-Za-z0-9_-]{12,}"
    r"|gh[pousr]_[A-Za-z0-9]{16,}"
    r"|github_pat_[A-Za-z0-9_]{16,}"
    r"|AKIA[0-9A-Z]{16}"
    r"|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)",
    re.I,
)

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS tool_mastery_cards (
    id TEXT PRIMARY KEY,
    tool_name TEXT NOT NULL,
    source_url TEXT,
    stages_json TEXT NOT NULL,
    verdict TEXT NOT NULL,
    skill_md_draft TEXT NOT NULL,
    config_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tool_mastery_tool_name ON tool_mastery_cards (tool_name);
CREATE INDEX IF NOT EXISTS idx_tool_mastery_created_at ON tool_mastery_cards (created_at DESC);
"""


class ToolMasteryInvalid(ValueError):
    """Raised when a tool mastery plan request fails validation."""


def _utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _reject_secret(value: str, field: str) -> None:
    if _SECRET_LITERAL_RE.search(value):
        raise ToolMasteryInvalid(f"{field} rejected: contains secret-like literal")


def _yaml_quote(value: str) -> str:
    cleaned = " ".join(value.replace("\r", " ").replace("\n", " ").split())
    escaped = cleaned.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def build_skill_md_draft(
    tool_name: str,
    description: str,
    capabilities: list[str] | None = None,
    source_url: str | None = None,
    verdict: str = "PASS",
) -> str:
    """Emit a clean SKILL.md draft with valid YAML frontmatter, capped at 220 lines."""
    caps = [c.strip() for c in (capabilities or []) if isinstance(c, str) and c.strip()]
    lines: list[str] = [
        "---",
        f"name: {tool_name.lower()}",
        f"description: {_yaml_quote(description)}",
        "---",
        "",
        f"# {tool_name}",
        "",
        f"Verdict: `{verdict}`",
        "",
        "## Overview",
        "",
        description.strip() or f"Skill draft for `{tool_name}`.",
    ]
    if source_url:
        lines.extend(["", f"Source: `{source_url}`"])
    lines.extend(["", "## Mastery Stages", ""])
    for idx, stage in enumerate(STAGES, start=1):
        lines.append(f"{idx}. `{stage}`")
    if caps:
        lines.extend(["", "## Capabilities", ""])
        for cap in caps[:40]:
            lines.append(f"- {cap}")
    lines.extend([
        "",
        "## Safety Notes",
        "",
        "- Never store or log secrets, tokens, or credentials in skill drafts.",
        "- Verify tool behavior in an isolated sandbox before enabling in production.",
    ])
    rendered = "\n".join(lines)
    rendered_lines = rendered.splitlines()
    if len(rendered_lines) > MAX_SKILL_MD_LINES:
        rendered_lines = rendered_lines[:MAX_SKILL_MD_LINES]
    return "\n".join(rendered_lines) + "\n"


def _compute_config_hash(
    tool_name: str,
    source_url: str | None,
    description: str,
    capabilities: list[str],
    verdict: str,
) -> str:
    payload = json.dumps(
        {
            "capabilities": capabilities,
            "description": description,
            "source_url": source_url,
            "stages": list(STAGES),
            "tool_name": tool_name,
            "verdict": verdict,
        },
        sort_keys=True,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


class ToolMasteryStore:
    """SQLite-backed store for 4-stage tool mastery verdict cards."""

    def __init__(self, db_path: str | Path) -> None:
        self.db_path = str(db_path)
        self._conn = sqlite3.connect(self.db_path)
        self._conn.row_factory = sqlite3.Row
        self._conn.executescript(_SCHEMA_SQL)
        self._conn.commit()

    def close(self) -> None:
        self._conn.close()

    def __enter__(self) -> ToolMasteryStore:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def plan(
        self,
        tool_name: str,
        *,
        source_url: str | None = None,
        description: str | None = None,
        capabilities: list[str] | None = None,
        verdict: str = "PENDING",
    ) -> dict[str, Any]:
        """Validate, build 4 stages + SKILL.md draft, persist verdict card, and return it."""
        if not isinstance(tool_name, str) or not TOOL_NAME_RE.fullmatch(tool_name.strip()):
            raise ToolMasteryInvalid("tool_name must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
        clean_name = tool_name.strip()
        _reject_secret(clean_name, "tool_name")

        clean_url: str | None = None
        if source_url is not None:
            if not isinstance(source_url, str) or len(source_url) > 512:
                raise ToolMasteryInvalid("source_url must be a string <= 512 characters")
            clean_url = source_url.strip() or None
            if clean_url:
                _reject_secret(clean_url, "source_url")

        if description is not None and not isinstance(description, str):
            raise ToolMasteryInvalid("description must be a string")
        clean_desc = (description or f"Automated mastery skill draft for {clean_name}.").strip()
        if len(clean_desc) > 1000:
            raise ToolMasteryInvalid("description must be <= 1000 characters")
        _reject_secret(clean_desc, "description")

        clean_caps: list[str] = []
        if capabilities is not None:
            if not isinstance(capabilities, list) or len(capabilities) > 50:
                raise ToolMasteryInvalid("capabilities must be a list of at most 50 strings")
            for idx, item in enumerate(capabilities):
                if not isinstance(item, str) or not item.strip() or len(item) > 200:
                    raise ToolMasteryInvalid(f"capabilities[{idx}] must be a non-empty string <= 200 chars")
                _reject_secret(item, f"capabilities[{idx}]")
                clean_caps.append(item.strip())

        if not isinstance(verdict, str):
            raise ToolMasteryInvalid("verdict must be a string")
        clean_verdict = verdict.strip().upper()
        if clean_verdict not in VALID_VERDICTS:
            raise ToolMasteryInvalid(f"verdict must be one of {sorted(VALID_VERDICTS)}")
        if clean_verdict == "PASS":
            raise ToolMasteryInvalid(
                "verdict='PASS' requires recorded stage evidence; use 'PENDING' until sandbox_probe completes"
            )

        stages = [
            {"stage": "ingest", "status": "planned", "summary": f"Ingest docs/schema for {clean_name}"},
            {"stage": "sandbox_probe", "status": "planned", "summary": f"Probe {clean_name} in isolated sandbox"},
            {"stage": "distill_skill", "status": "planned", "summary": f"Distill SKILL.md draft (<= {MAX_SKILL_MD_LINES} lines)"},
            {"stage": "verdict_card", "status": "planned", "summary": f"Record capability verdict ({clean_verdict})"},
        ]
        skill_md_draft = build_skill_md_draft(
            clean_name,
            clean_desc,
            capabilities=clean_caps,
            source_url=clean_url,
            verdict=clean_verdict,
        )
        config_hash = _compute_config_hash(clean_name, clean_url, clean_desc, clean_caps, clean_verdict)
        now = _utc_now()
        card_id = f"tmc-{uuid.uuid4().hex[:16]}"

        self._conn.execute(
            """
            INSERT INTO tool_mastery_cards
                (id, tool_name, source_url, stages_json, verdict, skill_md_draft, config_hash, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                card_id,
                clean_name,
                clean_url,
                json.dumps(stages, separators=(",", ":")),
                clean_verdict,
                skill_md_draft,
                config_hash,
                now,
                now,
            ),
        )
        self._conn.commit()
        return self._row_to_card(
            self._conn.execute("SELECT * FROM tool_mastery_cards WHERE id = ?", (card_id,)).fetchone()
        )

    def list_cards(
        self,
        *,
        tool_name: str | None = None,
        verdict: str | None = None,
        limit: int = LIST_DEFAULT,
    ) -> list[dict[str, Any]]:
        """List persisted mastery verdict cards, newest first."""
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= LIST_MAX:
            raise ToolMasteryInvalid(f"limit must be an integer from 1 to {LIST_MAX}")
        clauses: list[str] = []
        params: list[Any] = []
        if tool_name is not None:
            clauses.append("tool_name = ?")
            params.append(tool_name)
        if verdict is not None:
            v = verdict.strip().upper()
            if v not in VALID_VERDICTS:
                raise ToolMasteryInvalid(f"verdict must be one of {sorted(VALID_VERDICTS)}")
            clauses.append("verdict = ?")
            params.append(v)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        sql = f"SELECT * FROM tool_mastery_cards {where} ORDER BY created_at DESC, rowid DESC LIMIT ?"
        params.append(limit)
        rows = self._conn.execute(sql, params).fetchall()
        return [self._row_to_card(r) for r in rows]

    def get_card(self, card_id: str) -> dict[str, Any] | None:
        row = self._conn.execute("SELECT * FROM tool_mastery_cards WHERE id = ?", (card_id,)).fetchone()
        return self._row_to_card(row) if row is not None else None

    @staticmethod
    def _row_to_card(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "tool_name": row["tool_name"],
            "source_url": row["source_url"],
            "stages": json.loads(row["stages_json"]),
            "verdict": row["verdict"],
            "skill_md_draft": row["skill_md_draft"],
            "config_hash": row["config_hash"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
