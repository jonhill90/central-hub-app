'use client'
// /facts' Living Knowledge Graph (spec 0050), the page's default view. The facts read on the server are filtered in the
// browser (search, entity kind, trust grade, and a bi-temporal scrubber: when a fact held in the world, valid time, and
// when the graph knew it, recorded time), then drawn on a canvas: up to 250 nodes, a force-directed simulation over
// radial layers (one orbit a kind), pan by dragging the background, zoom with the wheel or the + / - / Reset buttons,
// drag a node to pin it (double-click releases it). Picking a node ripples out its impact neighbourhood (its blast
// radius on the canvas: every fact two hops each way, upstream and downstream) and opens the provenance inspector. Hologram · Living Brain (on by default; a dark lattice with luminous edges in the dark
// theme, a crisp blueprint grid in the light one) sends energy pulses along the active edges and rings each node the
// agents recently touched (living-graph.ts says from which rows). prefers-reduced-motion, or Reduced motion on
// /profile, stops every animation: the graph is settled before it is drawn and drawn again only when something changes.
//
// The server, and a browser with no script, draw spec 0030's static SVG of the same facts (at most 60 nodes); the canvas
// takes its place once the page runs. Nothing here changes a fact.
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Crosshair, Minus, Plus, RotateCcw, Search, Sparkles, X } from 'lucide-react'
import type { Fact, RunSummary, TrustGrade } from '@/lib/hub'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'
import { ENTITY_KINDS, GRADES, asOfTicks, entityKind, factsAsOf, isEntity, factsOfGrade, layoutFactsGraph, neighbourhood, type EntityKind, type FactsGraph } from '@/lib/facts-graph-layout'
import { shortestPath } from '@/lib/kg'
import { BUNDLED_ONTOLOGY, type Ontology } from '@/lib/ontology'
import { THEME_EVENT, PREFS_EVENT, loadPrefs } from '@/lib/profile-prefs'
import { brandMark, isBrandSlug } from '@/lib/brand-icons'
import {
  NODE_CAP, TOUCH_KINDS, agentTouches, blastRadius, bounds, buildLivingGraph, factsValidAt, fitView, graphMetrics, hash01, searchNodes, settle, stepLayout,
  validTicks, zoomAt, type BlastRadius, type GraphMetrics, type LabelBox, type LgEdge, type LivingGraph, type Touch,
} from '@/lib/living-graph'
import { BlastAndPath, SourceBadge } from './FactsKnowledge'

const when = (t: string | null, open: string) => (t ? t.replace('T', ' ').replace('Z', ' UTC') : open)
const TOUCH_LABEL = { read: 'read', asserted: 'asserted', verified: 'verified' } as const

function GradeLegend() {
  return <ul className="kind-legend" aria-label="Trust grades">{GRADES.map((g) => <li key={g} className={`tg-${g}`}><span className="tg-swatch" aria-hidden="true" />{g}</li>)}</ul>
}

function FactLine({ f, self }: { f: Fact; self: string }) {
  return (
    <li className="insp-fact">
      <span className={`pill grade grade-${f.trust_grade}`}>{f.trust_grade}</span> <SourceBadge f={f} />{' '}
      {f.subject_id === self ? <><code>{f.predicate}</code> → {f.object_value}</> : <>{f.subject_id} <code>{f.predicate}</code> →</>}
      {f.superseded_at && <span className="chip">superseded</span>}
      <br /><small className="muted">{f.evidence.source_kind}: <code>{f.evidence.source_ref}</code>{f.evidence.content_sha256 ? ` · sha256 ${f.evidence.content_sha256.slice(0, 12)}` : ''}</small>
    </li>
  )
}

/** The facts an edge list draws for one node: outgoing (it is the subject) and incoming (it is the object). */
function factsOf(edges: readonly Pick<LgEdge, 'factId' | 'from' | 'to'>[], facts: Fact[], id: string) {
  const byId = new Map(facts.map((f) => [f.fact_id, f]))
  const outgoing: Fact[] = [], incoming: Fact[] = []
  for (const e of edges) {
    const f = byId.get(e.factId)
    if (!f) continue
    if (e.from === id) outgoing.push(f)
    else if (e.to === id) incoming.push(f)
  }
  return { outgoing, incoming }
}

// --- the canvas ---------------------------------------------------------------------------------------------------------

