/**
 * Pure Studio layout presets, 5-tool client mirror (SPEC-0091), live Pack Widgets contract (SPEC-0092),
 * and token-driven theme/density helpers (SPEC-0097).
 *
 * Zero hex literals, zero runtime deps, zero private hosts/paths.
 */

import { isLightThemePreset, type HubDensity, type HubThemePreset } from './hub-workspace-doc'

export const ALLOWED_STUDIO_WIDGET_TYPES = [
  'stat-strip',
  'status-list',
  'data-table',
  'markdown-card',
  'chart-line',
  'action-bar',
  'log-tail',
  'pack-widget',
] as const

export type StudioWidgetType = (typeof ALLOWED_STUDIO_WIDGET_TYPES)[number]

export const ALLOWED_STUDIO_OPS = [
  'add_widget',
  'move_resize_widget',
  'remove_widget',
  'set_widget_props',
  'undo_layout',
] as const

export type StudioLayoutOpName = (typeof ALLOWED_STUDIO_OPS)[number]

export const MAX_STUDIO_HISTORY = 20
export const MAX_WIDGETS_PER_ROOM = 40
export const MAX_ROOM_Y = 1000
export const DEFAULT_STUDIO_ROOM_ID = 'studio-main'

export const ROOM_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/

export interface StudioRoomWidget {
  id: string
  type: StudioWidgetType
  title: string
  x: number
  y: number
  w: number
  h: number
  props: Record<string, unknown>
}

export interface StudioRoomLayout {
  room_id: string
  revision: number
  widgets: StudioRoomWidget[]
  history_depth: number
  updated_at: string | null
}

export type StudioLayoutOp =
  | { op: 'add_widget'; widget: StudioRoomWidget }
  | { op: 'move_resize_widget'; widget_id: string; x: number; y: number; w: number; h: number }
  | { op: 'remove_widget'; widget_id: string }
  | { op: 'set_widget_props'; widget_id: string; props: Record<string, unknown> }
  | { op: 'undo_layout' }

export interface PackWidgetSpec {
  id: string
  primitive: string
  title: string
  [key: string]: unknown
}

export interface PackWidgetGroup {
  pack_id: string
  name: string
  version: string
  mode: string | null
  read_only: boolean
  status: 'manifest_ready' | 'live' | string
  measured: boolean
  probe: Record<string, unknown>
  telemetry?: Record<string, unknown> | null
  widgets: PackWidgetSpec[]
  widget_count: number
  /** SPEC-0129: the domain category the Packs (Mods) catalog groups this integration under. */
  category?: string | null
  /** SPEC-0129: always 'integration'; a pack is never an agent skill. */
  kind?: string
  description?: string | null
}

export interface PackWidgetsResponse {
  available: boolean
  source: 'loop-engine' | 'pack-manifests' | 'unavailable'
  status?: 'live' | 'manifest_ready' | 'unavailable'
  measured?: boolean
  packs: PackWidgetGroup[]
  count: number
  widget_count: number
}

export interface StudioPreset {
  id: string
  label: string
  description: string
  roomId: string
  widgets: StudioRoomWidget[]
}

