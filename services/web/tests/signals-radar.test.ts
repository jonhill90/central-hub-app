import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import {
  DEFAULT_SIGNAL_CATALOG,
  DEPENDS_ON_MAX,
  DONE_GATE_MAX,
  checkCreateSourceBody,
  checkIngestBody,
  checkPublicFeedUrl,
  checkSignalDependsOn,
  checkSignalDoneGate,
  checkSignalId,
  checkSignalTriageBody,
  checkSignalsQuery,
  checkSourceId,
  checkUpdateSourceBody,
  loadSignalsView,
  safeSignalHref,
  signalOut,
  type SignalItem,
  type SignalSource,
  type SignalsListResult,
  type SignalSourcesListResult,
  type SignalsView,
} from '@/lib/signals-control'
import { DEFAULT_NAV_ITEMS, HUB_ICON_NAMES, findMostSpecificNavItem } from '@/lib/hub-workspace-doc'
import { HUB_ICONS } from '@/components/studio/hub-icons'
import { SIDEBAR_ICONS } from '@/components/CleanSidebarNav'
import { SignalsRadar } from '@/components/SignalsRadar'
import { GET as listSignalsRoute } from '@/app/api/v1/workbench/signals/route'
import { GET as getSignalRoute, PATCH as patchSignalRoute } from '@/app/api/v1/workbench/signals/[id]/route'
import { GET as listSourcesRoute, POST as createSourceRoute } from '@/app/api/v1/workbench/signals/sources/route'
import { PATCH as patchSourceRoute, DELETE as deleteSourceRoute } from '@/app/api/v1/workbench/signals/sources/[id]/route'
import { POST as ingestSignalsRoute } from '@/app/api/v1/workbench/signals/ingest/route'

const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined),
  }),
}))
const { default: SignalsPage } = await import('@/app/signals/page')

const SECRET = 'oidc-signals-radar-test-secret'
const TOKEN = 'loop-engine-signals-token-0123456789'
const SITE = 'https://hub.example.com'
const RAW_KEY = 'sk-ant-api03-' + 'Kp8'.repeat(20)
const PRIVATE_A = ['10', '1', '2', '3'].join('.')
const PRIVATE_C = ['192', '168', '1', '9'].join('.')
const CGNAT_IP = ['100', '64', '1', '2'].join('.')

const dir = mkdtempSync(path.join(tmpdir(), 'hub-signals-'))
writeFileSync(path.join(dir, 'token'), TOKEN)
writeFileSync(path.join(dir, 'client-secret'), SECRET)

const makeSession = (groups: string[], name = 'operator') =>
  seal(
    { sub: 'u-sig-1', name, username: name, groups, exp: Math.floor(Date.now() / 1000) + 600 },
    deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'),
  )
const ADMIN = makeSession(['lab-admins'])
const VIEWER = makeSession(['lab-viewers'])

const readAll = (req: IncomingMessage) =>
  new Promise<string>((ok) => {
    let d = ''
    req.on('data', (c) => (d += c))
    req.on('end', () => ok(d))
  })

type Seen = { method: string; url: string; auth?: string; actor?: string; body: unknown }
let server: Server
let BASE = ''
let seen: Seen[] = []
let reply: (s: Seen) => { status: number; body: unknown } = () => ({ status: 200, body: {} })

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readAll(req)
    const entry: Seen = {
      method: req.method ?? '',
      url: req.url ?? '',
      auth: req.headers.authorization,
      actor: req.headers['x-central-hub-actor'] as string | undefined,
      body: raw ? JSON.parse(raw) : null,
    }
    seen.push(entry)
    const r = reply(entry)
    res.writeHead(r.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(r.body))
  })
  BASE = await new Promise<string>((ok) =>
    server.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)),
  )
})

afterAll(() => {
  server.closeAllConnections()
  server.close()
})

const ENV_KEYS = [
  'HUB_AUTH',
  'HUB_OIDC_ISSUER',
  'HUB_OIDC_CLIENT_SECRET_FILE',
  'HUB_PUBLIC_URLS',
  'LOOP_ENGINE_API_URL',
  'LOOP_ENGINE_API_TOKEN_FILE',
  'LOOP_ENGINE_ADMIN_GROUPS',
]

