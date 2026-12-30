'use client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { usePathname } from 'next/navigation'
import {
  ChevronDown,
  ChevronUp,
  Circle,
  Code2,
  Copy,
  Crosshair,
  GitCompare,
  LayoutGrid,
  MoveUpRight,
  PenTool,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'
import {
  applyDockLayoutOp,
  ensureRoutePageDoc,
  isNativeStudioPath,
  makePackWidgetBlock,
  resolveStudioPageIdForPath,
  type DockLayoutOp,
  type HubBlock,
} from '@/lib/hub-workspace-doc'
import { DEFAULT_STUDIO_ROOM_ID, STUDIO_PRESETS, type StudioPreset } from '@/lib/studio-presets'
import {
  DEFAULT_DRAW_COLORS,
  STROKE_WIDTHS,
  canUndoDraw,
  computeArrowGeometry,
  createDrawHistory,
  escapeXml,
  pushDrawState,
  resolveSafeSvgColor,
  undoDrawHistory,
  type DrawHistory,
  type DrawPoint,
} from '@/lib/studio-widget-helpers'
import type { PackWidgetGroup } from '@/lib/studio-presets'
import { usePackWidgetsCatalog } from './PackWidgetBlock'
import { useHubWorkspace } from './HubWorkspaceProvider'
import { dispatchAgyTurn, dispatchHarnessTurn } from '@/components/agent-profiles/agyClient'
import { PREFERENCES_UPDATED_EVENT } from '@/components/control/TasteConstraintDeck'
import { DevMockToggle } from '@/components/control/DevMockContext'
import { ACTIVE_JOB_STATUSES, StudioEditJobPanel, type StudioEditJob } from './StudioEditJobPanel'

export type DockDrawTool = 'pen' | 'circle' | 'rect' | 'arrow'

export interface PickedElementInfo {
  selector: string
  blockId: string | null
  packId: string | null
  widgetId: string | null
  tag: string
  role: string | null
  label: string
  rect: { x: number; y: number; width: number; height: number }
  id?: string | null
  text?: string
  componentName?: string | null
  outerHtml?: string
}

export interface ScreenWidgetSummary {
  id: string
  type: string
  title: string
  packId?: string
  widgetId?: string
}

export interface ScreenContextSnapshot {
  routePath: string
  pageId: string
  pageTitle: string
  widgetCount: number
  widgets: ScreenWidgetSummary[]
  viewport: { width: number; height: number }
  annotationCount: number
}

export interface ScreenAnnotationStroke {
  kind: DockDrawTool
  color: string
  strokeWidth: number
  points: DrawPoint[]
}

export interface ScreenAnnotationPayload {
  svg: string
  strokeCount: number
  strokes: ScreenAnnotationStroke[]
  viewport: { width: number; height: number }
}

export interface DockPromptPayload {
  prompt: string
  routePath: string
  pageId: string
  pickedElement: PickedElementInfo | null
  annotation: ScreenAnnotationPayload | null
}

export type ParsedDockChatIntent =
  | { kind: 'undo' }
  | { kind: 'appearance'; theme?: 'hill90' | 'hill90-light'; density?: 'comfortable' | 'compact'; summary: string }
  | { kind: 'ops'; ops: DockLayoutOp[]; roomOps: Record<string, unknown>[]; summary: string }
  | { kind: 'compile_only' }

interface AgyStatusSnapshot {
  available: boolean
  label: string
}

type MultiHarnessId = 'antigravity' | 'hermes' | 'openclaw'

interface MultiHarnessEntry {
  id: MultiHarnessId
  label: string
  status: string
  available: boolean
  workers_online: number
}

interface StudioDiffFile {
  path: string
  status: string
}

interface StudioDiffState {
  remote?: boolean
  prUrl?: string
  enabled: boolean
  branch?: string
  files: StudioDiffFile[]
  diff: string
  stat?: string
  truncated?: boolean
}

const DEFAULT_STUDIO_DIFF: StudioDiffState = {
  enabled: false,
  files: [],
  diff: '',
}

const MULTI_HARNESS_DEFAULTS: MultiHarnessEntry[] = [
  { id: 'antigravity', label: 'Antigravity', status: 'offline', available: false, workers_online: 0 },
  { id: 'hermes', label: 'Hermes', status: 'offline', available: false, workers_online: 0 },
  { id: 'openclaw', label: 'OpenClaw', status: 'offline', available: false, workers_online: 0 },
]

const LOCAL_DOCK_ROOM_KEY = 'central_hub_dock_room_v1_'

function sanitizeCssIdent(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '')
}

export function formatCssSelector(meta: {
  tag: string
  id?: string | null
  blockId?: string | null
  packId?: string | null
  testId?: string | null
  classNames?: string[]
}): string {
  const tag = (meta.tag || 'div').toLowerCase()
  if (meta.blockId) return `${tag}[data-block-id="${sanitizeCssIdent(meta.blockId)}"]`
  if (meta.packId) return `${tag}[data-pack-id="${sanitizeCssIdent(meta.packId)}"]`
  if (meta.testId) return `${tag}[data-testid="${sanitizeCssIdent(meta.testId)}"]`
  if (meta.id) return `#${sanitizeCssIdent(meta.id)}`
  const cls = (meta.classNames ?? []).filter((c) => c && /^[a-zA-Z0-9_-]+$/.test(c)).slice(0, 2)
  return cls.length > 0 ? `${tag}.${cls.join('.')}` : tag
}

export function isValidReactComponentName(name: string | null | undefined): name is string {
  return Boolean(name && /^[A-Z][A-Za-z0-9_]{2,}$/.test(name))
}

export function extractReactComponentHint(el: HTMLElement): string | null {
  try {
    const rec = el as unknown as Record<string, unknown>
    const fiberKey = Object.keys(rec).find(
      (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'),
    )
    if (!fiberKey) return null
    let fiber = rec[fiberKey] as { type?: unknown; return?: unknown } | null | undefined
    let depth = 0
    while (fiber && depth < 16) {
      const t = fiber.type
      if (typeof t === 'function') {
        const name = (t as { displayName?: string; name?: string }).displayName || t.name
        if (isValidReactComponentName(name)) return name
      } else if (t && typeof t === 'object') {
        const obj = t as { displayName?: string; render?: { displayName?: string; name?: string } }
        const name = obj.displayName || obj.render?.displayName || obj.render?.name
        if (isValidReactComponentName(name)) return name
      }
      fiber = fiber.return as { type?: unknown; return?: unknown } | null | undefined
      depth += 1
    }
  } catch {
    return null
  }
  return null
}

function truncateLabel(value: string, maxLen = 32): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

function findNearestWidgetTitle(el: HTMLElement): string | null {
  try {
    const directAttr = el.closest('[data-widget-title]')?.getAttribute('data-widget-title')
    if (directAttr && directAttr.trim()) return truncateLabel(directAttr, 40)
    const container = el.closest('[data-block-id], [data-studio-block-id], [data-pack-id], section, article, .sfh-card')
    const heading = container?.querySelector('[data-widget-title], .sfh-head, h1, h2, h3')
    if (heading) {
      const attrTitle = heading.getAttribute('data-widget-title')
      const textTitle = attrTitle || heading.textContent || ''
      if (textTitle.trim()) return truncateLabel(textTitle, 40)
    }
  } catch {
    return null
  }
  return null
}

export function formatPickedElementHumanLabel(el: {
  tag: string
  role?: string | null
  label?: string
  text?: string
  componentName?: string | null
  selector: string
}): string {
  if (el.label === '[REDACTED]' || el.text === '[REDACTED]') return '[REDACTED]'
  const validComponent = isValidReactComponentName(el.componentName) ? el.componentName : null
  const snippet = (el.text || el.label || '').replace(/\s+/g, ' ').trim()
  if (validComponent && snippet && snippet !== validComponent) {
    return `${validComponent} "${truncateLabel(snippet, 32)}"`
  }
  if (validComponent) return validComponent
  if (el.label && el.label.trim() && el.label.trim() !== el.tag && el.label.trim() !== el.selector) {
    return truncateLabel(el.label, 40)
  }
  if (snippet && snippet !== el.tag) return `"${truncateLabel(snippet, 32)}"`
  return el.role || el.tag || el.selector
}

function redactSensitiveOuterHtml(rawHtml: string): string {
  return rawHtml
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b(value|data-token|data-secret|data-api-key|data-password)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '$1="[REDACTED]"')
    .slice(0, 400)
}

