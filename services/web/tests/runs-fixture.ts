// Spec 0022's fixture: a few runs in every status, as loop-engine writes them to schema `loop`. LOOP_SQL is this
// app's own copy of the columns of loop-engine's sql/loop_schema.sql that the reader uses (AGENTS.md rule 9: no
// service reads another's files); tests/runs-pg.test.ts loads it into a PostgreSQL 16 server. mockLoop() answers
// the reader's fixed statements from the same rows without a server, as pg would return them.
import { vi } from 'vitest'
import pg from 'pg'
import { COUNTS_SQL, EVENTS_SQL, LIST_SQL, RUN_SQL, STEPS_SQL } from '@/lib/runs-pg'

export const LOOP_SQL = `
CREATE SCHEMA loop;
CREATE TABLE loop.runs (
  run_id TEXT PRIMARY KEY CHECK (run_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  graph_id TEXT NOT NULL, graph_sha256 TEXT NOT NULL, inputs JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED')),
  final_node TEXT, receipt JSONB, receipt_sha256 TEXT, created_at TIMESTAMPTZ NOT NULL, updated_at TIMESTAMPTZ NOT NULL);
CREATE TABLE loop.steps (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run_id TEXT NOT NULL REFERENCES loop.runs (run_id),
  step_index INTEGER NOT NULL, node_id TEXT NOT NULL, round_num INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('ok', 'crash', 'timeout', 'malformed')),
  verdict TEXT CHECK (verdict IN ('PASS', 'FAIL', 'BLOCKED', 'ESCALATE', 'YES', 'NO')), output JSONB NOT NULL,
  reviewed_diff_sha256 TEXT, receipt_sha256 TEXT NOT NULL, tokens_in BIGINT NOT NULL DEFAULT 0, tokens_out BIGINT NOT NULL DEFAULT 0,
  next_node TEXT, created_at TIMESTAMPTZ NOT NULL);
CREATE TABLE loop.events (
  event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, run_id TEXT NOT NULL REFERENCES loop.runs (run_id),
  kind TEXT NOT NULL CHECK (kind IN ('created', 'resumed', 'ask', 'answer', 'steer', 'finished')),
  node_id TEXT, step_index INTEGER, body JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL);
`

const sha = (c: string) => c.repeat(64)
// run_id, graph_id, status, final_node, receipt_sha256, created_at, updated_at
export const RUNS: [string, string, string, string | null, string | null, string, string][] = [
  ['r-delivered', 'review-loop', 'DELIVERED', 'deliver', sha('a'), '2026-12-01T10:00:00.250000Z', '2026-12-01T10:05:00.000000Z'],
  ['r-running', 'review-loop', 'RUNNING', null, null, '2026-12-02T09:00:00.000000Z', '2026-12-02T09:01:00.000000Z'],
  ['r-paused', 'build-loop', 'PAUSED_ASK', null, null, '2026-12-02T07:00:00.000000Z', '2026-12-02T08:00:00.000000Z'],
  ['r-failed', 'build-loop', 'FAILED', 'judge', null, '2026-12-01T11:00:00.000000Z', '2026-12-01T12:00:00.000000Z'],
  ['r-aborted', 'review-loop', 'ABORTED', 'build', sha('b'), '2026-11-30T09:00:00.000000Z', '2026-11-30T10:00:00.000000Z'],
]
// run_id, step_index, node_id, round_num, status, verdict, receipt_sha256, tokens_in, tokens_out, created_at
export const STEPS: [string, number, string, number, string, string | null, string, number, number, string][] = [
  ['r-delivered', 0, 'build', 1, 'ok', null, sha('1'), 1200, 300, '2026-12-01T10:01:00.000000Z'],
  ['r-delivered', 1, 'judge', 1, 'ok', 'PASS', sha('2'), 800, 40, '2026-12-01T10:03:00.000000Z'],
  ['r-delivered', 2, 'deliver', 1, 'ok', null, sha('3'), 0, 0, '2026-12-01T10:04:00.000000Z'],
  ['r-running', 0, 'build', 1, 'ok', null, sha('4'), 500, 100, '2026-12-02T09:01:00.000000Z'],
  ['r-failed', 0, 'judge', 1, 'crash', 'FAIL', sha('5'), 7, 0, '2026-12-01T11:30:00.000000Z'],
]
// run_id, kind, node_id, step_index, created_at
export const EVENTS: [string, string, string | null, number | null, string][] = [
  ['r-delivered', 'created', null, null, '2026-12-01T10:00:00.250000Z'],
  ['r-delivered', 'steer', 'judge', 1, '2026-12-01T10:02:00.000000Z'],
  ['r-delivered', 'finished', 'deliver', null, '2026-12-01T10:05:00.000000Z'],
  ['r-paused', 'created', null, null, '2026-12-02T07:00:00.000000Z'],
  ['r-paused', 'ask', 'judge', 0, '2026-12-02T08:00:00.000000Z'],
]
export const FINAL = ['DELIVERED', 'ABORTED', 'FAILED']
// Spec 0044: the leases RUN_SQL reads (loop.runs' lease_owner, lease_expires_at and heartbeat_at, added by ALTER TABLE in
// loop-engine's schema, so LOOP_SQL above, from before them, shows they read as no lease when absent).
export const LEASES: Record<string, Record<string, string | null>> = {
  'r-running': { lease_owner: 'loop-engine:serve-1', lease_expires_at: '2026-12-02T09:02:30.000000Z', heartbeat_at: '2026-12-02T09:01:00.000000Z', lease_state: 'active' },
  'r-failed': { lease_owner: 'loop-engine:serve-0', lease_expires_at: '2026-12-01T11:31:00.000000Z', heartbeat_at: '2026-12-01T11:30:00.000000Z', lease_state: 'ended' },
}
const NO_LEASE = { lease_owner: null, lease_expires_at: null, heartbeat_at: null, lease_state: 'none' }

