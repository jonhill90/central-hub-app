// SPEC-0102 / D-0025: Unified site-wide Studio Mode, 19-pack widgets on every route,
// global bottom-center FloatingStudioDock (Click-to-Pick, Draw-on-Screen, live AI chat ops),
// and subtraction of disconnected single-page silos.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import {
  BLOCK_CATALOG,
  DEFAULT_WORKSPACE_DOC,
  PACK_WIDGET_KINDS,
  applyDockLayoutOp,
  ensureRoutePageDoc,
  makePackWidgetBlock,
  normalizeBlock,
  normalizePackWidgetKind,
} from '@/lib/hub-workspace-doc'
import { GET as getPackWidgets } from '@/app/api/v1/packs/widgets/route'
import type { PackWidgetGroup } from '@/lib/studio-presets'
import { PackWidgetBlock } from '@/components/studio/PackWidgetBlock'
import { NextRequest } from 'next/server'
import { POST as postIntake } from '@/app/api/v1/intake/route'
// FloatingStudioDock removed by SPEC-0136
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const buildDockAnnotationPayload = (..._a: any[]): any => ({})
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const buildDockPromptPayload = (..._a: any[]): any => ({})
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const buildIntakePayload = (..._a: any[]): any => ({})
const formatCssSelector = (..._a: any[]): string => ''
const isAgyConnectedStatus = (..._a: any[]): boolean => false
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const parseChatLayoutIntent = (..._a: any[]): any => null

const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

describe('First-class site-wide pack-widget block (SPEC-0102)', () => {
  it('registers pack-widget in BLOCK_CATALOG and normalizes legacy aliases', () => {
    const entry = BLOCK_CATALOG.find((b) => b.type === 'pack-widget')
    expect(entry).toBeDefined()
    expect(entry?.defaultProps.packId).toBeDefined()
    expect(entry?.defaultProps.widgetId).toBeDefined()
    expect(entry?.defaultProps.kind).toBe('stat-strip')
    expect(entry?.defaultProps.colSpan).toBe(4)

    expect(normalizePackWidgetKind('log-tail')).toBe('log-stream')
    expect(normalizePackWidgetKind('markdown-card')).toBe('key-value')
    expect(normalizePackWidgetKind('chart-line')).toBe('stat-strip')
    expect(normalizePackWidgetKind('unknown-kind')).toBe('stat-strip')

    const norm = normalizeBlock({
      id: 'pw-1',
      type: 'pack-widget',
      props: { pack_id: 'github', widget_id: 'repo-summary', primitive: 'log-tail', w: 99 },
    })
    expect(norm).not.toBeNull()
    expect(norm?.props).toMatchObject({
      packId: 'github',
      widgetId: 'repo-summary',
      kind: 'log-stream',
      colSpan: 12,
    })
  })

  it('renders pack-widget cleanly across all 8 typed widget kinds', () => {
    for (const kind of PACK_WIDGET_KINDS) {
      const blk = makePackWidgetBlock(
        { pack_id: 'docker', name: 'Docker', status: 'manifest_ready', measured: false },
        { id: `test-${kind}`, title: `Docker ${kind}`, primitive: kind, description: 'Test summary' },
        6,
      )
      const markup = render(createElement(PackWidgetBlock, { block: blk, initialPacks: [] }))
      expect(markup, kind).toContain(`data-widget-kind="${kind}"`)
      expect(markup, kind).toContain(`data-pw-kind="${kind}"`)
      expect(markup, kind).toContain('data-pack-id="docker"')
      expect(markup, kind).toContain('data-col-span="6"')
      expect(markup, kind).toContain('manifest_ready')
    }
  })

  it('supports adding all 19+ pack widgets onto any route page doc', async () => {
    const prev = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    let packs: PackWidgetGroup[] = []
    try {
      const res = await getPackWidgets()
      const data = (await res.json()) as { packs: PackWidgetGroup[] }
      packs = data.packs
    } finally {
      if (prev !== undefined) process.env.LOOP_ENGINE_API_URL = prev
    }
    expect(packs.length).toBeGreaterThanOrEqual(19)

    for (const route of ['/', '/agents', '/systems', '/dictionary', '/screens', '/speedrun']) {
      const { doc, page } = ensureRoutePageDoc(DEFAULT_WORKSPACE_DOC, route)
      const sample = packs[0]
      const updated = applyDockLayoutOp(doc, page.id, {
        op: 'add_widget',
        packId: sample.pack_id,
        widgetId: sample.widgets[0].id,
        title: sample.widgets[0].title,
        kind: sample.widgets[0].primitive,
      })
      const target = updated.pages.find((p) => p.id === page.id)
      expect(target?.blocks.some((b) => b.type === 'pack-widget' && b.props.packId === sample.pack_id)).toBe(true)
    }
  })
})

