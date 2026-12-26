// SPEC-0097: In-app Studio presets, live pack widget renderer across all 19 packs,
// 5-tool Studio Layout API persistence/undo fallback, and token-driven theme/density toggles.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  ALLOWED_STUDIO_WIDGET_TYPES,
  MAX_STUDIO_HISTORY,
  STUDIO_PRESETS,
  applyAppearanceAttributes,
  applyRoomOpLocal,
  buildPackWidget,
  buildPresetOps,
  canUndoLive,
  filterPackWidgetGroups,
  resolveQuickThemeMode,
  trimLiveUndoGroups,
  validateRoomBounds,
  type PackWidgetGroup,
  type StudioRoomWidget,
} from '@/lib/studio-presets'
import { parseStudioView } from '@/lib/page-views'
import { GET as getPackWidgets } from '@/app/api/v1/packs/widgets/route'
import { roomLayoutRequest } from '@/lib/studio-room-control'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { loadConfig } from '@/lib/auth/config'
import { SESSION_COOKIE } from '@/lib/auth/guard'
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

  it('keeps buildPackWidget IDs unique and <= 64 chars even when base ID is max length', () => {
    const longPack = {
      pack_id: 'a'.repeat(40),
      name: 'Long Pack',
      read_only: true,
      status: 'manifest_ready',
      measured: false,
    }
    const longSpec = { id: 'b'.repeat(40), primitive: 'stat-strip', title: 'Long Widget' }
    const existing: StudioRoomWidget[] = []
    for (let i = 0; i < 4; i += 1) {
      const w = buildPackWidget(longPack, longSpec, existing)
      expect(w.id.length).toBeLessThanOrEqual(64)
      expect(existing.some((x) => x.id === w.id)).toBe(false)
      existing.push(w)
    }
  })

  it('trims live grouped undo stack and blocks undo past evicted groups', () => {
    expect(trimLiveUndoGroups([5, 9, 9])).toEqual([9, 9])
    expect(trimLiveUndoGroups([4, 6, 10])).toEqual([4, 6, 10])
    expect(trimLiveUndoGroups([1, 21])).toEqual([])
    expect(trimLiveUndoGroups([0, -2, 3, 5])).toEqual([3, 5])

    // Simulate 3 x 9-step presets: first 9-step group evicted, remaining two complete groups kept.
    const afterThree = trimLiveUndoGroups([9, 9, 9])
    expect(afterThree).toEqual([9, 9])
    expect(canUndoLive(afterThree, 20, true)).toBe(true)
    // After undoing both tracked groups, 2 evicted steps remain on server: Undo must stay disabled.
    expect(canUndoLive([], 2, true)).toBe(false)
    // Without eviction, falling back to 1-step Undo is still allowed.
    expect(canUndoLive([], 2, false)).toBe(true)
    expect(canUndoLive([1], 0, false)).toBe(false)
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
  it('aligns preset pack widget IDs with real pack manifests', async () => {
    const prev = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    try {
      const data = (await (await getPackWidgets()).json()) as { packs: PackWidgetGroup[] }
      const byPack = new Map(data.packs.map((p) => [p.pack_id, new Set(p.widgets.map((w) => w.id))]))
      for (const preset of STUDIO_PRESETS) {
        for (const w of preset.widgets) {
          if (w.type === 'pack-widget') {
            const pid = String(w.props.pack_id)
            const wid = String(w.props.widget_id)
            expect(byPack.get(pid)?.has(wid), `${preset.id}: ${pid}/${wid}`).toBe(true)
          }
        }
      }
    } finally {
      if (prev !== undefined) process.env.LOOP_ENGINE_API_URL = prev
    }
  })
})

