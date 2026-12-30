import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  STROKE_WIDTHS,
  canRedoDraw,
  canUndoDraw,
  computeArrowGeometry,
  createDrawHistory,
  escapeCsvCell,
  escapeXml,
  exportDataTableToCsv,
  exportDrawingToSvg,
  flattenFilterTokens,
  getColumnAddableBlocks,
  isSlicerOptionSelected,
  matchesHubFilters,
  nextSortState,
  normalizeDrawStrokes,
  normalizeFilterValues,
  pushDrawState,
  redoDrawHistory,
  resolveSafeSvgColor,
  sortDataTableRows,
  toggleSlicerValue,
  undoDrawHistory,
  type DataTableRow,
  type DataTableSortState,
  type DrawStroke,
} from '@/lib/studio-widget-helpers'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubBlockRenderer, type BlockEditCallbacks } from '@/components/studio/HubBlockRenderer'
import { HubPageView } from '@/components/studio/HubPageView'
import { HubInlineWidgetGrid } from '@/components/studio/HubInlineWidgetGrid'
import { RightWidgetDrawer } from '@/components/studio/RightWidgetDrawer'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const LIVE_DATA: TinkerLiveData = {
  runningAgents: 2,
  configuredAgents: 4,
  openTasks: 5,
  chatThreads: 3,
  pendingApprovals: 1,
  systemStatus: 'All Go',
  systemDetail: 'c1 · VPS · Lab',
  factCount: 865,
  entityCount: 224,
  noteCount: 3313,
  loopCount: 19,
  agents: [
    { id: 'builder', name: 'Builder', role: 'Code & PR execution', status: 'running' },
    { id: 'verifier', name: 'Verifier', role: 'Diff audit & security review', status: 'idle' },
  ],
  recentRuns: [
    { id: 'run-1', graph: 'pr-review-loop', status: 'done', updatedAt: '2026-12-09T12:00:00Z' },
    { id: 'run-2', graph: 'egress-verify', status: 'running', updatedAt: '2026-12-10T08:00:00Z' },
  ],
  infraNodes: [
    { name: 'c1 Kubernetes', kind: 'Cluster', status: 'live', detail: 'Argo CD · OpenBao · 14 services', href: '/systems' },
    { name: 'VPS Gateway', kind: 'VPS', status: 'live', detail: 'Caddy TLS · Proxy · 7 services', href: '/systems' },
    { name: 'Edge Router', kind: 'Edge', status: 'standby', detail: 'Split DNS · Unbound', href: '/systems' },
  ],
}

