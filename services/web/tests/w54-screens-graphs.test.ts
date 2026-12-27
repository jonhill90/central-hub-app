import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { DEFAULT_AUTHOR_GRAPH, validateAuthorGraph, type AuthorGraph } from '@/lib/graph-author'
import { ScreenWallClient } from '@/components/ScreenWallClient'
import { DevMockProvider } from '@/components/control/DevMockContext'
import { VisualGraphAuthor } from '@/components/VisualGraphAuthor'
import { TriggerSubscriptionsPanel } from '@/components/TriggerSubscriptionsPanel'
import type { ScreenWallResponse } from '@/lib/screen-wall'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

describe('W54-S1b: Visual Graph Authoring DAG validator', () => {
  it('accepts the default valid DAG', () => {
    const res = validateAuthorGraph(DEFAULT_AUTHOR_GRAPH)
    expect(res.valid).toBe(true)
    expect(res.hasCycle).toBe(false)
    expect(res.unreachableNodes).toEqual([])
    expect(res.errors).toEqual([])
  })

  it('detects strict unbounded cycles (PASS/ALWAYS)', () => {
    const cyclic: AuthorGraph = {
      id: 'cyclic-graph',
      name: 'cyclic-graph.json',
      entry: 'a',
      nodes: [
        { id: 'a', label: 'A', role: 'Builder', model: 'default', effort: 'low', tool_scope: 'read-only' },
        { id: 'b', label: 'B', role: 'Verifier', model: 'default', effort: 'low', tool_scope: 'read-only' },
      ],
      edges: [
        { from: 'a', to: 'b', condition: 'PASS', max_loops: 1 },
        { from: 'b', to: 'a', condition: 'PASS', max_loops: 1 },
      ],
    }
    const res = validateAuthorGraph(cyclic)
    expect(res.valid).toBe(false)
    expect(res.hasCycle).toBe(true)
    expect(res.cycleNodes).toEqual(expect.arrayContaining(['a', 'b']))
  })

  it('allows bounded FAIL retry loops with max_loops >= 1', () => {
    const retried: AuthorGraph = {
      ...DEFAULT_AUTHOR_GRAPH,
      edges: [
        ...DEFAULT_AUTHOR_GRAPH.edges,
        { from: 'verify', to: 'build', condition: 'FAIL', max_loops: 2 },
      ],
    }
    const res = validateAuthorGraph(retried)
    expect(res.valid).toBe(true)
    expect(res.hasCycle).toBe(false)
    expect(res.boundedLoops.length).toBe(1)
  })

  it('reports unreachable nodes from entry', () => {
    const disconnected: AuthorGraph = {
      ...DEFAULT_AUTHOR_GRAPH,
      nodes: [
        ...DEFAULT_AUTHOR_GRAPH.nodes,
        { id: 'orphan', label: 'Orphan', role: 'Builder', model: 'default', effort: 'low', tool_scope: 'read-only' },
      ],
    }
    const res = validateAuthorGraph(disconnected)
    expect(res.valid).toBe(true)
    expect(res.unreachableNodes).toEqual(['orphan'])
    expect(res.warnings.length).toBeGreaterThan(0)
  })
})

