import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GET as factsRoute } from '@/app/api/v1/facts/route'
import { GET as statsRoute } from '@/app/api/v1/facts/stats/route'
import { FactsError, httpHub, localHub, parseFactQuery } from '@/lib/hub'
import { makeGraph, tmp } from './facts-fixture'

const get = (qs = '') => factsRoute(new Request('http://hub.test/api/v1/facts' + qs))
// The http client talks to the route handlers through a stub fetch, so no server is needed.
const http = httpHub('http://hub.test', (async (url: string) => (url.includes('/api/v1/facts/stats') ? statsRoute() : factsRoute(new Request(url)))) as unknown as typeof fetch)

describe('/api/v1/facts routes (spec 0014)', () => {
  beforeEach(() => { process.env.HUB_FACTS_DB = makeGraph(); process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { delete process.env.HUB_FACTS_DB; delete process.env.HUB_ALLOW_OPEN_DATA })

  it('answers 400 with an error for a bad parameter, even while the view is closed', async () => {
    delete process.env.HUB_ALLOW_OPEN_DATA
    for (const qs of ['?limit=0', '?min_trust=great', '?valid_at=2026-11-05', '?nope=1', '?subject=a&subject=b', '?subject=']) {
      const res = await get(qs)
      expect(res.status, qs).toBe(400)
      expect(Object.keys(await res.json())).toEqual(['error'])
    }
  })

  it('answers 200 with the answer, or available false and why', async () => {
    const res = await get('?subject=run%3Aa&limit=5')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ available: true, limit: 5, count: 2, truncated: false, filters: { subject: 'run:a' } })
    expect((await statsRoute()).status).toBe(200)
    delete process.env.HUB_FACTS_DB
    expect(await (await get()).json()).toEqual({ available: false, reason: expect.stringContaining('HUB_FACTS_DB') })
    expect(await (await statsRoute()).json()).toEqual({ available: false, reason: expect.stringContaining('HUB_FACTS_DB') })
  })

  it('answers 500 without the path for a broken graph', async () => {
    const dir = tmp()
    process.env.HUB_FACTS_DB = dir
    for (const res of [await get(), await statsRoute()]) {
      expect(res.status).toBe(500)
      const text = await res.text()
      expect(JSON.parse(text)).toEqual({ error: expect.stringContaining('not a regular file') })
      expect(text).not.toContain(dir)
    }
  })

  it('the http client returns what the local reader returns, and throws the same refusals', async () => {
    const q = parseFactQuery(new URLSearchParams('valid_at=2026-11-20T00:00:00Z&min_trust=inferred'))
    expect(await http.facts.query(q)).toEqual(await localHub.facts.query(q))
    expect(await http.facts.stats()).toEqual(await localHub.facts.stats())
    await expect(http.facts.query({ ...q, limit: 0 })).rejects.toBeInstanceOf(FactsError)
    process.env.HUB_FACTS_DB = tmp()
    await expect(http.facts.stats()).rejects.toThrow('not a regular file')
  })
})