interface Palette {
  bg: string; surface: string; text: string; muted: string; border: string; info: string; warn: string
  /** The hologram's live colour: --cat-3 (STD-0002 keeps --accent for links and the menu). */
  accent: string; danger: string
  cat1: string; cat2: string; cat3: string; dark: boolean
}
function readPalette(el: Element): Palette {
  const s = getComputedStyle(el)
  // Every colour is a theme token (tokens.css); a token the page does not set falls back to a CSS colour name.
  const v = (k: string, d: string) => s.getPropertyValue(k).trim() || d
  const bg = v('--bg', 'black')
  const m = /^#([0-9a-f]{6})$/i.exec(bg)
  const lum = m ? (() => { const n = parseInt(m[1], 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 })() : 0
  return {
    bg, surface: v('--surface', 'black'), text: v('--text', 'white'), muted: v('--muted', 'gray'), border: v('--border', 'dimgray'),
    info: v('--info', 'lightblue'), warn: v('--warn', 'gold'), accent: v('--cat-3', 'seagreen'), danger: v('--danger', 'salmon'),
    cat1: v('--cat-1', 'royalblue'), cat2: v('--cat-2', 'chocolate'), cat3: v('--cat-3', 'seagreen'), dark: lum < 0.5,
  }
}
const kindColor = (p: Palette, ek: EntityKind | null) => (ek === 'agent' ? p.cat1 : ek === 'system' ? p.cat2 : ek === 'host' ? p.cat3 : ek === 'db' ? p.text : ek === null ? p.border : p.muted)
const gradeColor = (p: Palette, g: TrustGrade) => (g === 'measured_live' ? p.text : g === 'sourced' ? p.info : g === 'inferred' ? p.muted : p.warn)
const touchColor = (p: Palette, k: Touch['kind']) => (k === 'read' ? p.info : k === 'asserted' ? p.accent : p.warn)
const GLYPH = Object.fromEntries(ENTITY_KINDS.map((k) => [k.id, k.glyph])) as Record<EntityKind, string>
const alpha = (hex: string, a: number) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`
}
/** The brand mark a node's id names (`system:grafana`, `agent:claude-builder`), or null. */
function brandOf(id: string): string | null {
  const rest = id.includes(':') ? id.slice(id.indexOf(':') + 1) : id
  return rest.toLowerCase().split(/[-_.:/@]/).find((t) => isBrandSlug(t)) ?? null
}
const pathCache = new Map<string, Path2D | null>()
function markPath(slug: string): Path2D | null {
  if (!pathCache.has(slug)) { try { pathCache.set(slug, typeof Path2D === 'undefined' ? null : new Path2D(brandMark(slug).d)) } catch { pathCache.set(slug, null) } }
  return pathCache.get(slug) ?? null
}

/** Spec 0051: what the last frame drew, for the real-data harness to read as window.__HUB_GRAPH_METRICS__. A measurement
 *  only: it reads the frame's own numbers and changes nothing drawn. */
function publishMetrics(graph: LivingGraph, v: { k: number }, w: number, h: number, labels: LabelBox[], simAlpha: number) {
  (window as unknown as { __HUB_GRAPH_METRICS__?: GraphMetrics }).__HUB_GRAPH_METRICS__ = Object.freeze(graphMetrics(graph, v.k, w, h, labels, simAlpha))
}

interface StageProps {
  graph: LivingGraph; selected: string | null; onSelect: (id: string | null) => void; blast: BlastRadius | null
  touches: Map<string, Touch[]>; hologram: boolean; reduced: boolean; hits: ReadonlySet<string>
  pathEdges: ReadonlySet<string> | null; contra: ReadonlySet<string>; command: { op: 'in' | 'out' | 'fit' | 'focus'; id?: string; n: number }
}

function LiveStage({ graph, selected, onSelect, blast, touches, hologram, reduced, hits, pathEdges, contra, command }: StageProps) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const view = useRef({ x: 0, y: 0, k: 1 })
  const sim = useRef({ alpha: 1 })
  const hover = useRef<string | null>(null)
  const ripple = useRef<{ id: string; t0: number } | null>(null)
  const drag = useRef<{ mode: 'pan' | 'node'; id?: string; sx: number; sy: number; moved: number; vx: number; vy: number } | null>(null)
  const palette = useRef<Palette | null>(null)
  const dirty = useRef(true)
  const props = useRef({ selected, blast, touches, hologram, reduced, hits, pathEdges, contra })
  props.current = { selected, blast, touches, hologram, reduced, hits, pathEdges, contra }
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph])

  const size = () => { const c = canvas.current; return c ? { w: c.clientWidth, h: c.clientHeight } : { w: 800, h: 560 } }
  const fit = useCallback(() => { const { w, h } = size(); view.current = fitView(bounds(graph.nodes), w, h); dirty.current = true }, [graph])
  const hit = (sx: number, sy: number) => {
    const v = view.current, wx = (sx - v.x) / v.k, wy = (sy - v.y) / v.k
    let best: string | null = null, bd = Infinity
    for (const n of graph.nodes) { const d = Math.hypot(n.x - wx, n.y - wy); if (d < n.r + 6 / v.k && d < bd) { bd = d; best = n.id } }
    return best
  }

  // A new graph: settle it at once when motion is reduced, else let it move into place; then fit it.
  useEffect(() => {
    if (reduced) { settle(graph, 220); sim.current.alpha = 0 } else { settle(graph, 40); sim.current.alpha = 0.6 }
    fit()
  }, [graph, reduced, fit])

  useEffect(() => { dirty.current = true }, [selected, blast, touches, hologram, hits, pathEdges, contra])
  useEffect(() => { if (selected && !reduced) ripple.current = { id: selected, t0: performance.now() } }, [selected, reduced])

  useEffect(() => {
    if (command.n === 0) return
    const { w, h } = size()
    if (command.op === 'fit') fit()
    else if (command.op === 'in' || command.op === 'out') view.current = zoomAt(view.current, command.op === 'in' ? 1.25 : 0.8, w / 2, h / 2)
    else if (command.op === 'focus' && command.id) {
      const n = byId.get(command.id)
      if (n) { const k = Math.max(view.current.k, 0.9); view.current = { k, x: w / 2 - n.x * k, y: h / 2 - n.y * k } }
    }
    dirty.current = true
  }, [command, fit, byId])

  // Colours from the theme's tokens, read again when the theme changes.
  useEffect(() => {
    const read = () => { if (wrap.current) { palette.current = readPalette(wrap.current); dirty.current = true } }
    read()
    const mq = window.matchMedia?.('(prefers-color-scheme: light)')
    document.addEventListener(THEME_EVENT, read); mq?.addEventListener?.('change', read)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { dirty.current = true })
    if (canvas.current) ro?.observe(canvas.current)
    return () => { document.removeEventListener(THEME_EVENT, read); mq?.removeEventListener?.('change', read); ro?.disconnect() }
  }, [])

  // The wheel zooms about the cursor; it is a non-passive listener so the page does not scroll under it.
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = c.getBoundingClientRect()
      view.current = zoomAt(view.current, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top)
      dirty.current = true
    }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => c.removeEventListener('wheel', wheel)
  }, [])

  // The frame loop: the simulation while it is warm, then a redraw only when something changed, or every frame while
  // the hologram's pulses or a ripple are animating (never with motion reduced).
  useEffect(() => {
    let raf = 0
    const frame = (now: number) => {
      const p = props.current
      if (sim.current.alpha > 0.004) { stepLayout(graph, sim.current.alpha); sim.current.alpha *= 0.985; dirty.current = true }
      const animating = !p.reduced && (p.hologram || (ripple.current !== null && now - ripple.current.t0 < 1600))
      if (dirty.current || animating) { draw(now); dirty.current = false }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  })

  function draw(now: number) {
    const c = canvas.current, pal = palette.current
    if (!c || !pal) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = c.clientWidth, h = c.clientHeight
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const ctx = c.getContext('2d')
    if (!ctx) return
    const { selected: sel, blast: br, touches: tc, hologram: holo, reduced: still, hits: hs, pathEdges: pe, contra: ct } = props.current
    const v = view.current
    const glow = holo && pal.dark
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    // Backdrop: a deep radial field and an orbital lattice (dark), a blueprint grid (light), or the plain surface.
    if (glow) {
      const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.max(w, h) * 0.75)
      g.addColorStop(0, alpha(pal.accent, 0.10)); g.addColorStop(0.5, pal.surface); g.addColorStop(1, pal.bg)
      ctx.fillStyle = g
    } else ctx.fillStyle = pal.surface
    ctx.fillRect(0, 0, w, h)
    if (holo && !pal.dark) {
      ctx.strokeStyle = alpha(pal.info, 0.10); ctx.lineWidth = 1
      const step = 24 * v.k
      if (step > 6) {
        ctx.beginPath()
        for (let x = ((v.x % step) + step) % step; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h) }
        for (let y = ((v.y % step) + step) % step; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y) }
        ctx.stroke()
      }
    }
    ctx.save()
    ctx.translate(v.x, v.y); ctx.scale(v.k, v.k)
    if (holo) {
      const turn = still ? 0 : now / 60000
      ctx.lineWidth = 1 / v.k
      for (const [i, r] of graph.rings.entries()) {
        if (!r) continue
        ctx.strokeStyle = alpha(pal.dark ? pal.accent : pal.info, pal.dark ? 0.16 : 0.22)
        ctx.setLineDash(i % 2 ? [2 / v.k, 6 / v.k] : [8 / v.k, 6 / v.k]); ctx.lineDashOffset = turn * 400 * (i % 2 ? -1 : 1)
        ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke()
      }
      ctx.setLineDash([])
      const outer = Math.max(...graph.rings, 120)
      ctx.strokeStyle = alpha(pal.dark ? pal.accent : pal.info, 0.08)
      ctx.beginPath()
      for (let a = 0; a < 12; a++) { const t = (a / 12) * Math.PI * 2 + turn; ctx.moveTo(0, 0); ctx.lineTo(Math.cos(t) * outer, Math.sin(t) * outer) }
      ctx.stroke()
    }
    const dimNode = (id: string) => (br ? !br.hops.has(id) : false)
    const touched = new Set(tc.keys())
    // Edges.
    for (const e of graph.edges) {
      const a = byId.get(e.from), b = byId.get(e.to)
      if (!a || !b) continue
      const way = br?.edges.get(e.id)
      const onPath = pe?.has(e.id) ?? false
      const dim = (br && !way) || (pe && !onPath)
      const col = onPath ? pal.accent : way === 'in' ? pal.info : way === 'out' ? pal.accent : gradeColor(pal, e.grade)
      ctx.globalAlpha = dim ? 0.12 : e.superseded ? 0.55 : 0.9
      ctx.strokeStyle = col
      ctx.lineWidth = (way || onPath ? 2.6 : 1.3) / Math.sqrt(v.k)
      ctx.setLineDash(e.superseded ? [5 / v.k, 4 / v.k] : [])
      if (glow && !dim) { ctx.shadowColor = col; ctx.shadowBlur = way || onPath ? 14 : 6 }
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
      ctx.shadowBlur = 0
      // Travelling energy pulses on the active edges: the blast radius, or edges at a touched node.
      const active = !dim && (way !== undefined || onPath || (!br && (touched.has(e.from) || touched.has(e.to))))
      if (holo && active && !still) {
        for (const k of [0, 0.5]) {
          const t = ((now / 1700 + hash01(e.id) + k) % 1)
          const px = way === 'in' ? b.x + (a.x - b.x) * t : a.x + (b.x - a.x) * t
          const py = way === 'in' ? b.y + (a.y - b.y) * t : a.y + (b.y - a.y) * t
          ctx.globalAlpha = 0.95
          ctx.fillStyle = col
          if (glow) { ctx.shadowColor = col; ctx.shadowBlur = 12 }
          ctx.beginPath(); ctx.arc(px, py, 2.6 / Math.sqrt(v.k), 0, Math.PI * 2); ctx.fill()
          ctx.shadowBlur = 0
        }
      }
    }
    ctx.setLineDash([]); ctx.globalAlpha = 1
    // Ripple from the picked node.
    const rp = ripple.current
    if (rp && !still && byId.has(rp.id)) {
      const n = byId.get(rp.id)!, t = (now - rp.t0) / 1600
      if (t < 1) for (const k of [0, 0.22, 0.44]) {
        const s = t - k
        if (s <= 0) continue
        ctx.globalAlpha = Math.max(0, 0.7 * (1 - s))
        ctx.strokeStyle = pal.accent; ctx.lineWidth = 2 / v.k
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r + s * 160, 0, Math.PI * 2); ctx.stroke()
      }
      ctx.globalAlpha = 1
    }
    // Nodes.
    const labelAll = v.k >= 0.75
    const labelBoxes: LabelBox[] = []
    for (const n of graph.nodes) {
      const dim = dimNode(n.id)
      const hop = br?.hops.get(n.id)
      const col = kindColor(pal, n.ek)
      ctx.globalAlpha = dim ? 0.18 : 1
      if (n.kind === 'literal') {
        ctx.fillStyle = pal.surface; ctx.strokeStyle = hs.has(n.id) ? pal.accent : pal.border; ctx.lineWidth = 1.5 / v.k
        ctx.beginPath(); ctx.moveTo(n.x, n.y - n.r); ctx.lineTo(n.x + n.r, n.y); ctx.lineTo(n.x, n.y + n.r); ctx.lineTo(n.x - n.r, n.y); ctx.closePath(); ctx.fill(); ctx.stroke()
      } else {
        // The kind's halo.
        if (holo) {
          const g = ctx.createRadialGradient(n.x, n.y, n.r * 0.6, n.x, n.y, n.r * (glow ? 2.4 : 1.7))
          g.addColorStop(0, alpha(col, glow ? 0.45 : 0.22)); g.addColorStop(1, alpha(col, 0))
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(n.x, n.y, n.r * (glow ? 2.4 : 1.7), 0, Math.PI * 2); ctx.fill()
        }
        ctx.fillStyle = pal.surface
        ctx.strokeStyle = n.id === sel ? pal.accent : hop !== undefined && br ? (br.upstream.has(n.id) ? pal.info : br.downstream.has(n.id) ? pal.accent : col) : col
        ctx.lineWidth = (n.id === sel ? 4 : n.ek === 'db' ? 4 : 2.4) / Math.sqrt(v.k)
        ctx.setLineDash(n.ek === 'run' ? [5, 3] : [])
        if (glow) { ctx.shadowColor = col; ctx.shadowBlur = n.id === sel ? 22 : 10 }
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
        ctx.shadowBlur = 0; ctx.setLineDash([])
        if (ct.has(n.id)) { ctx.strokeStyle = pal.danger; ctx.lineWidth = 2 / v.k; ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 4, 0, Math.PI * 2); ctx.stroke() }
        // Its brand mark or kind glyph.
        const slug = brandOf(n.id)
        const mark = slug ? markPath(slug) : null
        if (mark) {
          const s = (n.r * 1.15) / 24
          ctx.save(); ctx.translate(n.x - 12 * s, n.y - 12 * s); ctx.scale(s, s)
          const bm = brandMark(slug)
          if (bm.stroke) { ctx.strokeStyle = pal.text; ctx.lineWidth = 1.75; ctx.stroke(mark) } else { ctx.fillStyle = pal.text; ctx.fill(mark, bm.evenodd ? 'evenodd' : 'nonzero') }
          ctx.restore()
        } else {
          ctx.fillStyle = pal.text; ctx.font = `700 ${Math.round(n.r * 0.8)}px ui-monospace, SFMono-Regular, Menlo, monospace`
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
          ctx.fillText(GLYPH[n.ek ?? 'other'], n.x, n.y + 0.5)
        }
      }
      // Live agent touch rings: one arc per touch, coloured by what the agent did, turning slowly.
      const list = tc.get(n.id)
      if (list?.length && holo) {
        const span = (Math.PI * 2) / list.length
        const turn = still ? 0 : now / 2400
        list.forEach((t, i) => {
          ctx.strokeStyle = touchColor(pal, t.kind); ctx.lineWidth = 2.2 / Math.sqrt(v.k)
          if (glow) { ctx.shadowColor = ctx.strokeStyle; ctx.shadowBlur = 8 }
          ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 7, turn + i * span + 0.12, turn + (i + 1) * span - 0.12); ctx.stroke()
          ctx.shadowBlur = 0
        })
      }
      // Search hits.
      if (hs.has(n.id)) { ctx.strokeStyle = pal.warn; ctx.lineWidth = 2 / v.k; ctx.setLineDash([3 / v.k, 3 / v.k]); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 11, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]) }
      // Its label.
      const near = n.id === sel || n.id === hover.current || hs.has(n.id) || hop === 1
      if ((labelAll && !dim) || near) {
        const fs = 12 / Math.max(v.k, 0.75)
        ctx.font = `600 ${fs}px system-ui, sans-serif`; ctx.textAlign = n.kind === 'literal' ? 'left' : 'center'; ctx.textBaseline = 'top'
        const lx = n.kind === 'literal' ? n.x + n.r + 4 : n.x, ly = n.kind === 'literal' ? n.y - fs / 2 : n.y + n.r + 5
        ctx.lineWidth = 4 / v.k; ctx.strokeStyle = glow ? pal.bg : pal.surface; ctx.lineJoin = 'round'
        ctx.strokeText(n.label, lx, ly); ctx.fillStyle = n.kind === 'literal' ? pal.muted : pal.text; ctx.fillText(n.label, lx, ly)
        const tw = ctx.measureText(n.label).width
        labelBoxes.push({ x: v.x + (n.kind === 'literal' ? lx : lx - tw / 2) * v.k, y: v.y + ly * v.k, w: tw * v.k, h: fs * v.k })
      }
      ctx.globalAlpha = 1
    }
    // Predicate labels of the edges at the hovered or picked node.
    const focus = hover.current ?? sel
    if (focus) {
      ctx.font = `600 ${10.5 / Math.max(v.k, 0.75)}px ui-monospace, SFMono-Regular, Menlo, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      for (const e of graph.edges) {
        if (e.from !== focus && e.to !== focus) continue
        const a = byId.get(e.from)!, b = byId.get(e.to)!
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2
        const tw = ctx.measureText(e.predicate).width + 12 / v.k, th = 16 / Math.max(v.k, 0.75)
        ctx.fillStyle = glow ? alpha(pal.bg, 0.9) : pal.surface; ctx.strokeStyle = gradeColor(pal, e.grade); ctx.lineWidth = 1.2 / v.k
        ctx.beginPath(); ctx.roundRect?.(mx - tw / 2, my - th / 2, tw, th, th / 2); ctx.fill(); ctx.stroke()
        ctx.fillStyle = pal.text; ctx.fillText(e.predicate, mx, my + 0.5)
      }
    }
    ctx.restore()
    publishMetrics(graph, v, w, h, labelBoxes, sim.current.alpha)
  }

  const local =(e: { clientX: number; clientY: number }) => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  return (
    <div className={`lkg-stage${hologram ? ' holo' : ''}`} ref={wrap}>
      <canvas ref={canvas} className="lkg-canvas" tabIndex={0} role="img"
        aria-label={`Living knowledge graph: ${graph.nodes.length} nodes and ${graph.edges.length} edges. Drag to pan, scroll or press + and - to zoom, 0 to fit; pick nodes from the list after the graph.`}
        onPointerDown={(e) => {
          const p = local(e)
          const id = hit(p.x, p.y)
          canvas.current!.setPointerCapture(e.pointerId)
          drag.current = { mode: id ? 'node' : 'pan', id: id ?? undefined, sx: p.x, sy: p.y, moved: 0, vx: view.current.x, vy: view.current.y }
        }}
        onPointerMove={(e) => {
          const p = local(e), d = drag.current
          if (!d) {
            const id = hit(p.x, p.y)
            if (id !== hover.current) { hover.current = id; dirty.current = true; canvas.current!.style.cursor = id ? 'pointer' : 'grab' }
            return
          }
          d.moved = Math.max(d.moved, Math.hypot(p.x - d.sx, p.y - d.sy))
          if (d.mode === 'pan') { view.current = { ...view.current, x: d.vx + p.x - d.sx, y: d.vy + p.y - d.sy } } else if (d.id && d.moved > 3) {
            const n = byId.get(d.id)!, v = view.current
            n.x = (p.x - v.x) / v.k; n.y = (p.y - v.y) / v.k; n.pinned = true
            if (!reduced) sim.current.alpha = Math.max(sim.current.alpha, 0.25)
          }
          dirty.current = true
        }}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          canvas.current!.releasePointerCapture?.(e.pointerId)
          if (d && d.moved <= 3) onSelect(d.mode === 'node' && d.id ? (d.id === selected ? null : d.id) : null)
        }}
        onDoubleClick={(e) => { const p = local(e), id = hit(p.x, p.y); if (id) { byId.get(id)!.pinned = false; if (!reduced) sim.current.alpha = 0.3; dirty.current = true } }}
        onKeyDown={(e) => {
          const { w, h } = size()
          const step = 40
          if (e.key === '+' || e.key === '=') view.current = zoomAt(view.current, 1.25, w / 2, h / 2)
          else if (e.key === '-' || e.key === '_') view.current = zoomAt(view.current, 0.8, w / 2, h / 2)
          else if (e.key === '0') fit()
          else if (e.key === 'ArrowLeft') view.current = { ...view.current, x: view.current.x + step }
          else if (e.key === 'ArrowRight') view.current = { ...view.current, x: view.current.x - step }
          else if (e.key === 'ArrowUp') view.current = { ...view.current, y: view.current.y + step }
          else if (e.key === 'ArrowDown') view.current = { ...view.current, y: view.current.y - step }
          else if (e.key === 'Escape') onSelect(null)
          else return
          e.preventDefault(); dirty.current = true
        }} />
    </div>
  )
}

