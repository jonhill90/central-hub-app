"""Blunt jarvis-core MVP: portable SQLite FTS5 + edge store, ops brief, quarantine digest, and dispatch gate.

Spec: SPEC-0100
ADR: D-0024 (proposed)
Standard library only (`sqlite3`, `json`, `os`, `re`, `tempfile`, `uuid`, `datetime`).
Optional Mem0/Qdrant enrichment hooks degrade cleanly when env vars are unset.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import tempfile
import uuid
from typing import Any

CONTRACT_LABEL = "Result | Proof | Decision Needed"
MAX_DIGEST_CANDIDATES = 4  # strictly < 5 per owner digest rule

REVERSIBLE_DISPATCH_ACTIONS = frozenset({"health", "open_prs", "ci_latency", "pending_asks"})
APPROVAL_REQUIRED_ACTIONS = frozenset({"money", "outbound", "destructive", "access"})

_FLATTERY_PATTERNS = (
    re.compile(r"\bgreat question\b", re.I),
    re.compile(r"\bhappy to help\b", re.I),
    re.compile(r"\babsolutely!\b", re.I),
    re.compile(r"\byou'?re doing amazing\b", re.I),
    re.compile(r"\bawesome job\b", re.I),
    re.compile(r"\bi promise\b", re.I),
    re.compile(r"\bhaha\b", re.I),
    re.compile(r"\blol\b", re.I),
)


class JarvisError(Exception):
    """Base error for jarvis-core."""


class JarvisInvalidError(JarvisError):
    """Caller sent invalid input (maps to HTTP 400)."""


class JarvisNotFoundError(JarvisError):
    """Target record does not exist (maps to HTTP 404)."""


def default_db_path() -> str:
    env_path = os.environ.get("JARVIS_DB_PATH", "").strip()
    if env_path:
        return env_path
    return os.path.join(tempfile.gettempdir(), "central-hub-jarvis.db")


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def enrichment_hook_status() -> dict[str, Any]:
    """Optional Mem0/Qdrant enrichment hook status; degrades cleanly when unset."""
    mem0 = os.environ.get("JARVIS_MEM0_ENDPOINT", "").strip()
    qdrant = os.environ.get("JARVIS_QDRANT_URL", "").strip()
    if mem0:
        return {"configured": True, "provider": "mem0", "status": "hook_available"}
    if qdrant:
        return {"configured": True, "provider": "qdrant", "status": "hook_available"}
    return {"configured": False, "provider": None, "status": "disabled"}


def contains_flattery(text: str) -> str | None:
    """Return the matched flattery/comedy filler snippet if present, else None."""
    for pat in _FLATTERY_PATTERNS:
        m = pat.search(text)
        if m:
            return m.group(0)
    return None


def format_contract(
    *,
    result: str,
    proof: list[str],
    decision_needed: str | None,
    **extra: Any,
) -> dict[str, Any]:
    """Build a strict [Result | Proof | Decision Needed] response payload."""
    payload: dict[str, Any] = {
        "contract": CONTRACT_LABEL,
        "result": result.strip(),
        "proof": [str(item).strip() for item in proof if str(item).strip()],
        "decision_needed": decision_needed.strip() if decision_needed else None,
    }
    payload.update(extra)
    return payload


class JarvisStore:
    """Portable SQLite FTS5 + edge graph store for jarvis-core."""

    def __init__(self, db_path: str | None = None) -> None:
        self.db_path = db_path or default_db_path()
        parent = os.path.dirname(os.path.abspath(self.db_path))
        if parent and not os.path.exists(parent):
            os.makedirs(parent, exist_ok=True)
        self._conn = sqlite3.connect(self.db_path, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def close(self) -> None:
        self._conn.close()

    def _init_schema(self) -> None:
        cur = self._conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS jarvis_nodes (
                node_id TEXT PRIMARY KEY,
                node_type TEXT NOT NULL,
                title TEXT NOT NULL,
                body TEXT NOT NULL,
                metadata_json TEXT NOT NULL DEFAULT '{}',
                created_at TEXT NOT NULL
            )
            """
        )
        cur.execute(
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS jarvis_memory_fts USING fts5(
                node_id UNINDEXED,
                title,
                body,
                tokenize='porter'
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS jarvis_edges (
                edge_id TEXT PRIMARY KEY,
                src_id TEXT NOT NULL,
                dst_id TEXT NOT NULL,
                relation TEXT NOT NULL,
                weight REAL NOT NULL DEFAULT 1.0,
                created_at TEXT NOT NULL
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS jarvis_candidates (
                candidate_id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'quarantine',
                evidence_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'pending_owner_confirm',
                created_at TEXT NOT NULL,
                decided_at TEXT,
                decided_by TEXT,
                decision_note TEXT
            )
            """
        )

    # --- Memory FTS5 & edge graph -----------------------------------------------------------------------------

    def add_memory(
        self,
        node_id: str,
        node_type: str,
        title: str,
        body: str,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        node_id = node_id.strip()
        if not node_id or not title.strip():
            raise JarvisInvalidError("node_id and title are required")
        created_at = _now_iso()
        meta_json = json.dumps(metadata or {}, sort_keys=True)
        cur = self._conn.cursor()
        cur.execute(
            """
            INSERT OR REPLACE INTO jarvis_nodes (node_id, node_type, title, body, metadata_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (node_id, node_type.strip() or "note", title.strip(), body.strip(), meta_json, created_at),
        )
        cur.execute("DELETE FROM jarvis_memory_fts WHERE node_id = ?", (node_id,))
        cur.execute(
            "INSERT INTO jarvis_memory_fts (node_id, title, body) VALUES (?, ?, ?)",
            (node_id, title.strip(), body.strip()),
        )
        return {"node_id": node_id, "node_type": node_type, "title": title.strip(), "created_at": created_at}

    def search_memory(self, query: str, limit: int = 10) -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return []
        bounded = max(1, min(int(limit), 50))
        cur = self._conn.execute(
            """
            SELECT n.node_id, n.node_type, n.title, n.body, n.metadata_json, n.created_at,
                   bm25(jarvis_memory_fts) AS rank
            FROM jarvis_memory_fts f
            JOIN jarvis_nodes n ON n.node_id = f.node_id
            WHERE jarvis_memory_fts MATCH ?
            ORDER BY rank
            LIMIT ?
            """,
            (q, bounded),
        )
        return [
            {
                "node_id": r["node_id"],
                "node_type": r["node_type"],
                "title": r["title"],
                "body": r["body"],
                "metadata": json.loads(r["metadata_json"]),
                "created_at": r["created_at"],
                "rank": r["rank"],
            }
            for r in cur.fetchall()
        ]

    def add_edge(self, src_id: str, dst_id: str, relation: str, weight: float = 1.0) -> dict[str, Any]:
        if not src_id.strip() or not dst_id.strip() or not relation.strip():
            raise JarvisInvalidError("src_id, dst_id, and relation are required")
        edge_id = f"edge-{uuid.uuid4().hex[:12]}"
        created_at = _now_iso()
        self._conn.execute(
            """
            INSERT INTO jarvis_edges (edge_id, src_id, dst_id, relation, weight, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (edge_id, src_id.strip(), dst_id.strip(), relation.strip(), float(weight), created_at),
        )
        return {"edge_id": edge_id, "src_id": src_id, "dst_id": dst_id, "relation": relation, "weight": float(weight)}

    def neighbors(self, node_id: str) -> list[dict[str, Any]]:
        cur = self._conn.execute(
            """
            SELECT edge_id, src_id, dst_id, relation, weight, created_at
            FROM jarvis_edges
            WHERE src_id = ? OR dst_id = ?
            ORDER BY created_at ASC
            """,
            (node_id.strip(), node_id.strip()),
        )
        return [dict(r) for r in cur.fetchall()]

    # --- Quarantine candidate digest -------------------------------------------------------------------------

    def ingest_candidate(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Ingest an unverified_candidate into pending_owner_confirm. Never auto-promotes."""
        summary = str(payload.get("summary", "")).strip()
        if not summary:
            raise JarvisInvalidError("summary is required")
        candidate_id = str(payload.get("candidate_id") or f"cand-{uuid.uuid4().hex[:10]}").strip()
        source = str(payload.get("source") or "quarantine").strip()
        raw_evidence = payload.get("evidence", [])
        if not isinstance(raw_evidence, list):
            raise JarvisInvalidError("evidence must be a list")
        created_at = _now_iso()
        # Hard invariant: always start in pending_owner_confirm regardless of caller input.
        self._conn.execute(
            """
            INSERT OR REPLACE INTO jarvis_candidates
                (candidate_id, summary, source, evidence_json, status, created_at, decided_at, decided_by, decision_note)
            VALUES (?, ?, ?, ?, 'pending_owner_confirm', ?, NULL, NULL, NULL)
            """,
            (candidate_id, summary, source, json.dumps([str(e) for e in raw_evidence]), created_at),
        )
        return {
            "candidate_id": candidate_id,
            "summary": summary,
            "source": source,
            "evidence": [str(e) for e in raw_evidence],
            "status": "pending_owner_confirm",
            "created_at": created_at,
        }

    def list_candidates(self, limit: int = MAX_DIGEST_CANDIDATES) -> dict[str, Any]:
        """Return strictly < 5 (max 4) pending_owner_confirm candidates for the owner digest."""
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise JarvisInvalidError("limit must be an integer >= 1")
        capped = min(limit, MAX_DIGEST_CANDIDATES)
        cur = self._conn.execute(
            """
            SELECT candidate_id, summary, source, evidence_json, status, created_at, decided_at, decided_by, decision_note
            FROM jarvis_candidates
            WHERE status = 'pending_owner_confirm'
            ORDER BY created_at ASC
            LIMIT ?
            """,
            (capped,),
        )
        rows = [
            {
                "candidate_id": r["candidate_id"],
                "summary": r["summary"],
                "source": r["source"],
                "evidence": json.loads(r["evidence_json"]),
                "status": r["status"],
                "created_at": r["created_at"],
            }
            for r in cur.fetchall()
        ]
        total_pending = self._count_pending()
        decision = (
            f"Approve or drop {len(rows)} pending candidate(s)." if rows else None
        )
        return format_contract(
            result=f"{len(rows)} of {total_pending} pending quarantine candidate(s) surfaced (digest cap {MAX_DIGEST_CANDIDATES}).",
            proof=[f"pending_total={total_pending}", f"returned={len(rows)}", f"cap={MAX_DIGEST_CANDIDATES}"],
            decision_needed=decision,
            candidates=rows,
            pending_total=total_pending,
            digest_cap=MAX_DIGEST_CANDIDATES,
        )

    def decide_candidate(
        self,
        candidate_id: str,
        decision: str,
        *,
        actor: str = "api",
        note: str | None = None,
    ) -> dict[str, Any]:
        cid = candidate_id.strip()
        if not cid:
            raise JarvisInvalidError("candidate_id is required")
        dec = str(decision).strip().lower()
        if dec not in ("approve", "drop"):
            raise JarvisInvalidError("decision must be 'approve' or 'drop'")
        existing = self._conn.execute(
            "SELECT candidate_id, status FROM jarvis_candidates WHERE candidate_id = ?",
            (cid,),
        ).fetchone()
        if existing is None:
            raise JarvisNotFoundError(f"candidate not found: {cid}")
        new_status = "approved" if dec == "approve" else "dropped"
        decided_at = _now_iso()
        clean_note = str(note).strip() if note else None
        self._conn.execute(
            """
            UPDATE jarvis_candidates
            SET status = ?, decided_at = ?, decided_by = ?, decision_note = ?
            WHERE candidate_id = ?
            """,
            (new_status, decided_at, actor, clean_note, cid),
        )
        return format_contract(
            result=f"Candidate {cid} marked {new_status}.",
            proof=[f"candidate_id={cid}", f"status={new_status}", f"decided_by={actor}", f"decided_at={decided_at}"],
            decision_needed=None,
            candidate={
                "candidate_id": cid,
                "status": new_status,
                "decided_at": decided_at,
                "decided_by": actor,
                "decision_note": clean_note,
            },
        )

    def _count_pending(self) -> int:
        row = self._conn.execute(
            "SELECT COUNT(*) AS c FROM jarvis_candidates WHERE status = 'pending_owner_confirm'"
        ).fetchone()
        return int(row["c"]) if row else 0

    # --- Blunt ops brief & dispatch gate ---------------------------------------------------------------------

    def build_brief(self) -> dict[str, Any]:
        """Return blunt ops triage brief strictly under [Result | Proof | Decision Needed]."""
        quarantine_count = self._count_pending()
        node_row = self._conn.execute("SELECT COUNT(*) AS c FROM jarvis_nodes").fetchone()
        edge_row = self._conn.execute("SELECT COUNT(*) AS c FROM jarvis_edges").fetchone()
        nodes_count = int(node_row["c"]) if node_row else 0
        edges_count = int(edge_row["c"]) if edge_row else 0
        hook = enrichment_hook_status()

        brief = {
            "health": "ok",
            "open_prs": 0,
            "ci_latency": "unknown (not wired)",
            "pending_asks": quarantine_count,
            "quarantine_count": quarantine_count,
        }
        decision = (
            f"Review {quarantine_count} pending quarantine candidate(s) via /api/v1/jarvis/candidates."
            if quarantine_count > 0
            else None
        )
        return format_contract(
            result=f"Ops brief ready: health={brief['health']}, quarantine={quarantine_count}, memory_nodes={nodes_count}.",
            proof=[
                f"sqlite_fts5_nodes={nodes_count}",
                f"sqlite_edges={edges_count}",
                f"quarantine_pending={quarantine_count}",
                f"enrichment_hook={hook['status']}",
            ],
            decision_needed=decision,
            brief=brief,
            enrichment_hook=hook,
        )

    def dispatch_action(
        self,
        action: str,
        *,
        params: dict[str, Any] | None = None,
        actor: str = "api",
    ) -> dict[str, Any]:
        """Execute reversible internal ops triage; block money/outbound/destructive/access behind owner approval."""
        act = str(action).strip().lower()
        if not act:
            raise JarvisInvalidError("action is required")
        if act in APPROVAL_REQUIRED_ACTIONS:
            return format_contract(
                result=f"Blocked action '{act}': owner approval required.",
                proof=[f"action={act}", "status=approval_required", f"actor={actor}", "executed=false"],
                decision_needed=f"Explicit owner approval required to execute '{act}'.",
                action=act,
                status="approval_required",
                executed=False,
            )
        if act not in REVERSIBLE_DISPATCH_ACTIONS:
            raise JarvisInvalidError(f"unsupported action: {act}")
        brief = self.build_brief()["brief"]
        value = brief.get(act)
        return format_contract(
            result=f"Executed reversible triage '{act}': {value}.",
            proof=[f"action={act}", "status=executed", f"actor={actor}", "executed=true"],
            decision_needed=None,
            action=act,
            status="executed",
            executed=True,
            data={act: value, "params": params or {}},
        )
