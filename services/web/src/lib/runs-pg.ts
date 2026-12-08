// The runs view's PostgreSQL 16 reader (spec 0022). Reads loop-engine's run checkpoints in schema `loop`
// (loop.runs, loop.steps, loop.events) from the same server and login as the facts view (HUB_FACTS_DSN, PGPASSFILE),
// through facts-pg.ts's read-only connection: default_transaction_read_only on, a 5 second statement and connect
// timeout, one BEGIN READ ONLY transaction rolled back and closed. It never imports loop-engine (AGENTS.md rule 9):
// the columns of loop-engine's sql/loop_schema.sql are the contract. Every caller value is a bound parameter. Only
// runs.ts imports this module; it imports pg only through facts-pg.ts.
import { PgFactsError, withReader } from './facts-pg'

type Client = Parameters<Parameters<typeof withReader>[1]>[0]
type Row = Record<string, unknown>

/** The name a failure's fixed message gives the database. */
export const WHAT = 'the loop runs database'

/** SQLSTATEs that mean schema `loop` is not there for this login yet: no table or schema, or no grant on it. */
export const ABSENT_CODES: Readonly<Record<string, string>> = {
  '42P01': 'schema loop or one of its tables does not exist',
  '3F000': 'schema loop does not exist',
  '42501': 'the reader\'s login may not read schema loop',
}

