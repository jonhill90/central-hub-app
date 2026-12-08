import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import pg from 'pg'
import { DETAIL_MAX, LIMIT_DEFAULT, RunsError, get, list, type RunDetail, type RunList } from '@/lib/runs'
import { pgRun, pgRuns } from '@/lib/runs-pg'
import { EVENTS, LOOP_SQL, RUNS, STEPS } from './runs-fixture'
import { tmp } from './facts-fixture'

// Spec 0022's server rows: the runs reader against a PostgreSQL 16 server, through the same HUB_FACTS_DSN login and
// PGPASSFILE as the facts view. They run with HUB_FACTS_TEST_DSN (an admin login of a throwaway server) and are
// skipped where it is unset; CI's app job sets it (tests/workflows.test.ts, and facts-pg.test.ts's CI guard).
const ADMIN_DSN = process.env.HUB_FACTS_TEST_DSN ?? ''
const ENV = ['HUB_FACTS_DSN', 'HUB_FACTS_DB', 'HUB_ALLOW_OPEN_DATA', 'HUB_AUTH', 'PGPASSFILE'] as const
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const resetEnv = () => { for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
const ok = (a: RunList) => { if (!a.available) throw new Error(`expected available, got ${JSON.stringify(a)}`); return a }
const okRun = (a: RunDetail) => { if (!a.available) throw new Error(`expected available, got ${JSON.stringify(a)}`); return a }

describe.skipIf(!ADMIN_DSN)('runs view, reader against a PostgreSQL 16 server (spec 0022)', () => {
  const sfx = randomBytes(4).toString('hex')
  const DB = `runs_test_${sfx}`
  const EMPTY_DB = `runs_empty_${sfx}`
  const ROLE = `runs_reader_${sfx}`
  const UNGRANTED = `runs_nogrant_${sfx}`
  const PASSWORD = `pw:${randomBytes(8).toString('hex')}\\x`
  const admin = new URL(ADMIN_DSN || 'postgresql://localhost/unset')
  const host = admin.hostname
  const port = admin.port || '5432'
  const dsn = (role: string, db: string) => `postgresql://${role}@${host}:${port}/${db}?sslmode=disable`
  const READER_DSN = dsn(ROLE, DB)
  let pgpass = ''
  const adminOn = async <T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
    const u = new URL(ADMIN_DSN); u.pathname = '/' + database
    const c = new pg.Client({ connectionString: u.toString() })
    await c.connect()
    try { return await fn(c) } finally { await c.end() }
  }
  const counts = () => adminOn(DB, async (c) => (await c.query('SELECT (SELECT COUNT(*) FROM loop.runs) AS r, (SELECT COUNT(*) FROM loop.steps) AS s, (SELECT COUNT(*) FROM loop.events) AS e, (SELECT string_agg(run_id || status, \',\' ORDER BY run_id) FROM loop.runs) AS rows')).rows[0])

  beforeAll(async () => {
    await adminOn('postgres', async (c) => {
      for (const db of [DB, EMPTY_DB]) {
        await c.query(`CREATE DATABASE ${db} TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C' LOCALE_PROVIDER icu ICU_LOCALE 'en-US'`)
        await c.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`)
      }
      for (const role of [ROLE, UNGRANTED]) {
        await c.query(`CREATE ROLE ${role} LOGIN PASSWORD '${PASSWORD.replace(/'/g, "''")}'`)
        await c.query(`ALTER ROLE ${role} SET default_transaction_read_only = on`)
        await c.query(`ALTER ROLE ${role} SET statement_timeout = 5000`)
        for (const db of [DB, EMPTY_DB]) await c.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`)
      }
    })
    await adminOn(DB, async (c) => {
      await c.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC')
      // A session time zone far from UTC, so the reader's own UTC conversion is what the answers prove.
      await c.query("SET TIME ZONE 'Pacific/Auckland'")
      await c.query(LOOP_SQL)
      for (const r of RUNS) await c.query('INSERT INTO loop.runs (run_id, graph_id, graph_sha256, inputs, status, final_node, receipt_sha256, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [r[0], r[1], 'c'.repeat(64), '{}', r[2], r[3], r[4], r[5], r[6]])
      for (const s of STEPS) await c.query('INSERT INTO loop.steps (run_id, step_index, node_id, round_num, status, verdict, output, receipt_sha256, tokens_in, tokens_out, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', [s[0], s[1], s[2], s[3], s[4], s[5], '{}', s[6], s[7], s[8], s[9]])
      for (const e of EVENTS) await c.query('INSERT INTO loop.events (run_id, kind, node_id, step_index, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)', [e[0], e[1], e[2], e[3], '{}', e[4]])
      // The grant the platform would give its reader: USAGE on schema loop and SELECT on the three tables, nothing else.
      await c.query(`GRANT USAGE ON SCHEMA loop TO ${ROLE}; GRANT SELECT ON loop.runs, loop.steps, loop.events TO ${ROLE}`)
    })
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
    pgpass = path.join(tmp(), 'pgpass')
    writeFileSync(pgpass, [ROLE, UNGRANTED].map((r) => `${esc(host)}:*:*:${r}:${esc(PASSWORD)}`).join('\n') + '\n', { mode: 0o600 })
  }, 60_000)

  afterAll(async () => {
    await adminOn('postgres', async (c) => {
      for (const db of [DB, EMPTY_DB]) await c.query(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`)
      for (const role of [ROLE, UNGRANTED]) await c.query(`DROP ROLE IF EXISTS ${role}`)
    })
  }, 60_000)

  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.PGPASSFILE = pgpass; process.env.HUB_FACTS_DSN = READER_DSN })
  afterEach(resetEnv)

  it('server: lists runs newest change first, with summed tokens, UTC times and finished_at only when final', async () => {
    const all = ok(await list({ status: null, limit: LIMIT_DEFAULT }))
    expect(all.runs.map((r) => r.run_id)).toEqual(['r-running', 'r-paused', 'r-failed', 'r-delivered', 'r-aborted'])
    expect(all.runs.find((r) => r.run_id === 'r-delivered')).toEqual({
      run_id: 'r-delivered', graph_id: 'review-loop', status: 'DELIVERED', final_node: 'deliver', total_tokens_in: 2000, total_tokens_out: 340,
      created_at: '2026-12-01T10:00:00.250000Z', updated_at: '2026-12-01T10:05:00.000000Z', finished_at: '2026-12-01T10:05:00.000000Z', receipt_sha256: 'a'.repeat(64),
      // Spec 0079: its newest step's node and how many steps it took.
      current_node: 'deliver', step_count: 3,
    })
    // Spec 0079: a run with no step has neither (r-paused), and the running one is at its newest step.
    expect(all.runs.find((r) => r.run_id === 'r-paused')).not.toHaveProperty('current_node')
    expect(all.runs.find((r) => r.run_id === 'r-paused')).not.toHaveProperty('step_count')
    expect(all.runs.find((r) => r.run_id === 'r-running')).toMatchObject({ current_node: 'build', step_count: 1 })
    expect(all.runs.map((r) => [r.run_id, r.finished_at !== null, r.total_tokens_in])).toEqual([['r-running', false, 500], ['r-paused', false, 0], ['r-failed', true, 7], ['r-delivered', true, 2000], ['r-aborted', true, 0]])
    for (const s of ['RUNNING', 'PAUSED_ASK', 'DELIVERED', 'ABORTED', 'FAILED'] as const) expect(ok(await list({ status: s, limit: 50 })).runs.map((r) => r.status)).toEqual([s])
    const two = ok(await list({ status: null, limit: 2 }))
    expect([two.count, two.truncated]).toEqual([2, true])
    expect(ok(await list({ status: null, limit: 5 })).truncated).toBe(false)
  })

  it('server: reads one run with its steps in order, verdicts, tokens, receipts and events; 404 for no such run', async () => {
    const a = okRun(await get('r-delivered'))
    expect(a.steps.map((s) => [s.step_index, s.node_id, s.verdict, s.tokens_in, s.tokens_out, s.receipt_sha256[0]])).toEqual([[0, 'build', null, 1200, 300, '1'], [1, 'judge', 'PASS', 800, 40, '2'], [2, 'deliver', null, 0, 0, '3']])
    expect(a.events.map((e) => [e.kind, e.node_id, e.step_index, e.created_at])).toEqual(EVENTS.filter((e) => e[0] === 'r-delivered').map((e) => [e[1], e[2], e[3], e[4]]))
    expect([a.steps_total, a.events_total]).toEqual([3, 3])
    expect(okRun(await get('r-failed')).steps[0]).toMatchObject({ status: 'crash', verdict: 'FAIL' })
    // The newest `max` steps, oldest first.
    expect((await pgRun(READER_DSN, 'r-delivered', 2))?.steps.map((s) => s.step_index)).toEqual([1, 2])
    expect(DETAIL_MAX).toBe(500)
    let err: unknown
    try { await get('no-such-run') } catch (e) { err = e }
    expect([(err as RunsError).status, (err as RunsError).message]).toEqual([404, 'no run has this runId'])
  })

  it('server: SQL-injection strings match nothing and change nothing', async () => {
    const before = await counts()
    for (const evil of ["x' OR '1'='1", "r-delivered'; DROP TABLE loop.runs; --", "') OR TRUE --", '$1']) {
      expect(await pgRun(READER_DSN, evil, 10)).toBeNull()
      expect(await pgRuns(READER_DSN, evil, 10)).toEqual([])
    }
    expect(await counts()).toEqual(before)
  })

  it('server: no schema loop, or no grant on it, answers loop_schema_unavailable, naming nothing of the DSN', async () => {
    const cases: [string, RegExp][] = [[dsn(ROLE, EMPTY_DB), /\((42P01|3F000)\)$/], [dsn(UNGRANTED, DB), /\(42501\)$/]]
    for (const [d, code] of cases) {
      process.env.HUB_FACTS_DSN = d
      for (const call of [() => list({ status: null, limit: 5 }), () => get('r-delivered')]) {
        const a = await call()
        expect(a).toMatchObject({ available: false, reason: 'loop_schema_unavailable' })
        expect((a as { detail: string }).detail).toMatch(code)
        for (const part of [host, ROLE, UNGRANTED, DB, EMPTY_DB, PASSWORD, ...(admin.port ? [port] : [])]) expect(JSON.stringify(a)).not.toContain(part)
      }
    }
  })

  it('server: the reader\'s connection refuses writes to schema loop', async () => {
    const before = await counts()
    const { withReader } = await import('@/lib/facts-pg')
    await withReader(READER_DSN, async (c) => {
      for (const sql of ["UPDATE loop.runs SET status = 'ABORTED'", "INSERT INTO loop.events (run_id, kind, body, created_at) VALUES ('r-running', 'steer', '{}', now())"]) {
        await c.query('SAVEPOINT w')
        let code: unknown
        try { await c.query(sql) } catch (e) { code = (e as { code?: string }).code }
        expect(code, sql).toBe('25006')
        await c.query('ROLLBACK TO SAVEPOINT w')
      }
    })
    expect(await counts()).toEqual(before)
  })
})
