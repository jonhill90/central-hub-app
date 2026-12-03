// The facts view's PostgreSQL 16 reader (spec 0015). Reads the same three tables as the SQLite reader, in the connection's
// current_schema(), from the server named by HUB_FACTS_DSN. Read-only: the session starts with
// default_transaction_read_only on, each call runs in one BEGIN READ ONLY transaction that ends with ROLLBACK, and the
// grant on the database's role is the guard that holds even against a bug here. One Client per call, closed in a finally;
// no pool. Every caller value and every grade name is a bound parameter. No message holds the DSN, the user, the
// password, the host, the port, the database name or a file path. The only module in src/ that imports pg; facts.ts
// and the runs view's reader runs-pg.ts (spec 0022) are the only modules that import this one, and this one imports
// neither.
import { readFileSync } from 'node:fs'
import pg from 'pg'

/** A DSN that is refused, or a database that cannot be read (500). The message is fixed text and at most a code. */
export class PgFactsError extends Error {
  /** The SQLSTATE or Node code the message ends with, if any, so a caller can tell a missing schema from a fault. */
  constructor(message: string, public code: string | null = null) { super(message) }
}
const broken = (message: string): never => { throw new PgFactsError(message) }

export const STATEMENT_TIMEOUT_MS = 5000
export const CONNECT_TIMEOUT_MS = 5000
export const SESSION_OPTIONS = '-c default_transaction_read_only=on'

export type Columns = Record<'entities' | 'evidence' | 'facts', readonly string[]>
export interface PgFilter { subject: string | null; predicate: string | null; valid_at: string | null; recorded_at: string | null; maxRank: number; fetch: number }
export interface PgCounts { entities: number; evidence: number; facts: number; active_facts: number; superseded_facts: number; by_grade: number[] }
type Row = Record<string, unknown>

/** Checks HUB_FACTS_DSN: a postgresql:// or postgres:// URI with no password in it. Never echoes any part of it. */
export function checkDsn(dsn: string): string {
  const notUri = 'HUB_FACTS_DSN must be a postgresql:// or postgres:// URI (the key/value form is not read)'
  // pg re-encodes a DSN with spaces or bad escapes before parsing it; refuse those, so both parse the same text.
  if (!/^postgres(ql)?:\/\//.test(dsn) || /\s|%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i.test(dsn)) return broken(notUri)
  let url: URL
  try { url = new URL(dsn) } catch { return broken(notUri) }
  if (url.password !== '' || url.searchParams.has('password')) broken('HUB_FACTS_DSN must not hold a password; the reader reads it from the file named in PGPASSFILE')
  // pg lets a DSN's own query parameters replace the config it is given (connection-parameters.js merges the parsed DSN
  // over it), so a DSN may not set what the reader sets itself.
  if (url.searchParams.has('options') || url.searchParams.has('statement_timeout')) broken('HUB_FACTS_DSN must not set options or statement_timeout; the reader sets them')
  return dsn
}

/** The text of one libpq password-file field when it matches `want` (`*` matches anything, `\` escapes), and where the next starts. */
function field(line: string, at: number, want: string): number | null {
  if (line[at] === '*' && line[at + 1] === ':') return at + 2
  let i = at
  let j = 0
  while (i < line.length) {
    let escaped = false
    if (line[i] === '\\' && i + 1 < line.length) { i++; escaped = true }
    if (line[i] === ':' && !escaped) return j === want.length ? i + 1 : null
    if (j >= want.length || line[i] !== want[j]) return null
    i++; j++
  }
  return null
}

/** The password of the first line whose host, port, database and user match, read as libpq reads a password file. */
export function pgpassLookup(text: string, want: { host: string; port: string; database: string; user: string }): string | undefined {
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line === '' || line.startsWith('#')) continue
    let at: number | null = 0
    for (const v of [want.host, want.port, want.database, want.user]) {
      at = field(line, at, v)
      if (at === null) break
    }
    if (at === null) continue
    let pw = ''
    for (let i = at; i < line.length && line[i] !== ':'; i++) {
      if (line[i] === '\\' && i + 1 < line.length) i++
      pw += line[i]
    }
    return pw
  }
  return undefined
}

/** pg's password function: the file named in PGPASSFILE, matched on the connection's own host, port, database and user. */
export function passwordFromFile(p: { host?: string; port?: number; database?: string; user?: string }): string | undefined {
  const file = process.env.PGPASSFILE ?? ''
  if (!file) return undefined
  let text: string
  // The path is the deployer's, read at run time: tell the bundler not to trace it into the build output.
  try { text = readFileSync(/*turbopackIgnore: true*/ file, 'utf8') } catch (e) {
    return broken(`the password file in PGPASSFILE cannot be read${codeOf(e)}`)
  }
  // libpq reads an empty host or a socket folder as localhost.
  const host = !p.host || p.host.startsWith('/') ? 'localhost' : p.host
  return pgpassLookup(text, { host, port: String(p.port ?? 5432), database: p.database ?? '', user: p.user ?? '' })
}

/** A five-character SQLSTATE or a Node code such as ECONNREFUSED; null for anything else. */
function safeCode(e: unknown): string | null {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^(?:[0-9A-Z]{5}|E[A-Z0-9_]{2,})$/.test(code) ? code : null
}
/** ` (CODE)` for a safe code; nothing for anything else. */
function codeOf(e: unknown): string {
  const code = safeCode(e)
  return code ? ` (${code})` : ''
}

