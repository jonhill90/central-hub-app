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
-- The role that owns schema `loop`, and who may read it, are the platform's to grant; this file creates no role. It
-- grants only the task board's, change trail's, runtime facts', connectors', plugins', chat's, harness queue's,
-- ontology projection's, boxes', scheduled triggers', skill sources', studio dashboards', synergy's and signal radar's
-- table rights (specs 0039 to 0082) to facts-db's facts_reader and facts_loader, where they exist.
-- Steps and events are append-only: a trigger refuses UPDATE, DELETE and TRUNCATE. A run row changes only its
-- status, final node, receipt and observed fields, and never leaves DELIVERED or ABORTED. A steer message is consumed
-- once. UNKNOWN (spec 0028) is a run whose end was not observed: it is not final and keeps its slot until reclaimed
-- to FAILED, which a reclaim_freed event records (spec 0031). The usage ledger (spec 0032) is append-only too, as
-- is the retrieval log (spec 0033), the task board's events (spec 0039), the runtime facts (spec 0041) and /chat's
-- messages (spec 0043). No table needs an extension: embeddings are JSON text, so stock PostgreSQL 16
-- applies this file. The workbench tables (spec 0035) are configuration, changed in place, so no trigger guards them;
-- a provider holds only a reference to its key (secret_ref) and a masked hint, never the key. Their change trail
-- (spec 0040, loop.workbench_changes) is append-only. A run holds a lease its controller renews (spec 0044), and the
-- harness queue's workers and jobs (spec 0044) change in place. Spec 0045: a secret_ref may also be
-- vault:providers/<slug> or vault:connectors/<slug>, a key the workbench's own vault holds (never this database), and
-- loop.ontology_meta, loop.ontology_kinds and loop.ontology_predicates are a generated projection of ontology.json,
-- replaced whole by `loop-engine ontology-sync` and serve's start whenever the file's sha256 changes. Spec 0046: an agent
-- names the connectors bound to it (connector_ids_json), loop.box_executions holds each box launched for an agent (a
-- Kubernetes Job, or a dry run that applied nothing) and loop.box_events its append-only lifecycle, log and terminal
-- lines; a connector's executed action and a box's launch, command and stop are rows of the change trail too.
-- Spec 0047: a provider names its lane (api, open_weight_fast or subscription) and, with its models, the speed its last
-- live call measured (latency_ms, tokens_per_sec, measured_at); loop.scheduled_triggers holds the loops serve's opt-in
-- scheduler starts every interval_seconds, each claimed by compare and set on next_run_at so one firing starts one run.
-- Spec 0049: a connector may also be openbao, kubernetes, paperclip or tailscale, and loop.skill_sources holds the marketplaces,
-- plugin repositories and custom skills an admin adds beside the pinned catalog (a URL and ref, or a skill's markdown;
-- never a key), each create, change and deletion a `skill_source` row of the change trail.
-- Spec 0050: loop.box_templates holds the reusable agent-box templates an admin builds on /agents (a digest-pinned
-- image, an argv keep-alive command and never a shell string, CPU, memory, disk and time bounds, an egress policy and
-- the connectors it names; never a key), each create, change and deletion a `box_template` row of the change trail.
-- Spec 0056: a run may be WAITING_CHILDREN, parked while the child runs it started go on (it holds no slot), and names
-- the run that started it in parent_run_id. loop.effect_ledger records every external or mutating effect of a run (a
-- child run started, an epic or task created, a fact asserted, a connector called, a repo gate run, a rollback's
-- receipt): append-only but for one change, an applied row marked compensated once by a rollback (guarded below).
-- Spec 0057: loop.agent_messages holds the typed messages runs send each other (an agent_message event on each run's
-- timeline), and loop.ontology_versions and loop.ontology_history the versioned ontology documents G-Onto proposes,
-- applies and rolls back; two more event and effect kinds (agent_message; agent_message and ontology_change).
-- Spec 0059: loop.connector_approvals holds the connector writes waiting for a person (comment_issue, create_pr,
-- append_note, Paperclip's), each approved or rejected once and an approved one run once with its receipt.
-- Spec 0080: loop.studio_dashboards holds /studio's dashboard workspaces (pages of widget cards, as JSON of at most
-- 256 KiB that holds no key), each replaced whole by its last writer, whom updated_by names, or deleted.
-- Spec 0082: loop.workspace_leases, loop.workspace_lease_events, loop.handoff_packets, loop.minted_ids and
-- loop.synergy_sequences hold the multi-agent workspace leases, lease audit events, handoff packets, minted ids and
-- monotonic counters (mirroring PG_SYNERGY_DDL in src/loop_engine/pg_checkpoint.py).
-- Research & Signal Radar: loop.signal_sources and loop.signals hold public feed sources and ingested signal items
-- (including Execution Graph DAG depends_on_json and done_gate, mirroring PG_SIGNALS_DDL in
-- src/loop_engine/pg_checkpoint.py).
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
  status         TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED', 'UNKNOWN',
                                                'WAITING_CHILDREN')),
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
-- A table made by an older file has the old status list; this one replaces it with the same text each time
-- (WAITING_CHILDREN, spec 0056, widens it: every row an older list allowed is still allowed).
ALTER TABLE loop.runs DROP CONSTRAINT IF EXISTS runs_status_check;
ALTER TABLE loop.runs ADD CONSTRAINT runs_status_check
  CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED', 'UNKNOWN', 'WAITING_CHILDREN'));
-- Spec 0040: whether the run was started as a dry run (stub executors), so a resume never turns a live run into a dry
-- one. A row made before this column is taken as a dry run, the only kind a server started then.
ALTER TABLE loop.runs
  ADD COLUMN IF NOT EXISTS dry_run BOOLEAN NOT NULL DEFAULT TRUE;