// A time as UTC ISO 8601 with microseconds, whatever the session's TimeZone.
const T = (expr: string) => `to_char(${expr} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

// A run with its token totals, summed from its steps; finished_at is the time a final status was written.
const RUN_SELECT = 'SELECT r.run_id, r.graph_id, r.status, r.final_node, r.receipt_sha256,'
  + ' COALESCE(t.tokens_in, 0)::text AS total_tokens_in, COALESCE(t.tokens_out, 0)::text AS total_tokens_out,'
  + ` ${T('r.created_at')} AS created_at, ${T('r.updated_at')} AS updated_at,`
  + ` CASE WHEN r.status IN ('DELIVERED', 'ABORTED', 'FAILED') THEN ${T('r.updated_at')} END AS finished_at,`
  // Spec 0062: the run that started this one (spec 0056's parent_run_id), through to_jsonb so an older schema reads as none.
  + " (to_jsonb(r) ->> 'parent_run_id') AS parent_run_id,"
  // Spec 0064 (XR-M24): the paths a dry run declared (loop.runs.changed_files_json, JSON text), through to_jsonb too.
  + " (to_jsonb(r) ->> 'changed_files_json') AS changed_files_json,"
  // Spec 0074 (XR-H39): a fork's lineage, the two inputs loop-engine's POST /runs/<id>/fork records (spec 0056); no other
  // input is read.
  + " (r.inputs ->> 'forked_from_run_id') AS forked_from_run_id, (r.inputs ->> 'forked_from_step') AS forked_from_step,"
  // Spec 0074 (XR-H15): the cost its steps reported (loop.steps.cost_usd, NULL when a step reported none, never 0) and how
  // many reported one, through to_jsonb so a schema from before the column reads as none reported.
  + ' t.cost_usd::text AS cost_usd, COALESCE(t.priced_steps, 0)::text AS priced_steps,'
  // Spec 0079: how many steps it has taken and its newest step's node, where a live run's agent is now.
  + ' t.step_count::text AS step_count,'
  + ' (SELECT c.node_id FROM loop.steps AS c WHERE c.run_id = r.run_id ORDER BY c.seq DESC LIMIT 1) AS current_node'
  + ' FROM loop.runs AS r LEFT JOIN LATERAL (SELECT SUM(s.tokens_in) AS tokens_in, SUM(s.tokens_out) AS tokens_out,'
  + " SUM((to_jsonb(s) ->> 'cost_usd')::numeric) AS cost_usd, COUNT(to_jsonb(s) ->> 'cost_usd') AS priced_steps, COUNT(*) AS step_count"
  + ' FROM loop.steps AS s WHERE s.run_id = r.run_id) AS t ON true'

// $1 status or NULL, $2 rows to fetch. Newest change first, as loop-engine's own list orders.
export const LIST_SQL = `${RUN_SELECT} WHERE ($1::text IS NULL OR r.status = $1::text) ORDER BY r.updated_at DESC, r.run_id COLLATE "C" LIMIT $2::int`
// Spec 0044: the run's lease, from loop.runs' lease_owner, lease_expires_at and heartbeat_at, read through to_jsonb so
// a schema from before them reads as no lease rather than failing; its state as loop-engine's GET /runs/<id> names it.
const L = (col: string) => `(to_jsonb(r) ->> '${col}')`
const LT = (col: string) => `CASE WHEN ${L(col)} IS NULL THEN NULL ELSE ${T(`${L(col)}::timestamptz`)} END`
const LEASE_SELECT = `, ${L('lease_owner')} AS lease_owner, ${LT('lease_expires_at')} AS lease_expires_at, ${LT('heartbeat_at')} AS heartbeat_at,`
  + ` CASE WHEN ${L('lease_owner')} IS NULL AND ${L('lease_expires_at')} IS NULL THEN 'none' WHEN r.status IN ('DELIVERED', 'ABORTED', 'FAILED') THEN 'ended'`
  + ` WHEN ${L('lease_expires_at')} IS NULL THEN 'released' WHEN ${L('lease_expires_at')}::timestamptz > now() THEN 'active' ELSE 'expired' END AS lease_state`
// $1 run_id.
export const RUN_SQL = `${RUN_SELECT.replace(' FROM loop.runs AS r', `${LEASE_SELECT} FROM loop.runs AS r`)} WHERE r.run_id = $1::text`
// $1 run_id, $2 how many of the newest rows; returned oldest first.
// Spec 0064 (XR-M24): of a step's output only two keys are read, never the rest (a worker's stdout stays unread): a
// unified diff a worker left as text (`diff`, its first DIFF_MAX characters) and the paths it changed (`changed_files`,
// as the CLI builder records them).
export const DIFF_MAX = 12000
export const STEPS_SQL = `SELECT step_index, node_id, round_num, status, verdict, tokens_in::text AS tokens_in, tokens_out::text AS tokens_out, receipt_sha256, ${T('created_at')} AS created_at,`
  + ` CASE WHEN jsonb_typeof(output -> 'diff') = 'string' THEN left(output ->> 'diff', ${DIFF_MAX}) END AS diff,`
  + " CASE WHEN jsonb_typeof(output -> 'changed_files') = 'array' THEN output -> 'changed_files' END AS changed_files,"
  // Spec 0074 (XR-H15): the step's reported cost (NULL when it reported none), through to_jsonb as above.
  + " (to_jsonb(s) ->> 'cost_usd') AS cost_usd"
  + ' FROM (SELECT * FROM loop.steps WHERE run_id = $1::text ORDER BY seq DESC LIMIT $2::int) AS s ORDER BY step_index, seq'
// Spec 0057: an agent_message event's body (the two runs, agents, channel and type; never the payload) is read too.
export const EVENTS_SQL = `SELECT kind, node_id, step_index, ${T('created_at')} AS created_at,`
  + " CASE WHEN kind = 'agent_message' THEN body END AS body"
  + ' FROM (SELECT * FROM loop.events WHERE run_id = $1::text ORDER BY event_id DESC LIMIT $2::int) AS e ORDER BY event_id'
export const COUNTS_SQL = 'SELECT (SELECT COUNT(*) FROM loop.steps WHERE run_id = $1::text)::text AS steps, (SELECT COUNT(*) FROM loop.events WHERE run_id = $1::text)::text AS events'

/** Schema `loop` is not there for this login: why, as fixed text with its SQLSTATE. */
export class LoopAbsent extends Error {}
/** A refused DSN or a database that cannot be read (500): facts-pg.ts's fixed text and at most a code. */
export class LoopReadError extends Error {}

async function read<T>(dsn: string, fn: (c: Client) => Promise<T>): Promise<T> {
  try { return await withReader(dsn, fn, WHAT) } catch (e) {
    if (!(e instanceof PgFactsError)) throw e
    if (e.code && e.code in ABSENT_CODES) throw new LoopAbsent(`${ABSENT_CODES[e.code]} (${e.code})`)
    throw new LoopReadError(e.message)
  }
}

/** At most `fetch` runs, newest change first, optionally of one status. */
export async function pgRuns(dsn: string, status: string | null, fetch: number): Promise<Row[]> {
  return read(dsn, async (c) => (await c.query<Row>(LIST_SQL, [status, fetch])).rows)
}

/** One run, its newest `max` steps and events (oldest first) and how many of each it has; null when there is no such run. */
export async function pgRun(dsn: string, runId: string, max: number): Promise<{ run: Row; steps: Row[]; events: Row[]; counts: Row } | null> {
  return read(dsn, async (c) => {
    const run = (await c.query<Row>(RUN_SQL, [runId])).rows[0]
    if (!run) return null
    const steps = (await c.query<Row>(STEPS_SQL, [runId, max])).rows
    const events = (await c.query<Row>(EVENTS_SQL, [runId, max])).rows
    const counts = (await c.query<Row>(COUNTS_SQL, [runId])).rows[0]
    return { run, steps, events, counts }
  })
}

// Spec 0039: the task board, read-only, for /work while loop control is off. loop.work_tasks' columns, times as above.
// $1 rows to fetch. p0 first, then the last changed first, as loop-engine's own list orders.
export const TASKS_SQL = 'SELECT id, title, description, status, priority, assignee_agent_id, created_by, claimed_by,'
  + ` CASE WHEN claimed_at IS NULL THEN NULL ELSE ${T('claimed_at')} END AS claimed_at, parent_task_id, run_id, repo, spec_ref,`
  + ` labels, acceptance, version, ${T('created_at')} AS created_at, ${T('updated_at')} AS updated_at`
  + ' FROM loop.work_tasks ORDER BY priority, updated_at DESC, id LIMIT $1::int'
export const TASK_COUNTS_SQL = 'SELECT status, COUNT(*)::text AS n FROM loop.work_tasks GROUP BY status'

/** At most `fetch` tasks of the board and every task's count by status. */
export async function pgWorkTasks(dsn: string, fetch: number): Promise<{ tasks: Row[]; counts: Row[] }> {
  return read(dsn, async (c) => ({ tasks: (await c.query<Row>(TASKS_SQL, [fetch])).rows, counts: (await c.query<Row>(TASK_COUNTS_SQL)).rows }))
}
