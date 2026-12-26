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
import {
  FloatingStudioDock,
  buildDockAnnotationPayload,
  buildDockPromptPayload,
  formatCssSelector,
  parseChatLayoutIntent,
} from '@/components/studio/FloatingStudioDock'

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

describe('Global bottom-center FloatingStudioDock (SPEC-0102)', () => {
  it('renders bottom-center pill with Pick Element, Draw, agy status, and chat bar', () => {
    const markup = render(
      createElement(FloatingStudioDock, {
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
    expect(annotation?.svg).toContain('<rect')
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
  })
})

describe('Silo subtraction, Shell mount, zero hex literals, and locked deps', () => {
  it('deletes both disconnected silos and mounts FloatingStudioDock globally in Shell.tsx', () => {
    expect(existsSync('src/components/agent-profiles/CustomizeStudio.tsx')).toBe(false)
    expect(existsSync('src/components/studio/StudioPresetsAndWidgets.tsx')).toBe(false)

    const shell = src('src/components/Shell.tsx')
    expect(shell).toContain("import { FloatingStudioDock } from './studio/FloatingStudioDock'")
    expect(shell).toContain('{studioOpen && <FloatingStudioDock />}')
  })

  it('has zero hex color literals in touched src files and zero new npm dependencies', () => {
    const touched = [
      'src/lib/hub-workspace-doc.ts',
      'src/components/Shell.tsx',
      'src/components/studio/PackWidgetBlock.tsx',
      'src/components/studio/FloatingStudioDock.tsx',
      'src/components/studio/HubBlockRenderer.tsx',
      'src/components/studio/HubSelfEditor.tsx',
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