export function buildPickedElementChip(el: HTMLElement): PickedElementInfo {
  const blockEl = el.closest('[data-block-id], [data-studio-block-id]') as HTMLElement | null
  const packEl = el.closest('[data-pack-id]') as HTMLElement | null
  const blockId =
    el.getAttribute('data-block-id') ||
    el.getAttribute('data-studio-block-id') ||
    blockEl?.getAttribute('data-block-id') ||
    blockEl?.getAttribute('data-studio-block-id') ||
    null
  const packId = el.getAttribute('data-pack-id') || packEl?.getAttribute('data-pack-id') || null
  const widgetId = el.getAttribute('data-widget-id') || packEl?.getAttribute('data-widget-id') || null
  const testId = el.getAttribute('data-testid')
  const role = el.getAttribute('role')
  const ariaLabel = el.getAttribute('aria-label') || ''
  const SECRET_ELEMENT_SELECTOR =
    '[data-testid="vault-revealed-value"], [data-vault-secret], input[type="password"], [autocomplete="new-password"]'
  const isPasswordInput =
    el.tagName.toLowerCase() === 'input' &&
    ((el.getAttribute('type') || '').toLowerCase() === 'password' ||
      (el.getAttribute('autocomplete') || '').toLowerCase() === 'new-password')
  const isVaultSecret =
    testId === 'vault-revealed-value' ||
    el.getAttribute('data-vault-secret') !== null ||
    Boolean(el.closest(SECRET_ELEMENT_SELECTOR)) ||
    Boolean(typeof el.querySelector === 'function' && el.querySelector(SECRET_ELEMENT_SELECTOR))
  const isSensitive = isPasswordInput || isVaultSecret
  const rawText = isSensitive ? '[REDACTED]' : (el.textContent || '').replace(/\s+/g, ' ').trim()
  const textSnippet = rawText.slice(0, 120)
  const rect = el.getBoundingClientRect()
  const outerHtml = isSensitive
    ? `<${el.tagName.toLowerCase()} data-redacted="true">[REDACTED]</${el.tagName.toLowerCase()}>`
    : redactSensitiveOuterHtml(el.outerHTML || '')
  const componentName = extractReactComponentHint(el)
  const widgetTitle = isSensitive ? null : findNearestWidgetTitle(el)
  const shortText = rawText ? truncateLabel(rawText, 32) : ''
  const tagLower = el.tagName.toLowerCase()
  const humanLabel = isSensitive
    ? '[REDACTED]'
    : componentName
      ? shortText
        ? `${componentName} "${shortText}"`
        : componentName
      : widgetTitle
        ? widgetTitle
        : shortText
          ? `"${shortText}"`
          : ariaLabel
            ? `${tagLower} "${truncateLabel(ariaLabel, 32)}"`
            : `${role || tagLower}`
  return {
    selector: formatCssSelector({
      tag: el.tagName,
      id: el.id || null,
      blockId,
      packId,
      testId,
      classNames: Array.from(el.classList),
    }),
    blockId,
    packId,
    widgetId,
    tag: tagLower,
    role,
    label: humanLabel.slice(0, 60),
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
    id: el.id || null,
    text: textSnippet || undefined,
    componentName,
    outerHtml: outerHtml || undefined,
  }
}

export function buildScreenContextSnapshot(input: {
  routePath: string
  pageId: string
  pageTitle?: string
  blocks: readonly HubBlock[]
  viewport: { width: number; height: number }
  annotationCount: number
}): ScreenContextSnapshot {
  const widgets: ScreenWidgetSummary[] = input.blocks.slice(0, 24).map((b) => {
    const props = (b.props ?? {}) as Record<string, unknown>
    return {
      id: b.id,
      type: b.type,
      title: String(props.title || props.label || b.type).slice(0, 60),
      ...(typeof props.pack_id === 'string' ? { packId: props.pack_id } : {}),
      ...(typeof props.widget_id === 'string' ? { widgetId: props.widget_id } : {}),
    }
  })
  return {
    routePath: input.routePath || '/',
    pageId: input.pageId || 'home',
    pageTitle: (input.pageTitle || input.pageId || 'home').slice(0, 80),
    widgetCount: input.blocks.length,
    widgets,
    viewport: {
      width: Math.max(1, Math.round(input.viewport.width || 1280)),
      height: Math.max(1, Math.round(input.viewport.height || 720)),
    },
    annotationCount: input.annotationCount,
  }
}

export function buildStudioAgentContextPrompt(
  payload: DockPromptPayload,
  screen: ScreenContextSnapshot,
): string {
  const lines: string[] = [
    '[Studio Screen Context]',
    `Route: ${screen.routePath}`,
    `Page: ${screen.pageTitle} (id: ${screen.pageId})`,
    `Viewport: ${screen.viewport.width}x${screen.viewport.height}`,
  ]
  if (screen.widgetCount > 0) {
    const summary = screen.widgets
      .map((w) => `${w.title} (${w.type}${w.packId ? `/${w.packId}` : ''})`)
      .join(', ')
    const extra = screen.widgetCount > screen.widgets.length ? `, +${screen.widgetCount - screen.widgets.length} more` : ''
    lines.push(`Visible widgets (${screen.widgetCount}): ${summary}${extra}`)
  } else {
    lines.push('Visible widgets: 0')
  }
  if (payload.pickedElement) {
    const el = payload.pickedElement
    const bits: string[] = [el.selector, `tag=${el.tag}`]
    if (el.componentName) bits.push(`component=${el.componentName}`)
    if (el.id) bits.push(`id=${el.id}`)
    if (el.blockId) bits.push(`blockId=${el.blockId}`)
    if (el.packId) bits.push(`packId=${el.packId}`)
    if (el.widgetId) bits.push(`widgetId=${el.widgetId}`)
    if (el.role) bits.push(`role=${el.role}`)
    bits.push(`rect=${el.rect.x},${el.rect.y} ${el.rect.width}x${el.rect.height}`)
    lines.push(`Selected element: ${bits.join(' | ')}`)
    const text = el.text || el.label
    if (text) lines.push(`Selected text: "${text.slice(0, 120)}"`)
    if (el.outerHtml) lines.push(`Selected HTML: ${el.outerHtml.slice(0, 300)}`)
  } else {
    lines.push('Selected element: none')
  }
  if (payload.annotation && payload.annotation.strokeCount > 0) {
    lines.push(
      `Annotations: ${payload.annotation.strokeCount} stroke(s) on ${payload.annotation.viewport.width}x${payload.annotation.viewport.height}`,
    )
    lines.push(payload.annotation.svg.slice(0, 1500))
  }
  const contextBlock = lines.join('\n').slice(0, 6500)
  return `${contextBlock}\n\nUser request: ${payload.prompt}`
}

export function presetToHubBlocks(preset: StudioPreset): HubBlock[] {
  return preset.widgets.map((w) => {
    if (w.type === 'pack-widget') {
      return makePackWidgetBlock(
        {
          pack_id: String(w.props.pack_id || 'docker'),
          name: String(w.props.pack_id || 'pack'),
          status: 'manifest_ready',
          source: 'pack-manifests',
        },
        {
          id: String(w.props.widget_id || w.id),
          title: w.title,
          primitive: String(w.props.primitive || 'stat-strip'),
        },
        w.w,
      )
    }
    return {
      id: `blk-preset-${w.id}`,
      type: 'MarkdownNote',
      props: {
        title: w.title,
        body: String(w.props.body || `${preset.label} preset block (${w.type})`),
        tone: 'neutral',
      },
    }
  })
}

export function buildDockAnnotationPayload(
  strokes: readonly ScreenAnnotationStroke[],
  viewport: { width: number; height: number },
): ScreenAnnotationPayload | null {
  if (strokes.length === 0) return null
  const width = Math.max(100, Math.round(viewport.width || 1280))
  const height = Math.max(100, Math.round(viewport.height || 720))
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    '  <title>Studio screen annotation</title>',
  ]
  for (const s of strokes) {
    const color = escapeXml(resolveSafeSvgColor(s.color))
    const sw = Math.min(24, Math.max(1, s.strokeWidth || STROKE_WIDTHS.M))
    if (s.kind === 'circle' && s.points.length >= 2) {
      const [a, b] = s.points
      const cx = Math.round(((a.x + b.x) / 2) * 10) / 10
      const cy = Math.round(((a.y + b.y) / 2) * 10) / 10
      const rx = Math.max(4, Math.round((Math.abs(b.x - a.x) / 2) * 10) / 10)
      const ry = Math.max(4, Math.round((Math.abs(b.y - a.y) / 2) * 10) / 10)
      lines.push(`  <ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${color}" fill-opacity="0.1" stroke="${color}" stroke-width="${sw}" />`)
    } else if (s.kind === 'rect' && s.points.length >= 2) {
      const [a, b] = s.points
      const x = Math.min(a.x, b.x)
      const y = Math.min(a.y, b.y)
      const w = Math.abs(b.x - a.x)
      const h = Math.abs(b.y - a.y)
      lines.push(`  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${color}" fill-opacity="0.12" stroke="${color}" stroke-width="${sw}" />`)
    } else if (s.kind === 'arrow' && s.points.length >= 2) {
      const a = s.points[0]
      const b = s.points[s.points.length - 1]
      const geo = computeArrowGeometry(a, b, sw)
      if (geo) {
        lines.push('  <g>')
        lines.push(`    <line x1="${a.x}" y1="${a.y}" x2="${geo.shaftEnd.x}" y2="${geo.shaftEnd.y}" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" />`)
        lines.push(`    <polygon points="${geo.headPoints}" fill="${color}" />`)
        lines.push('  </g>')
      }
    } else if (s.points.length >= 2) {
      const d = s.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
      lines.push(`  <path d="${d}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" />`)
    }
  }
  lines.push('</svg>')
  return {
    svg: lines.join('\n'),
    strokeCount: strokes.length,
    strokes: strokes.map((s) => ({ ...s, points: [...s.points] })),
    viewport: {
      width: Math.max(1, Math.round(viewport.width || 1280)),
      height: Math.max(1, Math.round(viewport.height || 720)),
    },
  }
}

