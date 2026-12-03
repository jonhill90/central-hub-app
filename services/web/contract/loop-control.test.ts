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

// Spec 0026. The graph list is a GET, open to any signed-in caller once loop control is on; off, it is 503 for anyone.
describe('GET /api/v1/runs/graphs (spec 0026)', () => {
  it('answers 503 loop_control_not_configured, valid against LoopControlError, while loop control is off', async () => {
    const isError = validator('LoopControlError')
    for (const headers of [{}, { cookie: 'hub_session=junk' }, { origin: 'https://evil.example' }] as Record<string, string>[]) {
      const res = await fetch(BASE + '/api/v1/runs/graphs', { headers })
      expect(res.status).toBe(503)
      const body = await res.json()
      expect(isError(body).errors).toEqual([])
      expect(body.reason).toBe('loop_control_not_configured')
    }
  })
  it('takes only GET: 405', async () => {
    for (const method of ['POST', 'DELETE', 'PUT']) expect((await fetch(BASE + '/api/v1/runs/graphs', { method })).status, method).toBe(405)
  })
  it('its success schema takes the five starter graphs and refuses a path or an unknown field', () => {
    const ok = validator('LoopGraphsResult')
    const names = ['bugfix-reproduce-loop', 'deep-research-verify-loop', 'high-risk-security-audit-loop', 'pr-review-loop', 'scheduled-eval-loop']
    const graphs = names.map((n) => ({ name: `${n}.json`, valid: true, id: `${n}/v1`, description: 'd', node_count: 8, max_rounds: 2 }))
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: true, graphs: [...graphs, { name: 'bad.json', valid: false, error_codes: ['V05'] }] } }).errors).toEqual([])
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: false, graphs: [] } }).errors).toEqual([])
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: true, graphs: [{ name: '/srv/graphs/x.json', valid: true }] } }).ok).toBe(false)
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: true, graphs: [{ name: 'x.json', valid: true, path: '/srv/x.json' }] } }).ok).toBe(false)
  })
})
