import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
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

// Spec 0031. The start body takes a dry run's changed files and an audited force_reason; a collision 409 says so.
describe('POST /api/v1/runs changed_files and force_reason (spec 0031)', () => {
  it('answers 503 loop_control_not_configured while loop control is off, whatever the override', async () => {
    const isError = validator('LoopControlError')
    const body = JSON.stringify({ graph: 'g.json', changed_files: ['hosts/x.yaml'], force_reason: 'reviewed' })
    const res = await fetch(BASE + '/api/v1/runs', { method: 'POST', headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' }, body })
    expect(res.status).toBe(503)
    const j = await res.json()
    expect(isError(j).errors).toEqual([])
    expect([j.reason, j.collision]).toEqual(['loop_control_not_configured', undefined])
  })
  it('its request schema takes clean paths and a plain reason, and refuses the rest', () => {
    const ok = validator('StartRunRequest')
    const good = { graph: 'g.json', dry_run: true, changed_files: ['hosts/x.yaml', 'a b/c-d_e.f', 'x..y'], force_reason: 'the other lane only reads it' }
    expect(ok(good).errors).toEqual([])
    expect(ok({ ...good, changed_files: Array(200).fill('p'), force_reason: 'x'.repeat(500) }).errors).toEqual([])
    for (const changed_files of [['/etc/passwd'], ['../secret'], ['a/..'], ['a/../b'], ['a\\b'], [''], ['x'.repeat(257)], ['a\nb'], ['é'], Array(201).fill('p'), 'hosts/x.yaml']) {
      expect(ok({ ...good, changed_files }).ok, JSON.stringify(changed_files).slice(0, 40)).toBe(false)
    }
    for (const force_reason of ['', '   ', 'x'.repeat(501), 'a\u0000b', 'one\ntwo', 'tab\there', 7]) {
      expect(ok({ ...good, force_reason }).ok, JSON.stringify(force_reason).slice(0, 40)).toBe(false)
    }
  })
  it('its error schema takes collision true and nothing else there, and no list of other runs', () => {
    const isError = validator('LoopControlError')
    expect(isError({ error: 'a changed file is also changed by an open run', reason: 'conflict', status: 409, collision: true }).errors).toEqual([])
    expect(isError({ error: 'x', reason: 'conflict', collision: false }).ok).toBe(false)
    expect(isError({ error: 'x', reason: 'conflict', collision: true, conflicts: [{ run_id: 'busy-1', files: ['a'] }] }).ok).toBe(false)
  })
  it('a run\'s events may show collision_override and reclaim_freed', () => {
    const ev = validator('RunEvent')
    for (const kind of ['collision_override', 'reclaim_freed']) expect(ev({ kind, node_id: null, step_index: null, created_at: '2026-12-04T00:00:00.000000Z' }).errors, kind).toEqual([])
    expect(ev({ kind: 'bogus', node_id: null, step_index: null, created_at: '2026-12-04T00:00:00.000000Z' }).ok).toBe(false)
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
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: true, live_enabled: false, graphs: [...graphs, { name: 'bad.json', valid: false, error_codes: ['V05'] }] } }).errors).toEqual([])
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: false, live_enabled: false, graphs: [] } }).errors).toEqual([])
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: true, live_enabled: false, graphs: [{ name: '/srv/graphs/x.json', valid: true }] } }).ok).toBe(false)
    expect(ok({ ok: true, status: 200, result: { graphs_dir_configured: true, live_enabled: false, graphs: [{ name: 'x.json', valid: true, path: '/srv/x.json' }] } }).ok).toBe(false)
  })
})

// Spec 0029. One graph's topology: the same rules as the list. Off, it is 503 for anyone, whatever the name.
describe('GET /api/v1/runs/graphs/{name} (spec 0029)', () => {
  it('answers 503 loop_control_not_configured, valid against LoopControlError, while loop control is off', async () => {
    const isError = validator('LoopControlError')
    for (const name of ['supervised-lane-loop.json', 'nope.json', 'bad name']) {
      for (const headers of [{}, { cookie: 'hub_session=junk' }] as Record<string, string>[]) {
        const res = await fetch(BASE + '/api/v1/runs/graphs/' + encodeURIComponent(name), { headers })
        expect(res.status, name).toBe(503)
        const body = await res.json()
        expect(isError(body).errors).toEqual([])
        expect(body.reason).toBe('loop_control_not_configured')
      }
    }
  })
  it('takes only GET: 405', async () => {
    for (const method of ['POST', 'DELETE', 'PUT']) expect((await fetch(BASE + '/api/v1/runs/graphs/x.json', { method })).status, method).toBe(405)
  })
  it('its success schema takes all six starter graphs and an invalid one, and refuses a connection, a path or an unknown field', () => {
    const ok = validator('LoopGraphTopologyResult')
    // The app's own copy of loop-engine's answers (tests/fixtures/loop-graphs), less the node_count the app drops.
    for (const name of ['bugfix-reproduce-loop', 'deep-research-verify-loop', 'high-risk-security-audit-loop', 'pr-review-loop', 'scheduled-eval-loop', 'supervised-lane-loop']) {
      const { node_count: _drop, ...t } = JSON.parse(readFileSync(`tests/fixtures/loop-graphs/${name}.json`, 'utf8'))
      expect(ok({ ok: true, status: 200, result: t }).errors, name).toEqual([])
    }
    const t = JSON.parse(readFileSync('tests/fixtures/loop-graphs/supervised-lane-loop.json', 'utf8'))
    delete t.node_count
    expect(ok({ ok: true, status: 200, result: { name: 'bad.json', valid: false, error_codes: ['V05'] } }).errors).toEqual([])
    expect(ok({ ok: true, status: 200, result: { ...t, path: '/srv/graphs/x.json' } }).ok).toBe(false)
    expect(ok({ ok: true, status: 200, result: { ...t, connections: {} } }).ok).toBe(false)
    expect(ok({ ok: true, status: 200, result: { ...t, nodes: [{ ...t.nodes[0], runner: { connection: 'omniroute', model: 'x' } }] } }).ok).toBe(false)
    expect(ok({ ok: true, status: 200, result: { ...t, name: '../x.json' } }).ok).toBe(false)
    expect(ok({ ok: true, status: 200, result: { name: 'bad.json', valid: false, error_codes: ['V05'], description: 'x' } }).ok).toBe(false)
  })
})
