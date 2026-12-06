// The facts view's PostgreSQL 16 reader (spec 0015). Reads the same three tables as the SQLite reader, in the connection's
// current_schema(), from the server named by HUB_FACTS_DSN. Read-only: the session starts with
// default_transaction_read_only on, each call runs in one BEGIN READ ONLY transaction that ends with ROLLBACK, and the
// grant on the database's role is the guard that holds even against a bug here. One Client per call, closed in a finally;
// no pool. Every caller value and every grade name is a bound parameter. No message holds the DSN, the user, the
// password, the host, the port, the database name or a file path. The only module in src/ that imports pg; facts.ts
// and the runs view's reader runs-pg.ts (spec 0022) are the only modules that import this one, and this one imports
// neither.
//
// Spec 0041: in the same read-only transaction it also reads loop-engine's runtime facts, `loop.runtime_facts`, which
// facts-db's notebook refresh never touches, with the same filters; a database without that table, or a role not
// granted it, reads as none (`null`), never as a failure, so an older facts-db still shows its notebook facts.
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

// --- spec 0041: loop-engine's runtime facts ---------------------------------------------------------------------------

/** Whether loop.runtime_facts is there and this role may read it, from the catalogs (which never fail on a grant). */
const RUNTIME_READABLE_SQL = 'SELECT COALESCE((SELECT has_schema_privilege(n.oid, \'USAGE\') AND has_table_privilege(c.oid, \'SELECT\')'
  + ' FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace'
  + ' WHERE n.nspname = \'loop\' AND c.relname = \'runtime_facts\' AND c.relkind = \'r\'), false) AS ok'
const T = (expr: string) => `to_char(${expr} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`

/** The runtime facts in the shape and order of factsSql's rows: the same filters, the times as whole UTC seconds, each
 *  fact's supersession derived from the fact naming it ($1..$10 as factsSql's). */
export function runtimeFactsSql(): string {
  const rank = `CASE ${C('f.trust_grade')} WHEN $5::text THEN 0 WHEN $6::text THEN 1 WHEN $7::text THEN 2 WHEN $8::text THEN 3 END`
  return 'SELECT f.fact_id AS r_fact_id, f.subject AS r_subject, f.predicate AS r_predicate, f.object AS r_object, f.trust_grade AS r_trust_grade,'
    + ' f.evidence_kind AS r_evidence_kind, f.evidence_ref AS r_evidence_ref, f.evidence_sha256 AS r_evidence_sha256, f.actor AS r_actor,'
    + ` ${T('f.valid_from')} AS r_valid_from, ${T('f.valid_to')} AS r_valid_to, ${T('f.recorded_at')} AS r_recorded_at,`
    + ` ${T('s.recorded_at')} AS r_superseded_at, s.fact_id AS r_superseded_by`
    + ' FROM loop.runtime_facts AS f LEFT JOIN loop.runtime_facts AS s ON s.supersedes_fact_id = f.fact_id'
    + ` WHERE ($1::text IS NULL OR ${C('f.subject')} = $1::text)`
    + ` AND ($2::text IS NULL OR ${C('f.predicate')} = $2::text)`
    + ' AND ($3::text IS NULL OR (f.valid_from <= $3::timestamptz AND (f.valid_to IS NULL OR f.valid_to > $3::timestamptz)))'
    + ' AND ($4::text IS NULL OR (f.recorded_at <= $4::timestamptz AND (s.recorded_at IS NULL OR s.recorded_at > $4::timestamptz)))'
    + ` AND ${rank} <= $9::int`
    + ` ORDER BY ${rank}, ${C('f.subject')}, ${C('f.predicate')}, f.valid_from, f.recorded_at, ${C('f.fact_id')}`
    + ' LIMIT $10::int'
}

