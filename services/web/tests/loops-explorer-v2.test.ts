// /loops v2 vertical slice: above-the-fold Selection HUD, nested-loop Fold/Expand all controls,
// quick-switcher + Prev/Next stepper, per-graph recent-run pills, read-only Run Overlay (strictly isolated
// from Spec 0079's live-only sprite), pan-to-node math, keyboard shortcut guards, and static hygiene checks.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { BUNDLED_GRAPHS, bundledTopology } from '@/lib/bundled-graphs'
import { layoutLoopGraph, loopBodies } from '@/lib/loop-graph-layout'
import {
  formatRunTimestamp, graphNavState, isEditableTarget, overlayNodeState, panViewToNode,
  resolveGraphShortcut, resolveRunOverlay, runStatusTone, stepGraph, summarizeRunsByGraph,
} from '@/lib/loop-explorer-helpers'
import type { RunSummary } from '@/lib/hub'
import { LoopsExplorer } from '@/components/LoopsExplorer'
import { LoopGraphSvg } from '@/components/LoopGraphSvg'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const graph = (name: string) => bundledTopology(name)!

const T0 = '2026-12-08T10:00:00.000Z'
const T1 = '2026-12-08T10:15:00.000Z'
const T2 = '2026-12-08T11:30:00.000Z'

const mkRun = (over: Partial<RunSummary>): RunSummary => ({
  run_id: 'r-1',
  graph_id: 'saga-compensate/v1',
  status: 'DELIVERED',
  final_node: 'compensated',
  total_tokens_in: 120,
  total_tokens_out: 40,
  created_at: T0,
  updated_at: T1,
  finished_at: T1,
  receipt_sha256: null,
  ...over,
})

describe('loop-explorer-helpers: run summaries & formatting', () => {
  it('summarizes recent runs per graph sorted newest-first and handles null/empty lists', () => {
    const empty = summarizeRunsByGraph(null, BUNDLED_GRAPHS)
    expect(empty.get('saga-compensate.json')).toEqual({
      graphName: 'saga-compensate.json', total: 0, latestStatus: null, latestRunId: null, latestAt: null, recent: [],
    })

    const runs: RunSummary[] = [
      mkRun({ run_id: 'r-old', status: 'FAILED', updated_at: T0, finished_at: T0 }),
      mkRun({ run_id: 'r-new', status: 'DELIVERED', updated_at: T2, finished_at: T2 }),
      mkRun({ run_id: 'r-evolve', graph_id: 'graph-evolve/v1', status: 'ABORTED', final_node: null, updated_at: T1, finished_at: T1 }),
    ]
    const byGraph = summarizeRunsByGraph(runs, BUNDLED_GRAPHS)
    const saga = byGraph.get('saga-compensate.json')!
    expect(saga.total).toBe(2)
    expect(saga.latestRunId).toBe('r-new')
    expect(saga.latestStatus).toBe('DELIVERED')
    expect(saga.recent.map((r) => r.run_id)).toEqual(['r-new', 'r-old'])
    expect(byGraph.get('graph-evolve.json')?.total).toBe(1)
    expect(byGraph.get('graph-evolve.json')?.latestStatus).toBe('ABORTED')
    expect(byGraph.get('pr-review-loop.json')?.total).toBe(0)
  })

  it('maps status tones and formats UTC timestamps deterministically', () => {
    expect(runStatusTone('DELIVERED')).toBe('ok')
    expect(runStatusTone('FAILED')).toBe('danger')
    expect(runStatusTone('ABORTED')).toBe('danger')
    expect(runStatusTone('PAUSED_ASK')).toBe('warn')
    expect(runStatusTone('WAITING_CHILDREN')).toBe('warn')
    expect(runStatusTone('RUNNING')).toBe('info')
    expect(runStatusTone('UNKNOWN')).toBe('muted')
    expect(runStatusTone(null)).toBe('muted')

    expect(formatRunTimestamp(T2)).toBe('2026-12-08 11:30 UTC')
    expect(formatRunTimestamp('not-a-date')).toBe('unknown')
    expect(formatRunTimestamp(null)).toBe('unknown')
  })
})

