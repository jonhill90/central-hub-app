'use client'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { usePathname } from 'next/navigation'
import {
  ChevronDown,
  ChevronUp,
  Circle,
  Crosshair,
  MoveUpRight,
  PenTool,
  Send,
  Sparkles,
  Square,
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
  exportDrawingToSvg,
  pushDrawState,
  undoDrawHistory,
  type DrawHistory,
  type DrawPoint,
  type DrawStroke,
} from '@/lib/studio-widget-helpers'
import { useHubWorkspace } from './HubWorkspaceProvider'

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
  | { kind: 'appearance'; theme?: 'hill90' | 'light'; density?: 'comfortable' | 'compact'; summary: string }
  | { kind: 'ops'; ops: DockLayoutOp[]; roomOps: Record<string, unknown>[]; summary: string }
  | { kind: 'compile_only' }

interface AgyStatusSnapshot {
  available: boolean
  label: string
}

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
  const textSnippet = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  const rect = el.getBoundingClientRect()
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
    tag: el.tagName.toLowerCase(),
    role,
    label: (ariaLabel || textSnippet || el.tagName.toLowerCase()).slice(0, 60),
    rect: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    },
  }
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
  const normalizedForExport: DrawStroke[] = strokes.map((s) => ({
    kind: s.kind === 'circle' ? 'rect' : s.kind,
    color: s.color,
    strokeWidth: s.strokeWidth,
    points: s.points,
  }))
  const svg = exportDrawingToSvg(normalizedForExport, {
    width: Math.max(100, Math.round(viewport.width || 1280)),
    height: Math.max(100, Math.round(viewport.height || 720)),
    title: 'Studio screen annotation',
  })
  return {
    svg,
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

export function parseChatLayoutIntent(
  prompt: string,
  pickedElement?: PickedElementInfo | null,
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
    const theme = wantsLight ? 'light' : wantsDark ? 'hill90' : undefined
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

  // Remove picked element or named block
  if (/(remove|delete|hide|drop)\b/.test(lower)) {
    const isPickedRef = /\b(this|selected|picked|it)\b/.test(lower) && Boolean(pickedElement?.blockId || pickedElement?.packId)
    const query = isPickedRef
      ? pickedElement?.blockId || pickedElement?.packId || ''
      : pickedElement?.blockId ||
        pickedElement?.packId ||
        clean
          .replace(/^(remove|delete|hide|drop)\s+(the\s+)?/i, '')
          .replace(/\s+(widget|block|card|element)$/i, '')
          .trim()
    if (query) {
      return {
        kind: 'ops',
        ops: [
          {
            op: 'remove_widget',
            blockId: pickedElement?.blockId ?? undefined,
            query,
          },
        ],
        roomOps: [{ op: 'remove_widget', widget_id: pickedElement?.blockId ?? query }],
        summary: `Removed matching block (${query})`,
      }
    }
  }

  // Move picked element or named block up/down
  if (/(move|shift|nudge)\b/.test(lower) && /\b(up|down|top|bottom|earlier|later)\b/.test(lower)) {
    const direction = /\b(up|top|earlier)\b/.test(lower) ? 'up' : 'down'
    const query =
      pickedElement?.blockId ||
      pickedElement?.packId ||
      clean
        .replace(/^(move|shift|nudge)\s+(the\s+)?/i, '')
        .replace(/\b(up|down|top|bottom|earlier|later|this|selected|picked)\b/gi, '')
        .replace(/\s+(widget|block|card|element)$/i, '')
        .trim()
    if (query) {
      return {
        kind: 'ops',
        ops: [
          {
            op: 'move_widget',
            blockId: pickedElement?.blockId ?? undefined,
            query,
            direction,
          },
        ],
        roomOps: [],
        summary: `Moved ${query} ${direction}`,
      }
    }
  }

  // Multi-pack add (e.g. "add docker and local-gpu widgets")
  if (/\badd\b/.test(lower)) {
    const afterAdd = lower.replace(/^.*?\badd\s+(?:a\s+|the\s+)?/, '').replace(/\b(widgets?|blocks?|cards?|to\s+(?:this|the)\s+page|here|please)\b/gi, '').trim()
    const rawParts = afterAdd
      .split(/\s*(?:,|&|\band\b)\s*/i)
      .map((s) => s.trim().replace(/[^a-z0-9-\s]/g, '').trim())
      .filter((s) => s.length > 0 && !['a', 'an', 'the', 'widget', 'widgets'].includes(s))

    if (rawParts.length > 0) {
      const ops: DockLayoutOp[] = []
      const roomOps: Record<string, unknown>[] = []
      const labels: string[] = []
      for (const part of rawParts) {
        const tokens = part.split(/\s+/).filter(Boolean)
        const packId = tokens[0]
        const widgetId = tokens[1] && tokens[1] !== 'widget' && tokens[1] !== 'widgets' ? tokens[1] : 'summary'
        const title = `${packId} ${widgetId}`
          .split(/[-_\s]+/)
          .filter(Boolean)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
          .join(' ')
        ops.push({
          op: 'add_widget',
          packId,
          widgetId,
          title,
          kind: 'stat-strip',
          colSpan: 4,
        })
        roomOps.push({
          op: 'add_widget',
          widget: {
            id: `dock-${packId}-${widgetId}`.slice(0, 64),
            type: 'pack-widget',
            title,
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            props: { pack_id: packId, widget_id: widgetId, primitive: 'stat-strip', read_only: true },
          },
        })
        labels.push(packId)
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
  const { doc, setDoc, undo, studioPageId } = useHubWorkspace()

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
  const [notice, setNotice] = useState<string | null>(null)
  const [agyStatus, setAgyStatus] = useState<AgyStatusSnapshot>(
    initialAgyStatus ?? { available: false, label: 'agy: checking' },
  )

  const highlightedElRef = useRef<HTMLElement | null>(null)

  const clearHighlight = useCallback(() => {
    if (highlightedElRef.current) {
      highlightedElRef.current.classList.remove('hub-pick-highlight')
      highlightedElRef.current = null
    }
  }, [])

  // Lazy load live agy status once when dock mounts
  useEffect(() => {
    if (initialAgyStatus) return
    let active = true
    fetch('/api/v1/harnesses/agy/status', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!active) return
        if (res && (res.available === true || res.connected === true || res.status === 'ready')) {
          setAgyStatus({ available: true, label: 'agy: ready' })
        } else {
          setAgyStatus({ available: false, label: 'agy: local compile' })
        }
      })
      .catch(() => {
        if (active) setAgyStatus({ available: false, label: 'agy: offline' })
      })
    return () => {
      active = false
    }
  }, [initialAgyStatus])

  // Escape exits pick/draw modes cleanly
  useEffect(() => {
    if (!pickMode && !drawMode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setPickMode(false)
        setDrawMode(false)
        setDraftStroke(null)
        clearHighlight()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pickMode, drawMode, clearHighlight])

  // Click-to-pick hover outline + click capture
  useEffect(() => {
    if (!pickMode) {
      clearHighlight()
      return
    }
    const isInsideDock = (target: EventTarget | null) =>
      target instanceof HTMLElement && Boolean(target.closest('[data-testid="floating-studio-dock"]'))

    const onMove = (e: MouseEvent) => {
      if (isInsideDock(e.target)) {
        clearHighlight()
        return
      }
      const el = e.target as HTMLElement | null
      if (!el || el === highlightedElRef.current) return
      clearHighlight()
      el.classList.add('hub-pick-highlight')
      highlightedElRef.current = el
    }

    const onClick = (e: MouseEvent) => {
      if (isInsideDock(e.target)) return
      const el = e.target as HTMLElement | null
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

    // Fire prompt compile request (best effort; falls back cleanly to local op execution)
    let compiledNote = ''
    try {
      const res = await fetch('/api/v1/prompt/compile', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({
          prompt: payload.prompt,
          context: {
            routePath: payload.routePath,
            pageId: payload.pageId,
            pickedElement: payload.pickedElement,
            annotation: payload.annotation,
          },
        }),
      })
      if (res.ok) {
        const json = (await res.json()) as { summary?: string; compiled?: string }
        compiledNote = json.summary || json.compiled || ''
      }
    } catch {
      /* offline / local preview fallback */
    }

    const intent = parseChatLayoutIntent(trimmed, pickedElement)
    if (intent.kind === 'undo') {
      undo()
      persistRoomOpLocal({ op: 'undo_layout' })
      setNotice('Undid last Studio change.')
    } else if (intent.kind === 'appearance') {
      setDoc((prev) => ({
        ...prev,
        ...(intent.theme ? { theme: intent.theme } : {}),
        ...(intent.density ? { density: intent.density } : {}),
      }))
      setNotice(intent.summary)
    } else if (intent.kind === 'ops') {
      setDoc((prev) => {
        const ensured = isNativeStudioPath(pathname)
          ? { doc: prev, page: prev.pages.find((p) => p.id === activePageId) ?? prev.pages[0] }
          : ensureRoutePageDoc(prev, pathname)
        let next = ensured.doc
        for (const op of intent.ops) {
          next = applyDockLayoutOp(next, ensured.page.id, op)
        }
        return next
      })
      for (const roomOp of intent.roomOps) {
        persistRoomOpLocal(roomOp)
      }
      setNotice(intent.summary)
    } else {
      // Deeper code/visual edit beyond deterministic layout ops -> dispatch to intake (+ agy conversation when connected)
      let dispatchedTo: string[] = []
      try {
        const intakeRes = await fetch('/api/v1/intake', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Central-Hub-Action': '1',
          },
          body: JSON.stringify({
            title: payload.prompt.slice(0, 80),
            summary: compiledNote || payload.prompt,
            source: 'studio-dock',
            context: {
              routePath: payload.routePath,
              pageId: payload.pageId,
              pickedElement: payload.pickedElement,
              annotation: payload.annotation,
            },
          }),
        })
        if (intakeRes.ok) dispatchedTo.push('intake')
      } catch {
        /* non-fatal fallback */
      }
      if (agyStatus.available) {
        try {
          const agyRes = await fetch('/api/v1/harnesses/agy/conversations', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Central-Hub-Action': '1',
            },
            body: JSON.stringify({
              prompt: payload.prompt,
              routePath: payload.routePath,
              pickedElement: payload.pickedElement,
              annotation: payload.annotation,
            }),
          })
          if (agyRes.ok) dispatchedTo.push('agy')
        } catch {
          /* non-fatal fallback */
        }
      }
      if (dispatchedTo.length > 0) {
        setNotice(`Dispatched to ${dispatchedTo.join(' + ')}${compiledNote ? ` · ${compiledNote.slice(0, 60)}` : ''}`)
      } else {
        setNotice(compiledNote ? `Compiled: ${compiledNote.slice(0, 80)}` : 'Prompt compiled (local preview).')
      }
    }

    setPrompt('')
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

          <span
            className={`hub-dock-status ${agyStatus.available ? 'is-ready' : 'is-local'}`}
            data-testid="dock-agy-status"
          >
            {agyStatus.label}
          </span>

          <button
            type="button"
            className="hub-icon-btn"
            aria-label={collapsed ? 'Expand Studio dock' : 'Collapse Studio dock'}
            onClick={() => setCollapsed((prev) => !prev)}
          >
            {collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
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

            <form className="hub-dock-chat" data-testid="dock-chat-form" onSubmit={handleSubmit}>
              <input
                type="text"
                className="hub-studio-input flex-1"
                aria-label="Ask Studio AI to edit this page"
                placeholder="Ask AI to add docker widget, apply preset, move up, or undo…"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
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