describe('W54-S1b: /screens interactive 4-mode UI & delegate_human', () => {
  it('renders accessible 4-mode tabs, delegate_human button, and honest offline state without fake iframes', () => {
    const wall: ScreenWallResponse = {
      status: 'degraded',
      measured_at: '2026-12-27T10:00:00Z',
      provenance_summary: { measured_live: 0, offline: 1, unmeasured: 0 },
      total: 1,
      tiles: [
        {
          id: 'tile-neko-offline',
          agentId: 'browser-1',
          agentName: 'Browser Worker',
          role: 'Browser',
          laneLabel: 'neko-1',
          sourceKind: 'browser',
          mode: 'browser',
          session_active: false,
          status: 'offline',
          provenance: 'offline',
          controlMode: 'view_only',
          host: 'loop-engine',
          target: 'neko/1',
          contextFillPct: null,
          previewLines: ['offline'],
          lastUpdated: null,
          providerPack: 'neko-browser',
          embedUrl: 'https://example.invalid/stream',
        },
      ],
    }
    const out = html(createElement(DevMockProvider, null, createElement(ScreenWallClient, { initialData: wall })))
    expect(out).toContain('role="tab"')
    expect(out).toContain('Terminal')
    expect(out).toContain('Browser')
    expect(out).toContain('Desktop')
    expect(out).toContain('App')
    expect(out).toContain('Offline / Unreachable')
    expect(out).toContain('Take over (delegate_human)')
    expect(out).not.toContain('<iframe')
  })

  it('mounts sandboxed iframe only when transport is Verified Live with safe embed URL', () => {
    const wall: ScreenWallResponse = {
      status: 'ok',
      measured_at: '2026-12-27T10:00:00Z',
      provenance_summary: { measured_live: 1, offline: 0, unmeasured: 0 },
      total: 1,
      tiles: [
        {
          id: 'tile-neko-live',
          agentId: 'browser-live',
          agentName: 'Live Browser',
          role: 'Browser',
          laneLabel: 'neko-live',
          sourceKind: 'browser',
          mode: 'browser',
          session_active: true,
          status: 'live',
          provenance: 'measured_live',
          controlMode: 'takeover_ready',
          host: 'loop-engine',
          target: 'neko/live',
          contextFillPct: null,
          previewLines: ['connected'],
          lastUpdated: '2026-12-27T10:00:00Z',
          providerPack: 'neko-browser',
          embedUrl: 'https://stream.example.invalid/neko',
        },
      ],
    }
    const out = html(createElement(DevMockProvider, null, createElement(ScreenWallClient, { initialData: wall })))
    expect(out).toContain('Verified Live')
    expect(out).toContain('<iframe')
    expect(out).toContain('sandbox="allow-scripts allow-forms"')
  })
})

describe('W54-S1b: /graphs VisualGraphAuthor & TriggerSubscriptionsPanel', () => {
  it('renders VisualGraphAuthor controls and live DAG Valid badge', () => {
    const out = html(createElement(VisualGraphAuthor))
    expect(out).toContain('Visual Graph Authoring')
    expect(out).toContain('DAG Valid')
    expect(out).toContain('Save Graph')
    expect(out).toContain('Launch Run')
    expect(out).toContain('Add Node')
    expect(out).toContain('Add Edge')
  })

  it('renders all 5 canonical trigger_bus events and Test Fire button', () => {
    const out = html(createElement(TriggerSubscriptionsPanel))
    for (const evt of ['pr.merged', 'signal.created', 'pack.degraded', 'trust.expired', 'brain.contradiction']) {
      expect(out).toContain(evt)
    }
    expect(out).toContain('Test Fire')
    expect(out).toContain('Offline / Unreachable')
  })
})

describe('W54-S1b: hex color & D-0013 hygiene guards', () => {
  const files = [
    'src/lib/graph-author.ts',
    'src/components/ScreenWallClient.tsx',
    'src/components/LoopsExplorer.tsx',
    'src/components/VisualGraphAuthor.tsx',
    'src/components/TriggerSubscriptionsPanel.tsx',
    'src/app/api/v1/triggers/subscriptions/route.ts',
    'src/app/api/v1/triggers/test-fire/route.ts',
    'src/app/api/v1/graphs/route.ts',
  ]

  it('contains zero hex color literals and zero D-0013 leaks', () => {
    const forbiddenTailnet = ['ts', 'net'].join('.')
    const forbiddenPrivate = ['hill90', 'com'].join('.')
    for (const f of files) {
      const content = readFileSync(f, 'utf8')
      expect(content, `${f} hex guard`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${f} D-0013 tailnet`).not.toContain(forbiddenTailnet)
      expect(content, `${f} D-0013 private domain`).not.toContain(forbiddenPrivate)
    }
  })

  it('wires BoxTerminal directly inside ScreenWallClient and CSRF action header in mutations', () => {
    const sw = readFileSync('src/components/ScreenWallClient.tsx', 'utf8')
    expect(sw).toContain("import { BoxTerminal } from '@/components/BoxTerminal'")
    expect(sw).toContain('<BoxTerminal')

    const vga = readFileSync('src/components/VisualGraphAuthor.tsx', 'utf8')
    expect(vga).toContain("'x-central-hub-action': '1'")
    expect(vga).toContain("fetch('/api/v1/graphs'")
    expect(vga).toContain("fetch('/api/v1/runs'")

    const tsp = readFileSync('src/components/TriggerSubscriptionsPanel.tsx', 'utf8')
    expect(tsp).toContain("fetch('/api/v1/triggers/subscriptions'")
    expect(tsp).toContain("fetch('/api/v1/triggers/test-fire'")
    expect(tsp).toContain("'x-central-hub-action': '1'")
  })
})
