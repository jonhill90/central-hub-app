import { describe, expect, it } from 'vitest'
import { BASE, validator } from './schema'

describe('GET /api/v1/runs and /api/v1/runs/{runId} (spec 0022)', () => {
  it('answer 200 with a state valid against the schema (runs, or available false and why)', async () => {
    for (const path of ['/api/v1/runs', '/api/v1/runs?status=DELIVERED&limit=5']) {
      const res = await fetch(BASE + path)
      expect(res.status, path).toBe(200)
      const r = validator('RunsState')(await res.json())
      expect(r.errors, path).toEqual([])
    }
    // A run that is not there: available false while there is nothing to read, else 404.
    const res = await fetch(BASE + '/api/v1/runs/contract-no-such-run')
    expect([200, 404]).toContain(res.status)
    const r = validator(res.status === 200 ? 'RunDetailState' : 'Error')(await res.json())
    expect(r.errors).toEqual([])
  })
  it('answers 400 with an error for a parameter or runId that is not allowed', async () => {
    for (const path of ['/api/v1/runs?limit=0', '/api/v1/runs?limit=201', '/api/v1/runs?status=done', '/api/v1/runs?nope=1', '/api/v1/runs?status=FAILED&status=ABORTED', '/api/v1/runs?status=',
      '/api/v1/runs/-starts-with-hyphen', '/api/v1/runs/' + 'a'.repeat(129), '/api/v1/runs/a%20b', "/api/v1/runs/x'%20OR%201=1", '/api/v1/runs/run-1?x=1']) {
      const res = await fetch(BASE + path)
      expect(res.status, path).toBe(400)
      expect(validator('Error')(await res.json()).ok, path).toBe(true)
    }
  })
  it('takes no other method: 405 (POST /api/v1/runs is spec 0025\'s, in loop-control.test.ts)', async () => {
    expect((await fetch(BASE + '/api/v1/runs', { method: 'PUT' })).status).toBe(405)
    expect((await fetch(BASE + '/api/v1/runs/run-1', { method: 'DELETE' })).status).toBe(405)
    expect((await fetch(BASE + '/api/v1/runs/run-1', { method: 'POST' })).status).toBe(405)
  })
})
