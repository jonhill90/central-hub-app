import { describe, expect, it } from 'vitest'
import { BASE, validator } from './schema'

describe('GET /api/v1/facts and /api/v1/facts/stats (spec 0014)', () => {
  it('answer 200 with a state valid against the schema (facts, or available false and why)', async () => {
    for (const [path, schema] of [['/api/v1/facts', 'FactsState'], ['/api/v1/facts?limit=5&min_trust=sourced&valid_at=2026-12-01T00%3A00%3A00Z', 'FactsState'], ['/api/v1/facts/stats', 'FactStatsState']]) {
      const res = await fetch(BASE + path)
      expect(res.status, path).toBe(200)
      const r = validator(schema)(await res.json())
      expect(r.errors, path).toEqual([])
      expect(r.ok).toBe(true)
    }
  })
  it('answers 400 with an error for a parameter that is not allowed', async () => {
    for (const qs of ['limit=0', 'limit=201', 'min_trust=great', 'valid_at=2026-12-01', 'nope=1', 'subject=a&subject=b', 'subject=']) {
      const res = await fetch(BASE + '/api/v1/facts?' + qs)
      expect(res.status, qs).toBe(400)
      expect(validator('Error')(await res.json()).ok, qs).toBe(true)
    }
  })
  it('is read-only: other methods answer 405', async () => {
    expect((await fetch(BASE + '/api/v1/facts', { method: 'POST' })).status).toBe(405)
    expect((await fetch(BASE + '/api/v1/facts/stats', { method: 'DELETE' })).status).toBe(405)
  })
})
