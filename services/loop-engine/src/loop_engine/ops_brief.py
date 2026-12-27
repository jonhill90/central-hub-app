"""Blunt ops-brief MVP: portable SQLite FTS5 + edge store, ops brief, quarantine digest, and dispatch gate.

Spec: SPEC-0100
ADR: D-0024 (proposed)
Standard library only (`sqlite3`, `json`, `os`, `re`, `pathlib`, `uuid`, `datetime`).
Optional strict-FOSS memory provider hooks (pgvector / Qdrant) degrade cleanly when env vars are unset.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import uuid
from pathlib import Path
from typing import Any

CONTRACT_LABEL = "Result | Proof | Decision Needed"
MAX_DIGEST_CANDIDATES = 4  # strictly < 5 per owner digest rule

MEASURABLE_DISPATCH_ACTIONS = frozenset({"health", "pending_asks", "quarantine_count"})
UNWIRED_DISPATCH_ACTIONS = frozenset({"open_prs", "ci_latency"})
REVERSIBLE_DISPATCH_ACTIONS = MEASURABLE_DISPATCH_ACTIONS | UNWIRED_DISPATCH_ACTIONS
APPROVAL_REQUIRED_ACTIONS = frozenset({"money", "outbound", "destructive", "access"})

_CANDIDATE_ID_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}")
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


class OpsBriefError(Exception):
    """Base error for ops-brief."""


class OpsBriefInvalidError(OpsBriefError):
    """Caller sent invalid input (maps to HTTP 400)."""


class OpsBriefForbiddenError(OpsBriefError):
    """Caller is not allowed to perform this action (maps to HTTP 403)."""


class OpsBriefNotFoundError(OpsBriefError):
    """Target record does not exist (maps to HTTP 404)."""


class OpsBriefConflictError(OpsBriefError):
    """Operation conflicts with existing state (maps to HTTP 409)."""


def default_db_path() -> str:
    env_path = os.environ.get("OPS_BRIEF_DB_PATH", "").strip()
    if env_path:
        return env_path
    state_home = os.environ.get("XDG_STATE_HOME", "").strip()
    base = Path(state_home) if state_home else Path.home() / ".local" / "state"
    return str(base / "central-hub" / "ops_brief.db")


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _check_utf8(value: str, field: str) -> str:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise OpsBriefInvalidError(f"{field} contains invalid UTF-8 / lone surrogate") from exc
    return value


def _normalize_actor(actor: str) -> str:
    """Compare actors without case or surface prefix (e.g. mcp:alice == web:alice)."""
    clean = actor.strip().lower()
    if ":" in clean:
        clean = clean.split(":", 1)[1]
    return clean


def _escape_fts5_query(query: str) -> str:
    """Quote every whitespace-delimited token so FTS5 operators/punctuation/NUL bytes never throw OperationalError."""
    cleaned = query.replace("\x00", " ")
    tokens = [w for w in cleaned.split() if w]
    return " ".join('"' + w.replace('"', '""') + '"' for w in tokens)


def enrichment_hook_status() -> dict[str, Any]:
    """Optional strict-FOSS memory provider enrichment hook status (pgvector/qdrant); sqlite-fts5 is built in."""
    pgvector = os.environ.get("OPS_BRIEF_PGVECTOR_URL", "").strip()
    qdrant = os.environ.get("OPS_BRIEF_QDRANT_URL", "").strip()
    if pgvector:
        return {"configured": True, "provider": "pgvector", "status": "hook_available"}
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


class OpsBriefStore:
    """Portable SQLite FTS5 + edge graph store for ops-brief."""

    def __init__(self, db_path: str | None = None) -> None:
        self.db_path = db_path or default_db_path()
        parent = Path(self.db_path).expanduser().resolve().parent
        existed = parent.exists()
        parent.mkdir(parents=True, exist_ok=True)
        if not existed:
            try:
                os.chmod(parent, 0o700)
            except OSError:
                pass
        self._conn = sqlite3.connect(self.db_path, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        try:
            os.chmod(self.db_path, 0o600)
        except OSError:
            pass
        self._init_schema()

    def close(self) -> None:
        self._conn.close()

    def _init_schema(self) -> None:
        cur = self._conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS ops_brief_nodes (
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
            CREATE VIRTUAL TABLE IF NOT EXISTS ops_brief_memory_fts USING fts5(
                node_id UNINDEXED,
                title,
                body,
                tokenize='porter'
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS ops_brief_edges (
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
            CREATE TABLE IF NOT EXISTS ops_brief_candidates (
                candidate_id TEXT PRIMARY KEY,
                summary TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'quarantine',
                evidence_json TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'pending_owner_confirm',
                proposed_by TEXT NOT NULL DEFAULT 'api',
                created_at TEXT NOT NULL,
                decided_at TEXT,
                decided_by TEXT,
                decision_note TEXT
            )
            """
        )
        # Clean migration for existing DBs created before proposed_by existed.
        cols = {r["name"] for r in cur.execute("PRAGMA table_info(ops_brief_candidates)").fetchall()}
        if "proposed_by" not in cols:
            cur.execute("ALTER TABLE ops_brief_candidates ADD COLUMN proposed_by TEXT NOT NULL DEFAULT 'api'")

    # --- Memory FTS5 & edge graph -----------------------------------------------------------------------------

    def add_memory(
        self,
        node_id: str,
        node_type: str,
        title: str,
        body: str,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        node_id = _check_utf8(node_id.strip(), "node_id")
        clean_title = _check_utf8(title.strip(), "title")
        clean_body = _check_utf8(body.strip(), "body")
        if not node_id or not clean_title:
            raise OpsBriefInvalidError("node_id and title are required")
        created_at = _now_iso()
        meta_json = json.dumps(metadata or {}, sort_keys=True)
        self._conn.execute("BEGIN IMMEDIATE")
        try:
            self._conn.execute(
                """
                INSERT OR REPLACE INTO ops_brief_nodes (node_id, node_type, title, body, metadata_json, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (node_id, node_type.strip() or "note", clean_title, clean_body, meta_json, created_at),
            )
            self._conn.execute("DELETE FROM ops_brief_memory_fts WHERE node_id = ?", (node_id,))
            self._conn.execute(
                "INSERT INTO ops_brief_memory_fts (node_id, title, body) VALUES (?, ?, ?)",
                (node_id, clean_title, clean_body),
            )
            self._conn.execute("COMMIT")
        except BaseException:
            self._conn.execute("ROLLBACK")
            raise
        return {"node_id": node_id, "node_type": node_type, "title": clean_title, "created_at": created_at}

    def search_memory(self, query: str, limit: int = 10) -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return []
        fts_query = _escape_fts5_query(_check_utf8(q, "query"))
        if not fts_query:
            return []
        bounded = max(1, min(int(limit), 50))
        cur = self._conn.execute(
            """
            SELECT n.node_id, n.node_type, n.title, n.body, n.metadata_json, n.created_at,
                   bm25(ops_brief_memory_fts) AS rank
            FROM ops_brief_memory_fts f
            JOIN ops_brief_nodes n ON n.node_id = f.node_id
            WHERE ops_brief_memory_fts MATCH ?
            ORDER BY rank
            LIMIT ?
            """,
            (fts_query, bounded),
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
            raise OpsBriefInvalidError("src_id, dst_id, and relation are required")
        edge_id = f"edge-{uuid.uuid4().hex[:12]}"
        created_at = _now_iso()
        self._conn.execute(
            """
            INSERT INTO ops_brief_edges (edge_id, src_id, dst_id, relation, weight, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (edge_id, src_id.strip(), dst_id.strip(), relation.strip(), float(weight), created_at),
        )
        return {"edge_id": edge_id, "src_id": src_id, "dst_id": dst_id, "relation": relation, "weight": float(weight)}

    def neighbors(self, node_id: str) -> list[dict[str, Any]]:
        cur = self._conn.execute(
            """
            SELECT edge_id, src_id, dst_id, relation, weight, created_at
            FROM ops_brief_edges
            WHERE src_id = ? OR dst_id = ?
            ORDER BY created_at ASC
            """,
            (node_id.strip(), node_id.strip()),
        )
        return [dict(r) for r in cur.fetchall()]

    # --- Quarantine candidate digest -------------------------------------------------------------------------

    def ingest_candidate(self, payload: dict[str, Any], *, actor: str = "api") -> dict[str, Any]:
        """Ingest an unverified_candidate into pending_owner_confirm. Never auto-promotes or overwrites."""
        raw_summary = payload.get("summary")
        if not isinstance(raw_summary, str):
            raise OpsBriefInvalidError("summary must be a non-empty string")
        summary = _check_utf8(raw_summary.strip(), "summary")
        if not summary:
            raise OpsBriefInvalidError("summary is required")

        raw_cid = payload.get("candidate_id")
        if raw_cid is None or (isinstance(raw_cid, str) and not raw_cid.strip()):
            candidate_id = f"cand-{uuid.uuid4().hex[:10]}"
        elif isinstance(raw_cid, str):
            candidate_id = raw_cid.strip()
            if not _CANDIDATE_ID_RE.fullmatch(candidate_id):
                raise OpsBriefInvalidError("candidate_id must match [A-Za-z0-9][A-Za-z0-9._-]{0,127}")
        else:
            raise OpsBriefInvalidError("candidate_id must be a string")

        source = _check_utf8(str(payload.get("source") or "quarantine").strip(), "source")
        raw_evidence = payload.get("evidence", [])
        if not isinstance(raw_evidence, list):
            raise OpsBriefInvalidError("evidence must be a list")
        evidence = [_check_utf8(str(e), "evidence") for e in raw_evidence]

        created_at = _now_iso()
        proposed_by = actor.strip() or "api"
        # Hard invariant: always INSERT (never overwrite) in pending_owner_confirm state.
        try:
            self._conn.execute(
                """
                INSERT INTO ops_brief_candidates
                    (candidate_id, summary, source, evidence_json, status, proposed_by, created_at,
                     decided_at, decided_by, decision_note)
                VALUES (?, ?, ?, ?, 'pending_owner_confirm', ?, ?, NULL, NULL, NULL)
                """,
                (candidate_id, summary, source, json.dumps(evidence), proposed_by, created_at),
            )
        except sqlite3.IntegrityError:
            raise OpsBriefConflictError(f"candidate already exists: {candidate_id}") from None

        candidate = {
            "candidate_id": candidate_id,
            "summary": summary,
            "source": source,
            "evidence": evidence,
            "status": "pending_owner_confirm",
            "proposed_by": proposed_by,
            "created_at": created_at,
        }
        return format_contract(
            result=f"Candidate {candidate_id} quarantined as pending_owner_confirm.",
            proof=[f"candidate_id={candidate_id}", "status=pending_owner_confirm", f"proposed_by={proposed_by}"],
            decision_needed=f"Review and approve or drop {candidate_id}.",
            candidate=candidate,
        )

    def list_candidates(self, limit: int = MAX_DIGEST_CANDIDATES) -> dict[str, Any]:
        """Return strictly < 5 (max 4) pending_owner_confirm candidates for the owner digest."""
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise OpsBriefInvalidError("limit must be an integer >= 1")
        capped = min(limit, MAX_DIGEST_CANDIDATES)
        cur = self._conn.execute(
            """
            SELECT candidate_id, summary, source, evidence_json, status, proposed_by, created_at
            FROM ops_brief_candidates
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
                "proposed_by": r["proposed_by"],
                "created_at": r["created_at"],
            }
            for r in cur.fetchall()
        ]
        total_pending = self._count_pending()
        decision = f"Approve or drop {len(rows)} pending candidate(s)." if rows else None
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
        if not cid or not _CANDIDATE_ID_RE.fullmatch(cid):
            raise OpsBriefInvalidError("candidate_id must match [A-Za-z0-9][A-Za-z0-9._-]{0,127}")
        dec = str(decision).strip().lower()
        if dec not in ("approve", "drop"):
            raise OpsBriefInvalidError("decision must be 'approve' or 'drop'")
        clean_note: str | None = None
        if note is not None:
            if not isinstance(note, str):
                raise OpsBriefInvalidError("note must be a string")
            clean_note = _check_utf8(note.strip(), "note") or None

        existing = self._conn.execute(
            "SELECT candidate_id, status, proposed_by FROM ops_brief_candidates WHERE candidate_id = ?",
            (cid,),
        ).fetchone()
        if existing is None:
            raise OpsBriefNotFoundError(f"candidate not found: {cid}")
        if existing["status"] != "pending_owner_confirm":
            raise OpsBriefConflictError(f"candidate already decided: {cid} ({existing['status']})")
        if dec == "approve" and _normalize_actor(actor) == _normalize_actor(str(existing["proposed_by"])):
            raise OpsBriefForbiddenError("self_approval_forbidden")

        new_status = "approved" if dec == "approve" else "dropped"
        decided_at = _now_iso()
        cur = self._conn.execute(
            """
            UPDATE ops_brief_candidates
            SET status = ?, decided_at = ?, decided_by = ?, decision_note = ?
            WHERE candidate_id = ? AND status = 'pending_owner_confirm'
            """,
            (new_status, decided_at, actor, clean_note, cid),
        )
        if cur.rowcount == 0:
            raise OpsBriefConflictError(f"candidate already decided: {cid}")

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
            "SELECT COUNT(*) AS c FROM ops_brief_candidates WHERE status = 'pending_owner_confirm'"
        ).fetchone()
        return int(row["c"]) if row else 0

    # --- Blunt ops brief & dispatch gate ---------------------------------------------------------------------

    def build_brief(self) -> dict[str, Any]:
        """Return blunt ops triage brief strictly under [Result | Proof | Decision Needed]."""
        quarantine_count = self._count_pending()
        node_row = self._conn.execute("SELECT COUNT(*) AS c FROM ops_brief_nodes").fetchone()
        edge_row = self._conn.execute("SELECT COUNT(*) AS c FROM ops_brief_edges").fetchone()
        nodes_count = int(node_row["c"]) if node_row else 0
        edges_count = int(edge_row["c"]) if edge_row else 0
        hook = enrichment_hook_status()

        brief = {
            "health": "ok",
            "open_prs": "unknown (not wired)",
            "ci_latency": "unknown (not wired)",
            "pending_asks": quarantine_count,
            "quarantine_count": quarantine_count,
        }
        decision = (
            f"Review {quarantine_count} pending quarantine candidate(s) via /api/v1/ops/candidates."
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
        """Execute measurable internal ops triage; mark unwired metrics honestly; block sensitive actions."""
        act = str(action).strip().lower()
        if not act:
            raise OpsBriefInvalidError("action is required")
        if act in APPROVAL_REQUIRED_ACTIONS:
            return format_contract(
                result=f"Blocked action '{act}': owner approval required.",
                proof=[f"action={act}", "status=approval_required", f"actor={actor}", "executed=false"],
                decision_needed=f"Explicit owner approval required to execute '{act}'.",
                action=act,
                status="approval_required",
                executed=False,
            )
        if act in UNWIRED_DISPATCH_ACTIONS:
            return format_contract(
                result=f"Action '{act}' is not wired to a live telemetry source.",
                proof=[f"action={act}", "status=not_wired", f"actor={actor}", "executed=false"],
                decision_needed=f"Wire a live source for '{act}' before relying on it.",
                action=act,
                status="not_wired",
                executed=False,
                data={act: "unknown (not wired)"},
            )
        if act not in MEASURABLE_DISPATCH_ACTIONS:
            raise OpsBriefInvalidError(f"unsupported action: {act}")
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
