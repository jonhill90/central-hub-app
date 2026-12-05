import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { FactsError, LIMIT_DEFAULT, openGraph, parseFactQuery, query, stats, type FactAnswer, type FactQuery } from '@/lib/facts'
import { EV1, EV2, SCHEMA_SQL, makeGraph, sha, tmp } from './facts-fixture'

const Q = (over: Partial<FactQuery> = {}): FactQuery => ({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: LIMIT_DEFAULT, ...over })
const p = (qs: string) => parseFactQuery(new URLSearchParams(qs))
const ok = (a: FactAnswer) => { if (!a.available) throw new Error('expected available'); return a }
const ids = (a: FactAnswer) => ok(a).facts.map((f) => f.fact_id)
async function refused(f: () => unknown, status: number, text: string) {
  let err: unknown
  try { await f() } catch (e) { err = e }
  expect(err).toBeInstanceOf(FactsError)
  expect((err as FactsError).status).toBe(status)
  expect((err as FactsError).message).toContain(text)
  return (err as FactsError).message
}

describe('facts view (spec 0014)', () => {
  let db = ''
  beforeEach(() => { db = makeGraph(); process.env.HUB_FACTS_DB = db; process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { delete process.env.HUB_FACTS_DB; delete process.env.HUB_ALLOW_OPEN_DATA; delete process.env.HUB_AUTH })

  it('answers available false while closed, unset, empty or naming no file', async () => {
    delete process.env.HUB_ALLOW_OPEN_DATA
    expect(await query(Q())).toEqual({ available: false, reason: expect.stringContaining('sign-in is off') })
    expect(await stats()).toEqual({ available: false, reason: expect.stringContaining('sign-in is off') })
    process.env.HUB_AUTH = 'oidc'
    expect((await stats()).available).toBe(true)
    for (const v of [undefined, '', '   ']) {
      if (v === undefined) delete process.env.HUB_FACTS_DB; else process.env.HUB_FACTS_DB = v
      expect(await query(Q())).toEqual({ available: false, reason: expect.stringContaining('neither HUB_FACTS_DSN nor HUB_FACTS_DB is set') })
      expect(await stats()).toEqual({ available: false, reason: expect.stringContaining('neither HUB_FACTS_DSN nor HUB_FACTS_DB is set') })
    }
    for (const missing of [path.join(tmp(), 'none.sqlite'), path.join(db, 'under-a-file')]) {
      process.env.HUB_FACTS_DB = missing
      expect(await query(Q())).toEqual({ available: false, reason: expect.stringContaining('no fact graph file exists') })
      expect(await stats()).toEqual({ available: false, reason: expect.stringContaining('no fact graph file exists') })
    }
  })

  it('refuses a directory, a non-SQLite file and a missing table or column, never naming the path', async () => {
    const dir = tmp()
    const cases: [string, string][] = [[dir, 'not a regular file']]
    const text = path.join(tmp(), 'notes.txt'); writeFileSync(text, 'not a database, just text that is long enough to fill a header\n'.repeat(20))
    cases.push([text, 'not a SQLite database'])
    cases.push([makeGraph(tmp(), SCHEMA_SQL.replace(/CREATE TABLE evidence[^;]*;/, ''), false), 'no table evidence'])
    cases.push([makeGraph(tmp(), SCHEMA_SQL.replace(', superseded_by TEXT REFERENCES facts(fact_id)', ''), false), 'no column superseded_by'])
    for (const [file, why] of cases) {
      process.env.HUB_FACTS_DB = file
      for (const call of [() => query(Q()), () => stats()]) {
        const msg = await refused(call, 500, why)
        expect(msg).not.toContain(file)
        expect(msg).not.toContain(path.dirname(file))
      }
    }
  })

  it('opens read-only: writes are refused and the file is unchanged', async () => {
    const before = sha(db)
    const con = await openGraph(db)
    try {
      for (const sql of ["INSERT INTO entities VALUES ('x', 'k', 'l', 't')", "UPDATE facts SET object_value = 'x'", 'DELETE FROM facts', 'DROP TABLE facts', 'CREATE TEMP TABLE t (x)']) {
        expect(() => con.exec(sql), sql).toThrow()
      }
      // With query_only switched off again, the read-only open still refuses a write on its own.
      con.exec('PRAGMA query_only = OFF')
      expect(() => con.exec("INSERT INTO entities VALUES ('x', 'k', 'l', 't')")).toThrow(/readonly/)
    } finally { con.close() }
    await query(Q({ limit: 200 })); await stats(); await query(Q({ valid_at: '2026-11-05T00:00:00Z' }))
    expect(sha(db)).toBe(before)
  })

  it('G3: answers what held at valid_at as known at recorded_at', async () => {
    const status = async (over: Partial<FactQuery>) => ids(await query(Q({ subject: 'run:a', predicate: 'status', ...over })))
    expect(await status({ valid_at: '2026-11-05T00:00:00Z' })).toEqual(['f1'])
    expect(await status({ valid_at: '2026-11-12T00:00:00Z' })).toEqual(['f2'])
    expect(await status({ recorded_at: '2026-11-05T00:00:00Z' })).toEqual(['f1'])
    expect(await status({ recorded_at: '2026-11-12T00:00:00Z' })).toEqual(['f2'])
    // Range ends: valid_to and superseded_at are exclusive, valid_from and recorded_at inclusive.
    expect(await status({ valid_at: '2026-11-10T00:00:00Z' })).toEqual(['f2'])
    expect(await status({ recorded_at: '2026-11-10T00:00:00Z' })).toEqual(['f2'])
    expect(await status({ valid_at: '2026-11-01T00:00:00Z' })).toEqual(['f1'])
    expect(await status({ valid_at: '2026-11-05T00:00:00Z', recorded_at: '2026-11-12T00:00:00Z' })).toEqual([])
    expect(await status({})).toEqual(['f2'])
    const now = ok(await query(Q()))
    expect(now.filters.recorded_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    expect(ok(await query(Q({ valid_at: '2026-11-05T00:00:00Z' }))).filters.recorded_at).toBeNull()
  })

  it('G4: joins evidence and never returns a fact without its evidence row', async () => {
    const all = ok(await query(Q({ limit: 200, valid_at: '2026-11-20T00:00:00Z' })))
    expect(all.facts.map((f) => f.fact_id).sort()).toEqual(['f2', 'f3', 'f4', 'f5'])
    for (const f of all.facts) {
      expect(f.evidence.evidence_id).toBe(f.evidence_id)
      expect(f.evidence).toEqual(f.evidence_id === 'ev1' ? EV1 : EV2)
      expect(Object.keys(f)).toEqual(['fact_id', 'subject_id', 'predicate', 'object_value', 'trust_grade', 'evidence_id', 'valid_from', 'valid_to', 'recorded_at', 'superseded_at', 'superseded_by', 'evidence', 'source']) // spec 0041: source
    }
    expect(ids(await query(Q({ subject: 'run:b', predicate: 'ghost' })))).toEqual([])
    const s = await stats()
    expect(s.available && s.facts).toBe(6)
  })

  it('G5: min_trust keeps grades at or above it, highest first', async () => {
    const order = ['measured_live', 'sourced', 'inferred', 'not_tested']
    const all = ok(await query(Q()))
    expect(all.facts.map((f) => f.trust_grade)).toEqual(order)
    expect(ok(await query(Q({ min_trust: 'sourced' }))).facts.map((f) => f.trust_grade)).toEqual(['measured_live', 'sourced'])
    expect(ok(await query(Q({ min_trust: 'measured_live' }))).facts.map((f) => f.fact_id)).toEqual(['f2'])
    expect(ok(await query(Q({ min_trust: 'not_tested' }))).count).toBe(4)
    await refused(() => p('min_trust=great'), 400, 'min_trust must be one of')
  })

  it('limit is 1 to 200, digits only, and truncated is exact', async () => {
    for (const bad of ['0', '201', '-1', '1.5', '5x', '', ' 5', '1e2']) await refused(() => p('limit=' + encodeURIComponent(bad)), 400, 'limit')
    expect(p('limit=1').limit).toBe(1)
    expect(p('limit=200').limit).toBe(200)
    expect(p('').limit).toBe(50)
    for (const bad of [0, 201, -1, 1.5]) await refused(() => query(Q({ limit: bad })), 400, 'limit')
    const four = ok(await query(Q({ limit: 4 })))
    expect([four.count, four.truncated]).toEqual([4, false])
    const three = ok(await query(Q({ limit: 3 })))
    expect([three.count, three.truncated, three.limit]).toEqual([3, true, 3])
  })

  it('times need whole seconds and an offset, and are normalised to UTC', async () => {
    for (const bad of ['2026-11-05T00:00:00', '2026-11-05T00:00:00.5Z', '2026-11-05', 'yesterday', '2026-02-30T00:00:00Z', '2026-11-05T24:00:00Z', '2026-11-05T00:00:00+24:00', '2026-11-05 00:00:00Z']) {
      await refused(() => p('valid_at=' + encodeURIComponent(bad)), 400, 'valid_at must be')
      await refused(() => p('recorded_at=' + encodeURIComponent(bad)), 400, 'recorded_at must be')
    }
    expect(p('valid_at=' + encodeURIComponent('2026-11-05T02:00:00+02:00')).valid_at).toBe('2026-11-05T00:00:00Z')
    expect(p('recorded_at=' + encodeURIComponent('2026-11-04T22:30:00-01:30')).recorded_at).toBe('2026-11-05T00:00:00Z')
    expect(p('valid_at=2028-02-29T00:00:00Z').valid_at).toBe('2028-02-29T00:00:00Z')
    expect(ok(await query(p('valid_at=' + encodeURIComponent('2026-11-05T02:00:00+02:00')))).filters.valid_at).toBe('2026-11-05T00:00:00Z')
  })

  it('SQL-injection strings match nothing and change nothing', async () => {
    const before = sha(db)
    for (const evil of ["x' OR '1'='1", "x'; DROP TABLE facts; --", '" OR 1=1 --', 'run:a\' --']) {
      expect(ok(await query(Q({ subject: evil }))).count).toBe(0)
      expect(ok(await query(Q({ predicate: evil }))).count).toBe(0)
    }
    expect(await stats()).toMatchObject({ facts: 6, entities: 2 })
    expect(sha(db)).toBe(before)
  })

  it('refuses unknown, repeated and empty parameters', async () => {
    await refused(() => p('nope=1'), 400, 'unknown parameter "nope"')
    await refused(() => p('subject=a&subject=b'), 400, 'subject is given more than once')
    for (const k of ['subject', 'predicate', 'valid_at', 'recorded_at', 'min_trust', 'limit']) await refused(() => p(k + '='), 400, `${k} must not be empty`)
    await refused(() => p('subject=' + 'x'.repeat(257)), 400, 'subject must be a string of 1 to 256')
    await refused(() => p('predicate=a%00b'), 400, 'predicate must be a string')
    expect(p('subject=' + 'x'.repeat(256)).subject).toHaveLength(256)
    expect(p('subject=run%3Aa&predicate=status&min_trust=sourced&limit=7')).toEqual(Q({ subject: 'run:a', predicate: 'status', min_trust: 'sourced', limit: 7 }))
  })

  it('stats count every row and every grade', async () => {
    expect(await stats()).toEqual({ available: true, entities: 2, evidence: 2, facts: 6, active_facts: 5, superseded_facts: 1, by_trust: { measured_live: 3, sourced: 1, inferred: 1, not_tested: 1 } })
    const empty = path.join(tmp(), 'e'); mkdirSync(empty)
    process.env.HUB_FACTS_DB = makeGraph(empty, SCHEMA_SQL, false)
    expect(await stats()).toEqual({ available: true, entities: 0, evidence: 0, facts: 0, active_facts: 0, superseded_facts: 0, by_trust: { measured_live: 0, sourced: 0, inferred: 0, not_tested: 0 } })
  })
})
