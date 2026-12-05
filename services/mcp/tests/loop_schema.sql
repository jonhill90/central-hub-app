-- Below these two lines: services/loop-engine/sql/loop_schema.sql, byte for byte, for hub-mcp's tests (spec 0021).
-- hub-mcp reads no other service's files (AGENTS.md rule 9), so it keeps this copy; CI's docs job fails if they differ.
-- loop-engine checkpoints, PostgreSQL 16 (spec 0019). The same tables and columns as the SQLite store in
-- src/loop_engine/checkpoint.py (tests/test_loop_schema_pg.py compares them and loads a real run's rows here).
--
-- Applied by the schema's owner, with `loop-engine migrate --pg-dsn-env VAR` (spec 0021) or
-- psql -v ON_ERROR_STOP=1 -f sql/loop_schema.sql. Applying it again is safe: every statement creates only what is
-- missing (IF NOT EXISTS) or replaces a function, trigger or CHECK constraint with the same text (OR REPLACE, or
-- DROP CONSTRAINT IF EXISTS then ADD), so no row is dropped, and a transaction-level advisory lock makes two
-- migrations at once take turns.
-- The role that owns schema `loop`, and who may read it, are the platform's to grant; this file creates no role.
-- Steps and events are append-only: a trigger refuses UPDATE, DELETE and TRUNCATE. A run row changes only its
-- status, final node, receipt and observed fields, and never leaves DELIVERED or ABORTED. A steer message is consumed
-- once. UNKNOWN (spec 0028) is a run whose end was not observed: it is not final and keeps its slot until reclaimed
-- to FAILED, which a reclaim_freed event records (spec 0031). The usage ledger (spec 0032) is append-only too, as
-- is the retrieval log (spec 0033). No table needs an extension: embeddings are JSON text, so stock PostgreSQL 16
-- applies this file. The workbench tables (spec 0035) are configuration, changed in place, so no trigger guards them;
-- a provider holds only a reference to its key (secret_ref) and a masked hint, never the key.
-- Columns added after a table's first release are added below it with ADD COLUMN IF NOT EXISTS, so a database made
-- by an older file gains them, keeps its rows, and has its columns in the same order as a new one. A cost is NULL
-- when it was not reported, never 0.
-- Removing it: DROP SCHEMA loop CASCADE (export first with pg_dump -n loop).

BEGIN;

-- 0x6c6f6f70 is 'loop' in ASCII: the key every migration of this file waits on.
SELECT pg_advisory_xact_lock(1819242352);

CREATE SCHEMA IF NOT EXISTS loop;

CREATE TABLE IF NOT EXISTS loop.runs (
  run_id         TEXT PRIMARY KEY CHECK (run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  graph_id       TEXT NOT NULL CHECK (length(graph_id) BETWEEN 1 AND 128),
  graph_sha256   TEXT NOT NULL CHECK (graph_sha256 ~ '^[0-9a-f]{64}$'),
  inputs         JSONB NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED', 'UNKNOWN')),
  final_node     TEXT,
  receipt        JSONB,
  receipt_sha256 TEXT CHECK (receipt_sha256 IS NULL OR receipt_sha256 ~ '^[0-9a-f]{64}$'),
  created_at     TIMESTAMPTZ NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL
);
-- Spec 0028: the run's changed files (the collision check's input), and what the engine observed of it.
ALTER TABLE loop.runs
  ADD COLUMN IF NOT EXISTS changed_files_json TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS harness            TEXT CHECK (harness IS NULL OR harness ~ '^[a-z][a-z0-9-]{0,31}$'),
  ADD COLUMN IF NOT EXISTS session_id         TEXT CHECK (session_id IS NULL OR length(session_id) BETWEEN 1 AND 256),
  ADD COLUMN IF NOT EXISTS base_sha           TEXT CHECK (base_sha IS NULL OR base_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  ADD COLUMN IF NOT EXISTS head_sha           TEXT CHECK (head_sha IS NULL OR head_sha ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'),
  ADD COLUMN IF NOT EXISTS cost_usd           NUMERIC(10,6) CHECK (cost_usd IS NULL OR cost_usd >= 0);
-- A table made by an older file has the old status list; this one replaces it with the same text each time.
ALTER TABLE loop.runs DROP CONSTRAINT IF EXISTS runs_status_check;
ALTER TABLE loop.runs ADD CONSTRAINT runs_status_check
  CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED', 'UNKNOWN'));

CREATE TABLE IF NOT EXISTS loop.steps (
  seq                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id               TEXT NOT NULL REFERENCES loop.runs (run_id),
  step_index           INTEGER NOT NULL CHECK (step_index >= 0),
  node_id              TEXT NOT NULL,
  round_num            INTEGER NOT NULL CHECK (round_num >= 1),
  status               TEXT NOT NULL CHECK (status IN ('ok', 'crash', 'timeout', 'malformed')),
  verdict              TEXT CHECK (verdict IN ('PASS', 'FAIL', 'BLOCKED', 'ESCALATE', 'YES', 'NO')),
  output               JSONB NOT NULL,
  reviewed_diff_sha256 TEXT CHECK (reviewed_diff_sha256 IS NULL OR reviewed_diff_sha256 ~ '^[0-9a-f]{64}$'),
  receipt_sha256       TEXT NOT NULL CHECK (receipt_sha256 ~ '^[0-9a-f]{64}$'),
  tokens_in            BIGINT NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out           BIGINT NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  next_node            TEXT,
  created_at           TIMESTAMPTZ NOT NULL
);
ALTER TABLE loop.steps
  ADD COLUMN IF NOT EXISTS cost_usd      NUMERIC(10,6) CHECK (cost_usd IS NULL OR cost_usd >= 0),
  ADD COLUMN IF NOT EXISTS by_model_json TEXT;
CREATE INDEX IF NOT EXISTS steps_run_index ON loop.steps (run_id, step_index);

CREATE TABLE IF NOT EXISTS loop.events (
  event_id   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES loop.runs (run_id),
  kind       TEXT NOT NULL CHECK (kind IN ('created', 'resumed', 'ask', 'answer', 'steer', 'finished',
                                         'collision_override', 'reclaim_freed')),
  node_id    TEXT,
  step_index INTEGER CHECK (step_index IS NULL OR step_index >= 0),
  body       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
-- A table made by an older file has the old kind list; this one replaces it with the same text each time
-- (collision_override, spec 0028; reclaim_freed, spec 0031).
ALTER TABLE loop.events DROP CONSTRAINT IF EXISTS events_kind_check;
ALTER TABLE loop.events ADD CONSTRAINT events_kind_check
  CHECK (kind IN ('created', 'resumed', 'ask', 'answer', 'steer', 'finished', 'collision_override',
                  'reclaim_freed'));
CREATE INDEX IF NOT EXISTS events_run ON loop.events (run_id, event_id);

CREATE TABLE IF NOT EXISTS loop.steer_inbox (
  steer_id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              TEXT NOT NULL REFERENCES loop.runs (run_id),
  message             TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
  created_at          TIMESTAMPTZ NOT NULL,
  consumed_step_index INTEGER CHECK (consumed_step_index IS NULL OR consumed_step_index >= 0),
  consumed_at         TIMESTAMPTZ,
  CHECK ((consumed_step_index IS NULL) = (consumed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS steer_inbox_run ON loop.steer_inbox (run_id, steer_id);

-- Spec 0032: the policy gate's usage ledger, one row per model call, append-only. The same columns as
-- SqliteUsageLedger in src/loop_engine/policy_gate.py. run_id is NULL for a call outside a run; it is not a foreign
-- key, so a run kept in a SQLite file can still be billed here. A cost is NULL when it was not reported, never 0.
CREATE TABLE IF NOT EXISTS loop.usage_ledger (
  usage_id    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  principal   TEXT NOT NULL CHECK (length(principal) BETWEEN 1 AND 128),
  run_id      TEXT CHECK (run_id IS NULL OR run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  model       TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 256),
  tokens_in   INTEGER NOT NULL CHECK (tokens_in >= 0),
  tokens_out  INTEGER NOT NULL CHECK (tokens_out >= 0),
  cost_usd    NUMERIC(10,6) CHECK (cost_usd IS NULL OR cost_usd >= 0),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS usage_ledger_principal_time ON loop.usage_ledger (principal, recorded_at);

-- Spec 0033: documents for retrieval, their chunks, and the log of every search (the citation trail). The same columns
-- as SqliteRagStore in src/loop_engine/rag_store.py. A document is stored once per content_sha256, the key facts-db's
-- evidence.content_sha256 holds. An embedding is a JSON array, or NULL; a search without one says so in the log.
CREATE TABLE IF NOT EXISTS loop.rag_documents (
  doc_id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_ref     TEXT NOT NULL CHECK (length(source_ref) BETWEEN 1 AND 2048),
  content_sha256 TEXT NOT NULL UNIQUE CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  title          TEXT CHECK (title IS NULL OR length(title) BETWEEN 1 AND 512),
  recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS loop.rag_chunks (
  chunk_id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doc_id         BIGINT NOT NULL REFERENCES loop.rag_documents (doc_id),
  chunk_index    INTEGER NOT NULL CHECK (chunk_index >= 0),
  content        TEXT NOT NULL,
  token_count    INTEGER NOT NULL CHECK (token_count >= 0),
  chunk_sha256   TEXT NOT NULL CHECK (chunk_sha256 ~ '^[0-9a-f]{64}$'),
  embedding_json TEXT CHECK (embedding_json IS NULL OR jsonb_typeof(embedding_json::jsonb) = 'array'),
  UNIQUE (doc_id, chunk_index)
);
CREATE INDEX IF NOT EXISTS rag_chunks_fts ON loop.rag_chunks USING GIN (to_tsvector('english', content));

CREATE TABLE IF NOT EXISTS loop.rag_retrievals (
  retrieval_id     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id           TEXT CHECK (run_id IS NULL OR run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  query_text       TEXT NOT NULL CHECK (length(query_text) BETWEEN 1 AND 4000),
  chunk_ids_json   TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(chunk_ids_json::jsonb) = 'array'),
  vector_search_ok BOOLEAN NOT NULL,
  fallback_reason  TEXT,
  recorded_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((vector_search_ok AND fallback_reason IS NULL)
         OR (NOT vector_search_ok AND fallback_reason IS NOT NULL
             AND fallback_reason IN ('no_query_embedding', 'no_chunk_embeddings', 'dimension_mismatch',
                                     'vector_probe_error')))
);
CREATE INDEX IF NOT EXISTS rag_retrievals_run ON loop.rag_retrievals (run_id, retrieval_id);

-- Spec 0035: the workbench's agents, model providers and models, which the web app edits through loop-engine serve.
-- The same columns as SqliteWorkbenchStore in src/loop_engine/workbench.py. Mutable configuration: no append-only
-- trigger. A provider's key is never stored: secret_ref names where it is (an OpenBao path or an environment
-- variable), and key_hint is at most 16 masked characters to tell keys apart.
CREATE TABLE IF NOT EXISTS loop.workbench_agents (
  agent_id             TEXT PRIMARY KEY CHECK (agent_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  display_name         TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  handle               TEXT NOT NULL CHECK (handle ~ '^@[a-z0-9][a-z0-9_-]{0,63}$'),
  role                 TEXT NOT NULL DEFAULT '' CHECK (length(role) <= 500),
  status               TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('running', 'idle', 'paused', 'draft')),
  owner                TEXT NOT NULL DEFAULT 'Jon' CHECK (length(owner) BETWEEN 1 AND 128),
  soul_md              TEXT NOT NULL DEFAULT '' CHECK (length(soul_md) <= 16000),
  rules_json           TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(rules_json::jsonb) = 'array'),
  skills_json          TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(skills_json::jsonb) = 'array'),
  tools_json           TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(tools_json::jsonb) = 'array'),
  primary_model        TEXT CHECK (primary_model IS NULL OR length(primary_model) BETWEEN 1 AND 256),
  fallback_model       TEXT CHECK (fallback_model IS NULL OR length(fallback_model) BETWEEN 1 AND 256),
  rpm_limit            INTEGER NOT NULL DEFAULT 30 CHECK (rpm_limit >= 0),
  daily_tokens_limit   INTEGER NOT NULL DEFAULT 1000000 CHECK (daily_tokens_limit >= 0),
  daily_cost_usd_limit NUMERIC(10,6) CHECK (daily_cost_usd_limit IS NULL OR daily_cost_usd_limit >= 0),
  max_delegation_depth INTEGER NOT NULL DEFAULT 1 CHECK (max_delegation_depth BETWEEN 0 AND 5),
  box_runtime          TEXT NOT NULL DEFAULT 'k8s-job' CHECK (box_runtime IN ('k8s-job', 'container', 'none')),
  box_target           TEXT NOT NULL DEFAULT 'c1' CHECK (box_target IN ('c1', 'talos', 'azure')),
  box_gui_vnc          BOOLEAN NOT NULL DEFAULT FALSE,
  version              INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS loop.workbench_providers (
  provider_id     TEXT PRIMARY KEY CHECK (provider_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  display_name    TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  kind            TEXT NOT NULL CHECK (kind IN ('anthropic', 'openai', 'openai_compatible', 'ollama')),
  base_url        TEXT NOT NULL CHECK (length(base_url) BETWEEN 1 AND 512),
  secret_ref      TEXT CHECK (secret_ref IS NULL OR secret_ref ~ '^(openbao|env):[A-Za-z0-9/_.-]{1,128}$'),
  key_hint        TEXT CHECK (key_hint IS NULL OR length(key_hint) BETWEEN 1 AND 16),
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  status          TEXT NOT NULL DEFAULT 'not_connected'
                  CHECK (status IN ('connected', 'not_connected', 'degraded', 'unknown')),
  latency_ms      INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  last_checked_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- The store's rule again, so a row written around it cannot hold a key either: a reference is an upper-case variable
-- or a path of segments, neither holds a key's prefix or a long hex or token run, and a hint shows at most 6 letters
-- or digits. Replaced with the same text each time.
ALTER TABLE loop.workbench_providers DROP CONSTRAINT IF EXISTS workbench_providers_no_key;
ALTER TABLE loop.workbench_providers ADD CONSTRAINT workbench_providers_no_key CHECK (
  (secret_ref IS NULL
   OR ((secret_ref ~ '^env:[A-Z_][A-Z0-9_]*$' OR secret_ref ~ '^openbao:[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$')
       AND secret_ref !~ '[:/]\.\.?(/|$)'
       AND secret_ref !~* '[:/](sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-)'
       AND secret_ref !~ '[0-9a-fA-F]{32}' AND secret_ref !~ '[A-Za-z0-9+_=-]{40}'))
  AND (key_hint IS NULL
   OR (key_hint !~* '(^|[[:space:]:/=])(sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer[[:space:]])'
       AND length(regexp_replace(key_hint, '[^[:alnum:]]', '', 'g')) <= 6))
);

CREATE TABLE IF NOT EXISTS loop.workbench_models (
  model_id          TEXT PRIMARY KEY CHECK (length(model_id) BETWEEN 1 AND 256),
  provider_id       TEXT NOT NULL REFERENCES loop.workbench_providers (provider_id) ON DELETE CASCADE,
  display_name      TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  context_window    INTEGER CHECK (context_window IS NULL OR context_window > 0),
  capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(capabilities_json::jsonb) = 'array'),
  enabled           BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Spec 0038: a model's price in US dollars a million tokens, NULL when unpriced (never 0 for unknown); a chat call is
-- priced only when both are set.
ALTER TABLE loop.workbench_models
  ADD COLUMN IF NOT EXISTS input_cost_per_mtok  NUMERIC(10,6) CHECK (input_cost_per_mtok IS NULL OR input_cost_per_mtok >= 0),
  ADD COLUMN IF NOT EXISTS output_cost_per_mtok NUMERIC(10,6) CHECK (output_cost_per_mtok IS NULL OR output_cost_per_mtok >= 0);
CREATE INDEX IF NOT EXISTS workbench_models_provider ON loop.workbench_models (provider_id);

CREATE OR REPLACE FUNCTION loop.refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'loop.% is append-only', TG_TABLE_NAME;
END
$$;

CREATE OR REPLACE TRIGGER steps_append_only BEFORE UPDATE OR DELETE ON loop.steps
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER steps_no_truncate BEFORE TRUNCATE ON loop.steps
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON loop.events
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER events_no_truncate BEFORE TRUNCATE ON loop.events
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER steer_inbox_no_delete BEFORE DELETE ON loop.steer_inbox
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER steer_inbox_no_truncate BEFORE TRUNCATE ON loop.steer_inbox
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER runs_no_delete BEFORE DELETE ON loop.runs
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER runs_no_truncate BEFORE TRUNCATE ON loop.runs
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER usage_ledger_append_only BEFORE UPDATE OR DELETE ON loop.usage_ledger
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER usage_ledger_no_truncate BEFORE TRUNCATE ON loop.usage_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER rag_retrievals_append_only BEFORE UPDATE OR DELETE ON loop.rag_retrievals
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER rag_retrievals_no_truncate BEFORE TRUNCATE ON loop.rag_retrievals
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();

CREATE OR REPLACE FUNCTION loop.steer_consumed_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.consumed_at IS NOT NULL
     OR NEW.steer_id <> OLD.steer_id OR NEW.run_id <> OLD.run_id
     OR NEW.message <> OLD.message OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'loop.steer_inbox: a message is consumed once and never changed';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER steer_inbox_consumed_once BEFORE UPDATE ON loop.steer_inbox
  FOR EACH ROW EXECUTE FUNCTION loop.steer_consumed_once();

CREATE OR REPLACE FUNCTION loop.run_identity_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.run_id <> OLD.run_id OR NEW.graph_id <> OLD.graph_id OR NEW.graph_sha256 <> OLD.graph_sha256
     OR NEW.inputs <> OLD.inputs OR NEW.created_at <> OLD.created_at
     OR NEW.changed_files_json <> OLD.changed_files_json THEN
    RAISE EXCEPTION 'loop.runs: a run''s identity, graph, inputs and changed files never change';
  END IF;
  IF OLD.status IN ('DELIVERED', 'ABORTED') THEN
    RAISE EXCEPTION 'loop.runs: a % run is final', OLD.status;
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER runs_identity_fixed BEFORE UPDATE ON loop.runs
  FOR EACH ROW EXECUTE FUNCTION loop.run_identity_fixed();

COMMIT;