// --- the static picture (server, no script) -------------------------------------------------------------------------

function StaticGraph({ g, sel, setSel, setPathTo, pathEdges, pathNodes, contra }: {
  g: FactsGraph; sel: string | null; setSel: (id: string | null) => void; setPathTo: (v: string) => void
  pathEdges: Set<string> | null; pathNodes: Set<string> | null; contra: ReadonlySet<string>
}) {
  const node = sel ? g.nodes.find((n) => n.id === sel) ?? null : null
  const hood = pathEdges && pathNodes ? { nodes: pathNodes, edges: pathEdges } : node ? neighbourhood(g, node.id) : null
  return (
    <>
      {g.drawnFacts < g.facts && <p className="needs"><strong>Not every fact is drawn.</strong> {g.drawnFacts} of {g.facts} facts and {g.nodes.length} of {g.totalNodes} nodes fit the graph&apos;s limit; the table and cells show them all.</p>}
      <div className="graph-scroll">
        <svg className={`graph-svg facts-svg${hood ? ' spot' : ''}`} viewBox={`0 0 ${g.width} ${g.height}`} style={{ aspectRatio: `${g.width} / ${g.height}`, minWidth: Math.min(g.width, Math.max(640, Math.round(g.width * 0.7))), maxWidth: g.width, margin: '0 auto' }} role="group" aria-label={`Fact graph: ${g.nodes.length} nodes, ${g.edges.length} edges`} onClick={() => { setSel(null); setPathTo('') }}>
          <g className="fg-edges">
            {g.edges.map((e) => (
              <path key={e.id} d={e.path} className={`fg-edge tg-${e.grade}${e.superseded ? ' fg-old' : ''}${hood && !hood.edges.has(e.id) ? ' dim' : ''}${hood?.edges.has(e.id) ? ' lit' : ''}${pathEdges && hood?.edges.has(e.id) ? ' fg-path' : ''}`} />
            ))}
          </g>
          <g className="fg-tags">
            {g.edges.map((e) => {
              const w = e.predicate.length * 6.4 + 14
              return (
                <g key={e.id} className={`fg-tag tg-${e.grade}${e.superseded ? ' fg-old' : ''}${hood && !hood.edges.has(e.id) ? ' dim' : ''}`} transform={`translate(${e.lx},${e.ly})`}>
                  <title>{`${e.predicate} (${e.grade}${e.superseded ? ', superseded' : ''})`}</title>
                  <rect x={-w / 2} y={-9} width={w} height={18} rx={9} className="fg-tag-bg" />
                  <text y={4} textAnchor="middle" className="fg-tag-text">{e.predicate}</text>
                </g>
              )
            })}
          </g>
          <g className="fg-nodes">
            {g.nodes.map((n) => {
              const pick = () => setSel(sel === n.id ? null : n.id)
              const k = n.ek ? ENTITY_KINDS.find((x) => x.id === n.ek)! : null
              return (
                <g key={n.id} className={`fg-node fg-${n.kind}${sel === n.id ? ' on' : ''}${hood && !hood.nodes.has(n.id) ? ' dim' : ''}${contra.has(n.id) ? ' fg-contra' : ''}${pathNodes && hood?.nodes.has(n.id) ? ' fg-path' : ''}`} transform={`translate(${n.x},${n.y})`}
                  role="button" tabIndex={0} aria-pressed={sel === n.id} aria-label={`${n.kind === 'entity' ? `Entity (${k?.label ?? 'other'})` : 'Value'} ${n.label}, ${n.degree} ${n.degree === 1 ? 'fact' : 'facts'}`}
                  onClick={(ev) => { ev.stopPropagation(); pick(); setPathTo('') }} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); setPathTo('') } }}>
                  {n.kind === 'entity' ? <>
                    <circle r={n.r} className={`fg-dot fg-ek-${n.ek}`} />
                    <text y={4} textAnchor="middle" className="fg-ek-glyph" aria-hidden="true">{k?.glyph}</text>
                    <text y={n.r + 15} textAnchor="middle" className="fg-label">{n.label}</text>
                  </> : <>
                    <rect x={-n.w / 2} y={-11} width={n.w} height={22} rx={5} className="fg-lit" />
                    <text y={4} textAnchor="middle" className="fg-lit-text">{n.label}</text>
                  </>}
                </g>
              )
            })}
          </g>
        </svg>
      </div>
    </>
  )
}