export const STUDIO_PRESETS: readonly StudioPreset[] = [
  {
    id: 'operator-command',
    label: 'Operator Command',
    description: 'Balanced 12-column overview with Docker, GitHub, Kubernetes, and loop activity widgets.',
    roomId: 'studio-main',
    widgets: [
      {
        id: 'preset-docker-stats',
        type: 'pack-widget',
        title: 'Docker Engine Summary',
        x: 0,
        y: 0,
        w: 4,
        h: 3,
        props: { pack_id: 'docker', widget_id: 'engine-stats', primitive: 'stat-strip', read_only: true },
      },
      {
        id: 'preset-github-status',
        type: 'pack-widget',
        title: 'GitHub Activity',
        x: 4,
        y: 0,
        w: 4,
        h: 3,
        props: { pack_id: 'github', widget_id: 'repo-summary', primitive: 'stat-strip', read_only: true },
      },
      {
        id: 'preset-memory-providers-status',
        type: 'pack-widget',
        title: 'Memory Providers',
        x: 8,
        y: 0,
        w: 4,
        h: 3,
        props: { pack_id: 'memory-providers', widget_id: 'memory-stats', primitive: 'stat-strip', read_only: true },
      },
      {
        id: 'preset-k8s-table',
        type: 'data-table',
        title: 'Cluster Workloads',
        x: 0,
        y: 3,
        w: 8,
        h: 4,
        props: { source: 'kubernetes', read_only: true },
      },
      {
        id: 'preset-loop-logs',
        type: 'log-tail',
        title: 'Loop Engine Feed',
        x: 8,
        y: 3,
        w: 4,
        h: 4,
        props: { source: 'loop-engine', lines: 25 },
      },
    ],
  },
  {
    id: 'agent-fleet-wall',
    label: 'Agent Fleet Wall',
    description: 'High-density monitoring layout focused on Antigravity, Hermes, Claude Code, Codex, and local GPU.',
    roomId: 'agent-fleet',
    widgets: [
      {
        id: 'preset-agy-sessions',
        type: 'pack-widget',
        title: 'Antigravity Health',
        x: 0,
        y: 0,
        w: 6,
        h: 4,
        props: { pack_id: 'antigravity', widget_id: 'agy-health', primitive: 'status-list', read_only: true },
      },
      {
        id: 'preset-hermes-fleet',
        type: 'pack-widget',
        title: 'Hermes Sessions',
        x: 6,
        y: 0,
        w: 6,
        h: 4,
        props: { pack_id: 'hermes', widget_id: 'hermes-sessions-table', primitive: 'data-table', read_only: true },
      },
      {
        id: 'preset-gpu-stats',
        type: 'pack-widget',
        title: 'Local GPU Load',
        x: 0,
        y: 4,
        w: 4,
        h: 3,
        props: { pack_id: 'local-gpu', widget_id: 'gpu-stats', primitive: 'stat-strip', read_only: true },
      },
      {
        id: 'preset-throughput-chart',
        type: 'chart-line',
        title: 'Agent Throughput',
        x: 4,
        y: 4,
        w: 8,
        h: 3,
        props: { metric: 'runs_per_hour', window: '24h' },
      },
    ],
  },
  {
    id: 'minimal-focus',
    label: 'Minimal Focus',
    description: 'Distraction-free two-widget room for active deep work and live status at a glance.',
    roomId: 'focus-room',
    widgets: [
      {
        id: 'preset-focus-note',
        type: 'markdown-card',
        title: 'Active Focus Brief',
        x: 0,
        y: 0,
        w: 8,
        h: 4,
        props: { body: 'Current wave signal and verification gate checklist.' },
      },
      {
        id: 'preset-focus-health',
        type: 'stat-strip',
        title: 'System Health',
        x: 8,
        y: 0,
        w: 4,
        h: 4,
        props: { read_only: true },
      },
    ],
  },
] as const

export function toSafeSlug(raw: string, fallback = 'widget'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .slice(0, 64)
  return ROOM_SLUG_RE.test(cleaned) ? cleaned : fallback
}

export function validateRoomBounds(x: number, y: number, w: number, h: number): string | null {
  if (!Number.isInteger(x) || x < 0 || x > 11) return 'x must be an integer between 0 and 11'
  if (!Number.isInteger(y) || y < 0 || y > MAX_ROOM_Y) return `y must be an integer between 0 and ${MAX_ROOM_Y}`
  if (!Number.isInteger(w) || w < 1 || w > 12) return 'w must be an integer between 1 and 12'
  if (!Number.isInteger(h) || h < 1 || h > 24) return 'h must be an integer between 1 and 24'
  if (x + w > 12) return 'x + w must be <= 12'
  return null
}

export function isAllowedWidgetType(value: string): value is StudioWidgetType {
  return (ALLOWED_STUDIO_WIDGET_TYPES as readonly string[]).includes(value)
}

export interface LocalOpResult {
  widgets: StudioRoomWidget[]
  history: StudioRoomWidget[][]
  undone: boolean
  error: string | null
}