describe('DrawingPad helpers: Arrow/Line/Text SVG export & XML escaping', () => {
  it('computes valid arrowhead geometry and skips degenerate zero-length segments', () => {
    expect(computeArrowGeometry({ x: 10, y: 10 }, { x: 10, y: 10 }, 2)).toBeNull()
    const geo = computeArrowGeometry({ x: 10, y: 20 }, { x: 110, y: 20 }, STROKE_WIDTHS.M)
    expect(geo).not.toBeNull()
    expect(geo!.shaftEnd.x).toBeLessThan(110)
    expect(geo!.shaftEnd.y).toBe(20)
    expect(geo!.headPoints).toContain('110,20')
  })

  it('escapes XML special characters (< > & " \') in text nodes and title without raw injection', () => {
    const xssPayload = `<script>alert("xss" & 'evil')</script>`
    expect(escapeXml(xssPayload)).toBe('&lt;script&gt;alert(&quot;xss&quot; &amp; &apos;evil&apos;)&lt;/script&gt;')

    const strokes: DrawStroke[] = [
      { kind: 'pen', color: 'var(--accent)', strokeWidth: STROKE_WIDTHS.S, points: [{ x: 10, y: 10 }, { x: 40, y: 35 }] },
      { kind: 'line', color: 'var(--info)', strokeWidth: STROKE_WIDTHS.M, points: [{ x: 20, y: 20 }, { x: 120, y: 20 }] },
      { kind: 'arrow', color: 'var(--warn)', strokeWidth: STROKE_WIDTHS.L, points: [{ x: 20, y: 60 }, { x: 140, y: 90 }] },
      { kind: 'rect', color: 'var(--danger)', strokeWidth: STROKE_WIDTHS.S, points: [{ x: 50, y: 50 }, { x: 150, y: 120 }] },
      { kind: 'text', color: 'var(--text)', strokeWidth: STROKE_WIDTHS.M, points: [{ x: 30, y: 80 }], text: xssPayload },
    ]

    const svg = exportDrawingToSvg(strokes, {
      width: 640,
      height: 360,
      title: `Arch <Diagram> & "Flow" 'v2'`,
      resolveColor: (v) => (v === '--accent' ? 'rgb(82, 163, 39)' : ''),
    })

    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"')
    expect(svg).toContain('<title>Arch &lt;Diagram&gt; &amp; &quot;Flow&quot; &apos;v2&apos;</title>')
    expect(svg).toContain('<path d="M 10 10 L 40 35"')
    expect(svg).toContain('stroke="rgb(82, 163, 39)"')
    expect(svg).toContain('<line x1="20" y1="20" x2="120" y2="20"')
    expect(svg).toContain('<polygon points=')
    expect(svg).toContain('<rect x="50" y="50" width="100" height="70"')
    expect(svg).toContain('&lt;script&gt;alert(&quot;xss&quot; &amp; &apos;evil&apos;)&lt;/script&gt;')
    expect(svg).not.toContain('<script>')
  })

  it('rejects unsafe color attribute injection in resolveSafeSvgColor', () => {
    expect(resolveSafeSvgColor('red" onload="alert(1)')).toBe('currentColor')
    expect(resolveSafeSvgColor('url(javascript:alert(1))')).toBe('currentColor')
    expect(resolveSafeSvgColor('var(--accent)', () => 'rgb(16, 185, 129)')).toBe('rgb(16, 185, 129)')
    expect(resolveSafeSvgColor('var(--accent)', () => 'red" onclick="x')).toBe('mediumseagreen')
  })

  it('normalizes legacy persisted strokes safely', () => {
    const normalized = normalizeDrawStrokes([
      { kind: 'pen', color: 'var(--accent)', points: [{ x: 1, y: 2 }, { x: 5, y: 6 }] },
      { kind: 'text', color: 'var(--info)', points: [{ x: 12, y: 24 }], text: 'Gateway' },
      { kind: 'invalid', color: 'var(--accent)', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
      { kind: 'text', color: 'var(--info)', points: [{ x: 12, y: 24 }], text: '   ' },
    ])
    expect(normalized).toHaveLength(2)
    expect(normalized[0].strokeWidth).toBe(STROKE_WIDTHS.S)
    expect(normalized[1].text).toBe('Gateway')
  })
})

describe('DrawingPad Undo / Redo history stack', () => {
  it('pushes, undoes, redoes, and clears redo stack on new branch', () => {
    const s1: DrawStroke = { kind: 'line', color: 'var(--accent)', strokeWidth: 2, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] }
    const s2: DrawStroke = { kind: 'arrow', color: 'var(--info)', strokeWidth: 3.5, points: [{ x: 5, y: 5 }, { x: 50, y: 50 }] }
    const s3: DrawStroke = { kind: 'text', color: 'var(--text)', strokeWidth: 6, points: [{ x: 20, y: 20 }], text: 'Node' }

    let h = createDrawHistory([])
    expect(canUndoDraw(h)).toBe(false)
    expect(canRedoDraw(h)).toBe(false)

    h = pushDrawState(h, [s1])
    h = pushDrawState(h, [s1, s2])
    expect(h.present).toHaveLength(2)
    expect(canUndoDraw(h)).toBe(true)
    expect(canRedoDraw(h)).toBe(false)

    h = undoDrawHistory(h)
    expect(h.present).toEqual([s1])
    expect(canRedoDraw(h)).toBe(true)

    h = undoDrawHistory(h)
    expect(h.present).toEqual([])
    expect(canUndoDraw(h)).toBe(false)

    h = redoDrawHistory(h)
    expect(h.present).toEqual([s1])

    // Pushing a new stroke clears the redo future branch
    h = pushDrawState(h, [s1, s3])
    expect(canRedoDraw(h)).toBe(false)
    expect(h.present).toEqual([s1, s3])

    // Clearing is also undoable
    h = pushDrawState(h, [])
    expect(h.present).toEqual([])
    h = undoDrawHistory(h)
    expect(h.present).toEqual([s1, s3])
  })
})