describe('loop-explorer-helpers: read-only Run Overlay & live sprite isolation', () => {
  it('resolves focus node, panel judge mapping, entry fallback, shortest path, and folded sub-loop membership', () => {
    const saga = graph('saga-compensate.json')
    expect(resolveRunOverlay(null, saga)).toBeNull()
    expect(resolveRunOverlay(mkRun({ graph_id: 'graph-evolve/v1' }), saga)).toBeNull()

    const delivered = resolveRunOverlay(mkRun({ run_id: 'r-ok', status: 'DELIVERED', final_node: 'compensated', step_count: 5 }), saga)!
    expect(delivered.focusNodeId).toBe('compensated')
    expect(delivered.matchedTopology).toBe(true)
    expect(delivered.tone).toBe('ok')
    expect(delivered.badgeText).toBe('RUN · DELIVERED')
    expect(delivered.highlightedNodes[0]).toBe(saga.entry)
    expect(delivered.highlightedNodes.at(-1)).toBe('compensated')
    expect(delivered.highlightedEdgePairs.length).toBe(delivered.highlightedNodes.length - 1)

    const fallback = resolveRunOverlay(mkRun({ run_id: 'r-miss', status: 'FAILED', final_node: 'nonexistent_step' }), saga)!
    expect(fallback.focusNodeId).toBe(saga.entry)
    expect(fallback.matchedTopology).toBe(false)
    expect(fallback.highlightedNodes).toEqual([saga.entry])

    const pr = graph('pr-review-loop.json')
    const judge = pr.panels[0].judges[0]
    const onJudge = resolveRunOverlay(mkRun({ run_id: 'r-pr', graph_id: pr.id, status: 'FAILED', final_node: null, current_node: judge }), pr)!
    expect(onJudge.focusNodeId).toBe(pr.panels[0].id)
    expect(onJudge.reportedNodeId).toBe(judge)
    expect(onJudge.matchedTopology).toBe(true)

    // Folded sub-loop resolves focus/path when its members include the overlay node.
    const bodies = loopBodies(saga)
    const foldedLayout = layoutLoopGraph(saga, { collapsed: [bodies[0].id] })
    const subCard = foldedLayout.nodes.find((n) => n.kind === 'subloop')!
    const midRun = resolveRunOverlay(mkRun({ run_id: 'r-mid', status: 'ABORTED', final_node: subCard.sub!.members[1] }), saga)!
    expect(overlayNodeState(subCard, midRun)).toBe('focus')
    expect(overlayNodeState(subCard, delivered)).toBe('path')
    expect(overlayNodeState(subCard, null)).toBeNull()
  })

  it('never renders LiveAgentSprite, las, or live perch for finished runs even when Run Overlay is active (Spec 0079)', () => {
    const historicalRuns = [
      mkRun({ run_id: 'r-hist-ok', status: 'DELIVERED', final_node: 'compensated', step_count: 5, updated_at: T2, finished_at: T2 }),
      mkRun({ run_id: 'r-hist-fail', status: 'FAILED', final_node: 'saga_unreadable', step_count: 2, updated_at: T1, finished_at: T1 }),
    ]
    const out = html(createElement(LoopsExplorer, {
      graphs: [...BUNDLED_GRAPHS],
      source: 'bundled',
      initial: 'saga-compensate.json',
      runs: historicalRuns,
      asOf: T2,
      initialOverlayRunId: 'r-hist-ok',
    }))

    // Read-only overlay elements ARE rendered.
    expect(out).toContain('data-testid="loops-run-overlay-bar"')
    expect(out).toContain('data-testid="loops-run-overlay-cue"')
    expect(out).toContain('data-testid="loop-overlay-badge"')
    expect(out).toContain('data-overlay-run="r-hist-ok"')
    expect(out).toContain('RUN · DELIVERED')
    expect(out).toContain('data-testid="loop-overlay-note"')
    expect(out).toContain('lg-ov-focus')
    expect(out).toContain('lg-ov-edge')

    // Spec 0079 live-only invariant: ZERO live sprite/perch markup anywhere.
    expect(out).not.toContain('loop-live-perch')
    expect(out).not.toContain('class="las ')
    expect(out).not.toContain('data-live-graph')
    expect(out).not.toContain('loops-live-run')
    expect(out).not.toContain('lg-live')
  })

  it('coexists cleanly when a graph has both a live run and a historical Run Overlay selected', () => {
    const liveRun = mkRun({ run_id: 'r-live', status: 'RUNNING', final_node: null, current_node: 'plan_compensation', step_count: 2, updated_at: T2, finished_at: null })
    const histRun = mkRun({ run_id: 'r-done', status: 'DELIVERED', final_node: 'compensated', step_count: 4, updated_at: T1, finished_at: T1 })
    const out = html(createElement(LoopsExplorer, {
      graphs: [...BUNDLED_GRAPHS],
      source: 'bundled',
      initial: 'saga-compensate.json',
      runs: [liveRun, histRun],
      asOf: T2,
      initialOverlayRunId: 'r-done',
    }))
    expect(out).toContain('data-testid="loop-live-perch" data-perch="plan_compensation" data-run="r-live"')
    expect(out).toContain('data-testid="loop-overlay-badge" data-overlay-run="r-done" data-overlay-node="compensated"')
  })
})