/**
 * Pure client-side mirror of `services/loop-engine/src/loop_engine/studio_api.py`
 * for offline/local preview fallback and deterministic unit testing.
 */
export function applyRoomOpLocal(
  current: readonly StudioRoomWidget[],
  history: readonly StudioRoomWidget[][],
  op: StudioLayoutOp,
): LocalOpResult {
  const pushHistory = (next: StudioRoomWidget[]): LocalOpResult => ({
    widgets: next,
    history: [...history.slice(-(MAX_STUDIO_HISTORY - 1)), current.map((w) => ({ ...w, props: { ...w.props } }))],
    undone: false,
    error: null,
  })

  if (op.op === 'add_widget') {
    const w = op.widget
    if (!ROOM_SLUG_RE.test(w.id)) {
      return { widgets: [...current], history: [...history], undone: false, error: 'invalid widget.id' }
    }
    if (!isAllowedWidgetType(w.type)) {
      return { widgets: [...current], history: [...history], undone: false, error: 'invalid widget.type' }
    }
    if (!w.title.trim()) {
      return { widgets: [...current], history: [...history], undone: false, error: 'widget.title is required' }
    }
    const boundsErr = validateRoomBounds(w.x, w.y, w.w, w.h)
    if (boundsErr) {
      return { widgets: [...current], history: [...history], undone: false, error: boundsErr }
    }
    if (current.length >= MAX_WIDGETS_PER_ROOM) {
      return { widgets: [...current], history: [...history], undone: false, error: `room cannot exceed ${MAX_WIDGETS_PER_ROOM} widgets` }
    }
    if (current.some((item) => item.id === w.id)) {
      return { widgets: [...current], history: [...history], undone: false, error: `widget id already exists: ${w.id}` }
    }
    return pushHistory([...current, { ...w, title: w.title.trim(), props: { ...w.props } }])
  }

  if (op.op === 'move_resize_widget') {
    const boundsErr = validateRoomBounds(op.x, op.y, op.w, op.h)
    if (boundsErr) {
      return { widgets: [...current], history: [...history], undone: false, error: boundsErr }
    }
    if (!current.some((item) => item.id === op.widget_id)) {
      return { widgets: [...current], history: [...history], undone: false, error: `widget not found: ${op.widget_id}` }
    }
    return pushHistory(
      current.map((item) => (item.id === op.widget_id ? { ...item, x: op.x, y: op.y, w: op.w, h: op.h } : item)),
    )
  }

  if (op.op === 'remove_widget') {
    const next = current.filter((item) => item.id !== op.widget_id)
    if (next.length === current.length) {
      return { widgets: [...current], history: [...history], undone: false, error: `widget not found: ${op.widget_id}` }
    }
    return pushHistory(next)
  }

  if (op.op === 'set_widget_props') {
    if (!current.some((item) => item.id === op.widget_id)) {
      return { widgets: [...current], history: [...history], undone: false, error: `widget not found: ${op.widget_id}` }
    }
    return pushHistory(
      current.map((item) => (item.id === op.widget_id ? { ...item, props: { ...op.props } } : item)),
    )
  }

  // undo_layout
  if (history.length === 0) {
    return { widgets: [...current], history: [], undone: false, error: null }
  }
  const previous = history[history.length - 1]
  return {
    widgets: previous.map((w) => ({ ...w, props: { ...w.props } })),
    history: history.slice(0, -1),
    undone: true,
    error: null,
  }
}

/** Compute a sequence of 5-tool API ops to replace a room's widgets with a preset. */
export function buildPresetOps(
  current: readonly StudioRoomWidget[],
  preset: StudioPreset,
): StudioLayoutOp[] {
  const removes: StudioLayoutOp[] = current.map((w) => ({ op: 'remove_widget', widget_id: w.id }))
  const adds: StudioLayoutOp[] = preset.widgets.map((w) => ({
    op: 'add_widget',
    widget: { ...w, props: { ...w.props } },
  }))
  return [...removes, ...adds]
}

/** Find the next open row below all existing widgets for adding a new pack widget. */
export function nextOpenY(widgets: readonly StudioRoomWidget[]): number {
  if (widgets.length === 0) return 0
  return Math.min(
    MAX_ROOM_Y,
    Math.max(...widgets.map((w) => w.y + w.h)),
  )
}