describe('DataTable helpers: multi-column sort & RFC 4180 + formula-safe CSV export', () => {
  const sampleRows: DataTableRow[] = [
    { name: 'VPS Gateway', col2: 'VPS', status: 'live', detail: 'Caddy TLS, proxy', href: '/systems' },
    { name: 'c1 Cluster', col2: 'Cluster', status: 'live', detail: 'Argo "GitOps" engine', href: '/systems' },
    { name: 'Edge DNS', col2: 'Edge', status: 'degraded', detail: 'Unbound\nSplit DNS', href: '/systems' },
  ]

  it('sorts across all 4 visible columns and toggles asc/desc', () => {
    let state: DataTableSortState = { key: 'name', dir: 'asc' }
    expect(sortDataTableRows(sampleRows, state.key, state.dir).map((r) => r.name)).toEqual([
      'c1 Cluster',
      'Edge DNS',
      'VPS Gateway',
    ])

    state = nextSortState(state, 'name')
    expect(state).toEqual({ key: 'name', dir: 'desc' })
    expect(sortDataTableRows(sampleRows, state.key, state.dir).map((r) => r.name)).toEqual([
      'VPS Gateway',
      'Edge DNS',
      'c1 Cluster',
    ])

    const byType = nextSortState(state, 'col2')
    expect(byType).toEqual({ key: 'col2', dir: 'asc' })
    expect(sortDataTableRows(sampleRows, byType.key, byType.dir).map((r) => r.col2)).toEqual(['Cluster', 'Edge', 'VPS'])

    const byStatus = nextSortState(byType, 'status')
    expect(sortDataTableRows(sampleRows, byStatus.key, byStatus.dir).map((r) => r.status)).toEqual(['degraded', 'live', 'live'])

    const byDetailDesc = nextSortState(nextSortState(byStatus, 'detail'), 'detail')
    expect(byDetailDesc).toEqual({ key: 'detail', dir: 'desc' })
    expect(sortDataTableRows(sampleRows, byDetailDesc.key, byDetailDesc.dir)[0].name).toBe('Edge DNS')
  })

  it('escapes RFC 4180 fields and neutralizes formula injection triggers (=, +, -, @, \\t, \\r)', () => {
    expect(escapeCsvCell('plain')).toBe('plain')
    expect(escapeCsvCell('a,b')).toBe('"a,b"')
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""')
    expect(escapeCsvCell('line1\nline2')).toBe('"line1\nline2"')

    expect(escapeCsvCell('=CMD("calc")')).toBe(`"'=CMD(""calc"")"`)
    expect(escapeCsvCell('+1+2')).toBe("'+1+2")
    expect(escapeCsvCell('-2+3')).toBe("'-2+3")
    expect(escapeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)")
    expect(escapeCsvCell('\t=1+1')).toBe("'\t=1+1")
    expect(escapeCsvCell('\r=1+1')).toBe(`"'\r=1+1"`)
    expect(escapeCsvCell('  =1+1')).toBe("'  =1+1")

    const csv = exportDataTableToCsv([
      { name: '=HYPERLINK("https://evil.example")', col2: 'Cluster,Core', status: '+live', detail: 'Line "1"\nLine 2', href: '/' },
    ])
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe('Name,Type,Status,Details')
    expect(lines[1]).toBe(`"'=HYPERLINK(""https://evil.example"")","Cluster,Core",'+live,"Line ""1""\nLine 2"`)
  })
})