function setEnv(on = true) {
  Object.assign(process.env, {
    HUB_AUTH: 'oidc',
    HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab',
    HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'),
    HUB_PUBLIC_URLS: SITE,
  })
  if (on) {
    Object.assign(process.env, {
      LOOP_ENGINE_API_URL: BASE,
      LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token'),
    })
  } else {
    delete process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_TOKEN_FILE
  }
}

beforeEach(() => {
  seen = []
  reply = () => ({ status: 200, body: {} })
  jar.value = undefined
})

afterEach(() => {
  for (const k of ENV_KEYS) delete process.env[k]
})

function buildReq(
  method: string,
  urlPath: string,
  body?: unknown,
  cookie: string | null = ADMIN,
  headerOverrides: Record<string, string | null> = {},
): Request {
  const h: Record<string, string> = {
    origin: SITE,
    'sec-fetch-site': 'same-origin',
    'x-central-hub-action': '1',
    host: 'hub.example.com',
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
  }
  if (cookie) h.cookie = `hub_session=${cookie}`
  for (const [k, v] of Object.entries(headerOverrides)) {
    if (v === null) delete h[k]
    else h[k] = v
  }
  return new Request(`${SITE}${urlPath}`, {
    method,
    headers: h,
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  })
}

const SAMPLE_SIGNAL: SignalItem = {
  signal_id: 'sig-0123456789abcdef01234567',
  source_id: 'arxiv-cs-ai',
  title: 'Efficient Dense Retrieval with Small Encoders',
  url: 'https://arxiv.org/abs/2612.01234',
  published_at: '2026-12-10T12:00:00Z',
  summary: 'Evaluates compact bi-encoders for hybrid BM25 and dense vector RAG pipelines.',
  authors: ['A. Researcher', 'B. Engineer'],
  category: 'ai-research',
  topics: ['retrieval_rag', 'quantization_inference'],
  entities: [
    { text: 'ModernBERT', label: 'model', score: 0.94 },
    { text: 'GLiNER', label: 'framework', score: 0.89 },
  ],
  relevance_score: 0.91,
  status: 'new',
  created_at: '2026-12-10T12:05:00.000000Z',
}

const SAMPLE_SOURCE: SignalSource = {
  source_id: 'arxiv-cs-ai',
  name: 'arXiv cs.AI (Artificial Intelligence)',
  kind: 'arxiv',
  url: 'https://export.arxiv.org/api/query?search_query=cat:cs.AI',
  category: 'ai-research',
  enabled: true,
  etag: '"etag-1"',
  last_fetched_at: '2026-12-10T12:05:00Z',
}

const SAMPLE_LIST: SignalsListResult = {
  signals: [SAMPLE_SIGNAL],
  count: 1,
  total: 1,
  limit: 50,
  filters: { category: null, status: null, q: null, source_id: null },
  counts_by_status: { new: 1, saved: 0, dismissed: 0, promoted: 0 },
  source_summary: {
    total_sources: 1,
    enabled_sources: 1,
    fetched_sources: 1,
    categories: ['ai-research'],
    by_source: [
      {
        source_id: 'arxiv-cs-ai',
        name: 'arXiv cs.AI (Artificial Intelligence)',
        kind: 'arxiv',
        category: 'ai-research',
        enabled: true,
        last_fetched_at: '2026-12-10T12:05:00Z',
        signal_count: 1,
      },
    ],
  },
}

const SAMPLE_SOURCES_LIST: SignalSourcesListResult = {
  sources: [SAMPLE_SOURCE],
  count: 1,
  enabled_count: 1,
}

describe('safeSignalHref URL sanitizer', () => {
  it('permits clean https:// and http:// URLs and rejects javascript:, data:, credentials, and control chars', () => {
    expect(safeSignalHref('https://arxiv.org/abs/2612.01234')).toBe('https://arxiv.org/abs/2612.01234')
    expect(safeSignalHref('http://example.org/post/1')).toBe('http://example.org/post/1')
    expect(safeSignalHref('javascript:alert(1)')).toBeNull()
    expect(safeSignalHref('JAVASCRIPT:alert(document.cookie)')).toBeNull()
    expect(safeSignalHref('data:text/html,<script>alert(1)</script>')).toBeNull()
    expect(safeSignalHref('vbscript:msgbox(1)')).toBeNull()
    expect(safeSignalHref('file:///etc/passwd')).toBeNull()
    expect(safeSignalHref('https://user:pass@example.org/feed.xml')).toBeNull()
    expect(safeSignalHref('https://example.org/bad\nline')).toBeNull()
    expect(safeSignalHref('')).toBeNull()
    expect(safeSignalHref(null)).toBeNull()
  })
})

