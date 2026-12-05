import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import pg from 'pg'
import { workBoard } from '@/lib/runs'
import { tmp } from './facts-fixture'

// Spec 0039's read-only fallback: /work's board read straight from loop.work_tasks while loop control is off, through
// the runs view's reader (HUB_FACTS_DSN, PGPASSFILE, a read-only session). Runs with HUB_FACTS_TEST_DSN, as
// runs-pg.test.ts does; skipped where it is unset. The two tables are loop-engine's sql/loop_schema.sql columns,
// restated (no service reads another's files).
const ADMIN_DSN = process.env.HUB_FACTS_TEST_DSN ?? ''
const ENV = ['HUB_FACTS_DSN', 'HUB_FACTS_DB', 'HUB_ALLOW_OPEN_DATA', 'HUB_AUTH', 'PGPASSFILE'] as const
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const resetEnv = () => { for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }

const WORK_SQL = `
CREATE SCHEMA IF NOT EXISTS loop;
CREATE TABLE loop.work_tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'ready',
  priority TEXT NOT NULL DEFAULT 'p1', assignee_agent_id TEXT, created_by TEXT NOT NULL DEFAULT 'owner', claimed_by TEXT,
  claimed_at TIMESTAMPTZ, parent_task_id TEXT, run_id TEXT, repo TEXT NOT NULL DEFAULT '', spec_ref TEXT NOT NULL DEFAULT '',
  labels JSONB NOT NULL DEFAULT '[]'::jsonb, acceptance JSONB NOT NULL DEFAULT '[]'::jsonb, version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE loop.work_events (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, task_id TEXT NOT NULL REFERENCES loop.work_tasks (id), kind TEXT NOT NULL,
  actor TEXT NOT NULL, from_agent TEXT, to_agent TEXT, body TEXT NOT NULL DEFAULT '', meta JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);`

describe.skipIf(!ADMIN_DSN)('the task board\'s read-only fallback against a PostgreSQL 16 server (spec 0039)', () => {
  const sfx = randomBytes(4).toString('hex')
  const DB = `work_test_${sfx}`
  const ROLE = `work_reader_${sfx}`
  const UNGRANTED = `work_nogrant_${sfx}`
  const PASSWORD = `pw-${randomBytes(8).toString('hex')}`
  const admin = new URL(ADMIN_DSN || 'postgresql://localhost/unset')
  const host = admin.hostname
  const port = admin.port || '5432'
  const dsn = (role: string) => `postgresql://${role}@${host}:${port}/${DB}?sslmode=disable`
  let pgpass = ''
  const adminOn = async <T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
    const u = new URL(ADMIN_DSN); u.pathname = '/' + database
    const c = new pg.Client({ connectionString: u.toString() })
    await c.connect()
    try { return await fn(c) } finally { await c.end() }
  }

  beforeAll(async () => {
    await adminOn('postgres', async (c) => {
      await c.query(`CREATE DATABASE ${DB} TEMPLATE template0 ENCODING 'UTF8'`)
      await c.query(`REVOKE ALL ON DATABASE ${DB} FROM PUBLIC`)
      for (const role of [ROLE, UNGRANTED]) {
        await c.query(`CREATE ROLE ${role} LOGIN PASSWORD '${PASSWORD}'`)
        await c.query(`ALTER ROLE ${role} SET default_transaction_read_only = on`)
        await c.query(`GRANT CONNECT ON DATABASE ${DB} TO ${role}`)
      }
    })
    await adminOn(DB, async (c) => {
      await c.query("SET TIME ZONE 'Pacific/Auckland'")
      await c.query(WORK_SQL)
      const t = (id: string, status: string, priority: string, at: string, extra: string[] = []) => c.query(
        'INSERT INTO loop.work_tasks (id, title, status, priority, assignee_agent_id, claimed_by, claimed_at, run_id, repo, spec_ref, labels, acceptance, version, created_at, updated_at)'
        + ' VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14)',
        [id, `Task ${id}`, status, priority, extra[0] ?? null, extra[1] ?? null, extra[1] ? at : null, extra[2] ?? null, 'central-hub-app', 'SPEC-0039', '["ui"]', '[{"text": "a", "done": true}, {"text": "b", "done": false}]', 2, at])
      await t('board', 'in_progress', 'p0', '2026-12-05T10:00:00Z', ['rex', 'rex', 'run-42'])
      await t('review-me', 'review', 'p1', '2026-12-05T11:00:00Z', ['neon'])
      await t('old', 'done', 'p1', '2026-12-04T11:00:00Z')
      await t('dropped', 'cancelled', 'p3', '2026-12-04T09:00:00Z')
      await c.query("INSERT INTO loop.work_events (task_id, kind, actor) VALUES ('board', 'created', 'owner')")
      await c.query(`GRANT USAGE ON SCHEMA loop TO ${ROLE}; GRANT SELECT ON loop.work_tasks, loop.work_events TO ${ROLE}`)
    })
    pgpass = path.join(tmp(), 'pgpass')
    writeFileSync(pgpass, [ROLE, UNGRANTED].map((r) => `${host.replace(/:/g, '\\:')}:*:*:${r}:${PASSWORD}`).join('\n') + '\n', { mode: 0o600 })
  }, 60_000)

  afterAll(async () => {
    await adminOn('postgres', async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`)
      for (const role of [ROLE, UNGRANTED]) await c.query(`DROP ROLE IF EXISTS ${role}`)
    })
  }, 60_000)

  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.PGPASSFILE = pgpass; process.env.HUB_FACTS_DSN = dsn(ROLE) })
  afterEach(resetEnv)

  it('server: reads the board p0 first with UTC times, every count by status and each row checked as loop-engine\'s answer is', async () => {
    const r = await workBoard()
    if (!r.available) throw new Error(JSON.stringify(r))
    expect(r.board.tasks.map((t) => t.id)).toEqual(['board', 'review-me', 'old', 'dropped'])
    expect(r.board.counts_by_status).toEqual({ backlog: 0, ready: 0, in_progress: 1, review: 1, blocked: 0, done: 1, cancelled: 1 })
    expect(r.board.total).toBe(4)
    const board = r.board.tasks[0]
    expect([board.claimed_by, board.claimed_at, board.run_id, board.version, board.created_at]).toEqual(['rex', '2026-12-05T10:00:00.000000Z', 'run-42', 2, '2026-12-05T10:00:00.000000Z'])
    expect(board.acceptance).toEqual([{ text: 'a', done: true }, { text: 'b', done: false }])
    expect(r.board.tasks[1].claimed_at).toBeNull()
  })
  it('server: a login without a grant on schema loop is an answer, never an error, and naming nothing of the DSN', async () => {
    process.env.HUB_FACTS_DSN = dsn(UNGRANTED)
    const r = await workBoard()
    expect(r.available).toBe(false)
    expect(JSON.stringify(r)).not.toContain(UNGRANTED)
    delete process.env.HUB_FACTS_DSN
    expect(await workBoard()).toEqual({ available: false, reason: 'loop_schema_unavailable', detail: 'HUB_FACTS_DSN is not set' })
    delete process.env.HUB_ALLOW_OPEN_DATA
    expect((await workBoard()).available).toBe(false)
  })
  it('server: the reader\'s connection refuses writes to the board', async () => {
    const c = new pg.Client({ connectionString: dsn(ROLE) })
    process.env.PGPASSFILE = pgpass
    c.password = PASSWORD
    await c.connect()
    try {
      await expect(c.query("UPDATE loop.work_tasks SET status = 'done'")).rejects.toThrow()
    } finally { await c.end() }
  })
})
