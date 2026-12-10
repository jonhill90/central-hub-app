import { BLOCK_CATALOG, type BlockCatalogEntry, type HubBlockType } from './hub-workspace-doc'

/* ============================================================================
   1. Drawing Pad — Tools, History Stack, Arrow Geometry & Safe SVG Export
   ============================================================================ */

export type DrawTool = 'pen' | 'line' | 'arrow' | 'rect' | 'text'
export type StrokeSize = 'S' | 'M' | 'L'

export const STROKE_WIDTHS: Record<StrokeSize, number> = {
  S: 2,
  M: 3.5,
  L: 6,
}

export const TEXT_FONT_SIZES: Record<StrokeSize, number> = {
  S: 12,
  M: 15,
  L: 20,
}

export const DEFAULT_DRAW_COLORS = [
  'var(--accent)',
  'var(--info)',
  'var(--warn)',
  'var(--danger)',
  'var(--owner-accent)',
  'var(--text)',
] as const

export interface DrawPoint {
  x: number
  y: number
}

export interface DrawStroke {
  kind: DrawTool
  color: string
  strokeWidth?: number
  points: DrawPoint[]
  text?: string
}

export interface DrawHistory {
  past: DrawStroke[][]
  present: DrawStroke[]
  future: DrawStroke[][]
}

const VALID_DRAW_TOOLS = new Set<DrawTool>(['pen', 'line', 'arrow', 'rect', 'text'])
const MAX_DRAW_COORD = 100000

function clampDrawCoord(n: number): number {
  const clamped = Math.max(-MAX_DRAW_COORD, Math.min(MAX_DRAW_COORD, n))
  return Math.round(clamped * 10) / 10
}

export function normalizeDrawStrokes(raw: unknown): DrawStroke[] {
  if (!Array.isArray(raw)) return []
  const out: DrawStroke[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const kind = rec.kind as DrawTool
    if (!VALID_DRAW_TOOLS.has(kind)) continue
    const color = typeof rec.color === 'string' && rec.color.trim() ? rec.color.trim() : 'var(--accent)'
    const strokeWidth =
      typeof rec.strokeWidth === 'number' && Number.isFinite(rec.strokeWidth) && rec.strokeWidth > 0
        ? Math.min(24, Math.max(1, rec.strokeWidth))
        : STROKE_WIDTHS.S
    const rawPoints = Array.isArray(rec.points) ? rec.points : []
    const points: DrawPoint[] = []
    for (const pt of rawPoints) {
      if (pt && typeof pt === 'object') {
        const px = Number((pt as Record<string, unknown>).x)
        const py = Number((pt as Record<string, unknown>).y)
        if (Number.isFinite(px) && Number.isFinite(py)) {
          points.push({ x: clampDrawCoord(px), y: clampDrawCoord(py) })
        }
      }
    }
    if (kind === 'text') {
      const text = typeof rec.text === 'string' ? rec.text.trim() : ''
      if (points.length >= 1 && text.length > 0) {
        out.push({ kind, color, strokeWidth, points: [points[0]], text })
      }
    } else if (points.length >= 2) {
      out.push({ kind, color, strokeWidth, points })
    }
  }
  return out
}

export function createDrawHistory(initial: DrawStroke[] = []): DrawHistory {
  return { past: [], present: initial, future: [] }
}

export function pushDrawState(history: DrawHistory, next: DrawStroke[], maxHistory = 50): DrawHistory {
  const past = [...history.past, history.present].slice(-maxHistory)
  return { past, present: next, future: [] }
}

export function undoDrawHistory(history: DrawHistory): DrawHistory {
  if (history.past.length === 0) return history
  const previous = history.past[history.past.length - 1]
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future].slice(0, 50),
  }
}

export function redoDrawHistory(history: DrawHistory): DrawHistory {
  if (history.future.length === 0) return history
  const [next, ...rest] = history.future
  return {
    past: [...history.past, history.present].slice(-50),
    present: next,
    future: rest,
  }
}

export function canUndoDraw(history: DrawHistory): boolean {
  return history.past.length > 0
}

export function canRedoDraw(history: DrawHistory): boolean {
  return history.future.length > 0
}

export interface ArrowGeometry {
  shaftEnd: DrawPoint
  headPoints: string
}