describe('POST /api/v1/studio/rooms/[roomId]/layout security gates (SPEC-0097)', () => {
  const SECRET = 'test-oidc-client-secret-0123456789'
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'hub-w33-s2-'))
  const secretFile = path.join(tmpDir, 'client-secret')
  const tokenFile = path.join(tmpDir, 'loop-token')
  writeFileSync(secretFile, SECRET)
  writeFileSync(tokenFile, 'loop-secret-token\n')
  const ENV = {
    HUB_AUTH: 'oidc',
    HUB_PUBLIC_URLS: 'https://hub.example.test',
    HUB_OIDC_ISSUER: 'https://idp.example.test/realms/lab',
    HUB_OIDC_CLIENT_ID: 'central-hub-app',
    HUB_OIDC_CLIENT_SECRET_FILE: secretFile,
    LOOP_ENGINE_API_URL: 'https://loop.example.test',
    LOOP_ENGINE_API_TOKEN_FILE: tokenFile,
    LOOP_ENGINE_ADMIN_GROUPS: 'lab-admins',
  }
  const makeCookie = (groups: string[]) => {
    const cfg = loadConfig(ENV)
    if (cfg.mode !== 'oidc') throw new Error('expected oidc config')
    const exp = Math.floor(Date.now() / 1000) + 600
    const token = seal({ sub: 'alice', name: 'Alice', groups, exp }, deriveKey(cfg, 'session'))
    return `${SESSION_COOKIE}=${token}`
  }
  const makePost = (headers: Record<string, string>, body: unknown = { op: 'undo_layout' }) =>
    new Request('https://hub.example.test/api/v1/studio/rooms/studio-main/layout', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })

  it('rejects missing action header, cross-origin, unauthenticated, non-admin, bad room, and bad op', async () => {
    const unconfigured = await roomLayoutRequest(makePost({ 'x-central-hub-action': '1' }), 'POST', 'studio-main', { env: {} })
    expect(unconfigured.status).toBe(503)

    const noHeader = await roomLayoutRequest(makePost({ origin: 'https://hub.example.test' }), 'POST', 'studio-main', { env: ENV })
    expect(noHeader.status).toBe(403)
    expect(noHeader.body.reason).toBe('forbidden_cross_origin')

    const crossOrigin = await roomLayoutRequest(
      makePost({ 'x-central-hub-action': '1', origin: 'https://evil.example.test' }),
      'POST',
      'studio-main',
      { env: ENV },
    )
    expect(crossOrigin.status).toBe(403)

    const noAuth = await roomLayoutRequest(
      makePost({ 'x-central-hub-action': '1', origin: 'https://hub.example.test' }),
      'POST',
      'studio-main',
      { env: ENV },
    )
    expect(noAuth.status).toBe(401)

    const viewer = await roomLayoutRequest(
      makePost({ 'x-central-hub-action': '1', origin: 'https://hub.example.test', cookie: makeCookie(['lab-viewers']) }),
      'POST',
      'studio-main',
      { env: ENV },
    )
    expect(viewer.status).toBe(403)
    expect(viewer.body.reason).toBe('forbidden_admin_required')

    const badRoom = await roomLayoutRequest(
      makePost({ 'x-central-hub-action': '1', origin: 'https://hub.example.test', cookie: makeCookie(['lab-admins']) }),
      'POST',
      '../escape',
      { env: ENV },
    )
    expect(badRoom.status).toBe(400)

    const badOp = await roomLayoutRequest(
      makePost({ 'x-central-hub-action': '1', origin: 'https://hub.example.test', cookie: makeCookie(['lab-admins']) }, { op: 'exec_shell' }),
      'POST',
      'studio-main',
      { env: ENV },
    )
    expect(badOp.status).toBe(400)
  })

  it('forwards admin POST using LOOP_ENGINE_API_TOKEN_FILE Bearer token and X-Central-Hub-Actor', async () => {
    let seenAuth = ''
    let seenActor = ''
    const res = await roomLayoutRequest(
      makePost({ 'x-central-hub-action': '1', origin: 'https://hub.example.test', cookie: makeCookie(['lab-admins']) }),
      'POST',
      'studio-main',
      {
        env: ENV,
        readFile: () => Buffer.from('loop-secret-token\n'),
        fetchFn: async (_url, init) => {
          const hdrs = (init?.headers ?? {}) as Record<string, string>
          seenAuth = hdrs.authorization ?? ''
          seenActor = hdrs['x-central-hub-actor'] ?? ''
          return new Response(
            JSON.stringify({ room_id: 'studio-main', revision: 2, widgets: [], history_depth: 1, undone: true }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        },
      },
    )
    expect(res.status).toBe(200)
    expect(res.body.available).toBe(true)
    expect(seenAuth).toBe('Bearer loop-secret-token')
    expect(seenActor).toMatch(/^web:/)
  })
})

describe('SPEC-0097 hygiene, zero hex literals, and locked runtime deps', () => {
  const LEAK = new RegExp(
    ['/' + 'Users/', 'agent-' + 'notebook', '~/\\.hermes', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+'].join('|'),
  )
  const FILES = [
    'src/lib/studio-presets.ts',
    'src/lib/studio-room-control.ts',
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