const RUNTIME_STATS_SQL = 'SELECT COUNT(*) AS facts, COUNT(*) FILTER (WHERE s.fact_id IS NULL) AS active_facts,'
  + ' COUNT(*) FILTER (WHERE s.fact_id IS NOT NULL) AS superseded_facts,'
  + ` COUNT(*) FILTER (WHERE ${C('f.trust_grade')} = $1::text) AS g0, COUNT(*) FILTER (WHERE ${C('f.trust_grade')} = $2::text) AS g1,`
  + ` COUNT(*) FILTER (WHERE ${C('f.trust_grade')} = $3::text) AS g2, COUNT(*) FILTER (WHERE ${C('f.trust_grade')} = $4::text) AS g3,`
  + ' (SELECT COUNT(DISTINCT r.subject) FROM loop.runtime_facts AS r WHERE NOT EXISTS (SELECT 1 FROM entities AS e WHERE e.entity_id = r.subject)) AS new_subjects'
  + ' FROM loop.runtime_facts AS f LEFT JOIN loop.runtime_facts AS s ON s.supersedes_fact_id = f.fact_id'

async function runtimeReadable(c: pg.Client): Promise<boolean> {
  const { rows } = await c.query<{ ok: boolean }>(RUNTIME_READABLE_SQL)
  return rows[0]?.ok === true
}

/** The notebook's fact rows and, when loop.runtime_facts can be read, the runtime ones (else null), in one transaction. */
export async function pgFactsWithRuntime(dsn: string, columns: Columns, grades: readonly string[], f: PgFilter): Promise<{ notebook: Row[]; runtime: Row[] | null }> {
  return withReader(dsn, async (c) => {
    await checkSchema(c, columns)
    const params = [f.subject, f.predicate, f.valid_at, f.recorded_at, ...grades, f.maxRank, f.fetch]
    const notebook = (await c.query<Row>(factsSql(columns), params)).rows
    const runtime = (await runtimeReadable(c)) ? (await c.query<Row>(runtimeFactsSql(), params)).rows : null
    return { notebook, runtime }
  })
}

export interface PgRuntimeCounts { facts: number; active_facts: number; superseded_facts: number; by_grade: number[]; new_subjects: number }

/** The notebook's counts and, when loop.runtime_facts can be read, the runtime ones (else null), in one transaction. */
export async function pgStatsWithRuntime(dsn: string, columns: Columns, grades: readonly string[]): Promise<{ notebook: PgCounts; runtime: PgRuntimeCounts | null }> {
  return withReader(dsn, async (c) => {
    await checkSchema(c, columns)
    const r = (await c.query<Row>(STATS_SQL, [...grades])).rows[0]
    const n = (k: string) => Number(r[k])
    const notebook = { entities: n('entities'), evidence: n('evidence'), facts: n('facts'), active_facts: n('active_facts'), superseded_facts: n('superseded_facts'), by_grade: [n('g0'), n('g1'), n('g2'), n('g3')] }
    if (!(await runtimeReadable(c))) return { notebook, runtime: null }
    const x = (await c.query<Row>(RUNTIME_STATS_SQL, [...grades])).rows[0]
    const m = (k: string) => Number(x[k])
    return { notebook, runtime: { facts: m('facts'), active_facts: m('active_facts'), superseded_facts: m('superseded_facts'), by_grade: [m('g0'), m('g1'), m('g2'), m('g3')], new_subjects: m('new_subjects') } }
  })
}

// --- spec 0051: the knowledge graph's own read ------------------------------------------------------------------------
// The /facts graph is not the API's first `limit` rows (mostly scalar attributes, spec 0051's "stick figures"): it is the
// current entity-to-entity facts first, the busiest objects (the hubs) first, then the scalar attributes of the entities
// those edges name, folded onto their nodes, and each entity's kind and label from `entities`. Same read-only transaction,
// same bound parameters; the strict /api/v1/facts answer is untouched.