/**
 * Computes arrowhead triangle polygon coordinates and a slightly shortened shaft endpoint
 * so thicker strokes never poke past the arrow tip.
 */
export function computeArrowGeometry(from: DrawPoint, to: DrawPoint, strokeWidth = 2): ArrowGeometry | null {
  if (!Number.isFinite(from.x) || !Number.isFinite(from.y) || !Number.isFinite(to.x) || !Number.isFinite(to.y)) {
    return null
  }
  const fx = clampDrawCoord(from.x)
  const fy = clampDrawCoord(from.y)
  const tx = clampDrawCoord(to.x)
  const ty = clampDrawCoord(to.y)
  const dx = tx - fx
  const dy = ty - fy
  const len = Math.hypot(dx, dy)
  if (!Number.isFinite(len) || len < 2) return null

  const sw = Number.isFinite(strokeWidth) && strokeWidth > 0 ? Math.min(24, Math.max(1, strokeWidth)) : 2
  const ux = dx / len
  const uy = dy / len
  const headLen = Math.min(len * 0.6, Math.max(10, sw * 3.8))
  const headHalfWidth = headLen * 0.45

  const baseX = tx - ux * headLen
  const baseY = ty - uy * headLen

  const leftX = baseX - uy * headHalfWidth
  const leftY = baseY + ux * headHalfWidth
  const rightX = baseX + uy * headHalfWidth
  const rightY = baseY - ux * headHalfWidth

  const r = (n: number) => Math.round(n * 10) / 10
  const shaftEnd = {
    x: r(tx - ux * (headLen * 0.72)),
    y: r(ty - uy * (headLen * 0.72)),
  }
  const headPoints = `${r(tx)},${r(ty)} ${r(leftX)},${r(leftY)} ${r(rightX)},${r(rightY)}`
  return { shaftEnd, headPoints }
}

export function strokeWidthToFontSize(strokeWidth?: number): number {
  if (!strokeWidth || strokeWidth <= STROKE_WIDTHS.S) return TEXT_FONT_SIZES.S
  if (strokeWidth <= STROKE_WIDTHS.M) return TEXT_FONT_SIZES.M
  return TEXT_FONT_SIZES.L
}

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

const TOKEN_FALLBACK_COLORS: Record<string, string> = {
  '--accent': 'mediumseagreen',
  '--info': 'dodgerblue',
  '--warn': 'goldenrod',
  '--danger': 'indianred',
  '--owner-accent': 'mediumpurple',
  '--text': 'whitesmoke',
  '--bg-subtle': 'darkslategray',
}

const SAFE_CSS_COLOR_RE = /^[a-zA-Z0-9(),.%\s/_-]+$/

/**
 * Resolves a CSS custom property token (e.g. `var(--accent)`) into a safe standalone SVG color string
 * without embedding raw hex literals in source or allowing XML attribute injection.
 */
export function resolveSafeSvgColor(color: string, resolver?: (cssVarName: string) => string): string {
  const trimmed = (color || '').trim()
  const varMatch = trimmed.match(/^var\(\s*(--[a-zA-Z0-9-]+)\s*\)$/)
  if (varMatch) {
    const varName = varMatch[1]
    const resolved = resolver?.(varName)?.trim()
    if (resolved && !resolved.includes('<') && !resolved.includes('>') && !resolved.includes('"') && !resolved.includes("'")) {
      return resolved
    }
    return TOKEN_FALLBACK_COLORS[varName] || 'currentColor'
  }
  if (SAFE_CSS_COLOR_RE.test(trimmed) && !trimmed.toLowerCase().includes('url(')) {
    return trimmed
  }
  return 'currentColor'
}

export interface ExportSvgOptions {
  width?: number
  height?: number
  title?: string
  background?: string
  resolveColor?: (cssVarName: string) => string
}

/**
 * Builds a clean, standalone SVG document from DrawStroke items using strict XML escaping
 * (zero raw innerHTML injection).
 */