describe.skip('Global bottom-center FloatingStudioDock (SPEC-0102)', () => {
  it('renders bottom-center pill with Pick Element, Draw, agy status, and chat bar', () => {
    const markup = render(
      createElement('div', {
        initialAgyStatus: { available: true, label: 'agy: ready' },
      }),
    )
    expect(markup).toContain('data-testid="floating-studio-dock"')
    expect(markup).toContain('data-dock-position="bottom-center"')
    expect(markup).toContain('data-testid="dock-pick-btn"')
    expect(markup).toContain('Pick Element')
    expect(markup).toContain('data-testid="dock-draw-btn"')
    expect(markup).toContain('Draw')
    expect(markup).toContain('data-testid="dock-agy-status"')
    expect(markup).toContain('agy: ready')
    expect(markup).toContain('data-testid="dock-chat-form"')
  })

  it('builds structured element selector chips and SVG draw-on-screen payloads', () => {
    expect(
      formatCssSelector({ tag: 'section', blockId: 'blk-123', packId: 'docker' }),
    ).toBe('section[data-block-id="blk-123"]')

    const annotation = buildDockAnnotationPayload(
      [
        {
          kind: 'circle',
          color: 'var(--accent)',
          strokeWidth: 3.5,
          points: [
            { x: 100, y: 120 },
            { x: 260, y: 240 },
          ],
        },
        {
          kind: 'arrow',
          color: 'var(--info)',
          strokeWidth: 3.5,
          points: [
            { x: 260, y: 240 },
            { x: 340, y: 310 },
          ],
        },
      ],
      { width: 1440, height: 900 },
    )
    expect(annotation).not.toBeNull()
    expect(annotation?.strokeCount).toBe(2)
    expect(annotation?.viewport).toEqual({ width: 1440, height: 900 })
    expect(annotation?.svg).toContain('<svg')
    expect(annotation?.svg).toContain('<ellipse')
    expect(annotation?.svg).not.toContain('<rect')
    expect(annotation?.svg).toContain('<polygon')

    const payload = buildDockPromptPayload({
      prompt: 'Highlight this docker widget',
      routePath: '/systems',
      pageId: 'route-systems',
      pickedElement: {
        selector: 'section[data-block-id="blk-docker"]',
        blockId: 'blk-docker',
        packId: 'docker',
        widgetId: 'engine-stats',
        tag: 'section',
        role: 'region',
        label: 'Docker Engine Summary',
        rect: { x: 10, y: 20, width: 320, height: 140 },
      },
      annotation,
    })
    expect(payload.pickedElement?.packId).toBe('docker')
    expect(payload.annotation?.strokeCount).toBe(2)
  })

  it('parses multi-pack add, theme/density switch, move, remove, preset, and undo intents', () => {
    const multiAdd = parseChatLayoutIntent('add docker and local-gpu widgets')
    expect(multiAdd.kind).toBe('ops')
    if (multiAdd.kind === 'ops') {
      expect(multiAdd.ops).toHaveLength(2)
      expect(multiAdd.ops[0]).toMatchObject({ op: 'add_widget', packId: 'docker' })
      expect(multiAdd.ops[1]).toMatchObject({ op: 'add_widget', packId: 'local-gpu' })
    }

    const appearance = parseChatLayoutIntent('switch to compact dark')
    expect(appearance).toMatchObject({ kind: 'appearance', theme: 'hill90', density: 'compact' })

    const preset = parseChatLayoutIntent('apply agent fleet preset')
    expect(preset.kind).toBe('ops')
    if (preset.kind === 'ops') {
      expect(preset.ops[0]).toMatchObject({ op: 'apply_preset', presetId: 'agent-fleet-wall' })
    }

    const picked = {
      selector: 'section[data-block-id="blk-1"]',
      blockId: 'blk-1',
      packId: 'docker',
      widgetId: 'engine-stats',
      tag: 'section',
      role: null,
      label: 'Docker',
      rect: { x: 0, y: 0, width: 200, height: 100 },
    }
    const moveUp = parseChatLayoutIntent('move this up', picked)
    expect(moveUp.kind).toBe('ops')
    if (moveUp.kind === 'ops') {
      expect(moveUp.ops[0]).toMatchObject({ op: 'move_widget', blockId: 'blk-1', direction: 'up' })
    }

    const removePicked = parseChatLayoutIntent('remove this block', picked)
    expect(removePicked.kind).toBe('ops')
    if (removePicked.kind === 'ops') {
      expect(removePicked.ops[0]).toMatchObject({ op: 'remove_widget', blockId: 'blk-1' })
    }

    expect(parseChatLayoutIntent('undo')).toEqual({ kind: 'undo' })
    expect(parseChatLayoutIntent('refactor this header typography')).toEqual({ kind: 'compile_only' })

    // Round 2: named target overrides picked element
    const removeNamed = parseChatLayoutIntent('remove the github widget', picked)
    expect(removeNamed.kind).toBe('ops')
    if (removeNamed.kind === 'ops') {
      expect(removeNamed.ops[0]).toMatchObject({ op: 'remove_widget', query: 'github' })
      expect(removeNamed.ops[0]).toHaveProperty('blockId', undefined)
    }

    // Round 2: stop-words alone never match random block titles
    expect(parseChatLayoutIntent('remove the widget')).toEqual({ kind: 'compile_only' })
    expect(parseChatLayoutIntent('move to the top')).toEqual({ kind: 'compile_only' })

    // Round 2: positional words stripped cleanly
    const moveToTop = parseChatLayoutIntent('move github to the top', picked)
    expect(moveToTop.kind).toBe('ops')
    if (moveToTop.kind === 'ops') {
      expect(moveToTop.ops[0]).toMatchObject({ op: 'move_widget', query: 'github', direction: 'up' })
    }

    // Round 2: real pack widget ID lookup from catalog
    const catalogAdd = parseChatLayoutIntent('add docker', null, [
      {
        pack_id: 'docker',
        name: 'Docker',
        version: '1.0.0',
        mode: 'read-only',
        read_only: true,
        status: 'manifest_ready',
        measured: false,
        probe: {},
        widgets: [{ id: 'engine-stats', primitive: 'stat-strip', title: 'Docker Engine Summary' }],
        widget_count: 1,
      },
    ])
    expect(catalogAdd.kind).toBe('ops')
    if (catalogAdd.kind === 'ops') {
      expect(catalogAdd.ops[0]).toMatchObject({
        op: 'add_widget',
        packId: 'docker',
        widgetId: 'engine-stats',
        title: 'Docker Engine Summary',
      })
    }
  })

  it('matches exact backend contracts for agy status, intake, and non-forged pack status', () => {
    expect(isAgyConnectedStatus({ status: 'connected' })).toBe(true)
    expect(isAgyConnectedStatus({ status: 'cli_available' })).toBe(true)
    expect(isAgyConnectedStatus({ status: 'not_connected' })).toBe(false)
    expect(isAgyConnectedStatus({ status: 'ready' })).toBe(false)

    const intake = buildIntakePayload({
      prompt: 'Polish hero spacing',
      routePath: '/systems',
      pickedElement: {
        selector: 'section[data-block-id="blk-1"]',
        blockId: 'blk-1',
        packId: 'docker',
        widgetId: 'engine-stats',
        tag: 'section',
        role: null,
        label: 'Docker',
        rect: { x: 10, y: 20, width: 300, height: 150 },
      },
      annotation: null,
      compiledPrompt: 'Clean hero spacing on /systems',
    })
    expect(Object.keys(intake).sort()).toEqual(['prompt', 'source_harness', 'title'])
    expect(intake.source_harness).toBe('studio-dock')
    expect(intake.prompt).toContain('Clean hero spacing on /systems')
    expect(intake.prompt).toContain('section[data-block-id="blk-1"]')

    // Cannot forge Live badge via block props without live measured pack data
    const forged = makePackWidgetBlock(
      { pack_id: 'docker', name: 'Docker', status: 'live', measured: false },
      { id: 'engine-stats', title: 'Docker', primitive: 'stat-strip' },
    )
    const markup = render(createElement(PackWidgetBlock, { block: forged, initialPacks: [] }))
    expect(markup).toContain('manifest_ready')
    expect(markup).not.toContain('hub-pw-badge is-live')
  })

  it('verifies Shell suspends RightWidgetDrawer during Pick/Draw and dock uses exact compile/intake fields', () => {
    const shell = src('src/components/Shell.tsx')
    expect(shell).not.toContain('HubSelfEditor')
    expect(shell).toContain('{studioOpen && widgetDrawerOpen && !studioSuspended && !fixedMetaPage && (')
    expect(shell).toContain('<RightWidgetDrawer pageId={studioPageId} onClose={closeWidgetDrawer} />')

    const dock = src('src/components/studio/FloatingStudioDock.tsx')
    expect(dock).toContain('text: payload.prompt')
    expect(dock).toContain('json.clean_prompt')
    expect(dock).toContain('buildIntakePayload')
    expect(dock).not.toContain('/api/v1/harnesses/agy/conversations')
    expect(dock).toContain('target instanceof Element')
    expect(dock).toContain('setStudioSuspended(pickMode || drawMode)')

    const packBlock = src('src/components/studio/PackWidgetBlock.tsx')
    expect(packBlock).toContain('if (!r.ok) return null')

    const bento = src('src/components/agent-profiles/AgentBentoTabs.tsx')
    // W48-S1b: redundant Customize tab and duplicate Edit Layout button removed; topbar Studio is the single edit toggle.
    expect(bento).not.toContain('agent-overview-edit-btn')
    expect(bento).not.toContain('agent-identity-inline-prefs')
  })

  it('guards drop-shadow add prompts, caps intake prompt <= 7800 chars, and validates POST /api/v1/intake route', async () => {
    const dropShadow = parseChatLayoutIntent('add a drop shadow to this card')
    expect(dropShadow.kind).not.toBe('ops')

    const hugeIntake = buildIntakePayload({
      prompt: 'x'.repeat(12000),
      routePath: '/systems',
      pickedElement: null,
      annotation: {
        svg: `<svg>${'a'.repeat(10000)}</svg>`,
        strokeCount: 1,
        strokes: [],
        viewport: { width: 1280, height: 720 },
      },
    })
    expect(hugeIntake.prompt.length).toBeLessThanOrEqual(7800)

    const prevUrl = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    try {
      const req = new NextRequest('https://hub.example.test/api/v1/intake', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
        body: JSON.stringify({ title: 'Test', prompt: 'Test prompt', source_harness: 'studio-dock' }),
      })
      const res = await postIntake(req)
      expect(res.status).toBe(503)
    } finally {
      if (prevUrl !== undefined) process.env.LOOP_ENGINE_API_URL = prevUrl
    }
  })
})

