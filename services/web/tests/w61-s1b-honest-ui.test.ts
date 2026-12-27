import { describe, expect, it, vi, afterEach } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { NextRequest } from 'next/server'
import {
  DEFAULT_AUTHOR_GRAPH,
  toLoopEngineGraphV1,
  type AuthorGraph,
} from '@/lib/graph-author'
import { GET as getGraphs, POST as postGraphs } from '@/app/api/v1/graphs/route'
import { GET as getEmergencyStop } from '@/app/api/v1/agents/[agentId]/emergency-stop/route'
import { GET as getTakeovers } from '@/app/api/v1/screens/takeovers/route'
import {
  POST as postTakeover,
  DELETE as deleteTakeover,
} from '@/app/api/v1/screens/[tileId]/takeover/route'
import { buildAgentProfileData, inferRunVerdict } from '@/components/agent-profiles/AgentProfileData'
import { VisualGraphAuthor } from '@/components/VisualGraphAuthor'
import { AgentAccessTab } from '@/components/agent-profiles/AgentAccessTab'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

const BASE_AGENT = {
  id: 'builder',
  name: 'Builder',
  owner: 'platform',
  purpose: 'Implements scoped diffs.',
  preset: 'builder',
  status: 'ready',
  harness: 'Hermes',
  host: 'jumpbox.example.test',
  stats: { runs: { known: false, value: 0 } },
  sections: [],
  activity: [
    { kind: 'run', title: 'Completed verification', at: '2026-12-27T12:00:00Z', href: '/runs/r1' },
  ],
} as unknown as Parameters<typeof buildAgentProfileData>[0]

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.LOOP_ENGINE_API_URL
  delete process.env.HUB_AUTH_MODE
  delete process.env.HUB_AUTH
})

describe('W61-S1b F-10: graph compiler, upstream status propagation, and Dry Run/Live toggle', () => {
  it('emits max_rounds and on_exhausted on cycle-closing FAIL retry edges and uses valid script check', () => {
    const retried: AuthorGraph = {
      ...DEFAULT_AUTHOR_GRAPH,
      edges: [
        ...DEFAULT_AUTHOR_GRAPH.edges,
        { from: 'verify', to: 'build', condition: 'FAIL', max_loops: 3 },
      ],
    }
    const compiled = toLoopEngineGraphV1(retried) as {
      nodes: Array<Record<string, unknown>>
      edges: Array<Record<string, unknown>>
    }
    const retryEdge = compiled.edges.find((e) => e.from === 'verify' && e.to === 'build' && e.on === 'FAIL')
    expect(retryEdge).toBeDefined()
    expect(retryEdge?.max_rounds).toBe(3)
    expect(retryEdge?.on_exhausted).toBe('abort_run')

    const verifyNode = compiled.nodes.find((n) => n.id === 'verify')
    expect(verifyNode?.kind).toBe('script')
    expect(verifyNode?.check).toBe('done_gate')
  })

  it('propagates real upstream 4xx/5xx statuses from /api/v1/graphs instead of masking as 200 offline', async () => {
    process.env.LOOP_ENGINE_API_URL = 'http://127.0.0.1:8787'
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'V05 unbounded cycle' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const req = new NextRequest('http://localhost/api/v1/graphs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-central-hub-action': '1',
      },
      body: JSON.stringify(DEFAULT_AUTHOR_GRAPH),
    })
    const res = await postGraphs(req)
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.ok).toBe(false)
    expect(body.status).toBe('error')
    expect(body.error).toContain('V05')

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'upstream down' }), {
        status: 502,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const getRes = await getGraphs()
    expect(getRes.status).toBe(502)
  })

  it('renders Dry Run / Live Run toggle defaulting to Dry Run in VisualGraphAuthor', () => {
    const out = html(createElement(VisualGraphAuthor))
    expect(out).toContain('graph-dry-run-toggle')
    expect(out).toContain('Dry Run')
  })
})

describe('W61-S1b F-12: screens takeover proxy routes and client wiring', () => {
  it('returns empty takeovers with configured: false when unconfigured', async () => {
    const res = await getTakeovers()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ takeovers: [], configured: false })
  })

  it('returns 503 for POST/DELETE takeover when unconfigured', async () => {
    const ctx = { params: Promise.resolve({ tileId: 'tile-box-1' }) }
    const postRes = await postTakeover(
      new NextRequest('http://localhost/api/v1/screens/tile-box-1/takeover', {
        method: 'POST',
        headers: { 'x-central-hub-action': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'delegate_human' }),
      }),
      ctx,
    )
    expect(postRes.status).toBe(503)

    const delRes = await deleteTakeover(
      new NextRequest('http://localhost/api/v1/screens/tile-box-1/takeover', {
        method: 'DELETE',
        headers: { 'x-central-hub-action': '1' },
      }),
      ctx,
    )
    expect(delRes.status).toBe(503)
  })

  it('wires ScreenWallClient to /api/v1/screens/takeovers and takeover POST/DELETE with error banner', () => {
    const src = readFileSync('src/components/ScreenWallClient.tsx', 'utf8')
    expect(src).toContain('/api/v1/screens/takeovers')
    expect(src).toContain('/takeover')
    expect(src).toContain('screen-takeover-error')
  })
})