export function exportDrawingToSvg(strokes: DrawStroke[], options: ExportSvgOptions = {}): string {
  const rawW = typeof options.width === 'number' && Number.isFinite(options.width) ? options.width : 800
  const rawH = typeof options.height === 'number' && Number.isFinite(options.height) ? options.height : 320
  const width = Math.min(16384, Math.max(100, Math.round(rawW)))
  const height = Math.min(16384, Math.max(100, Math.round(rawH)))
  const safeStrokes = normalizeDrawStrokes(strokes)
  const safeTitle = options.title ? escapeXml(options.title) : ''
  const bg = options.background ? escapeXml(resolveSafeSvgColor(options.background, options.resolveColor)) : ''

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
  ]
  if (safeTitle) {
    lines.push(`  <title>${safeTitle}</title>`)
  }
  if (bg) {
    lines.push(`  <rect width="100%" height="100%" fill="${bg}" />`)
  }

  for (const s of safeStrokes) {
    const strokeColor = escapeXml(resolveSafeSvgColor(s.color, options.resolveColor))
    const sw = typeof s.strokeWidth === 'number' && Number.isFinite(s.strokeWidth) && s.strokeWidth > 0 ? s.strokeWidth : STROKE_WIDTHS.S

    if (s.kind === 'rect' && s.points.length >= 2) {
      const [a, b] = s.points
      const x = Math.min(a.x, b.x)
      const y = Math.min(a.y, b.y)
      const w = Math.abs(b.x - a.x)
      const h = Math.abs(b.y - a.y)
      lines.push(
        `  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${strokeColor}" fill-opacity="0.14" stroke="${strokeColor}" stroke-width="${sw}" />`,
      )
    } else if (s.kind === 'line' && s.points.length >= 2) {
      const a = s.points[0]
      const b = s.points[s.points.length - 1]
      lines.push(
        `  <line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${strokeColor}" stroke-width="${sw}" stroke-linecap="round" />`,
      )
    } else if (s.kind === 'arrow' && s.points.length >= 2) {
      const a = s.points[0]
      const b = s.points[s.points.length - 1]
      const geo = computeArrowGeometry(a, b, sw)
      if (geo) {
        lines.push(`  <g>`)
        lines.push(
          `    <line x1="${a.x}" y1="${a.y}" x2="${geo.shaftEnd.x}" y2="${geo.shaftEnd.y}" stroke="${strokeColor}" stroke-width="${sw}" stroke-linecap="round" />`,
        )
        lines.push(`    <polygon points="${geo.headPoints}" fill="${strokeColor}" />`)
        lines.push(`  </g>`)
      }
    } else if (s.kind === 'text' && s.points.length >= 1 && s.text && s.text.trim()) {
      const pt = s.points[0]
      const fontSize = strokeWidthToFontSize(sw)
      const safeText = escapeXml(s.text.trim())
      lines.push(
        `  <text x="${pt.x}" y="${pt.y}" fill="${strokeColor}" font-family="system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="500">${safeText}</text>`,
      )
    } else if (s.kind === 'pen' && s.points.length >= 2) {
      const d = s.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
      lines.push(
        `  <path d="${d}" fill="none" stroke="${strokeColor}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`,
      )
    }
  }

  lines.push('</svg>')
  return lines.join('\n')
}

/* ============================================================================
   2. DataTable — Multi-Column Sorting & RFC 4180 + Formula-Safe CSV Export
   ============================================================================ */

export type DataTableSortKey = 'name' | 'col2' | 'status' | 'detail'
export type SortDirection = 'asc' | 'desc'

export interface DataTableSortState {
  key: DataTableSortKey
  dir: SortDirection
}

export interface DataTableRow {
  name: string
  col2: string
  status: string
  detail: string
  href: string
}

export function nextSortState(current: DataTableSortState, clickedKey: DataTableSortKey): DataTableSortState {
  if (current.key === clickedKey) {
    return { key: clickedKey, dir: current.dir === 'asc' ? 'desc' : 'asc' }
  }
  return { key: clickedKey, dir: 'asc' }
}

export function sortDataTableRows(rows: DataTableRow[], sortKey: DataTableSortKey, sortDir: SortDirection): DataTableRow[] {
  const factor = sortDir === 'asc' ? 1 : -1
  return [...rows].sort((a, b) => {
    const primary = a[sortKey].localeCompare(b[sortKey], undefined, { numeric: true, sensitivity: 'base' })
    if (primary !== 0) return primary * factor
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * factor
  })
}

const FORMULA_TRIGGER_RE = /^[=+\-@\t\r\n]|^[\s\r\n]+[=+\-@]/