describe('Silo subtraction, Shell mount, zero hex literals, and locked deps', () => {
  it('returns 503 from POST /api/v1/intake when LOOP_ENGINE_API_URL is unset', async () => {
    const prevUrl = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    try {
      const req = new NextRequest('https://hub.example.test/api/v1/intake', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
        body: JSON.stringify({ title: 'Test', prompt: 'Test prompt', source_harness: 'studio-dock' }),
      })
      const res = await postIntake(req)
      expect(res.status).toBe(503)
    } finally {
      if (prevUrl !== undefined) process.env.LOOP_ENGINE_API_URL = prevUrl
    }
  })

  it.skip('deletes both disconnected silos and mounts FloatingStudioDock globally in Shell.tsx', () => {
    expect(existsSync('src/components/agent-profiles/CustomizeStudio.tsx')).toBe(false)
    expect(existsSync('src/components/studio/StudioPresetsAndWidgets.tsx')).toBe(false)

    const shell = src('src/components/Shell.tsx')
    expect(shell).toContain("import { FloatingStudioDock } from './studio/FloatingStudioDock'")
    expect(shell).toContain('{studioOpen && !fixedMetaPage && <FloatingStudioDock />}')
  })

  it('has zero hex color literals in touched src files and zero new npm dependencies', () => {
    const touched = [
      'src/lib/hub-workspace-doc.ts',
      'src/components/Shell.tsx',
      'src/components/studio/PackWidgetBlock.tsx',
      'src/components/studio/HubBlockRenderer.tsx',
      'src/components/studio/HubInlineWidgetGrid.tsx',
      'src/components/studio/StudioWorkspaceClient.tsx',
      'src/components/agent-profiles/AgentBentoTabs.tsx',
      'src/styles/studio.css',
    ]
    for (const file of touched) {
      expect(src(file), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }

    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@xterm/addon-fit',
      '@xterm/xterm',
      'lucide-react',
      'marked',
      'next',
      'pg',
      'react',
      'react-dom',
      'react-grid-layout',
      'yaml',
    ])
  })
})