describe('signals-control input validators', () => {
  it('validates query parameters, signalId, sourceId, public HTTPS feed URLs, and mutation bodies strictly', () => {
    expect(checkSignalsQuery('')).toBe('')
    expect(checkSignalsQuery('?category=all&status=all&source_id=all')).toBe('')
    expect(checkSignalsQuery('?category=ai-research&status=triaged&q=ModernBERT&source_id=arxiv-cs-ai&limit=25')).toBe(
      '?category=ai-research&status=saved&source_id=arxiv-cs-ai&q=ModernBERT&limit=25',
    )
    expect(() => checkSignalsQuery('?unknown=1')).toThrow()
    expect(() => checkSignalsQuery('?limit=10&limit=20')).toThrow()
    expect(() => checkSignalsQuery('?limit=0')).toThrow()
    expect(() => checkSignalsQuery('?limit=201')).toThrow()
    expect(() => checkSignalsQuery('?status=invalid')).toThrow()
    expect(() => checkSignalsQuery('?category=BAD/CAT')).toThrow()

    expect(checkSignalId('sig-0123456789abcdef01234567')).toBe('sig-0123456789abcdef01234567')
    expect(() => checkSignalId('a')).toThrow()
    expect(() => checkSignalId('../etc')).toThrow()

    expect(checkSourceId('arxiv-cs-ai')).toBe('arxiv-cs-ai')
    expect(() => checkSourceId('-bad')).toThrow()

    expect(checkPublicFeedUrl('https://export.arxiv.org/api/query?search_query=cat:cs.AI')).toContain('https://')
    expect(() => checkPublicFeedUrl('http://export.arxiv.org/rss')).toThrow()
    expect(() => checkPublicFeedUrl('https://localhost/feed.xml')).toThrow()
    expect(() => checkPublicFeedUrl('https://127.0.0.1/feed.xml')).toThrow()
    expect(() => checkPublicFeedUrl(`https://${PRIVATE_A}/feed.xml`)).toThrow()
    expect(() => checkPublicFeedUrl(`https://${PRIVATE_C}/feed.xml`)).toThrow()
    expect(() => checkPublicFeedUrl(`https://${CGNAT_IP}/feed.xml`)).toThrow()
    expect(() => checkPublicFeedUrl('https://[::1]/feed.xml')).toThrow()
    expect(() => checkPublicFeedUrl('https://nas.local/feed.xml')).toThrow()
    expect(() => checkPublicFeedUrl('https://singlelabel/feed.xml')).toThrow()
    expect(() => checkPublicFeedUrl('https://user:secret@example.org/feed.xml')).toThrow()

    expect(checkSignalTriageBody({ status: 'triaged' })).toEqual({ status: 'saved' })
    expect(checkSignalTriageBody({ status: 'promoted', index_rag: true })).toEqual({ status: 'promoted', index_rag: true })
    expect(
      checkSignalTriageBody(
        { depends_on: ['sig-root-01', 'sig-root-01'], done_gate: '  All checks pass <= 5s.  ' },
        'sig-child-02',
      ),
    ).toEqual({
      depends_on: ['sig-root-01'],
      done_gate: 'All checks pass <= 5s.',
    })
    expect(() => checkSignalTriageBody({ depends_on: ['sig-child-02'] }, 'sig-child-02')).toThrow()
    expect(() => checkSignalTriageBody({ depends_on: ['BAD ID'] }, 'sig-child-02')).toThrow()
    expect(() => checkSignalDependsOn(['ghp_' + 'a'.repeat(30)])).toThrow()
    expect(() =>
      checkSignalDependsOn(Array.from({ length: DEPENDS_ON_MAX + 1 }, (_, i) => `sig-dep-${i}`)),
    ).toThrow()
    expect(() => checkSignalDoneGate('a'.repeat(DONE_GATE_MAX + 1))).toThrow()
    expect(() => checkSignalDoneGate(`secret ${RAW_KEY}`)).toThrow()
    expect(() => checkSignalTriageBody({ index_rag: true })).toThrow()
    expect(() => checkSignalTriageBody({ status: 'unknown' })).toThrow()
    expect(() => checkSignalTriageBody({ status: 'saved', extra: 1 })).toThrow()

    // signalOut defaults omitted depends_on/done_gate cleanly and rejects malformed or self-looping upstream fields
    expect(signalOut(SAMPLE_SIGNAL)).toMatchObject({ depends_on: [], done_gate: '' })
    expect(
      signalOut({ ...SAMPLE_SIGNAL, depends_on: ['sig-upstream-01'], done_gate: 'Tests green.' }),
    ).toMatchObject({
      depends_on: ['sig-upstream-01'],
      done_gate: 'Tests green.',
    })
    expect(signalOut({ ...SAMPLE_SIGNAL, depends_on: [SAMPLE_SIGNAL.signal_id] })).toBeNull()
    expect(signalOut({ ...SAMPLE_SIGNAL, depends_on: ['ghp_' + 'a'.repeat(30)] })).toBeNull()
    expect(signalOut({ ...SAMPLE_SIGNAL, done_gate: 'x'.repeat(DONE_GATE_MAX + 1) })).toBeNull()
    expect(signalOut({ ...SAMPLE_SIGNAL, done_gate: `leaked ${RAW_KEY}` })).toBeNull()

    expect(
      checkCreateSourceBody({
        source_id: 'sec-feed',
        name: 'Security Feed',
        kind: 'rss',
        url: 'https://example.org/security.xml',
        category: 'security',
      }),
    ).toMatchObject({ source_id: 'sec-feed', kind: 'rss', category: 'security' })
    expect(() => checkUpdateSourceBody({})).toThrow()
    expect(checkIngestBody({ source_id: 'arxiv-cs-ai', max_items: 10, index_rag: true })).toEqual({
      source_id: 'arxiv-cs-ai',
      max_items: 10,
      index_rag: true,
    })
    expect(
      checkIngestBody({
        items: [
          {
            signal_id: 'sig-item-01',
            title: 'Persist DAG',
            url: 'https://example.org/dag-1',
            depends_on: ['sig-root-01'],
            done_gate: 'CI green.',
          },
        ],
      }),
    ).toMatchObject({
      items: [
        {
          signal_id: 'sig-item-01',
          depends_on: ['sig-root-01'],
          done_gate: 'CI green.',
        },
      ],
    })
    expect(() =>
      checkIngestBody({
        items: [
          {
            signal_id: 'sig-self-01',
            title: 'Self loop',
            url: 'https://example.org/self',
            depends_on: ['sig-self-01'],
          },
        ],
      }),
    ).toThrow()
    expect(() => checkIngestBody({})).toThrow()
    expect(() => checkIngestBody({ source_id: 'arxiv-cs-ai', category: 'security' })).toThrow()
  })
})