export function buildDockPromptPayload(input: {
  prompt: string
  routePath: string
  pageId: string
  pickedElement: PickedElementInfo | null
  annotation: ScreenAnnotationPayload | null
}): DockPromptPayload {
  return {
    prompt: input.prompt.trim(),
    routePath: input.routePath || '/',
    pageId: input.pageId || 'home',
    pickedElement: input.pickedElement,
    annotation: input.annotation,
  }
}

const TARGET_STOP_WORDS = new Set([
  'it',
  'this',
  'that',
  'these',
  'those',
  'selected',
  'picked',
  'block',
  'widget',
  'widgets',
  'card',
  'element',
  'the',
  'a',
  'an',
  'to',
  'top',
  'bottom',
  'up',
  'down',
  'earlier',
  'later',
  'please',
  'here',
  'my',
  'on',
  'page',
  'move',
  'shift',
  'nudge',
  'remove',
  'delete',
  'hide',
  'drop',
])

function extractNamedTarget(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/\bto\s+the\s+(top|bottom)\b/g, ' ')
    .replace(/\b(to\s+top|to\s+bottom)\b/g, ' ')
    .replace(/[^a-z0-9-\s]/g, ' ')
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0 && !TARGET_STOP_WORDS.has(t))
  return tokens.join(' ').trim()
}

export function isAgyConnectedStatus(res: unknown): boolean {
  if (!res || typeof res !== 'object') return false
  const rec = res as Record<string, unknown>
  return rec.status === 'connected' || rec.status === 'cli_available'
}

export function buildIntakePayload(input: {
  prompt: string
  routePath: string
  pickedElement: PickedElementInfo | null
  annotation: ScreenAnnotationPayload | null
  compiledPrompt?: string
}): { title: string; prompt: string; source_harness: string } {
  const parts: string[] = [input.compiledPrompt?.trim() || input.prompt.trim()]
  parts.push(`Route: ${input.routePath || '/'}`)
  if (input.pickedElement) {
    parts.push(
      `Picked element: ${input.pickedElement.selector} (rect: ${input.pickedElement.rect.x},${input.pickedElement.rect.y} ${input.pickedElement.rect.width}x${input.pickedElement.rect.height})`,
    )
  }
  if (input.annotation && input.annotation.strokeCount > 0) {
    const truncatedSvg = input.annotation.svg.slice(0, 4000)
    parts.push(
      `Screen annotation (${input.annotation.strokeCount} stroke(s), viewport ${input.annotation.viewport.width}x${input.annotation.viewport.height}):\n${truncatedSvg}`,
    )
  }
  return {
    title: input.prompt.trim().slice(0, 120) || 'Studio Dock edit request',
    prompt: parts.join('\n\n').slice(0, 7800),
    source_harness: 'studio-dock',
  }
}

export function parseChatLayoutIntent(
  prompt: string,
  pickedElement?: PickedElementInfo | null,
  availablePacks: readonly PackWidgetGroup[] = [],
): ParsedDockChatIntent {
  const clean = prompt.trim()
  const lower = clean.toLowerCase()

  if (/^(undo|revert|go back)\b/.test(lower)) {
    return { kind: 'undo' }
  }

  // Theme / density switching (e.g. "switch to compact dark", "use light theme", "comfortable mode")
  const hasAppearanceVerb = /\b(switch|set|use|change|toggle|make|go)\b/.test(lower)
  const wantsLight = /\blight\b/.test(lower)
  const wantsDark = /\b(dark|hill90)\b/.test(lower)
  const wantsCompact = /\bcompact\b/.test(lower)
  const wantsComfortable = /\bcomfortable\b/.test(lower)
  if ((hasAppearanceVerb || /\b(theme|density|mode)\b/.test(lower)) && (wantsLight || wantsDark || wantsCompact || wantsComfortable)) {
    const theme = wantsLight ? 'hill90-light' : wantsDark ? 'hill90' : undefined
    const density = wantsCompact ? 'compact' : wantsComfortable ? 'comfortable' : undefined
    const parts = [density, theme === 'hill90' ? 'dark (hill90)' : theme].filter(Boolean)
    return {
      kind: 'appearance',
      theme,
      density,
      summary: `Switched appearance to ${parts.join(' · ')}`,
    }
  }

  // Preset matching (e.g. "apply agent fleet preset", "load minimal focus")
  const presetMatch = STUDIO_PRESETS.find((p) => {
    const labelWords = p.label.toLowerCase()
    const shortLabel = labelWords.replace(/\s+(wall|command|focus)$/, '')
    return lower.includes(p.id) || lower.includes(labelWords) || (lower.includes('preset') && lower.includes(shortLabel))
  })
  if (presetMatch && /(apply|load|switch|use)\b/.test(lower)) {
    return {
      kind: 'ops',
      ops: [
        {
          op: 'apply_preset',
          presetId: presetMatch.id,
          blocks: presetToHubBlocks(presetMatch),
        },
      ],
      roomOps: [],
      summary: `Applied preset ${presetMatch.label}`,
    }
  }

  // Remove target: anchor verb to start of phrase/clause so "add a drop shadow" is never misclassified as remove
  if (/(?:^|,)\s*(?:remove|delete|hide|drop)\b/.test(lower)) {
    const namedTarget = extractNamedTarget(clean)
    const hasDeictic = /\b(this|selected|picked|it|that)\b/.test(lower)
    const usePicked = !namedTarget && (hasDeictic || Boolean(pickedElement?.blockId || pickedElement?.packId))
    const blockId = usePicked ? (pickedElement?.blockId ?? undefined) : undefined
    const query = namedTarget || (usePicked ? pickedElement?.blockId || pickedElement?.packId || '' : '')
    if (query) {
      return {
        kind: 'ops',
        ops: [
          {
            op: 'remove_widget',
            blockId,
            query,
          },
        ],
        roomOps: [{ op: 'remove_widget', widget_id: blockId ?? query }],
        summary: `Removed matching widget (${query})`,
      }
    }
    return { kind: 'compile_only' }
  }

  // Move target up/down: explicit name takes precedence over picked element
  if (/(move|shift|nudge)\b/.test(lower) && /\b(up|down|top|bottom|earlier|later)\b/.test(lower)) {
    const direction = /\b(up|top|earlier)\b/.test(lower) ? 'up' : 'down'
    const namedTarget = extractNamedTarget(clean)
    const hasDeictic = /\b(this|selected|picked|it|that)\b/.test(lower)
    const usePicked = !namedTarget && (hasDeictic || Boolean(pickedElement?.blockId || pickedElement?.packId))
    const blockId = usePicked ? (pickedElement?.blockId ?? undefined) : undefined
    const query = namedTarget || (usePicked ? pickedElement?.blockId || pickedElement?.packId || '' : '')
    if (query) {
      return {
        kind: 'ops',
        ops: [
          {
            op: 'move_widget',
            blockId,
            query,
            direction,
          },
        ],
        roomOps: [],
        summary: `Moved ${query} ${direction}`,
      }
    }
    return { kind: 'compile_only' }
  }

  // Multi-pack add (e.g. "add docker and local-gpu widgets") matched against real pack catalog when loaded.
  // Skip styling/code edits like "add a drop shadow to this card" so they route to prompt/compile + intake.
  const isStyleOrCodeAdd = /\b(shadow|border|padding|margin|color|colour|font|spacing|style|css|animation|hover|focus|radius|opacity|button|tooltip|badge|text|label|icon|column|row)\b/.test(lower)
  const hasExplicitWidgetWord = /\b(widgets?|packs?|panel|tile)\b/.test(lower)
  if (/\badd\b/.test(lower) && !isStyleOrCodeAdd) {
    const afterAdd = lower
      .replace(/^.*?\badd\s+(?:a\s+|the\s+)?/, '')
      .replace(/\b(widgets?|blocks?|cards?|packs?|to\s+(?:this|the)\s+page|here|please)\b/gi, '')
      .trim()
    const rawParts = afterAdd
      .split(/\s*(?:,|&|\band\b)\s*/i)
      .map((s) => s.trim().replace(/[^a-z0-9-\s]/g, '').trim())
      .filter((s) => s.length > 0 && !TARGET_STOP_WORDS.has(s))

    const knownPackHit = rawParts.some((part) => {
      const first = part.split(/\s+/)[0]
      return availablePacks.some((pk) => pk.pack_id.toLowerCase() === first.toLowerCase())
    })
    const shortCommandShape = rawParts.length > 0 && rawParts.every((p) => p.split(/\s+/).length <= 2)

    if (rawParts.length > 0 && (knownPackHit || hasExplicitWidgetWord || shortCommandShape)) {
      const ops: DockLayoutOp[] = []
      const roomOps: Record<string, unknown>[] = []
      const labels: string[] = []
      for (const part of rawParts) {
        const tokens = part.split(/\s+/).filter(Boolean)
        const packId = tokens[0]
        const packEntry = availablePacks.find((pk) => pk.pack_id.toLowerCase() === packId.toLowerCase())
        const explicitWidgetId = tokens[1] && !TARGET_STOP_WORDS.has(tokens[1]) ? tokens[1] : undefined
        const matchedSpec = packEntry
          ? explicitWidgetId
            ? packEntry.widgets.find((w) => w.id.toLowerCase() === explicitWidgetId.toLowerCase()) ?? packEntry.widgets[0]
            : packEntry.widgets[0]
          : undefined
        const resolvedPackId = packEntry?.pack_id ?? packId
        const widgetId = matchedSpec?.id ?? explicitWidgetId ?? 'widget'
        const title =
          matchedSpec?.title ??
          `${resolvedPackId} ${widgetId}`
            .split(/[-_\s]+/)
            .filter(Boolean)
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(' ')
        const kind = matchedSpec?.primitive ?? 'stat-strip'
        ops.push({
          op: 'add_widget',
          packId: resolvedPackId,
          widgetId,
          title,
          kind,
          colSpan: 4,
          packName: packEntry?.name ?? resolvedPackId,
          status: packEntry?.status ?? 'manifest_ready',
        })
        roomOps.push({
          op: 'add_widget',
          widget: {
            id: `dock-${resolvedPackId}-${widgetId}`.slice(0, 64),
            type: 'pack-widget',
            title,
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            props: { pack_id: resolvedPackId, widget_id: widgetId, primitive: kind, read_only: true },
          },
        })
        labels.push(resolvedPackId)
      }
      return {
        kind: 'ops',
        ops,
        roomOps,
        summary: `Added ${labels.length} widget${labels.length === 1 ? '' : 's'} (${labels.join(', ')})`,
      }
    }
  }

  return { kind: 'compile_only' }
}

