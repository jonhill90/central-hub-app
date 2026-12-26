// SPEC-0097: In-app Studio presets, live pack widget renderer across all 19 packs,
// 5-tool Studio Layout API persistence/undo fallback, and token-driven theme/density toggles.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  ALLOWED_STUDIO_WIDGET_TYPES,
  MAX_STUDIO_HISTORY,
  STUDIO_PRESETS,
  applyAppearanceAttributes,
  applyRoomOpLocal,
  buildPackWidget,
  buildPresetOps,
  filterPackWidgetGroups,
  resolveQuickThemeMode,
  validateRoomBounds,
  type PackWidgetGroup,
  type StudioRoomWidget,
} from '@/lib/studio-presets'
import { parseStudioView } from '@/lib/page-views'
import { GET as getPackWidgets } from '@/app/api/v1/packs/widgets/route'
import { StudioPresetsAndWidgets } from '@/components/studio/StudioPresetsAndWidgets'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

describe('Studio presets and 5-tool client layout store (SPEC-0097)', () => {
  it('defines valid 12-column presets with allowlisted widget types', () => {
    expect(STUDIO_PRESETS.map((p) => p.id)).toEqual([
      'operator-command',
      'agent-fleet-wall',
      'minimal-focus',
    ])
    for (const preset of STUDIO_PRESETS) {
      expect(preset.widgets.length).toBeGreaterThan(0)
      for (const w of preset.widgets) {
        expect((ALLOWED_STUDIO_WIDGET_TYPES as readonly string[]).includes(w.type)).toBe(true)
        expect(validateRoomBounds(w.x, w.y, w.w, w.h)).toBeNull()
      }
    }
  })

  it('supports add, move/resize, set_props, remove, and bounded undo', () => {
    let widgets: StudioRoomWidget[] = []
    let history: StudioRoomWidget[][] = []

    const add = applyRoomOpLocal(widgets, history, {
      op: 'add_widget',
      widget: {
        id: 'w-docker-1',
        type: 'pack-widget',
        title: 'Docker Summary',
        x: 0,
        y: 0,
        w: 4,
        h: 3,
        props: { pack_id: 'docker', read_only: true },
      },
    })
    expect(add.error).toBeNull()
    expect(add.widgets).toHaveLength(1)
    expect(add.history).toHaveLength(1)
    widgets = add.widgets
    history = add.history

    // Duplicate ID rejected
    const dup = applyRoomOpLocal(widgets, history, {
      op: 'add_widget',
      widget: { ...widgets[0] },
    })
    expect(dup.error).toContain('already exists')

    // Out-of-bounds move rejected
    const badMove = applyRoomOpLocal(widgets, history, {
      op: 'move_resize_widget',
      widget_id: 'w-docker-1',
      x: 10,
      y: 0,
      w: 4,
      h: 3,
    })
    expect(badMove.error).toBe('x + w must be <= 12')

    // Valid move/resize
    const moved = applyRoomOpLocal(widgets, history, {
      op: 'move_resize_widget',
      widget_id: 'w-docker-1',
      x: 4,
      y: 1,
      w: 6,
      h: 4,
    })
    expect(moved.error).toBeNull()
    expect(moved.widgets[0]).toMatchObject({ x: 4, y: 1, w: 6, h: 4 })
    widgets = moved.widgets
    history = moved.history

    // Props update
    const propped = applyRoomOpLocal(widgets, history, {
      op: 'set_widget_props',
      widget_id: 'w-docker-1',
      props: { pack_id: 'docker', read_only: true, pinned: true },
    })
    expect(propped.widgets[0].props.pinned).toBe(true)
    widgets = propped.widgets
    history = propped.history

    // Undo restores previous state
    const undone = applyRoomOpLocal(widgets, history, { op: 'undo_layout' })
    expect(undone.undone).toBe(true)
    expect(undone.widgets[0].props.pinned).toBeUndefined()

    // History bounded at MAX_STUDIO_HISTORY (20)
    let wState: StudioRoomWidget[] = []
    let hState: StudioRoomWidget[][] = []
    for (let i = 0; i < MAX_STUDIO_HISTORY + 5; i += 1) {
      const next = applyRoomOpLocal(wState, hState, {
        op: 'add_widget',
        widget: {
          id: `w-${i}`,
          type: 'stat-strip',
          title: `Stat ${i}`,
          x: 0,
          y: i,
          w: 4,
          h: 1,
          props: {},
        },
      })
      wState = next.widgets
      hState = next.history
    }
    expect(hState).toHaveLength(MAX_STUDIO_HISTORY)
  })

  it('builds valid preset transition op sequences', () => {
    const initial = [...STUDIO_PRESETS[0].widgets]
    const target = STUDIO_PRESETS[2]
    const ops = buildPresetOps(initial, target)
    expect(ops.filter((o) => o.op === 'remove_widget')).toHaveLength(initial.length)
    expect(ops.filter((o) => o.op === 'add_widget')).toHaveLength(target.widgets.length)
  })
})