describe('Next.js /api/v1/workbench/signals* proxy routes', () => {
  it('returns 503 loop_control_not_configured with Cache-Control: no-store and makes zero outbound calls when LOOP_ENGINE_API_URL is unset', async () => {
    setEnv(false)
    const res = await listSignalsRoute(buildReq('GET', '/api/v1/workbench/signals', undefined, null, { 'x-central-hub-action': null }))
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toMatchObject({ reason: 'loop_control_not_configured' })
    expect(seen).toHaveLength(0)
  })

  it('enforces CSRF header + same-origin on mutations (403) and admin session on both reads and mutations (401 / 403)', async () => {
    setEnv(true)

    // Mutation missing X-Central-Hub-Action -> 403
    const noHeader = await patchSignalRoute(
      buildReq('PATCH', '/api/v1/workbench/signals/sig-1234', { status: 'promoted' }, ADMIN, { 'x-central-hub-action': null }),
      { params: Promise.resolve({ id: 'sig-1234' }) },
    )
    expect(noHeader.status).toBe(403)
    expect((await noHeader.json()).reason).toBe('forbidden_cross_origin')

    // Mutation with cross-site Origin -> 403
    const crossOrigin = await ingestSignalsRoute(
      buildReq('POST', '/api/v1/workbench/signals/ingest', { source_id: 'arxiv-cs-ai' }, ADMIN, {
        origin: 'https://evil.example.net',
      }),
    )
    expect(crossOrigin.status).toBe(403)
    expect((await crossOrigin.json()).reason).toBe('forbidden_cross_origin')

    // Unauthenticated GET -> 401
    const unauthRead = await listSignalsRoute(
      buildReq('GET', '/api/v1/workbench/signals', undefined, null, { 'x-central-hub-action': null }),
    )
    expect(unauthRead.status).toBe(401)
    expect((await unauthRead.json()).reason).toBe('sign_in_required')

    // Non-admin viewer GET -> 403
    const viewerRead = await listSignalsRoute(
      buildReq('GET', '/api/v1/workbench/signals', undefined, VIEWER, { 'x-central-hub-action': null }),
    )
    expect(viewerRead.status).toBe(403)
    expect((await viewerRead.json()).reason).toBe('forbidden_admin_required')

    // Non-admin viewer mutation -> 403
    const viewerWrite = await createSourceRoute(
      buildReq(
        'POST',
        '/api/v1/workbench/signals/sources',
        {
          source_id: 'custom-rss',
          name: 'Custom RSS',
          kind: 'rss',
          url: 'https://example.org/rss.xml',
          category: 'custom',
        },
        VIEWER,
      ),
    )
    expect(viewerWrite.status).toBe(403)
    expect((await viewerWrite.json()).reason).toBe('forbidden_admin_required')
    expect(seen).toHaveLength(0)
  })

  it('proxies all 5 signals routes end-to-end, sets Cache-Control: no-store, forwards X-Central-Hub-Actor, and blocks leaked credentials', async () => {
    setEnv(true)
    reply = (s) => {
      if (s.method === 'GET' && s.url.startsWith('/workbench/signals?')) return { status: 200, body: SAMPLE_LIST }
      if (s.method === 'GET' && s.url === '/workbench/signals/sig-0123456789abcdef01234567') {
        return { status: 200, body: { signal: SAMPLE_SIGNAL } }
      }
      if (s.method === 'PATCH' && s.url === '/workbench/signals/sig-0123456789abcdef01234567') {
        return { status: 200, body: { signal: { ...SAMPLE_SIGNAL, status: 'saved' }, rag_indexed: true } }
      }
      if (s.method === 'GET' && s.url === '/workbench/signals/sources') return { status: 200, body: SAMPLE_SOURCES_LIST }
      if (s.method === 'POST' && s.url === '/workbench/signals/sources') {
        return { status: 201, body: { source: SAMPLE_SOURCE } }
      }
      if (s.method === 'PATCH' && s.url === '/workbench/signals/sources/arxiv-cs-ai') {
        return { status: 200, body: { source: { ...SAMPLE_SOURCE, enabled: false } } }
      }
      if (s.method === 'DELETE' && s.url === '/workbench/signals/sources/arxiv-cs-ai') {
        return { status: 200, body: { deleted: true, source_id: 'arxiv-cs-ai' } }
      }
      if (s.method === 'POST' && s.url === '/workbench/signals/ingest') {
        return {
          status: 201,
          body: {
            mode: 'source',
            source_id: 'arxiv-cs-ai',
            not_modified: false,
            fetched: 1,
            ingested: 1,
            duplicates: 0,
            total_processed: 1,
            rag_indexed: 1,
            triage_enabled: true,
            signals: [SAMPLE_SIGNAL],
          },
        }
      }
      return { status: 404, body: { error: 'not found' } }
    }

    const rList = await listSignalsRoute(
      buildReq('GET', '/api/v1/workbench/signals?status=triaged&limit=10', undefined, ADMIN, { 'x-central-hub-action': null }),
    )
    expect(rList.status).toBe(200)
    expect(rList.headers.get('cache-control')).toBe('no-store')
    expect((await rList.json()).result.count).toBe(1)
    expect(seen[0]).toMatchObject({ method: 'GET', url: '/workbench/signals?status=saved&limit=10', auth: `Bearer ${TOKEN}` })

    const rGet = await getSignalRoute(
      buildReq('GET', '/api/v1/workbench/signals/sig-0123456789abcdef01234567', undefined, ADMIN, { 'x-central-hub-action': null }),
      { params: Promise.resolve({ id: 'sig-0123456789abcdef01234567' }) },
    )
    expect(rGet.status).toBe(200)
    expect((await rGet.json()).result.signal.signal_id).toBe(SAMPLE_SIGNAL.signal_id)

    const rPatch = await patchSignalRoute(
      buildReq('PATCH', '/api/v1/workbench/signals/sig-0123456789abcdef01234567', { status: 'triaged' }),
      { params: Promise.resolve({ id: 'sig-0123456789abcdef01234567' }) },
    )
    expect(rPatch.status).toBe(200)
    expect((await rPatch.json()).result).toMatchObject({ rag_indexed: true, signal: { status: 'saved' } })
    expect(seen[2]).toMatchObject({ method: 'PATCH', actor: 'web:operator', body: { status: 'saved' } })

    // PATCH with depends_on + done_gate only (no status) proxies cleanly; self-loop is rejected 400 locally
    const prevReply = reply
    reply = () => ({
      status: 200,
      body: {
        signal: {
          ...SAMPLE_SIGNAL,
          depends_on: ['sig-upstream-0001'],
          done_gate: 'Upstream verified and tests pass.',
        },
        rag_indexed: false,
      },
    })
    const rPatchDag = await patchSignalRoute(
      buildReq('PATCH', '/api/v1/workbench/signals/sig-0123456789abcdef01234567', {
        depends_on: ['sig-upstream-0001'],
        done_gate: 'Upstream verified and tests pass.',
      }),
      { params: Promise.resolve({ id: 'sig-0123456789abcdef01234567' }) },
    )
    expect(rPatchDag.status).toBe(200)
    expect((await rPatchDag.json()).result.signal).toMatchObject({
      depends_on: ['sig-upstream-0001'],
      done_gate: 'Upstream verified and tests pass.',
    })
    const rSelfLoop = await patchSignalRoute(
      buildReq('PATCH', '/api/v1/workbench/signals/sig-0123456789abcdef01234567', {
        depends_on: ['sig-0123456789abcdef01234567'],
      }),
      { params: Promise.resolve({ id: 'sig-0123456789abcdef01234567' }) },
    )
    expect(rSelfLoop.status).toBe(400)
    reply = prevReply

    const rSources = await listSourcesRoute(
      buildReq('GET', '/api/v1/workbench/signals/sources', undefined, ADMIN, { 'x-central-hub-action': null }),
    )
    expect(rSources.status).toBe(200)
    expect((await rSources.json()).result.count).toBe(1)

    const rCreate = await createSourceRoute(
      buildReq('POST', '/api/v1/workbench/signals/sources', {
        source_id: 'arxiv-cs-ai',
        name: 'arXiv cs.AI (Artificial Intelligence)',
        kind: 'arxiv',
        url: 'https://export.arxiv.org/api/query?search_query=cat:cs.AI',
        category: 'ai-research',
      }),
    )
    expect(rCreate.status).toBe(201)

    const rPatchSrc = await patchSourceRoute(
      buildReq('PATCH', '/api/v1/workbench/signals/sources/arxiv-cs-ai', { enabled: false }),
      { params: Promise.resolve({ id: 'arxiv-cs-ai' }) },
    )
    expect(rPatchSrc.status).toBe(200)
    expect((await rPatchSrc.json()).result.source.enabled).toBe(false)

    const rIngest = await ingestSignalsRoute(
      buildReq('POST', '/api/v1/workbench/signals/ingest', { source_id: 'arxiv-cs-ai', max_items: 25, index_rag: true }),
    )
    expect(rIngest.status).toBe(201)
    expect((await rIngest.json()).result.ingested).toBe(1)

    const rDelete = await deleteSourceRoute(
      buildReq('DELETE', '/api/v1/workbench/signals/sources/arxiv-cs-ai'),
      { params: Promise.resolve({ id: 'arxiv-cs-ai' }) },
    )
    expect(rDelete.status).toBe(200)
    expect((await rDelete.json()).result).toEqual({ deleted: true, source_id: 'arxiv-cs-ai' })

    // Credential-tainted upstream signal summary is refused whole with 502 loop_api_bad_response
    reply = () => ({
      status: 200,
      body: { signal: { ...SAMPLE_SIGNAL, summary: `leaked ${RAW_KEY}` } },
    })
    const tainted = await getSignalRoute(
      buildReq('GET', '/api/v1/workbench/signals/sig-0123456789abcdef01234567', undefined, ADMIN, { 'x-central-hub-action': null }),
      { params: Promise.resolve({ id: 'sig-0123456789abcdef01234567' }) },
    )
    expect(tainted.status).toBe(502)
    const taintedText = JSON.stringify(await tainted.json())
    expect(taintedText).toContain('loop_api_bad_response')
    expect(taintedText).not.toContain(RAW_KEY)
  })
})

