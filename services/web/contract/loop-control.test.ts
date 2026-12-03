import { describe, expect, it } from 'vitest'
import { BASE, validator } from './schema'

// Spec 0025. The contract server runs with LOOP_ENGINE_API_URL unset, as every deployment does by default: each of the
// four POSTs answers 503 loop_control_not_configured, whatever the caller, origin or body.
const PATHS = ['/api/v1/runs', '/api/v1/runs/run-1/steer', '/api/v1/runs/run-1/approve', '/api/v1/runs/run-1/resume']

describe('POST /api/v1/runs and /api/v1/runs/{runId}/steer, /approve, /resume (spec 0025)', () => {
  it('answer 503 loop_control_not_configured, valid against LoopControlError, while loop control is off', async () => {
    const isError = validator('LoopControlError')
    for (const path of PATHS) {
      const inits: RequestInit[] = [
        { headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' }, body: '{}' },
        { headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{"graph":"g.json"}' },
        { body: 'not json' },
      ]
      for (const init of inits) {
        const res = await fetch(BASE + path, { method: 'POST', ...init })
        expect(res.status, path).toBe(503)
        const body = await res.json()
        expect(isError(body).errors, path).toEqual([])
        expect(body.reason, path).toBe('loop_control_not_configured')
      }
    }
  })
  it('the action paths take only POST: 405', async () => {
    for (const path of PATHS.slice(1)) {
      expect((await fetch(BASE + path)).status, path).toBe(405)
      expect((await fetch(BASE + path, { method: 'DELETE' })).status, path).toBe(405)
    }
  })
})
