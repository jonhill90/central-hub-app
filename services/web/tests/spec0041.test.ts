import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import pg from 'pg'
import { GET as getOntology } from '@/app/api/v1/workbench/ontology/route'
import { GET as listFacts, POST as assertFact } from '@/app/api/v1/workbench/facts/route'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { BUNDLED_ONTOLOGY, isOntology, ontologyKind } from '@/lib/ontology'
import { blastRadius, contradictions, entitiesOf, shortestPath } from '@/lib/kg'
import { checkAssertion, checkFactsQuery, loadFactsControl } from '@/lib/facts-control'
import { LIMIT_DEFAULT, query, stats, type Fact, type FactQuery } from '@/lib/facts'
import { FACTS_VIEWS } from '@/lib/profile-prefs'
import { deriveFactsDisclosure } from '@/lib/facts-graph-layout'
import { FactsCockpit } from '@/components/FactsCockpit'
import { ENTITIES_SQL, EV1, EV2, FACTS } from './facts-fixture'

// Spec 0041: the ontology the app bundles, the knowledge graph's functions (kg.ts, restated from loop-engine's
// graph_analyze.py with the same cases), the /api/v1/workbench/ontology and /facts routes against a loopback stand-in
// for loop-engine, /facts' ontology view, contradictions strip, source badges, blast radius and path, and the runtime
// facts merged from PostgreSQL 16 (HUB_FACTS_TEST_DSN; skipped where it is unset, as facts-pg.test.ts is).
const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined) }) }))
vi.mock('next/navigation', async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: () => {} }) }))
const { default: FactsPage } = await import('@/app/facts/page')

const SECRET = 'oidc-kg-secret'
const TOKEN = 'loop-engine-test-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const SHA = 'c0ffee' + '0'.repeat(58)
const dir = mkdtempSync(path.join(tmpdir(), 'hub-kg-'))
const TOKEN_FILE = path.join(dir, 'token')
const OIDC_SECRET_FILE = path.join(dir, 'client-secret')
writeFileSync(TOKEN_FILE, TOKEN + '\n')
writeFileSync(OIDC_SECRET_FILE, SECRET)

type Seen = { method: string; url: string; auth: string | undefined; body: unknown }
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body?: unknown } = () => ({ status: 200, body: {} })
let server: Server
let BASE = ''
const readAll = (req: IncomingMessage) => new Promise<string>((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => ok(d)) })
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const s: Seen = { method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: raw ? JSON.parse(raw) : null }
    seen.push(s)
    const r = reply(s)
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(r.body ?? {}))
  })
  BASE = await new Promise<string>((ok) => server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))
})
afterAll(() => { server.closeAllConnections(); server.close() })

function setEnv(on = true) {
  process.env.HUB_AUTH = 'oidc'
  process.env.HUB_OIDC_ISSUER = 'https://sso.example.com/realms/lab'
  process.env.HUB_OIDC_CLIENT_SECRET_FILE = OIDC_SECRET_FILE
  process.env.HUB_PUBLIC_URLS = SITE
  delete process.env.LOOP_ENGINE_ADMIN_GROUPS
  delete process.env.HUB_FACTS_DSN
  delete process.env.HUB_FACTS_DB
  if (on) { process.env.LOOP_ENGINE_API_URL = BASE; process.env.LOOP_ENGINE_API_TOKEN_FILE = TOKEN_FILE } else { delete process.env.LOOP_ENGINE_API_URL; delete process.env.LOOP_ENGINE_API_TOKEN_FILE }
}
beforeEach(() => { seen = []; reply = () => ({ status: 200, body: {} }); jar.value = undefined; setEnv() })