describe('loop-explorer-helpers: prev/next nav, pan-to-node math & keyboard guards', () => {
  const list = [{ name: 'a.json' }, { name: 'b.json' }, { name: 'c.json' }]

  it('computes prev/next graph navigation states accurately', () => {
    expect(graphNavState([], null)).toEqual({ index: -1, total: 0, prev: null, next: null })
    expect(graphNavState(list, 'a.json')).toEqual({ index: 0, total: 3, prev: null, next: 'b.json' })
    expect(graphNavState(list, 'b.json')).toEqual({ index: 1, total: 3, prev: 'a.json', next: 'c.json' })
    expect(graphNavState(list, 'c.json')).toEqual({ index: 2, total: 3, prev: 'b.json', next: null })
    expect(graphNavState(list, 'missing.json')).toEqual({ index: -1, total: 3, prev: 'c.json', next: 'a.json' })

    expect(stepGraph(list, 'a.json', -1, false)).toBeNull()
    expect(stepGraph(list, 'a.json', -1, true)).toBe('c.json')
    expect(stepGraph(list, 'c.json', 1, false)).toBeNull()
    expect(stepGraph(list, 'c.json', 1, true)).toBe('a.json')
    expect(stepGraph(list, 'b.json', 1)).toBe('c.json')
  })

  it('centers zoomed viewports on target nodes with clamped finite coordinates', () => {
    const bounds = { x: 0, y: 0, w: 2000, h: 800 }
    const view = { x: 0, y: 0, w: 600, h: 400 }

    // Middle node centers cleanly.
    const mid = panViewToNode({ x: 900, y: 350, w: 200, h: 64 }, view, bounds)
    expect(mid).toEqual({ x: 700, y: 182, w: 600, h: 400 })

    // Far-left node clamps near bounds.x (does not fly far negative).
    const left = panViewToNode({ x: 10, y: 10, w: 180, h: 64 }, view, bounds)
    expect(left.x).toBeGreaterThanOrEqual(-48)
    expect(left.y).toBeGreaterThanOrEqual(-48)

    // Far-right node clamps near bounds.x + bounds.w - view.w.
    const right = panViewToNode({ x: 1800, y: 720, w: 180, h: 64 }, view, bounds)
    expect(right.x).toBeLessThanOrEqual(2000 - 600 + 48)
    expect(right.y).toBeLessThanOrEqual(800 - 400 + 48)

    // Full-fit viewport is preserved cleanly without shift.
    expect(panViewToNode({ x: 900, y: 350, w: 200, h: 64 }, bounds, bounds)).toEqual(bounds)

    // Invalid/NaN inputs still return safe finite rectangles.
    const bad = panViewToNode({ x: Number.NaN, y: 10, w: 100, h: 64 }, { x: 0, y: 0, w: Number.POSITIVE_INFINITY, h: 400 }, bounds)
    expect(Number.isFinite(bad.x) && Number.isFinite(bad.y) && Number.isFinite(bad.w) && Number.isFinite(bad.h)).toBe(true)
  })

  it('guards editable form controls and maps bare viewport keyboard shortcuts', () => {
    expect(isEditableTarget(null)).toBe(false)
    expect(isEditableTarget({ tagName: 'DIV' } as unknown as EventTarget)).toBe(false)
    expect(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'select' } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)).toBe(true)
    expect(isEditableTarget({ tagName: 'SPAN', closest: () => ({}) } as unknown as EventTarget)).toBe(true)

    expect(resolveGraphShortcut('+')).toBe('zoom-in')
    expect(resolveGraphShortcut('=')).toBe('zoom-in')
    expect(resolveGraphShortcut('-')).toBe('zoom-out')
    expect(resolveGraphShortcut('0')).toBe('reset-fit')
    expect(resolveGraphShortcut('Escape')).toBe('clear')
    expect(resolveGraphShortcut('+', { metaKey: true })).toBeNull()
    expect(resolveGraphShortcut('0', { ctrlKey: true })).toBeNull()
    expect(resolveGraphShortcut('Escape', { ctrlKey: true })).toBe('clear')
    expect(resolveGraphShortcut('a')).toBeNull()
  })
})