describe('Slicer multi-select filter logic & backward compatibility', () => {
  it('toggles multiple values per key, clears on All or last deselection, and stays backward-compatible with single-string values', () => {
    expect(normalizeFilterValues(undefined)).toEqual([])
    expect(normalizeFilterValues('All')).toEqual([])
    expect(normalizeFilterValues('c1')).toEqual(['c1'])
    expect(normalizeFilterValues(['c1', 'VPS', 'c1', 'All'])).toEqual(['c1', 'VPS'])

    let val = toggleSlicerValue(undefined, 'c1')
    expect(val).toEqual(['c1'])
    val = toggleSlicerValue(val, 'VPS')
    expect(val).toEqual(['c1', 'VPS'])
    expect(isSlicerOptionSelected(val, 'c1')).toBe(true)
    expect(isSlicerOptionSelected(val, 'vps')).toBe(true)
    expect(isSlicerOptionSelected(val, 'All')).toBe(false)

    // Deselect one
    val = toggleSlicerValue(val, 'c1')
    expect(val).toEqual(['VPS'])

    // Deselect last clears the key
    val = toggleSlicerValue(val, 'VPS')
    expect(val).toBeUndefined()
    expect(isSlicerOptionSelected(val, 'All')).toBe(true)

    // Clicking All clears multi-select immediately
    expect(toggleSlicerValue(['c1', 'VPS'], 'All')).toBeUndefined()
  })

  it('uses OR semantics within one slicer key and AND semantics across different slicer keys', () => {
    const multiSameKey = { env: ['c1', 'VPS'] }
    expect(matchesHubFilters('c1 Kubernetes Cluster live', multiSameKey)).toBe(true)
    expect(matchesHubFilters('VPS Gateway live', multiSameKey)).toBe(true)
    expect(matchesHubFilters('Edge Router degraded', multiSameKey)).toBe(false)

    // Legacy single-string value still works identically
    expect(matchesHubFilters('c1 Kubernetes Cluster live', { env: 'c1' })).toBe(true)
    expect(matchesHubFilters('VPS Gateway live', { env: 'c1' })).toBe(false)

    // Multi-key AND + per-key OR
    const multiKey = { env: ['c1', 'VPS'], status: 'live' }
    expect(matchesHubFilters('VPS Gateway live', multiKey)).toBe(true)
    expect(matchesHubFilters('VPS Gateway degraded', multiKey)).toBe(false)
    expect(flattenFilterTokens(multiKey)).toEqual(['c1', 'vps', 'live'])
  })
})