describe('/signals UI, honest degraded states, safe links, and sidebar nav wiring', () => {
  it('registers /signals with Radar icon in DEFAULT_NAV_ITEMS, HUB_ICONS, and CleanSidebarNav, matching longest-prefix highlighting', () => {
    const navItem = DEFAULT_NAV_ITEMS.find((i) => i.id === 'signals')
    expect(navItem).toBeDefined()
    expect(navItem?.href).toBe('/signals')
    expect(navItem?.label).toBe('Signals')  // IA v6 (design spec fnv1a-7e19f85e 1A) label
    expect(navItem?.icon).toBe('radar')
    expect(HUB_ICON_NAMES).toContain('radar')
    expect(HUB_ICONS.radar).toBeDefined()
    expect(SIDEBAR_ICONS.radar).toBeDefined()
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/signals')?.id).toBe('signals')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/signals/sig-123')?.id).toBe('signals')
  })

  it('renders honest degraded banner and 17-feed default catalog summary with zero fabricated signals when offline', async () => {
    setEnv(false)
    expect(DEFAULT_SIGNAL_CATALOG).toHaveLength(17)
    const offView = await loadSignalsView(() => undefined)
    expect(offView.state).toBe('off')

    const pageHtml = renderToStaticMarkup(await SignalsPage({ searchParams: Promise.resolve({}) }))
    expect(pageHtml).toContain('Signals</h1>')
    expect(pageHtml).toContain('data-testid="signals-degraded-banner"')
    expect(pageHtml).toContain('LOOP_ENGINE_API_URL unset')
    expect(pageHtml).toContain('Default Curated FOSS Signal Catalog (17 Feeds)')
    expect(pageHtml).not.toContain('data-testid="signal-card"')
  })

  it('renders live signal cards, relevance score bar, System-1 tags, triage buttons, sources drawer, and blocks unsafe URLs', () => {
    const unsafeSignal: SignalItem = {
      ...SAMPLE_SIGNAL,
      signal_id: 'sig-unsafe-scheme-0001',
      title: 'Unsafe Javascript Link Signal',
      url: 'javascript:alert(1)',
      relevance_score: null,
    }
    const liveView: SignalsView = {
      state: 'on',
      list: { ...SAMPLE_LIST, signals: [SAMPLE_SIGNAL, unsafeSignal], count: 2, total: 2 },
      sources: SAMPLE_SOURCES_LIST,
      note: null,
      canWrite: true,
    }
    const html = renderToStaticMarkup(createElement(SignalsRadar, { initialView: liveView }))
    expect(html).not.toContain('data-testid="signals-degraded-banner"')
    expect(html).toContain('data-testid="signals-view-switcher"')
    expect(html).toContain('Live loop-engine store')
    expect(html).toContain('Efficient Dense Retrieval with Small Encoders')
    expect(html).toContain('href="https://arxiv.org/abs/2612.01234"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('91%')
    expect(html).toContain('retrieval_rag')
    expect(html).toContain('ModernBERT')
    expect(html).toContain('triage-btn-triaged-sig-0123456789abcdef01234567')
    expect(html).toContain('triage-btn-promote-sig-0123456789abcdef01234567')
    expect(html).toContain('triage-btn-dismiss-sig-0123456789abcdef01234567')
    expect(html).not.toContain('data-testid="signals-sources-panel"')

    // Unsafe javascript: URL is rendered as plain unlinked text, never an <a href="javascript:...">
    expect(html).toContain('data-testid="signal-unlinked-title">Unsafe Javascript Link Signal</span>')
    expect(html).not.toContain('href="javascript:')

    // ?view=sources mounts Feed Sources + Add Source CRUD cleanly
    const sourcesHtml = renderToStaticMarkup(createElement(SignalsRadar, { initialView: liveView, initialTab: 'sources' }))
    expect(sourcesHtml).toContain('data-testid="signals-sources-panel"')
    expect(sourcesHtml).toContain('data-testid="ingest-index-rag-checkbox"')
    expect(sourcesHtml).toContain('Ingest Now')
    expect(sourcesHtml).toContain('data-testid="add-source-form"')

    // Verify synchronous in-flight guard and X-Central-Hub-Action header in SignalsRadar.tsx
    const componentCode = readFileSync('src/components/SignalsRadar.tsx', 'utf8')
    expect(componentCode).toContain('inFlightRef')
    expect(componentCode).toContain("'X-Central-Hub-Action'")
    expect(componentCode).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})