/** One run's row as the reader's RUN_SELECT returns it from pg: bigint sums as text, times as text. */
export function runRow(r: (typeof RUNS)[number]): Record<string, unknown> {
  const steps = STEPS.filter((s) => s[0] === r[0])
  return {
    run_id: r[0], graph_id: r[1], status: r[2], final_node: r[3], receipt_sha256: r[4],
    total_tokens_in: String(steps.reduce((n, s) => n + s[7], 0)), total_tokens_out: String(steps.reduce((n, s) => n + s[8], 0)),
    created_at: r[5], updated_at: r[6], finished_at: FINAL.includes(r[2]) ? r[6] : null,
  }
}

/** Every statement the reader sent, with its parameters. */
export const sent: { sql: string; params: unknown[] }[] = []

/**
 * Stands in for a PostgreSQL server with the fixture in schema `loop`: answers the reader's fixed statements by
 * text. With `fail`, the first statement after BEGIN throws it (an error with a SQLSTATE, say).
 */
export function mockLoop(fail?: object) {
  sent.length = 0
  vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(async () => {})
  vi.spyOn(pg.Client.prototype, 'end').mockImplementation(async () => {})
  vi.spyOn(pg.Client.prototype, 'query').mockImplementation((async (sql: string, params: unknown[] = []) => {
    sent.push({ sql, params })
    if (sql === 'BEGIN READ ONLY' || sql === 'ROLLBACK') return { rows: [] }
    if (fail) throw fail
    const byUpdated = [...RUNS].sort((a, b) => b[6].localeCompare(a[6]) || (a[0] < b[0] ? -1 : 1))
    if (sql === LIST_SQL) return { rows: byUpdated.filter((r) => params[0] === null || r[2] === params[0]).slice(0, params[1] as number).map(runRow) }
    if (sql === RUN_SQL) return { rows: RUNS.filter((r) => r[0] === params[0]).map((r) => ({ ...runRow(r), ...(LEASES[r[0]] ?? NO_LEASE) })) }
    if (sql === STEPS_SQL) {
      return { rows: STEPS.filter((s) => s[0] === params[0]).slice(-(params[1] as number)).map((s) => ({
        step_index: s[1], node_id: s[2], round_num: s[3], status: s[4], verdict: s[5], receipt_sha256: s[6], tokens_in: String(s[7]), tokens_out: String(s[8]), created_at: s[9] })) }
    }
    if (sql === EVENTS_SQL) return { rows: EVENTS.filter((e) => e[0] === params[0]).slice(-(params[1] as number)).map((e) => ({ kind: e[1], node_id: e[2], step_index: e[3], created_at: e[4] })) }
    if (sql === COUNTS_SQL) return { rows: [{ steps: String(STEPS.filter((s) => s[0] === params[0]).length), events: String(EVENTS.filter((e) => e[0] === params[0]).length) }] }
    throw new Error('unexpected statement')
  }) as never)
}

export const DSN = 'postgresql://user-q7@dbhost-q7:5999/dbname-q7?sslmode=disable'
