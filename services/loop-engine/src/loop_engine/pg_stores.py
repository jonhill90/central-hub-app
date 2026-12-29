"""PostgreSQL 16 implementations and dual-backend factory for the 13 operational/telemetry stores.

When `--pg-dsn-env` (a libpq DSN without password) is configured, every store returned by
`resolve_store()` / `PgStoreFactory` persists directly to schema `loop.*` in PostgreSQL 16 with
ZERO `/tmp/*.sqlite` fallback. When `pg_dsn` is `None` (local `--db` development), the factory
returns the existing SQLite store classes cleanly.

All errors raised from database operations never echo the DSN or driver text.
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Mapping

from .agent_governance import (
    _clean_str as _gov_clean_str,
    _utc_now as _gov_utc_now,
    validate_agent_id as _gov_validate_agent_id,
    validate_anti_resume_payload as _gov_validate_anti_resume,
    validate_channel_bindings_payload as _gov_validate_channels,
    validate_peer_review_payload as _gov_validate_peer_review,
    validate_stop_state_payload as _gov_validate_stop_state,
)
from .box_score import (
    BoxScoreInvalid,
    MIN_SAMPLE_FOR_PCT,
    RunReceipt,
    _compute_pct,
    validate_receipt_payload,
)
from .capability_gaps import (
    RULE_OF_THREE,
    SAMPLES_MAX,
    CapabilityGapInvalid,
    _utc_now as _gap_utc_now,
    _validate_payload as _validate_gap_payload,
)
from .checkpoint import CheckpointError
from .harness_events import (
    ALLOWED_ACK_ACTIONS,
    DEFAULT_LIMIT as _HE_DEFAULT_LIMIT,
    MAX_ID_LEN as _HE_MAX_ID_LEN,
    MAX_LIMIT as _HE_MAX_LIMIT,
    MAX_MESSAGE_LEN as _HE_MAX_MESSAGE_LEN,
    HarnessEventInvalid,
    _clean_optional_str as _he_clean_str,
    _utc_now as _he_utc_now,
    validate_harness_event as _validate_he_payload,
)
from .intake import (
    ALLOWED_STATUSES as _INTAKE_STATUSES,
    DEDUPE_JACCARD_THRESHOLD,
    HARNESS_RE as _INTAKE_HARNESS_RE,
    LIST_DEFAULT as _INTAKE_LIST_DEFAULT,
    LIST_MAX as _INTAKE_LIST_MAX,
    _OPEN_STATUSES as _INTAKE_OPEN,
    _OWNER_GATED_TAGS as _INTAKE_OWNER_TAGS,
    _SHIPPED_STATUSES as _INTAKE_SHIPPED,
    ClassificationResult,
    IntakeEvent,
    IntakeInvalid,
    IntakeItem,
    _elapsed_seconds,
    normalize_text as _normalize_for_dedupe,
    token_jaccard as _jaccard_similarity,
    _utc_now as _intake_utc_now,
    classify_intake,
    validate_intake_payload,
)
from .ops_brief import (
    APPROVAL_REQUIRED_ACTIONS,
    MAX_DIGEST_CANDIDATES,
    MEASURABLE_DISPATCH_ACTIONS,
    OpsBriefConflictError,
    OpsBriefForbiddenError,
    OpsBriefInvalidError,
    OpsBriefNotFoundError,
    UNWIRED_DISPATCH_ACTIONS,
    _CANDIDATE_ID_RE,
    _check_utf8,
    _normalize_actor,
    _now_iso as _ops_now_iso,
    enrichment_hook_status,
    format_contract,
)
from .pr_roti import (
    _has_missing_telemetry as _roti_has_missing_telemetry,
    _utc_now as _roti_utc_now,
    validate_roti_payload,
)
from .preferences import (
    DEFAULT_TTL_DAYS,
    VALID_BUCKETS,
    VALID_DECISIONS,
    _ID_SAFE_RE as _PREF_ID_SAFE_RE,
    _SEED_DECISION_CARDS,
    _utc_now as _pref_utc_now,
)
from .step_timing import (
    ALLOWED_CATEGORIES as _ST_CATEGORIES,
    BOTTLENECK_THRESHOLD_PCT,
    _utc_now as _st_utc_now,
    validate_span_payload,
)
from .studio_api import (
    ALLOWED_OPS as _STUDIO_ALLOWED_OPS,
    MAX_HISTORY as _STUDIO_MAX_HISTORY,
    MAX_WIDGETS_PER_ROOM as _STUDIO_MAX_WIDGETS,
    StudioLayoutInvalid,
    StudioWidgetNotFound,
    _check_slug as _studio_check_slug,
    _now_iso as _studio_now_iso,
    validate_bounds as _studio_validate_bounds,
    validate_props as _studio_validate_props,
    validate_widget as _studio_validate_widget,
)
from .tool_mastery import (
    LIST_DEFAULT as _TM_LIST_DEFAULT,
    LIST_MAX as _TM_LIST_MAX,
    MAX_SKILL_MD_LINES,
    TOOL_NAME_RE as _TM_NAME_RE,
    VALID_VERDICTS as _TM_VERDICTS,
    ToolMasteryInvalid,
    _compute_config_hash as _tm_config_hash,
    _reject_secret as _tm_reject_secret,
    _utc_now as _tm_utc_now,
    build_skill_md_draft,
)
from .trigger_bus import (
    LIST_DEFAULT as _TB_LIST_DEFAULT,
    LIST_MAX as _TB_LIST_MAX,
    Subscriber,
    TriggerBusInvalid,
    _utc_now as _tb_utc_now,
    validate_emit_payload,
    validate_event_type,
)

DSN_ENV = "LOOP_ENGINE_PG_DSN"
CONNECT_TIMEOUT = 10
UNREACHABLE = "the postgres store database cannot be reached (connection, sign-in, TLS or timeout failed)"

ALL_PG_TABLES: tuple[str, ...] = (
    "loop_preferences",
    "loop_decision_cards",
    "intake_items",
    "intake_events",
    "capability_gaps",
    "harness_events",
    "harness_thread_acks",
    "box_exec_audit",
    "step_timing_spans",
    "pr_roti_records",
    "ops_brief_nodes",
    "ops_brief_edges",
    "ops_brief_candidates",
    "run_receipts",
    "studio_room_layouts",
    "studio_room_history",
    "tool_mastery_cards",
    "trigger_events",
    "canary_runs",
    "agent_anti_resume",
    "agent_peer_reviews",
    "agent_channel_bindings",
    "agent_stop_states",
    "agent_governance_events",
)

STORE_NAMES: tuple[str, ...] = (
    "preferences",
    "decision_cards",
    "intake",
    "capability_gaps",
    "harness_events",
    "box_exec",
    "step_timing",
    "pr_roti",
    "ops_brief",
    "box_score",
    "studio_layout",
    "tool_mastery",
    "trigger_bus",
    "agent_governance",
)

_PG_STORES_DDL = """
SELECT pg_advisory_xact_lock(hashtext('loop.pg_stores.ddl'));
CREATE SCHEMA IF NOT EXISTS loop;