const EDGE_WEIGHT = `(SELECT COUNT(*) FROM facts AS g WHERE ${C('g.object_value')} = ${C('f.object_value')})`
/** $1 recorded_at (now), $2..$5 the grades, $6 edges to fetch. A fact whose object is a row of `entities`, current at $1. */
export function graphEdgesSql(columns: Columns): string {
  const rank = `CASE ${C('f.trust_grade')} WHEN $2::text THEN 0 WHEN $3::text THEN 1 WHEN $4::text THEN 2 WHEN $5::text THEN 3 END`
  return 'SELECT ' + columns.facts.map((c) => `f.${c} AS f_${c}`).join(', ') + ', ' + columns.evidence.map((c) => `e.${c} AS e_${c}`).join(', ')
    + ` FROM facts AS f INNER JOIN evidence AS e ON ${C('e.evidence_id')} = ${C('f.evidence_id')}`
    + ` WHERE EXISTS (SELECT 1 FROM entities AS o WHERE ${C('o.entity_id')} = ${C('f.object_value')})`
    + ` AND ${C('f.recorded_at')} <= $1::text AND (f.superseded_at IS NULL OR ${C('f.superseded_at')} > $1::text)`
    + ` AND ${rank} IS NOT NULL`
    + ` ORDER BY ${EDGE_WEIGHT} DESC, ${rank}, ${C('f.subject_id')}, ${C('f.predicate')}, ${C('f.fact_id')}`
    + ' LIMIT $6::int'
}
/** $1 recorded_at, $2..$5 the grades, $6 the entity ids, $7 rows to fetch: those entities' current scalar facts. */
export function graphAttributesSql(columns: Columns): string {
  const rank = `CASE ${C('f.trust_grade')} WHEN $2::text THEN 0 WHEN $3::text THEN 1 WHEN $4::text THEN 2 WHEN $5::text THEN 3 END`
  return 'SELECT ' + columns.facts.map((c) => `f.${c} AS f_${c}`).join(', ') + ', ' + columns.evidence.map((c) => `e.${c} AS e_${c}`).join(', ')
    + ` FROM facts AS f INNER JOIN evidence AS e ON ${C('e.evidence_id')} = ${C('f.evidence_id')}`
    + ' WHERE f.subject_id = ANY($6::text[])'
    + ` AND NOT EXISTS (SELECT 1 FROM entities AS o WHERE ${C('o.entity_id')} = ${C('f.object_value')})`
    + ` AND ${C('f.recorded_at')} <= $1::text AND (f.superseded_at IS NULL OR ${C('f.superseded_at')} > $1::text)`
    + ` AND ${rank} IS NOT NULL`
    + ` ORDER BY ${C('f.subject_id')}, ${C('f.predicate')}, ${C('f.fact_id')}`
    + ' LIMIT $7::int'
}
export const GRAPH_ENTITIES_SQL = 'SELECT entity_id::text AS entity_id, kind::text AS kind, label::text AS label FROM entities WHERE entity_id = ANY($1::text[])'

export interface PgGraphLimits { recordedAt: string; edges: number; attributes: number; runtime: number }
export interface PgGraphRows { edges: Row[]; attributes: Row[]; entities: Row[]; runtime: Row[] | null }

/** Ids an edge row names, and a runtime row's subject. */
const ends = (edges: Row[], runtime: Row[]) => [...new Set([...edges.flatMap((r) => [String(r.f_subject_id), String(r.f_object_value)]), ...runtime.map((r) => String(r.r_subject))])]

/** The graph's rows in one read-only transaction: edges (at most limits.edges + 1, so a cut can be told), the named
 *  entities' scalar attributes, their entity rows, and the newest runtime facts when loop.runtime_facts can be read. */
export async function pgGraph(dsn: string, columns: Columns, grades: readonly string[], l: PgGraphLimits): Promise<PgGraphRows> {
  return withReader(dsn, async (c) => {
    await checkSchema(c, columns)
    const edges = (await c.query<Row>(graphEdgesSql(columns), [l.recordedAt, ...grades, l.edges + 1])).rows
    const runtime = (await runtimeReadable(c))
      ? (await c.query<Row>(runtimeFactsSql(), [null, null, null, l.recordedAt, ...grades, grades.length - 1, l.runtime])).rows : null
    const ids = ends(edges.slice(0, l.edges), runtime ?? [])
    const attributes = ids.length ? (await c.query<Row>(graphAttributesSql(columns), [l.recordedAt, ...grades, ids, l.attributes])).rows : []
    const entities = ids.length ? (await c.query<Row>(GRAPH_ENTITIES_SQL, [ids])).rows : []
    return { edges, attributes, entities, runtime }
  })
}