describe('/loops v2 UI: HUD, quick-switcher, nested-loop bulk controls & static guards', () => {
  it('renders quick-switcher, Prev/Next buttons, run summary pills, Fold/Expand all, sub-loop swatch, and HUD above stage', () => {
    const saga = graph('saga-compensate.json')
    const runs = [mkRun({ run_id: 'r-1', status: 'DELIVERED', final_node: 'compensated' })]
    const explorerHtml = html(createElement(LoopsExplorer, {
      graphs: [...BUNDLED_GRAPHS],
      source: 'bundled',
      initial: 'saga-compensate.json',
      runs,
      asOf: T2,
    }))
    expect(explorerHtml).toContain('data-testid="loops-quick-switcher"')
    expect(explorerHtml).toContain('aria-label="Previous graph"')
    expect(explorerHtml).toContain('aria-label="Next graph"')
    expect(explorerHtml).toContain('aria-label="Jump to loop graph"')
    expect(explorerHtml).toContain('data-testid="loops-run-summary"')
    expect(explorerHtml).toContain('1 recent run · latest DELIVERED')
    expect(explorerHtml).toContain('data-testid="loop-fold-all"')
    expect(explorerHtml).toContain('data-testid="loop-expand-all"')
    expect(explorerHtml).toContain('<li class="k-subloop"><span class="lg-sw" aria-hidden="true"></span>sub-loop</li>')

    // Flat graph without retry loops omits Fold all / Expand all.
    const flatSvg = html(createElement(LoopGraphSvg, { topology: graph('graph-evolve.json'), idPrefix: 'flat', label: 'graph-evolve' }))
    expect(flatSvg).not.toContain('data-testid="loop-fold-all"')
    expect(flatSvg).not.toContain('data-testid="loop-expand-all"')

    // Above-the-fold Selection HUD renders inside .lg-stage-wrap before .lg-stage for both node and edge picks.
    const nodeHud = html(createElement(LoopGraphSvg, {
      topology: saga, idPrefix: 'n', label: 'saga',
      initialSelection: { type: 'node', id: 'inspect_saga' },
    }))
    expect(nodeHud).toContain('data-testid="loop-selection-hud"')
    expect(nodeHud.indexOf('data-testid="loop-selection-hud"')).toBeLessThan(nodeHud.indexOf('class="lg-stage"'))
    expect(nodeHud.indexOf('class="lg-stage"')).toBeLessThan(nodeHud.indexOf('data-testid="loop-inspector"'))
    expect(nodeHud).toContain('aria-label="Close selection HUD"')
    expect(nodeHud).toContain('Center')

    const layout = layoutLoopGraph(saga)
    const firstEdge = layout.edges[0]
    const edgeHud = html(createElement(LoopGraphSvg, {
      topology: saga, idPrefix: 'e', label: 'saga',
      initialSelection: { type: 'edge', id: firstEdge.key },
    }))
    expect(edgeHud).toContain('data-testid="loop-selection-hud"')
    expect(edgeHud).toContain(firstEdge.from)
    expect(edgeHud).toContain(firstEdge.to)
  })

  it('enforces zero hex literals, exact 9 runtime deps, locked Spec 0076 CSS rules, and zero private leaks', () => {
    const LEAK = new RegExp(
      [
        '/' + 'Users/',
        'agent-' + 'notebook',
        '~/\\.her' + 'mes',
        'hill' + '90\\.com',
        'ts\\.n' + 'et',
        '\\b10\\.\\d+\\.\\d+\\.\\d+',
        '\\b100\\.\\d+\\.\\d+\\.\\d+',
        '\\b192\\.168\\.\\d+\\.\\d+',
      ].join('|'),
      'i',
    )
    const changedSrc = [
      'src/lib/loop-explorer-helpers.ts',
      'src/components/LoopsExplorer.tsx',
      'src/components/LoopGraphSvg.tsx',
      'src/styles/loops.css',
    ]
    for (const file of changedSrc) {
      const text = readFileSync(file, 'utf8')
      expect(text, `${file} hex literal`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(LEAK.test(text), `${file} private host/ip leak`).toBe(false)
    }

    const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string> }
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@xterm/addon-fit',
      '@xterm/xterm',
      'lucide-react',
      'marked',
      'next',
      'openid-client',
      'pg',
      'react',
      'react-dom',
      'react-grid-layout',
      'yaml',
    ])

    const css = readFileSync('src/styles/loops.css', 'utf8')
    expect(css).toMatch(/@media \(max-width: 2300px\) \{\s*\.lg \{ grid-template-columns: minmax\(0, 1fr\); \}/)
    expect(css).toMatch(/@media \(max-width: 1600px\) \{\s*\.lx-body \{ grid-template-columns: minmax\(0, 1fr\); \}/)
    expect(css).toContain('@media (max-width: 720px)')
    expect(css).toContain('.lg-edge.r-return .lg-line')

    const svgSrc = readFileSync('src/components/LoopGraphSvg.tsx', 'utf8')
    expect(svgSrc).not.toContain("window.addEventListener('keydown'")
    expect(svgSrc).toContain('onKeyDown={onStageKeyDown}')
    expect(svgSrc).toContain('}, [topology])')
  })
})