describe('GET /api/v1/packs/widgets and StudioPresetsAndWidgets rendering (SPEC-0097)', () => {
  it('loads all 19 pack manifests when LOOP_ENGINE_API_URL is unset', async () => {
    const prev = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    try {
      const res = await getPackWidgets()
      expect(res.status).toBe(200)
      const data = (await res.json()) as {
        available: boolean
        source: string
        count: number
        widget_count: number
        packs: PackWidgetGroup[]
      }
      expect(data.available).toBe(true)
      expect(data.source).toBe('pack-manifests')
      expect(data.count).toBe(19)
      expect(data.widget_count).toBeGreaterThanOrEqual(38)
      const ids = data.packs.map((p) => p.pack_id)
      expect(ids).toContain('docker')
      expect(ids).toContain('github')
      expect(ids).toContain('mem0-qdrant')
      expect(ids).toContain('antigravity')
      expect(ids).toContain('hermes')
      for (const pack of data.packs) {
        expect(pack.status).toBe('manifest_ready')
        expect(pack.measured).toBe(false)
      }
    } finally {
      if (prev !== undefined) process.env.LOOP_ENGINE_API_URL = prev
    }
  })

  it('renders presets, live pack picker, arrange controls, and theme/density toggles', async () => {
    const prev = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    let packs: PackWidgetGroup[] = []
    try {
      const data = (await (await getPackWidgets()).json()) as { packs: PackWidgetGroup[] }
      packs = data.packs
    } finally {
      if (prev !== undefined) process.env.LOOP_ENGINE_API_URL = prev
    }

    const filtered = filterPackWidgetGroups(packs, 'docker', 'all')
    expect(filtered.map((p) => p.pack_id)).toEqual(['docker'])

    const added = buildPackWidget(filtered[0], filtered[0].widgets[0], STUDIO_PRESETS[0].widgets)
    expect(added.type).toBe('pack-widget')
    expect(validateRoomBounds(added.x, added.y, added.w, added.h)).toBeNull()

    const markup = html(
      createElement(StudioPresetsAndWidgets, {
        initialWidgets: STUDIO_PRESETS[0].widgets,
        initialPacks: packs,
        initialPackSource: 'pack-manifests',
      }),
    )
    expect(markup).toContain('data-testid="studio-presets-panel"')
    expect(markup).toContain('data-testid="apply-preset-operator-command"')
    expect(markup).toContain('data-testid="apply-preset-agent-fleet-wall"')
    expect(markup).toContain('data-testid="apply-preset-minimal-focus"')
    expect(markup).toContain('data-testid="studio-undo-btn"')
    expect(markup).toContain('data-testid="theme-toggle-group"')
    expect(markup).toContain('data-testid="density-toggle-group"')
    expect(markup).toContain('Hill90 Dark')
    expect(markup).toContain('Light')
    expect(markup).toContain('Comfortable')
    expect(markup).toContain('Compact')
    expect(markup).toContain('data-testid="pack-widgets-grid"')
    expect(markup).toContain('data-pack-id="docker"')
    expect(markup).toContain('data-pack-id="mem0-qdrant"')
    expect(markup).toContain('data-pack-id="antigravity"')
    expect(markup).toContain('data-pack-id="hermes"')
    expect(markup).toContain('19 packs')
    expect(markup).toContain('Move Docker Engine Summary left')
    expect(markup).toContain('Remove Docker Engine Summary')
  })

  it('parses /studio?view=presets and sets theme/density attributes cleanly', () => {
    expect(parseStudioView('presets')).toBe('presets')
    expect(parseStudioView('packs')).toBe('presets')
    expect(parseStudioView('widgets')).toBe('presets')
    expect(resolveQuickThemeMode('hill90')).toBe('hill90')
    expect(resolveQuickThemeMode('light')).toBe('light')

    const attrs = new Map<string, string>()
    const fakeRoot = { setAttribute: (k: string, v: string) => attrs.set(k, v) }
    applyAppearanceAttributes(fakeRoot, 'light', 'compact')
    expect(attrs.get('data-theme-preset')).toBe('light')
    expect(attrs.get('data-theme')).toBe('light')
    expect(attrs.get('data-density')).toBe('compact')

    applyAppearanceAttributes(fakeRoot, 'hill90', 'comfortable')
    expect(attrs.get('data-theme-preset')).toBe('hill90')
    expect(attrs.get('data-theme')).toBe('dark')
    expect(attrs.get('data-density')).toBe('comfortable')
  })
})

describe('SPEC-0097 hygiene, zero hex literals, and locked runtime deps', () => {
  const LEAK = new RegExp(
    ['/' + 'Users/', 'agent-' + 'notebook', '~/\\.hermes', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+'].join('|'),
  )
  const FILES = [
    'src/lib/studio-presets.ts',
    'src/lib/page-views.ts',
    'src/app/api/v1/packs/widgets/route.ts',
    'src/app/api/v1/studio/rooms/[roomId]/layout/route.ts',
    'src/components/studio/StudioPresetsAndWidgets.tsx',
    'src/components/studio/StudioWorkspaceClient.tsx',
    'src/styles/tinker-v2.css',
    '../../docs/specs/0097-in-app-studio-presets-and-pack-widget-renderer.md',
  ]

  it('contains zero hex color literals in src/ files, zero private leaks, and unchanged runtime deps', () => {
    for (const f of FILES) {
      const content = src(f)
      expect(LEAK.test(content), f).toBe(false)
      if (f.startsWith('src/')) {
        expect(content, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      }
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