const DOCK_DRAW_TOOLS: Array<{ id: DockDrawTool; label: string; Icon: typeof PenTool }> = [
  { id: 'pen', label: 'Pen', Icon: PenTool },
  { id: 'circle', label: 'Circle', Icon: Circle },
  { id: 'rect', label: 'Box', Icon: Square },
  { id: 'arrow', label: 'Arrow', Icon: MoveUpRight },
]

export function FloatingStudioDock({
  initialCollapsed = false,
  initialAgyStatus,
  initialRoomId = DEFAULT_STUDIO_ROOM_ID,
}: {
  initialCollapsed?: boolean
  initialAgyStatus?: AgyStatusSnapshot
  initialRoomId?: string
}) {
  const pathname = usePathname() || '/'
  const { doc, setDoc, undo, studioPageId, widgetDrawerOpen, setWidgetDrawerOpen, setStudioSuspended, closeStudio } = useHubWorkspace()
  const { packs: availablePacks } = usePackWidgetsCatalog()

  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const [pickMode, setPickMode] = useState(false)
  const [drawMode, setDrawMode] = useState(false)
  const [drawTool, setDrawTool] = useState<DockDrawTool>('circle')
  const [drawColor, setDrawColor] = useState<string>(DEFAULT_DRAW_COLORS[0])
  const [strokes, setStrokes] = useState<ScreenAnnotationStroke[]>([])
  const [drawHistory, setDrawHistory] = useState<DrawHistory>(() => createDrawHistory([]))
  const [draftStroke, setDraftStroke] = useState<ScreenAnnotationStroke | null>(null)
  const [pickedElement, setPickedElement] = useState<PickedElementInfo | null>(null)
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [voteBusy, setVoteBusy] = useState<'keep' | 'never_again' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [agentReply, setAgentReply] = useState<{ harness: string; text: string } | null>(null)
  const [agyStatus, setAgyStatus] = useState<AgyStatusSnapshot>(
    initialAgyStatus ?? { available: false, label: 'agy: checking' },
  )
  const [selectedHarness, setSelectedHarness] = useState<MultiHarnessId>('antigravity')
  const [harnesses, setHarnesses] = useState<MultiHarnessEntry[]>(MULTI_HARNESS_DEFAULTS)
  const [dockMode, setDockMode] = useState<'chat' | 'code_edit'>('chat')
  const [diffState, setDiffState] = useState<StudioDiffState>(DEFAULT_STUDIO_DIFF)
  const [diffOpen, setDiffOpen] = useState(false)
  const [diffBusy, setDiffBusy] = useState(false)

  const [editJob, setEditJob] = useState<StudioEditJob | null>(null)
  const [jobNow, setJobNow] = useState(0)
  const [jobWorkers, setJobWorkers] = useState<number | null>(null)
  const promptRef = useRef<HTMLInputElement>(null)

  const jobActive = Boolean(editJob && ACTIVE_JOB_STATUSES.includes(editJob.status))
  useEffect(() => {
    if (!jobActive) return
    const timer = setInterval(() => setJobNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [jobActive])

  const readJobWorkers = async () => {
    try {
      const res = await fetch('/api/v1/harnesses/status', { cache: 'no-store' })
      const body = (await res.json()) as { reason?: string; harnesses?: { id?: string; workers_online?: number }[] }
      const agy = body.reason ? undefined : body.harnesses?.find((h) => h.id === 'antigravity')
      setJobWorkers(res.ok && typeof agy?.workers_online === 'number' ? agy.workers_online : null)
    } catch {
      setJobWorkers(null)
    }
  }

  const copyJobDiff = async () => {
    try {
      await navigator.clipboard.writeText(editJob?.diff ?? '')
      setNotice('Copied diff to clipboard.')
    } catch {
      setNotice('Clipboard unavailable. Select the diff to copy it.')
    }
  }

  const startFollowUp = () => {
    setEditJob(null)
    setDockMode('code_edit')
    setNotice('Describe the follow-up change.')
    promptRef.current?.focus()
  }

  const highlightedElRef = useRef<HTMLElement | null>(null)

  const fetchStudioDiff = useCallback(async () => {
    setDiffBusy(true)
    try {
      const res = await fetch('/api/v1/studio/diff', { cache: 'no-store' })
      if (!res.ok) return
      const json = (await res.json()) as Partial<StudioDiffState>
      setDiffState({
        enabled: Boolean(json.enabled),
        remote: json.remote === true,
        branch: typeof json.branch === 'string' ? json.branch : undefined,
        files: Array.isArray(json.files) ? json.files : [],
        diff: typeof json.diff === 'string' ? json.diff : '',
        stat: typeof json.stat === 'string' ? json.stat : undefined,
        truncated: Boolean(json.truncated),
      })
    } catch {
      /* keep code edit cleanly disabled if unreachable */
    } finally {
      setDiffBusy(false)
    }
  }, [])

  const clearHighlight = useCallback(() => {
    if (highlightedElRef.current) {
      highlightedElRef.current.classList.remove('hub-pick-highlight')
      highlightedElRef.current = null
    }
  }, [])

  // Temporarily hide the right widget drawer when Pick or Draw is active so they target the live route
  useEffect(() => {
    setStudioSuspended(pickMode || drawMode)
    return () => setStudioSuspended(false)
  }, [pickMode, drawMode, setStudioSuspended])

  // Lazy load live agy status + multi-harness availability once when dock mounts
  useEffect(() => {
    if (initialAgyStatus) return
    const controller = new AbortController()
    const { signal } = controller
    fetch('/api/v1/harnesses/agy/status', { cache: 'no-store', signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (signal.aborted) return
        if (isAgyConnectedStatus(res)) {
          setAgyStatus({ available: true, label: res.status === 'connected' ? 'agy: connected' : 'agy: cli_available' })
        } else {
          setAgyStatus({ available: false, label: 'agy: not_connected' })
        }
      })
      .catch((err) => {
        if (signal.aborted || (err instanceof Error && err.name === 'AbortError')) return
        setAgyStatus({ available: false, label: 'agy: offline' })
      })
    fetch('/api/v1/harnesses/status', { cache: 'no-store', signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (signal.aborted || !res || typeof res !== 'object') return
        const list = (res as { harnesses?: unknown }).harnesses
        if (!Array.isArray(list)) return
        const parsed: MultiHarnessEntry[] = MULTI_HARNESS_DEFAULTS.map((def) => {
          const match = list.find(
            (item): item is Record<string, unknown> =>
              Boolean(item && typeof item === 'object' && (item as Record<string, unknown>).id === def.id),
          )
          if (!match) return def
          return {
            id: def.id,
            label: typeof match.label === 'string' ? match.label : def.label,
            status: typeof match.status === 'string' ? match.status : 'offline',
            available: Boolean(match.available),
            workers_online: typeof match.workers_online === 'number' ? match.workers_online : 0,
          }
        })
        setHarnesses(parsed)
        const agyEntry = parsed.find((h) => h.id === 'antigravity')
        if (agyEntry?.available) {
          setAgyStatus((prev) =>
            prev.available ? prev : { available: true, label: 'agy: connected' },
          )
        }
      })
      .catch(() => {
        /* stay honestly offline */
      })
    return () => {
      controller.abort()
    }
  }, [initialAgyStatus])

  useEffect(() => {
    void fetchStudioDiff()
  }, [fetchStudioDiff])

  // Escape exits pick/draw modes first, then closes diff panel / widget picker, otherwise closes Studio cleanly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (pickMode || drawMode) {
        e.preventDefault()
        setPickMode(false)
        setDrawMode(false)
        setDraftStroke(null)
        clearHighlight()
        return
      }
      if (diffOpen) {
        e.preventDefault()
        setDiffOpen(false)
        return
      }
      if (widgetDrawerOpen) {
        e.preventDefault()
        setWidgetDrawerOpen(false)
        return
      }
      e.preventDefault()
      closeStudio()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pickMode, drawMode, diffOpen, widgetDrawerOpen, setWidgetDrawerOpen, clearHighlight, closeStudio])

  // Click-to-pick hover outline + click capture
  useEffect(() => {
    if (!pickMode) {
      clearHighlight()
      return
    }
    const isInsideDock = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('[data-testid="floating-studio-dock"]'))

    const onMove = (e: MouseEvent) => {
      if (isInsideDock(e.target)) {
        clearHighlight()
        return
      }
      const el = e.target instanceof Element ? (e.target as HTMLElement) : null
      if (!el || el === highlightedElRef.current) return
      clearHighlight()
      el.classList.add('hub-pick-highlight')
      highlightedElRef.current = el
    }

    const onClick = (e: MouseEvent) => {
      if (isInsideDock(e.target)) return
      const el = e.target instanceof Element ? (e.target as HTMLElement) : null
      if (!el) return
      e.preventDefault()
      e.stopPropagation()
      const chip = buildPickedElementChip(el)
      setPickedElement(chip)
      setPickMode(false)
      clearHighlight()
      setNotice(`Picked ${chip.selector}`)
    }

    document.addEventListener('mousemove', onMove, true)
    document.addEventListener('click', onClick, true)
    return () => {
      document.removeEventListener('mousemove', onMove, true)
      document.removeEventListener('click', onClick, true)
      clearHighlight()
    }
  }, [pickMode, clearHighlight])

  const persistRoomOpLocal = (roomOp?: Record<string, unknown>) => {
    if (!roomOp) return
    try {
      const key = `${LOCAL_DOCK_ROOM_KEY}${initialRoomId}`
      const existing = JSON.parse(localStorage.getItem(key) || '[]') as unknown[]
      localStorage.setItem(key, JSON.stringify([...existing.slice(-19), roomOp]))
    } catch {
      /* ignore storage errors */
    }
    fetch(`/api/v1/studio/rooms/${encodeURIComponent(initialRoomId)}/layout`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Central-Hub-Action': '1',
      },
      body: JSON.stringify(roomOp),
    }).catch(() => {
      /* local fallback already saved */
    })
  }

  const handleDrawUndo = () => {
    const nextHistory = undoDrawHistory(drawHistory)
    if (nextHistory === drawHistory) return
    setDrawHistory(nextHistory)
    setStrokes((prev) => prev.slice(0, nextHistory.present.length))
  }

  const handleDrawClear = () => {
    setStrokes([])
    setDrawHistory(createDrawHistory([]))
    setDraftStroke(null)
  }

  const handlePreferenceVote = async (vote: 'keep' | 'never_again') => {
    setVoteBusy(vote)
    const label = pickedElement?.label || pickedElement?.selector || prompt.trim() || pathname
    const text =
      prompt.trim() ||
      (vote === 'keep' ? `Keep ${label}` : `Never again: ${label}`)
    try {
      const res = await fetch('/api/v1/preferences', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({
          vote,
          text,
          scope: pickedElement?.packId || 'ui',
          element: pickedElement?.selector || undefined,
          route: pathname,
        }),
      })
      if (res.ok) {
        setNotice(vote === 'keep' ? 'Saved Keep preference.' : 'Saved Never Again rule.')
        window.dispatchEvent(new CustomEvent(PREFERENCES_UPDATED_EVENT))
      } else {
        setNotice(`Vote not saved (HTTP ${res.status}).`)
      }
    } catch {
      setNotice('Preferences endpoint unreachable.')
    } finally {
      setVoteBusy(null)
    }
  }

  const handleRevertDiff = async (targetPath?: string) => {
    setDiffBusy(true)
    try {
      const res = await fetch('/api/v1/studio/diff/revert', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify(targetPath ? { path: targetPath } : { all: true }),
      })
      const json = (await res.json().catch(() => null)) as
        | (Partial<StudioDiffState> & { ok?: boolean; reason?: string })
        | null
      if (res.ok && json?.ok) {
        setDiffState({
          enabled: true,
          branch: typeof json.branch === 'string' ? json.branch : diffState.branch,
          files: Array.isArray(json.files) ? json.files : [],
          diff: typeof json.diff === 'string' ? json.diff : '',
          stat: typeof json.stat === 'string' ? json.stat : '',
          truncated: Boolean(json.truncated),
        })
        setNotice(targetPath ? `Reverted ${targetPath}.` : 'Reverted all tracked changes.')
      } else {
        setNotice(`Revert failed: ${json?.reason || `HTTP ${res.status}`}`)
      }
    } catch {
      setNotice('Diff revert endpoint unreachable.')
    } finally {
      setDiffBusy(false)
    }
  }

  const handleCopyPrHandoff = async () => {
    const fileLines = diffState.files.map((f) => `- \`${f.status}\` ${f.path}`).join('\n')
    const handoff = [
      `## Local Studio HMR Edit Handoff`,
      diffState.branch ? `Branch: \`${diffState.branch}\`` : '',
      diffState.stat ? `Stats: ${diffState.stat}` : '',
      fileLines ? `### Changed Files\n${fileLines}` : '',
      diffState.diff ? `### Diff\n\`\`\`diff\n${diffState.diff.slice(0, 8000)}\n\`\`\`` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
    try {
      await navigator.clipboard.writeText(handoff)
      setNotice('Copied PR handoff summary to clipboard.')
    } catch {
      setNotice('Clipboard unavailable — open diff preview to copy manually.')
    }
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const trimmed = prompt.trim()
    if (!trimmed && !pickedElement && strokes.length === 0) return

    setBusy(true)
    const activePageId = isNativeStudioPath(pathname)
      ? resolveStudioPageIdForPath(pathname, doc, studioPageId)
      : ensureRoutePageDoc(doc, pathname).page.id

    const annotation = buildDockAnnotationPayload(strokes, {
      width: typeof window !== 'undefined' ? window.innerWidth : 1280,
      height: typeof window !== 'undefined' ? window.innerHeight : 720,
    })
    const payload = buildDockPromptPayload({
      prompt: trimmed || 'Inspect attached selection and annotation',
      routePath: pathname,
      pageId: activePageId,
      pickedElement,
      annotation,
    })

    if (dockMode === 'code_edit' && diffState.enabled) {
      const startedAt = Date.now()
      try {
        const res = await fetch('/api/v1/studio/code-edit', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Central-Hub-Action': '1',
          },
          body: JSON.stringify({
            prompt: payload.prompt,
            routePath: payload.routePath,
            pickedElement: payload.pickedElement,
            annotationSvg: payload.annotation?.svg ?? null,
          }),
        })
        const json = (await res.json().catch(() => null)) as
          | (Partial<StudioDiffState> & {
              ok?: boolean
              jobId?: string
              reply?: string
              error?: string
              reason?: string
              elapsed_ms?: number
            })
          | null
        const elapsedSec = (
          typeof json?.elapsed_ms === 'number' ? json.elapsed_ms / 1000 : (Date.now() - startedAt) / 1000
        ).toFixed(1)
        if (res.status === 202 && json?.jobId) {
          const id = json.jobId
          setPrompt('')
          setNotice(null)
          setDiffOpen(false)
          setJobNow(Date.now())
          setEditJob({ jobId: id, status: 'queued', startedAt })
          void readJobWorkers()
          const lost = () => setEditJob((prev) => (prev && prev.jobId === id ? { ...prev, status: 'lost', endedAt: Date.now() } : prev))
          let misses = 0
          for (let i = 0; i < 610; i++) {
            await new Promise(resolve => setTimeout(resolve, 3000))
            const poll = await fetch('/api/v1/studio/code-edit/' + encodeURIComponent(id), {
              cache: 'no-store', headers: { 'X-Central-Hub-Action': '1' },
            }).catch(() => null)
            if (!poll?.ok) {
              // One failed read is not a failed job.
              if (++misses < 3) continue
              lost()
              break
            }
            misses = 0
            const job = await poll.json()
            const active = ACTIVE_JOB_STATUSES.includes(job.status)
            setEditJob({
              jobId: id, status: job.status, startedAt, endedAt: active ? undefined : Date.now(),
              workerId: job.workerId, diff: job.diff || undefined, prUrl: job.prUrl || undefined,
              truncated: job.truncated, error: job.error,
            })
            if (job.status === 'queued' && i % 5 === 4) void readJobWorkers()
            if (job.status === 'completed') {
              setDiffState({ enabled: true, remote: true, files: [], branch: id, diff: job.diff,
                prUrl: job.prUrl, truncated: job.truncated })
            }
            if (!active) break
            if (i === 609) lost()
          }
        } else if (res.ok && json?.ok) {
          const nextFiles = Array.isArray(json.files) ? json.files : []
          setDiffState({
            enabled: true,
            branch: typeof json.branch === 'string' ? json.branch : diffState.branch,
            files: nextFiles,
            diff: typeof json.diff === 'string' ? json.diff : '',
            stat: typeof json.stat === 'string' ? json.stat : '',
            truncated: Boolean(json.truncated),
          })
          if (nextFiles.length > 0) setDiffOpen(true)
          setNotice(`${json.reply?.slice(0, 200) || 'Applied local HMR edit.'} (⏱️ ${elapsedSec}s)`)
          setPrompt('')
        } else {
          setNotice(`Code edit failed: ${json?.error || json?.reason || `HTTP ${res.status}`} (⏱️ ${elapsedSec}s)`)
        }
      } catch {
        const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1)
        setNotice(`${diffState.remote ? 'Remote' : 'Local'} code-edit endpoint unreachable. (⏱️ ${elapsedSec}s)`)
      }
      setBusy(false)
      return
    }

    const intent = parseChatLayoutIntent(trimmed, pickedElement, availablePacks)
    if (intent.kind === 'undo') {
      undo()
      persistRoomOpLocal({ op: 'undo_layout' })
      setNotice('Undid last Studio change.')
      setPrompt('')
      setBusy(false)
      return
    }
    if (intent.kind === 'appearance') {
      setDoc((prev) => ({
        ...prev,
        ...(intent.theme ? { theme: intent.theme } : {}),
        ...(intent.density ? { density: intent.density } : {}),
      }))
      setNotice(intent.summary)
      setPrompt('')
      setBusy(false)
      return
    }
    if (intent.kind === 'ops') {
      const hasActivePage = Boolean(studioPageId && doc.pages.some((p) => p.id === studioPageId || p.slug === studioPageId))
      const ensured = hasActivePage
        ? { doc, page: doc.pages.find((p) => p.id === studioPageId || p.slug === studioPageId)! }
        : isNativeStudioPath(pathname)
          ? { doc, page: doc.pages.find((p) => p.id === activePageId || p.slug === activePageId) ?? doc.pages[0] }
          : ensureRoutePageDoc(doc, pathname)
      let nextDoc = ensured.doc
      for (const op of intent.ops) {
        nextDoc = applyDockLayoutOp(nextDoc, ensured.page.id, op)
      }
      const didChange = nextDoc !== ensured.doc
      if (didChange) {
        setDoc(() => nextDoc)
        for (const roomOp of intent.roomOps) {
          persistRoomOpLocal(roomOp)
        }
        setNotice(intent.summary)
        setPrompt('')
      } else {
        setNotice('No matching widget found.')
      }
      setBusy(false)
      return
    }

    const activePage = doc.pages.find((p) => p.id === activePageId || p.slug === activePageId)
    const screenSnapshot = buildScreenContextSnapshot({
      routePath: payload.routePath,
      pageId: payload.pageId,
      pageTitle: activePage?.name || activePageId,
      blocks: activePage?.blocks ?? [],
      viewport: {
        width: typeof window !== 'undefined' ? window.innerWidth : 1280,
        height: typeof window !== 'undefined' ? window.innerHeight : 720,
      },
      annotationCount: strokes.length,
    })
    const agentPrompt = buildStudioAgentContextPrompt(payload, screenSnapshot)

    // Live multi-harness dispatch when Hermes or OpenClaw is explicitly selected:
    // enqueue via POST /api/v1/harnesses/dispatch and poll /api/v1/harnesses/jobs/:jobId for the live reply.
    if (selectedHarness !== 'antigravity') {
      const target = harnesses.find((h) => h.id === selectedHarness)
      if (target?.available) {
        setAgentReply(null)
        const submittedPrompt = payload.prompt
        const turn = await dispatchHarnessTurn(
          selectedHarness,
          agentPrompt,
          {
            route_path: payload.routePath,
            page_id: payload.pageId,
            page_title: screenSnapshot.pageTitle,
            viewport: screenSnapshot.viewport,
            widget_count: screenSnapshot.widgetCount,
            widgets: screenSnapshot.widgets,
            picked_element: payload.pickedElement,
            annotation_summary: payload.annotation
              ? {
                  stroke_count: payload.annotation.strokeCount,
                  viewport: payload.annotation.viewport,
                  svg: payload.annotation.svg.slice(0, 2000),
                }
              : null,
          },
          (jobId) => {
            setNotice(`Waiting for live ${target.label} reply (${jobId})…`)
          },
        )
        if (turn.dispatched) {
          if (turn.status === 'completed') {
            const replyText = (turn.reply || 'Completed').trim()
            setAgentReply({ harness: target.label, text: replyText })
            setNotice(`${target.label} replied.`)
            setPrompt((cur) => (cur.trim() === submittedPrompt ? '' : cur))
          } else if (turn.status === 'failed' || turn.status === 'cancelled') {
            setAgentReply(null)
            setNotice(`${target.label} ${turn.status}: ${(turn.error || 'worker error').slice(0, 180)}`)
          } else if (turn.error) {
            setNotice(`${target.label} job ${turn.jobId} queued, but status polling failed (${turn.error}).`)
          } else {
            setNotice(`${target.label} job ${turn.jobId} still running — check Harness status.`)
          }
        } else {
          setNotice(`${target.label} unavailable: ${turn.error || 'dispatch failed'}`)
        }
        setBusy(false)
        return
      }
      setNotice(`${target?.label ?? selectedHarness} is offline (0 workers online) — falling back to intake.`)
    }

    // Live agy workstation bridge dispatch (SPEC-0104): when an antigravity worker is online,
    // dispatch via agyClient.dispatchAgyTurn with full screen, element, widget, and annotation context.
    if (selectedHarness === 'antigravity' && agyStatus.available) {
      setAgentReply(null)
      const turn = await dispatchAgyTurn(agentPrompt, (jobId) => {
        setNotice(`Waiting for live agy reply (${jobId})…`)
      })
      if (turn.dispatched) {
        if (turn.status === 'completed') {
          const replyText = (turn.reply || 'Completed').trim()
          setAgentReply({ harness: 'agy', text: replyText })
          setNotice('agy replied.')
          setPrompt('')
        } else if (turn.status === 'failed' || turn.status === 'cancelled') {
          setAgentReply(null)
          setNotice(`agy ${turn.status}: ${(turn.error || 'worker error').slice(0, 180)}`)
        } else {
          setNotice(`agy job ${turn.jobId} still running — check Harness status.`)
        }
        setBusy(false)
        return
      }
    }

    // Deeper code/visual edit beyond deterministic layout ops:
    // compile via POST /api/v1/prompt/compile ({ text, context }) with compact annotation summary (<= 16 KiB)
    // and dispatch to POST /api/v1/intake ({ title, prompt, source_harness })
    let compiledPrompt = ''
    let compileError = ''
    const compactAnnotation = payload.annotation
      ? {
          stroke_count: payload.annotation.strokeCount,
          viewport: payload.annotation.viewport,
          svg: payload.annotation.svg.slice(0, 4000),
        }
      : null
    try {
      const res = await fetch('/api/v1/prompt/compile', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({
          text: payload.prompt,
          context: {
            routePath: payload.routePath,
            pageId: payload.pageId,
            pickedElement: payload.pickedElement,
            annotation_summary: compactAnnotation,
          },
        }),
      })
      if (!res.ok) {
        compileError = `Prompt compile failed (HTTP ${res.status})`
      } else {
        const json = (await res.json()) as { clean_prompt?: string | null; compiled?: string; summary?: string }
        compiledPrompt = json.clean_prompt || json.compiled || json.summary || ''
      }
    } catch {
      compileError = 'Prompt compile endpoint unreachable'
    }

    let intakeError = ''
    let intakeOk = false
    try {
      const intakeBody = buildIntakePayload({
        prompt: payload.prompt,
        routePath: payload.routePath,
        pickedElement: payload.pickedElement,
        annotation: payload.annotation,
        compiledPrompt,
      })
      const intakeRes = await fetch('/api/v1/intake', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify(intakeBody),
      })
      if (intakeRes.ok) {
        intakeOk = true
      } else {
        intakeError = `Intake dispatch failed (HTTP ${intakeRes.status})`
      }
    } catch {
      intakeError = 'Intake endpoint unreachable'
    }

    if (intakeOk) {
      setNotice(`Dispatched to intake${compiledPrompt ? ` · ${compiledPrompt.slice(0, 60)}` : ''}`)
      setPrompt('')
    } else {
      // Honest failure: preserve user's prompt so nothing is silently lost
      setNotice(intakeError || compileError || 'Dispatch failed — prompt preserved.')
    }
    setBusy(false)
  }

  const allStrokes = draftStroke ? [...strokes, draftStroke] : strokes

  const renderOverlayStroke = (s: ScreenAnnotationStroke, idx: number) => {
    if (s.kind === 'rect' && s.points.length >= 2) {
      const [a, b] = s.points
      return (
        <rect
          key={idx}
          x={Math.min(a.x, b.x)}
          y={Math.min(a.y, b.y)}
          width={Math.abs(b.x - a.x)}
          height={Math.abs(b.y - a.y)}
          rx={6}
          fill={s.color}
          fillOpacity={0.12}
          stroke={s.color}
          strokeWidth={s.strokeWidth}
        />
      )
    }
    if (s.kind === 'circle' && s.points.length >= 2) {
      const [a, b] = s.points
      return (
        <ellipse
          key={idx}
          cx={(a.x + b.x) / 2}
          cy={(a.y + b.y) / 2}
          rx={Math.max(4, Math.abs(b.x - a.x) / 2)}
          ry={Math.max(4, Math.abs(b.y - a.y) / 2)}
          fill={s.color}
          fillOpacity={0.1}
          stroke={s.color}
          strokeWidth={s.strokeWidth}
        />
      )
    }
    if (s.kind === 'arrow' && s.points.length >= 2) {
      const a = s.points[0]
      const b = s.points[s.points.length - 1]
      const geo = computeArrowGeometry(a, b, s.strokeWidth)
      if (!geo) return null
      return (
        <g key={idx}>
          <line x1={a.x} y1={a.y} x2={geo.shaftEnd.x} y2={geo.shaftEnd.y} stroke={s.color} strokeWidth={s.strokeWidth} strokeLinecap="round" />
          <polygon points={geo.headPoints} fill={s.color} />
        </g>
      )
    }
    const d = s.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
    return (
      <path
        key={idx}
        d={d}
        fill="none"
        stroke={s.color}
        strokeWidth={s.strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )
  }

  return (
    <>
      {drawMode && (
        <div
          className="hub-screen-draw-overlay"
          data-testid="screen-draw-overlay"
          role="region"
          aria-label="Screen annotation drawing overlay"
        >
          <svg
            className="hub-screen-draw-svg"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              const pt = { x: Math.round(e.clientX), y: Math.round(e.clientY) }
              setDraftStroke({
                kind: drawTool,
                color: drawColor,
                strokeWidth: STROKE_WIDTHS.M,
                points: [pt],
              })
            }}
            onPointerMove={(e) => {
              if (!draftStroke) return
              const pt = { x: Math.round(e.clientX), y: Math.round(e.clientY) }
              setDraftStroke((prev) => {
                if (!prev) return null
                const twoPoint = prev.kind === 'rect' || prev.kind === 'circle' || prev.kind === 'arrow'
                return { ...prev, points: twoPoint ? [prev.points[0], pt] : [...prev.points, pt] }
              })
            }}
            onPointerUp={() => {
              if (draftStroke && draftStroke.points.length >= 2) {
                const next = [...strokes, draftStroke]
                setStrokes(next)
                setDrawHistory((h) =>
                  pushDrawState(h, next.map((s) => ({
                    kind: s.kind === 'circle' ? 'rect' : s.kind,
                    color: s.color,
                    strokeWidth: s.strokeWidth,
                    points: s.points,
                  }))),
                )
              }
              setDraftStroke(null)
            }}
          >
            {allStrokes.map(renderOverlayStroke)}
          </svg>
        </div>
      )}

      <div
        className={`hub-floating-dock${collapsed ? ' is-collapsed' : ''}`}
        data-testid="floating-studio-dock"
        data-dock-position="bottom-center"
        role="region"
        aria-label="Floating Studio Dock"
      >
        <div className="hub-dock-row">
          <span className="hub-dock-brand">
            <Sparkles size={13} className="text-[var(--accent)]" aria-hidden="true" />
            <span>Studio Dock</span>
          </span>

          <button
            type="button"
            className={`hub-chip-btn${pickMode ? ' active' : ''}`}
            data-testid="dock-pick-btn"
            aria-pressed={pickMode}
            onClick={() => {
              setPickMode((prev) => !prev)
              setDrawMode(false)
            }}
          >
            <Crosshair size={12} aria-hidden="true" />
            <span>Pick Element</span>
          </button>

          <button
            type="button"
            className={`hub-chip-btn${drawMode ? ' active' : ''}`}
            data-testid="dock-draw-btn"
            aria-pressed={drawMode}
            onClick={() => {
              setDrawMode((prev) => !prev)
              setPickMode(false)
            }}
          >
            <PenTool size={12} aria-hidden="true" />
            <span>Draw</span>
          </button>

          <button
            type="button"
            className={`hub-chip-btn${widgetDrawerOpen ? ' active' : ''}`}
            data-testid="dock-add-widget-btn"
            aria-pressed={widgetDrawerOpen}
            onClick={() => {
              setPickMode(false)
              setDrawMode(false)
              setWidgetDrawerOpen(!widgetDrawerOpen)
            }}
          >
            <LayoutGrid size={12} aria-hidden="true" />
            <span>+ Add Widget</span>
          </button>

          {diffState.enabled && (
            <>
              <div className="hub-dock-mode-group" role="group" aria-label="Studio feedback mode">
                <button
                  type="button"
                  className={`hub-chip-btn${dockMode === 'chat' ? ' active' : ''}`}
                  data-testid="dock-mode-chat"
                  aria-pressed={dockMode === 'chat'}
                  onClick={() => setDockMode('chat')}
                >
                  <span>Chat</span>
                </button>
                <button
                  type="button"
                  className={`hub-chip-btn${dockMode === 'code_edit' ? ' active' : ''}`}
                  data-testid="dock-mode-code-edit"
                  aria-pressed={dockMode === 'code_edit'}
                  onClick={() => setDockMode('code_edit')}
                >
                  <Code2 size={12} aria-hidden="true" />
                  <span>{diffState.remote ? 'Code Edit (Remote)' : 'Code Edit (Local HMR)'}</span>
                </button>
              </div>
              <button
                type="button"
                className={`hub-chip-btn${diffOpen ? ' active' : ''}`}
                data-testid="dock-diff-toggle"
                aria-expanded={diffOpen}
                onClick={() => {
                  const next = !diffOpen
                  setDiffOpen(next)
                  if (next && !diffState.remote) void fetchStudioDiff()
                }}
              >
                <GitCompare size={12} aria-hidden="true" />
                <span>{diffState.remote ? 'Diff' : `Diff (${diffState.files.length})`}</span>
              </button>
            </>
          )}

          <label className="sr-only" htmlFor="dock-harness-select">
            Active harness
          </label>
          <select
            id="dock-harness-select"
            data-testid="dock-harness-select"
            className="hub-studio-input text-xs py-0.5 px-1.5"
            aria-label="Select target harness"
            value={selectedHarness}
            onChange={(e) => setSelectedHarness(e.target.value as MultiHarnessId)}
          >
            {harnesses.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label} ({h.available ? `${h.workers_online || 1} online` : 'offline'})
              </option>
            ))}
          </select>

          <span
            className={`hub-dock-status ${agyStatus.available ? 'is-ready' : 'is-local'}`}
            data-testid="dock-agy-status"
          >
            {agyStatus.label}
          </span>

          <DevMockToggle compact />

          <button
            type="button"
            className="hub-icon-btn"
            aria-label={collapsed ? 'Expand Studio dock' : 'Collapse Studio dock'}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>

          <button
            type="button"
            className="hub-icon-btn"
            data-testid="dock-close-btn"
            aria-label="Close Studio Mode"
            onClick={closeStudio}
          >
            <X size={14} />
          </button>
        </div>

        {!collapsed && (
          <>
            {drawMode && (
              <div className="hub-dock-drawbar" data-testid="dock-draw-toolbar">
                {DOCK_DRAW_TOOLS.map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={drawTool === id}
                    className={`hub-chip-btn${drawTool === id ? ' active' : ''}`}
                    onClick={() => setDrawTool(id)}
                  >
                    <Icon size={12} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))}
                <span className="hub-vsep" />
                {DEFAULT_DRAW_COLORS.slice(0, 4).map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Annotation color ${c}`}
                    aria-pressed={drawColor === c}
                    className={`puck-swatch-btn${drawColor === c ? ' ring-1 ring-white scale-110' : ' opacity-75'}`}
                    style={{ background: c }}
                    onClick={() => setDrawColor(c)}
                  />
                ))}
                <button
                  type="button"
                  className="hub-icon-btn"
                  aria-label="Undo annotation stroke"
                  disabled={!canUndoDraw(drawHistory)}
                  onClick={handleDrawUndo}
                >
                  <Undo2 size={12} />
                </button>
                <button
                  type="button"
                  className="hub-icon-btn"
                  aria-label="Clear annotations"
                  disabled={strokes.length === 0}
                  onClick={handleDrawClear}
                >
                  <Trash2 size={12} />
                </button>
                <button
                  type="button"
                  className="hub-chip-btn"
                  onClick={() => setDrawMode(false)}
                >
                  Done
                </button>
              </div>
            )}

            {(pickedElement || strokes.length > 0) && (
              <div className="hub-dock-chips" data-testid="dock-context-chips">
                {pickedElement && (
                  <span className="hub-dock-chip" data-testid="dock-picked-chip">
                    <Crosshair size={11} aria-hidden="true" />
                    <span>{pickedElement.selector}</span>
                    <button
                      type="button"
                      className="hub-icon-btn"
                      aria-label="Remove picked element chip"
                      onClick={() => setPickedElement(null)}
                    >
                      <X size={11} />
                    </button>
                  </span>
                )}
                {strokes.length > 0 && (
                  <span className="hub-dock-chip" data-testid="dock-annotation-chip">
                    <PenTool size={11} aria-hidden="true" />
                    <span>
                      {strokes.length} annotation{strokes.length === 1 ? '' : 's'}
                    </span>
                    <button
                      type="button"
                      className="hub-icon-btn"
                      aria-label="Clear annotation chip"
                      onClick={handleDrawClear}
                    >
                      <X size={11} />
                    </button>
                  </span>
                )}
              </div>
            )}

            {diffState.enabled && diffOpen && (
              <div
                className="hub-dock-diff-drawer"
                data-testid="dock-diff-drawer"
                role="region"
                aria-label={diffState.remote ? 'Remote worktree diff preview' : 'Local worktree diff preview'}
              >
                <div className="hub-dock-diff-head">
                  <div className="hub-dock-diff-meta">
                    <GitCompare size={12} aria-hidden="true" />
                    <span>{diffState.branch || 'worktree'}</span>
                    {diffState.stat ? <span className="hub-dock-diff-stat">{diffState.stat}</span> : null}
                  </div>
                  <div className="hub-dock-diff-actions">
                    <button
                      type="button"
                      className="hub-chip-btn"
                      data-testid="dock-diff-refresh"
                      disabled={diffBusy || diffState.remote}
                      onClick={() => void fetchStudioDiff()}
                    >
                      <RefreshCw size={11} aria-hidden="true" />
                      <span>Refresh</span>
                    </button>
                    <button
                      type="button"
                      className="hub-chip-btn"
                      data-testid="dock-diff-copy-handoff"
                      disabled={diffState.files.length === 0 && !diffState.diff}
                      onClick={() => void handleCopyPrHandoff()}
                    >
                      <Copy size={11} aria-hidden="true" />
                      <span>Copy PR Handoff</span>
                    </button>
                    <button
                      type="button"
                      className="hub-chip-btn"
                      data-testid="dock-diff-revert-all"
                      disabled={diffBusy || diffState.files.length === 0}
                      onClick={() => void handleRevertDiff()}
                    >
                      <RotateCcw size={11} aria-hidden="true" />
                      <span>Revert All</span>
                    </button>
                    <button
                      type="button"
                      className="hub-icon-btn"
                      aria-label="Close diff preview"
                      onClick={() => setDiffOpen(false)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
                {diffState.prUrl && <a href={diffState.prUrl}>View pull request</a>}
                {diffState.files.length === 0 && !diffState.diff ? (
                  <div className="hub-dock-diff-empty">Working tree clean — no local edits yet.</div>
                ) : (
                  <>
                    <ul className="hub-dock-diff-files">
                      {diffState.files.map((f) => (
                        <li key={f.path} className="hub-dock-diff-file">
                          <span className="hub-dock-diff-status">{f.status}</span>
                          <span className="hub-dock-diff-path">{f.path}</span>
                          <button
                            type="button"
                            className="hub-chip-btn"
                            disabled={diffBusy}
                            aria-label={`Revert ${f.path}`}
                            onClick={() => void handleRevertDiff(f.path)}
                          >
                            <RotateCcw size={10} aria-hidden="true" />
                            <span>Revert</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {diffState.diff && (
                      <pre className="hub-dock-diff-pre" data-testid="dock-diff-pre">
                        {diffState.diff}
                      </pre>
                    )}
                    {diffState.truncated && (
                      <div className="hub-dock-diff-empty">Diff output truncated for preview.</div>
                    )}
                  </>
                )}
              </div>
            )}

            {editJob && (
              <StudioEditJobPanel
                job={editJob}
                now={jobNow}
                workersOnline={jobWorkers}
                onCopyDiff={() => void copyJobDiff()}
                onFollowUp={startFollowUp}
                onDismiss={() => setEditJob(null)}
              />
            )}

            <div
              className="hub-dock-seeing-badge"
              data-testid="dock-seeing-badge"
              role="status"
              aria-live="polite"
            >
              <span>
                {(() => {
                  const activePageId = isNativeStudioPath(pathname)
                    ? resolveStudioPageIdForPath(pathname, doc, studioPageId)
                    : ensureRoutePageDoc(doc, pathname).page.id
                  const activePage = doc.pages.find((p) => p.id === activePageId || p.slug === activePageId)
                  const pageLabel = activePage?.name || activePageId
                  const widgetCount = activePage?.blocks.length ?? 0
                  const targetLabel = pickedElement
                    ? formatPickedElementHumanLabel(pickedElement)
                    : pathname
                  const parts = [
                    `Seeing: ${targetLabel}`,
                    pageLabel,
                    `${widgetCount} widget${widgetCount === 1 ? '' : 's'}`,
                  ]
                  if (strokes.length > 0) {
                    parts.push(`${strokes.length} annotation${strokes.length === 1 ? '' : 's'}`)
                  }
                  return parts.join(' · ')
                })()}
              </span>
            </div>

            <form className="hub-dock-chat" data-testid="dock-chat-form" onSubmit={handleSubmit}>
              <input
                ref={promptRef}
                type="text"
                className="hub-studio-input flex-1"
                aria-label={dockMode === 'code_edit' ? (diffState.remote ? 'Describe remote code edit' : 'Describe local code edit') : 'Ask Studio AI to edit this page'}
                placeholder={
                  dockMode === 'code_edit'
                    ? (diffState.remote ? 'Describe a remote code edit…' : 'Describe code edit for local worktree HMR (selector + drawing attached)…')
                    : 'Ask AI to add docker widget, apply preset, move up, or undo…'
                }
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
              <button
                type="button"
                className="hub-chip-btn"
                data-testid="dock-vote-keep"
                disabled={voteBusy !== null}
                aria-label="Vote Keep for selected element or note"
                onClick={() => void handlePreferenceVote('keep')}
              >
                <ThumbsUp size={12} aria-hidden="true" />
                <span>{voteBusy === 'keep' ? 'Saving…' : 'Keep'}</span>
              </button>
              <button
                type="button"
                className="hub-chip-btn"
                data-testid="dock-vote-never"
                disabled={voteBusy !== null}
                aria-label="Vote Never Again for selected element or note"
                onClick={() => void handlePreferenceVote('never_again')}
              >
                <ThumbsDown size={12} aria-hidden="true" />
                <span>{voteBusy === 'never_again' ? 'Saving…' : 'Never Again'}</span>
              </button>
              <button
                type="submit"
                className="hub-btn-primary"
                disabled={busy}
                aria-label="Send Studio prompt"
              >
                <Send size={13} aria-hidden="true" />
                <span>{busy ? 'Sending…' : 'Send'}</span>
              </button>
            </form>

            {agentReply && (
              <div
                className="hub-dock-reply-box"
                data-testid="dock-agent-reply"
                role="region"
                aria-label={`${agentReply.harness} reply`}
                style={{
                  marginTop: '0.5rem',
                  maxHeight: '14rem',
                  overflowY: 'auto',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  borderRadius: '0.5rem',
                  border: '1px solid var(--border, rgba(255,255,255,0.12))',
                  background: 'var(--surface-elevated, rgba(15,23,42,0.85))',
                  padding: '0.625rem 0.75rem',
                  fontSize: '0.8125rem',
                  lineHeight: 1.45,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.25rem' }}>
                  <strong style={{ fontSize: '0.75rem', opacity: 0.8 }}>{agentReply.harness}</strong>
                  <button
                    type="button"
                    className="hub-icon-btn"
                    aria-label="Dismiss agent reply"
                    onClick={() => setAgentReply(null)}
                  >
                    <X size={12} />
                  </button>
                </div>
                <div>{agentReply.text}</div>
              </div>
            )}

            {notice && (
              <div className="hub-dock-notice" role="status" aria-live="polite">
                {notice}
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}
