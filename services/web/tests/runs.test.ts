import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DETAIL_MAX, LIMIT_DEFAULT, RunsError, checkRunId, get, list, parseRunQuery, type RunList, type RunQuery } from '@/lib/runs'
import { COUNTS_SQL, EVENTS_SQL, LIST_SQL, RUN_SQL, STEPS_SQL } from '@/lib/runs-pg'
import { DSN, mockLoop, sent } from './runs-fixture'

// Spec 0022, the cases that need no PostgreSQL server: tests/runs-pg.test.ts has those that do.
const Q = (over: Partial<RunQuery> = {}): RunQuery => ({ status: null, limit: LIMIT_DEFAULT, ...over })
const ENV = ['HUB_FACTS_DSN', 'HUB_FACTS_DB', 'HUB_ALLOW_OPEN_DATA', 'HUB_AUTH', 'PGPASSFILE'] as const
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const resetEnv = () => { for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
const ok = (a: RunList) => { if (!a.available) throw new Error('expected available'); return a }
async function failure(f: () => unknown): Promise<RunsError> {
  try { await f() } catch (e) { expect(e).toBeInstanceOf(RunsError); return e as RunsError }
  throw new Error('expected a failure')
}
const LEAKS = ['q7', 'dbhost', '5999', 'dbname', 'user-q7', 'pw-q7', 'secret-text']

describe('runs view, reader (spec 0022)', () => {
  beforeEach(() => { for (const k of ENV) delete process.env[k]; process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { resetEnv(); vi.restoreAllMocks() })

  it('refuses a bad status, limit or parameter, and checks the runId before any query', async () => {
    expect(parseRunQuery([])).toEqual({ status: null, limit: 50 })
    expect(parseRunQuery([['status', 'PAUSED_ASK'], ['limit', '200']])).toEqual({ status: 'PAUSED_ASK', limit: 200 })
    for (const pairs of [[['limit', '0']], [['limit', '201']], [['limit', '1.5']], [['limit', '-1']], [['status', 'done']], [['status', 'delivered']], [['nope', '1']], [['status', 'FAILED'], ['status', 'ABORTED']], [['status', '']]] as [string, string][][]) {
      let err: unknown
      try { parseRunQuery(pairs) } catch (e) { err = e }
      expect(err, JSON.stringify(pairs)).toBeInstanceOf(RunsError)
      expect((err as RunsError).status).toBe(400)
    }
    for (const id of ['a', 'run-1', 'R_2.x', '9', 'a'.repeat(128)]) expect(checkRunId(id)).toBe(id)
    mockLoop()
    process.env.HUB_FACTS_DSN = DSN
    for (const id of ['', '-a', '.a', '_a', 'a b', 'a/b', "x' OR '1'='1", 'a%20b', 'a'.repeat(129), 'ü', 'a\0']) {
      expect((await failure(() => get(id))).status, id).toBe(400)
    }
    // The runId and the parameters are refused even while the view is closed, and nothing reached the database.
    delete process.env.HUB_ALLOW_OPEN_DATA
    expect((await failure(() => get('../x'))).status).toBe(400)
    expect((await failure(() => list(Q({ limit: 0 })))).status).toBe(400)
    expect((await failure(() => list(Q({ status: 'nope' as never })))).status).toBe(400)
    expect(sent).toEqual([])
  })

  it('answers available false, never an error, while closed, without HUB_FACTS_DSN, or without schema loop', async () => {
    delete process.env.HUB_ALLOW_OPEN_DATA
    process.env.HUB_FACTS_DSN = DSN
    for (const call of [() => list(Q()), () => get('r-delivered')]) expect(await call()).toEqual({ available: false, reason: 'sign_in_off', detail: 'the runs view is closed: sign-in is off' })
    process.env.HUB_AUTH = 'oidc'
    // Unset, or only spaces, and a SQLite fact graph does not count: the runs are read only from PostgreSQL.
    for (const v of [undefined, '', '  ']) {
      if (v === undefined) delete process.env.HUB_FACTS_DSN; else process.env.HUB_FACTS_DSN = v
      process.env.HUB_FACTS_DB = '/tmp/graph.db'
      for (const call of [() => list(Q()), () => get('r-delivered')]) expect(await call()).toEqual({ available: false, reason: 'loop_schema_unavailable', detail: 'HUB_FACTS_DSN is not set' })
    }
    // Schema loop missing, a table missing, or no grant on it.
    process.env.HUB_FACTS_DSN = DSN
    for (const [code, detail] of [['42P01', 'schema loop or one of its tables does not exist (42P01)'], ['3F000', 'schema loop does not exist (3F000)'], ['42501', "the reader's login may not read schema loop (42501)"]]) {
      vi.restoreAllMocks()
      mockLoop(Object.assign(new Error('relation "loop.runs" does not exist at dbhost-q7 for user-q7'), { code }))
      for (const call of [() => list(Q()), () => get('r-delivered')]) {
        const a = await call()
        expect(a).toEqual({ available: false, reason: 'loop_schema_unavailable', detail })
        for (const part of LEAKS) expect(JSON.stringify(a)).not.toContain(part)
      }
      // The transaction was still rolled back.
      expect(sent.map((s) => s.sql).at(-1)).toBe('ROLLBACK')
    }
  })

  it('any other failure is a 500 with fixed text and only a code, naming no part of the DSN', async () => {
    process.env.HUB_FACTS_DSN = DSN
    for (const [code, want] of [['57014', 'the loop runs database could not be read (57014)'], ['28P01', 'the loop runs database could not be read (28P01)'], ['ECONNREFUSED', 'the loop runs database could not be read (ECONNREFUSED)'], ['host dbhost-q7', 'the loop runs database could not be read']]) {
      vi.restoreAllMocks()
      mockLoop(Object.assign(new Error('password authentication failed for user "user-q7" at dbhost-q7:5999/dbname-q7, secret-text'), { code }))
      for (const call of [() => list(Q()), () => get('r-delivered')]) {
        const err = await failure(call)
        expect([err.status, err.message]).toEqual([500, want])
      }
    }
    // A DSN the facts view would refuse is refused here too, echoing none of it.
    vi.restoreAllMocks()
    mockLoop()
    for (const [dsn, why] of [['host=dbhost-q7 dbname=dbname-q7 user=user-q7 password=pw-q7', /must be a postgresql:\/\/ or postgres:\/\/ URI/], ['postgresql://user-q7:pw-q7@dbhost-q7:5999/dbname-q7', /must not hold a password/]] as const) {
      process.env.HUB_FACTS_DSN = dsn
      const err = await failure(() => list(Q()))
      expect(err.status).toBe(500)
      expect(err.message).toMatch(why)
      for (const part of LEAKS) expect(err.message).not.toContain(part)
    }
    expect(sent).toEqual([])
  })

  it('lists runs newest change first with token totals, finished_at and truncation, each value a bound parameter', async () => {
    process.env.HUB_FACTS_DSN = DSN
    mockLoop()
    const all = ok(await list(Q()))
    expect(all.runs.map((r) => r.run_id)).toEqual(['r-running', 'r-paused', 'r-failed', 'r-delivered', 'r-aborted'])
    expect(all).toMatchObject({ filters: { status: null }, limit: 50, count: 5, truncated: false })
    expect(all.runs.find((r) => r.run_id === 'r-delivered')).toEqual({
      run_id: 'r-delivered', graph_id: 'review-loop', status: 'DELIVERED', final_node: 'deliver', total_tokens_in: 2000, total_tokens_out: 340,
      created_at: '2026-12-01T10:00:00.250000Z', updated_at: '2026-12-01T10:05:00.000000Z', finished_at: '2026-12-01T10:05:00.000000Z', receipt_sha256: 'a'.repeat(64),
    })
    expect(all.runs.find((r) => r.run_id === 'r-running')).toMatchObject({ finished_at: null, receipt_sha256: null, final_node: null, total_tokens_in: 500 })
    expect(all.runs.find((r) => r.run_id === 'r-paused')).toMatchObject({ total_tokens_in: 0, total_tokens_out: 0 })
    // limit + 1 rows are fetched to set truncated; the status is the first bound parameter, never part of the SQL.
    const two = ok(await list(Q({ limit: 2 })))
    expect([two.count, two.truncated]).toEqual([2, true])
    expect(sent.filter((s) => s.sql === LIST_SQL).at(-1)?.params).toEqual([null, 3])
    const failedOnly = ok(await list(Q({ status: 'FAILED' })))
    expect(failedOnly.runs.map((r) => r.run_id)).toEqual(['r-failed'])
    expect(sent.filter((s) => s.sql === LIST_SQL).at(-1)?.params).toEqual(['FAILED', 51])
    expect(ok(await list(Q({ status: 'RUNNING', limit: 1 })))).toMatchObject({ count: 1, truncated: false })
    // One fixed statement whatever the filter: the caller's values travel only as parameters.
    expect(sent.map((s) => s.sql).filter((x) => x !== 'BEGIN READ ONLY' && x !== 'ROLLBACK').every((x) => x === LIST_SQL)).toBe(true)
  })

  it('reads one run with its steps in order, verdicts, tokens, receipts and events; no such run is 404', async () => {
    process.env.HUB_FACTS_DSN = DSN
    mockLoop()
    const a = await get('r-delivered')
    if (!a.available) throw new Error('expected available')
    expect(a.run.status).toBe('DELIVERED')
    expect(a.steps.map((s) => [s.step_index, s.node_id, s.verdict, s.tokens_in, s.tokens_out])).toEqual([[0, 'build', null, 1200, 300], [1, 'judge', 'PASS', 800, 40], [2, 'deliver', null, 0, 0]])
    expect(a.steps[1]).toEqual({ step_index: 1, node_id: 'judge', round_num: 1, status: 'ok', verdict: 'PASS', tokens_in: 800, tokens_out: 40, receipt_sha256: '2'.repeat(64), created_at: '2026-12-01T10:03:00.000000Z' })
    expect(a.events).toEqual([
      { kind: 'created', node_id: null, step_index: null, created_at: '2026-12-01T10:00:00.250000Z' },
      { kind: 'steer', node_id: 'judge', step_index: 1, created_at: '2026-12-01T10:02:00.000000Z' },
      { kind: 'finished', node_id: 'deliver', step_index: null, created_at: '2026-12-01T10:05:00.000000Z' },
    ])
    expect([a.steps_total, a.events_total]).toEqual([3, 3])
    // Every statement took the runId as $1 and the cap as $2.
    expect(sent.filter((s) => [RUN_SQL, STEPS_SQL, EVENTS_SQL, COUNTS_SQL].includes(s.sql)).map((s) => s.params)).toEqual([['r-delivered'], ['r-delivered', DETAIL_MAX], ['r-delivered', DETAIL_MAX], ['r-delivered']])
    const empty = await get('r-paused')
    expect(empty).toMatchObject({ available: true, steps: [], steps_total: 0, events_total: 2 })
    const err = await failure(() => get('no-such-run'))
    expect([err.status, err.message]).toEqual([404, 'no run has this runId'])
  })
})