CREATE TABLE IF NOT EXISTS loop.loop_preferences (
  id                TEXT PRIMARY KEY,
  bucket            TEXT NOT NULL,
  text              TEXT NOT NULL,
  scope             TEXT NOT NULL DEFAULT 'global',
  last_triggered_at TEXT,
  ttl_days          INTEGER NOT NULL DEFAULT 30,
  created_at        TEXT,
  retired_at        TEXT,
  reason            TEXT,
  element           TEXT,
  route             TEXT,
  updated_at        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.loop_decision_cards (
  card_id       TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  context       TEXT NOT NULL,
  option_a_json TEXT NOT NULL,
  option_b_json TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending',
  decision      TEXT,
  rationale     TEXT,
  decided_by    TEXT,
  created_at    TEXT NOT NULL,
  decided_at    TEXT
);
ALTER TABLE loop.loop_decision_cards ADD COLUMN IF NOT EXISTS decided_by TEXT;

CREATE TABLE IF NOT EXISTS loop.intake_items (
  intake_id       TEXT PRIMARY KEY,
  title           TEXT NOT NULL,
  prompt          TEXT NOT NULL,
  source_harness  TEXT NOT NULL,
  target_repo     TEXT,
  priority        TEXT NOT NULL DEFAULT 'p2',
  tags_json       TEXT NOT NULL DEFAULT '[]',
  status          TEXT NOT NULL DEFAULT 'new',
  category        TEXT NOT NULL,
  route           TEXT NOT NULL,
  confidence      DOUBLE PRECISION NOT NULL,
  classifier_mode TEXT NOT NULL,
  actor           TEXT,
  hit_count       INTEGER NOT NULL DEFAULT 1,
  normalized_text TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.intake_events (
  event_id     TEXT PRIMARY KEY,
  intake_id    TEXT NOT NULL REFERENCES loop.intake_items (intake_id) ON DELETE CASCADE,
  event_type   TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.capability_gaps (
  gap_id             TEXT PRIMARY KEY,
  signature          TEXT NOT NULL UNIQUE,
  capability         TEXT NOT NULL,
  source_harness     TEXT NOT NULL,
  suggested_solution TEXT,
  samples_json       TEXT NOT NULL DEFAULT '[]',
  hit_count          INTEGER NOT NULL DEFAULT 1,
  promoted_to_intake INTEGER NOT NULL DEFAULT 0,
  intake_id          TEXT,
  promotion_note     TEXT,
  actor              TEXT,
  first_seen_at      TEXT NOT NULL,
  last_seen_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.harness_events (
  id            BIGINT GENERATED ALWAYS AS IDENTITY,
  event_id      TEXT PRIMARY KEY,
  harness       TEXT NOT NULL,
  session_id    TEXT,
  event_type    TEXT NOT NULL,
  tool_name     TEXT,
  summary       TEXT,
  message       TEXT,
  metadata_json TEXT,
  actor         TEXT,
  occurred_at   TEXT NOT NULL,
  recorded_at   TEXT NOT NULL
);
ALTER TABLE loop.harness_events ADD COLUMN IF NOT EXISTS id BIGINT GENERATED ALWAYS AS IDENTITY;
CREATE INDEX IF NOT EXISTS idx_harness_events_id ON loop.harness_events (id);

CREATE TABLE IF NOT EXISTS loop.harness_thread_acks (
  thread_id     TEXT PRIMARY KEY,
  action        TEXT NOT NULL CHECK (action IN ('ack', 'reply', 'spawn_fresh')),
  note          TEXT,
  actor         TEXT,
  acked_at      TEXT NOT NULL,
  last_event_id TEXT
);

CREATE TABLE IF NOT EXISTS loop.box_exec_audit (
  exec_id       TEXT PRIMARY KEY,
  box_id        TEXT NOT NULL,
  actor         TEXT NOT NULL,
  argv_scrubbed TEXT NOT NULL,
  cwd           TEXT,
  started_at    TEXT NOT NULL,
  ended_at      TEXT NOT NULL,
  duration_ms   INTEGER NOT NULL,
  exit_code     INTEGER,
  timed_out     INTEGER NOT NULL,
  truncated     INTEGER NOT NULL,
  snapshot_ref  TEXT,
  status        TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.step_timing_spans (
  span_id     TEXT PRIMARY KEY,
  run_id      TEXT,
  wave_id     TEXT,
  slice_id    TEXT,
  step_name   TEXT NOT NULL,
  category    TEXT NOT NULL,
  started_at  TEXT,
  ended_at    TEXT,
  duration_ms BIGINT,
  status      TEXT NOT NULL,
  actor       TEXT,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.pr_roti_records (
  id                       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id                TEXT NOT NULL UNIQUE,
  pr_id                    TEXT NOT NULL UNIQUE,
  repo                     TEXT,
  pr_number                INTEGER,
  wall_seconds             DOUBLE PRECISION,
  input_tokens             BIGINT,
  output_tokens            BIGINT,
  pass_at_1                INTEGER,
  human_intervention_min   DOUBLE PRECISION,
  accepted_human_min_saved DOUBLE PRECISION,
  harness                  TEXT NOT NULL,
  model                    TEXT NOT NULL,
  effort                   TEXT NOT NULL,
  memory                   TEXT,
  skills_json              TEXT,
  roti_score               DOUBLE PRECISION,
  actor                    TEXT,
  recorded_at              TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.ops_brief_nodes (
  node_id       TEXT PRIMARY KEY,
  node_type     TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_brief_nodes_fts
  ON loop.ops_brief_nodes USING GIN (to_tsvector('english', title || ' ' || body));

CREATE TABLE IF NOT EXISTS loop.ops_brief_edges (
  edge_id    TEXT PRIMARY KEY,
  src_id     TEXT NOT NULL,
  dst_id     TEXT NOT NULL,
  relation   TEXT NOT NULL,
  weight     DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.ops_brief_candidates (
  candidate_id  TEXT PRIMARY KEY,
  summary       TEXT NOT NULL,
  source        TEXT NOT NULL DEFAULT 'quarantine',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'pending_owner_confirm',
  proposed_by   TEXT NOT NULL DEFAULT 'api',
  created_at    TEXT NOT NULL,
  decided_at    TEXT,
  decided_by    TEXT,
  decision_note TEXT
);

CREATE TABLE IF NOT EXISTS loop.run_receipts (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id       TEXT NOT NULL UNIQUE,
  run_id           TEXT UNIQUE,
  agent_id         TEXT NOT NULL,
  config_hash      TEXT NOT NULL,
  task_class       TEXT NOT NULL,
  claimed_done     INTEGER NOT NULL,
  verified_done    INTEGER NOT NULL,
  first_pass_ci    INTEGER NOT NULL,
  builder_family   TEXT NOT NULL,
  verifier_family  TEXT NOT NULL,
  verifier_verdict TEXT NOT NULL,
  wall_clock_sec   DOUBLE PRECISION NOT NULL,
  tokens_used      BIGINT,
  cost_usd         DOUBLE PRECISION,
  actor            TEXT,
  recorded_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.studio_room_layouts (
  room_id      TEXT PRIMARY KEY,
  revision     INTEGER NOT NULL,
  widgets_json TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.studio_room_history (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id      TEXT NOT NULL,
  revision     INTEGER NOT NULL,
  widgets_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.tool_mastery_cards (
  id             TEXT PRIMARY KEY,
  tool_name      TEXT NOT NULL,
  source_url     TEXT,
  stages_json    TEXT NOT NULL,
  verdict        TEXT NOT NULL,
  skill_md_draft TEXT NOT NULL,
  config_hash    TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.trigger_events (
  event_id               TEXT PRIMARY KEY,
  event_type             TEXT NOT NULL,
  payload_json           TEXT NOT NULL,
  actor                  TEXT,
  dispatched_subscribers INTEGER NOT NULL DEFAULT 0,
  failed_subscribers     INTEGER NOT NULL DEFAULT 0,
  dispatch_ms            DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  created_at             TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.canary_runs (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  canary_id            TEXT NOT NULL UNIQUE,
  agent_id             TEXT NOT NULL,
  task_class           TEXT NOT NULL,
  previous_config_hash TEXT,
  config_hash          TEXT NOT NULL,
  trigger_reason       TEXT NOT NULL,
  status               TEXT NOT NULL,
  sample_size          INTEGER NOT NULL DEFAULT 0,
  recorded_at          TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.agent_anti_resume (
  id             TEXT PRIMARY KEY,
  agent_id       TEXT NOT NULL,
  domain         TEXT NOT NULL,
  reason         TEXT NOT NULL,
  counter_check  TEXT NOT NULL DEFAULT '',
  hard_exclusion INTEGER NOT NULL DEFAULT 0,
  created_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.agent_peer_reviews (
  id              TEXT PRIMARY KEY,
  agent_id        TEXT NOT NULL,
  reviewer_id     TEXT NOT NULL,
  reviewer_family TEXT NOT NULL DEFAULT 'unknown',
  artifact_hash   TEXT NOT NULL,
  verdict         TEXT NOT NULL,
  summary         TEXT NOT NULL,
  created_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.agent_channel_bindings (
  agent_id     TEXT NOT NULL,
  channel_type TEXT NOT NULL,
  target       TEXT NOT NULL,
  mode         TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 1,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (agent_id, channel_type, target)
);

CREATE TABLE IF NOT EXISTS loop.agent_stop_states (
  agent_id     TEXT PRIMARY KEY,
  state        TEXT NOT NULL,
  halted_boxes INTEGER NOT NULL DEFAULT 0,
  updated_by   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.agent_governance_events (
  event_id    TEXT PRIMARY KEY,
  agent_id    TEXT NOT NULL,
  event_type  TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  actor       TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loop.x_radar_items (
  item_id      TEXT PRIMARY KEY,
  bucket       TEXT NOT NULL,
  score        INTEGER NOT NULL,
  url          TEXT NOT NULL,
  action       TEXT,
  payload_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_x_radar_bucket_score ON loop.x_radar_items (bucket, score DESC, created_at DESC);
"""

_FTS_TOKEN_RE = re.compile(r"[A-Za-z0-9]+")


def _import_psycopg() -> tuple[Any, Any]:
    try:
        import psycopg
        from psycopg.rows import dict_row
    except ImportError as exc:
        raise CheckpointError("PostgreSQL stores require psycopg: install loop-engine[pg]") from exc
    return psycopg, dict_row


class _PgBase:
    """Shared psycopg connection lifecycle and DSN guard for PG-backed stores."""

    backend: str = "postgres"

    def __init__(self, dsn: str, *, env_name: str = DSN_ENV, create_tables: bool = True) -> None:
        from .pg_checkpoint import check_dsn

        check_dsn(dsn, env_name)
        self._env_name = env_name
        self._lock = threading.RLock()
        self._psycopg, dict_row = _import_psycopg()
        try:
            self._db = self._psycopg.connect(
                dsn,
                autocommit=True,
                connect_timeout=CONNECT_TIMEOUT,
                application_name="loop-engine",
                row_factory=dict_row,
            )
        except self._psycopg.Error:
            raise CheckpointError(UNREACHABLE) from None
        if create_tables:
            try:
                self.ensure_schema()
            except BaseException:
                self.close()
                raise

    def ensure_schema(self) -> None:
        try:
            with self._lock, self._db.transaction():
                self._db.execute(_PG_STORES_DDL)
        except self._psycopg.Error as exc:
            # Least-privilege runtime roles (e.g. facts_loader on c1) hold USAGE on
            # schema loop without CREATE; tables are pre-created by the DB owner.
            if exc.sqlstate == "42501":
                return
            raise

    def _exec(self, sql: str, params: tuple[Any, ...] = ()) -> Any:
        try:
            with self._lock:
                return self._db.execute(sql, params)
        except self._psycopg.Error as exc:
            if self._db.closed or (isinstance(exc, self._psycopg.OperationalError) and exc.sqlstate is None):
                raise CheckpointError(UNREACHABLE) from None
            raise CheckpointError(
                f"postgres store refused the request (SQLSTATE {exc.sqlstate or 'unknown'})"
            ) from None

    def close(self) -> None:
        db = getattr(self, "_db", None)
        if db is not None:
            with contextlib.suppress(Exception):
                db.close()

    def __enter__(self) -> _PgBase:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def __repr__(self) -> str:
        return f"{type(self).__name__}(dsn=<from {self._env_name}>)"


# ---------------------------------------------------------------------------
# 1 & 2. Preferences + Decision Cards (loop.loop_preferences, loop.loop_decision_cards)
# ---------------------------------------------------------------------------


class PgPreferencesStore(_PgBase):
    """PostgreSQL 16 backing for `PreferencesStore` and decision cards."""

    def __init__(
        self,
        dsn: str,
        *,
        env_name: str = DSN_ENV,
        create_tables: bool = True,
        yaml_path: str | Path | None = None,
    ) -> None:
        super().__init__(dsn, env_name=env_name, create_tables=create_tables)
        self._seed_from_yaml(yaml_path)
        if os.environ.get("HUB_DEMO_SEED") == "1":
            self._seed_decision_cards()

    def _seed_from_yaml(self, yaml_path: str | Path | None = None) -> int:
        from .preferences import DEFAULT_TTL_DAYS, _default_preferences_path, _load_yaml_file

        path = Path(yaml_path) if yaml_path is not None else _default_preferences_path()
        if not path.is_file():
            return 0
        row = self._exec("SELECT COUNT(*) AS n FROM loop.loop_preferences").fetchone()
        if row and int(row["n"]) > 0:
            return 0
        data = _load_yaml_file(path)
        now = _pref_utc_now()
        inserted = 0
        with self._lock, self._db.transaction():
            for bucket in VALID_BUCKETS:
                for item in data.get(bucket) or []:
                    if not isinstance(item, dict):
                        continue
                    item_id = str(item.get("id") or f"{bucket[:4]}-{uuid.uuid4().hex[:8]}")
                    text = str(
                        item.get("rule") if "constraints" in bucket else item.get("text") or item.get("rule") or ""
                    )
                    self._db.execute(
                        """
                        INSERT INTO loop.loop_preferences
                          (id, bucket, text, scope, last_triggered_at, ttl_days, created_at, retired_at, reason, element, route, updated_at)
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        ON CONFLICT (id) DO NOTHING
                        """,
                        (
                            item_id,
                            bucket,
                            text,
                            str(item.get("scope") or "global"),
                            item.get("last_triggered_at"),
                            int(item.get("ttl_days") or DEFAULT_TTL_DAYS),
                            item.get("created_at") or now,
                            item.get("retired_at"),
                            item.get("reason"),
                            item.get("element"),
                            item.get("route"),
                            now,
                        ),
                    )
                    inserted += 1
        return inserted

    def _seed_decision_cards(self) -> None:
        row = self._exec("SELECT COUNT(*) AS n FROM loop.loop_decision_cards").fetchone()
        if row and int(row["n"]) > 0:
            return
        now = _pref_utc_now()
        with self._lock, self._db.transaction():
            for card in _SEED_DECISION_CARDS:
                self._db.execute(
                    """
                    INSERT INTO loop.loop_decision_cards
                      (card_id, title, context, option_a_json, option_b_json, status, created_at)
                    VALUES (%s, %s, %s, %s, %s, 'pending', %s)
                    ON CONFLICT (card_id) DO NOTHING
                    """,
                    (
                        card["card_id"],
                        card["title"],
                        card["context"],
                        json.dumps(card["option_a"]),
                        json.dumps(card["option_b"]),
                        now,
                    ),
                )

    def get_payload(self) -> dict[str, Any]:
        from .preferences import _enrich_constraint, compile_preferences_slice

        now = datetime.now(timezone.utc)
        rows = self._exec("SELECT * FROM loop.loop_preferences ORDER BY id ASC").fetchall()
        grouped: dict[str, list[dict[str, Any]]] = {b: [] for b in VALID_BUCKETS}
        for r in rows:
            item: dict[str, Any] = {
                "id": r["id"],
                "bucket": r["bucket"],
                "text": r["text"],
                "rule": r["text"],
                "scope": r["scope"],
                "last_triggered_at": r["last_triggered_at"],
                "ttl_days": int(r["ttl_days"]),
                "created_at": r["created_at"],
                "retired_at": r["retired_at"],
                "reason": r["reason"],
                "element": r["element"],
                "route": r["route"],
                "updated_at": r["updated_at"],
            }
            if "constraints" in r["bucket"]:
                item = _enrich_constraint(item, now)
            grouped.setdefault(r["bucket"], []).append(item)
        compiled_slice, compiled_bytes = compile_preferences_slice(
            grouped["likes"], grouped["dislikes"], grouped["active_constraints"]
        )
        stale_count = sum(1 for c in grouped["active_constraints"] if c.get("stale"))
        return {
            "source": "postgres",
            "schema_version": 1,
            **grouped,
            "compiled_slice": compiled_slice,
            "compiled_slice_bytes": compiled_bytes,
            "stale_count": stale_count,
            "total": len(rows),
        }

    def get_ontology_projection(
        self,
        *,
        actor: str = "owner",
        default_recorded_at: str | None = None,
    ) -> dict[str, Any]:
        """Project stored preferences into Living Knowledge Graph nodes and provenance edges."""
        from .taste_ontology import project_preferences_to_graph

        payload = self.get_payload()
        projection = project_preferences_to_graph(
            payload,
            actor=actor,
            default_recorded_at=default_recorded_at,
        )
        return {
            "source": payload["source"],
            "schema_version": payload["schema_version"],
            **projection,
        }

    def upsert_item(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("body must be a JSON object")
        vote = payload.get("vote")
        if vote is not None:
            if vote not in ("keep", "never_again"):
                raise ValueError("vote must be 'keep' or 'never_again'")
            if payload.get("as_constraint"):
                bucket = "active_constraints"
            else:
                bucket = "likes" if vote == "keep" else "dislikes"
        else:
            bucket = str(payload.get("bucket") or "active_constraints").strip()
            if bucket not in VALID_BUCKETS:
                raise ValueError(f"bucket must be one of {', '.join(VALID_BUCKETS)}")
        raw_text = (
            (payload.get("rule") or payload.get("text"))
            if "constraints" in bucket
            else (payload.get("text") or payload.get("rule"))
        )
        text = str(raw_text or "").strip()
        if not text:
            raise ValueError("text or rule must be a non-empty string")
        if len(text) > 1000:
            raise ValueError("text or rule must be <= 1000 characters")
        item_id = str(payload.get("id") or f"pref-{uuid.uuid4().hex[:8]}").strip()
        if not _PREF_ID_SAFE_RE.fullmatch(item_id):
            raise ValueError("invalid id format")
        scope = str(payload.get("scope") or "global").strip() or "global"
        ttl_provided = "ttl_days" in payload and payload.get("ttl_days") is not None
        ttl_days = int(payload.get("ttl_days")) if ttl_provided else DEFAULT_TTL_DAYS
        now_iso = _pref_utc_now()
        last_triggered = payload.get("last_triggered_at") or (now_iso if bucket == "active_constraints" else None)
        retired_at = payload.get("retired_at") or (now_iso if bucket == "retired_constraints" else None)
        self._exec(
            """
            INSERT INTO loop.loop_preferences
              (id, bucket, text, scope, last_triggered_at, ttl_days, created_at, retired_at, reason, element, route, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (id) DO UPDATE SET
              bucket = EXCLUDED.bucket,
              text = EXCLUDED.text,
              scope = EXCLUDED.scope,
              last_triggered_at = COALESCE(EXCLUDED.last_triggered_at, loop.loop_preferences.last_triggered_at),
              ttl_days = CASE WHEN %s THEN EXCLUDED.ttl_days ELSE loop.loop_preferences.ttl_days END,
              retired_at = EXCLUDED.retired_at,
              element = COALESCE(EXCLUDED.element, loop.loop_preferences.element),
              route = COALESCE(EXCLUDED.route, loop.loop_preferences.route),
              updated_at = EXCLUDED.updated_at
            """,
            (
                item_id, bucket, text, scope, last_triggered, ttl_days,
                now_iso, retired_at, payload.get("reason"), payload.get("element"), payload.get("route"), now_iso,
                ttl_provided,
            ),
        )
        res = self.get_payload()
        item = next((i for i in res[bucket] if i["id"] == item_id), {"id": item_id, "bucket": bucket, "text": text})
        return {**res, "item": item}

    def retire(self, item_id: str, reason: str | None = None) -> dict[str, Any] | None:
        now_iso = _pref_utc_now()
        cur = self._exec(
            """
            UPDATE loop.loop_preferences
            SET bucket = 'retired_constraints', retired_at = %s, reason = COALESCE(%s, reason), updated_at = %s
            WHERE id = %s
            """,
            (now_iso, reason, now_iso, item_id),
        )
        return self.get_payload() if cur.rowcount else None

    def restore(self, item_id: str) -> dict[str, Any] | None:
        now_iso = _pref_utc_now()
        cur = self._exec(
            """
            UPDATE loop.loop_preferences
            SET bucket = 'active_constraints', last_triggered_at = %s, retired_at = NULL, reason = NULL, updated_at = %s
            WHERE id = %s
            """,
            (now_iso, now_iso, item_id),
        )
        return self.get_payload() if cur.rowcount else None

    def list_decision_cards(self, *, demo: bool = False) -> dict[str, Any]:
        demo_enabled = demo or os.environ.get("HUB_DEMO_SEED") == "1"
        seed_ids = {c["card_id"] for c in _SEED_DECISION_CARDS}
        rows = self._exec("SELECT * FROM loop.loop_decision_cards ORDER BY created_at ASC, card_id ASC").fetchall()
        cards = [
            {
                "card_id": r["card_id"],
                "title": r["title"],
                "context": r["context"],
                "option_a": json.loads(r["option_a_json"]),
                "option_b": json.loads(r["option_b_json"]),
                "status": r["status"],
                "decision": r["decision"],
                "rationale": r["rationale"],
                "decided_by": r.get("decided_by"),
                "created_at": r["created_at"],
                "decided_at": r["decided_at"],
            }
            for r in rows
            if demo_enabled or r["card_id"] not in seed_ids
        ]
        if not cards and (demo or os.environ.get("HUB_DEMO_SEED") == "1"):
            now_iso = _pref_utc_now()
            cards = [
                {
                    "card_id": card["card_id"],
                    "title": card["title"],
                    "context": card["context"],
                    "option_a": card["option_a"],
                    "option_b": card["option_b"],
                    "status": "pending",
                    "decision": None,
                    "rationale": None,
                    "decided_by": None,
                    "created_at": now_iso,
                    "decided_at": None,
                }
                for card in _SEED_DECISION_CARDS
            ]
        return {"cards": cards, "pending_count": sum(1 for c in cards if c["status"] == "pending")}

    def apply_decision_card(self, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("body must be a JSON object")
        now_iso = _pref_utc_now()
        if "card_id" in payload and "decision" in payload:
            card_id = str(payload["card_id"]).strip()
            decision = str(payload["decision"]).strip()
            if decision not in VALID_DECISIONS:
                raise ValueError(f"decision must be one of {', '.join(VALID_DECISIONS)}")
            rationale = str(payload.get("rationale") or "").strip()[:1000] or None
            decided_by = str(payload.get("actor") or payload.get("decided_by") or "").strip()[:200] or None
            new_status = "rejected" if decision == "reject" else "decided"
            cur = self._exec(
                """
                UPDATE loop.loop_decision_cards
                SET status = %s, decision = %s, rationale = %s, decided_by = %s, decided_at = %s
                WHERE card_id = %s
                """,
                (new_status, decision, rationale, decided_by, now_iso, card_id),
            )
            if not cur.rowcount:
                raise KeyError(f"unknown card_id: {card_id}")
            res = self.list_decision_cards()
            return {**res, "card": next((c for c in res["cards"] if c["card_id"] == card_id), None)}

        title = str(payload.get("title") or "").strip()
        context = str(payload.get("context") or "").strip()
        option_a = payload.get("option_a")
        option_b = payload.get("option_b")
        if not title or not context or not isinstance(option_a, dict) or not isinstance(option_b, dict):
            raise ValueError("new card requires title, context, option_a, and option_b")
        card_id = str(payload.get("card_id") or f"card-{uuid.uuid4().hex[:8]}").strip()
        if not _PREF_ID_SAFE_RE.fullmatch(card_id):
            raise ValueError("invalid card_id format")
        self._exec(
            """
            INSERT INTO loop.loop_decision_cards
              (card_id, title, context, option_a_json, option_b_json, status, created_at)
            VALUES (%s, %s, %s, %s, %s, 'pending', %s)
            """,
            (card_id, title[:200], context[:2000], json.dumps(option_a), json.dumps(option_b), now_iso),
        )
        res = self.list_decision_cards()
        return {**res, "card": next((c for c in res["cards"] if c["card_id"] == card_id), None)}


# ---------------------------------------------------------------------------
# 3. Feature Intake (loop.intake_items, loop.intake_events)
# ---------------------------------------------------------------------------


class PgIntakeStore(_PgBase):
    """PostgreSQL 16 backing for `IntakeStore`."""

    def _find_duplicate(self, norm_text: str) -> tuple[dict[str, Any], float] | None:
        if not norm_text:
            return None
        rows = self._exec("SELECT * FROM loop.intake_items ORDER BY created_at DESC LIMIT 200").fetchall()
        best: tuple[dict[str, Any], float] | None = None
        for r in rows:
            score = _jaccard_similarity(norm_text, r["normalized_text"])
            if score >= DEDUPE_JACCARD_THRESHOLD and (best is None or score > best[1]):
                best = (r, score)
        return best

    def submit(
        self,
        payload: dict[str, Any],
        *,
        actor: str | None = None,
        classifier: Callable[[str, str], ClassificationResult] | None = None,
    ) -> dict[str, Any]:
        clean = validate_intake_payload(payload)
        classification = (
            classifier(clean["title"], clean["prompt"])
            if classifier is not None
            else classify_intake(clean["title"], clean["prompt"])
        )
        norm_text = _normalize_for_dedupe(f"{clean['title']} {clean['prompt']}")
        now = _intake_utc_now()

        with self._lock, self._db.transaction():
            dup = self._find_duplicate(norm_text)
            if dup is not None:
                matched_row, sim_score = dup
                matched_id = matched_row["intake_id"]
                new_hit = int(matched_row["hit_count"] or 1) + 1
                disposition = (
                    "dropped_already_shipped"
                    if matched_row["status"] in _INTAKE_SHIPPED
                    else "merged_duplicate"
                )
                self._db.execute(
                    "UPDATE loop.intake_items SET hit_count = %s WHERE intake_id = %s",
                    (new_hit, matched_id),
                )
                event_id = f"ievt-{uuid.uuid4().hex[:16]}"
                ev_payload = {
                    "matched_id": matched_id,
                    "similarity_score": sim_score,
                    "hit_count": new_hit,
                    "source_harness": clean["source_harness"],
                }
                event = IntakeEvent(event_id, matched_id, disposition, ev_payload, now)
                self._db.execute(
                    "INSERT INTO loop.intake_events (event_id, intake_id, event_type, payload_json, created_at)"
                    " VALUES (%s, %s, %s, %s, %s)",
                    (event.event_id, event.intake_id, event.event_type, json.dumps(event.payload), event.created_at),
                )
                item_dict = {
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
                    "hit_count": new_hit,
                    "created_at": matched_row["created_at"],
                }
                return {
                    "item": item_dict,
                    "event": event.to_dict(),
                    "disposition": disposition,
                    "matched_id": matched_id,
                    "similarity_score": sim_score,
                    "hit_count": new_hit,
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
            ev_payload = {
                "intake_id": intake_id,
                "source_harness": item.source_harness,
                "priority": item.priority,
                "category": item.category,
                "route": item.route,
                "classifier_mode": item.classifier_mode,
                "disposition": "queued",
            }
            event = IntakeEvent(event_id, intake_id, "submitted", ev_payload, now)
            self._db.execute(
                """
                INSERT INTO loop.intake_items (
                  intake_id, title, prompt, source_harness, target_repo, priority,
                  tags_json, status, category, route, confidence, classifier_mode,
                  actor, hit_count, normalized_text, created_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 1, %s, %s)
                """,
                (
                    item.intake_id, item.title, item.prompt, item.source_harness, item.target_repo,
                    item.priority, json.dumps(item.tags), item.status, item.category, item.route,
                    item.confidence, item.classifier_mode, item.actor, norm_text, item.created_at,
                ),
            )
            self._db.execute(
                "INSERT INTO loop.intake_events (event_id, intake_id, event_type, payload_json, created_at)"
                " VALUES (%s, %s, %s, %s, %s)",
                (event.event_id, event.intake_id, event.event_type, json.dumps(event.payload), event.created_at),
            )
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
        active_rows = self._exec(
            """
            SELECT intake_id, title, status, tags_json, hit_count, created_at
            FROM loop.intake_items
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
            if tags & _INTAKE_OWNER_TAGS:
                needs_you.append(entry)
        counts_rows = self._exec(
            """
            SELECT event_type, COUNT(*) AS n
            FROM loop.intake_events
            WHERE event_type IN ('submitted', 'merged_duplicate', 'dropped_already_shipped')
            GROUP BY event_type
            """
        ).fetchall()
        counts = {r["event_type"]: int(r["n"]) for r in counts_rows}
        return {
            "active_splits": active_splits,
            "needs_you": needs_you,
            "dedupe_stats": {
                "queued": counts.get("submitted", 0),
                "merged": counts.get("merged_duplicate", 0),
                "dropped": counts.get("dropped_already_shipped", 0),
            },
        }

    def list_items(
        self,
        *,
        status: str | None = None,
        source_harness: str | None = None,
        limit: int = _INTAKE_LIST_DEFAULT,
    ) -> dict[str, Any]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= _INTAKE_LIST_MAX:
            raise IntakeInvalid(f"limit must be an integer from 1 to {_INTAKE_LIST_MAX}")
        if status is not None and status not in _INTAKE_STATUSES:
            raise IntakeInvalid(f"status must be one of {', '.join(_INTAKE_STATUSES)}")
        if source_harness is not None and not _INTAKE_HARNESS_RE.fullmatch(source_harness):
            raise IntakeInvalid("source_harness must match [a-zA-Z0-9._-]{1,64}")
        clauses: list[str] = []
        params: list[Any] = []
        if status is not None:
            clauses.append("status = %s")
            params.append(status)
        if source_harness is not None:
            clauses.append("source_harness = %s")
            params.append(source_harness)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(limit)
        rows = self._exec(
            f"""
            SELECT intake_id, title, prompt, source_harness, target_repo, priority,
                   tags_json, status, category, route, confidence, classifier_mode, actor, created_at
            FROM loop.intake_items {where} ORDER BY created_at DESC LIMIT %s
            """,
            tuple(params),
        ).fetchall()
        items = [
            {
                "intake_id": r["intake_id"],
                "title": r["title"],
                "prompt": r["prompt"],
                "source_harness": r["source_harness"],
                "target_repo": r["target_repo"],
                "priority": r["priority"],
                "tags": json.loads(r["tags_json"]),
                "status": r["status"],
                "category": r["category"],
                "route": r["route"],
                "confidence": r["confidence"],
                "classifier_mode": r["classifier_mode"],
                "actor": r["actor"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]
        return {"items": items, "count": len(items), "limit": limit, "filters": {"status": status, "source_harness": source_harness}}

    def list_events(self, intake_id: str | None = None, *, limit: int = _INTAKE_LIST_DEFAULT) -> list[dict[str, Any]]:
        if intake_id is not None:
            rows = self._exec(
                "SELECT event_id, intake_id, event_type, payload_json, created_at"
                " FROM loop.intake_events WHERE intake_id = %s ORDER BY created_at ASC LIMIT %s",
                (intake_id, limit),
            ).fetchall()
        else:
            rows = self._exec(
                "SELECT event_id, intake_id, event_type, payload_json, created_at"
                " FROM loop.intake_events ORDER BY created_at DESC LIMIT %s",
                (limit,),
            ).fetchall()
        return [
            {
                "event_id": r["event_id"],
                "intake_id": r["intake_id"],
                "event_type": r["event_type"],
                "payload": json.loads(r["payload_json"]),
                "created_at": r["created_at"],
            }
            for r in rows
        ]


# ---------------------------------------------------------------------------
# 4. Capability Gaps (loop.capability_gaps)
# ---------------------------------------------------------------------------


def _gap_row_to_dict(row: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "gap_id": row["gap_id"],
        "signature": row["signature"],
        "capability": row["capability"],
        "source_harness": row["source_harness"],
        "suggested_solution": row["suggested_solution"],
        "samples": json.loads(row["samples_json"]),
        "hit_count": int(row["hit_count"]),
        "promoted_to_intake": bool(row["promoted_to_intake"]),
        "intake_id": row["intake_id"],
        "promotion_note": row["promotion_note"],
        "actor": row["actor"],
        "first_seen_at": row["first_seen_at"],
        "last_seen_at": row["last_seen_at"],
    }


class PgCapabilityGapStore(_PgBase):
    """PostgreSQL 16 backing for `CapabilityGapStore`."""

    def report_gap(
        self,
        payload: dict[str, Any],
        *,
        actor: str | None = None,
        intake_store: Any | None = None,
    ) -> dict[str, Any]:
        clean = _validate_gap_payload(payload)
        now = _gap_utc_now()
        sample = {"context": clean["context"], "source_harness": clean["source_harness"], "recorded_at": now}
        with self._lock, self._db.transaction():
            existing = self._exec(
                "SELECT * FROM loop.capability_gaps WHERE signature = %s FOR UPDATE",
                (clean["signature"],),
            ).fetchone()
            if existing is None:
                gap_id = f"gap-{uuid.uuid4().hex[:16]}"
                self._db.execute(
                    """
                    INSERT INTO loop.capability_gaps (
                      gap_id, signature, capability, source_harness, suggested_solution,
                      samples_json, hit_count, promoted_to_intake, intake_id, promotion_note,
                      actor, first_seen_at, last_seen_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, 1, 0, NULL, NULL, %s, %s, %s)
                    """,
                    (
                        gap_id, clean["signature"], clean["capability"], clean["source_harness"],
                        clean["suggested_solution"], json.dumps([sample]), actor, now, now,
                    ),
                )
            else:
                gap_id = existing["gap_id"]
                samples = json.loads(existing["samples_json"])
                samples.append(sample)
                samples = samples[-SAMPLES_MAX:]
                hit_count = int(existing["hit_count"]) + 1
                suggested = clean["suggested_solution"] or existing["suggested_solution"]
                self._db.execute(
                    """
                    UPDATE loop.capability_gaps
                    SET hit_count = %s, last_seen_at = %s, samples_json = %s,
                        source_harness = %s, suggested_solution = %s, actor = COALESCE(%s, actor)
                    WHERE gap_id = %s
                    """,
                    (hit_count, now, json.dumps(samples), clean["source_harness"], suggested, actor, gap_id),
                )

        row = self._exec("SELECT * FROM loop.capability_gaps WHERE gap_id = %s", (gap_id,)).fetchone()
        newly_promoted = False
        if row is not None and int(row["hit_count"]) >= RULE_OF_THREE and row["intake_id"] is None and not row["promoted_to_intake"]:
            if intake_store is None:
                self._exec(
                    "UPDATE loop.capability_gaps SET promotion_note = 'deferred_no_intake_store'"
                    " WHERE gap_id = %s AND promoted_to_intake = 0",
                    (gap_id,),
                )
                row = self._exec("SELECT * FROM loop.capability_gaps WHERE gap_id = %s", (gap_id,)).fetchone()
            else:
                cur = self._exec(
                    """
                    UPDATE loop.capability_gaps SET promotion_note = 'promoting'
                    WHERE gap_id = %s AND promoted_to_intake = 0 AND intake_id IS NULL
                      AND hit_count >= %s AND (promotion_note IS NULL OR promotion_note <> 'promoting')
                    """,
                    (gap_id, RULE_OF_THREE),
                )
                if cur.rowcount == 1:
                    title = f"Capability gap: {row['capability']}"[:200]
                    res = intake_store.submit(
                        {
                            "title": title,
                            "prompt": f"Signature: {row['signature']}\nHit count: {row['hit_count']}",
                            "source_harness": row["source_harness"],
                            "priority": "p2",
                            "tags": ["capability-gap", "rule-of-3"],
                        },
                        actor=actor,
                    )
                    item = res.get("item") if isinstance(res, dict) else None
                    intake_id = item.get("intake_id") if isinstance(item, dict) else None
                    self._exec(
                        "UPDATE loop.capability_gaps SET promoted_to_intake = 1, intake_id = %s,"
                        " promotion_note = 'auto_promoted_rule_of_3' WHERE gap_id = %s",
                        (intake_id, gap_id),
                    )
                    newly_promoted = True
                row = self._exec("SELECT * FROM loop.capability_gaps WHERE gap_id = %s", (gap_id,)).fetchone()

        result = _gap_row_to_dict(row)
        result["newly_promoted"] = newly_promoted
        return result

    def list_gaps(self, limit: int = 50, promoted_only: bool = False) -> dict[str, Any]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 200:
            raise CapabilityGapInvalid("limit must be an integer from 1 to 200")
        where = "WHERE promoted_to_intake = 1" if promoted_only else ""
        rows = self._exec(
            f"SELECT * FROM loop.capability_gaps {where} ORDER BY last_seen_at DESC LIMIT %s",
            (limit,),
        ).fetchall()
        total = int(self._exec("SELECT COUNT(*) AS n FROM loop.capability_gaps").fetchone()["n"])
        promoted = int(
            self._exec("SELECT COUNT(*) AS n FROM loop.capability_gaps WHERE promoted_to_intake = 1").fetchone()["n"]
        )
        return {"gaps": [_gap_row_to_dict(r) for r in rows], "total": total, "promoted_count": promoted}


# ---------------------------------------------------------------------------
# 5. Harness Events (loop.harness_events, loop.harness_thread_acks)
# ---------------------------------------------------------------------------


class PgHarnessEventsStore(_PgBase):
    """PostgreSQL 16 backing for `HarnessEventsStore`."""

    @staticmethod
    def _row_to_dict(row: Mapping[str, Any]) -> dict[str, Any]:
        raw_id = row.get("id")
        return {
            "id": int(raw_id) if raw_id is not None else None,
            "event_id": row["event_id"],
            "harness": row["harness"],
            "session_id": row["session_id"],
            "event_type": row["event_type"],
            "tool_name": row["tool_name"],
            "summary": row["summary"],
            "message": row["message"],
            "metadata": json.loads(row["metadata_json"]) if row["metadata_json"] else None,
            "actor": row["actor"],
            "occurred_at": row["occurred_at"],
            "recorded_at": row["recorded_at"],
        }

    def record_event(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]:
        event = _validate_he_payload(payload)
        recorded_at = _he_utc_now()
        metadata_json = json.dumps(event["metadata"]) if event["metadata"] is not None else None
        row = self._exec(
            """
            INSERT INTO loop.harness_events (
              event_id, harness, session_id, event_type, tool_name,
              summary, message, metadata_json, actor, occurred_at, recorded_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (event_id) DO UPDATE SET
              harness = EXCLUDED.harness,
              session_id = EXCLUDED.session_id,
              event_type = EXCLUDED.event_type,
              tool_name = EXCLUDED.tool_name,
              summary = EXCLUDED.summary,
              message = EXCLUDED.message,
              metadata_json = EXCLUDED.metadata_json,
              actor = EXCLUDED.actor,
              occurred_at = EXCLUDED.occurred_at,
              recorded_at = EXCLUDED.recorded_at
            RETURNING id
            """,
            (
                event["event_id"], event["harness"], event["session_id"], event["event_type"],
                event["tool_name"], event["summary"], event["message"], metadata_json,
                actor, event["occurred_at"], recorded_at,
            ),
        ).fetchone()
        cursor_id = int(row["id"]) if row and row.get("id") is not None else None
        return {**event, "id": cursor_id, "actor": actor, "recorded_at": recorded_at}

    def list_events(
        self,
        *,
        harness: str | None = None,
        session_id: str | None = None,
        after_id: int | None = None,
        limit: int = _HE_DEFAULT_LIMIT,
    ) -> dict[str, Any]:
        """Return scrubbed harness telemetry events.

        When ``after_id`` is provided, returns events with monotonic ``id > after_id``
        ordered ascending so callers can paginate without missing events.
        Otherwise returns newest-first events (preserving legacy callers).
        """
        bounded = max(1, min(int(limit), _HE_MAX_LIMIT))
        clauses: list[str] = []
        args: list[Any] = []
        if harness is not None and harness.strip():
            clauses.append("harness = %s")
            args.append(harness.strip().lower())
        if session_id is not None and session_id.strip():
            clauses.append("session_id = %s")
            args.append(session_id.strip())
        if after_id is not None:
            if isinstance(after_id, bool) or int(after_id) < 0 or int(after_id) > (1 << 63) - 1:
                raise HarnessEventInvalid("after_id must be a non-negative 64-bit integer")
            clauses.append("id > %s")
            args.append(int(after_id))
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        order = "ORDER BY id ASC" if after_id is not None else "ORDER BY recorded_at DESC, id DESC"
        args.append(bounded)
        rows = self._exec(
            f"SELECT * FROM loop.harness_events {where} {order} LIMIT %s",
            tuple(args),
        ).fetchall()
        events = [self._row_to_dict(r) for r in rows]
        if events:
            ids = [ev["id"] for ev in events if ev["id"] is not None]
            if after_id is not None:
                next_after_id: int | None = events[-1]["id"]
            else:
                next_after_id = max(ids) if ids else None
        else:
            next_after_id = int(after_id) if after_id is not None else None
        return {
            "events": events,
            "count": len(events),
            "next_after_id": next_after_id,
            "filters": {
                "harness": harness.strip().lower() if harness and harness.strip() else None,
                "session_id": session_id.strip() if session_id and session_id.strip() else None,
                "after_id": int(after_id) if after_id is not None else None,
                "limit": bounded,
            },
        }

    def ack_thread(
        self,
        thread_id: str,
        *,
        action: str = "ack",
        note: str | None = None,
        actor: str | None = None,
    ) -> dict[str, Any]:
        cleaned_tid = _he_clean_str(thread_id, "thread_id", max_len=_HE_MAX_ID_LEN, scrub=True)
        if not cleaned_tid:
            raise HarnessEventInvalid("thread_id must be a non-empty string")
        cleaned_action = action.strip().lower() if isinstance(action, str) else ""
        if cleaned_action not in ALLOWED_ACK_ACTIONS:
            raise HarnessEventInvalid(f"action must be one of {ALLOWED_ACK_ACTIONS}")
        cleaned_note = _he_clean_str(note, "note", max_len=_HE_MAX_MESSAGE_LEN, scrub=True)
        acked_at = _he_utc_now()
        latest = self._exec(
            "SELECT event_id, harness FROM loop.harness_events"
            " WHERE session_id = %s OR event_id = %s ORDER BY recorded_at DESC LIMIT 1",
            (cleaned_tid, cleaned_tid),
        ).fetchone()
        last_event_id = latest["event_id"] if latest else None
        harness = latest["harness"] if latest else "unknown"
        self._exec(
            """
            INSERT INTO loop.harness_thread_acks (thread_id, action, note, actor, acked_at, last_event_id)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (thread_id) DO UPDATE SET
              action = EXCLUDED.action,
              note = EXCLUDED.note,
              actor = EXCLUDED.actor,
              acked_at = EXCLUDED.acked_at,
              last_event_id = EXCLUDED.last_event_id
            """,
            (cleaned_tid, cleaned_action, cleaned_note, actor, acked_at, last_event_id),
        )
        appended_event: dict[str, Any] | None = None
        if cleaned_action in ("reply", "spawn_fresh"):
            summary_text = (
                f"{cleaned_action}: {cleaned_note}" if cleaned_note else cleaned_action
            )
            appended_event = self.record_event(
                {
                    "harness": harness,
                    "session_id": cleaned_tid,
                    "event_type": "note",
                    "summary": summary_text[:500],
                    "message": cleaned_note,
                    "metadata": {"ack_action": cleaned_action},
                    "occurred_at": acked_at,
                },
                actor=actor,
            )
        return {
            "thread_id": cleaned_tid,
            "action": cleaned_action,
            "note": cleaned_note,
            "actor": actor,
            "acked_at": acked_at,
            "last_event_id": last_event_id,
            "event": appended_event,
        }

    def list_threads(
        self,
        limit: int = _HE_DEFAULT_LIMIT,
        *,
        needs_ack_only: bool = False,
    ) -> dict[str, Any]:
        """Group harness events into ordered threads with durable ack state."""
        bounded = max(1, min(int(limit), _HE_MAX_LIMIT))
        fetch_limit = min(max(bounded * 20, 200), 2000)

        event_rows = list(
            reversed(
                self._exec(
                    "SELECT * FROM loop.harness_events ORDER BY recorded_at DESC LIMIT %s",
                    (fetch_limit,),
                ).fetchall()
            )
        )
        ack_rows = self._exec("SELECT * FROM loop.harness_thread_acks").fetchall()

        acks_by_thread: dict[str, dict[str, Any]] = {
            r["thread_id"]: {
                "thread_id": r["thread_id"],
                "action": r["action"],
                "note": r["note"],
                "actor": r["actor"],
                "acked_at": r["acked_at"],
                "last_event_id": r["last_event_id"],
            }
            for r in ack_rows
        }

        grouped: dict[str, list[dict[str, Any]]] = {}
        for row in event_rows:
            ev = self._row_to_dict(row)
            tid = ev["session_id"] or ev["event_id"]
            grouped.setdefault(tid, []).append(ev)

        threads: list[dict[str, Any]] = []
        needs_ack_count = 0
        for tid, ev_list in grouped.items():
            last_event = ev_list[-1]
            ack = acks_by_thread.get(tid)

            external_events = [
                ev
                for ev in ev_list
                if not (
                    isinstance(ev.get("metadata"), dict)
                    and ev["metadata"].get("ack_action") in ("reply", "spawn_fresh")
                )
            ]

            if ack is None:
                needs_ack = True
            elif not external_events:
                needs_ack = False
            else:
                needs_ack = any(
                    ev["event_id"] != ack["last_event_id"]
                    and ev["recorded_at"] > ack["acked_at"]
                    for ev in external_events
                )

            if needs_ack:
                needs_ack_count += 1

            summary = (
                last_event["summary"]
                or last_event["message"]
                or last_event["tool_name"]
                or last_event["event_type"]
            )
            threads.append(
                {
                    "thread_id": tid,
                    "harness": last_event["harness"],
                    "event_count": len(ev_list),
                    "last_event_at": last_event["occurred_at"],
                    "last_event_type": last_event["event_type"],
                    "last_summary": summary,
                    "needs_ack": needs_ack,
                    "ack": ack,
                    "events": ev_list,
                }
            )

        threads.sort(key=lambda t: t["last_event_at"], reverse=True)
        if needs_ack_only:
            threads = [t for t in threads if t["needs_ack"]]
        threads = threads[:bounded]

        return {
            "threads": threads,
            "count": len(threads),
            "needs_ack_count": needs_ack_count,
        }


# ---------------------------------------------------------------------------
# 6. Box Exec Audit (loop.box_exec_audit)
# ---------------------------------------------------------------------------


class PgBoxExecStore(_PgBase):
    """PostgreSQL 16 backing for `BoxExecStore`."""

    def record(
        self,
        *,
        exec_id: str,
        box_id: str,
        actor: str,
        argv_scrubbed: list[str],
        cwd: str | None,
        started_at: str,
        ended_at: str,
        duration_ms: int,
        exit_code: int | None,
        timed_out: bool,
        truncated: bool,
        snapshot_ref: str | None,
        status: str,
    ) -> None:
        self._exec(
            """
            INSERT INTO loop.box_exec_audit (
              exec_id, box_id, actor, argv_scrubbed, cwd,
              started_at, ended_at, duration_ms, exit_code,
              timed_out, truncated, snapshot_ref, status
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                exec_id, box_id, actor, json.dumps(argv_scrubbed), cwd,
                started_at, ended_at, int(max(0, duration_ms)), exit_code,
                1 if timed_out else 0, 1 if truncated else 0, snapshot_ref, status,
            ),
        )

    def list_audit(self, box_id: str | None = None, limit: int = 50) -> dict[str, Any]:
        bounded = min(max(int(limit), 1), 200)
        if box_id is not None:
            rows = self._exec(
                "SELECT * FROM loop.box_exec_audit WHERE box_id = %s ORDER BY started_at DESC LIMIT %s",
                (box_id, bounded),
            ).fetchall()
        else:
            rows = self._exec(
                "SELECT * FROM loop.box_exec_audit ORDER BY started_at DESC LIMIT %s",
                (bounded,),
            ).fetchall()
        records = [
            {
                "exec_id": r["exec_id"],
                "box_id": r["box_id"],
                "actor": r["actor"],
                "argv_scrubbed": json.loads(r["argv_scrubbed"]),
                "cwd": r["cwd"],
                "started_at": r["started_at"],
                "ended_at": r["ended_at"],
                "duration_ms": int(r["duration_ms"]),
                "exit_code": r["exit_code"],
                "timed_out": bool(r["timed_out"]),
                "truncated": bool(r["truncated"]),
                "snapshot_ref": r["snapshot_ref"],
                "status": r["status"],
            }
            for r in rows
        ]
        return {"records": records, "count": len(records)}


# ---------------------------------------------------------------------------
# 7. Step Timing (loop.step_timing_spans)
# ---------------------------------------------------------------------------


class PgStepTimingStore(_PgBase):
    """PostgreSQL 16 backing for `StepTimingStore`."""

    def upsert_span(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]:
        span = validate_span_payload(payload)
        updated_at = _st_utc_now()
        self._exec(
            """
            INSERT INTO loop.step_timing_spans (
              span_id, run_id, wave_id, slice_id, step_name, category,
              started_at, ended_at, duration_ms, status, actor, updated_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (span_id) DO UPDATE SET
              run_id = EXCLUDED.run_id,
              wave_id = EXCLUDED.wave_id,
              slice_id = EXCLUDED.slice_id,
              step_name = EXCLUDED.step_name,
              category = EXCLUDED.category,
              started_at = EXCLUDED.started_at,
              ended_at = EXCLUDED.ended_at,
              duration_ms = EXCLUDED.duration_ms,
              status = EXCLUDED.status,
              actor = EXCLUDED.actor,
              updated_at = EXCLUDED.updated_at
            """,
            (
                span["span_id"], span["run_id"], span["wave_id"], span["slice_id"],
                span["step_name"], span["category"], span["started_at"], span["ended_at"],
                span["duration_ms"], span["status"], actor, updated_at,
            ),
        )
        return span

    def list_spans(
        self,
        *,
        run_id: str | None = None,
        wave_id: str | None = None,
        slice_id: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        args: list[str] = []
        if run_id is not None:
            clauses.append("run_id = %s")
            args.append(run_id)
        if wave_id is not None:
            clauses.append("wave_id = %s")
            args.append(wave_id)
        if slice_id is not None:
            clauses.append("slice_id = %s")
            args.append(slice_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self._exec(
            f"SELECT span_id, run_id, wave_id, slice_id, step_name, category,"
            f" started_at, ended_at, duration_ms, status, updated_at"
            f" FROM loop.step_timing_spans {where}"
            f" ORDER BY COALESCE(started_at, updated_at) ASC, span_id ASC",
            tuple(args),
        ).fetchall()
        return [dict(r) for r in rows]

    def get_summary(
        self,
        *,
        run_id: str | None = None,
        wave_id: str | None = None,
        slice_id: str | None = None,
    ) -> dict[str, Any]:
        clauses: list[str] = []
        args: list[str] = []
        if run_id is not None:
            clauses.append("run_id = %s")
            args.append(run_id)
        if wave_id is not None:
            clauses.append("wave_id = %s")
            args.append(wave_id)
        if slice_id is not None:
            clauses.append("slice_id = %s")
            args.append(slice_id)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self._exec(
            f"SELECT category, duration_ms, status, ended_at FROM loop.step_timing_spans {where}",
            tuple(args),
        ).fetchall()

        cat_ms: dict[str, int] = {cat: 0 for cat in _ST_CATEGORIES}
        cat_count: dict[str, int] = {cat: 0 for cat in _ST_CATEGORIES}
        cat_open: dict[str, int] = {cat: 0 for cat in _ST_CATEGORIES}
        measured_spans = open_spans = unmeasured_spans = total_measured_ms = 0
        for row in rows:
            cat, dur, status = row["category"], row["duration_ms"], row["status"]
            if dur is None or status in ("in_progress", "unmeasured"):
                if status == "in_progress":
                    open_spans += 1
                else:
                    unmeasured_spans += 1
                cat_open[cat] = cat_open.get(cat, 0) + 1
                continue
            measured_spans += 1
            total_measured_ms += int(dur)
            cat_ms[cat] = cat_ms.get(cat, 0) + int(dur)
            cat_count[cat] = cat_count.get(cat, 0) + 1

        by_category: dict[str, dict[str, Any]] = {}
        bottlenecks: list[str] = []
        for cat in _ST_CATEGORIES:
            count = cat_count[cat]
            if count == 0:
                ms, share_pct, is_bn = None, None, False
            else:
                ms = cat_ms[cat]
                raw_share = (ms / total_measured_ms) * 100.0 if total_measured_ms > 0 else None
                share_pct = round(raw_share, 2) if raw_share is not None else None
                is_bn = bool(raw_share is not None and raw_share >= BOTTLENECK_THRESHOLD_PCT)
            if is_bn:
                bottlenecks.append(cat)
            by_category[cat] = {
                "duration_ms": ms,
                "span_count": count,
                "open_span_count": cat_open[cat],
                "share_pct": share_pct,
                "bottleneck": is_bn,
            }
        bottlenecks.sort(key=lambda c: by_category[c]["share_pct"] or 0.0, reverse=True)
        return {
            "filters": {"run_id": run_id, "wave_id": wave_id, "slice_id": slice_id},
            "total_measured_ms": total_measured_ms,
            "measured_spans": measured_spans,
            "open_spans": open_spans,
            "unmeasured_spans": unmeasured_spans,
            "bottleneck_threshold_pct": BOTTLENECK_THRESHOLD_PCT,
            "bottlenecks": bottlenecks,
            "by_category": by_category,
        }


# ---------------------------------------------------------------------------
# 8. PR ROTI (loop.pr_roti_records)
# ---------------------------------------------------------------------------


class PgPrRotiStore(_PgBase):
    """PostgreSQL 16 backing for `PrRotiStore`."""

    @staticmethod
    def _row_to_dict(row: Mapping[str, Any]) -> dict[str, Any]:
        skills_raw = row["skills_json"]
        pass_val = row["pass_at_1"]
        return {
            "record_id": row["record_id"],
            "pr_id": row["pr_id"],
            "repo": row["repo"],
            "pr_number": row["pr_number"],
            "wall_seconds": row["wall_seconds"],
            "input_tokens": row["input_tokens"],
            "output_tokens": row["output_tokens"],
            "pass_at_1": None if pass_val is None else bool(pass_val),
            "human_intervention_min": row["human_intervention_min"],
            "accepted_human_min_saved": row["accepted_human_min_saved"],
            "harness": row["harness"],
            "model": row["model"],
            "effort": row["effort"],
            "memory": row["memory"],
            "skills": json.loads(skills_raw) if skills_raw else None,
            "roti_score": row["roti_score"],
            "actor": row["actor"],
            "recorded_at": row["recorded_at"],
        }

    def record(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]:
        clean = validate_roti_payload(payload)
        record_id = f"roti-{uuid.uuid4().hex[:16]}"
        recorded_at = _roti_utc_now()
        skills_json = json.dumps(clean["skills"]) if clean["skills"] is not None else None
        pass_int = None if clean["pass_at_1"] is None else int(clean["pass_at_1"])
        row = self._exec(
            """
            INSERT INTO loop.pr_roti_records (
              record_id, pr_id, repo, pr_number,
              wall_seconds, input_tokens, output_tokens, pass_at_1,
              human_intervention_min, accepted_human_min_saved,
              harness, model, effort, memory, skills_json, roti_score,
              actor, recorded_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (pr_id) DO UPDATE SET
              repo = COALESCE(EXCLUDED.repo, loop.pr_roti_records.repo),
              pr_number = COALESCE(EXCLUDED.pr_number, loop.pr_roti_records.pr_number),
              wall_seconds = COALESCE(EXCLUDED.wall_seconds, loop.pr_roti_records.wall_seconds),
              input_tokens = COALESCE(EXCLUDED.input_tokens, loop.pr_roti_records.input_tokens),
              output_tokens = COALESCE(EXCLUDED.output_tokens, loop.pr_roti_records.output_tokens),
              pass_at_1 = COALESCE(EXCLUDED.pass_at_1, loop.pr_roti_records.pass_at_1),
              human_intervention_min = COALESCE(EXCLUDED.human_intervention_min, loop.pr_roti_records.human_intervention_min),
              accepted_human_min_saved = COALESCE(EXCLUDED.accepted_human_min_saved, loop.pr_roti_records.accepted_human_min_saved),
              harness = EXCLUDED.harness,
              model = EXCLUDED.model,
              effort = EXCLUDED.effort,
              memory = COALESCE(EXCLUDED.memory, loop.pr_roti_records.memory),
              skills_json = COALESCE(EXCLUDED.skills_json, loop.pr_roti_records.skills_json),
              roti_score = COALESCE(EXCLUDED.roti_score, loop.pr_roti_records.roti_score),
              actor = COALESCE(EXCLUDED.actor, loop.pr_roti_records.actor),
              recorded_at = EXCLUDED.recorded_at
            RETURNING *
            """,
            (
                record_id, clean["pr_id"], clean["repo"], clean["pr_number"],
                clean["wall_seconds"], clean["input_tokens"], clean["output_tokens"], pass_int,
                clean["human_intervention_min"], clean["accepted_human_min_saved"],
                clean["harness"], clean["model"], clean["effort"], clean["memory"],
                skills_json, clean["roti_score"], actor, recorded_at,
            ),
        ).fetchone()
        return self._row_to_dict(row)

    def query(
        self,
        *,
        harness: str | None = None,
        model: str | None = None,
        effort: str | None = None,
    ) -> dict[str, Any]:
        """Return passive PR ROTI records and aggregated summary by (harness, model, effort)."""
        clauses: list[str] = []
        args: list[Any] = []
        if harness is not None:
            clauses.append("harness = %s")
            args.append(harness)
        if model is not None:
            clauses.append("model = %s")
            args.append(model)
        if effort is not None:
            clauses.append("effort = %s")
            args.append(effort)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        rows = self._exec(
            f"SELECT * FROM loop.pr_roti_records {where} ORDER BY recorded_at DESC, id DESC",
            tuple(args),
        ).fetchall()
        records = [self._row_to_dict(r) for r in rows]

        buckets: dict[tuple[str, str, str], list[dict[str, Any]]] = {}
        for rec in records:
            key = (rec["harness"], rec["model"], rec["effort"])
            buckets.setdefault(key, []).append(rec)

        summary: list[dict[str, Any]] = []
        for (h, m, e), items in sorted(buckets.items()):
            pass_vals = [i["pass_at_1"] for i in items if i["pass_at_1"] is not None]
            roti_vals = [i["roti_score"] for i in items if i["roti_score"] is not None]
            wall_vals = [i["wall_seconds"] for i in items if i["wall_seconds"] is not None]
            missing_count = sum(1 for i in items if _roti_has_missing_telemetry(i))

            summary.append(
                {
                    "harness": h,
                    "model": m,
                    "effort": e,
                    "pr_count": len(items),
                    "pass_at_1_rate": round(sum(1 for v in pass_vals if v) / len(pass_vals), 4)
                    if pass_vals
                    else None,
                    "avg_roti_score": round(sum(roti_vals) / len(roti_vals), 4) if roti_vals else None,
                    "avg_wall_seconds": round(sum(wall_vals) / len(wall_vals), 2) if wall_vals else None,
                    "missing_telemetry_count": missing_count,
                }
            )

        return {"records": records, "summary": summary}


# ---------------------------------------------------------------------------
# 9. Ops Brief (loop.ops_brief_nodes, loop.ops_brief_edges, loop.ops_brief_candidates)
# ---------------------------------------------------------------------------


class PgOpsBriefStore(_PgBase):
    """PostgreSQL 16 backing for `OpsBriefStore` using native GIN full-text search."""

    def add_memory(
        self,
        node_id: str,
        node_type: str,
        title: str,
        body: str,
        metadata: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        nid = _check_utf8(node_id.strip(), "node_id")
        clean_title = _check_utf8(title.strip(), "title")
        clean_body = _check_utf8(body.strip(), "body")
        if not nid or not clean_title:
            raise OpsBriefInvalidError("node_id and title are required")
        created_at = _ops_now_iso()
        meta_json = json.dumps(metadata or {}, sort_keys=True)
        self._exec(
            """
            INSERT INTO loop.ops_brief_nodes (node_id, node_type, title, body, metadata_json, created_at)
            VALUES (%s, %s, %s, %s, %s, %s)
            ON CONFLICT (node_id) DO UPDATE SET
              node_type = EXCLUDED.node_type,
              title = EXCLUDED.title,
              body = EXCLUDED.body,
              metadata_json = EXCLUDED.metadata_json,
              created_at = EXCLUDED.created_at
            """,
            (nid, node_type.strip() or "note", clean_title, clean_body, meta_json, created_at),
        )
        return {"node_id": nid, "node_type": node_type, "title": clean_title, "created_at": created_at}

    def search_memory(self, query: str, limit: int = 10) -> list[dict[str, Any]]:
        tokens = _FTS_TOKEN_RE.findall(_check_utf8(query.strip(), "query"))
        if not tokens:
            return []
        tsquery = " | ".join(tokens)
        bounded = max(1, min(int(limit), 50))
        rows = self._exec(
            """
            SELECT node_id, node_type, title, body, metadata_json, created_at,
                   ts_rank(to_tsvector('english', title || ' ' || body), to_tsquery('english', %s)) AS rank
            FROM loop.ops_brief_nodes
            WHERE to_tsvector('english', title || ' ' || body) @@ to_tsquery('english', %s)
            ORDER BY rank DESC
            LIMIT %s
            """,
            (tsquery, tsquery, bounded),
        ).fetchall()
        return [
            {
                "node_id": r["node_id"],
                "node_type": r["node_type"],
                "title": r["title"],
                "body": r["body"],
                "metadata": json.loads(r["metadata_json"]),
                "created_at": r["created_at"],
                "rank": float(r["rank"]),
            }
            for r in rows
        ]

    def add_edge(self, src_id: str, dst_id: str, relation: str, weight: float = 1.0) -> dict[str, Any]:
        if not src_id.strip() or not dst_id.strip() or not relation.strip():
            raise OpsBriefInvalidError("src_id, dst_id, and relation are required")
        edge_id = f"edge-{uuid.uuid4().hex[:12]}"
        created_at = _ops_now_iso()
        self._exec(
            "INSERT INTO loop.ops_brief_edges (edge_id, src_id, dst_id, relation, weight, created_at)"
            " VALUES (%s, %s, %s, %s, %s, %s)",
            (edge_id, src_id.strip(), dst_id.strip(), relation.strip(), float(weight), created_at),
        )
        return {"edge_id": edge_id, "src_id": src_id, "dst_id": dst_id, "relation": relation, "weight": float(weight)}

    def neighbors(self, node_id: str) -> list[dict[str, Any]]:
        rows = self._exec(
            "SELECT edge_id, src_id, dst_id, relation, weight, created_at"
            " FROM loop.ops_brief_edges WHERE src_id = %s OR dst_id = %s ORDER BY created_at ASC",
            (node_id.strip(), node_id.strip()),
        ).fetchall()
        return [dict(r) for r in rows]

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
            cid = f"cand-{uuid.uuid4().hex[:10]}"
        elif isinstance(raw_cid, str):
            cid = raw_cid.strip()
            if not _CANDIDATE_ID_RE.fullmatch(cid):
                raise OpsBriefInvalidError("candidate_id must match [A-Za-z0-9][A-Za-z0-9._-]{0,127}")
        else:
            raise OpsBriefInvalidError("candidate_id must be a string")

        source = _check_utf8(str(payload.get("source") or "quarantine").strip(), "source")
        raw_evidence = payload.get("evidence", [])
        if not isinstance(raw_evidence, list):
            raise OpsBriefInvalidError("evidence must be a list")
        evidence = [_check_utf8(str(e), "evidence") for e in raw_evidence]

        created_at = _ops_now_iso()
        proposed_by = actor.strip() or "api"
        inserted = self._exec(
            """
            INSERT INTO loop.ops_brief_candidates
              (candidate_id, summary, source, evidence_json, status, proposed_by, created_at,
               decided_at, decided_by, decision_note)
            VALUES (%s, %s, %s, %s, 'pending_owner_confirm', %s, %s, NULL, NULL, NULL)
            ON CONFLICT (candidate_id) DO NOTHING
            RETURNING candidate_id
            """,
            (cid, summary, source, json.dumps(evidence), proposed_by, created_at),
        ).fetchone()
        if inserted is None:
            raise OpsBriefConflictError(f"candidate already exists: {cid}")

        candidate = {
            "candidate_id": cid,
            "summary": summary,
            "source": source,
            "evidence": evidence,
            "status": "pending_owner_confirm",
            "proposed_by": proposed_by,
            "created_at": created_at,
        }
        return format_contract(
            result=f"Candidate {cid} quarantined as pending_owner_confirm.",
            proof=[f"candidate_id={cid}", "status=pending_owner_confirm", f"proposed_by={proposed_by}"],
            decision_needed=f"Review and approve or drop {cid}.",
            candidate=candidate,
        )

    def _count_pending(self) -> int:
        row = self._exec(
            "SELECT COUNT(*) AS c FROM loop.ops_brief_candidates WHERE status = 'pending_owner_confirm'"
        ).fetchone()
        return int(row["c"]) if row else 0

    def list_candidates(self, limit: int = MAX_DIGEST_CANDIDATES) -> dict[str, Any]:
        """Return strictly < 5 (max 4) pending_owner_confirm candidates for the owner digest."""
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 1:
            raise OpsBriefInvalidError("limit must be an integer >= 1")
        capped = min(limit, MAX_DIGEST_CANDIDATES)
        rows_raw = self._exec(
            """
            SELECT candidate_id, summary, source, evidence_json, status, proposed_by, created_at
            FROM loop.ops_brief_candidates
            WHERE status = 'pending_owner_confirm'
            ORDER BY created_at ASC
            LIMIT %s
            """,
            (capped,),
        ).fetchall()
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
            for r in rows_raw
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

        existing = self._exec(
            "SELECT candidate_id, status, proposed_by FROM loop.ops_brief_candidates WHERE candidate_id = %s",
            (cid,),
        ).fetchone()
        if existing is None:
            raise OpsBriefNotFoundError(f"candidate not found: {cid}")
        if existing["status"] != "pending_owner_confirm":
            raise OpsBriefConflictError(f"candidate already decided: {cid} ({existing['status']})")
        if dec == "approve" and _normalize_actor(actor) == _normalize_actor(str(existing["proposed_by"])):
            raise OpsBriefForbiddenError("self_approval_forbidden")

        new_status = "approved" if dec == "approve" else "dropped"
        decided_at = _ops_now_iso()
        cur = self._exec(
            """
            UPDATE loop.ops_brief_candidates
            SET status = %s, decided_at = %s, decided_by = %s, decision_note = %s
            WHERE candidate_id = %s AND status = 'pending_owner_confirm'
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

    def build_brief(self) -> dict[str, Any]:
        """Return blunt ops triage brief strictly under [Result | Proof | Decision Needed]."""
        quarantine_count = self._count_pending()
        node_row = self._exec("SELECT COUNT(*) AS c FROM loop.ops_brief_nodes").fetchone()
        edge_row = self._exec("SELECT COUNT(*) AS c FROM loop.ops_brief_edges").fetchone()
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
                f"postgres_fts_nodes={nodes_count}",
                f"postgres_edges={edges_count}",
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


# ---------------------------------------------------------------------------
# 10. Box Score (loop.run_receipts)
# ---------------------------------------------------------------------------


class PgBoxScoreStore(_PgBase):
    """PostgreSQL 16 backing for `BoxScoreStore`."""

    @staticmethod
    def _row_to_receipt(row: Mapping[str, Any]) -> RunReceipt:
        return RunReceipt(
            receipt_id=row["receipt_id"],
            run_id=row["run_id"],
            agent_id=row["agent_id"],
            config_hash=row["config_hash"],
            task_class=row["task_class"],
            claimed_done=bool(row["claimed_done"]),
            verified_done=bool(row["verified_done"]),
            first_pass_ci=bool(row["first_pass_ci"]),
            builder_family=row["builder_family"],
            verifier_family=row["verifier_family"],
            verifier_verdict=row["verifier_verdict"],
            wall_clock_sec=float(row["wall_clock_sec"]),
            tokens_used=None if row["tokens_used"] is None else int(row["tokens_used"]),
            cost_usd=None if row["cost_usd"] is None else float(row["cost_usd"]),
            actor=row["actor"],
            recorded_at=row["recorded_at"],
        )

    def record_receipt(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]:
        clean = validate_receipt_payload(payload)
        receipt = RunReceipt(
            receipt_id=f"rcpt-{uuid.uuid4().hex[:16]}",
            run_id=clean["run_id"],
            agent_id=clean["agent_id"],
            config_hash=clean["config_hash"],
            task_class=clean["task_class"],
            claimed_done=clean["claimed_done"],
            verified_done=clean["verified_done"],
            first_pass_ci=clean["first_pass_ci"],
            builder_family=clean["builder_family"],
            verifier_family=clean["verifier_family"],
            verifier_verdict=clean["verifier_verdict"],
            wall_clock_sec=clean["wall_clock_sec"],
            tokens_used=clean["tokens_used"],
            cost_usd=clean["cost_usd"],
            actor=actor,
            recorded_at=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        )
        deduplicated = False
        canary_triggered: dict[str, Any] | None = None
        try:
            prev_row = self._exec(
                """
                SELECT config_hash FROM loop.run_receipts
                WHERE agent_id = %s AND task_class = %s
                ORDER BY id DESC LIMIT 1
                """,
                (receipt.agent_id, receipt.task_class),
            ).fetchone()
            self._exec(
                """
                INSERT INTO loop.run_receipts (
                  receipt_id, run_id, agent_id, config_hash, task_class,
                  claimed_done, verified_done, first_pass_ci,
                  builder_family, verifier_family, verifier_verdict,
                  wall_clock_sec, tokens_used, cost_usd, actor, recorded_at
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    receipt.receipt_id, receipt.run_id, receipt.agent_id, receipt.config_hash,
                    receipt.task_class, int(receipt.claimed_done), int(receipt.verified_done),
                    int(receipt.first_pass_ci), receipt.builder_family, receipt.verifier_family,
                    receipt.verifier_verdict, receipt.wall_clock_sec, receipt.tokens_used,
                    receipt.cost_usd, receipt.actor, receipt.recorded_at,
                ),
            )
            if prev_row is not None and prev_row["config_hash"] != receipt.config_hash:
                canary_id = f"cnry-{uuid.uuid4().hex[:16]}"
                self._exec(
                    """
                    INSERT INTO loop.canary_runs (
                      canary_id, agent_id, task_class, previous_config_hash,
                      config_hash, trigger_reason, status, sample_size, recorded_at
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        canary_id, receipt.agent_id, receipt.task_class, prev_row["config_hash"],
                        receipt.config_hash, "config_hash_changed", "triggered", 0, receipt.recorded_at,
                    ),
                )
                canary_triggered = {
                    "canary_id": canary_id,
                    "agent_id": receipt.agent_id,
                    "task_class": receipt.task_class,
                    "previous_config_hash": prev_row["config_hash"],
                    "config_hash": receipt.config_hash,
                    "trigger_reason": "config_hash_changed",
                    "status": "triggered",
                    "sample_size": 0,
                    "recorded_at": receipt.recorded_at,
                }
        except CheckpointError:
            if receipt.run_id is None:
                raise
            existing = self._exec("SELECT * FROM loop.run_receipts WHERE run_id = %s", (receipt.run_id,)).fetchone()
            if existing is None:
                raise
            receipt = self._row_to_receipt(existing)
            deduplicated = True
        buckets = self.get_box_scores(agent_id=receipt.agent_id, task_class=receipt.task_class, include_stale=True)["buckets"]
        current_bucket = next(b for b in buckets if b["config_hash"] == receipt.config_hash)
        result: dict[str, Any] = {"receipt": receipt.to_dict(), "bucket": current_bucket, "deduplicated": deduplicated}
        if canary_triggered is not None:
            result["canary_run"] = canary_triggered
        return result

    def list_canary_runs(self, *, agent_id: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        bounded = max(1, min(int(limit), 200))
        if agent_id is not None:
            rows = self._exec(
                """
                SELECT canary_id, agent_id, task_class, previous_config_hash,
                       config_hash, trigger_reason, status, sample_size, recorded_at
                FROM loop.canary_runs WHERE agent_id = %s ORDER BY id DESC LIMIT %s
                """,
                (agent_id, bounded),
            ).fetchall()
        else:
            rows = self._exec(
                """
                SELECT canary_id, agent_id, task_class, previous_config_hash,
                       config_hash, trigger_reason, status, sample_size, recorded_at
                FROM loop.canary_runs ORDER BY id DESC LIMIT %s
                """,
                (bounded,),
            ).fetchall()
        return [
            {
                "canary_id": r["canary_id"],
                "agent_id": r["agent_id"],
                "task_class": r["task_class"],
                "previous_config_hash": r["previous_config_hash"],
                "config_hash": r["config_hash"],
                "trigger_reason": r["trigger_reason"],
                "status": r["status"],
                "sample_size": int(r["sample_size"]),
                "recorded_at": r["recorded_at"],
            }
            for r in rows
        ]

    def update_canary_status(
        self,
        canary_id: str,
        status: str,
        *,
        sample_size: int | None = None,
    ) -> dict[str, Any] | None:
        """Update a ``loop.canary_runs`` row status (``triggered``, ``running``, ``passed``, ``failed``)."""
        allowed_statuses = ("triggered", "running", "passed", "failed")
        norm_status = str(status).strip().lower()
        if norm_status not in allowed_statuses:
            raise BoxScoreInvalid(f"canary status must be one of {', '.join(allowed_statuses)}")
        with self._tx():
            if sample_size is not None:
                cur = self._exec(
                    "UPDATE loop.canary_runs SET status = %s, sample_size = %s WHERE canary_id = %s",
                    (norm_status, max(0, int(sample_size)), canary_id),
                )
            else:
                cur = self._exec(
                    "UPDATE loop.canary_runs SET status = %s WHERE canary_id = %s",
                    (norm_status, canary_id),
                )
            if cur.rowcount == 0:
                return None
            r = self._exec(
                """
                SELECT canary_id, agent_id, task_class, previous_config_hash,
                       config_hash, trigger_reason, status, sample_size, recorded_at
                FROM loop.canary_runs WHERE canary_id = %s
                """,
                (canary_id,),
            ).fetchone()
        if r is None:
            return None
        return {
            "canary_id": r["canary_id"],
            "agent_id": r["agent_id"],
            "task_class": r["task_class"],
            "previous_config_hash": r["previous_config_hash"],
            "config_hash": r["config_hash"],
            "trigger_reason": r["trigger_reason"],
            "status": r["status"],
            "sample_size": int(r["sample_size"]),
            "recorded_at": r["recorded_at"],
        }

    def get_box_scores(
        self,
        *,
        agent_id: str | None = None,
        task_class: str | None = None,
        include_stale: bool = True,
    ) -> dict[str, Any]:
        clauses: list[str] = []
        params: list[Any] = []
        if agent_id is not None:
            clauses.append("agent_id = %s")
            params.append(agent_id)
        if task_class is not None:
            clauses.append("task_class = %s")
            params.append(task_class)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        latest_rows = self._exec(
            f"""
            SELECT DISTINCT ON (agent_id, task_class) agent_id, task_class, config_hash
            FROM loop.run_receipts {where}
            ORDER BY agent_id, task_class, id DESC
            """,
            tuple(params),
        ).fetchall()
        rows = self._exec(
            f"""
            SELECT
              agent_id, task_class, config_hash,
              COUNT(*) AS sample_size,
              SUM(claimed_done) AS claimed_done_count,
              SUM(verified_done) AS verified_done_count,
              SUM(first_pass_ci) AS first_pass_ci_count,
              SUM(CASE WHEN verifier_verdict = 'PASS' THEN 1 ELSE 0 END) AS verifier_pass_count,
              AVG(wall_clock_sec) AS avg_wall_clock_sec,
              SUM(tokens_used) AS total_tokens_used,
              COUNT(tokens_used) AS tokens_reported_count,
              SUM(cost_usd) AS total_cost_usd,
              COUNT(cost_usd) AS cost_reported_count,
              MIN(recorded_at) AS first_recorded_at,
              MAX(recorded_at) AS last_recorded_at,
              MAX(id) AS max_id
            FROM loop.run_receipts {where}
            GROUP BY agent_id, task_class, config_hash
            ORDER BY agent_id ASC, task_class ASC, max_id DESC
            """,
            tuple(params),
        ).fetchall()
        latest_config = {(r["agent_id"], r["task_class"]): r["config_hash"] for r in latest_rows}
        buckets: list[dict[str, Any]] = []
        for r in rows:
            stale = latest_config.get((r["agent_id"], r["task_class"])) != r["config_hash"]
            if stale and not include_stale:
                continue
            sample_size = int(r["sample_size"])
            first_pass = int(r["first_pass_ci_count"])
            vpass = int(r["verifier_pass_count"])
            cost_n = int(r["cost_reported_count"])
            tok_n = int(r["tokens_reported_count"])
            total_cost = round(float(r["total_cost_usd"]), 6) if cost_n > 0 else None
            avg_cost = round(total_cost / cost_n, 6) if total_cost is not None else None
            buckets.append(
                {
                    "agent_id": r["agent_id"],
                    "task_class": r["task_class"],
                    "config_hash": r["config_hash"],
                    "stale": stale,
                    "sample_size": sample_size,
                    "claimed_done_count": int(r["claimed_done_count"]),
                    "verified_done_count": int(r["verified_done_count"]),
                    "first_pass_ci_count": first_pass,
                    "verifier_pass_count": vpass,
                    "first_pass_ci_pct": _compute_pct(first_pass, sample_size),
                    "verifier_pass_pct": _compute_pct(vpass, sample_size),
                    "avg_wall_clock_sec": round(float(r["avg_wall_clock_sec"]), 3),
                    "total_tokens_used": int(r["total_tokens_used"]) if tok_n > 0 else None,
                    "tokens_reported_count": tok_n,
                    "total_cost_usd": total_cost,
                    "avg_cost_usd": avg_cost,
                    "cost_reported_count": cost_n,
                    "first_recorded_at": r["first_recorded_at"],
                    "last_recorded_at": r["last_recorded_at"],
                }
            )
        return {
            "buckets": buckets,
            "count": len(buckets),
            "min_sample_for_pct": MIN_SAMPLE_FOR_PCT,
            "canary_runs": self.list_canary_runs(agent_id=agent_id, limit=25),
            "filters": {"agent_id": agent_id, "task_class": task_class, "include_stale": include_stale},
        }


# ---------------------------------------------------------------------------
# 11. Studio Layout (loop.studio_room_layouts, loop.studio_room_history)
# ---------------------------------------------------------------------------


class PgStudioLayoutStore(_PgBase):
    """PostgreSQL 16 backing for `StudioLayoutStore`."""

    def _load_room(self, room_id: str) -> tuple[int, list[dict[str, Any]], str | None]:
        row = self._exec(
            "SELECT revision, widgets_json, updated_at FROM loop.studio_room_layouts WHERE room_id = %s",
            (room_id,),
        ).fetchone()
        if row is None:
            return 0, [], None
        return int(row["revision"]), json.loads(row["widgets_json"]), str(row["updated_at"])

    def _history_depth(self, room_id: str) -> int:
        row = self._exec(
            "SELECT COUNT(*) AS n FROM loop.studio_room_history WHERE room_id = %s",
            (room_id,),
        ).fetchone()
        return int(row["n"]) if row else 0

    def _save_with_history(
        self, room_id: str, prev_rev: int, prev_widgets: list[dict[str, Any]], new_widgets: list[dict[str, Any]]
    ) -> dict[str, Any]:
        now = _studio_now_iso()
        new_rev = prev_rev + 1
        with self._lock, self._db.transaction():
            self._db.execute(
                "INSERT INTO loop.studio_room_history (room_id, revision, widgets_json, created_at)"
                " VALUES (%s, %s, %s, %s)",
                (room_id, prev_rev, json.dumps(prev_widgets, sort_keys=True, separators=(",", ":")), now),
            )
            self._db.execute(
                """
                DELETE FROM loop.studio_room_history
                WHERE room_id = %s AND id NOT IN (
                  SELECT id FROM loop.studio_room_history WHERE room_id = %s ORDER BY id DESC LIMIT %s
                )
                """,
                (room_id, room_id, _STUDIO_MAX_HISTORY),
            )
            self._db.execute(
                """
                INSERT INTO loop.studio_room_layouts (room_id, revision, widgets_json, updated_at)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (room_id) DO UPDATE SET
                  revision = EXCLUDED.revision,
                  widgets_json = EXCLUDED.widgets_json,
                  updated_at = EXCLUDED.updated_at
                """,
                (room_id, new_rev, json.dumps(new_widgets, sort_keys=True, separators=(",", ":")), now),
            )
        return {
            "room_id": room_id,
            "revision": new_rev,
            "widgets": new_widgets,
            "history_depth": self._history_depth(room_id),
            "updated_at": now,
        }

    def list_widgets(self, room_id: str) -> dict[str, Any]:
        rid = _studio_check_slug(room_id, "room_id")
        rev, widgets, updated_at = self._load_room(rid)
        return {"room_id": rid, "revision": rev, "widgets": widgets, "history_depth": self._history_depth(rid), "updated_at": updated_at}

    def add_widget(self, room_id: str, widget: dict[str, Any]) -> dict[str, Any]:
        rid = _studio_check_slug(room_id, "room_id")
        clean = _studio_validate_widget(widget)
        rev, widgets, _ = self._load_room(rid)
        if len(widgets) >= _STUDIO_MAX_WIDGETS:
            raise StudioLayoutInvalid(f"room cannot exceed {_STUDIO_MAX_WIDGETS} widgets")
        if any(w["id"] == clean["id"] for w in widgets):
            raise StudioLayoutInvalid(f"widget id already exists: {clean['id']}")
        return self._save_with_history(rid, rev, widgets, [*widgets, clean])

    def move_resize_widget(self, room_id: str, widget_id: str, x: int, y: int, w: int, h: int) -> dict[str, Any]:
        rid = _studio_check_slug(room_id, "room_id")
        wid = _studio_check_slug(widget_id, "widget_id")
        xi, yi, wi, hi = _studio_validate_bounds(x, y, w, h)
        rev, widgets, _ = self._load_room(rid)
        found = False
        updated: list[dict[str, Any]] = []
        for item in widgets:
            if item["id"] == wid:
                found = True
                updated.append({**item, "x": xi, "y": yi, "w": wi, "h": hi})
            else:
                updated.append(item)
        if not found:
            raise StudioWidgetNotFound(wid)
        return self._save_with_history(rid, rev, widgets, updated)

    def remove_widget(self, room_id: str, widget_id: str) -> dict[str, Any]:
        rid = _studio_check_slug(room_id, "room_id")
        wid = _studio_check_slug(widget_id, "widget_id")
        rev, widgets, _ = self._load_room(rid)
        updated = [item for item in widgets if item["id"] != wid]
        if len(updated) == len(widgets):
            raise StudioWidgetNotFound(wid)
        return self._save_with_history(rid, rev, widgets, updated)

    def set_widget_props(self, room_id: str, widget_id: str, props: dict[str, Any]) -> dict[str, Any]:
        rid = _studio_check_slug(room_id, "room_id")
        wid = _studio_check_slug(widget_id, "widget_id")
        clean_props = _studio_validate_props(props)
        rev, widgets, _ = self._load_room(rid)
        found = False
        updated: list[dict[str, Any]] = []
        for item in widgets:
            if item["id"] == wid:
                found = True
                updated.append({**item, "props": clean_props})
            else:
                updated.append(item)
        if not found:
            raise StudioWidgetNotFound(wid)
        return self._save_with_history(rid, rev, widgets, updated)

    def undo_layout(self, room_id: str) -> dict[str, Any]:
        rid = _studio_check_slug(room_id, "room_id")
        with self._lock, self._db.transaction():
            last = self._exec(
                "SELECT id, widgets_json FROM loop.studio_room_history"
                " WHERE room_id = %s ORDER BY id DESC LIMIT 1",
                (rid,),
            ).fetchone()
            rev, widgets, updated_at = self._load_room(rid)
            if last is None:
                return {
                    "room_id": rid,
                    "revision": rev,
                    "widgets": widgets,
                    "history_depth": 0,
                    "undone": False,
                    "updated_at": updated_at,
                }
            restored = json.loads(last["widgets_json"])
            new_rev = rev + 1
            now = _studio_now_iso()
            self._db.execute("DELETE FROM loop.studio_room_history WHERE id = %s", (last["id"],))
            self._db.execute(
                """
                INSERT INTO loop.studio_room_layouts (room_id, revision, widgets_json, updated_at)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (room_id) DO UPDATE SET
                  revision = EXCLUDED.revision,
                  widgets_json = EXCLUDED.widgets_json,
                  updated_at = EXCLUDED.updated_at
                """,
                (rid, new_rev, last["widgets_json"], now),
            )
        return {
            "room_id": rid,
            "revision": new_rev,
            "widgets": restored,
            "history_depth": self._history_depth(rid),
            "undone": True,
            "updated_at": now,
        }

    def dispatch_op(self, room_id: str, body: Any) -> dict[str, Any]:
        if not isinstance(body, dict):
            raise StudioLayoutInvalid("body must be a JSON object")
        op = body.get("op")
        if not isinstance(op, str) or op not in _STUDIO_ALLOWED_OPS:
            raise StudioLayoutInvalid(f"op must be one of: {', '.join(sorted(_STUDIO_ALLOWED_OPS))}")
        if op == "add_widget":
            return self.add_widget(room_id, body.get("widget"))
        if op == "move_resize_widget":
            return self.move_resize_widget(
                room_id,
                body.get("widget_id"),
                body.get("x"),
                body.get("y"),
                body.get("w"),
                body.get("h"),
            )
        if op == "remove_widget":
            return self.remove_widget(room_id, body.get("widget_id"))
        if op == "set_widget_props":
            return self.set_widget_props(room_id, body.get("widget_id"), body.get("props"))
        return self.undo_layout(room_id)


# ---------------------------------------------------------------------------
# 12. Tool Mastery (loop.tool_mastery_cards)
# ---------------------------------------------------------------------------


class PgToolMasteryStore(_PgBase):
    """PostgreSQL 16 backing for `ToolMasteryStore`."""

    @staticmethod
    def _row_to_card(row: Mapping[str, Any]) -> dict[str, Any]:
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

    def plan(
        self,
        tool_name: str,
        *,
        source_url: str | None = None,
        description: str | None = None,
        capabilities: list[str] | None = None,
        verdict: str = "PENDING",
    ) -> dict[str, Any]:
        if not isinstance(tool_name, str) or not _TM_NAME_RE.fullmatch(tool_name.strip()):
            raise ToolMasteryInvalid("tool_name must match ^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
        clean_name = tool_name.strip()
        _tm_reject_secret(clean_name, "tool_name")
        clean_url = source_url.strip() or None if isinstance(source_url, str) else None
        if clean_url:
            _tm_reject_secret(clean_url, "source_url")
        clean_desc = (description or f"Automated mastery skill draft for {clean_name}.").strip()
        _tm_reject_secret(clean_desc, "description")
        clean_caps = [str(c).strip() for c in (capabilities or [])]
        clean_verdict = verdict.strip().upper()
        if clean_verdict not in _TM_VERDICTS:
            raise ToolMasteryInvalid(f"verdict must be one of {sorted(_TM_VERDICTS)}")
        if clean_verdict == "PASS":
            raise ToolMasteryInvalid("verdict='PASS' requires recorded stage evidence")
        stages = [
            {"stage": "ingest", "status": "planned", "summary": f"Ingest docs/schema for {clean_name}"},
            {"stage": "sandbox_probe", "status": "planned", "summary": f"Probe {clean_name} in isolated sandbox"},
            {"stage": "distill_skill", "status": "planned", "summary": f"Distill SKILL.md draft (<= {MAX_SKILL_MD_LINES} lines)"},
            {"stage": "verdict_card", "status": "planned", "summary": f"Record capability verdict ({clean_verdict})"},
        ]
        skill_md_draft = build_skill_md_draft(
            clean_name, clean_desc, capabilities=clean_caps, source_url=clean_url, verdict=clean_verdict
        )
        config_hash = _tm_config_hash(clean_name, clean_url, clean_desc, clean_caps, clean_verdict)
        now = _tm_utc_now()
        card_id = f"tmc-{uuid.uuid4().hex[:16]}"
        row = self._exec(
            """
            INSERT INTO loop.tool_mastery_cards
              (id, tool_name, source_url, stages_json, verdict, skill_md_draft, config_hash, created_at, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING *
            """,
            (card_id, clean_name, clean_url, json.dumps(stages, separators=(",", ":")), clean_verdict, skill_md_draft, config_hash, now, now),
        ).fetchone()
        return self._row_to_card(row)

    def list_cards(
        self, *, tool_name: str | None = None, verdict: str | None = None, limit: int = _TM_LIST_DEFAULT
    ) -> list[dict[str, Any]]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= _TM_LIST_MAX:
            raise ToolMasteryInvalid(f"limit must be an integer from 1 to {_TM_LIST_MAX}")
        clauses: list[str] = []
        params: list[Any] = []
        if tool_name is not None:
            clauses.append("tool_name = %s")
            params.append(tool_name)
        if verdict is not None:
            v = verdict.strip().upper()
            if v not in _TM_VERDICTS:
                raise ToolMasteryInvalid(f"verdict must be one of {sorted(_TM_VERDICTS)}")
            clauses.append("verdict = %s")
            params.append(v)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        params.append(limit)
        rows = self._exec(
            f"SELECT * FROM loop.tool_mastery_cards {where} ORDER BY created_at DESC LIMIT %s",
            tuple(params),
        ).fetchall()
        return [self._row_to_card(r) for r in rows]

    def get_card(self, card_id: str) -> dict[str, Any] | None:
        row = self._exec("SELECT * FROM loop.tool_mastery_cards WHERE id = %s", (card_id,)).fetchone()
        return self._row_to_card(row) if row is not None else None


# ---------------------------------------------------------------------------
# 13. Trigger Bus (loop.trigger_events)
# ---------------------------------------------------------------------------


class PgTriggerBus(_PgBase):
    """PostgreSQL 16 backing for `TriggerBus`."""

    def __init__(self, dsn: str, *, env_name: str = DSN_ENV, create_tables: bool = True) -> None:
        super().__init__(dsn, env_name=env_name, create_tables=create_tables)
        self._subscribers: dict[str, list[Subscriber]] = {}

    def subscribe(self, event_type: str, callback: Subscriber) -> None:
        if event_type != "*":
            event_type = validate_event_type(event_type)
        with self._lock:
            self._subscribers.setdefault(event_type, []).append(callback)

    def emit(self, event_type: str, payload: dict[str, Any] | None = None, *, actor: str | None = None) -> dict[str, Any]:
        clean = validate_emit_payload({"event_type": event_type, "payload": payload})
        ev_type = clean["event_type"]
        event_id = f"tevt-{uuid.uuid4().hex[:16]}"
        created_at = _tb_utc_now()
        start = time.perf_counter()
        self._exec(
            """
            INSERT INTO loop.trigger_events (
              event_id, event_type, payload_json, actor,
              dispatched_subscribers, failed_subscribers, dispatch_ms, created_at
            ) VALUES (%s, %s, %s, %s, 0, 0, 0.0, %s)
            """,
            (event_id, ev_type, clean["payload_json"], actor, created_at),
        )
        with self._lock:
            callbacks = list(self._subscribers.get(ev_type, ())) + list(self._subscribers.get("*", ()))
        record = {
            "event_id": event_id,
            "event_type": ev_type,
            "payload": clean["payload"],
            "actor": actor,
            "created_at": created_at,
        }
        dispatched = failed = 0
        for cb in callbacks:
            try:
                cb(record)
                dispatched += 1
            except Exception:  # noqa: BLE001 - isolate subscriber errors
                failed += 1
        dispatch_ms = round((time.perf_counter() - start) * 1000.0, 3)
        self._exec(
            "UPDATE loop.trigger_events SET dispatched_subscribers = %s, failed_subscribers = %s,"
            " dispatch_ms = %s WHERE event_id = %s",
            (dispatched, failed, dispatch_ms, event_id),
        )
        return {
            "event_id": event_id,
            "event_type": ev_type,
            "dispatched_subscribers": dispatched,
            "failed_subscribers": failed,
            "dispatch_ms": dispatch_ms,
            "created_at": created_at,
        }

    def list_recent(self, *, event_type: str | None = None, limit: int = _TB_LIST_DEFAULT) -> dict[str, Any]:
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= _TB_LIST_MAX:
            raise TriggerBusInvalid(f"limit must be an integer from 1 to {_TB_LIST_MAX}")
        if event_type is not None:
            event_type = validate_event_type(event_type)
            rows = self._exec(
                "SELECT * FROM loop.trigger_events WHERE event_type = %s ORDER BY created_at DESC LIMIT %s",
                (event_type, limit),
            ).fetchall()
        else:
            rows = self._exec(
                "SELECT * FROM loop.trigger_events ORDER BY created_at DESC LIMIT %s",
                (limit,),
            ).fetchall()
        events = [
            {
                "event_id": r["event_id"],
                "event_type": r["event_type"],
                "payload": json.loads(r["payload_json"]),
                "actor": r["actor"],
                "dispatched_subscribers": int(r["dispatched_subscribers"]),
                "failed_subscribers": int(r["failed_subscribers"]),
                "dispatch_ms": float(r["dispatch_ms"]),
                "created_at": r["created_at"],
            }
            for r in rows
        ]
        return {"events": events, "count": len(events), "limit": limit, "filters": {"event_type": event_type}}


# ---------------------------------------------------------------------------
# 14. A11 Agent Governance (W58-S1a)
# ---------------------------------------------------------------------------


class PgAgentGovernanceStore(_PgBase):
    """PostgreSQL 16 backing for `AgentGovernanceStore`."""

    def _insert_event(
        self, agent_id: str, event_type: str, detail: dict[str, Any], actor: str, recorded_at: str | None = None
    ) -> dict[str, Any]:
        event_id = f"gov-{uuid.uuid4().hex[:16]}"
        ts = recorded_at or _gov_utc_now()
        self._exec(
            """
            INSERT INTO loop.agent_governance_events (event_id, agent_id, event_type, detail_json, actor, recorded_at)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (event_id, agent_id, event_type, json.dumps(detail, sort_keys=True), actor, ts),
        )
        return {
            "event_id": event_id,
            "agent_id": agent_id,
            "event_type": event_type,
            "detail": detail,
            "actor": actor,
            "recorded_at": ts,
        }

    def record_event(
        self, agent_id: str, event_type: str, detail: dict[str, Any], *, actor: str = "system"
    ) -> dict[str, Any]:
        aid = _gov_validate_agent_id(agent_id)
        etype = _gov_clean_str(event_type, "event_type", max_len=64)
        who = _gov_clean_str(actor, "actor", max_len=128)
        return self._insert_event(aid, etype, detail, who)

    def list_events(self, *, agent_id: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        bounded = max(1, min(int(limit), 200))
        if agent_id is not None:
            aid = _gov_validate_agent_id(agent_id)
            rows = self._exec(
                """
                SELECT event_id, agent_id, event_type, detail_json, actor, recorded_at
                FROM loop.agent_governance_events WHERE agent_id = %s
                ORDER BY recorded_at DESC LIMIT %s
                """,
                (aid, bounded),
            ).fetchall()
        else:
            rows = self._exec(
                """
                SELECT event_id, agent_id, event_type, detail_json, actor, recorded_at
                FROM loop.agent_governance_events ORDER BY recorded_at DESC LIMIT %s
                """,
                (bounded,),
            ).fetchall()
        return [
            {
                "event_id": r["event_id"],
                "agent_id": r["agent_id"],
                "event_type": r["event_type"],
                "detail": json.loads(r["detail_json"]),
                "actor": r["actor"],
                "recorded_at": r["recorded_at"],
            }
            for r in rows
        ]

    def list_anti_resume(self, agent_id: str) -> list[dict[str, Any]]:
        aid = _gov_validate_agent_id(agent_id)
        rows = self._exec(
            """
            SELECT id, agent_id, domain, reason, counter_check, hard_exclusion, created_by, created_at
            FROM loop.agent_anti_resume WHERE agent_id = %s ORDER BY created_at DESC
            """,
            (aid,),
        ).fetchall()
        return [
            {
                "id": r["id"],
                "agent_id": r["agent_id"],
                "domain": r["domain"],
                "failure_mode": r["domain"],
                "reason": r["reason"],
                "counter_check": r["counter_check"],
                "hard_exclusion": bool(r["hard_exclusion"]),
                "created_by": r["created_by"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]

    def add_anti_resume(self, agent_id: str, payload: Any, *, actor: str = "operator") -> dict[str, Any]:
        aid = _gov_validate_agent_id(agent_id)
        clean = _gov_validate_anti_resume(payload)
        who = _gov_clean_str(actor, "actor", max_len=128)
        item_id = f"ar-{uuid.uuid4().hex[:16]}"
        created_at = _gov_utc_now()
        self._exec(
            """
            INSERT INTO loop.agent_anti_resume (
              id, agent_id, domain, reason, counter_check, hard_exclusion, created_by, created_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (item_id, aid, clean["domain"], clean["reason"], clean["counter_check"], int(clean["hard_exclusion"]), who, created_at),
        )
        self._insert_event(
            aid, "anti_resume_added",
            {"id": item_id, "domain": clean["domain"], "hard_exclusion": clean["hard_exclusion"]}, who, created_at,
        )
        return {
            "id": item_id,
            "agent_id": aid,
            "domain": clean["domain"],
            "failure_mode": clean["domain"],
            "reason": clean["reason"],
            "counter_check": clean["counter_check"],
            "hard_exclusion": clean["hard_exclusion"],
            "created_by": who,
            "created_at": created_at,
        }

    def list_peer_reviews(self, agent_id: str) -> list[dict[str, Any]]:
        aid = _gov_validate_agent_id(agent_id)
        rows = self._exec(
            """
            SELECT id, agent_id, reviewer_id, reviewer_family, artifact_hash, verdict, summary, created_at
            FROM loop.agent_peer_reviews WHERE agent_id = %s ORDER BY created_at DESC
            """,
            (aid,),
        ).fetchall()
        return [dict(r) for r in rows]

    def add_peer_review(self, agent_id: str, payload: Any, *, actor: str = "operator") -> dict[str, Any]:
        aid = _gov_validate_agent_id(agent_id)
        clean = _gov_validate_peer_review(payload)
        who = _gov_clean_str(actor, "actor", max_len=128)
        review_id = f"pr-{uuid.uuid4().hex[:16]}"
        created_at = _gov_utc_now()
        self._exec(
            """
            INSERT INTO loop.agent_peer_reviews (
              id, agent_id, reviewer_id, reviewer_family, artifact_hash, verdict, summary, created_at
            ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (review_id, aid, clean["reviewer_id"], clean["reviewer_family"], clean["artifact_hash"], clean["verdict"], clean["summary"], created_at),
        )
        self._insert_event(
            aid, "peer_review_added",
            {"id": review_id, "reviewer_id": clean["reviewer_id"], "artifact_hash": clean["artifact_hash"], "verdict": clean["verdict"]},
            who, created_at,
        )
        return {
            "id": review_id,
            "agent_id": aid,
            "reviewer_id": clean["reviewer_id"],
            "reviewer_family": clean["reviewer_family"],
            "artifact_hash": clean["artifact_hash"],
            "verdict": clean["verdict"],
            "summary": clean["summary"],
            "created_at": created_at,
        }

    def list_channels(self, agent_id: str) -> list[dict[str, Any]]:
        aid = _gov_validate_agent_id(agent_id)
        rows = self._exec(
            """
            SELECT agent_id, channel_type, target, mode, enabled, updated_at
            FROM loop.agent_channel_bindings WHERE agent_id = %s ORDER BY channel_type ASC, target ASC
            """,
            (aid,),
        ).fetchall()
        return [
            {
                "agent_id": r["agent_id"],
                "channel_type": r["channel_type"],
                "target": r["target"],
                "mode": r["mode"],
                "enabled": bool(r["enabled"]),
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]

    def replace_channels(self, agent_id: str, payload: Any, *, actor: str = "operator") -> list[dict[str, Any]]:
        aid = _gov_validate_agent_id(agent_id)
        channels = _gov_validate_channels(payload)
        who = _gov_clean_str(actor, "actor", max_len=128)
        updated_at = _gov_utc_now()
        with self._lock, self._db.transaction():
            self._exec("DELETE FROM loop.agent_channel_bindings WHERE agent_id = %s", (aid,))
            for ch in channels:
                self._exec(
                    """
                    INSERT INTO loop.agent_channel_bindings (agent_id, channel_type, target, mode, enabled, updated_at)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (aid, ch["channel_type"], ch["target"], ch["mode"], int(ch["enabled"]), updated_at),
                )
            self._insert_event(aid, "channels_updated", {"count": len(channels)}, who, updated_at)
        return [
            {
                "agent_id": aid,
                "channel_type": ch["channel_type"],
                "target": ch["target"],
                "mode": ch["mode"],
                "enabled": ch["enabled"],
                "updated_at": updated_at,
            }
            for ch in channels
        ]

    def get_stop_state(self, agent_id: str) -> dict[str, Any]:
        aid = _gov_validate_agent_id(agent_id)
        row = self._exec(
            "SELECT agent_id, state, halted_boxes, updated_by, updated_at FROM loop.agent_stop_states WHERE agent_id = %s",
            (aid,),
        ).fetchone()
        if row is None:
            return {"agent_id": aid, "state": "running", "halted_boxes": 0, "updated_by": None, "updated_at": None}
        return {
            "agent_id": row["agent_id"],
            "state": row["state"],
            "halted_boxes": int(row["halted_boxes"]),
            "updated_by": row["updated_by"],
            "updated_at": row["updated_at"],
        }

    def set_stop_state(
        self, agent_id: str, state: str, *, halted_boxes: int = 0, actor: str = "operator"
    ) -> dict[str, Any]:
        aid = _gov_validate_agent_id(agent_id)
        normalized = _gov_validate_stop_state({"state": state})
        who = _gov_clean_str(actor, "actor", max_len=128)
        recorded_at = _gov_utc_now()
        halted = max(0, int(halted_boxes))
        self._exec(
            """
            INSERT INTO loop.agent_stop_states (agent_id, state, halted_boxes, updated_by, updated_at)
            VALUES (%s, %s, %s, %s, %s)
            ON CONFLICT (agent_id) DO UPDATE SET
              state = EXCLUDED.state,
              halted_boxes = EXCLUDED.halted_boxes,
              updated_by = EXCLUDED.updated_by,
              updated_at = EXCLUDED.updated_at
            """,
            (aid, normalized, halted, who, recorded_at),
        )
        ev = self._insert_event(aid, "emergency_stop", {"state": normalized, "halted_boxes": halted}, who, recorded_at)
        return {
            "agent_id": aid,
            "state": normalized,
            "halted_boxes": halted,
            "audit_id": ev["event_id"],
            "recorded_at": recorded_at,
        }


# ---------------------------------------------------------------------------
# PgXRadarStore (mirrors x_radar.XRadarStore)
# ---------------------------------------------------------------------------


class PgXRadarStore(_PgBase):
    """PostgreSQL 16 store for X Signal Radar cards and actions."""

    def upsert_item(self, card: dict[str, Any]) -> dict[str, Any]:
        from .x_radar import _utc_now_iso

        self._exec(
            """
            INSERT INTO loop.x_radar_items (item_id, bucket, score, url, action, payload_json, created_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (item_id) DO UPDATE SET
                bucket = CASE
                    WHEN loop.x_radar_items.action = 'dismiss_noise' THEN 'noise'
                    ELSE EXCLUDED.bucket
                END,
                score = EXCLUDED.score,
                url = EXCLUDED.url,
                action = COALESCE(EXCLUDED.action, loop.x_radar_items.action),
                payload_json = EXCLUDED.payload_json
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
        return self.get_item(card["item_id"]) or dict(card)

    def get_item(self, item_id: str) -> dict[str, Any] | None:
        row = self._exec(
            "SELECT payload_json, action, bucket FROM loop.x_radar_items WHERE item_id = %s",
            (item_id,),
        ).fetchone()
        if not row:
            return None
        data = json.loads(row["payload_json"])
        data["action"] = row["action"]
        data["bucket"] = row["bucket"]
        return data

    def list_items(self, *, bucket: str = "all", limit: int = 50) -> list[dict[str, Any]]:
        from .x_radar import _VALID_BUCKETS

        safe_limit = max(1, min(200, int(limit)))
        if bucket in _VALID_BUCKETS:
            rows = self._exec(
                "SELECT payload_json, action, bucket FROM loop.x_radar_items "
                "WHERE bucket = %s ORDER BY score DESC, created_at DESC LIMIT %s",
                (bucket, safe_limit),
            ).fetchall()
        else:
            rows = self._exec(
                "SELECT payload_json, action, bucket FROM loop.x_radar_items "
                "ORDER BY score DESC, created_at DESC LIMIT %s",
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
        from .x_radar import _VALID_ACTIONS, export_notebook_markdown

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
        self._exec(
            "UPDATE loop.x_radar_items SET bucket = %s, action = %s, payload_json = %s WHERE item_id = %s",
            (new_bucket, action, json.dumps(item), item_id),
        )
        return item


# ---------------------------------------------------------------------------
# Factory API
# ---------------------------------------------------------------------------

_PG_STORE_CLASSES: dict[str, type[Any]] = {
    "preferences": PgPreferencesStore,
    "decision_cards": PgPreferencesStore,
    "intake": PgIntakeStore,
    "capability_gaps": PgCapabilityGapStore,
    "harness_events": PgHarnessEventsStore,
    "box_exec": PgBoxExecStore,
    "step_timing": PgStepTimingStore,
    "pr_roti": PgPrRotiStore,
    "ops_brief": PgOpsBriefStore,
    "box_score": PgBoxScoreStore,
    "studio_layout": PgStudioLayoutStore,
    "tool_mastery": PgToolMasteryStore,
    "trigger_bus": PgTriggerBus,
    "agent_governance": PgAgentGovernanceStore,
}


def _open_sqlite_store(name: str, sqlite_path: str | Path | None) -> Any:
    path_str = str(sqlite_path) if sqlite_path is not None else ":memory:"
    if name in ("preferences", "decision_cards"):
        from .preferences import PreferencesStore

        if sqlite_path is None:
            return PreferencesStore()
        return PreferencesStore(db_path=path_str)
    if name == "intake":
        from .intake import IntakeStore

        return IntakeStore(path_str)
    if name == "capability_gaps":
        from .capability_gaps import CapabilityGapStore

        return CapabilityGapStore(path_str)
    if name == "harness_events":
        from .harness_events import HarnessEventsStore

        return HarnessEventsStore(path_str)
    if name == "box_exec":
        from .box_exec import BoxExecStore

        return BoxExecStore(path_str)
    if name == "step_timing":
        from .step_timing import StepTimingStore

        return StepTimingStore(path_str)
    if name == "pr_roti":
        from .pr_roti import PrRotiStore

        return PrRotiStore(path_str)
    if name == "ops_brief":
        from .ops_brief import OpsBriefStore

        if sqlite_path is None:
            return OpsBriefStore()
        return OpsBriefStore(db_path=path_str)
    if name == "box_score":
        from .box_score import BoxScoreStore

        return BoxScoreStore(path_str)
    if name == "studio_layout":
        from .studio_api import StudioLayoutStore

        if sqlite_path is None:
            return StudioLayoutStore()
        return StudioLayoutStore(db_path=path_str)
    if name == "tool_mastery":
        from .tool_mastery import ToolMasteryStore

        return ToolMasteryStore(path_str)
    if name == "trigger_bus":
        from .trigger_bus import TriggerBus

        return TriggerBus(path_str)
    if name == "agent_governance":
        from .agent_governance import AgentGovernanceStore

        return AgentGovernanceStore(path_str)
    raise ValueError(f"unknown store name: {name!r}")


def resolve_store(
    name: str,
    *,
    pg_dsn: str | None = None,
    sqlite_path: str | Path | None = None,
    env_name: str = DSN_ENV,
    create_tables: bool = True,
) -> Any:
    """Return the PG-backed store when `pg_dsn` is configured, else the SQLite fallback store."""
    if name not in _PG_STORE_CLASSES:
        raise ValueError(f"unknown store name: {name!r}; expected one of {STORE_NAMES}")
    if pg_dsn:
        cls = _PG_STORE_CLASSES[name]
        return cls(pg_dsn, env_name=env_name, create_tables=create_tables)
    return _open_sqlite_store(name, sqlite_path)


@dataclass(frozen=True)
class PgStoreFactory:
    """Dual-backend store factory honoring `--pg-dsn-env` with zero `/tmp/*.sqlite` fallback."""

    pg_dsn: str | None = None
    env_name: str = DSN_ENV
    sqlite_dir: Path | None = None

    @property
    def is_postgres(self) -> bool:
        return bool(self.pg_dsn)

    @property
    def backend(self) -> str:
        return "postgres" if self.is_postgres else "sqlite"

    @classmethod
    def from_env(
        cls,
        env_name: str = DSN_ENV,
        *,
        environ: Mapping[str, str] | None = None,
        sqlite_dir: str | Path | None = None,
    ) -> PgStoreFactory:
        env = os.environ if environ is None else environ
        raw = env.get(env_name, "").strip() or None
        return cls(pg_dsn=raw, env_name=env_name, sqlite_dir=Path(sqlite_dir) if sqlite_dir else None)

    def store_class(self, name: str) -> type[Any]:
        if name not in _PG_STORE_CLASSES:
            raise ValueError(f"unknown store name: {name!r}")
        if self.is_postgres:
            return _PG_STORE_CLASSES[name]
        raise RuntimeError("sqlite store classes are resolved lazily via open()")

    def open(self, name: str, *, sqlite_path: str | Path | None = None, create_tables: bool = True) -> Any:
        path = sqlite_path
        if path is None and not self.is_postgres and self.sqlite_dir is not None:
            path = self.sqlite_dir / f"{name}.sqlite"
        return resolve_store(
            name,
            pg_dsn=self.pg_dsn,
            sqlite_path=path,
            env_name=self.env_name,
            create_tables=create_tables,
        )
