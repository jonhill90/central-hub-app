-- loop-engine checkpoints, PostgreSQL 16 (spec 0019). The same tables and columns as the SQLite store in
-- src/loop_engine/checkpoint.py (tests/test_loop_schema_pg.py compares them and loads a real run's rows here).
--
-- Applied once to an empty database by its owner, for example: psql -v ON_ERROR_STOP=1 -f sql/loop_schema.sql
-- The role that owns schema `loop`, and who may read it, are the platform's to grant; this file creates no role.
-- Steps and events are append-only: a trigger refuses UPDATE, DELETE and TRUNCATE. A run row changes only its
-- status, final node and receipt, and never leaves DELIVERED or ABORTED. A steer message is consumed once.
-- Removing it: DROP SCHEMA loop CASCADE (export first with pg_dump -n loop).

BEGIN;

CREATE SCHEMA loop;

CREATE TABLE loop.runs (
  run_id         TEXT PRIMARY KEY CHECK (run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  graph_id       TEXT NOT NULL CHECK (length(graph_id) BETWEEN 1 AND 128),
  graph_sha256   TEXT NOT NULL CHECK (graph_sha256 ~ '^[0-9a-f]{64}$'),
  inputs         JSONB NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED')),
  final_node     TEXT,
  receipt        JSONB,
  receipt_sha256 TEXT CHECK (receipt_sha256 IS NULL OR receipt_sha256 ~ '^[0-9a-f]{64}$'),
  created_at     TIMESTAMPTZ NOT NULL,
  updated_at     TIMESTAMPTZ NOT NULL
);

CREATE TABLE loop.steps (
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
CREATE INDEX steps_run_index ON loop.steps (run_id, step_index);

CREATE TABLE loop.events (
  event_id   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES loop.runs (run_id),
  kind       TEXT NOT NULL CHECK (kind IN ('created', 'resumed', 'ask', 'answer', 'steer', 'finished')),
  node_id    TEXT,
  step_index INTEGER CHECK (step_index IS NULL OR step_index >= 0),
  body       JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX events_run ON loop.events (run_id, event_id);

CREATE TABLE loop.steer_inbox (
  steer_id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              TEXT NOT NULL REFERENCES loop.runs (run_id),
  message             TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 4000),
  created_at          TIMESTAMPTZ NOT NULL,
  consumed_step_index INTEGER CHECK (consumed_step_index IS NULL OR consumed_step_index >= 0),
  consumed_at         TIMESTAMPTZ,
  CHECK ((consumed_step_index IS NULL) = (consumed_at IS NULL))
);
CREATE INDEX steer_inbox_run ON loop.steer_inbox (run_id, steer_id);

CREATE FUNCTION loop.refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'loop.% is append-only', TG_TABLE_NAME;
END
$$;

CREATE TRIGGER steps_append_only BEFORE UPDATE OR DELETE ON loop.steps
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE TRIGGER steps_no_truncate BEFORE TRUNCATE ON loop.steps
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON loop.events
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE TRIGGER events_no_truncate BEFORE TRUNCATE ON loop.events
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE TRIGGER steer_inbox_no_delete BEFORE DELETE ON loop.steer_inbox
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE TRIGGER steer_inbox_no_truncate BEFORE TRUNCATE ON loop.steer_inbox
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();
CREATE TRIGGER runs_no_delete BEFORE DELETE ON loop.runs
  FOR EACH ROW EXECUTE FUNCTION loop.refuse_change();
CREATE TRIGGER runs_no_truncate BEFORE TRUNCATE ON loop.runs
  FOR EACH STATEMENT EXECUTE FUNCTION loop.refuse_change();

CREATE FUNCTION loop.steer_consumed_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.consumed_at IS NOT NULL
     OR NEW.steer_id <> OLD.steer_id OR NEW.run_id <> OLD.run_id
     OR NEW.message <> OLD.message OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'loop.steer_inbox: a message is consumed once and never changed';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER steer_inbox_consumed_once BEFORE UPDATE ON loop.steer_inbox
  FOR EACH ROW EXECUTE FUNCTION loop.steer_consumed_once();

CREATE FUNCTION loop.run_identity_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.run_id <> OLD.run_id OR NEW.graph_id <> OLD.graph_id OR NEW.graph_sha256 <> OLD.graph_sha256
     OR NEW.inputs <> OLD.inputs OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'loop.runs: a run''s identity, graph and inputs never change';
  END IF;
  IF OLD.status IN ('DELIVERED', 'ABORTED') THEN
    RAISE EXCEPTION 'loop.runs: a % run is final', OLD.status;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER runs_identity_fixed BEFORE UPDATE ON loop.runs
  FOR EACH ROW EXECUTE FUNCTION loop.run_identity_fixed();

COMMIT;