/**
 * Trim live grouped undo stack so the sum of steps never exceeds the server's
 * bounded history cap (`MAX_STUDIO_HISTORY = 20`). Drops oldest groups first
 * (and skips any single group larger than `maxSteps`).
 */
export function trimLiveUndoGroups(
  groups: readonly number[],
  maxSteps: number = MAX_STUDIO_HISTORY,
): number[] {
  const kept: number[] = []
  let total = 0
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const n = groups[i]
    if (!Number.isInteger(n) || n <= 0) continue
    if (total + n > maxSteps) break
    kept.push(n)
    total += n
  }
  kept.reverse()
  return kept
}

/**
 * Whether live Undo should be enabled. Once a grouped preset has been evicted by
 * the server's 20-entry history cap and no complete groups remain tracked, refuse
 * falling back to 1-step Undo so partially-evicted presets are never half-reverted.
 */
export function canUndoLive(
  liveUndoGroups: readonly number[],
  historyDepth: number,
  liveUndoEvicted: boolean,
): boolean {
  if (historyDepth <= 0) return false
  if (liveUndoEvicted && liveUndoGroups.length === 0) return false
  return true
}

/** Build a StudioRoomWidget from a pack widget manifest entry with guaranteed unique ID <= 64 chars. */
export function buildPackWidget(
  pack: Pick<PackWidgetGroup, 'pack_id' | 'name' | 'read_only' | 'status' | 'measured'>,
  spec: PackWidgetSpec,
  existing: readonly StudioRoomWidget[],
): StudioRoomWidget {
  const baseId = toSafeSlug(`pw-${pack.pack_id}-${spec.id}`, 'pack-widget')
  const taken = new Set(existing.map((w) => w.id))
  let widgetId = baseId
  let suffix = 2
  while (taken.has(widgetId)) {
    const tail = `-${suffix}`
    const stem = baseId.slice(0, Math.max(1, 64 - tail.length)).replace(/-+$/, '') || 'w'
    widgetId = `${stem}${tail}`
    suffix += 1
  }
  return {
    id: widgetId,
    type: 'pack-widget',
    title: `${pack.name}: ${spec.title}`.slice(0, 120),
    x: 0,
    y: nextOpenY(existing),
    w: spec.primitive === 'data-table' ? 8 : spec.primitive === 'status-list' ? 6 : 4,
    h: spec.primitive === 'data-table' ? 4 : 3,
    props: {
      pack_id: pack.pack_id,
      widget_id: spec.id,
      primitive: spec.primitive,
      read_only: pack.read_only,
      status: pack.status,
      measured: pack.measured,
    },
  }
}

export type QuickThemeMode = 'hill90' | 'light'

export function resolveQuickThemeMode(preset: HubThemePreset): QuickThemeMode {
  return isLightThemePreset(preset) ? 'light' : 'hill90'
}

export function applyAppearanceAttributes(
  root: { setAttribute: (name: string, value: string) => void },
  theme: HubThemePreset,
  density: HubDensity,
): void {
  root.setAttribute('data-theme-preset', theme)
  root.setAttribute('data-theme', isLightThemePreset(theme) ? 'light' : 'dark')
  root.setAttribute('data-density', density)
}

export function filterPackWidgetGroups(
  packs: readonly PackWidgetGroup[],
  query: string,
  activePackId: string,
): PackWidgetGroup[] {
  const q = query.trim().toLowerCase()
  return packs
    .filter((p) => (activePackId === 'all' ? true : p.pack_id === activePackId))
    .map((p) => {
      if (!q) return p
      const packMatch = p.pack_id.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)
      const matchingWidgets = packMatch
        ? p.widgets
        : p.widgets.filter(
            (w) =>
              w.id.toLowerCase().includes(q) ||
              w.title.toLowerCase().includes(q) ||
              w.primitive.toLowerCase().includes(q),
          )
      return { ...p, widgets: matchingWidgets, widget_count: matchingWidgets.length }
    })
    .filter((p) => p.widgets.length > 0)
}