/** A Client for the reader's DSN, not yet connected: read-only session, 5 second statement and connect timeouts. */
export function readerClient(dsn: string): pg.Client {
  const client = new pg.Client({ connectionString: checkDsn(dsn), options: SESSION_OPTIONS, statement_timeout: STATEMENT_TIMEOUT_MS, connectionTimeoutMillis: CONNECT_TIMEOUT_MS })
  // pg's parsed DSN always sets a password (empty when there is none), replacing one given in the config; set the
  // function on the client, so pg's own deprecated PGPASSFILE lookup never runs.
  ;(client as unknown as { password: unknown }).password = passwordFromFile
  return client
}

/**
 * Run fn in one read-only transaction on a fresh connection, then roll back and close. `what` names the database in
 * the fixed message of a failure. Exported for the tests and for the runs view's reader.
 */
export async function withReader<T>(dsn: string, fn: (c: pg.Client) => Promise<T>, what = 'the fact graph database'): Promise<T> {
  const client = readerClient(dsn)
  // A dropped connection after connect is reported on the next query; the event alone must not crash the process.
  client.on('error', () => {})
  try {
    await client.connect()
    await client.query('BEGIN READ ONLY')
    try { return await fn(client) } finally { await client.query('ROLLBACK').catch(() => {}) }
  } catch (e) {
    if (e instanceof PgFactsError) throw e
    // The driver's and the server's text can name the host or the user: pass on only the code.
    throw new PgFactsError(`${what} could not be read${codeOf(e)}`, safeCode(e))
  } finally {
    await client.end().catch(() => {})
  }
}

async function checkSchema(c: pg.Client, columns: Columns) {
  for (const [table, want] of Object.entries(columns)) {
    const { rows } = await c.query<{ c: string }>('SELECT column_name::text AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1::text', [table])
    const have = new Set(rows.map((r) => r.c))
    if (have.size === 0) broken(`the fact graph has no table ${table}`)
    for (const col of want) if (!have.has(col)) broken(`the fact graph's table ${table} has no column ${col}`)
  }
}

const C = (expr: string) => `${expr} COLLATE "C"`

/** One fixed statement: the same filters, order and join as the SQLite reader, each value a typed bound parameter. */
export function factsSql(columns: Columns): string {
  // $1 subject, $2 predicate, $3 valid_at, $4 recorded_at, $5..$8 the four grades highest first, $9 lowest rank kept, $10 rows to fetch.
  const rank = `CASE ${C('f.trust_grade')} WHEN $5::text THEN 0 WHEN $6::text THEN 1 WHEN $7::text THEN 2 WHEN $8::text THEN 3 END`
  return 'SELECT ' + columns.facts.map((c) => `f.${c} AS f_${c}`).join(', ') + ', ' + columns.evidence.map((c) => `e.${c} AS e_${c}`).join(', ')
    + ` FROM facts AS f INNER JOIN evidence AS e ON ${C('e.evidence_id')} = ${C('f.evidence_id')}`
    + ` WHERE ($1::text IS NULL OR ${C('f.subject_id')} = $1::text)`
    + ` AND ($2::text IS NULL OR ${C('f.predicate')} = $2::text)`
    + ` AND ($3::text IS NULL OR (${C('f.valid_from')} <= $3::text AND (f.valid_to IS NULL OR ${C('f.valid_to')} > $3::text)))`
    + ` AND ($4::text IS NULL OR (${C('f.recorded_at')} <= $4::text AND (f.superseded_at IS NULL OR ${C('f.superseded_at')} > $4::text)))`
    + ` AND ${rank} <= $9::int`
    + ` ORDER BY ${rank}, ${C('f.subject_id')}, ${C('f.predicate')}, ${C('f.valid_from')}, ${C('f.recorded_at')}, ${C('f.fact_id')}`
    + ' LIMIT $10::int'
}

const STATS_SQL = 'SELECT (SELECT COUNT(*) FROM entities) AS entities, (SELECT COUNT(*) FROM evidence) AS evidence, (SELECT COUNT(*) FROM facts) AS facts,'
  + ' (SELECT COUNT(*) FROM facts WHERE superseded_at IS NULL) AS active_facts, (SELECT COUNT(*) FROM facts WHERE superseded_at IS NOT NULL) AS superseded_facts,'
  + ` (SELECT COUNT(*) FROM facts WHERE ${C('trust_grade')} = $1::text) AS g0, (SELECT COUNT(*) FROM facts WHERE ${C('trust_grade')} = $2::text) AS g1,`
  + ` (SELECT COUNT(*) FROM facts WHERE ${C('trust_grade')} = $3::text) AS g2, (SELECT COUNT(*) FROM facts WHERE ${C('trust_grade')} = $4::text) AS g3`

/** The fact rows, aliased f_<column> and e_<column> as the SQLite reader's are; at most f.fetch of them. */
export async function pgFacts(dsn: string, columns: Columns, grades: readonly string[], f: PgFilter): Promise<Row[]> {
  return withReader(dsn, async (c) => {
    await checkSchema(c, columns)
    const { rows } = await c.query<Row>(factsSql(columns), [f.subject, f.predicate, f.valid_at, f.recorded_at, ...grades, f.maxRank, f.fetch])
    return rows
  })
}

/** Every count, each turned from PostgreSQL's bigint text into a number; by_grade follows the order of `grades`. */
export async function pgStats(dsn: string, columns: Columns, grades: readonly string[]): Promise<PgCounts> {
  return withReader(dsn, async (c) => {
    await checkSchema(c, columns)
    const r = (await c.query<Row>(STATS_SQL, [...grades])).rows[0]
    const n = (k: string) => Number(r[k])
    return { entities: n('entities'), evidence: n('evidence'), facts: n('facts'), active_facts: n('active_facts'), superseded_facts: n('superseded_facts'), by_grade: [n('g0'), n('g1'), n('g2'), n('g3')] }
  })
}