/**
 * Escapes a single CSV cell per RFC 4180 and neutralizes spreadsheet formula injection
 * by prefixing a leading single quote when the value begins with `=`, `+`, `-`, `@`, `\t`, or `\r`.
 */
export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value)
  const safe = FORMULA_TRIGGER_RE.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

export function exportDataTableToCsv(rows: DataTableRow[]): string {
  const header = ['Name', 'Type', 'Status', 'Details'].map(escapeCsvCell).join(',')
  const body = rows.map((r) => [r.name, r.col2, r.status, r.detail].map(escapeCsvCell).join(','))
  return [header, ...body].join('\r\n')
}

/* ============================================================================
   3. Slicer — Multi-Select Filter Normalization & Matching (Backward-Compatible)
   ============================================================================ */

export type HubFilterValue = string | string[]
export type HubFilters = Record<string, HubFilterValue>

export function normalizeFilterValues(value: HubFilterValue | undefined): string[] {
  if (!value) return []
  const rawList = Array.isArray(value) ? value : [value]
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of rawList) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.toLowerCase() === 'all') continue
    const lower = trimmed.toLowerCase()
    if (!seen.has(lower)) {
      seen.add(lower)
      result.push(trimmed)
    }
  }
  return result
}

/**
 * Toggles an option within a slicer key's value list.
 * Selecting "All" clears the key (returns undefined).
 * Deselecting the last active option also clears the key (returns undefined).
 */
export function toggleSlicerValue(current: HubFilterValue | undefined, option: string): string[] | undefined {
  const trimmed = option.trim()
  if (!trimmed || trimmed.toLowerCase() === 'all') return undefined
  const existing = normalizeFilterValues(current)
  const lower = trimmed.toLowerCase()
  const idx = existing.findIndex((v) => v.toLowerCase() === lower)
  if (idx >= 0) {
    const next = existing.filter((_, i) => i !== idx)
    return next.length > 0 ? next : undefined
  }
  return [...existing, trimmed]
}

export function isSlicerOptionSelected(current: HubFilterValue | undefined, option: string): boolean {
  const trimmed = option.trim()
  const selected = normalizeFilterValues(current)
  if (trimmed.toLowerCase() === 'all') {
    return selected.length === 0
  }
  const lower = trimmed.toLowerCase()
  return selected.some((v) => v.toLowerCase() === lower)
}

export function hasActiveFilters(filters: HubFilters): boolean {
  return Object.values(filters).some((v) => normalizeFilterValues(v).length > 0)
}

/**
 * Matches a searchable haystack string against active workspace filters:
 * - OR semantics across multiple selected values within the SAME slicer key
 * - AND semantics across DIFFERENT slicer keys
 * Fully backward-compatible with legacy single-string filter values.
 */
export function matchesHubFilters(haystack: string, filters: HubFilters): boolean {
  const lowerHay = haystack.toLowerCase()
  for (const rawVal of Object.values(filters)) {
    const selected = normalizeFilterValues(rawVal)
    if (selected.length === 0) continue
    if (!selected.some((token) => lowerHay.includes(token.toLowerCase()))) {
      return false
    }
  }
  return true
}

export function flattenFilterTokens(filters: HubFilters): string[] {
  const tokens: string[] = []
  for (const rawVal of Object.values(filters)) {
    for (const v of normalizeFilterValues(rawVal)) {
      tokens.push(v.toLowerCase())
    }
  }
  return tokens
}

/* ============================================================================
   4. Column Block Picker — Curated Block Order for Inline Column Insertion
   ============================================================================ */

const PRIORITY_COLUMN_BLOCKS: HubBlockType[] = [
  'KpiStat',
  'DataTable',
  'SlicerBar',
  'MetricChart',
  'DrawingCanvas',
  'MarkdownNote',
]

export function getColumnAddableBlocks(): BlockCatalogEntry[] {
  const priorityMap = new Map<HubBlockType, number>(PRIORITY_COLUMN_BLOCKS.map((t, i) => [t, i]))
  return BLOCK_CATALOG.filter((entry) => entry.type !== 'PageHeader').sort((a, b) => {
    const pa = priorityMap.has(a.type) ? priorityMap.get(a.type)! : 999
    const pb = priorityMap.has(b.type) ? priorityMap.get(b.type)! : 999
    return pa - pb
  })
}

export function slugifyFilename(name: string, fallback: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return slug || fallback
}
