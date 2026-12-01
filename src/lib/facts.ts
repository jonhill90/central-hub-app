// The facts view (spec 0014). Reads the agents' bi-temporal fact graph, one SQLite file named by HUB_FACTS_DB or a
// PostgreSQL 16 database named by HUB_FACTS_DSN (spec 0015, src/lib/facts-pg.ts), with the same filters, bounds and
// answer shape as hub-mcp's graph_query and graph_stats. Read-only: each SQLite call opens its own connection with
// readOnly, query_only and trusted_schema off, and closes it. Every caller value is a bound parameter. No message names
// the file's path or any part of the DSN. The only module in src/ that imports node:sqlite, and the only one that
// imports the PostgreSQL reader.
import { statSync } from 'node:fs'
import { PgFactsError, pgFacts, pgStats } from './facts-pg'

// Highest first: measured_live > sourced > inferred > not_tested (G5).
export const TRUST_GRADES = ['measured_live', 'sourced', 'inferred', 'not_tested'] as const
export type TrustGrade = (typeof TRUST_GRADES)[number]
export const LIMIT_MAX = 200
export const LIMIT_DEFAULT = 50
export const STRING_MAX = 256

const ENTITY_COLUMNS = ['entity_id', 'kind', 'label', 'created_at'] as const
const EVIDENCE_COLUMNS = ['evidence_id', 'source_kind', 'source_ref', 'content_sha256', 'observed_at', 'notes'] as const
const FACT_COLUMNS = ['fact_id', 'subject_id', 'predicate', 'object_value', 'trust_grade', 'evidence_id', 'valid_from', 'valid_to', 'recorded_at', 'superseded_at', 'superseded_by'] as const
const SCHEMA = { entities: ENTITY_COLUMNS, evidence: EVIDENCE_COLUMNS, facts: FACT_COLUMNS }

export interface Evidence { evidence_id: string; source_kind: string; source_ref: string; content_sha256: string | null; observed_at: string; notes: string | null }
export interface Fact {
  fact_id: string; subject_id: string; predicate: string; object_value: string; trust_grade: TrustGrade; evidence_id: string
  valid_from: string; valid_to: string | null; recorded_at: string; superseded_at: string | null; superseded_by: string | null; evidence: Evidence
}
export interface FactQuery { subject: string | null; predicate: string | null; valid_at: string | null; recorded_at: string | null; min_trust: TrustGrade | null; limit: number }
export type Unavailable = { available: false; reason: string }
export type FactAnswer = Unavailable | { available: true; filters: Omit<FactQuery, 'limit'>; limit: number; count: number; truncated: boolean; facts: Fact[] }
export type FactStats = Unavailable | { available: true; entities: number; evidence: number; facts: number; active_facts: number; superseded_facts: number; by_trust: Record<TrustGrade, number> }

/** A refused parameter (400) or a graph that is present but cannot be read (500). The message never names the path. */
export class FactsError extends Error {
  constructor(public status: 400 | 500, message: string) { super(message) }
}
const refuse = (message: string): never => { throw new FactsError(400, message) }
const broken = (message: string): never => { throw new FactsError(500, message) }

// One fixed statement. Only the code's own column lists are joined in; the four trust-grade marks rank each fact, so a
// grade outside the four ranks NULL and is never returned. The inner join drops any fact whose evidence row is missing (G4).
const RANK = 'CASE f.trust_grade WHEN ? THEN 0 WHEN ? THEN 1 WHEN ? THEN 2 WHEN ? THEN 3 END'
const QUERY_SQL = 'SELECT ' + FACT_COLUMNS.map((c) => `f.${c} AS f_${c}`).join(', ') + ', ' + EVIDENCE_COLUMNS.map((c) => `e.${c} AS e_${c}`).join(', ')
  + ' FROM facts AS f INNER JOIN evidence AS e ON e.evidence_id = f.evidence_id'
  + ' WHERE (? IS NULL OR f.subject_id = ?)'
  + ' AND (? IS NULL OR f.predicate = ?)'
  + ' AND (? IS NULL OR (f.valid_from <= ? AND (f.valid_to IS NULL OR f.valid_to > ?)))'
  + ' AND (? IS NULL OR (f.recorded_at <= ? AND (f.superseded_at IS NULL OR f.superseded_at > ?)))'
  + ' AND ' + RANK + ' <= ?'
  + ' ORDER BY ' + RANK + ', f.subject_id, f.predicate, f.valid_from, f.recorded_at, f.fact_id'
  + ' LIMIT ?'

const TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:Z|([+-])(\d{2}):(\d{2}))$/
const pad = (n: number, w = 2) => String(n).padStart(w, '0')
function fmtUtc(d: Date): string {
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`
}

/** ISO 8601 with whole seconds and Z or +HH:MM/-HH:MM -> UTC YYYY-MM-DDTHH:MM:SSZ; a date that does not exist is refused. */
export function utcTime(name: string, value: string): string {
  const bad = () => refuse(`${name} must be YYYY-MM-DDTHH:MM:SS with Z or a +HH:MM/-HH:MM offset`)
  const m = TIME_RE.exec(value)
  if (!m) return bad()
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number)
  const oh = m[8] ? Number(m[8]) : 0
  const om = m[9] ? Number(m[9]) : 0
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1] ?? 0
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > days || h > 23 || mi > 59 || s > 59 || oh > 23 || om > 59) return bad()
  const t = new Date(0)
  t.setUTCFullYear(y, mo - 1, d)
  t.setUTCHours(h, mi, s, 0)
  const utc = new Date(t.getTime() - (m[7] === '-' ? -1 : 1) * (oh * 60 + om) * 60_000)
  if (utc.getUTCFullYear() < 1 || utc.getUTCFullYear() > 9999) return bad()
  return fmtUtc(utc)
}

function text(name: string, value: string): string {
  if ([...value].length < 1 || [...value].length > STRING_MAX || value.includes('\0')) refuse(`${name} must be a string of 1 to ${STRING_MAX} characters with no NUL`)
  return value
}

const PARAMS = ['subject', 'predicate', 'valid_at', 'recorded_at', 'min_trust', 'limit'] as const

/** Query-string pairs -> a checked FactQuery. Unknown, repeated and empty parameters are refused; nothing is clamped. */
export function parseFactQuery(pairs: Iterable<[string, string]>): FactQuery {
  const seen = new Map<string, string>()
  for (const [k, v] of pairs) {
    if (!(PARAMS as readonly string[]).includes(k)) refuse(`unknown parameter ${JSON.stringify(k.slice(0, 40))}; the parameters are ${PARAMS.join(', ')}`)
    if (seen.has(k)) refuse(`${k} is given more than once`)
    if (v === '') refuse(`${k} must not be empty`)
    seen.set(k, v)
  }
  const get = (k: string) => seen.get(k) ?? null
  const min = get('min_trust')
  if (min !== null && !(TRUST_GRADES as readonly string[]).includes(min)) refuse(`min_trust must be one of ${TRUST_GRADES.join(', ')}`)
  const lim = get('limit')
  if (lim !== null && !/^[0-9]+$/.test(lim)) refuse(`limit must be a whole number from 1 to ${LIMIT_MAX}`)
  const q: FactQuery = {
    subject: get('subject') === null ? null : text('subject', get('subject')!),
    predicate: get('predicate') === null ? null : text('predicate', get('predicate')!),
    valid_at: get('valid_at') === null ? null : utcTime('valid_at', get('valid_at')!),
    recorded_at: get('recorded_at') === null ? null : utcTime('recorded_at', get('recorded_at')!),
    min_trust: min as TrustGrade | null,
    limit: lim === null ? LIMIT_DEFAULT : Number(lim),
  }
  checkLimit(q.limit)
  return q
}

function checkLimit(limit: number) {
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMIT_MAX) refuse(`limit must be a whole number from 1 to ${LIMIT_MAX}`)
}

/**
 * The store for this call (spec 0015): closed while sign-in is off; both variables set is a 500 naming neither value;
 * { dsn } for HUB_FACTS_DSN alone; { path } for a regular file in HUB_FACTS_DB alone; the absent answer otherwise.
 */
function store(): { path: string } | { dsn: string } | Unavailable {
  if (!(process.env.HUB_AUTH === 'oidc' || process.env.HUB_ALLOW_OPEN_DATA === 'yes')) return { available: false, reason: 'the facts view is closed: sign-in is off' }
  const dsn = process.env.HUB_FACTS_DSN ?? ''
  const value = process.env.HUB_FACTS_DB ?? ''
  if (dsn.trim() && value.trim()) return broken('set HUB_FACTS_DSN or HUB_FACTS_DB, not both')
  if (dsn.trim()) return { dsn }
  if (!value.trim()) return { available: false, reason: 'no fact graph is configured (neither HUB_FACTS_DSN nor HUB_FACTS_DB is set)' }
  let st
  // The path is the deployer's, read at run time: tell the bundler not to trace it into the build output.
  try { st = statSync(/*turbopackIgnore: true*/ value) } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { available: false, reason: 'no fact graph file exists at the path in HUB_FACTS_DB' }
    return broken(`the path in HUB_FACTS_DB cannot be read (${code ?? 'error'})`)
  }
  if (!st.isFile()) broken('the path in HUB_FACTS_DB is not a regular file')
  return { path: value }
}

type Db = import('node:sqlite').DatabaseSync

/** A read-only connection: SQLite refuses writes (readOnly), and temporary tables too (query_only). Exported for the tests. */
export async function openGraph(path: string): Promise<Db> {
  const { DatabaseSync } = await import('node:sqlite')
  let db: Db
  try { db = new DatabaseSync(path, { readOnly: true }) } catch { return broken('the fact graph file cannot be opened') }
  try {
    db.exec('PRAGMA query_only = ON')
    db.exec('PRAGMA trusted_schema = OFF')
  } catch {
    db.close()
    broken('the fact graph file is not a SQLite database')
  }
  return db
}

function checkSchema(db: Db) {
  const have = (table: string): Set<string> => {
    try {
      return new Set(db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => String(r.name)))
    } catch { return broken('the fact graph file is not a SQLite database') }
  }
  for (const [table, columns] of Object.entries(SCHEMA) as [string, readonly string[]][]) {
    const cols = have(table)
    if (cols.size === 0) broken(`the fact graph has no table ${table}`)
    for (const c of columns) if (!cols.has(c)) broken(`the fact graph's table ${table} has no column ${c}`)
  }
}

