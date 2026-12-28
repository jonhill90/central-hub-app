import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as listRoute } from '@/app/api/v1/runs/route'
import { GET as runRoute } from '@/app/api/v1/runs/[runId]/route'
import { RunsError, httpHub, localHub, parseRunQuery } from '@/lib/hub'
import { decide } from '@/lib/auth/guard'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { DSN, mockLoop, sent } from './runs-fixture'

const list = (qs = '') => listRoute(new Request('http://hub.test/api/v1/runs' + qs))
const one = (id: string, qs = '') => runRoute(new Request(`http://hub.test/api/v1/runs/${id}${qs}`), { params: Promise.resolve({ runId: id }) })
// The http client talks to the route handlers through a stub fetch, so no server is needed.
const http = httpHub('http://hub.test', (async (url: string) => {
  const m = /\/api\/v1\/runs\/([^?]+)$/.exec(url)
  return m ? one(decodeURIComponent(m[1])) : listRoute(new Request(url))
}) as unknown as typeof fetch)
const LEAKS = ['q7', 'dbhost', '5999', 'dbname', 'secret-text']

describe('/api/v1/runs routes (spec 0022)', () => {
  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.HUB_FACTS_DSN = DSN; mockLoop() })
  afterEach(() => { delete process.env.HUB_ALLOW_OPEN_DATA; delete process.env.HUB_FACTS_DSN; vi.restoreAllMocks() })

  it('without a session, sign-in answers 401 on both paths, as on /api/v1/facts', () => {
    const key = deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: 's3cret' }, 'session')
    const now = Date.UTC(2026, 11, 3)
    for (const path of ['/api/v1/runs', '/api/v1/runs/r-delivered', '/api/v1/facts']) {
      expect(decide({ mode: 'oidc' }, key, path, '', undefined, now), path).toEqual({ action: 'deny', status: 401, message: 'sign in first' })
      expect(decide({ mode: 'oidc' }, key, path, '', seal({ sub: 's', name: 'n', username: 'n', groups: [], exp: now + 60_000 }, deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: 'other' }, 'session')), now), path).toMatchObject({ status: 401 })
      expect(decide({ mode: 'oidc' }, key, path, '', seal({ sub: 's', name: 'n', username: 'n', groups: [], exp: now + 60_000 }, key), now), path).toEqual({ action: 'allow' })
    }
    expect(decide({ mode: 'oidc' }, key, '/runs', '?status=FAILED', undefined, now)).toEqual({ action: 'login', next: '/runs?status=FAILED' })
  })

  it('answers 400 with only an error for a bad parameter or runId, even while the view is closed', async () => {
    delete process.env.HUB_ALLOW_OPEN_DATA
    for (const qs of ['?limit=0', '?limit=201', '?status=done', '?nope=1', '?status=FAILED&status=ABORTED', '?status=']) {
      const res = await list(qs)
      expect(res.status, qs).toBe(400)
      expect(Object.keys(await res.json())).toEqual(['error'])
    }
    for (const [id, qs] of [['-x', ''], ['a b', ''], ["x' OR '1'='1", ''], ['a'.repeat(129), ''], ['r-delivered', '?x=1']]) {
      const res = await one(id, qs)
      expect(res.status, id).toBe(400)
      expect(Object.keys(await res.json())).toEqual(['error'])
    }
    expect(sent).toEqual([])
  })

  it('answers 200 with the runs or the run, 404 for no such run, and available false and why', async () => {
    const res = await list('?status=DELIVERED&limit=5')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ available: true, filters: { status: 'DELIVERED' }, limit: 5, count: 1, truncated: false, runs: [{ run_id: 'r-delivered', total_tokens_in: 2000 }] })
    const run = await one('r-delivered')
    expect(run.status).toBe(200)
    expect(await run.json()).toMatchObject({ available: true, run: { run_id: 'r-delivered' }, steps_total: 3, events_total: 3 })
    const missing = await one('no-such-run')
    expect([missing.status, await missing.json()]).toEqual([404, { error: 'no run has this runId' }])
    // Unmigrated: 200, never 500.
    vi.restoreAllMocks()
    mockLoop(Object.assign(new Error('relation "loop.runs" does not exist'), { code: '42P01' }))
    for (const r of [await list(), await one('r-delivered')]) {
      expect(r.status).toBe(200)
      expect(await r.json()).toEqual({ available: false, reason: 'loop_schema_unavailable', detail: 'schema loop or one of its tables does not exist (42P01)' })
    }
    delete process.env.HUB_FACTS_DSN
    expect(await (await list()).json()).toEqual({ available: false, reason: 'loop_schema_unavailable', detail: 'HUB_FACTS_DSN is not set' })
  })

  it('answers 500 for a database that cannot be read, naming no part of the DSN', async () => {
    vi.restoreAllMocks()
    mockLoop(Object.assign(new Error('no route to dbhost-q7:5999 dbname-q7 secret-text'), { code: 'EHOSTUNREACH' }))
    for (const r of [await list(), await one('r-delivered')]) {
      expect(r.status).toBe(500)
      const text = await r.text()
      expect(JSON.parse(text)).toEqual({ error: 'the loop runs database could not be read (EHOSTUNREACH)' })
      for (const part of LEAKS) expect(text).not.toContain(part)
    }
  })

  it('the http client returns what the local reader returns, and throws the same refusals', async () => {
    const q = parseRunQuery(new URLSearchParams('status=DELIVERED'))
    expect(await http.runs.list(q)).toEqual(await localHub.runs.list(q))
    expect(await http.runs.get('r-delivered')).toEqual(await localHub.runs.get('r-delivered'))
    await expect(http.runs.list({ ...q, limit: 0 })).rejects.toBeInstanceOf(RunsError)
    await expect(http.runs.get('no-such-run')).rejects.toMatchObject({ status: 404 })
  })
})
