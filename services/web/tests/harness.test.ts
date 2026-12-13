import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { renderToStaticMarkup } from 'react-dom/server'
import Harness from '@/app/harness/page'
import { API_SURFACE } from '@/lib/api-surface'
import { HARNESS_FILTERS, SEAMS, buildHarnessCatalog, deriveApiSurface, filterHarness, harnessCounts } from '@/lib/harness-catalog'
import { loadAgents } from '@/lib/agents'
import { loadCatalog } from '@/lib/catalog'
import { buildNav } from '@/lib/nav'
import { flattenNav } from '@/lib/palette'
import type { GraphEntry } from '@/lib/loop-control'

const DIR = 'tests/fixtures/loop-graphs'
const graphs: GraphEntry[] = readdirSync(DIR).sort().map((f) => {
  const g = JSON.parse(readFileSync(path.join(DIR, f), 'utf8'))
  return { name: g.name, valid: g.valid, id: g.id, description: g.description, node_count: g.nodes.length, max_rounds: g.max_rounds }
})
const agents = loadAgents('catalog/agents')
const catalog = loadCatalog('catalog')

describe('the harness catalog (spec 0030)', () => {
  it('its copy of the API operations is what the OpenAPI file says', () => {
    const want = deriveApiSurface(parse(readFileSync('openapi/hub-api.yaml', 'utf8')))
    expect(API_SURFACE, `update src/lib/api-surface.ts to:\n${JSON.stringify(want, null, 1)}`).toEqual(want)
    expect(API_SURFACE.filter((o) => o.tier === 'admin').map((o) => `${o.method} ${o.path}`)).toEqual([
      'POST /api/v1/runs', 'POST /api/v1/runs/{runId}/steer', 'POST /api/v1/runs/{runId}/approve', 'POST /api/v1/runs/{runId}/resume',
      // Spec 0056: fork a run from step N.
      'POST /api/v1/runs/{runId}/fork',
      // Spec 0035: every workbench change; its reads are any signed-in caller's.
      'POST /api/v1/workbench/agents', 'PUT /api/v1/workbench/agents/{agentId}', 'DELETE /api/v1/workbench/agents/{agentId}',
      'POST /api/v1/workbench/providers', 'PUT /api/v1/workbench/providers/{providerId}', 'DELETE /api/v1/workbench/providers/{providerId}',
      'POST /api/v1/workbench/providers/{providerId}/test', 'POST /api/v1/workbench/models', 'PATCH /api/v1/workbench/models/{modelId}',
      'DELETE /api/v1/workbench/models/{modelId}',
      // Spec 0038: a chat turn spends money, so it is an admin's.
      'POST /api/v1/workbench/chat',
      // Spec 0043: a transcript is an admin's, so every thread operation is, its reads too.
      'GET /api/v1/workbench/chat/threads', 'POST /api/v1/workbench/chat/threads', 'GET /api/v1/workbench/chat/threads/{threadId}',
      'PATCH /api/v1/workbench/chat/threads/{threadId}',
      // Spec 0039: every change to the task board; its reads are any signed-in caller's.
      'POST /api/v1/workbench/tasks', 'PATCH /api/v1/workbench/tasks/{taskId}', 'POST /api/v1/workbench/tasks/{taskId}/claim',
      'POST /api/v1/workbench/tasks/{taskId}/release', 'POST /api/v1/workbench/tasks/{taskId}/handoff', 'POST /api/v1/workbench/tasks/{taskId}/comment',
      // Spec 0041: asserting a runtime fact; the ontology and the facts list are any signed-in caller's.
      'POST /api/v1/workbench/facts',
      // Spec 0042: every change to a connector or an installed plugin; the lists, the marketplace and a box spec are reads.
      'POST /api/v1/workbench/connectors', 'PATCH /api/v1/workbench/connectors/{connectorId}', 'DELETE /api/v1/workbench/connectors/{connectorId}',
      'POST /api/v1/workbench/connectors/{connectorId}/test', 'POST /api/v1/workbench/plugins', 'PATCH /api/v1/workbench/plugins/{pluginId}',
      'DELETE /api/v1/workbench/plugins/{pluginId}',
      // Spec 0044: a harness job names an admin's thread and reply, so the workers and a job are an admin's to read.
      'GET /api/v1/workbench/harness/workers', 'GET /api/v1/workbench/harness/jobs/{jobId}',
      // Spec 0045: the secret vault is an admin's, its status too.
      'GET /api/v1/workbench/secrets/status', 'POST /api/v1/workbench/secrets', 'DELETE /api/v1/workbench/secrets/{namespace}/{slug}',
      // Spec 0046: a box's log and terminal are an admin's, its reads too; a connector's action runs with its key.
      'GET /api/v1/workbench/boxes/status', 'GET /api/v1/workbench/boxes', 'POST /api/v1/workbench/boxes', 'GET /api/v1/workbench/boxes/{boxId}',
      'POST /api/v1/workbench/boxes/{boxId}/exec', 'POST /api/v1/workbench/boxes/{boxId}/stop',
      // Spec 0058: a box's interactive terminal and watch view, reads too.
      'POST /api/v1/workbench/boxes/{boxId}/tty', 'GET /api/v1/workbench/boxes/{boxId}/tty/{sessionId}', 'POST /api/v1/workbench/boxes/{boxId}/tty/{sessionId}',
      'DELETE /api/v1/workbench/boxes/{boxId}/tty/{sessionId}', 'GET /api/v1/workbench/boxes/{boxId}/watch',
      'POST /api/v1/workbench/connectors/{connectorId}/execute',
      // Spec 0059: the approval queue is an admin's, its reads too, and so is a marketplace import; Paperclip's status is a read.
      'GET /api/v1/workbench/approvals', 'POST /api/v1/workbench/approvals/{approvalId}/approve', 'POST /api/v1/workbench/approvals/{approvalId}/reject',
      'POST /api/v1/workbench/marketplace/import',
      // Spec 0047: every change to a schedule; the list holds no secret, so it is any signed-in caller's.
      'GET /api/v1/workbench/schedules', 'POST /api/v1/workbench/schedules', 'PATCH /api/v1/workbench/schedules/{scheduleId}', 'DELETE /api/v1/workbench/schedules/{scheduleId}',
      'POST /api/v1/workbench/schedules/{scheduleId}/trigger',
      // Spec 0049: the skill source registry is an admin's, its reads too.
      'GET /api/v1/workbench/skill-sources', 'POST /api/v1/workbench/skill-sources', 'PATCH /api/v1/workbench/skill-sources/{sourceId}', 'DELETE /api/v1/workbench/skill-sources/{sourceId}',
      // Spec 0050: the box templates, reads too.
      'GET /api/v1/workbench/box-templates', 'POST /api/v1/workbench/box-templates', 'POST /api/v1/workbench/box-templates/preview',
      'PATCH /api/v1/workbench/box-templates/{templateId}', 'DELETE /api/v1/workbench/box-templates/{templateId}',
      // Spec 0080: saving or deleting a /studio dashboard; its reads are any signed-in caller's.
      'PUT /api/v1/studio/dashboards/{dashboardId}', 'DELETE /api/v1/studio/dashboards/{dashboardId}',
    ])
  })
  it('lists every graph with its validity and a topology link, the API, the seams, the agents, areas and rooms', () => {
    const items = buildHarnessCatalog({ graphs: { graphs: [...graphs, { name: 'broken.json', valid: false, error_codes: ['E_SCHEMA'] }], note: null }, entries: { 'supervised-lane-loop.json': 'health_gate' }, api: API_SURFACE, agents, catalog })
    const c = harnessCounts(items)
    expect(c.graphs).toBe(20)  // nineteen graphs (spec 0057) and one broken
    expect(c.api).toBe(API_SURFACE.length + SEAMS.length)
    expect(c.agents).toBe(2)
    expect(c.rooms).toBe(catalog.areas.length + catalog.rooms.length)
    expect(c.all).toBe(c.graphs + c.api + c.agents + c.rooms)
    const lane = items.find((x) => x.id === 'supervised-lane-loop.json')!
    expect(lane.href).toBe('/runs?view=graph&graph=supervised-lane-loop.json')
    expect(lane.badges.slice(0, 2)).toEqual([{ text: 'valid', tone: 'ok' }, { text: 'entry health_gate', tone: 'info' }])
    const bad = items.find((x) => x.id === 'broken.json')!
    expect(bad.href).toBeNull()
    expect(bad.summary).toBe('Invalid: E_SCHEMA')
    expect(items.find((x) => x.id === 'builder')!.href).toBe('/agents/builder')
    expect(items.find((x) => x.kind === 'room' && x.id.startsWith('room:'))!.badges.some((b) => b.text.startsWith('exit: '))).toBe(true)
  })
  it('filters by kind and by every word of the search', () => {
    const items = buildHarnessCatalog({ graphs: { graphs, note: null }, api: API_SURFACE, agents, catalog })
    expect(HARNESS_FILTERS.map((f) => f.label)).toEqual(['All', 'Graphs', 'API Endpoints', 'Agents', 'Rooms'])
    expect(filterHarness(items, 'graphs', '').every((x) => x.kind === 'graph')).toBe(true)
    expect(filterHarness(items, 'api', 'admins steer').map((x) => x.id)).toEqual(['POST /api/v1/runs/{runId}/steer'])
    expect(filterHarness(items, 'all', 'SUPERVISED lane').map((x) => x.id)).toEqual(['supervised-lane-loop.json'])
    expect(filterHarness(items, 'agents', 'zzzz')).toEqual([])
  })
  it('renders System Architecture with overview and c4 views (API moved to /developer/api) without legacy loop or room cards', async () => {
    delete process.env.LOOP_ENGINE_API_URL
    const overview = renderToStaticMarkup(await Harness({ searchParams: Promise.resolve({}) }))
    expect(overview).toContain('System Architecture</h1>')
    expect(overview).toContain('data-testid="harness-view-switcher"')
    expect(overview).toContain('data-testid="harness-control-plane"')
    expect(overview).toContain('data-testid="harness-seam-matrix"')
    expect(overview).toContain('href="/connect/harnesses"')
    expect(overview).toContain('href="/loops"')
    expect(overview).not.toContain('class="gthumb"')
    expect(overview).not.toContain('data-testid="harness-loop-lab"')
    expect(overview).not.toContain('data-testid="harness-topology"')
    expect(overview).not.toContain('Areas and rooms')

    const c4 = renderToStaticMarkup(await Harness({ searchParams: Promise.resolve({ view: 'c4' }) }))
    expect(c4).toContain('data-testid="harness-c4"')
    expect(c4).not.toContain('data-testid="harness-control-plane"')

    // The API contract moved to /developer/api: /harness has only overview and c4, and the old ?view=api redirects.
    await expect(Harness({ searchParams: Promise.resolve({ view: 'api' }) })).rejects.toMatchObject({ digest: expect.stringContaining('/developer/api') })
    const { default: DeveloperApi } = await import('@/app/developer/api/page')
    const apiView = renderToStaticMarkup(await DeveloperApi({ searchParams: Promise.resolve({}) }))
    expect(apiView).toContain('data-testid="developer-api-contract"')
    expect(apiView).toContain('GET /api/v1/runs/graphs/{name}')
    expect(apiView.match(/data-api-op="/g)).toHaveLength(API_SURFACE.length)
  })
  it('is in the menu and the palette', () => {
    const nav = buildNav(catalog)
    expect(nav.top.map((l) => l.href)).toContain('/harness')
    expect(flattenNav(nav).find((l) => l.href === '/harness')?.label).toBe('System Architecture')
  })
})

describe('rule 9 for /harness (spec 0030)', () => {
  it('no file under src/ reads loop-engine\'s or hub-mcp\'s files', () => {
    const files = ['src/lib/harness-catalog.ts', 'src/lib/api-surface.ts', 'src/app/harness/page.tsx', 'src/components/harness/SystemArchitectureClient.tsx']
    for (const f of files) expect(readFileSync(f, 'utf8'), f).not.toMatch(/services\/(mcp|loop-engine)|\.\.\/\.\.\/|graphs-dir\b.*readFile/)
  })
})