/** Run fn on a fresh read-only SQLite connection. SQLite's own error text never holds a path. */
async function read<T>(path: string, fn: (db: Db) => T): Promise<T> {
  const db = await openGraph(path)
  try {
    checkSchema(db)
    return fn(db)
  } catch (e) {
    if (e instanceof FactsError) throw e
    const errstr = (e as { errstr?: unknown }).errstr
    return broken(`the fact graph could not be read${typeof errstr === 'string' ? ` (${errstr})` : ''}`)
  } finally {
    db.close()
  }
}

const str = (v: unknown): string => String(v)
const opt = (v: unknown): string | null => (v === null || v === undefined ? null : String(v))

/** The PostgreSQL reader's own 500s carry its fixed text; they become this module's 500. */
async function fromPg<T>(fn: () => Promise<T>): Promise<T> {
  try { return await fn() } catch (e) {
    if (e instanceof PgFactsError) broken(e.message)
    throw e
  }
}

/** One row, aliased f_<column> and e_<column> by either reader, as the API's fact with its evidence. */
function toFact(r: Record<string, unknown>): Fact {
  return {
    fact_id: str(r.f_fact_id), subject_id: str(r.f_subject_id), predicate: str(r.f_predicate), object_value: str(r.f_object_value),
    trust_grade: str(r.f_trust_grade) as TrustGrade, evidence_id: str(r.f_evidence_id), valid_from: str(r.f_valid_from), valid_to: opt(r.f_valid_to),
    recorded_at: str(r.f_recorded_at), superseded_at: opt(r.f_superseded_at), superseded_by: opt(r.f_superseded_by),
    evidence: { evidence_id: str(r.e_evidence_id), source_kind: str(r.e_source_kind), source_ref: str(r.e_source_ref), content_sha256: opt(r.e_content_sha256), observed_at: str(r.e_observed_at), notes: opt(r.e_notes) },
  }
}

