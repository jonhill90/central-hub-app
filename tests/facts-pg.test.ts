import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { randomBytes } from 'node:crypto'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'
import { FactsError, LIMIT_DEFAULT, query, stats, type FactAnswer, type FactQuery } from '@/lib/facts'
import { CONNECT_TIMEOUT_MS, PgFactsError, SESSION_OPTIONS, STATEMENT_TIMEOUT_MS, checkDsn, passwordFromFile, pgpassLookup, readerClient, withReader } from '@/lib/facts-pg'
import { ENTITIES_SQL, EV1, EV2, FACTS, SCHEMA_SQL, makeGraph, tmp } from './facts-fixture'

// Spec 0015. Rows marked "server" run against the PostgreSQL 16 server in HUB_FACTS_TEST_DSN (an admin login) and are
// skipped where it is unset; CI's app job sets it (tests/workflows.test.ts).
const ADMIN_DSN = process.env.HUB_FACTS_TEST_DSN ?? ''

const Q = (over: Partial<FactQuery> = {}): FactQuery => ({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: LIMIT_DEFAULT, ...over })
const ok = (a: FactAnswer) => { if (!a.available) throw new Error('expected available'); return a }
async function failure(f: () => unknown): Promise<Error> {
  try { await f() } catch (e) { return e as Error }
  throw new Error('expected a failure')
}
async function refused(f: () => unknown, text: string | RegExp): Promise<string> {
  const err = await failure(f)
  expect(err).toBeInstanceOf(FactsError)
  expect((err as FactsError).status).toBe(500)
  expect(err.message).toMatch(text)
  return err.message
}
const ENV = ['HUB_FACTS_DSN', 'HUB_FACTS_DB', 'HUB_ALLOW_OPEN_DATA', 'HUB_AUTH', 'PGPASSFILE'] as const
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
const resetEnv = () => { for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
const useDsn = (dsn: string) => { delete process.env.HUB_FACTS_DB; process.env.HUB_FACTS_DSN = dsn }
const useFile = (file: string) => { delete process.env.HUB_FACTS_DSN; process.env.HUB_FACTS_DB = file }

/** A loopback port nothing listens on. */
async function closedPort(): Promise<number> {
  const s = createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  const port = (s.address() as { port: number }).port
  await new Promise((r) => s.close(r))
  return port
}

/** A loopback server that answers the startup message with `reply` (or never answers when it is null). */
async function fakeServer(reply: Buffer | null): Promise<{ port: number; close: () => Promise<void> }> {
  const sockets: Socket[] = []
  const s: Server = createServer((sock) => {
    sockets.push(sock)
    sock.once('data', () => { if (reply) sock.end(reply) })
    sock.on('error', () => {})
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return { port: (s.address() as { port: number }).port, close: async () => { for (const k of sockets) k.destroy(); await new Promise((r) => s.close(r)) } }
}

/** A PostgreSQL ErrorResponse message: severity, SQLSTATE and a message text. */
function errorResponse(code: string, message: string): Buffer {
  const body = Buffer.concat([...[['S', 'FATAL'], ['V', 'FATAL'], ['C', code], ['M', message]].map(([k, v]) => Buffer.from(k + v + '\0')), Buffer.from('\0')])
  const len = Buffer.alloc(4); len.writeInt32BE(body.length + 4)
  return Buffer.concat([Buffer.from('E'), len, body])
}

describe('facts view, PostgreSQL reader (spec 0015)', () => {
  beforeEach(() => { delete process.env.HUB_FACTS_DSN; delete process.env.HUB_FACTS_DB; delete process.env.PGPASSFILE; process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { resetEnv(); vi.restoreAllMocks() })

  it('chooses the store: closed, neither, both, DSN or file', async () => {
    const file = makeGraph()
    const dsn = `postgresql://user-q7@127.0.0.1:${await closedPort()}/dbname-q7?sslmode=disable`
    // Closed: even with both set, the view is closed before either is looked at.
    delete process.env.HUB_ALLOW_OPEN_DATA
    process.env.HUB_FACTS_DSN = dsn; process.env.HUB_FACTS_DB = file
    for (const call of [() => query(Q()), () => stats()]) expect(await call()).toEqual({ available: false, reason: 'the facts view is closed: sign-in is off' })
    process.env.HUB_AUTH = 'oidc'
    // Both set and not empty: 500 naming neither value.
    for (const call of [() => query(Q()), () => stats()]) {
      const msg = await refused(call, 'set HUB_FACTS_DSN or HUB_FACTS_DB, not both')
      for (const part of [dsn, file, 'q7', path.dirname(file)]) expect(msg).not.toContain(part)
    }
    // Neither set, or both empty: available false, no throw.
    for (const [d, f] of [[undefined, undefined], ['', ''], ['  ', ' ']]) {
      if (d === undefined) delete process.env.HUB_FACTS_DSN; else process.env.HUB_FACTS_DSN = d
      if (f === undefined) delete process.env.HUB_FACTS_DB; else process.env.HUB_FACTS_DB = f
      for (const call of [() => query(Q()), () => stats()]) expect(await call()).toEqual({ available: false, reason: expect.stringContaining('HUB_FACTS_DSN') })
    }
    // An empty one does not count as set: the other store answers.
    process.env.HUB_FACTS_DSN = ' '; process.env.HUB_FACTS_DB = file
    expect(await stats()).toMatchObject({ available: true, facts: 6 })
    // DSN only: the PostgreSQL reader (here a closed port, so its connection error).
    useDsn(dsn)
    for (const call of [() => query(Q()), () => stats()]) await refused(call, 'the fact graph database could not be read (ECONNREFUSED)')
    // File only: spec 0014's SQLite reader, unchanged.
    useFile(file)
    expect(await stats()).toMatchObject({ available: true, facts: 6 })
    expect(ok(await query(Q())).count).toBe(4)
  })

  it('with neither variable set, the reason names HUB_FACTS_DSN and HUB_FACTS_DB', async () => {
    for (const call of [() => query(Q()), () => stats()]) {
      const a = await call()
      expect(a.available).toBe(false)
      const reason = (a as { reason: string }).reason
      expect(reason).toContain('HUB_FACTS_DSN')
      expect(reason).toContain('HUB_FACTS_DB')
    }
  })

  it('refuses a key/value DSN and a DSN with a password, echoing neither', async () => {
    const cases: [string, RegExp][] = [
      ['host=dbhost-q7 dbname=dbname-q7 user=user-q7', /must be a postgresql:\/\/ or postgres:\/\/ URI/],
      ['host=dbhost-q7 port=5999 dbname=dbname-q7 user=user-q7 password=pw-q7', /must be a postgresql:\/\/ or postgres:\/\/ URI/],
      ['mysql://user-q7@dbhost-q7:5999/dbname-q7', /must be a postgresql:\/\/ or postgres:\/\/ URI/],
      ['postgresql://user-q7:pw-q7@dbhost-q7:5999/dbname-q7?sslmode=verify-full', /must not hold a password/],
      ['postgres://user-q7:pw-q7@dbhost-q7/dbname-q7', /must not hold a password/],
      ['postgresql://:pw-q7@dbhost-q7/dbname-q7', /must not hold a password/],
      ['postgresql://user-q7@dbhost-q7:5999/dbname-q7?password=pw-q7', /must not hold a password/],
    ]
    for (const [dsn, why] of cases) {
      useDsn(dsn)
      for (const call of [() => query(Q()), () => stats()]) {
        const msg = await refused(call, why)
        for (const part of ['q7', '5999', dsn]) expect(msg, dsn).not.toContain(part)
      }
    }
    // A URI without a password is taken as given.
    expect(checkDsn('postgresql://user-q7@dbhost-q7:5999/dbname-q7?sslmode=verify-full&sslrootcert=/run/ca.crt')).toContain('sslrootcert')
    expect(checkDsn('postgres://dbhost-q7/dbname-q7')).toBe('postgres://dbhost-q7/dbname-q7')
  })

  it('refuses a DSN that sets options or statement_timeout, which would replace the reader\'s own', async () => {
    for (const dsn of ['postgresql://user-q7@dbhost-q7/dbname-q7?options=-c%20default_transaction_read_only%3Doff', 'postgresql://user-q7@dbhost-q7/dbname-q7?statement_timeout=0']) {
      useDsn(dsn)
      const msg = await refused(() => query(Q()), 'must not set options or statement_timeout')
      expect(msg).not.toContain('q7')
    }
  })

  it('reads the password from PGPASSFILE as libpq does', () => {
    const want = { host: 'db.example', port: '5432', database: 'facts', user: 'facts_reader' }
    const look = (...lines: string[]) => pgpassLookup(lines.join('\n'), want)
    expect(look('db.example:5432:facts:facts_reader:pw')).toBe('pw')
    // The first matching line wins; comments, blank lines and other hosts, ports, databases and users are skipped.
    expect(look('# db.example:5432:facts:facts_reader:comment', '', 'other:5432:facts:facts_reader:no', 'db.example:5433:facts:facts_reader:no',
      'db.example:5432:other:facts_reader:no', 'db.example:5432:facts:other:no', 'db.example:5432:facts:facts_reader:first', '*:*:*:*:second')).toBe('first')
    // `*` matches any value in the first four fields, and only as the whole field.
    expect(look('*:*:*:*:any')).toBe('any')
    expect(look('*:5432:*:facts_reader:star')).toBe('star')
    expect(look('db.*:5432:facts:facts_reader:no')).toBeUndefined()
    // `\:` and `\\` stand for `:` and `\`, in a field and in the password; an unescaped `:` ends the password.
    expect(pgpassLookup('db\\:x:5432:facts:facts_reader:a\\:b\\\\c:ignored', { ...want, host: 'db:x' })).toBe('a:b\\c')
    expect(look('db.example:5432:facts:facts_reader')).toBeUndefined()
    expect(look('db.example:5432:facts:facts_reade:no', 'db.example:5432:facts:facts_readerx:no')).toBeUndefined()
    expect(look('db.example:5432:facts:facts_reader:crlf\r')).toBe('crlf')
    expect(look('db.example:5432:facts:facts_reader:')).toBe('')
    expect(look('other:1:x:y:z')).toBeUndefined()

    // The function pg calls: the file named in PGPASSFILE, the connection's own host, port, database and user.
    const file = path.join(tmp(), 'pgpass')
    writeFileSync(file, 'db.example:5432:facts:facts_reader:from-file\nlocalhost:5432:facts:facts_reader:local\n', { mode: 0o600 })
    expect(passwordFromFile({ host: 'db.example', port: 5432, database: 'facts', user: 'facts_reader' })).toBeUndefined()
    process.env.PGPASSFILE = file
    expect(passwordFromFile({ host: 'db.example', port: 5432, database: 'facts', user: 'facts_reader' })).toBe('from-file')
    expect(passwordFromFile({ host: '', port: 5432, database: 'facts', user: 'facts_reader' })).toBe('local')
    expect(passwordFromFile({ host: '/var/run/postgresql', port: 5432, database: 'facts', user: 'facts_reader' })).toBe('local')
    expect(passwordFromFile({ host: 'db.example', port: 5433, database: 'facts', user: 'facts_reader' })).toBeUndefined()
    process.env.PGPASSFILE = path.join(tmp(), 'missing-pgpass')
    let err: unknown
    try { passwordFromFile({ host: 'db.example', port: 5432, database: 'facts', user: 'facts_reader' }) } catch (e) { err = e }
    expect(err).toBeInstanceOf(PgFactsError)
    expect((err as Error).message).toBe('the password file in PGPASSFILE cannot be read (ENOENT)')
  })

  it('connects with a read-only session, 5 second timeouts and its own password function', () => {
    const c = readerClient('postgresql://user-q7@dbhost-q7:5999/dbname-q7?sslmode=disable')
    const params = (c as unknown as { connectionParameters: Record<string, unknown> }).connectionParameters
    expect(params.options).toBe('-c default_transaction_read_only=on')
    expect(SESSION_OPTIONS).toBe('-c default_transaction_read_only=on')
    expect(params.statement_timeout).toBe(5000)
    expect([STATEMENT_TIMEOUT_MS, CONNECT_TIMEOUT_MS]).toEqual([5000, 5000])
    expect((c as unknown as { _connectionTimeoutMillis: number })._connectionTimeoutMillis).toBe(5000)
    expect((c as unknown as { password: unknown }).password).toBe(passwordFromFile)
  })

  it('runs each call in one BEGIN READ ONLY transaction, then rolls back and closes', async () => {
    const sent: string[] = []
    vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(async () => {})
    vi.spyOn(pg.Client.prototype, 'end').mockImplementation(async () => { sent.push('<end>') })
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation((async (sql: string) => { sent.push(sql); return { rows: [] } }) as never)
    const dsn = 'postgresql://user-q7@dbhost-q7:5999/dbname-q7?sslmode=disable'
    expect(await withReader(dsn, async (c) => { await c.query('SELECT 1'); return 'done' })).toBe('done')
    expect(sent).toEqual(['BEGIN READ ONLY', 'SELECT 1', 'ROLLBACK', '<end>'])
    sent.length = 0
    const err = await failure(() => withReader(dsn, async () => { throw Object.assign(new Error('relation at dbhost-q7'), { code: '42P01' }) }))
    expect(err.message).toBe('the fact graph database could not be read (42P01)')
    expect(sent).toEqual(['BEGIN READ ONLY', 'ROLLBACK', '<end>'])
  })

  it('unreachable or failing server: 500 with only a code, no host, user or database', async () => {
    const leaks = (msg: string, port: number) => { for (const part of ['127.0.0.1', String(port), 'user-q7', 'dbname-q7', 'pw-q7', 'secret-text']) expect(msg).not.toContain(part) }
    const dsn = (port: number) => `postgresql://user-q7@127.0.0.1:${port}/dbname-q7?sslmode=disable`
    // Nothing listening.
    const closed = await closedPort()
    useDsn(dsn(closed))
    for (const call of [() => query(Q()), () => stats()]) leaks(await refused(call, /^the fact graph database could not be read \(ECONNREFUSED\)$/), closed)
    // A server that refuses the login, its message naming the user, host and database.
    const failing = await fakeServer(errorResponse('28P01', 'password authentication failed for user "user-q7" from 127.0.0.1 on dbname-q7, secret-text'))
    try {
      useDsn(dsn(failing.port))
      for (const call of [() => query(Q()), () => stats()]) leaks(await refused(call, /^the fact graph database could not be read \(28P01\)$/), failing.port)
    } finally { await failing.close() }
    // A server that never answers: the connection gives up after 5 seconds, with no code to pass on.
    const silent = await fakeServer(null)
    try {
      useDsn(dsn(silent.port))
      const started = Date.now()
      leaks(await refused(() => query(Q()), /^the fact graph database could not be read$/), silent.port)
      expect(Date.now() - started).toBeGreaterThanOrEqual(4500)
      expect(Date.now() - started).toBeLessThan(9000)
    } finally { await silent.close() }
    // A code that is neither a SQLSTATE nor a Node code is not passed on.
    vi.spyOn(pg.Client.prototype, 'connect').mockRejectedValue(Object.assign(new Error('x'), { code: 'host dbhost-q7' }))
    expect((await failure(() => query(Q()))).message).toBe('the fact graph database could not be read')
  }, 20_000)

  it('server rows run wherever GitHub Actions runs the tests', () => {
    if (process.env.GITHUB_ACTIONS === 'true') expect(ADMIN_DSN, 'HUB_FACTS_TEST_DSN must be set in CI').not.toBe('')
  })
})

// The fixture's PostgreSQL tables: spec 0014's columns, without REFERENCES, so the orphan fact f6 exists (G4).
const PG_SCHEMA_SQL = SCHEMA_SQL.replace(/ REFERENCES \w+\(\w+\)/g, '')
// Two subjects whose order differs between byte order and a language collation ('Zed' < 'alpha' only in byte order).
const EXTRA_FACTS = [
  ['f7', 'alpha', 'note', 'lower', 'measured_live', 'ev1', '2026-11-03T00:00:00Z', null, '2026-11-03T00:00:00Z', null, null],
  ['f8', 'Zed', 'note', 'upper', 'measured_live', 'ev1', '2026-11-03T00:00:00Z', null, '2026-11-03T00:00:00Z', null, null],
]
const COLUMN_SQL = PG_SCHEMA_SQL.replace(', superseded_by TEXT', '')

describe.skipIf(!ADMIN_DSN)('facts view, PostgreSQL reader against a PostgreSQL 16 server (spec 0015)', () => {
  const sfx = randomBytes(4).toString('hex')
  const DB = `facts_test_${sfx}`
  const ROLE = `facts_reader_${sfx}`
  // A password with `:` and `\` in it, so the password file's escapes are proved against the server too.
  const PASSWORD = `pw:${randomBytes(8).toString('hex')}\\x`
  // The body is collected even when skipped: parse a stand-in then.
  const admin = new URL(ADMIN_DSN || 'postgresql://localhost/unset')
  const host = admin.hostname
  const port = admin.port || '5432'
  const READER_DSN = `postgresql://${ROLE}@${host}:${port}/${DB}?sslmode=disable`
  let sqlite = ''
  let pgpass = ''
  const adminOn = async <T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
    const u = new URL(ADMIN_DSN); u.pathname = '/' + database
    const c = new pg.Client({ connectionString: u.toString() })
    await c.connect()
    try { return await fn(c) } finally { await c.end() }
  }
  const counts = () => adminOn(DB, async (c) => (await c.query('SELECT (SELECT COUNT(*) FROM entities) AS e, (SELECT COUNT(*) FROM evidence) AS v, (SELECT COUNT(*) FROM facts) AS f, (SELECT string_agg(fact_id || object_value, \',\' ORDER BY fact_id) FROM facts) AS rows')).rows[0])

  beforeAll(async () => {
    await adminOn('postgres', async (c) => {
      // A language collation for the database, so byte order is proved by the reader's COLLATE "C", not by the database.
      await c.query(`CREATE DATABASE ${DB} TEMPLATE template0 ENCODING 'UTF8' LOCALE 'C' LOCALE_PROVIDER icu ICU_LOCALE 'en-US'`)
      await c.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD.replace(/'/g, "''")}'`)
      // The platform's settings for its reader role (the platform spec's Track A), made here for a test-only role.
      await c.query(`ALTER ROLE ${ROLE} SET default_transaction_read_only = on`)
      await c.query(`ALTER ROLE ${ROLE} SET statement_timeout = 5000`)
      await c.query(`REVOKE ALL ON DATABASE ${DB} FROM PUBLIC`)
      await c.query(`GRANT CONNECT ON DATABASE ${DB} TO ${ROLE}`)
    })
    await adminOn(DB, async (c) => {
      await c.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC')
      await c.query(PG_SCHEMA_SQL)
      // Indexes and a table the reader does not know, which it ignores (spec 0015, Tables).
      await c.query('CREATE INDEX facts_subject_predicate ON facts (subject_id, predicate); CREATE INDEX facts_recorded ON facts (recorded_at, superseded_at); CREATE TABLE other (x TEXT)')
      await c.query(ENTITIES_SQL)
      for (const e of [EV1, EV2]) await c.query('INSERT INTO evidence VALUES ($1, $2, $3, $4, $5, $6)', Object.values(e))
      for (const r of [...FACTS, ...EXTRA_FACTS]) await c.query('INSERT INTO facts VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', r)
      await c.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`)
      await c.query(`GRANT SELECT ON entities, evidence, facts TO ${ROLE}`)
      // Two broken graphs for row 9, each in its own schema; a role setting points the reader's search_path at one.
      await c.query('CREATE SCHEMA no_evidence; CREATE SCHEMA no_column')
      await c.query('SET search_path = no_evidence; ' + PG_SCHEMA_SQL.replace(/CREATE TABLE evidence[^;]*;/, ''))
      await c.query('SET search_path = no_column; ' + COLUMN_SQL)
      await c.query(`GRANT USAGE ON SCHEMA no_evidence, no_column TO ${ROLE}; GRANT SELECT ON ALL TABLES IN SCHEMA no_evidence TO ${ROLE}; GRANT SELECT ON ALL TABLES IN SCHEMA no_column TO ${ROLE}`)
    })
    // The same fixture for the SQLite reader, with the two extra facts.
    sqlite = makeGraph()
    const db = new DatabaseSync(sqlite, { enableForeignKeyConstraints: false })
    const ins = db.prepare('INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const r of EXTRA_FACTS) ins.run(...r)
    db.close()
    // The password file: a non-matching line, the match, then a later catch-all that must not win.
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/:/g, '\\:')
    pgpass = path.join(tmp(), 'pgpass')
    writeFileSync(pgpass, [`${host}:${port}:postgres:${ROLE}:wrong`, `${esc(host)}:*:${DB}:${ROLE}:${esc(PASSWORD)}`, '*:*:*:*:wrong-later', ''].join('\n'), { mode: 0o600 })
  }, 60_000)

  afterAll(async () => {
    await adminOn('postgres', async (c) => {
      await c.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`)
      await c.query(`DROP ROLE IF EXISTS ${ROLE}`)
    })
  }, 60_000)

  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.PGPASSFILE = pgpass; useDsn(READER_DSN) })
  afterEach(resetEnv)

  it('server: the reader\'s transaction refuses every write', async () => {
    const before = await counts()
    const writes = ["INSERT INTO entities VALUES ('x', 'k', 'l', 't')", "UPDATE facts SET object_value = 'x'", 'DELETE FROM facts', 'DROP TABLE facts', 'CREATE TEMP TABLE t (x int)']
    await withReader(READER_DSN, async (c) => {
      expect((await c.query('SHOW transaction_read_only')).rows[0].transaction_read_only).toBe('on')
      for (const round of ['as opened', 'after SET default_transaction_read_only = off']) {
        if (round !== 'as opened') await c.query('SET default_transaction_read_only = off')
        for (const sql of writes) {
          await c.query('SAVEPOINT w')
          const err = await failure(() => c.query(sql))
          // 25006 is read_only_sql_transaction: refused for being read-only, before any grant is looked at.
          expect((err as { code?: string }).code, `${sql} (${round})`).toBe('25006')
          await c.query('ROLLBACK TO SAVEPOINT w')
        }
      }
      await c.query('SAVEPOINT w')
      expect(((await failure(() => c.query('SET TRANSACTION READ WRITE'))) as { code?: string }).code).toBe('25001')
      await c.query('ROLLBACK TO SAVEPOINT w')
    })
    expect(await counts()).toEqual(before)
  })

  it('server: statement_timeout cancels after 5 seconds', async () => {
    const slow = async () => {
      const started = Date.now()
      const err = await failure(() => withReader(READER_DSN, (c) => c.query('SELECT pg_sleep(6)')))
      expect(err).toBeInstanceOf(PgFactsError)
      expect(err.message).toBe('the fact graph database could not be read (57014)')
      expect(Date.now() - started).toBeLessThan(5900)
    }
    await slow()
    // Without the role's own settings, the reader's connection options alone keep the session read-only and timed.
    await adminOn('postgres', (c) => c.query(`ALTER ROLE ${ROLE} RESET ALL`))
    try {
      await withReader(READER_DSN, async (c) => {
        expect((await c.query('SHOW statement_timeout')).rows[0].statement_timeout).toBe('5s')
        expect((await c.query('SHOW default_transaction_read_only')).rows[0].default_transaction_read_only).toBe('on')
      })
      await slow()
    } finally {
      await adminOn('postgres', async (c) => {
        await c.query(`ALTER ROLE ${ROLE} SET default_transaction_read_only = on`)
        await c.query(`ALTER ROLE ${ROLE} SET statement_timeout = 5000`)
      })
    }
  }, 30_000)

  it('server: answers equal the SQLite reader\'s for the same fixture', async () => {
    const both = async <T>(call: () => Promise<T>): Promise<T> => {
      useFile(sqlite)
      const fromFile = await call()
      useDsn(READER_DSN)
      const fromPg = await call()
      expect(fromPg).toEqual(fromFile)
      return fromPg
    }
    const cases: Partial<FactQuery>[] = [
      { recorded_at: '2026-12-01T00:00:00Z', limit: 200 },
      { valid_at: '2026-11-20T00:00:00Z', limit: 200 },
      ...['2026-11-01T00:00:00Z', '2026-11-05T00:00:00Z', '2026-11-10T00:00:00Z', '2026-11-12T00:00:00Z'].flatMap((t) => [
        { subject: 'run:a', predicate: 'status', valid_at: t }, { subject: 'run:a', predicate: 'status', recorded_at: t }]),
      { subject: 'run:a', predicate: 'status', valid_at: '2026-11-05T00:00:00Z', recorded_at: '2026-11-12T00:00:00Z' },
      { subject: 'run:b', predicate: 'ghost' }, { subject: 'run:b', predicate: 'ghost', valid_at: '2026-11-20T00:00:00Z' },
      ...(['measured_live', 'sourced', 'inferred', 'not_tested'] as const).map((min_trust) => ({ min_trust, valid_at: '2026-11-20T00:00:00Z' })),
      ...[1, 2, 3, 4, 5, 6, 7].map((limit) => ({ limit, valid_at: '2026-11-20T00:00:00Z' })),
      { subject: 'Zed' }, { subject: 'zed' }, { predicate: 'note', valid_at: '2026-11-20T00:00:00Z' },
    ]
    for (const c of cases) await both(() => query(Q(c)))
    // With neither time given, recorded_at is now in both; the facts are the same.
    useFile(sqlite); const nowFile = ok(await query(Q({ limit: 200 })))
    useDsn(READER_DSN); const nowPg = ok(await query(Q({ limit: 200 })))
    expect(nowPg.facts).toEqual(nowFile.facts)
    expect(nowPg.filters.recorded_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)

    // And the answers are the right ones, not only equal.
    const all = ok(await query(Q({ valid_at: '2026-11-20T00:00:00Z', limit: 200 })))
    // G5 first, then subject in byte order: 'Zed' before 'alpha' before 'run:a'.
    expect(all.facts.map((f) => f.fact_id)).toEqual(['f8', 'f7', 'f2', 'f3', 'f4', 'f5'])
    // G4: the orphan f6 is in the table but never returned; each fact carries its own evidence, NULLs as null.
    expect(all.facts.map((f) => f.fact_id)).not.toContain('f6')
    for (const f of all.facts) expect(f.evidence).toEqual(f.evidence_id === 'ev1' ? EV1 : EV2)
    expect(all.facts.find((f) => f.fact_id === 'f2')).toMatchObject({ valid_to: null, superseded_at: null, superseded_by: null })
    expect(EV2.content_sha256).toBeNull()
    // G3: what held on 11-05, as known now, and as known on 11-05.
    const status = async (over: Partial<FactQuery>) => ok(await query(Q({ subject: 'run:a', predicate: 'status', ...over }))).facts.map((f) => f.fact_id)
    expect(await status({ valid_at: '2026-11-05T00:00:00Z' })).toEqual(['f1'])
    expect(await status({ valid_at: '2026-11-10T00:00:00Z' })).toEqual(['f2'])
    expect(await status({ recorded_at: '2026-11-05T00:00:00Z' })).toEqual(['f1'])
    expect(await status({ valid_at: '2026-11-05T00:00:00Z', recorded_at: '2026-11-12T00:00:00Z' })).toEqual([])
    expect(ok(await query(Q({ valid_at: '2026-11-20T00:00:00Z', min_trust: 'sourced' }))).facts.map((f) => f.trust_grade)).toEqual(['measured_live', 'measured_live', 'measured_live', 'sourced'])
    const three = ok(await query(Q({ valid_at: '2026-11-20T00:00:00Z', limit: 3 })))
    expect([three.count, three.truncated]).toEqual([3, true])
    const six = ok(await query(Q({ valid_at: '2026-11-20T00:00:00Z', limit: 6 })))
    expect([six.count, six.truncated]).toEqual([6, false])
    // Stats count every row, as numbers.
    expect(await both(() => stats())).toEqual({ available: true, entities: 2, evidence: 2, facts: 8, active_facts: 7, superseded_facts: 1, by_trust: { measured_live: 5, sourced: 1, inferred: 1, not_tested: 1 } })
  })

  it('server: SQL-injection strings match nothing and change nothing', async () => {
    const before = await counts()
    for (const evil of ["x' OR '1'='1", "x'; DROP TABLE facts; --", '" OR 1=1 --', "run:a' --", '$1', "') OR TRUE --"]) {
      expect(ok(await query(Q({ subject: evil }))).count).toBe(0)
      expect(ok(await query(Q({ predicate: evil }))).count).toBe(0)
    }
    expect(await stats()).toMatchObject({ facts: 8, entities: 2 })
    expect(await counts()).toEqual(before)
  })

  it('server: names a missing table or column', async () => {
    const setPath = (schema: string | null) => adminOn('postgres', (c) => c.query(schema === null ? `ALTER ROLE ${ROLE} IN DATABASE ${DB} RESET search_path` : `ALTER ROLE ${ROLE} IN DATABASE ${DB} SET search_path = ${schema}`))
    try {
      for (const [schema, why] of [['no_evidence', 'the fact graph has no table evidence'], ['no_column', "the fact graph's table facts has no column superseded_by"], ['pg_temp_none', 'the fact graph has no table entities']]) {
        await setPath(schema)
        for (const call of [() => query(Q()), () => stats()]) {
          const msg = await refused(call, why)
          for (const part of [host, port, ROLE, DB, PASSWORD]) expect(msg).not.toContain(part)
        }
      }
    } finally { await setPath(null) }
    expect(await stats()).toMatchObject({ available: true, facts: 8 })
  })
})