const session = (groups: string[], name = 'Owner.Name@lab') => seal({ sub: 'u1', name, groups, exp: Math.floor(Date.now() / 1000) + 600 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'))
const ADMIN = session(['lab-admins'])
const VIEWER = session(['lab-viewers'])
function req(method: string, p: string, body?: unknown, opts: { cookie?: string | null; headers?: Record<string, string> } = {}): Request {
  const headers: Record<string, string> = { origin: SITE, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', host: 'hub.example.com', ...(opts.headers ?? {}) }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const cookie = opts.cookie === undefined ? ADMIN : opts.cookie
  if (cookie !== null) headers.cookie = `hub_session=${cookie}`
  return new Request(SITE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}
const json = async (r: Response) => ({ status: r.status, body: await r.json() })

// The same graph as loop-engine's test_spec0041.py (`GRAPH`) and hub-mcp's test_knowledge.py, as the app's facts.
const AT = '2026-12-05T09:30:00Z'
const ev = { evidence_id: 'e', source_kind: 'probe', source_ref: 'probe:x', content_sha256: SHA, observed_at: AT, notes: null }
const f = (n: number, s: string, p: string, o: string, active = true, source: 'runtime' | 'notebook' = 'runtime'): Fact => ({
  fact_id: `f${String(n).padStart(2, '0')}`, subject_id: s, predicate: p, object_value: o, trust_grade: 'measured_live', evidence_id: 'e',
  valid_from: AT, valid_to: null, recorded_at: AT, superseded_at: active ? null : AT, superseded_by: active ? null : 'fxx', evidence: ev, source,
})
const GRAPH: Fact[] = [
  f(1, 'svc:loop-engine', 'runs_on', 'host:node-b'), f(2, 'svc:hub-mcp', 'depends_on', 'svc:loop-engine'),
  f(3, 'agent:builder-core', 'uses', 'svc:hub-mcp'), f(4, 'svc:web', 'reads', 'db:facts', true, 'notebook'),
  f(5, 'svc:loop-engine', 'writes', 'db:facts'), f(6, 'system:central-hub', 'includes', 'svc:web', true, 'notebook'),
  f(7, 'host:node-b', 'status', 'ready'), f(8, 'host:node-b', 'status', 'degraded'), f(9, 'host:node-b', 'status', 'rebooting', false),
  f(10, 'task:spec0041', 'blocked_by', 'svc:hub-mcp'), f(11, 'svc:web', 'version', '1.4.0'), f(12, 'svc:web', 'version', '1.4.0', true, 'notebook'),
  f(13, 'svc:old', 'depends_on', 'host:node-b', false),
]

describe('spec 0041: the ontology and the knowledge graph (parity with loop-engine)', () => {
  it('bundles ontology 2.0, loop-engine\'s schemas/ontology.json byte for byte (CI compares the files)', () => {
    expect(BUNDLED_ONTOLOGY.version).toBe('2.0')
    expect(isOntology(BUNDLED_ONTOLOGY)).toBe(true)
    expect(isOntology({ ...BUNDLED_ONTOLOGY, predicates: 'x' })).toBe(false)
    expect(BUNDLED_ONTOLOGY.predicates.filter((p) => p.single_valued).map((p) => p.predicate).sort()).toEqual(['delivered_receipt', 'model', 'status', 'verdict', 'version'])
    expect(BUNDLED_ONTOLOGY.entity_kinds).toHaveLength(14)
    expect(ontologyKind('loop-run:pr-42')).toBe('loop-run')
    expect(ontologyKind('planet:earth')).toBeNull()
    expect(readFileSync('src/lib/ontology.json', 'utf8').endsWith('}\n')).toBe(true)
    expect(FACTS_VIEWS).toContain('ontology')
  })

  it('walks the same paths, blast radius and contradictions as graph_analyze.py', () => {
    const p = shortestPath(GRAPH, 'agent:builder-core', 'system:central-hub')
    expect(p.hops).toBe(5)
    expect(p.path.map((s) => [s.from, s.to, s.fact.predicate, s.direction])).toEqual([
      ['agent:builder-core', 'svc:hub-mcp', 'uses', 'forward'], ['svc:hub-mcp', 'svc:loop-engine', 'depends_on', 'forward'],
      ['svc:loop-engine', 'db:facts', 'writes', 'forward'], ['db:facts', 'svc:web', 'reads', 'backward'], ['svc:web', 'system:central-hub', 'includes', 'backward']])
    expect(shortestPath(GRAPH, 'agent:builder-core', 'system:central-hub', 3).found).toBe(false)
    expect(shortestPath(GRAPH, 'svc:old', 'host:node-b').found).toBe(false)
    expect(blastRadius(GRAPH, 'host:node-b').map((i) => [i.entity, i.hops, i.via.predicate])).toEqual([
      ['svc:loop-engine', 1, 'runs_on'], ['svc:hub-mcp', 2, 'depends_on'], ['agent:builder-core', 3, 'uses'], ['task:spec0041', 3, 'blocked_by']])
    expect(blastRadius(GRAPH, 'db:facts').map((i) => [i.entity, i.hops])).toEqual([
      ['svc:loop-engine', 1], ['svc:web', 1], ['svc:hub-mcp', 2], ['system:central-hub', 2], ['agent:builder-core', 3], ['task:spec0041', 3]])
    expect(contradictions(GRAPH).map((c) => [c.subject, c.predicate, c.objects])).toEqual([['host:node-b', 'status', ['degraded', 'ready']]])
    expect(entitiesOf(GRAPH)).toContain('system:central-hub')
    expect(entitiesOf(GRAPH)).not.toContain('svc:old')
  })
})

const RF = {
  fact_id: 'rf-0123456789abcdef01234567', subject: 'host:node-b', predicate: 'status', object: 'ready', trust_grade: 'measured_live', evidence_kind: 'probe',
  evidence_ref: 'probe:kubectl', evidence_sha256: SHA, valid_from: AT, valid_to: null, supersedes_fact_id: null, source_run_id: null, actor: 'web:name:owner.name-lab',
  recorded_at: AT, superseded_at: null, superseded_by: null, active: true, source: 'runtime',
}
const ASSERT = { subject: 'host:node-b', predicate: 'status', object: 'ready', trust_grade: 'measured_live', evidence_kind: 'probe', evidence_ref: 'probe:kubectl', evidence_text: 'Ready' }

describe('spec 0041: /api/v1/workbench/ontology and /api/v1/workbench/facts', () => {
  it('are off with no call while loop control is off', async () => {
    setEnv(false)
    for (const r of [await getOntology(req('GET', '/api/v1/workbench/ontology')), await listFacts(req('GET', '/api/v1/workbench/facts')), await assertFact(req('POST', '/api/v1/workbench/facts', ASSERT))]) {
      expect(await json(r)).toEqual({ status: 503, body: { error: 'the workbench is off: LOOP_ENGINE_API_URL is not set', reason: 'loop_control_not_configured' } })
    }
    expect(seen).toEqual([])
  })

  it('reads the ontology and the runtime facts for any signed-in person, checked; none for the signed out', async () => {
    reply = (s) => (s.url === '/workbench/ontology' ? { status: 200, body: BUNDLED_ONTOLOGY } : { status: 200, body: { facts: [RF], count: 1, total: 1, limit: 5, truncated: false, filters: {} } })
    const o = await json(await getOntology(req('GET', '/api/v1/workbench/ontology', undefined, { cookie: VIEWER })))
    expect(o.status).toBe(200)
    expect(o.body.result.version).toBe('2.0')
    const l = await json(await listFacts(req('GET', '/api/v1/workbench/facts?subject=host%3Anode-b&include_superseded=true&limit=5', undefined, { cookie: VIEWER })))
    expect(l).toEqual({ status: 200, body: { ok: true, status: 200, result: { facts: [RF], count: 1, total: 1, limit: 5, truncated: false } } })
    expect(seen.map((s) => [s.method, s.url, s.auth])).toEqual([['GET', '/workbench/ontology', `Bearer ${TOKEN}`], ['GET', '/workbench/facts?subject=host%3Anode-b&include_superseded=true&limit=5', `Bearer ${TOKEN}`]])
    expect((await json(await listFacts(req('GET', '/api/v1/workbench/facts', undefined, { cookie: null })))).status).toBe(401)
    for (const q of ['?owner=x', '?limit=0', '?limit=1001', '?trust_grade=great', '?include_superseded=yes', '?subject=a&subject=b']) {
      expect((await json(await listFacts(req('GET', '/api/v1/workbench/facts' + q, undefined, { cookie: VIEWER })))).status, q).toBe(400)
    }
    reply = () => ({ status: 200, body: { facts: [{ ...RF, source: 'notebook' }], count: 1, total: 1, limit: 5, truncated: false } })
    expect((await json(await listFacts(req('GET', '/api/v1/workbench/facts', undefined, { cookie: VIEWER })))).body.reason).toBe('loop_api_bad_response')
    reply = () => ({ status: 200, body: { version: '2.0' } })
    expect((await json(await getOntology(req('GET', '/api/v1/workbench/ontology', undefined, { cookie: VIEWER })))).body.reason).toBe('loop_api_bad_response')
  })

  it('asserts a fact as the signed-in admin, from this site only, and never takes the actor from the page', async () => {
    reply = () => ({ status: 201, body: { fact: RF } })
    expect((await json(await assertFact(req('POST', '/api/v1/workbench/facts', ASSERT, { cookie: VIEWER })))).body.reason).toBe('forbidden_admin_required')
    expect((await json(await assertFact(req('POST', '/api/v1/workbench/facts', ASSERT, { headers: { origin: 'https://evil.example' } })))).body.reason).toBe('forbidden_cross_origin')
    expect(seen).toEqual([])
    const made = await json(await assertFact(req('POST', '/api/v1/workbench/facts', ASSERT)))
    expect(made).toEqual({ status: 201, body: { ok: true, status: 201, result: { fact: RF } } })
    expect(seen[0].body).toEqual({ ...ASSERT, actor: 'web:name:owner.name-lab' })
    for (const bad of [{ ...ASSERT, actor: 'someone' }, { ...ASSERT, subject: 'planet:earth' }, { ...ASSERT, predicate: 'flies' }, { ...ASSERT, evidence_sha256: SHA },
      { ...ASSERT, evidence_text: undefined }, { ...ASSERT, object: `key ${RAW_KEY}` }, { ...ASSERT, supersedes_fact_id: 'f-1' }, { ...ASSERT, trust_grade: 'great' }]) {
      const r = await json(await assertFact(req('POST', '/api/v1/workbench/facts', bad)))
      expect(r.status).toBe(400)
      expect(JSON.stringify(r.body)).not.toContain(RAW_KEY)
    }
    expect(seen).toHaveLength(1)
  })

  it('passes an ontology refusal on with its field errors, and a second supersession as 409', async () => {
    reply = () => ({ status: 400, body: { error: 'the fact does not fit the ontology: object of predicate runs_on is an entity key', errors: [{ field: 'object', code: 'range_mismatch', message: 'object of predicate runs_on is an entity key' }] } })
    const r = await json(await assertFact(req('POST', '/api/v1/workbench/facts', { ...ASSERT, predicate: 'runs_on' })))
    expect(r.status).toBe(400)
    expect(r.body.errors).toEqual([{ field: 'object', code: 'range_mismatch', message: 'object of predicate runs_on is an entity key' }])
    reply = () => ({ status: 409, body: { error: 'the fact is already superseded; supersede the fact that replaced it' } })
    const c = await json(await assertFact(req('POST', '/api/v1/workbench/facts', { ...ASSERT, supersedes_fact_id: RF.fact_id })))
    expect(c).toEqual({ status: 409, body: { error: 'the fact is already superseded; supersede the fact that replaced it', reason: 'conflict', status: 409 } })
  })

  it('checks a body and a query as loop-engine checks their shapes', () => {
    expect(checkAssertion({ ...ASSERT })).toEqual(ASSERT)
    expect(() => checkAssertion({ ...ASSERT, evidence_text: 'x', evidence_sha256: SHA })).toThrow()
    expect(checkFactsQuery(new URLSearchParams('predicate=status&trust_grade=sourced'))).toBe('?predicate=status&trust_grade=sourced')
  })

  it('the page reads the live ontology and shows Assert Fact to an admin only; off, the bundled copy and no button', async () => {
    reply = () => ({ status: 200, body: BUNDLED_ONTOLOGY })
    expect(await loadFactsControl(() => ADMIN)).toMatchObject({ state: 'on', canAssert: true, ontologySource: 'live' })
    expect(await loadFactsControl(() => VIEWER)).toMatchObject({ state: 'on', canAssert: false, ontologySource: 'live' })
    expect(await loadFactsControl(() => undefined)).toMatchObject({ state: 'signed_out', canAssert: false, ontologySource: 'bundled' })
    reply = () => ({ status: 503, body: { error: 'down' } })
    expect(await loadFactsControl(() => ADMIN)).toMatchObject({ ontologySource: 'bundled', note: 'loop-engine or its workbench store is unavailable' })
    reply = () => ({ status: 200, body: BUNDLED_ONTOLOGY })
    jar.value = ADMIN
    const on = renderToStaticMarkup(await FactsPage({ searchParams: Promise.resolve({ view: 'ontology', assert: '1' }) }))
    expect(on).toContain('Assert Fact')
    expect(on).toContain('Assert a fact')
    expect(on).toContain('live from loop-engine')
    setEnv(false); seen = []
    const off = renderToStaticMarkup(await FactsPage({ searchParams: Promise.resolve({ view: 'ontology' }) }))
    expect(off).not.toContain('Assert Fact')
    expect(off).toContain('bundled copy')
    expect(seen).toEqual([])
  })
})

describe('spec 0041: /facts', () => {
  const cockpit = (facts: Fact[], extra: Record<string, unknown> = {}) => renderToStaticMarkup(createElement(FactsCockpit, { facts, view: 'graph', explicit: true, query: {}, disclosure: deriveFactsDisclosure(null, facts), ...extra }))

  it('the ontology view shows every kind, predicate with its single-valued badge, grade and rule', () => {
    const html = cockpit([], { view: 'ontology' })
    for (const k of BUNDLED_ONTOLOGY.entity_kinds) expect(html).toContain(`<code class="onto-kind">${k.kind}:</code>`)
    for (const p of BUNDLED_ONTOLOGY.predicates) expect(html).toContain(`<code>${p.predicate}</code>`)
    expect(html.match(/sv-badge/g)).toHaveLength(5)
    expect(html).toContain('R7')
    expect(html).toContain('aria-current="page"')
  })

  it('shows a contradictions strip with a Focus for each, and each fact\'s source', () => {
    const html = cockpit(GRAPH, { view: 'table' })
    expect(html).toContain('Contradictions (1)')
    expect(html).toContain('>Focus</button>')
    expect(html).toContain('class="src-badge src-runtime"')
    expect(html).toContain('class="src-badge src-notebook"')
    expect(cockpit(GRAPH.filter((x) => x.fact_id !== 'f08'))).not.toContain('Contradictions (')
  })

  it('a picked entity shows its blast radius, and a path target lights the shortest path on the graph', () => {
    const html = cockpit(GRAPH, { initialFocus: 'host:node-b', initialPathTo: 'agent:builder-core' })
    expect(html).toContain('Blast radius <span class="muted">(4 impacted downstream)</span>')
    expect(html).toContain('Find path to…')
    expect(html).toContain('aria-label="Shortest path, 3 hops"')
    expect(html.match(/fg-edge[^"]* fg-path/g)).toHaveLength(3)
    expect(html).toContain('fg-contra')
  })
})

const ADMIN_DSN = process.env.HUB_FACTS_TEST_DSN ?? ''
describe.skipIf(!ADMIN_DSN)('spec 0041: runtime facts merged from PostgreSQL 16', () => {
  const sfx = randomBytes(4).toString('hex')
  const DB = `kg_test_${sfx}`
  const ROLE = `kg_reader_${sfx}`
  const PASSWORD = `pw-${randomBytes(8).toString('hex')}`
  const admin = new URL(ADMIN_DSN || 'postgresql://localhost/unset')
  const READER_DSN = `postgresql://${ROLE}@${admin.hostname}:${admin.port || '5432'}/${DB}?sslmode=disable`
  const adminOn = async <T>(database: string, fn: (c: pg.Client) => Promise<T>): Promise<T> => {
    const u = new URL(ADMIN_DSN); u.pathname = '/' + database
    const c = new pg.Client({ connectionString: u.toString() })
    await c.connect()
    try { return await fn(c) } finally { await c.end() }
  }
  const Q = (over: Partial<FactQuery> = {}): FactQuery => ({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: LIMIT_DEFAULT, ...over })
  // loop-engine's loop.runtime_facts, the columns the reader reads (this app reads no other service's file).
  const RUNTIME_SQL = `CREATE SCHEMA loop; CREATE TABLE loop.runtime_facts (fact_id TEXT PRIMARY KEY, subject TEXT NOT NULL, predicate TEXT NOT NULL,
    object TEXT NOT NULL, trust_grade TEXT NOT NULL, evidence_kind TEXT NOT NULL, evidence_ref TEXT NOT NULL, evidence_sha256 TEXT NOT NULL,
    valid_from TIMESTAMPTZ NOT NULL, valid_to TIMESTAMPTZ, supersedes_fact_id TEXT, source_run_id TEXT, actor TEXT NOT NULL, recorded_at TIMESTAMPTZ NOT NULL)`
  const ROWS = [
    ['rf-00000001', 'run:a', 'status', 'degraded', 'measured_live', 'probe', 'probe:kubectl', SHA, '2026-12-01T00:00:00Z', null, null, null, 'web:owner', '2026-12-01T00:00:00Z'],
    ['rf-00000002', 'svc:hub-mcp', 'depends_on', 'run:a', 'sourced', 'doc', 'doc:arch', SHA, '2026-12-01T00:00:00Z', null, null, null, 'agent-rex', '2026-12-01T00:00:00Z'],
    ['rf-00000003', 'svc:hub-mcp', 'version', '0.2.0', 'sourced', 'doc', 'doc:x', SHA, '2026-12-02T00:00:00Z', null, null, null, 'api', '2026-12-02T00:00:00Z'],
    ['rf-00000004', 'svc:hub-mcp', 'version', '0.3.0', 'sourced', 'doc', 'doc:x', SHA, '2026-12-03T00:00:00Z', null, 'rf-00000003', null, 'api', '2026-12-03T00:00:00Z'],
  ]
  let pgpass = ''

  beforeAll(async () => {
    await adminOn('postgres', async (c) => {
      await c.query(`CREATE DATABASE ${DB} TEMPLATE template0 ENCODING 'UTF8'`)
      await c.query(`CREATE ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`)
      await c.query(`ALTER ROLE ${ROLE} SET default_transaction_read_only = on`)
      await c.query(`GRANT CONNECT ON DATABASE ${DB} TO ${ROLE}`)
    })
    await adminOn(DB, async (c) => {
      // The fact graph's three tables without their references, so the fixture's rows (a superseding fact after the one it
      // supersedes, a fact whose evidence row is missing) load in order, as facts-pg.test.ts loads them.
      await c.query(`CREATE TABLE entities (entity_id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE evidence (evidence_id TEXT PRIMARY KEY, source_kind TEXT NOT NULL, source_ref TEXT NOT NULL, content_sha256 TEXT, observed_at TEXT NOT NULL, notes TEXT);
        CREATE TABLE facts (fact_id TEXT PRIMARY KEY, subject_id TEXT NOT NULL, predicate TEXT NOT NULL, object_value TEXT NOT NULL, trust_grade TEXT NOT NULL,
          evidence_id TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, recorded_at TEXT NOT NULL, superseded_at TEXT, superseded_by TEXT)`)
      await c.query(ENTITIES_SQL)
      for (const e of [EV1, EV2]) await c.query('INSERT INTO evidence VALUES ($1, $2, $3, $4, $5, $6)', Object.values(e))
      for (const r of FACTS) await c.query('INSERT INTO facts VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)', r)
      await c.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}; GRANT SELECT ON entities, evidence, facts TO ${ROLE}`)
      await c.query(RUNTIME_SQL)
      for (const r of ROWS) await c.query('INSERT INTO loop.runtime_facts VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)', r)
    })
    pgpass = path.join(dir, 'pgpass')
    writeFileSync(pgpass, `*:*:${DB}:${ROLE}:${PASSWORD}\n`, { mode: 0o600 })
  }, 60_000)
  afterAll(async () => {
    await adminOn('postgres', async (c) => { await c.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`); await c.query(`DROP ROLE IF EXISTS ${ROLE}`) })
  }, 60_000)
  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.PGPASSFILE = pgpass; process.env.HUB_FACTS_DSN = READER_DSN; delete process.env.HUB_FACTS_DB })

  it('server: without a grant on loop.runtime_facts, the notebook\'s facts alone, as before', async () => {
    const a = await query(Q({ limit: 200 }))
    if (!a.available) throw new Error('unavailable')
    expect(a.facts.every((x) => x.source === 'notebook')).toBe(true)
    const s = await stats()
    expect(s.available && s.runtime).toBeUndefined()
  })

  it('server: with it, both sources merged in the readers\' order, filtered alike, each labelled, and the counts summed', async () => {
    await adminOn(DB, (c) => c.query(`GRANT USAGE ON SCHEMA loop TO ${ROLE}; GRANT SELECT ON loop.runtime_facts TO ${ROLE}`))
    const a = await query(Q({ limit: 200 }))
    if (!a.available) throw new Error('unavailable')
    const runtime = a.facts.filter((x) => x.source === 'runtime')
    expect(runtime.map((x) => x.fact_id).sort()).toEqual(['rf-00000001', 'rf-00000002', 'rf-00000004'])  // rf-3 was superseded by now
    const rf1 = runtime.find((x) => x.fact_id === 'rf-00000001')!
    expect(rf1).toMatchObject({ subject_id: 'run:a', object_value: 'degraded', valid_from: '2026-12-01T00:00:00Z', evidence: { source_kind: 'probe', content_sha256: SHA, notes: 'runtime fact asserted by web:owner' } })
    expect(a.facts.map((x) => x.trust_grade)).toEqual([...a.facts.map((x) => x.trust_grade)].sort((p, q) => ['measured_live', 'sourced', 'inferred', 'not_tested'].indexOf(p) - ['measured_live', 'sourced', 'inferred', 'not_tested'].indexOf(q)))
    expect(contradictions(a.facts).map((c) => [c.subject, c.objects])).toEqual([['run:a', ['degraded', 'new']]])
    const old = await query(Q({ subject: 'svc:hub-mcp', predicate: 'version', recorded_at: '2026-12-02T12:00:00Z' }))
    expect(old.available && old.facts.map((x) => [x.fact_id, x.superseded_at, x.superseded_by])).toEqual([['rf-00000003', '2026-12-03T00:00:00Z', 'rf-00000004']])
    const cut = await query(Q({ limit: 2 }))
    expect(cut.available && cut.truncated).toBe(true)
    const s = await stats()
    if (!s.available) throw new Error('unavailable')
    expect(s.runtime).toEqual({ facts: 4, active_facts: 3, superseded_facts: 1 })
    expect([s.facts, s.entities, s.by_trust.sourced]).toEqual([10, 3, 4])
  })
})