export async function query(q: FactQuery): Promise<FactAnswer> {
  checkLimit(q.limit)
  const recordedAt = q.valid_at === null && q.recorded_at === null ? fmtUtc(new Date()) : q.recorded_at
  const maxRank = q.min_trust === null ? TRUST_GRADES.length - 1 : TRUST_GRADES.indexOf(q.min_trust)
  const where = store()
  if (!('path' in where || 'dsn' in where)) return where
  let rows: Record<string, unknown>[]
  if ('dsn' in where) {
    const dsn = where.dsn
    rows = await fromPg(() => pgFacts(dsn, SCHEMA, TRUST_GRADES, { subject: q.subject, predicate: q.predicate, valid_at: q.valid_at, recorded_at: recordedAt, maxRank, fetch: q.limit + 1 }))
  } else {
    const params = [q.subject, q.subject, q.predicate, q.predicate, q.valid_at, q.valid_at, q.valid_at, recordedAt, recordedAt, recordedAt, ...TRUST_GRADES, maxRank, ...TRUST_GRADES, q.limit + 1]
    rows = await read(where.path, (db) => db.prepare(QUERY_SQL).all(...params))
  }
  const facts = rows.slice(0, q.limit).map(toFact)
  return {
    available: true as const,
    filters: { subject: q.subject, predicate: q.predicate, valid_at: q.valid_at, recorded_at: recordedAt, min_trust: q.min_trust },
    limit: q.limit, count: facts.length, truncated: rows.length > q.limit, facts,
  }
}

export async function stats(): Promise<FactStats> {
  const where = store()
  if (!('path' in where || 'dsn' in where)) return where
  if ('dsn' in where) {
    const dsn = where.dsn
    const { by_grade, ...n } = await fromPg(() => pgStats(dsn, SCHEMA, TRUST_GRADES))
    return { available: true as const, ...n, by_trust: Object.fromEntries(TRUST_GRADES.map((g, i) => [g, by_grade[i]])) as Record<TrustGrade, number> }
  }
  return read(where.path, (db) => {
    const count = (sql: string) => Number(db.prepare(sql).get()?.n ?? 0)
    const by_trust = Object.fromEntries(TRUST_GRADES.map((g) => [g, 0])) as Record<TrustGrade, number>
    for (const r of db.prepare('SELECT trust_grade AS g, COUNT(*) AS n FROM facts GROUP BY trust_grade').all()) {
      if ((TRUST_GRADES as readonly unknown[]).includes(r.g)) by_trust[r.g as TrustGrade] = Number(r.n)
    }
    return {
      available: true as const,
      entities: count('SELECT COUNT(*) AS n FROM entities'),
      evidence: count('SELECT COUNT(*) AS n FROM evidence'),
      facts: count('SELECT COUNT(*) AS n FROM facts'),
      active_facts: count('SELECT COUNT(*) AS n FROM facts WHERE superseded_at IS NULL'),
      superseded_facts: count('SELECT COUNT(*) AS n FROM facts WHERE superseded_at IS NOT NULL'),
      by_trust,
    }
  })
}