// --- the view -------------------------------------------------------------------------------------------------------------

export interface LivingGraphProps {
  facts: Fact[]; query: Record<string, string>; initialGrade?: TrustGrade | null; initialAsOf?: number | null
  ontology?: Ontology; initialSelected?: string | null; initialPathTo?: string | null; contra?: Set<string>
  /** Spec 0050: the recent loop runs and /work tasks and events the touch rings are drawn from (none when not read). */
  runs?: RunSummary[] | null; tasks?: WorkTask[] | null; events?: WorkEvent[] | null
  /** Whether the hologram starts on; by default it does. */
  initialHologram?: boolean
}

export function LivingKnowledgeGraph({ facts, query, initialGrade = null, initialAsOf = null, ontology = BUNDLED_ONTOLOGY, initialSelected = null, initialPathTo = null, contra = new Set<string>(), runs = null, tasks = null, events = null, initialHologram = true }: LivingGraphProps) {
  const [live, setLive] = useState(false)
  const [reduced, setReduced] = useState(false)
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setLive(typeof HTMLCanvasElement !== 'undefined' && !!document.createElement('canvas').getContext)
    const mq = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const read = () => setReduced(!!mq?.matches || loadPrefs().motion === 'reduced')
    read(); setNow(Date.now())
    mq?.addEventListener?.('change', read); document.addEventListener(PREFS_EVENT, read)
    return () => { mq?.removeEventListener?.('change', read); document.removeEventListener(PREFS_EVENT, read) }
  }, [])
  const rTicks = useMemo(() => asOfTicks(facts), [facts])
  const vTicks = useMemo(() => validTicks(facts), [facts])
  const [grade, setGrade] = useState<TrustGrade | null>(initialGrade)
  const [kinds, setKinds] = useState<Set<EntityKind> | null>(null)
  const [asOf, setAsOf] = useState<number | null>(initialAsOf)
  const [validIdx, setValidIdx] = useState<number | null>(null)
  const [hologram, setHologram] = useState(initialHologram)
  const [q, setQ] = useState('')
  const [cmd, setCmd] = useState<StageProps['command']>({ op: 'fit', n: 0 })
  const at = asOf === null || rTicks.length < 2 ? null : rTicks[Math.min(asOf, rTicks.length - 1)]
  const vAt = validIdx === null || vTicks.length < 2 ? null : vTicks[Math.min(validIdx, vTicks.length - 1)]
  const known = useMemo(() => factsAsOf(facts, at), [facts, at])
  const valid = useMemo(() => factsValidAt(known, vAt), [known, vAt])
  const graded = useMemo(() => factsOfGrade(valid, grade), [valid, grade])
  const shown = useMemo(() => (kinds ? graded.filter((f) => kinds.has(entityKind(f.subject_id))) : graded), [graded, kinds])
  const lg = useMemo(() => (live ? buildLivingGraph(shown, NODE_CAP) : null), [live, shown])
  const sg = useMemo(() => (live ? null : layoutFactsGraph(shown)), [live, shown])
  const [sel, setSel] = useState<string | null>(initialSelected)
  const [pathTo, setPathTo] = useState(initialPathTo ?? '')
  const nodeIds = useMemo(() => new Set((lg ?? sg)?.nodes.map((n) => n.id) ?? []), [lg, sg])
  const drawnSel = !!sel && nodeIds.has(sel)
  const isEntityNode = drawnSel && !sel!.startsWith('lit:')
  const path = useMemo(() => (isEntityNode && sel && pathTo ? shortestPath(shown, sel, pathTo, 6, ontology) : null), [isEntityNode, sel, pathTo, shown, ontology])
  const pathEdges = path?.found ? new Set(path.path.map((s) => `e:${s.fact.fact_id}`)) : null
  const pathNodes = path?.found ? new Set(path.path.flatMap((s) => [s.from, s.to])) : null
  const blast = useMemo(() => (lg && sel && !path?.found ? blastRadius(lg, sel, 2) : null), [lg, sel, path?.found])
  const touches = useMemo(() => agentTouches({ facts: shown, runs, tasks, events, now }), [shown, runs, tasks, events, now])
  const hits = useMemo(() => new Set(lg ? searchNodes(lg.nodes, q) : []), [lg, q])
  const oldThen = known.filter((f) => f.superseded_at !== null).length
  const toggleKind = (k: EntityKind) => setKinds((cur) => {
    const next = new Set(cur ?? ENTITY_KINDS.map((x) => x.id))
    if (next.has(k)) next.delete(k); else next.add(k)
    return next.size === ENTITY_KINDS.length ? null : next
  })
  const focusOn = (id: string) => { setSel(id); setPathTo(''); setCmd((c) => ({ op: 'focus', id, n: c.n + 1 })) }
  const own = sel && drawnSel ? factsOf((lg ?? sg)!.edges, shown, sel) : null
  const selLabel = sel ? (sel.startsWith('lit:') ? sel.split('\u0000')[1] ?? sel : sel) : null
  const selKind = sel && !sel.startsWith('lit:') ? ENTITY_KINDS.find((k) => k.id === entityKind(sel)) : null
  const subjectOf = sel ? (!sel.startsWith('lit:') ? sel : own?.incoming[0]?.subject_id ?? null) : null
  const myTouches = sel ? touches.get(sel) ?? [] : []
  const touchCount = [...touches.values()].reduce((s, l) => s + l.length, 0)
  // How many entities of each kind the grade and time filters leave, whichever kinds are switched off.
  const kindCounts = useMemo(() => {
    const subjects = new Set(graded.map((f) => f.subject_id))
    const ents = new Set(graded.flatMap((f) => [f.subject_id, ...(isEntity(f.object_value, subjects) ? [f.object_value] : [])]))
    return ENTITY_KINDS.map((k) => ({ ...k, n: [...ents].filter((id) => entityKind(id) === k.id).length })).filter((k) => k.n)
  }, [graded])

  return (
    <section className={`graph-view lkg${hologram ? ' lkg-holo' : ''}`} aria-label="Knowledge graph">
      <div className="graph-bar fg-bar lkg-bar">
        {(() => { const d = lg ?? sg!; return <p className="muted small">{d.nodes.filter((n) => n.kind === 'entity').length} entities and {d.nodes.filter((n) => n.kind === 'literal').length} values, {d.drawnFacts} {d.drawnFacts === 1 ? 'fact' : 'facts'} as edges{lg ? ` (up to ${NODE_CAP} nodes)` : ''}. Pick a node for its blast radius and provenance.</p> })()}
        <div className="lkg-tools" role="toolbar" aria-label="Graph tools">
          <label className="lkg-search"><Search size={14} aria-hidden="true" /><span className="sr-only">Search the graph</span>
            <input type="search" value={q} placeholder="Search and focus…" maxLength={256} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const first = lg ? searchNodes(lg.nodes, q)[0] : undefined; if (first) focusOn(first) } }} /></label>
          <button type="button" className="btn sm" aria-label="Zoom in" onClick={() => setCmd((c) => ({ op: 'in', n: c.n + 1 }))}><Plus size={14} aria-hidden="true" /></button>
          <button type="button" className="btn sm" aria-label="Zoom out" onClick={() => setCmd((c) => ({ op: 'out', n: c.n + 1 }))}><Minus size={14} aria-hidden="true" /></button>
          <button type="button" className="btn sm" onClick={() => setCmd((c) => ({ op: 'fit', n: c.n + 1 }))}><RotateCcw size={14} aria-hidden="true" /> Reset</button>
          <button type="button" className="btn sm lkg-holo-toggle" aria-pressed={hologram} onClick={() => setHologram(!hologram)}><Sparkles size={14} aria-hidden="true" /> Hologram · Living Brain</button>
        </div>
        {q && lg && (
          <ul className="lkg-hits" aria-label="Search results">
            {[...hits].map((id) => <li key={id}><button type="button" className="chip" onClick={() => focusOn(id)}><Crosshair size={12} aria-hidden="true" /> {id.startsWith('lit:') ? id.split('\u0000')[1] : id}</button></li>)}
            {!hits.size && <li className="muted small">No node matches.</li>}
          </ul>
        )}
        <div className="sorter-buttons fg-grades" role="group" aria-label="Show one trust grade">
          <button type="button" aria-pressed={grade === null} onClick={() => setGrade(null)}>All <strong>{valid.length}</strong></button>
          {GRADES.map((x) => (
            <button key={x} type="button" aria-pressed={grade === x} onClick={() => setGrade(grade === x ? null : x)}>
              <span className={`dot tg-${x}`} aria-hidden="true" />{x} <strong>{valid.filter((f) => f.trust_grade === x).length}</strong>
            </button>
          ))}
        </div>
        {kindCounts.length > 1 && (
          <div className="ek-legend lkg-kinds" role="group" aria-label="Filter by ontology kind">
            {kindCounts.map((k) => (
              <button key={k.id} type="button" className={`ek-pill ek-${k.id}`} aria-pressed={!kinds || kinds.has(k.id)} onClick={() => toggleKind(k.id)}>
                <span className="ek-ring" aria-hidden="true">{k.glyph}</span>{k.label} <strong>{k.n}</strong>
              </button>
            ))}
          </div>
        )}
      </div>
      {(rTicks.length >= 2 || vTicks.length >= 2) && (
        <div className="lkg-time" role="group" aria-label="Bi-temporal validity scrubber">
          {vTicks.length >= 2 && (
            <div className="fg-asof lkg-valid">
              <label htmlFor="fg-valid-range" className="fg-asof-label">Valid at</label>
              <input id="fg-valid-range" type="range" min={0} max={vTicks.length - 1} step={1} value={validIdx ?? vTicks.length - 1}
                aria-valuetext={vAt ? when(vAt, '') : 'any time'} onChange={(e) => { const i = Number(e.target.value); setValidIdx(i >= vTicks.length - 1 ? null : i) }} />
              <output htmlFor="fg-valid-range" className="fg-asof-at"><strong>{vAt ? when(vAt, '') : 'Any time'}</strong></output>
              <span className="muted small">{valid.length} of {known.length} facts held in the world then</span>
              <button type="button" className="btn sm" disabled={vAt === null} onClick={() => setValidIdx(null)}>Any time</button>
            </div>
          )}
          {rTicks.length >= 2 && (
            <div className="fg-asof" role="group" aria-label="As-of timeline">
              <label htmlFor="fg-asof-range" className="fg-asof-label">As recorded at</label>
              <input id="fg-asof-range" type="range" min={0} max={rTicks.length - 1} step={1} value={asOf ?? rTicks.length - 1}
                aria-valuetext={at ? when(at, '') : 'latest'} onChange={(e) => { const i = Number(e.target.value); setAsOf(i >= rTicks.length - 1 ? null : i) }} />
              <output htmlFor="fg-asof-range" className="fg-asof-at"><strong>{at ? when(at, '') : 'Latest'}</strong></output>
              <span className="muted small">{known.length} of {facts.length} facts recorded by then · {oldThen} superseded by then · {rTicks.length} instants</span>
              <button type="button" className="btn sm" disabled={at === null} onClick={() => setAsOf(null)}>Latest</button>
              {at && <Link className="btn sm" href={`/facts?${new URLSearchParams({ ...query, recorded_at: at, view: 'graph' })}`}>Load as recorded then</Link>}
              <p className="muted small fg-asof-note">Valid time is when a fact held in the world; recorded time is when the graph knew it. It steps back through the facts loaded here. A fact superseded before this answer was read is not among them; <em>Load as recorded then</em> asks the fact graph itself for that instant.</p>
            </div>
          )}
        </div>
      )}
      <div className="fg-legends">
        <GradeLegend />
        <span className="muted small fg-old-key"><span className="fg-old-swatch" aria-hidden="true" /> superseded</span>
        {hologram && <ul className="kind-legend lkg-touch-legend" aria-label="Agent touches">{TOUCH_KINDS.map((k) => <li key={k} className={`lkg-t-${k}`}><span className="lkg-t-swatch" aria-hidden="true" />{TOUCH_LABEL[k]}</li>)}<li className="muted">{touchCount} recent {touchCount === 1 ? 'touch' : 'touches'}</li></ul>}
      </div>
      {!shown.length ? <p className="needs">No fact {grade ? `graded ${grade} ` : ''}{vAt ? `held at ${when(vAt, '')} ` : ''}was recorded by {at ? when(at, '') : 'now'}.</p> : (
        <div className={`fg-wrap${sel && own ? ' has-insp' : ''}`}>
          <div className="lkg-main">
            {lg ? <>
              {lg.drawnFacts < lg.facts && <p className="needs"><strong>Not every fact is drawn.</strong> {lg.drawnFacts} of {lg.facts} facts and {lg.nodes.length} of {lg.totalNodes} nodes fit the graph&apos;s limit of {NODE_CAP}; the table and cells show them all.</p>}
              <LiveStage graph={lg} selected={sel} onSelect={(id) => { setSel(id); setPathTo('') }} blast={blast} touches={touches} hologram={hologram} reduced={reduced}
                hits={hits} pathEdges={pathEdges} contra={contra} command={cmd} />
              <ul className="sr-only" aria-label="Graph nodes">
                {lg.nodes.map((n) => <li key={n.id}><button type="button" aria-pressed={sel === n.id} onClick={() => focusOn(n.id)}>{n.kind === 'entity' ? `${n.ek} ${n.id}` : `value ${n.label}`}, {n.degree} {n.degree === 1 ? 'fact' : 'facts'}{touches.get(n.id)?.length ? `, touched by ${touches.get(n.id)!.map((t) => `${t.agent} (${t.kind})`).join(', ')}` : ''}</button></li>)}
              </ul>
              <p className="muted small lkg-hint">Drag the background to pan, scroll or use + / − to zoom, drag a node to pin it (double-click releases it). {reduced ? 'Motion is reduced: nothing animates.' : ''}</p>
            </> : <StaticGraph g={sg!} sel={sel} setSel={setSel} setPathTo={setPathTo} pathEdges={pathEdges} pathNodes={pathNodes} contra={contra} />}
          </div>
          {sel && own && (
            <aside className="card inspector lkg-insp" aria-label="Selected node">
              <div className="insp-head">
                <span className="muted small">{sel.startsWith('lit:') ? 'Value' : `Entity · ${selKind?.label ?? 'other'}`}</span>
                <button type="button" className="tool" aria-label="Clear the selection" onClick={() => { setSel(null); setPathTo('') }}><X size={16} aria-hidden="true" /></button>
              </div>
              <h3><code className="wrap">{selLabel}</code></h3>
              <p className="small muted">{own.outgoing.length} outgoing · {own.incoming.length} incoming{at ? ` · as recorded at ${when(at, '')}` : ''}{vAt ? ` · valid at ${when(vAt, '')}` : ''}</p>
              {blast && (
                <div className="lkg-blast" aria-label="Impact neighbourhood">
                  <h4>Impact neighbourhood <span className="muted small">(two hops, every fact)</span></h4>
                  <p className="small"><span className="lkg-up">▲ {blast.upstream.size} upstream</span> · <span className="lkg-down">▼ {blast.downstream.size} downstream</span> · {blast.edges.size} {blast.edges.size === 1 ? 'fact' : 'facts'} on the way</p>
                  {!sel.startsWith('lit:') && <p className="muted small">The blast radius below follows only the ontology&apos;s dependency predicates.</p>}
                </div>
              )}
              {myTouches.length > 0 && (
                <div className="lkg-touches">
                  <h4>Live agent touches</h4>
                  <ul className="insp-list">{myTouches.map((t) => <li key={`${t.agent}-${t.kind}-${t.via}`} className={`lkg-t-${t.kind}`}><span className="lkg-t-swatch" aria-hidden="true" /> <strong>{t.agent}</strong> {TOUCH_LABEL[t.kind]} <small className="muted">{when(t.at, '')} · <code>{t.via}</code></small></li>)}</ul>
                </div>
              )}
              {!sel.startsWith('lit:') && <BlastAndPath entity={sel} facts={shown} ontology={ontology} pathTo={pathTo} setPathTo={setPathTo} path={path} />}
              {own.outgoing.length > 0 && <><h4>Outgoing</h4><ul className="insp-list">{own.outgoing.map((f) => <FactLine key={f.fact_id} f={f} self={sel} />)}</ul></>}
              {own.incoming.length > 0 && <><h4>Incoming</h4><ul className="insp-list">{own.incoming.map((f) => <FactLine key={f.fact_id} f={f} self={sel} />)}</ul></>}
              {subjectOf && <Link className="btn" href={`/facts?${new URLSearchParams({ subject: subjectOf, view: 'graph' })}`}>Filter by subject {subjectOf}</Link>}
            </aside>
          )}
        </div>
      )}
    </section>
  )
}
