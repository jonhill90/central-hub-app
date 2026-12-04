import { describe, expect, it } from 'vitest'
import { spec } from './schema'

const CONTROL = ['/api/v1/runs/{runId}/approve', '/api/v1/runs/{runId}/resume', '/api/v1/runs/{runId}/steer']

describe('openapi/hub-api.yaml', () => {
  it('is OpenAPI 3.1 and defines the read-only operations, the four loop control POSTs of spec 0025, the graph list of spec 0026 and one graph of spec 0029', () => {
    expect(spec.openapi).toMatch(/^3\.1\./)
    expect(Object.keys(spec.paths).sort()).toEqual(['/api/v1/agents', '/api/v1/catalog', '/api/v1/facts', '/api/v1/facts/stats', '/api/v1/notebook', '/api/v1/notebook/folder', '/api/v1/notebook/note', '/api/v1/notebook/search', '/api/v1/runs', '/api/v1/runs/graphs', '/api/v1/runs/graphs/{name}', ...CONTROL, '/api/v1/runs/{runId}', '/api/v1/systems/proxmox', '/api/v1/work'].sort())
    for (const [p, ops] of Object.entries(spec.paths)) {
      expect(Object.keys(ops), p).toEqual(p === '/api/v1/runs' ? ['get', 'post'] : CONTROL.includes(p) ? ['post'] : ['get'])
    }
  })
})