describe('Studio widgets SSR rendering, ColumnBlockPicker & Studio ergonomics', () => {
  it('renders DrawingPadWidget with Pen, Line, Arrow, Box, Text, S/M/L widths, Undo/Redo, and Export SVG', () => {
    const h = html(
      createElement(HubBlockRenderer, {
        block: { id: 'draw-1', type: 'DrawingCanvas', props: { title: 'Test Pad', height: 260 } },
        liveData: LIVE_DATA,
      }),
    )
    expect(h).toContain('Pen')
    expect(h).toContain('Line')
    expect(h).toContain('Arrow')
    expect(h).toContain('Box')
    expect(h).toContain('Text')
    expect(h).toContain('aria-label="Stroke width S"')
    expect(h).toContain('aria-label="Stroke width M"')
    expect(h).toContain('aria-label="Stroke width L"')
    expect(h).toContain('aria-label="Undo drawing action"')
    expect(h).toContain('aria-label="Redo drawing action"')
    expect(h).toContain('aria-label="Export SVG"')
    expect(h).toContain('puck-swatch-btn')
  })

  it('renders DataTableWidget with aria-sort on all 4 columns, Export CSV button, and mobile horizontal scroll wrapper', () => {
    const h = html(
      createElement(HubBlockRenderer, {
        block: { id: 'tbl-1', type: 'DataTable', props: { title: 'Infrastructure Inventory', source: 'infra', showSearch: 'yes' } },
        liveData: LIVE_DATA,
      }),
    )
    expect(h).toContain('aria-sort="ascending"')
    expect(h.match(/aria-sort="/g)).toHaveLength(4)
    expect(h).toContain('aria-label="Export Infrastructure Inventory CSV"')
    expect(h).toContain('hub-table-scroll')
    expect(h).toContain('hub-data-table')
    expect(h).toContain('min-w-[560px]')
    expect(h).toContain('min-w-[200px]')
  })

  it('renders SlicerWidget with aria-pressed pills and ColumnBlockPicker trigger in edit mode', () => {
    const slicerHtml = html(
      createElement(HubBlockRenderer, {
        block: { id: 'sl-1', type: 'SlicerBar', props: { label: 'Platform', filterKey: 'env', optionsCsv: 'All, c1, VPS' } },
        liveData: LIVE_DATA,
      }),
    )
    expect(slicerHtml).toContain('aria-label="Platform multi-select filter"')
    expect(slicerHtml).toContain('aria-pressed="true"')

    const editCallbacks: BlockEditCallbacks = {
      selectedId: null,
      onSelect: () => {},
      onMove: () => {},
      onDuplicate: () => {},
      onDelete: () => {},
      onAddInColumn: () => {},
    }
    const colsHtml = html(
      createElement(HubBlockRenderer, {
        block: { id: 'cols-1', type: 'Columns', props: { columns: 2, gap: 'md' }, slots: [[], []] },
        liveData: LIVE_DATA,
        edit: editCallbacks,
      }),
    )
    expect(colsHtml).toContain('aria-haspopup="menu"')
    expect(colsHtml).toContain('Add widget to Col 1')
    expect(colsHtml).toContain('Add widget to Col 2')

    const addable = getColumnAddableBlocks().map((b) => b.type)
    expect(addable.slice(0, 6)).toEqual(['KpiStat', 'DataTable', 'SlicerBar', 'MetricChart', 'DrawingCanvas', 'MarkdownNote'])
    expect(addable).not.toContain('PageHeader')
  })

  it('renders the unified inline widget grid and right widget drawer and preserves Spec 0080/0081 hooks', () => {
    const gridHtml = html(createElement(HubInlineWidgetGrid, {
      page: { id: 'studio-overview', slug: 'studio-overview', name: 'Studio Overview', kind: 'dashboard', blocks: [] },
      liveData: LIVE_DATA,
      editable: true,
    }))
    expect(gridHtml).toContain('data-testid="hub-inline-widget-grid"')
    expect(gridHtml).toContain('Add Widget')

    const drawerHtml = html(createElement(RightWidgetDrawer, { pageId: 'studio-overview', onClose: () => {} }))
    expect(drawerHtml).toContain('data-testid="right-widget-drawer"')

    const pageServer = html(
      createElement(HubPageView, {
        pageId: 'studio-overview',
        liveData: LIVE_DATA,
        showDashboardTabs: true,
        sync: { server: true, canWrite: true },
      }),
    )
    expect(pageServer).toContain('data-testid="studio-sync"')
    expect(pageServer).toContain('Loading from c1…')

    const pageLocal = html(
      createElement(HubPageView, {
        pageId: 'studio-overview',
        liveData: LIVE_DATA,
        showDashboardTabs: true,
      }),
    )
    expect(pageLocal).toContain('data-testid="studio-sync"')
    expect(pageLocal).toContain('Local browser only')

    expect(src('src/components/studio/HubWorkspaceProvider.tsx')).toContain("'X-Central-Hub-Action': '1'")
  })
})

describe('CSS swatch scoping, zero hex literals, zero private leaks, and locked deps', () => {
  const LEAK = new RegExp(
    ['/' + 'Users/', 'agent-' + 'notebook', '~/\\.hermes', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'),
  )
  const CHANGED_SRC_FILES = [
    'src/lib/studio-widget-helpers.ts',
    'src/components/studio/HubBlockRenderer.tsx',
    'src/components/studio/HubInlineWidgetGrid.tsx',
    'src/components/studio/RightWidgetDrawer.tsx',
    'src/components/studio/HubWorkspaceProvider.tsx',
    'src/styles/tinker-v2.css',
  ]

  it('scopes .puck-swatch-btn for both view mode and Edit in Studio', () => {
    const css = src('src/styles/tinker-v2.css')
    expect(css).toContain('.puck-swatch-btn,')
    expect(css).toContain('.hub-puck-render .puck-swatch-btn,')
    expect(css).toContain('.hub-studio-canvas .puck-swatch-btn')
    expect(css).toContain('.hub-col-picker')
    expect(css).toContain('.hub-data-table')
  })

  it('contains zero hex literals in changed src/ files, zero private leaks, and exact 9 runtime deps', () => {
    for (const f of CHANGED_SRC_FILES) {
      const content = src(f)
      expect(content, `${f} hex literal check`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(LEAK.test(content), `${f} private leak check`).toBe(false)
    }
    const pkg = JSON.parse(src('package.json'))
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
  })
})