describe('W61-S1b F-13, F-14, F-04 UI, PackWidgetBlock & emergency-stop honesty', () => {
  it('wires LiveAgentTraceWidget to /api/v1/runs and not /api/v1/radar/x', () => {
    const src = readFileSync('src/components/studio/HubBlockRenderer.tsx', 'utf8')
    const start = src.indexOf('function LiveAgentTraceWidget')
    const end = src.indexOf('export const STUDIO_BLOCK_DRAG_MIME')
    const slice = src.slice(start, end)
    expect(slice).toContain('/api/v1/runs?limit=10')
    expect(slice).not.toContain('/api/v1/radar/x')
    expect(slice).toContain('No live runs yet.')
    expect(slice).toContain('run.graph_id || run.graph')
    expect(slice).toContain("run.dry_run === true ? 'dry-run' : run.dry_run === false ? 'live-run' : 'unknown'")

    const mapStart = src.indexOf('function mapRunStatus')
    const mapSlice = src.slice(mapStart, start)
    expect(mapSlice).toContain("'delivered'")
    expect(mapSlice).toContain("'passed'")
    expect(mapSlice).toContain("'ok'")
  })

  it('infers verdicts safely with exact match first and failure keywords before pass keywords', () => {
    expect(inferRunVerdict('failed to pass')).toBe('FAIL')
    expect(inferRunVerdict('aborted after pass')).toBe('FAIL')
    expect(inferRunVerdict('DELIVERED')).toBe('PASS')
    expect(inferRunVerdict('passed')).toBe('PASS')
    expect(inferRunVerdict('ok')).toBe('PASS')
    expect(inferRunVerdict('ran job xyz')).toBe('UNMEASURED')
    expect(inferRunVerdict('summary note', 'DELIVERED')).toBe('PASS')
    expect(inferRunVerdict('summary note', 'BLOCKED')).toBe('FAIL')
  })

  it('eliminates Live-mode mock leaks and derives UNMEASURED verdict in AgentProfileData', () => {
    const live = buildAgentProfileData(BASE_AGENT, [], false)
    expect(live.host).toBe('Unmeasured')
    expect(live.governance.changeHistory).toEqual([])
    const sysPrompt = live.context.instructionFiles.find((f) => f.id === 'system')
    expect(sysPrompt?.size).toBe('Unmeasured')
    const ontology = live.context.retrieval.find((r) => r.id === 'ret-ontology')
    expect(ontology?.entitiesCount).toBe('Unmeasured')
    expect(live.work.runs.every((r) => r.verdict !== 'FAIL')).toBe(true)

    const unknownRunAgent = {
      ...BASE_AGENT,
      activity: [{ kind: 'run', title: 'Ran job xyz', at: '2026-12-27T12:00:00Z', href: '/runs/r2' }],
    } as unknown as Parameters<typeof buildAgentProfileData>[0]
    const liveUnknown = buildAgentProfileData(unknownRunAgent, [], false)
    expect(liveUnknown.work.runs[0]?.verdict).toBe('UNMEASURED')

    const accessHtml = html(
      createElement(AgentAccessTab, {
        profile: live,
        stopState: 'running',
        onChangeStopState: () => {},
      }),
    )
    expect(accessHtml).toContain('No governance events recorded')
    expect(accessHtml).not.toContain('Reduced interval from 10m to 5m')
  })

  it('shows Not indexed yet in HubBrainWidget when totalScanned === 0 and error state in PackWidgetBlock', () => {
    const hb = readFileSync('src/components/studio/HubBrainWidget.tsx', 'utf8')
    expect(hb).toContain('radar.totalScanned === 0')
    expect(hb).toContain('Not indexed yet')

    const pw = readFileSync('src/components/studio/PackWidgetBlock.tsx', 'utf8')
    expect(pw).toContain('isCatalogUnavailable')
    expect(pw).toContain('Failed to load /api/v1/packs/widgets.')
  })

  it('returns state unknown when emergency-stop has no LOOP_ENGINE_API_URL configured', async () => {
    const req = new NextRequest('http://localhost/api/v1/agents/coder-a/emergency-stop')
    const res = await getEmergencyStop(req, { params: Promise.resolve({ agentId: 'coder-a' }) })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      agent_id: 'coder-a',
      state: 'unknown',
      halted_boxes: 0,
      configured: false,
    })
  })

  it('has zero hex color literals and zero D-0013 private domain leaks in touched files', () => {
    const files = [
      'src/lib/graph-author.ts',
      'src/app/api/v1/graphs/route.ts',
      'src/components/VisualGraphAuthor.tsx',
      'src/components/ScreenWallClient.tsx',
      'src/app/api/v1/screens/takeovers/route.ts',
      'src/app/api/v1/screens/[tileId]/takeover/route.ts',
      'src/components/studio/HubBrainWidget.tsx',
      'src/components/studio/PackWidgetBlock.tsx',
      'src/app/api/v1/agents/[agentId]/emergency-stop/route.ts',
    ]
    const forbiddenTailnet = ['ts', 'net'].join('.')
    const forbiddenPrivate = ['hill90', 'com'].join('.')
    for (const f of files) {
      const content = readFileSync(f, 'utf8')
      expect(content, `${f} hex guard`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${f} D-0013 tailnet`).not.toContain(forbiddenTailnet)
      expect(content, `${f} D-0013 private domain`).not.toContain(forbiddenPrivate)
    }
  })
})