-- Spec 0044: the run's lease (Audit #11). The controller running it names itself in lease_owner and renews
-- lease_expires_at with each heartbeat; a RUNNING or UNKNOWN run whose lease ran out and that no controller holds is
-- reclaimed to FAILED (a reclaim_freed event says lease_expired), so a crashed worker never keeps its slot. NULL for a
-- run no lease was taken on (a row made before these columns, or `loop-engine run`).
ALTER TABLE loop.runs
  ADD COLUMN IF NOT EXISTS lease_owner      TEXT CHECK (lease_owner IS NULL OR lease_owner ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS heartbeat_at     TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS runs_lease ON loop.runs (status, lease_expires_at);
-- Spec 0056: the run that started this one (a task-dag-execute child, a repeated eval trial), NULL for a run a person or
-- a trigger started. Loose text, as the task board's run links are: no foreign key, so no run is ever held by another.
ALTER TABLE loop.runs
  ADD COLUMN IF NOT EXISTS parent_run_id TEXT
    CHECK (parent_run_id IS NULL OR parent_run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$');
CREATE INDEX IF NOT EXISTS runs_parent ON loop.runs (parent_run_id) WHERE parent_run_id IS NOT NULL;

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
-- Spec 0040: a step index settles once a run. A crashed worker's row is unsettled and its retry is a new row at the
-- same index, so the rule holds for settled rows only (status ok, or a verdict): two controllers cannot both settle it.
CREATE UNIQUE INDEX IF NOT EXISTS steps_run_step_uniq ON loop.steps (run_id, step_index)
  WHERE status = 'ok' OR verdict IS NOT NULL;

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
-- (collision_override, spec 0028; reclaim_freed, spec 0031; agent_message, spec 0057).
ALTER TABLE loop.events DROP CONSTRAINT IF EXISTS events_kind_check;
ALTER TABLE loop.events ADD CONSTRAINT events_kind_check
  CHECK (kind IN ('created', 'resumed', 'ask', 'answer', 'steer', 'finished', 'collision_override',
                  'reclaim_freed', 'agent_message'));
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
-- Spec 0056: the effect ledger, the same columns as the SQLite store's effect_ledger (src/loop_engine/checkpoint.py).
CREATE TABLE IF NOT EXISTS loop.effect_ledger (
  effect_id      TEXT PRIMARY KEY CHECK (effect_id ~ '^fx-[0-9a-f]{24}$'),
  run_id         TEXT NOT NULL REFERENCES loop.runs (run_id),
  step_id        TEXT CHECK (step_id IS NULL OR length(step_id) BETWEEN 1 AND 200),
  effect_kind    TEXT NOT NULL CHECK (effect_kind IN ('child_run', 'task_created', 'fact_asserted', 'connector_call',
                                                      'repo_gate', 'rollback')),
  target_ref     TEXT NOT NULL CHECK (length(target_ref) BETWEEN 1 AND 300),
  payload_json   JSONB NOT NULL CHECK (jsonb_typeof(payload_json) = 'object'),
  status         TEXT NOT NULL CHECK (status IN ('applied', 'compensated', 'irreversible', 'recorded')),
  compensated_by TEXT CHECK (compensated_by IS NULL OR compensated_by ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  created_at     TIMESTAMPTZ NOT NULL,
  CHECK ((status = 'compensated') = (compensated_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS effect_ledger_run ON loop.effect_ledger (run_id, created_at);
-- Spec 0057 widens the effect kinds (agent_message, ontology_change): every row an older list allowed is still allowed.
ALTER TABLE loop.effect_ledger DROP CONSTRAINT IF EXISTS effect_ledger_effect_kind_check;
ALTER TABLE loop.effect_ledger ADD CONSTRAINT effect_ledger_effect_kind_check
  CHECK (effect_kind IN ('child_run', 'task_created', 'fact_asserted', 'connector_call', 'repo_gate', 'rollback',
                         'agent_message', 'ontology_change'));

-- Spec 0057: the agents' messages between runs, the same columns as the SQLite store's agent_messages
-- (src/loop_engine/checkpoint.py). A message is sent once (its id comes from the two runs, the channel, the type and
-- its key or payload), acknowledged once by the run it is to, and never deleted (guarded below).
CREATE TABLE IF NOT EXISTS loop.agent_messages (
  message_id    TEXT PRIMARY KEY CHECK (message_id ~ '^msg-[0-9a-f]{24}$'),
  from_run_id   TEXT NOT NULL REFERENCES loop.runs (run_id),
  to_run_id     TEXT NOT NULL REFERENCES loop.runs (run_id),
  from_agent    TEXT CHECK (from_agent IS NULL OR from_agent ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  to_agent      TEXT CHECK (to_agent IS NULL OR to_agent ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  channel       TEXT NOT NULL CHECK (channel ~ '^[a-z0-9][a-z0-9_.:-]{0,63}$'),
  message_type  TEXT NOT NULL CHECK (message_type IN ('request', 'reply', 'note', 'handoff', 'finding')),
  in_reply_to   TEXT CHECK (in_reply_to IS NULL OR in_reply_to ~ '^msg-[0-9a-f]{24}$'),
  payload_json  JSONB NOT NULL CHECK (jsonb_typeof(payload_json) = 'object'),
  created_at    TIMESTAMPTZ NOT NULL,
  acked_at      TIMESTAMPTZ,
  CHECK (from_run_id <> to_run_id)
);
CREATE INDEX IF NOT EXISTS agent_messages_to ON loop.agent_messages (to_run_id, created_at);
CREATE INDEX IF NOT EXISTS agent_messages_from ON loop.agent_messages (from_run_id, created_at);

-- Spec 0057: the ontology's versions (ontology_evolve.py), the same columns as the SQLite store's. ontology.json in git
-- stays the base; a version is a whole document drafted against the one in force, proposed, then applied (at most one
-- active) or rolled back; its content never changes, only its status. ontology_history is append-only: every
-- propose, apply and rollback, naming the sha256 of the document in force before (the rollback snapshot).
CREATE TABLE IF NOT EXISTS loop.ontology_versions (
  version_id         TEXT PRIMARY KEY CHECK (version_id ~ '^ov-[0-9a-f]{24}$'),
  version            TEXT NOT NULL CHECK (version ~ '^[0-9]{1,3}\.[0-9]{1,4}$'),
  base_version       TEXT NOT NULL CHECK (base_version ~ '^[0-9]{1,3}\.[0-9]{1,4}$'),
  base_sha256        TEXT NOT NULL CHECK (base_sha256 ~ '^[0-9a-f]{64}$'),
  document_json      JSONB NOT NULL CHECK (jsonb_typeof(document_json) = 'object'),
  document_sha256    TEXT NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  patch_json         JSONB NOT NULL CHECK (jsonb_typeof(patch_json) = 'object'),
  status             TEXT NOT NULL CHECK (status IN ('proposed', 'active', 'superseded', 'rolled_back')),
  proposed_by_run_id TEXT CHECK (proposed_by_run_id IS NULL OR proposed_by_run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  created_at         TIMESTAMPTZ NOT NULL,
  applied_at         TIMESTAMPTZ,
  rolled_back_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ontology_versions_one_active ON loop.ontology_versions (status)
  WHERE status = 'active';
CREATE TABLE IF NOT EXISTS loop.ontology_history (
  seq             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  version_id      TEXT NOT NULL REFERENCES loop.ontology_versions (version_id),
  action          TEXT NOT NULL CHECK (action IN ('propose', 'apply', 'rollback')),
  from_version_id TEXT,
  to_version_id   TEXT,
  snapshot_sha256 TEXT NOT NULL CHECK (snapshot_sha256 ~ '^[0-9a-f]{64}$'),
  actor           TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  run_id          TEXT CHECK (run_id IS NULL OR run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  effect_id       TEXT CHECK (effect_id IS NULL OR effect_id ~ '^fx-[0-9a-f]{24}$'),
  created_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS ontology_history_version ON loop.ontology_history (version_id, seq);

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
-- Spec 0046: the saved connectors (loop.workbench_connectors' ids) bound to the agent, which its prompts list; the store
-- checks each names a connector that exists, and a bound connector cannot be deleted.
ALTER TABLE loop.workbench_agents
  ADD COLUMN IF NOT EXISTS connector_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(connector_ids_json::jsonb) = 'array');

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
-- Spec 0040: a probe answered 401 or 403 is auth_required, never connected. Replaced with the same text each time.
ALTER TABLE loop.workbench_providers DROP CONSTRAINT IF EXISTS workbench_providers_status_check;
ALTER TABLE loop.workbench_providers ADD CONSTRAINT workbench_providers_status_check
  CHECK (status IN ('connected', 'auth_required', 'not_connected', 'degraded', 'unknown'));
-- Spec 0044: an acpx_harness provider is a subscription harness reached through the pull queue (no key, no URL: its
-- base_url is acpx://<harness>). Replaced with the same text each time.
ALTER TABLE loop.workbench_providers DROP CONSTRAINT IF EXISTS workbench_providers_kind_check;
ALTER TABLE loop.workbench_providers ADD CONSTRAINT workbench_providers_kind_check
  CHECK (kind IN ('anthropic', 'openai', 'openai_compatible', 'ollama', 'acpx_harness'));
ALTER TABLE loop.workbench_providers DROP CONSTRAINT IF EXISTS workbench_providers_harness_keyless;
ALTER TABLE loop.workbench_providers ADD CONSTRAINT workbench_providers_harness_keyless CHECK (
  (kind = 'acpx_harness') = (base_url ~ '^acpx://')
  AND (kind <> 'acpx_harness'
       OR (base_url IN (
         'acpx://claude-acpx', 'acpx://codex-acpx', 'acpx://gemini-acpx',
         'acpx://antigravity', 'acpx://hermes', 'acpx://openclaw',
         'acpx://claude-code', 'acpx://codex'
       )
           AND secret_ref IS NULL AND key_hint IS NULL))
);
-- Spec 0045: the column's own shape takes vault: too. Replaced with the same text each time.
-- Spec 0047: the provider's lane (NULL: api, or subscription for an acpx_harness one) and the speed its last live call
-- measured, NULL until one did. An acpx_harness provider is the subscription lane and no other provider is.
ALTER TABLE loop.workbench_providers
  ADD COLUMN IF NOT EXISTS lane           TEXT CHECK (lane IS NULL OR lane IN ('api', 'open_weight_fast', 'subscription')),
  ADD COLUMN IF NOT EXISTS tokens_per_sec NUMERIC(10,2) CHECK (tokens_per_sec IS NULL OR tokens_per_sec >= 0),
  ADD COLUMN IF NOT EXISTS measured_at    TIMESTAMPTZ;
ALTER TABLE loop.workbench_providers DROP CONSTRAINT IF EXISTS workbench_providers_lane_kind;
ALTER TABLE loop.workbench_providers ADD CONSTRAINT workbench_providers_lane_kind
  CHECK (lane IS NULL OR (lane = 'subscription') = (kind = 'acpx_harness'));
ALTER TABLE loop.workbench_providers DROP CONSTRAINT IF EXISTS workbench_providers_secret_ref_check;
ALTER TABLE loop.workbench_providers ADD CONSTRAINT workbench_providers_secret_ref_check
  CHECK (secret_ref IS NULL OR secret_ref ~ '^(openbao|env|vault):[A-Za-z0-9/_.-]{1,128}$');
-- The store's rule again, so a row written around it cannot hold a key either: a reference is an upper-case variable,
-- a path of segments or (spec 0045) vault:providers/<slug>, none holds a key's prefix or a long hex or token run, and a
-- hint shows at most 6 letters or digits. Replaced with the same text each time.
ALTER TABLE loop.workbench_providers DROP CONSTRAINT IF EXISTS workbench_providers_no_key;
ALTER TABLE loop.workbench_providers ADD CONSTRAINT workbench_providers_no_key CHECK (
  (secret_ref IS NULL
   OR ((secret_ref ~ '^env:[A-Z_][A-Z0-9_]*$' OR secret_ref ~ '^openbao:[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$'
        OR secret_ref ~ '^vault:providers/[a-z0-9][a-z0-9_-]{0,63}$')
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
-- Spec 0047: what the model's last live call (a /chat turn or a live run's step) measured, NULL until one did.
ALTER TABLE loop.workbench_models
  ADD COLUMN IF NOT EXISTS latency_ms     INTEGER CHECK (latency_ms IS NULL OR latency_ms >= 0),
  ADD COLUMN IF NOT EXISTS tokens_per_sec NUMERIC(10,2) CHECK (tokens_per_sec IS NULL OR tokens_per_sec >= 0),
  ADD COLUMN IF NOT EXISTS measured_at    TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS workbench_models_provider ON loop.workbench_models (provider_id);

-- Spec 0040: every change to an agent, provider or model, append-only (guarded below). The same columns as
-- SqliteWorkbenchStore's workbench_changes. `summary` holds only safe metadata (the fields changed, a base_url's host,
-- a secret_ref, which names where a key is kept), never a key or a field's free text.
CREATE TABLE IF NOT EXISTS loop.workbench_changes (
  seq            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  entity_kind    TEXT NOT NULL CHECK (entity_kind IN ('agent', 'provider', 'model')),
  entity_id      TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 256),
  op             TEXT NOT NULL CHECK (op IN ('created', 'updated', 'deleted')),
  actor          TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 128),
  changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(changed_fields) = 'array'),
  summary        TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 1000),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workbench_changes_entity ON loop.workbench_changes (entity_kind, entity_id, seq);
-- Spec 0042: connectors and plugins are changed and recorded the same way. Spec 0045: and a vault write or removal, a
-- `secret` row ("secret saved" or "secret removed", never the value); spec 0047: and a scheduled trigger made, changed,
-- deleted or run now (`schedule`); spec 0049: and a skill source added, changed or deleted (`skill_source`); spec 0050:
-- and a box template added, changed or deleted (`box_template`). Replaced with the same text each time.
ALTER TABLE loop.workbench_changes DROP CONSTRAINT IF EXISTS workbench_changes_entity_kind_check;
ALTER TABLE loop.workbench_changes ADD CONSTRAINT workbench_changes_entity_kind_check
  CHECK (entity_kind IN ('agent', 'provider', 'model', 'connector', 'plugin', 'secret', 'box', 'schedule',
                         'skill_source', 'box_template'));
-- Spec 0046: a connector's action run (op executed: its action, status and latency, never its parameters or answer),
-- and a box launched (created), sent a command (executed) or stopped (updated). Replaced with the same text each time.
ALTER TABLE loop.workbench_changes DROP CONSTRAINT IF EXISTS workbench_changes_op_check;
ALTER TABLE loop.workbench_changes ADD CONSTRAINT workbench_changes_op_check
  CHECK (op IN ('created', 'updated', 'deleted', 'executed'));

-- Spec 0042: the systems agents may reach (connectors) and the skills and plugins installed for them. The same columns
-- as SqliteWorkbenchStore's. Mutable configuration, as the agents are: a row changes in place and its version grows by
-- one. A connector holds no key, as a provider holds none: secret_ref names where it is kept and key_hint is at most 16
-- masked characters; its status is what the last probe (which sends no key) found.
CREATE TABLE IF NOT EXISTS loop.workbench_connectors (
  id              TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind            TEXT NOT NULL CHECK (kind IN ('proxmox', 'grafana', 'opnsense', 'keycloak', 'obsidian', 'azure_tofu',
                                               'mcp_server', 'git_forge', 'openbao', 'kubernetes', 'paperclip',
                                               'tailscale', 'cloudflare', 'web_feed')),
  endpoint_url    TEXT NOT NULL CHECK (length(endpoint_url) BETWEEN 1 AND 512 AND endpoint_url ~ '^https?://'),
  access_mode     TEXT NOT NULL DEFAULT 'read_only' CHECK (access_mode IN ('read_only', 'approval_gated')),
  secret_ref      TEXT CHECK (secret_ref IS NULL OR secret_ref ~ '^(openbao|env):[A-Za-z0-9/_.-]{1,128}$'),
  key_hint        TEXT CHECK (key_hint IS NULL OR length(key_hint) BETWEEN 1 AND 16),
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  status          TEXT NOT NULL DEFAULT 'not_tested'
                  CHECK (status IN ('not_tested', 'connected', 'auth_required', 'unreachable', 'error')),
  last_latency_ms INTEGER CHECK (last_latency_ms IS NULL OR last_latency_ms >= 0),
  last_checked_at TIMESTAMPTZ,
  notes           TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  version         INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Spec 0049: the secret store (OpenBao), a Kubernetes cluster's API, a Paperclip instance and the Tailscale API are
-- kinds too, spec 0078 Cloudflare's API, and web_feed (RSS/Atom/JSON Feed); a database
-- made before them has the old CHECK, replaced with the same text each time.
ALTER TABLE loop.workbench_connectors DROP CONSTRAINT IF EXISTS workbench_connectors_kind_check;
ALTER TABLE loop.workbench_connectors ADD CONSTRAINT workbench_connectors_kind_check
  CHECK (kind IN ('proxmox', 'grafana', 'opnsense', 'keycloak', 'obsidian', 'azure_tofu', 'mcp_server', 'git_forge',
                  'openbao', 'kubernetes', 'paperclip', 'tailscale', 'cloudflare', 'web_feed'));
-- Spec 0045: the column's own shape takes vault: too. Replaced with the same text each time.
ALTER TABLE loop.workbench_connectors DROP CONSTRAINT IF EXISTS workbench_connectors_secret_ref_check;
ALTER TABLE loop.workbench_connectors ADD CONSTRAINT workbench_connectors_secret_ref_check
  CHECK (secret_ref IS NULL OR secret_ref ~ '^(openbao|env|vault):[A-Za-z0-9/_.-]{1,128}$');
-- workbench_providers_no_key's rule again, for a connector (its vault: references under connectors/), and for its
-- endpoint_url too (a key in a URL's path is still a key). Replaced with the same text each time.
ALTER TABLE loop.workbench_connectors DROP CONSTRAINT IF EXISTS workbench_connectors_no_key;
ALTER TABLE loop.workbench_connectors ADD CONSTRAINT workbench_connectors_no_key CHECK (
  endpoint_url !~* '[:/=](sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-)'
  AND endpoint_url !~ '[0-9a-fA-F]{32}' AND endpoint_url !~ '[A-Za-z0-9+_=-]{40}'
  AND (secret_ref IS NULL
   OR ((secret_ref ~ '^env:[A-Z_][A-Z0-9_]*$' OR secret_ref ~ '^openbao:[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)*$'
        OR secret_ref ~ '^vault:connectors/[a-z0-9][a-z0-9_-]{0,63}$')
       AND secret_ref !~ '[:/]\.\.?(/|$)'
       AND secret_ref !~* '[:/](sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-)'
       AND secret_ref !~ '[0-9a-fA-F]{32}' AND secret_ref !~ '[A-Za-z0-9+_=-]{40}'))
  AND (key_hint IS NULL
   OR (key_hint !~* '(^|[[:space:]:/=])(sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer[[:space:]])'
       AND length(regexp_replace(key_hint, '[^[:alnum:]]', '', 'g')) <= 6))
);

CREATE TABLE IF NOT EXISTS loop.workbench_plugins (
  id           TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 80
                                       AND id ~ '^(skill|plugin|mcp_bundle):[a-z0-9][a-z0-9._-]{0,63}$'),
  kind         TEXT NOT NULL CHECK (kind IN ('skill', 'plugin', 'mcp_bundle')),
  name         TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  source_repo  TEXT NOT NULL DEFAULT '' CHECK (source_repo = '' OR source_repo ~ '^[A-Za-z0-9_.-]{1,64}/[A-Za-z0-9_.-]{1,100}$'),
  pinned_ref   TEXT NOT NULL DEFAULT '' CHECK (pinned_ref ~ '^[A-Za-z0-9._/+-]{0,64}$'),
  sha256       TEXT NOT NULL DEFAULT '' CHECK (sha256 = '' OR sha256 ~ '^[0-9a-f]{64}$'),
  category     TEXT NOT NULL DEFAULT 'general' CHECK (category ~ '^[a-z][a-z0-9-]{0,39}$'),
  description  TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  installed_by TEXT NOT NULL DEFAULT 'owner' CHECK (length(installed_by) BETWEEN 1 AND 128),
  version      INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (split_part(id, ':', 1) = kind)
);

-- Spec 0039: the shared task board. The same columns as SqliteWorkStore in src/loop_engine/work_store.py. A task changes
-- in place, its version growing by one with each change (optimistic concurrency); it is closed as done or cancelled,
-- never deleted while it has events. Who assigned, claimed or handed it off is loose text, not a foreign key, so an
-- agent of the catalog or an outside harness (an MCP client) can hold a task as a workbench agent can. Its events are
-- append-only, guarded below like loop.events.
CREATE TABLE IF NOT EXISTS loop.work_tasks (
  id                TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  title             TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description       TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 16000),
  status            TEXT NOT NULL DEFAULT 'ready'
                    CHECK (status IN ('backlog', 'ready', 'in_progress', 'review', 'blocked', 'done', 'cancelled')),
  priority          TEXT NOT NULL DEFAULT 'p1' CHECK (priority IN ('p0', 'p1', 'p2', 'p3')),
  assignee_agent_id TEXT CHECK (assignee_agent_id IS NULL OR assignee_agent_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  created_by        TEXT NOT NULL DEFAULT 'owner' CHECK (created_by ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  claimed_by        TEXT CHECK (claimed_by IS NULL OR claimed_by ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  claimed_at        TIMESTAMPTZ,
  parent_task_id    TEXT CHECK (parent_task_id IS NULL OR parent_task_id ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  run_id            TEXT CHECK (run_id IS NULL OR run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  repo              TEXT NOT NULL DEFAULT '' CHECK (length(repo) <= 100),
  spec_ref          TEXT NOT NULL DEFAULT '' CHECK (length(spec_ref) <= 64),
  labels            JSONB NOT NULL DEFAULT '[]'::jsonb
                    CHECK (jsonb_typeof(labels) = 'array' AND jsonb_array_length(labels) <= 20),
  acceptance        JSONB NOT NULL DEFAULT '[]'::jsonb
                    CHECK (jsonb_typeof(acceptance) = 'array' AND jsonb_array_length(acceptance) <= 30),
  version           INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((claimed_by IS NULL) = (claimed_at IS NULL))
);
-- Spec 0040: the ids of the tasks this one waits on (at most 20, no cycle; work_store.py checks both).
ALTER TABLE loop.work_tasks
  ADD COLUMN IF NOT EXISTS depends_on JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(depends_on) = 'array' AND jsonb_array_length(depends_on) <= 20);
CREATE INDEX IF NOT EXISTS work_tasks_board ON loop.work_tasks (status, priority, updated_at DESC);
CREATE INDEX IF NOT EXISTS work_tasks_assignee ON loop.work_tasks (assignee_agent_id);
CREATE INDEX IF NOT EXISTS work_tasks_run ON loop.work_tasks (run_id);

CREATE TABLE IF NOT EXISTS loop.work_events (
  seq        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id    TEXT NOT NULL REFERENCES loop.work_tasks (id) ON DELETE RESTRICT,
  kind       TEXT NOT NULL CHECK (kind IN ('created', 'updated', 'claimed', 'released', 'handoff', 'status_changed',
                                           'comment', 'run_linked')),
  actor      TEXT NOT NULL CHECK (actor ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  from_agent TEXT CHECK (from_agent IS NULL OR from_agent ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  to_agent   TEXT CHECK (to_agent IS NULL OR to_agent ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  body       TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 8000),
  meta       JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(meta) = 'object'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS work_events_task ON loop.work_events (task_id, seq);

-- Spec 0041: the runtime facts, what agents assert and delivered runs prove while they work, kept here in schema loop so
-- facts-db's notebook refresh (which empties and refills public.*) never wipes them. The same columns as
-- SqliteRuntimeFactsStore in src/loop_engine/runtime_facts.py. Append-only (guarded below): a fact is superseded by a new
-- row naming it in supersedes_fact_id, at most once (the unique index), never by an UPDATE. Every row is checked against
-- the ontology (src/loop_engine/ontology.py) before it is written; evidence_sha256 is the hash of the evidence, which is
-- not kept here.
CREATE TABLE IF NOT EXISTS loop.runtime_facts (
  fact_id            TEXT PRIMARY KEY CHECK (fact_id ~ '^rf-[0-9a-f]{8,64}$'),
  subject            TEXT NOT NULL CHECK (subject ~ '^[a-z][a-z-]{0,15}:[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$'),
  predicate          TEXT NOT NULL CHECK (predicate ~ '^[a-z][a-z_]{0,31}$'),
  object             TEXT NOT NULL CHECK (length(object) BETWEEN 1 AND 500),
  trust_grade        TEXT NOT NULL CHECK (trust_grade IN ('measured_live', 'sourced', 'inferred', 'not_tested')),
  evidence_kind      TEXT NOT NULL CHECK (evidence_kind IN ('probe', 'doc', 'run_receipt', 'test_output',
                                                            'operator_assertion', 'inferred')),
  evidence_ref       TEXT NOT NULL CHECK (length(evidence_ref) BETWEEN 1 AND 500),
  evidence_sha256    TEXT NOT NULL CHECK (evidence_sha256 ~ '^[0-9a-f]{64}$'),
  valid_from         TIMESTAMPTZ NOT NULL DEFAULT now(),
  valid_to           TIMESTAMPTZ,
  supersedes_fact_id TEXT REFERENCES loop.runtime_facts (fact_id) ON DELETE RESTRICT,
  source_run_id      TEXT CHECK (source_run_id IS NULL OR source_run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  actor              TEXT NOT NULL DEFAULT 'loop-engine' CHECK (length(actor) BETWEEN 1 AND 128),
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (valid_to IS NULL OR valid_to > valid_from),
  CHECK (supersedes_fact_id IS NULL OR supersedes_fact_id <> fact_id)
);
CREATE INDEX IF NOT EXISTS runtime_facts_subject ON loop.runtime_facts (subject, predicate, recorded_at DESC);
CREATE INDEX IF NOT EXISTS runtime_facts_object ON loop.runtime_facts (object);
CREATE UNIQUE INDEX IF NOT EXISTS runtime_facts_supersedes_once ON loop.runtime_facts (supersedes_fact_id)
  WHERE supersedes_fact_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS runtime_facts_run ON loop.runtime_facts (source_run_id);

-- Spec 0043: /chat's threads and their messages, on the workbench's database. The same columns as SqliteWorkbenchStore's
-- (src/loop_engine/chat_threads.py reads and writes them). A thread is one agent's conversation and changes in place
-- (renamed, archived, linked to a task or a run, loose text as the task board's links are); it is never deleted. Its
-- messages are append-only (guarded below), numbered by seq within the thread: a user prompt, an assistant reply with
-- its usage ledger row's usage_id, or a system receipt of a turn refused (blocked) or failed (error). What is kept is
-- redacted of anything that looks like a credential. No grant: a transcript is read only through loop-engine.
CREATE TABLE IF NOT EXISTS loop.chat_threads (
  thread_id       TEXT PRIMARY KEY CHECK (thread_id ~ '^ct-[0-9a-f]{8,64}$'),
  agent_id        TEXT NOT NULL CHECK (agent_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  title           TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  task_id         TEXT CHECK (task_id IS NULL OR task_id ~ '^[a-z0-9][a-z0-9._-]{0,79}$'),
  run_id          TEXT CHECK (run_id IS NULL OR run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  archived        BOOLEAN NOT NULL DEFAULT FALSE,
  message_count   INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  last_message_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE loop.chat_threads
  ADD COLUMN IF NOT EXISTS project_id        TEXT NOT NULL DEFAULT 'general' CHECK (project_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS mode              TEXT NOT NULL DEFAULT 'direct' CHECK (mode IN ('direct', 'room')),
  ADD COLUMN IF NOT EXISTS parent_thread_id  TEXT CHECK (parent_thread_id IS NULL OR parent_thread_id ~ '^ct-[0-9a-f]{8,64}$'),
  ADD COLUMN IF NOT EXISTS participants_json TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(participants_json::jsonb) = 'array');
CREATE INDEX IF NOT EXISTS chat_threads_agent ON loop.chat_threads (agent_id, archived, updated_at);
CREATE INDEX IF NOT EXISTS chat_threads_project_mode ON loop.chat_threads (project_id, mode, archived, updated_at);

CREATE TABLE IF NOT EXISTS loop.chat_messages (
  message_id    TEXT PRIMARY KEY CHECK (message_id ~ '^cm-[0-9a-f]{8,64}$'),
  thread_id     TEXT NOT NULL REFERENCES loop.chat_threads (thread_id) ON DELETE RESTRICT,
  seq           INTEGER NOT NULL CHECK (seq >= 1),
  role          TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content       TEXT NOT NULL CHECK (length(content) <= 32000),
  provider_id   TEXT CHECK (provider_id IS NULL OR provider_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  model_id      TEXT CHECK (model_id IS NULL OR length(model_id) BETWEEN 1 AND 256),
  usage_id      TEXT CHECK (usage_id IS NULL OR usage_id ~ '^[0-9]{1,19}$'),
  tokens_in     INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out    INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  cost_usd      NUMERIC(10,6) CHECK (cost_usd IS NULL OR cost_usd >= 0),
  status        TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'blocked', 'error')),
  metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(metadata_json::jsonb) = 'object'),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (thread_id, seq),
  CHECK (status = 'ok' OR role = 'system')
);
ALTER TABLE loop.chat_messages
  ADD COLUMN IF NOT EXISTS sender_agent_id TEXT CHECK (sender_agent_id IS NULL OR sender_agent_id ~ '^[A-Za-z0-9@][A-Za-z0-9._:@-]{0,63}$'),
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT CHECK (idempotency_key IS NULL OR idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$');
CREATE UNIQUE INDEX IF NOT EXISTS chat_messages_idempotency ON loop.chat_messages (thread_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Spec 0044: the subscription meta-harness's pull queue. A worker off the cluster (an agent box) registers the harnesses
-- it can run through acpx (claude-acpx, codex-acpx, gemini-acpx) and heartbeats; it polls for a job, which is claimed in
-- one transaction (FOR UPDATE SKIP LOCKED, so two workers never claim the same one) under a lease it renews while it
-- runs, then completes it. A job is a /chat turn or a live run's step: its prompt and the context injected into it
-- (skills, facts, the ontology's version), its result and counts. Both tables change in place and are never deleted; a
-- job that waited too long is expired. The same columns as SqliteWorkbenchStore's (src/loop_engine/harness_dispatch.py).
-- host_label is a generic label (agent-box), never an address. A job's prompt may be an admin's chat: facts_reader reads
-- the workers, never the jobs.
CREATE TABLE IF NOT EXISTS loop.harness_workers (
  worker_id         TEXT PRIMARY KEY CHECK (worker_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  display_name      TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 128),
  host_label        TEXT NOT NULL DEFAULT 'agent-box' CHECK (host_label ~ '^[a-z0-9][a-z0-9._-]{0,63}$'
                                                      AND host_label !~ '^[0-9._-]+$'),
  harnesses_json    TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(harnesses_json::jsonb) = 'array'),
  status            TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'busy', 'offline')),
  active_job_id     TEXT CHECK (active_job_id IS NULL OR active_job_id ~ '^hj-[0-9a-f]{8,64}$'),
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS loop.harness_jobs (
  job_id           TEXT PRIMARY KEY CHECK (job_id ~ '^hj-[0-9a-f]{8,64}$'),
  job_kind         TEXT NOT NULL CHECK (job_kind IN ('chat', 'loop_step')),
  harness          TEXT NOT NULL CHECK (harness IN ('claude-acpx', 'codex-acpx', 'gemini-acpx', 'antigravity', 'hermes', 'openclaw', 'claude-code', 'codex')),
  agent_id         TEXT NOT NULL CHECK (agent_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  thread_id        TEXT CHECK (thread_id IS NULL OR thread_id ~ '^ct-[0-9a-f]{8,64}$'),
  run_id           TEXT CHECK (run_id IS NULL OR run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  step_id          TEXT CHECK (step_id IS NULL OR length(step_id) BETWEEN 1 AND 128),
  status           TEXT NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'claimed', 'running', 'completed', 'failed', 'cancelled', 'expired')),
  prompt_text      TEXT NOT NULL CHECK (length(prompt_text) BETWEEN 1 AND 400000),
  context_json     TEXT NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(context_json::jsonb) = 'object'),
  result_text      TEXT CHECK (result_text IS NULL OR length(result_text) <= 64000),
  error_text       TEXT CHECK (error_text IS NULL OR length(error_text) <= 1000),
  tokens_in        INTEGER NOT NULL DEFAULT 0 CHECK (tokens_in >= 0),
  tokens_out       INTEGER NOT NULL DEFAULT 0 CHECK (tokens_out >= 0),
  duration_ms      INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  claimed_by       TEXT CHECK (claimed_by IS NULL OR claimed_by ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at     TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at     TIMESTAMPTZ,
  CHECK ((status IN ('queued', 'expired', 'cancelled')) OR claimed_by IS NOT NULL),
  CHECK ((status IN ('completed', 'failed', 'cancelled', 'expired')) = (completed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS harness_jobs_queue ON loop.harness_jobs (status, harness, created_at);
CREATE INDEX IF NOT EXISTS harness_jobs_thread ON loop.harness_jobs (thread_id);
CREATE INDEX IF NOT EXISTS harness_jobs_run ON loop.harness_jobs (run_id);
DO $$
BEGIN
  ALTER TABLE loop.harness_jobs DROP CONSTRAINT IF EXISTS harness_jobs_harness_check;
  ALTER TABLE loop.harness_jobs ADD CONSTRAINT harness_jobs_harness_check
    CHECK (harness IN ('claude-acpx', 'codex-acpx', 'gemini-acpx', 'antigravity', 'hermes', 'openclaw', 'claude-code', 'codex'));
END $$;

-- Spec 0045: a generated projection of ontology.json (src/loop_engine/ontology.py, sync_ontology_projection), the
-- same columns as SqliteWorkbenchStore's. The file in git is the source; these rows are replaced whole, in one
-- transaction, whenever its sha256 or any row differs, so they change in place and no trigger guards them.
CREATE TABLE IF NOT EXISTS loop.ontology_meta (
  version         TEXT PRIMARY KEY CHECK (length(version) BETWEEN 1 AND 16),
  sha256          TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  kind_count      INTEGER NOT NULL CHECK (kind_count >= 0),
  predicate_count INTEGER NOT NULL CHECK (predicate_count >= 0),
  synced_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS loop.ontology_kinds (
  kind        TEXT PRIMARY KEY CHECK (kind ~ '^[a-z][a-z-]{0,15}$'),
  label       TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 64),
  description TEXT NOT NULL CHECK (length(description) <= 500),
  version     TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 16),
  synced_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS loop.ontology_predicates (
  predicate          TEXT PRIMARY KEY CHECK (predicate ~ '^[a-z][a-z_]{0,31}$'),
  subject_kinds_json TEXT NOT NULL CHECK (jsonb_typeof(subject_kinds_json::jsonb) IN ('array', 'string')),
  object_kinds_json  TEXT NOT NULL CHECK (jsonb_typeof(object_kinds_json::jsonb) IN ('array', 'string')),
  object_scalar      BOOLEAN NOT NULL DEFAULT FALSE,
  cardinality        TEXT NOT NULL CHECK (cardinality IN ('one', 'many')),
  description        TEXT NOT NULL CHECK (length(description) <= 500),
  version            TEXT NOT NULL CHECK (length(version) BETWEEN 1 AND 16),
  synced_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Spec 0046: the boxes launched for agents (src/loop_engine/box_live.py), the same columns as SqliteWorkbenchStore's. A
-- box is one hardened Kubernetes Job and its default-deny NetworkPolicy in k8s_namespace (box_runner.py builds both),
-- or, with dry_run, the two built and nothing applied. It changes in place (its status, pod, exit code and how many of
-- its pod's log lines are kept, log_lines_read) and is never deleted. dry_run and log_lines_read are this spec's own
-- additions to the approved columns: without them a dry run could not be told from a real one, nor a log read again
-- without repeating lines. Its events are append-only (guarded below), each one line of at most 4,000 characters,
-- redacted before it is written: lifecycle (what loop-engine did and saw), stdout and stderr (the pod's log and a
-- command's output) and terminal (a command an admin sent, or a note). facts_reader reads the boxes, never the events.
CREATE TABLE IF NOT EXISTS loop.box_executions (
  box_id          TEXT PRIMARY KEY CHECK (box_id ~ '^bx-[0-9a-f]{8,64}$'),
  agent_id        TEXT NOT NULL CHECK (agent_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  run_id          TEXT CHECK (run_id IS NULL OR run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  target          TEXT NOT NULL CHECK (target IN ('c1', 'talos', 'azure', 'local')),
  k8s_namespace   TEXT NOT NULL CHECK (k8s_namespace ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  k8s_job_name    TEXT NOT NULL CHECK (k8s_job_name ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$'),
  pod_name        TEXT CHECK (pod_name IS NULL OR pod_name ~ '^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$'),
  status          TEXT NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'creating', 'running', 'succeeded', 'failed', 'stopped')),
  exit_code       INTEGER CHECK (exit_code IS NULL OR exit_code BETWEEN 0 AND 255),
  command_summary TEXT NOT NULL DEFAULT '' CHECK (length(command_summary) <= 200),
  created_by      TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  dry_run         BOOLEAN NOT NULL DEFAULT FALSE,
  log_lines_read  INTEGER NOT NULL DEFAULT 0 CHECK (log_lines_read >= 0),
  started_at      TIMESTAMPTZ,
  finished_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status IN ('succeeded', 'failed', 'stopped')) = (finished_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS box_executions_agent ON loop.box_executions (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS box_executions_status ON loop.box_executions (status, created_at DESC);

CREATE TABLE IF NOT EXISTS loop.box_events (
  seq        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  box_id     TEXT NOT NULL REFERENCES loop.box_executions (box_id) ON DELETE RESTRICT,
  kind       TEXT NOT NULL CHECK (kind IN ('lifecycle', 'stdout', 'stderr', 'terminal')),
  line       TEXT NOT NULL CHECK (length(line) <= 4000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS box_events_box ON loop.box_events (box_id, seq);

-- Spec 0047: the loops serve's opt-in scheduler starts (src/loop_engine/scheduler.py), the same columns as
-- SqliteWorkbenchStore's. Configuration changed in place, as the connectors are. graph_id is a graph file's name in
-- serve's --graphs-dir; payload_json is the run's inputs and mode, {"inputs": {...}, "dry_run": bool}, checked to hold
-- nothing shaped like a key, so facts_reader may read it. A due row is claimed by compare and set on next_run_at (the
-- UPDATE names the next_run_at it read), so two ticks or two servers never start the same firing twice. next_run_at is
-- NULL exactly when the trigger is off.
CREATE TABLE IF NOT EXISTS loop.scheduled_triggers (
  schedule_id      TEXT PRIMARY KEY CHECK (schedule_id ~ '^sch-[0-9a-f]{8,64}$'),
  name             TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  graph_id         TEXT NOT NULL CHECK (graph_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\.json$'),
  agent_id         TEXT CHECK (agent_id IS NULL OR agent_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  interval_seconds INTEGER NOT NULL CHECK (interval_seconds BETWEEN 60 AND 604800),
  payload_json     TEXT NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(payload_json::jsonb) = 'object' AND length(payload_json) <= 65536),
  enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  last_run_id      TEXT CHECK (last_run_id IS NULL OR last_run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  last_run_at      TIMESTAMPTZ,
  next_run_at      TIMESTAMPTZ,
  last_error       TEXT CHECK (last_error IS NULL OR length(last_error) <= 500),
  created_by       TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (enabled = (next_run_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS scheduled_triggers_due ON loop.scheduled_triggers (enabled, next_run_at);

-- Spec 0049: the skill sources an admin adds on /connect/extensions beside the pinned jonhill90/skills catalog
-- (src/loop_engine/skill_sources.py), the same columns as SqliteWorkbenchStore's. A git marketplace or a plugin
-- repository is an https URL to a named public host and an optional ref; a custom skill is its SKILL.md text and no
-- URL. Nothing here is a key (the store refuses anything shaped like one), so facts_reader may read it. Configuration,
-- changed in place.
CREATE TABLE IF NOT EXISTS loop.skill_sources (
  source_id      TEXT PRIMARY KEY CHECK (source_id ~ '^src-[0-9a-f]{8,64}$'),
  name           TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128),
  kind           TEXT NOT NULL CHECK (kind IN ('git_marketplace', 'plugin_repo', 'custom_skill')),
  repo_url       TEXT CHECK (repo_url IS NULL OR (length(repo_url) BETWEEN 1 AND 512 AND repo_url ~ '^https://')),
  ref            TEXT CHECK (ref IS NULL OR ref ~ '^[A-Za-z0-9._/+-]{1,128}$'),
  description    TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  skill_markdown TEXT CHECK (skill_markdown IS NULL OR length(skill_markdown) BETWEEN 1 AND 65536),
  enabled        BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((kind = 'custom_skill') = (skill_markdown IS NOT NULL) AND (kind = 'custom_skill') = (repo_url IS NULL)
         AND (kind <> 'custom_skill' OR ref IS NULL))
);

-- Spec 0050: the agent-box templates an admin builds on /agents (src/loop_engine/box_templates.py), the same columns as
-- SqliteWorkbenchStore's. base_image is pinned by digest; command_json is an argv array (never `sh -c` and a string);
-- the bounds are the Job's CPU, memory, ephemeral disk and deadline; egress_policy is the NetworkPolicy's shape
-- (deny_all, loop_engine_only, or https_allowlist with the public hosts named in allowed_hosts_json). Nothing here is a
-- key (the store refuses anything shaped like one), so facts_reader may read it. Configuration, changed in place.
CREATE TABLE IF NOT EXISTS loop.box_templates (
  template_id        TEXT PRIMARY KEY CHECK (template_id ~ '^bt-[0-9a-f]{16}$'),
  name               TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
  description        TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  base_image         TEXT NOT NULL CHECK (length(base_image) <= 300 AND base_image ~ '@sha256:[0-9a-f]{64}$'),
  command_json       TEXT NOT NULL DEFAULT '["sleep","1800"]' CHECK (length(command_json) BETWEEN 2 AND 8192
                                                                     AND command_json LIKE '[%]'),
  cpu_millicores     INTEGER NOT NULL DEFAULT 500 CHECK (cpu_millicores BETWEEN 100 AND 4000),
  memory_mb          INTEGER NOT NULL DEFAULT 512 CHECK (memory_mb BETWEEN 128 AND 8192),
  ephemeral_mb       INTEGER NOT NULL DEFAULT 1024 CHECK (ephemeral_mb BETWEEN 128 AND 10240),
  timeout_seconds    INTEGER NOT NULL DEFAULT 1800 CHECK (timeout_seconds BETWEEN 60 AND 7200),
  egress_policy      TEXT NOT NULL DEFAULT 'loop_engine_only'
                       CHECK (egress_policy IN ('deny_all', 'loop_engine_only', 'https_allowlist')),
  allowed_hosts_json TEXT NOT NULL DEFAULT '[]' CHECK (length(allowed_hosts_json) <= 8192 AND allowed_hosts_json LIKE '[%]'),
  connector_ids_json TEXT NOT NULL DEFAULT '[]' CHECK (length(connector_ids_json) <= 4096 AND connector_ids_json LIKE '[%]'),
  created_by         TEXT NOT NULL CHECK (length(created_by) BETWEEN 1 AND 128),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((egress_policy = 'https_allowlist') = (allowed_hosts_json <> '[]'))
);

-- Spec 0059: the approval queue for connector writes (src/loop_engine/connector_approvals.py), the same columns as
-- SqliteWorkbenchStore's. A write (comment_issue, create_pr, append_note, a Paperclip write) asked of an approval-gated
-- connector is a pending row; a person approves or rejects it, and an approved one runs once and keeps its receipt.
-- params_json never holds a key (the store refuses anything shaped like one). Never deleted; the trigger below allows
-- only pending -> approved | rejected and approved -> executed | failed, and never a change to the request.
CREATE TABLE IF NOT EXISTS loop.connector_approvals (
  approval_id   TEXT PRIMARY KEY CHECK (approval_id ~ '^apr-[0-9a-f]{24}$'),
  connector_id  TEXT NOT NULL CHECK (length(connector_id) BETWEEN 1 AND 64),
  kind          TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  action        TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
  params_json   TEXT NOT NULL CHECK (length(params_json) <= 8192 AND params_json LIKE '{%}'),
  run_id        TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 128),
  requested_by  TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed')),
  decided_by    TEXT CHECK (decided_by IS NULL OR length(decided_by) BETWEEN 1 AND 128),
  decided_at    TIMESTAMPTZ,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 500),
  receipt_json  TEXT CHECK (receipt_json IS NULL OR receipt_json LIKE '{%}'),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  CHECK ((status IN ('executed', 'failed')) = (receipt_json IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS connector_approvals_status ON loop.connector_approvals (status, created_at);

-- Spec 0080: /studio's dashboards (src/loop_engine/studio_dashboards.py), the same columns as SqliteWorkbenchStore's.
-- Configuration, replaced whole in place by PUT and removed by DELETE, so no trigger guards it; payload_json is the
-- workspace of pages and cards, checked by the store (shape, size, nothing shaped like a key) before it is written.
CREATE TABLE IF NOT EXISTS loop.studio_dashboards (
  id            TEXT PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  name          TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  payload_json  TEXT NOT NULL CHECK (length(payload_json) <= 262144 AND payload_json LIKE '{%}'),
  updated_by    TEXT NOT NULL CHECK (length(updated_by) BETWEEN 1 AND 128),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Spec 0082: multi-agent synergy store (src/loop_engine/synergy.py, mirrored from PG_SYNERGY_DDL in
-- src/loop_engine/pg_checkpoint.py). Holds workspace leases with monotonic fencing tokens, lease lifecycle events,
-- structured handoff packets, minted ids (note_id, spec_id, decision_id) and synergy sequences.
CREATE TABLE IF NOT EXISTS loop.workspace_leases (
  lease_id        TEXT PRIMARY KEY CHECK (lease_id ~ '^ls-[0-9a-f]{16}$'),
  fencing_token   BIGINT NOT NULL UNIQUE CHECK (fencing_token >= 1),
  task_id         TEXT,
  run_id          TEXT,
  holder_actor    TEXT NOT NULL CHECK (length(holder_actor) BETWEEN 1 AND 128),
  host_label      TEXT NOT NULL CHECK (length(host_label) BETWEEN 1 AND 64),
  repo            TEXT NOT NULL CHECK (length(repo) BETWEEN 1 AND 201),
  branch          TEXT NOT NULL CHECK (length(branch) BETWEEN 1 AND 200),
  worktree_id     TEXT,
  path_globs_json TEXT NOT NULL,
  mode            TEXT NOT NULL CHECK (mode IN ('exclusive_write', 'read_verify')),
  ttl_seconds     INTEGER NOT NULL CHECK (ttl_seconds BETWEEN 300 AND 7200),
  force_reason    TEXT,
  expires_at      TIMESTAMPTZ NOT NULL,
  heartbeat_at    TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT (mode = 'exclusive_write' AND branch IN ('main', 'master')))
);
CREATE INDEX IF NOT EXISTS workspace_leases_repo_branch_idx ON loop.workspace_leases (repo, branch);
CREATE INDEX IF NOT EXISTS workspace_leases_expires_idx ON loop.workspace_leases (expires_at);

CREATE TABLE IF NOT EXISTS loop.workspace_lease_events (
  event_id    BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('acquired', 'heartbeat', 'downgraded', 'released', 'reclaimed',
                                            'collision_override')),
  lease_id    TEXT NOT NULL,
  actor       TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workspace_lease_events_lease_idx ON loop.workspace_lease_events (lease_id, event_id);

CREATE TABLE IF NOT EXISTS loop.handoff_packets (
  handoff_id           TEXT PRIMARY KEY CHECK (handoff_id ~ '^hp-[0-9a-f]{16}$'),
  task_id              TEXT NOT NULL,
  task_version         BIGINT,
  thread_id            TEXT,
  from_actor           TEXT NOT NULL,
  to_agent             TEXT NOT NULL,
  repo                 TEXT NOT NULL,
  branch               TEXT NOT NULL,
  base_sha             TEXT NOT NULL CHECK (base_sha ~ '^[0-9a-f]{40}$'),
  head_sha             TEXT NOT NULL CHECK (head_sha ~ '^[0-9a-f]{40}$'),
  changed_files_json   TEXT NOT NULL DEFAULT '[]',
  diff_sha256          TEXT NOT NULL CHECK (diff_sha256 ~ '^[0-9a-f]{64}$'),
  check_command        TEXT NOT NULL,
  check_receipt_sha256 TEXT CHECK (check_receipt_sha256 IS NULL OR check_receipt_sha256 ~ '^[0-9a-f]{64}$'),
  next_action          TEXT NOT NULL CHECK (next_action IN ('build', 'verify', 'approve', 'merge')),
  summary_md           TEXT NOT NULL DEFAULT '' CHECK (length(summary_md) <= 4000),
  lease_id             TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS handoff_packets_task_idx ON loop.handoff_packets (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS handoff_packets_agent_idx ON loop.handoff_packets (to_agent, created_at DESC);

CREATE TABLE IF NOT EXISTS loop.minted_ids (
  namespace  TEXT NOT NULL CHECK (namespace IN ('note_id', 'spec_id', 'decision_id')),
  scope      TEXT NOT NULL DEFAULT '',
  minted_id  TEXT NOT NULL,
  actor      TEXT NOT NULL,
  task_id    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, scope, minted_id)
);

CREATE TABLE IF NOT EXISTS loop.synergy_sequences (
  name  TEXT PRIMARY KEY,
  value BIGINT NOT NULL
);

-- Research & Signal Radar (src/loop_engine/signals.py, mirrored from PG_SIGNALS_DDL in
-- src/loop_engine/pg_checkpoint.py). Holds public feed sources and ingested signal items (including Execution Graph
-- DAG links in depends_on_json and done_gate verification criteria). Configuration and feed state changed in place, so
-- no append-only trigger guards them.
CREATE TABLE IF NOT EXISTS loop.signal_sources (
  source_id       TEXT PRIMARY KEY CHECK (source_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  kind            TEXT NOT NULL CHECK (kind IN ('rss', 'atom', 'arxiv', 'hf_papers', 'github_releases')),
  url             TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 1024),
  category        TEXT NOT NULL CHECK (category ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  enabled         BOOLEAN NOT NULL DEFAULT TRUE,
  etag            TEXT,
  last_fetched_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS loop.signals (
  signal_id       TEXT PRIMARY KEY CHECK (signal_id ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
  source_id       TEXT NOT NULL CHECK (source_id ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  canonical_url   TEXT NOT NULL CHECK (length(canonical_url) BETWEEN 1 AND 1024),
  title           TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 512),
  url             TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 1024),
  published_at    TEXT CHECK (published_at IS NULL OR length(published_at) <= 64),
  summary         TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 4000),
  authors_json    TEXT NOT NULL DEFAULT '[]',
  category        TEXT NOT NULL CHECK (category ~ '^[a-z0-9][a-z0-9._-]{0,63}$'),
  topics_json     TEXT NOT NULL DEFAULT '[]',
  entities_json   TEXT NOT NULL DEFAULT '[]',
  relevance_score DOUBLE PRECISION CHECK (relevance_score IS NULL OR (relevance_score >= 0.0 AND relevance_score <= 1.0)),
  status          TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'dismissed', 'promoted')),
  depends_on_json TEXT NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(depends_on_json::jsonb) = 'array'),
  done_gate       TEXT NOT NULL DEFAULT '' CHECK (length(done_gate) <= 240),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_id, canonical_url)
);
ALTER TABLE loop.signals
  ADD COLUMN IF NOT EXISTS depends_on_json TEXT NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(depends_on_json::jsonb) = 'array'),
  ADD COLUMN IF NOT EXISTS done_gate TEXT NOT NULL DEFAULT ''
    CHECK (length(done_gate) <= 240);
CREATE INDEX IF NOT EXISTS signals_status_created_idx ON loop.signals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS signals_category_created_idx ON loop.signals (category, created_at DESC);
CREATE INDEX IF NOT EXISTS signals_source_created_idx ON loop.signals (source_id, created_at DESC);

-- Wave 49A: PostgreSQL 16 tables for the 13 operational/telemetry stores (src/loop_engine/pg_stores.py).
-- Mirrors the SQLite schemas in preferences.py, intake.py, capability_gaps.py, harness_events.py, box_exec.py,
-- step_timing.py, pr_roti.py, ops_brief.py, box_score.py, studio_api.py, tool_mastery.py and trigger_bus.py.
-- Using TEXT timestamps (ISO-8601 UTC) preserves exact wire parity with the existing SQLite stores.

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
CREATE INDEX IF NOT EXISTS idx_intake_items_status_created ON loop.intake_items (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_intake_items_harness_created ON loop.intake_items (source_harness, created_at DESC);

CREATE TABLE IF NOT EXISTS loop.intake_events (
  event_id     TEXT PRIMARY KEY,
  intake_id    TEXT NOT NULL REFERENCES loop.intake_items (intake_id) ON DELETE CASCADE,
  event_type   TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_intake_events_intake ON loop.intake_events (intake_id, created_at ASC);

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
CREATE INDEX IF NOT EXISTS idx_capability_gaps_last_seen ON loop.capability_gaps (last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_capability_gaps_promoted ON loop.capability_gaps (promoted_to_intake, last_seen_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_harness_events_harness ON loop.harness_events (harness);
CREATE INDEX IF NOT EXISTS idx_harness_events_session ON loop.harness_events (session_id);
CREATE INDEX IF NOT EXISTS idx_harness_events_recorded ON loop.harness_events (recorded_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_box_exec_audit_box_started ON loop.box_exec_audit (box_id, started_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_step_timing_run ON loop.step_timing_spans (run_id);
CREATE INDEX IF NOT EXISTS idx_step_timing_wave ON loop.step_timing_spans (wave_id);
CREATE INDEX IF NOT EXISTS idx_step_timing_slice ON loop.step_timing_spans (slice_id);
CREATE INDEX IF NOT EXISTS idx_step_timing_category ON loop.step_timing_spans (category);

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
CREATE INDEX IF NOT EXISTS idx_pr_roti_combo ON loop.pr_roti_records (harness, model, effort);
CREATE INDEX IF NOT EXISTS idx_pr_roti_recorded_at ON loop.pr_roti_records (recorded_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_ops_brief_edges_src ON loop.ops_brief_edges (src_id);
CREATE INDEX IF NOT EXISTS idx_ops_brief_edges_dst ON loop.ops_brief_edges (dst_id);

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
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  receipt_id      TEXT NOT NULL UNIQUE,
  run_id          TEXT UNIQUE,
  agent_id        TEXT NOT NULL,
  config_hash     TEXT NOT NULL,
  task_class      TEXT NOT NULL,
  claimed_done    INTEGER NOT NULL,
  verified_done   INTEGER NOT NULL,
  first_pass_ci   INTEGER NOT NULL,
  builder_family  TEXT NOT NULL,
  verifier_family TEXT NOT NULL,
  verifier_verdict TEXT NOT NULL,
  wall_clock_sec  DOUBLE PRECISION NOT NULL,
  tokens_used     BIGINT,
  cost_usd        DOUBLE PRECISION,
  actor           TEXT,
  recorded_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_receipts_bucket ON loop.run_receipts (agent_id, task_class, config_hash, id);
CREATE INDEX IF NOT EXISTS idx_run_receipts_agent_task ON loop.run_receipts (agent_id, task_class, id DESC);

-- W58-S1a: A11 Agent Governance & automatic canary calibration runs (mirroring pg_stores.py).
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
CREATE INDEX IF NOT EXISTS idx_canary_runs_agent ON loop.canary_runs (agent_id, id DESC);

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
CREATE INDEX IF NOT EXISTS idx_anti_resume_agent ON loop.agent_anti_resume (agent_id, created_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_peer_reviews_agent ON loop.agent_peer_reviews (agent_id, created_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_gov_events_agent ON loop.agent_governance_events (agent_id, recorded_at DESC);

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
CREATE INDEX IF NOT EXISTS idx_studio_room_history_room ON loop.studio_room_history (room_id, id DESC);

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
CREATE INDEX IF NOT EXISTS idx_tool_mastery_tool_name ON loop.tool_mastery_cards (tool_name);
CREATE INDEX IF NOT EXISTS idx_tool_mastery_created_at ON loop.tool_mastery_cards (created_at DESC);

-- SPEC-0125. Private workbench data only. Directives confer no authority.
CREATE TABLE IF NOT EXISTS loop.operator_rules (
    id TEXT PRIMARY KEY,
    rule_key TEXT NOT NULL UNIQUE,
    operator_id TEXT NOT NULL,
    scope_predicate TEXT NOT NULL,
    directive TEXT NOT NULL,
    enforcement_mode TEXT NOT NULL CHECK (enforcement_mode IN ('inject','lint','both')),
    regex_check TEXT,
    priority INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'candidate' CHECK (status IN ('candidate','confirmed','superseded','revoked')),
    supersedes_id TEXT UNIQUE REFERENCES loop.operator_rules(id),
    evidence_ref TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    CHECK (enforcement_mode = 'inject' OR length(coalesce(regex_check, '')) > 0),
    CHECK (supersedes_id <> id)
);
CREATE INDEX IF NOT EXISTS operator_rules_active ON loop.operator_rules (operator_id, status);

CREATE TABLE IF NOT EXISTS loop.idea_ledger (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    operator_id TEXT NOT NULL,
    raw_text TEXT NOT NULL CHECK (length(trim(raw_text)) > 0),
    summary TEXT NOT NULL,
    disposition TEXT NOT NULL DEFAULT 'UNTRIAGED' CHECK (disposition IN ('UNTRIAGED','ACT','PARK','DONE','KILL')),
    target_ref TEXT,
    source_harness TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idea_ledger_operator ON loop.idea_ledger (operator_id, created_at, id);
CREATE INDEX IF NOT EXISTS idea_ledger_batch ON loop.idea_ledger (batch_id);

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
CREATE INDEX IF NOT EXISTS idx_trigger_events_created ON loop.trigger_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trigger_events_type_created ON loop.trigger_events (event_type, created_at DESC);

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
CREATE OR REPLACE TRIGGER work_events_append_only BEFORE UPDATE OR DELETE ON loop.work_events
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER work_events_no_truncate BEFORE TRUNCATE ON loop.work_events
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER workbench_changes_append_only BEFORE UPDATE OR DELETE ON loop.workbench_changes
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER workbench_changes_no_truncate BEFORE TRUNCATE ON loop.workbench_changes
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER runtime_facts_append_only BEFORE UPDATE OR DELETE ON loop.runtime_facts
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER runtime_facts_no_truncate BEFORE TRUNCATE ON loop.runtime_facts
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER chat_messages_append_only BEFORE UPDATE OR DELETE ON loop.chat_messages
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER chat_messages_no_truncate BEFORE TRUNCATE ON loop.chat_messages
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER box_events_append_only BEFORE UPDATE OR DELETE ON loop.box_events
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER box_events_no_truncate BEFORE TRUNCATE ON loop.box_events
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

-- Spec 0056: an effect is never deleted, and changes once at most, from applied to compensated, naming what compensated
-- it; nothing else of the row ever changes.
CREATE OR REPLACE FUNCTION loop.effect_compensated_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'applied' OR NEW.status <> 'compensated' OR NEW.compensated_by IS NULL
     OR NEW.effect_id <> OLD.effect_id OR NEW.run_id <> OLD.run_id OR NEW.step_id IS DISTINCT FROM OLD.step_id
     OR NEW.effect_kind <> OLD.effect_kind OR NEW.target_ref <> OLD.target_ref
     OR NEW.payload_json <> OLD.payload_json OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'loop.effect_ledger: an effect is marked compensated once and never changed otherwise';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER effect_ledger_compensated_once BEFORE UPDATE ON loop.effect_ledger
  FOR EACH ROW EXECUTE FUNCTION loop.effect_compensated_once();
CREATE OR REPLACE TRIGGER effect_ledger_no_delete BEFORE DELETE ON loop.effect_ledger
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER effect_ledger_no_truncate BEFORE TRUNCATE ON loop.effect_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();

-- Spec 0057: a message is acknowledged once and never changed otherwise, nor deleted; an ontology version's content
-- never changes (only its status and times) and it is never deleted; the ontology history only grows.
CREATE OR REPLACE FUNCTION loop.agent_message_acked_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.acked_at IS NOT NULL OR NEW.acked_at IS NULL
     OR NEW.message_id <> OLD.message_id OR NEW.from_run_id <> OLD.from_run_id OR NEW.to_run_id <> OLD.to_run_id
     OR NEW.from_agent IS DISTINCT FROM OLD.from_agent OR NEW.to_agent IS DISTINCT FROM OLD.to_agent
     OR NEW.channel <> OLD.channel OR NEW.message_type <> OLD.message_type
     OR NEW.in_reply_to IS DISTINCT FROM OLD.in_reply_to OR NEW.payload_json <> OLD.payload_json
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'loop.agent_messages: a message is acknowledged once and never changed otherwise';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER agent_messages_acked_once BEFORE UPDATE ON loop.agent_messages
  FOR EACH ROW EXECUTE FUNCTION loop.agent_message_acked_once();
CREATE OR REPLACE TRIGGER agent_messages_no_delete BEFORE DELETE ON loop.agent_messages
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER agent_messages_no_truncate BEFORE TRUNCATE ON loop.agent_messages
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();

CREATE OR REPLACE FUNCTION loop.ontology_version_content_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.version_id <> OLD.version_id OR NEW.version <> OLD.version OR NEW.base_version <> OLD.base_version
     OR NEW.base_sha256 <> OLD.base_sha256 OR NEW.document_json <> OLD.document_json
     OR NEW.document_sha256 <> OLD.document_sha256 OR NEW.patch_json <> OLD.patch_json
     OR NEW.proposed_by_run_id IS DISTINCT FROM OLD.proposed_by_run_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'loop.ontology_versions: a version''s content never changes, only its status';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER ontology_versions_content_fixed BEFORE UPDATE ON loop.ontology_versions
  FOR EACH ROW EXECUTE FUNCTION loop.ontology_version_content_fixed();
CREATE OR REPLACE TRIGGER ontology_versions_no_delete BEFORE DELETE ON loop.ontology_versions
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER ontology_versions_no_truncate BEFORE TRUNCATE ON loop.ontology_versions
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER ontology_history_append_only BEFORE UPDATE OR DELETE ON loop.ontology_history
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER ontology_history_no_truncate BEFORE TRUNCATE ON loop.ontology_history
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();

-- Spec 0059: a connector approval moves once from pending to approved or rejected, and once from approved to executed
-- or failed; its request (connector, kind, action, parameters, run, requester, time) never changes, and it is never
-- deleted.
CREATE OR REPLACE FUNCTION loop.connector_approval_moves_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected'))
          OR (OLD.status = 'approved' AND NEW.status IN ('executed', 'failed')))
     OR NEW.approval_id <> OLD.approval_id OR NEW.connector_id <> OLD.connector_id OR NEW.kind <> OLD.kind
     OR NEW.action <> OLD.action OR NEW.params_json <> OLD.params_json OR NEW.run_id IS DISTINCT FROM OLD.run_id
     OR NEW.requested_by <> OLD.requested_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'loop.connector_approvals: an approval moves pending, approved or rejected, then executed or failed, once';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER connector_approvals_moves_once BEFORE UPDATE ON loop.connector_approvals
  FOR EACH ROW EXECUTE FUNCTION loop.connector_approval_moves_once();
CREATE OR REPLACE TRIGGER connector_approvals_no_delete BEFORE DELETE ON loop.connector_approvals
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE OR REPLACE TRIGGER connector_approvals_no_truncate BEFORE TRUNCATE ON loop.connector_approvals
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();

CREATE OR REPLACE FUNCTION loop.run_identity_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.run_id <> OLD.run_id OR NEW.graph_id <> OLD.graph_id OR NEW.graph_sha256 <> OLD.graph_sha256
     OR NEW.inputs <> OLD.inputs OR NEW.created_at <> OLD.created_at
     OR NEW.changed_files_json <> OLD.changed_files_json OR NEW.dry_run <> OLD.dry_run THEN
    RAISE EXCEPTION 'loop.runs: a run''s identity, graph, inputs and changed files never change, nor dry_run';
  END IF;
  IF OLD.status IN ('DELIVERED', 'ABORTED') THEN
    RAISE EXCEPTION 'loop.runs: a % run is final', OLD.status;
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER runs_identity_fixed BEFORE UPDATE ON loop.runs
  FOR EACH ROW EXECUTE FUNCTION loop.run_identity_fixed();

-- Spec 0039: the task board's least privilege, for the platform's two facts-db roles where they exist (this file still
-- creates no role, and USAGE on schema loop stays the platform's to grant): facts_reader reads the board, facts_loader
-- reads and writes tasks (no DELETE: a task is closed, never removed) and only appends events. GRANT again is a no-op.
-- Spec 0040: the same for the workbench's change trail: facts_reader reads it, facts_loader only appends to it.
-- Spec 0041: and the runtime facts: facts_reader reads them, facts_loader reads and appends (no UPDATE, no DELETE);
-- facts_reader also reads the retrieval documents and chunks (never the retrieval log), for hub-mcp's rag_search.
-- Spec 0042: the connectors and plugins, configuration changed in place: facts_reader reads them, facts_loader reads and
-- changes them (a connector holds a reference to its key, never the key).
-- Spec 0043: the chat threads and messages, for loop-engine (which signs in as facts_loader): it reads and changes
-- threads (no DELETE: a thread is archived, never removed) and only appends messages. facts_reader gets neither: a
-- transcript is read only through loop-engine, never by hub-mcp.
-- Spec 0044: the harness queue, for loop-engine: it reads, registers and changes workers and enqueues, claims and
-- completes jobs (no DELETE on either: a worker goes offline, a job ends). facts_reader reads the workers (which name
-- no address) and never the jobs, whose prompts may be an admin's chat.
-- Spec 0045: the ontology projection: facts_reader reads it, facts_loader (loop-engine) reads and replaces it (DELETE
-- too, so a sync removes a kind or predicate the source no longer has).
-- Spec 0046: the boxes, for loop-engine: it reads, launches and changes box executions (no DELETE: a box is stopped,
-- never removed) and only appends their events. facts_reader reads the executions (an agent, a target, a status) and
-- never the events, whose log and terminal lines are read only through loop-engine, by an admin.
-- Spec 0047: the scheduled triggers, for loop-engine: it reads, makes, changes and deletes them; facts_reader reads them
-- (a name, a graph, an interval and a payload that holds no key).
-- Spec 0049: the skill sources likewise: loop-engine reads, adds, changes and deletes them; facts_reader reads them (a
-- name, a URL and ref or a skill's text, none of it a key).
-- Spec 0050: the box templates likewise: loop-engine reads, adds, changes and deletes them; facts_reader reads them (an
-- image, an argv command, bounds and an egress policy, none of it a key).
-- Spec 0056: the effect ledger, as the board's events: facts_reader reads it (a run, a kind, a target and a payload that
-- holds no key), facts_loader reads, appends and marks an effect compensated (UPDATE, which the trigger above allows
-- only once and only for that), never DELETE.
-- Spec 0057: the agents' messages, for loop-engine: it reads, sends and acknowledges them (UPDATE, which the trigger
-- allows only for that), never DELETE; facts_reader never reads them (a payload is a run's working state). The ontology
-- versions likewise (UPDATE of a status only) and the history appended only; facts_reader reads both.
-- Spec 0059: the connector approvals, for loop-engine: it reads, queues and decides them (UPDATE, which the trigger
-- allows only for a decision and its outcome), never DELETE; facts_reader never reads them (a queued write's
-- parameters, a comment's body say, are read only through loop-engine, by an admin).
-- Spec 0080: the studio dashboards, for loop-engine: it reads, saves, replaces and deletes them; facts_reader never
-- reads them (a person's own dashboards, read only through loop-engine).
-- Spec 0082: the synergy store (workspace leases, lease events, handoff packets, minted ids, synergy sequences):
-- facts_reader reads all five; facts_loader reads, inserts, updates and deletes them.
-- Research & Signal Radar: signal_sources and signals (public feed sources and ingested signal items):
-- facts_reader reads both; facts_loader reads, inserts, updates and deletes both.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'facts_reader') THEN
    GRANT SELECT ON loop.work_tasks, loop.work_events TO facts_reader;
    GRANT SELECT ON loop.workbench_changes TO facts_reader;
    GRANT SELECT ON loop.runtime_facts, loop.rag_documents, loop.rag_chunks TO facts_reader;
    GRANT SELECT ON loop.workbench_connectors, loop.workbench_plugins TO facts_reader;
    GRANT SELECT ON loop.harness_workers TO facts_reader;
    GRANT SELECT ON loop.ontology_meta, loop.ontology_kinds, loop.ontology_predicates TO facts_reader;
    GRANT SELECT ON loop.box_executions TO facts_reader;
    GRANT SELECT ON loop.scheduled_triggers TO facts_reader;
    GRANT SELECT ON loop.skill_sources TO facts_reader;
    GRANT SELECT ON loop.box_templates TO facts_reader;
    GRANT SELECT ON loop.effect_ledger TO facts_reader;
    GRANT SELECT ON loop.ontology_versions, loop.ontology_history TO facts_reader;
    GRANT SELECT ON loop.workspace_leases, loop.workspace_lease_events, loop.handoff_packets, loop.minted_ids,
      loop.synergy_sequences TO facts_reader;
    GRANT SELECT ON loop.signal_sources, loop.signals TO facts_reader;
    GRANT SELECT ON loop.loop_preferences, loop.loop_decision_cards, loop.intake_items, loop.intake_events,
      loop.capability_gaps, loop.step_timing_spans, loop.pr_roti_records, loop.ops_brief_nodes,
      loop.ops_brief_edges, loop.ops_brief_candidates, loop.run_receipts, loop.tool_mastery_cards,
      loop.trigger_events, loop.canary_runs, loop.agent_anti_resume, loop.agent_peer_reviews,
      loop.agent_channel_bindings, loop.agent_stop_states, loop.agent_governance_events,
      loop.x_radar_items TO facts_reader;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'facts_loader') THEN
    GRANT SELECT, INSERT, UPDATE ON loop.work_tasks TO facts_loader;
    GRANT SELECT, INSERT ON loop.work_events TO facts_loader;
    GRANT USAGE, SELECT ON SEQUENCE loop.work_events_seq_seq TO facts_loader;
    GRANT SELECT, INSERT ON loop.workbench_changes TO facts_loader;
    GRANT USAGE, SELECT ON SEQUENCE loop.workbench_changes_seq_seq TO facts_loader;
    GRANT SELECT, INSERT ON loop.runtime_facts TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.workbench_connectors, loop.workbench_plugins TO facts_loader;
    GRANT SELECT, INSERT, UPDATE ON loop.chat_threads TO facts_loader;
    GRANT SELECT, INSERT ON loop.chat_messages TO facts_loader;
    GRANT SELECT, INSERT, UPDATE ON loop.harness_workers, loop.harness_jobs TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.ontology_meta, loop.ontology_kinds, loop.ontology_predicates
      TO facts_loader;
    GRANT SELECT, INSERT, UPDATE ON loop.box_executions TO facts_loader;
    GRANT SELECT, INSERT ON loop.box_events TO facts_loader;
    GRANT USAGE, SELECT ON SEQUENCE loop.box_events_seq_seq TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.scheduled_triggers TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.skill_sources TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.box_templates TO facts_loader;
    GRANT SELECT, INSERT, UPDATE ON loop.effect_ledger TO facts_loader;
    GRANT SELECT, INSERT, UPDATE ON loop.agent_messages, loop.ontology_versions TO facts_loader;
    GRANT SELECT, INSERT ON loop.ontology_history TO facts_loader;
    GRANT USAGE, SELECT ON SEQUENCE loop.ontology_history_seq_seq TO facts_loader;
    GRANT SELECT, INSERT, UPDATE ON loop.connector_approvals TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.studio_dashboards TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.workspace_leases, loop.workspace_lease_events, loop.handoff_packets,
      loop.minted_ids, loop.synergy_sequences TO facts_loader;
    GRANT USAGE, SELECT ON SEQUENCE loop.workspace_lease_events_event_id_seq TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.signal_sources, loop.signals TO facts_loader;
    GRANT SELECT, INSERT, UPDATE, DELETE ON loop.loop_preferences, loop.loop_decision_cards, loop.intake_items,
      loop.intake_events, loop.capability_gaps, loop.harness_events, loop.harness_thread_acks, loop.box_exec_audit,
      loop.step_timing_spans, loop.pr_roti_records, loop.ops_brief_nodes, loop.ops_brief_edges,
      loop.ops_brief_candidates, loop.run_receipts, loop.studio_room_layouts, loop.studio_room_history,
      loop.tool_mastery_cards, loop.trigger_events, loop.canary_runs, loop.agent_anti_resume,
      loop.agent_peer_reviews, loop.agent_channel_bindings, loop.agent_stop_states,
      loop.agent_governance_events, loop.x_radar_items TO facts_loader;
    GRANT USAGE, SELECT ON SEQUENCE loop.pr_roti_records_id_seq, loop.run_receipts_id_seq,
      loop.studio_room_history_id_seq, loop.canary_runs_id_seq TO facts_loader;
  END IF;
END
$$;

COMMIT;
