'use client'
// /facts' Living Knowledge Graph (spec 0050, spec 0052), the page's default view. The facts read on the server are
// filtered in the browser (search, entity kind, trust grade, and a bi-temporal scrubber: when a fact held in the world,
// valid time, and when the graph knew it, recorded time), then drawn on a canvas: up to 250 entities as constellations
// (each entity round the busiest neighbour it hangs off), each with its own label and kind from the entities table, its
// plain values (description, status, url, …) folded into the inspector and the hover card, not drawn as nodes unless
// Show values is on. Pan by dragging the background, zoom with the wheel or the + / - / Reset buttons, drag a node to pin
// it (double-click releases it). Hovering or picking a node spotlights it and its neighbours (the rest dims to 0.12) and
// picking opens the inspector with its blast radius and provenance. The backdrop is a plain dot grid on the theme's
// canvas; Hologram · Living Brain (on by default) adds each kind's layered glow, the hubs' dashed guide rings, energy
// pulses along the active edges and rings on each node the agents recently touched (living-graph.ts says from which
// rows). Labels are placed greedily in screen pixels, never overlapping, the busiest first, fading in with degree and
// zoom. prefers-reduced-motion, or Reduced motion on /profile, stops every animation: the graph is settled before it is
// drawn and drawn again only when something changes.
//
// The server, and a browser with no script, draw spec 0030's static SVG of the same facts (at most 60 nodes); the canvas
// takes its place once the page runs. Nothing here changes a fact.
// Spec 0054: the agents' live activity (HubActivityEvents) shows its work on the graph: a verb tag (AGENT / VERB) and ring
// pulse on each node an agent read, asserted, verified or contradicted (1436), each agent an orb gliding along the nodes
// it touched (1438) with link pulses on the hops (759), a red dashed arc on a contradicted node (1046), a lens streak
// through the spotlit node (1437), and above the stage each active agent's cursor and its TRIGGER -> ACT -> VERIFY ->
// REPORT stage. The hologram stands on pedestal rings (#3), its nodes glossy spheres (#45 / #47), its hubs ringed like
// an orrery (#4). With no event, none of these draws, and the status line says no agent touched the graph.
// Spec 0062: that status is a chip first in the toolbar (FACTS-08); the TOP_HUBS busiest are always labelled, standing off
// their node when they must (FACTS-06, living-graph.ts); the hologram offers the Fibonacci-ellipsoid brain and draws a
// comet on each edge an agent's events name, none without one (XR-LIVING-BRAIN, facts-brain.ts); Compiled wiki shows
// the facts as a tree (XR-H50, FactsWiki.tsx); the pedestal's numbers count up and, hovered, brush their ring's nodes,
// as hovering the ring does (XR-M03).
// Spec 0063: the default view is real 3D (Graph3DStage.tsx: WebGL 1, a Barnes-Hut force layout, an orbiting camera), one
// of four views on the toolbar's switch: 3D WebGL, Fibonacci Brain, 2D Flat and Compiled Wiki. Search, the filters, the
// spotlight, the inspector and the agents' activity work the same in each; a browser with no WebGL draws 2D Flat.
// Spec 0069: beside the stage (below it on a phone), FactsXrDock: the neighbour spotlight, the evidence-grade waffle and
// the spotlit node's proof trail, on the first screen; the hovered node, else the picked one, else the newest agent
// event's node, else the busiest hub is spotlit, and the 3D stage haloes it and its neighbours.
// Spec 0072: the 3D stage's agent cursor at the newest event's node, its hubs' bubbles and orreries (on the brain too),
// and the Compiled Wiki at its own address, /facts#wiki, lit by the same events.

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { BookOpenText, Box, Brain, Crosshair, History, Minus, Plus, RotateCcw, Search, SlidersHorizontal, Sparkles, Square, Tags, X } from 'lucide-react'
import type { EntityMeta, Fact, RunSummary, TrustGrade } from '@/lib/hub'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'
import { ENTITY_KINDS, GRADES, asOfTicks, entityKind, factsAsOf, factsOfGrade, layoutFactsGraph, neighbourhood, type EntityKind, type FactsGraph } from '@/lib/facts-graph-layout'
import { shortestPath } from '@/lib/kg'
import { BUNDLED_ONTOLOGY, type Ontology } from '@/lib/ontology'
import { THEME_EVENT, PREFS_EVENT, loadPrefs } from '@/lib/profile-prefs'
import { brandMark, isBrandSlug } from '@/lib/brand-icons'
import {
  NODE_CAP, TOUCH_KINDS, agentTouches, blastRadius, bounds, buildLivingGraph, factsValidAt, filterFacts, fitView, graphMetrics, hash01, isTasteFact, kindCounts, mergeTasteIntoGraphInput, neighbours,
  normalizeTasteOntologyResponse, placeLabels, searchNodes, seedConstellation, settle, stepLayout, tastePredicateOf, validTicks, zoomAt, type BlastRadius, type GraphMetrics, type LgAttr, type LgEdge, type LgNode,
  type LivingGraph, type PlacedLabel, type TasteOntologyGraph, type Touch,
} from '@/lib/living-graph'
import { BRAIN, brainLayout, cometsFromEvents, type Comet } from '@/lib/facts-brain'
import { BlastAndPath, SourceBadge } from './FactsKnowledge'
import { agentCursors, contradictionArcs, linkPulses, orbPaths, stepperStage, verbTags, type ContradictionArc as XrArc, type HubActivityEvent, type LinkPulse as XrPulse, type OrbPath, type VerbTag } from '@/lib/hub-activity-stream'
import type { StreamStatus } from './useHubActivityStream'
import { paintAgentOrbs, paintClusterBubble, paintComets, paintContradictions, paintGloss, paintLensStreak, paintLinkPulses, paintOrrery, paintPedestal, paintVerbTags, pedestalRingAt, pedestalRings, type Tones } from './interactions/canvas'
import { FactsWiki } from './FactsWiki'
import { compileWiki, tangleTree, wikiTouches } from '@/lib/facts-wiki'
import { useCountUp } from './useCountUp'
import { ActivityStepper, AgentOrbLayer, ContradictionArc, NeighbourSpotlight, VerbTagOverlay, type OverlayNode } from './interactions/GraphOverlays'
import { AgentCursor, LiveBadge } from './interactions/parts'
import { ProofTrailPanel } from './interactions/Evidence'
import { Graph3DStage } from './Graph3DStage'
import { FactsXrDock } from './FactsXrDock'
import { dockFocus, dockGraph, latestEventNode } from '@/lib/facts-xr-dock'
import { citationMatrix, sourcesFed } from '@/lib/facts-beats'
import { AskYourBrain, CitationMatrixCard, CompiledWikiPreview, LiveLog } from './FactsBeats'

const when = (t: string | null, open: string) => (t ? t.replace('T', ' ').replace('Z', ' UTC') : open)
const TOUCH_LABEL = { read: 'read', asserted: 'asserted', verified: 'verified' } as const
/** Spec 0052: the touch window the idle chip names. */
const TOUCH_HOURS = 24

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

/** Spec 0052: a node's folded values, the URL ones as links (http and https only). */
function AttrList({ attrs, facts, limit = 99 }: { attrs: readonly LgAttr[]; facts?: ReadonlyMap<string, Fact>; limit?: number }) {
  return (
    <dl className="small lkg-attrs">
      {attrs.slice(0, limit).map((a) => {
        const f = facts?.get(a.factId)
        return (
          <div key={a.factId} className="lkg-attr">
            <dt>{a.predicate.replaceAll('_', ' ')}</dt>
            <dd>{/^https?:\/\//.test(a.value) ? <a href={a.value} rel="noreferrer noopener" target="_blank">{a.value}</a> : a.value}
              {f && <small className="muted"> · {f.evidence.source_kind}: <code>{f.evidence.source_ref}</code></small>}</dd>
          </div>
        )
      })}
    </dl>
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
  bg: string; surface: string; text: string; muted: string; border: string; info: string; warn: string; dot: string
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
    bg, surface: v('--surface', 'black'), text: v('--text', 'white'), muted: v('--muted', 'gray'), border: v('--border', 'dimgray'), dot: v('--canvas-dot', 'dimgray'),
    info: v('--info', 'lightblue'), warn: v('--warn', 'gold'), accent: v('--cat-3', 'seagreen'), danger: v('--danger', 'salmon'),
    cat1: v('--cat-1', 'royalblue'), cat2: v('--cat-2', 'chocolate'), cat3: v('--cat-3', 'seagreen'), dark: lum < 0.5,
  }
}
/** Each kind's colour token (spec 0052 adds the notebook's kinds; the glyph and brand mark tell them apart too). */
const kindColor = (p: Palette, ek: EntityKind | null): string => {
  switch (ek) {
    case 'agent': case 'project': return p.cat1
    case 'system': case 'decision': return p.cat2
    case 'host': case 'area': return p.cat3
    case 'research_batch': return p.info
    case 'handbook_page': return p.warn
    case 'requirement': return p.danger
    case 'db': case 'repository': return p.text
    case null: return p.border
    default: return p.muted
  }
}
const gradeColor = (p: Palette, g: TrustGrade) => (g === 'measured_live' ? p.text : g === 'sourced' ? p.info : g === 'inferred' ? p.muted : p.warn)
const touchColor = (p: Palette, k: Touch['kind']) => (k === 'read' ? p.info : k === 'asserted' ? p.accent : p.warn)
const GLYPH = Object.fromEntries(ENTITY_KINDS.map((k) => [k.id, k.glyph])) as Record<EntityKind, string>
const KIND_LABEL = Object.fromEntries(ENTITY_KINDS.map((k) => [k.id, k.label])) as Record<EntityKind, string>
const alpha = (hex: string, a: number) => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const n = parseInt(m[1], 16)
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`
}
/** hill90's layered glow: flat alpha discs under the node, cheaper than shadowBlur and with no fog. */
const GLOW: readonly [number, number][] = [[2.4, 0.035], [1.8, 0.07], [1.35, 0.12]]
const GLOW_FOCUS: readonly [number, number][] = [[3.0, 0.04], [2.3, 0.08], [1.7, 0.13], [1.3, 0.17]]
/** The brand mark a node names (`system:grafana`, `agent:claude-builder`), or null; a repository is GitHub's (spec 0052). */
function brandOf(n: Pick<LgNode, 'id' | 'ek'>): string | null {
  const rest = n.id.includes(':') ? n.id.slice(n.id.indexOf(':') + 1) : n.id
  const named = rest.toLowerCase().split(/[-_.:/@]/).find((t) => isBrandSlug(t)) ?? null
  return named ?? (n.ek === 'repository' && isBrandSlug('github') ? 'github' : null)
}
const pathCache = new Map<string, Path2D | null>()
function markPath(slug: string): Path2D | null {
  if (!pathCache.has(slug)) { try { pathCache.set(slug, typeof Path2D === 'undefined' ? null : new Path2D(brandMark(slug).d)) } catch { pathCache.set(slug, null) } }
  return pathCache.get(slug) ?? null
}
/** The control point of an edge's gentle curve: off the middle, to the side its id hashes to. */
function bend(a: { x: number; y: number }, b: { x: number; y: number }, id: string) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y
  const s = (hash01(id) < 0.5 ? -1 : 1) * 0.1
  return { cx: mx - dy * s, cy: my + dx * s }
}

/** Spec 0051: what the last frame drew, for the real-data harness to read as window.__HUB_GRAPH_METRICS__. A measurement
 *  only: it reads the frame's own numbers and changes nothing drawn. */
function publishMetrics(graph: LivingGraph, v: { k: number }, w: number, h: number, labels: PlacedLabel[], simAlpha: number) {
  const m = graphMetrics(graph, v.k, w, h, labels.map(({ id, x, y, w: bw, h: bh }) => ({ id, x, y, w: bw, h: bh })), simAlpha)
  const win = window as unknown as { __HUB_GRAPH_METRICS__?: GraphMetrics; __FACTS_GRAPH_STATE__?: unknown }
  win.__HUB_GRAPH_METRICS__ = Object.freeze(m)
  // Spec 0063: which renderer drew (the 3D stage publishes its own, with renderer webgl-3d).
  win.__FACTS_GRAPH_STATE__ = Object.freeze({ renderer: 'canvas-2d', settled: m.settled, nodes: graph.nodes.length, edges: graph.edges.length, visible_labels: m.visible_labels, top_hubs_labelled: m.top_hubs_labelled, label_overlap_ratio: m.label_overlap_ratio })
}

interface StageProps {
  graph: LivingGraph; selected: string | null; onSelect: (id: string | null) => void; blast: BlastRadius | null
  touches: Map<string, Touch[]>; hologram: boolean; reduced: boolean; hits: ReadonlySet<string>
  pathEdges: ReadonlySet<string> | null; contra: ReadonlySet<string>; command: { op: 'in' | 'out' | 'fit' | 'focus'; id?: string; n: number }
  /** Spec 0054: the activity projections drawn on the graph. */
  xr: XrLayers
  /** Spec 0062: the hologram's projection (the constellations, or the Fibonacci-ellipsoid brain), the comets on the edges
   *  an agent's events name, the nodes a pedestal ring or stat brushes (and which ring), and a ring the pointer finds. */
  projection: Projection; comets: Comet[]; brush: Brush | null; onRing: (ring: number | null) => void
  /** Spec 0069: called when the hovered node changes, for the dock's spotlight. */
  onHover?: (id: string | null) => void
}
type Projection = 'constellation' | 'brain'
interface Brush { ring: number; nodes: ReadonlySet<string> }
interface XrLayers { tags: VerbTag[]; orbs: OrbPath[]; pulses: XrPulse[]; arcs: XrArc[] }
const NO_XR: XrLayers = { tags: [], orbs: [], pulses: [], arcs: [] }
const NO_EVENTS: HubActivityEvent[] = []
/** A verb's colour from the theme's tokens. */
const verbColor = (p: Palette) => (verb: string): string => {
  switch (verb) {
    case 'reading': case 'searching': case 'running': return p.info
    case 'asserting': case 'delivering': return p.cat3
    case 'verifying': case 'claiming': case 'coordinating': return p.cat1
    case 'contradicting': return p.danger
    case 'escalating': return p.warn
    default: return p.cat2
  }
}

function LiveStage({ graph, selected, onSelect, blast, touches, hologram, reduced, hits, pathEdges, contra, command, xr, projection, comets, brush, onRing, onHover }: StageProps) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const view = useRef({ x: 0, y: 0, k: 1 })
  const sim = useRef({ alpha: 1, aspect: 1.6 })
  /** Once a person pans, zooms or focuses, the view stays theirs; until then it follows the settling graph. */
  const own = useRef(false)
  const hover = useRef<string | null>(null)
  const [tip, setTip] = useState<{ id: string; x: number; y: number } | null>(null)
  const ripple = useRef<{ id: string; t0: number } | null>(null)
  const drag = useRef<{ mode: 'pan' | 'node'; id?: string; sx: number; sy: number; moved: number; vx: number; vy: number } | null>(null)
  const palette = useRef<Palette | null>(null)
  const dirty = useRef(true)
  const widths = useRef(new Map<string, number>())
  const props = useRef({ selected, blast, touches, hologram, reduced, hits, pathEdges, contra, xr, comets, brush })
  props.current = { selected, blast, touches, hologram, reduced, hits, pathEdges, contra, xr, comets, brush }
  /** Spec 0062: the brain is drawn only with the hologram on; each node's depth on it, and the pedestal's rings as drawn. */
  const brain = hologram && projection === 'brain'
  const depth = useRef(new Map<string, number>())
  const rings = useRef<ReturnType<typeof pedestalRings>>([])
  const ringOn = useRef<number | null>(null)
  const edgeById = useMemo(() => new Map(graph.edges.map((e) => [e.id, e])), [graph])
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph])
  const nbrs = useMemo(() => neighbours(graph), [graph])
  const members = useMemo(() => {
    const m = new Map<string, LgNode[]>()
    for (const n of graph.nodes) if (n.parent) m.set(n.parent, [...(m.get(n.parent) ?? []), n])
    return m
  }, [graph])

  const size = () => { const c = canvas.current; return c ? { w: c.clientWidth, h: c.clientHeight } : { w: 800, h: 560 } }
  const fit = useCallback(() => {
    const { w, h } = size()
    // Spec 0062: the brain turns, so it is fitted to its whole reach, not to where its nodes are this frame.
    const reach = Math.max(BRAIN.a, BRAIN.c) + 24
    view.current = fitView(brain ? { minX: -reach, maxX: reach, minY: -BRAIN.b - 34, maxY: BRAIN.b + 34 } : bounds(graph.nodes, 24), w, h); dirty.current = true
  }, [graph, brain])
  /** Spec 0062: the nodes on the Fibonacci ellipsoid at this instant (turning slowly; still with motion reduced). */
  const placeBrain = useCallback((now: number, still: boolean) => {
    const at = brainLayout(graph.nodes, 0.6 + (still ? 0 : now / 24000))
    for (const n of graph.nodes) { const p = at.get(n.id); if (p) { n.x = p.x; n.y = p.y; n.vx = 0; n.vy = 0; depth.current.set(n.id, p.depth) } }
  }, [graph])
  const hit = (sx: number, sy: number) => {
    const v = view.current, wx = (sx - v.x) / v.k, wy = (sy - v.y) / v.k
    let best: string | null = null, bd = Infinity
    for (const n of graph.nodes) { const d = Math.hypot(n.x - wx, n.y - wy); if (d < n.r + 6 / v.k && d < bd) { bd = d; best = n.id } }
    return best
  }

  // A new graph: seed its constellations for this stage's shape, settle it at once when motion is reduced, else let it
  // drift the last part of the way; fit it either way.
  useEffect(() => {
    const { w, h } = size()
    const aspect = Math.max(0.5, Math.min(2.6, w / Math.max(h, 1)))
    sim.current.aspect = aspect
    depth.current.clear()
    if (brain) { placeBrain(performance.now(), reduced); sim.current.alpha = 0 } else {
      seedConstellation(graph, aspect)
      if (reduced) { settle(graph, 260, { aspect }); sim.current.alpha = 0 } else { settle(graph, 200, { aspect }); sim.current.alpha = 0.25 }
    }
    own.current = false
    fit()
  }, [graph, reduced, fit, brain, placeBrain])

  useEffect(() => { dirty.current = true }, [selected, blast, touches, hologram, hits, pathEdges, contra, xr, comets, brush])
  useEffect(() => { if (selected && !reduced) ripple.current = { id: selected, t0: performance.now() } }, [selected, reduced])

  useEffect(() => {
    if (command.n === 0) return
    const { w, h } = size()
    if (command.op === 'fit') { fit(); own.current = false }
    else if (command.op === 'in' || command.op === 'out') { view.current = zoomAt(view.current, command.op === 'in' ? 1.25 : 0.8, w / 2, h / 2); own.current = true }
    else if (command.op === 'focus' && command.id) {
      const n = byId.get(command.id)
      if (n) { const k = Math.max(view.current.k, 0.9); view.current = { k, x: w / 2 - n.x * k, y: h / 2 - n.y * k }; own.current = true }
    }
    dirty.current = true
  }, [command, fit, byId])

  // Colours from the theme's tokens, read again when the theme changes; a resized stage is fitted again unless the view
  // is the person's own.
  useEffect(() => {
    const read = () => { if (wrap.current) { palette.current = readPalette(wrap.current); widths.current.clear(); dirty.current = true } }
    read()
    const mq = window.matchMedia?.('(prefers-color-scheme: light)')
    document.addEventListener(THEME_EVENT, read); mq?.addEventListener?.('change', read)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (!own.current) fit(); dirty.current = true })
    if (canvas.current) ro?.observe(canvas.current)
    return () => { document.removeEventListener(THEME_EVENT, read); mq?.removeEventListener?.('change', read); ro?.disconnect() }
  }, [fit])

  // The wheel zooms about the cursor; it is a non-passive listener so the page does not scroll under it.
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = c.getBoundingClientRect()
      view.current = zoomAt(view.current, Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top)
      own.current = true; dirty.current = true
    }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => c.removeEventListener('wheel', wheel)
  }, [])

  // The frame loop: the simulation while it is warm (the view following it), then a redraw only when something changed,
  // or every frame while the hologram's pulses or a ripple are animating (never with motion reduced).
  useEffect(() => {
    let raf = 0
    const frame = (now: number) => {
      const p = props.current
      if (sim.current.alpha > 0.004) {
        stepLayout(graph, sim.current.alpha, { aspect: sim.current.aspect }); sim.current.alpha *= 0.96; dirty.current = true
        if (!own.current) { const { w, h } = size(); view.current = fitView(bounds(graph.nodes, 24), w, h) }
      }
      if (brain && !p.reduced) placeBrain(now, false)
      const xrLive = p.xr.tags.length + p.xr.orbs.length + p.xr.pulses.length + p.comets.length > 0
      const animating = !p.reduced && (p.hologram || xrLive || (ripple.current !== null && now - ripple.current.t0 < 1600))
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
    const { selected: sel, blast: br, touches: tc, hologram: holo, reduced: still, hits: hs, pathEdges: pe, contra: ct, xr: layers, comets: cs, brush: bs } = props.current
    const v = view.current
    const px = (n: number) => n / v.k
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    // Backdrop: the theme's canvas (deep slate in the dark theme, clean white in the light one) and a 24px dot grid.
    ctx.fillStyle = pal.dark ? pal.bg : pal.surface
    ctx.fillRect(0, 0, w, h)
    ctx.fillStyle = alpha(pal.dot, pal.dark ? 0.9 : 1)
    const pitch = 24
    for (let x = ((v.x % pitch) + pitch) % pitch; x < w; x += pitch) for (let y = ((v.y % pitch) + pitch) % pitch; y < h; y += pitch) ctx.fillRect(x - 0.5, y - 0.5, 1.2, 1.2)
    // Spec 0054 (#3): the hologram's pedestal: thin projection rings at the graph's foot, in stage pixels.
    if (holo && graph.nodes.length) {
      const b = bounds(graph.nodes, 0)
      const box = { minX: b.minX * v.k + v.x, maxX: b.maxX * v.k + v.x, maxY: b.maxY * v.k + v.y }
      rings.current = pedestalRings(box, h)
      paintPedestal(ctx, box, pal.accent, now, still, h, bs?.ring ?? null)
    } else rings.current = []
    ctx.save()
    ctx.translate(v.x, v.y); ctx.scale(v.k, v.k)
    // The Neighbour Spotlight: the hovered node, else the picked one, and its neighbours; the rest dims.
    const focus = hover.current ?? sel
    const near = focus ? nbrs.get(focus) ?? new Set<string>() : null
    // Spec 0062 (XR-M03): with no node spotlit, a brushed pedestal ring or stat lights its own nodes and dims the rest.
    const brushed = !focus && bs ? bs.nodes : null
    const lit = (id: string) => (focus ? id === focus || near!.has(id) : !brushed || brushed.has(id))
    /** On the brain, how near a node is (1 near, 0 far); 1 elsewhere. */
    const near01 = (id: string) => (brain ? depth.current.get(id) ?? 1 : 1)
    const pathNodes = pe ? new Set(graph.edges.filter((e) => pe.has(e.id)).flatMap((e) => [e.from, e.to])) : null
    const onPathNode = (id: string) => !pathNodes || pathNodes.has(id)
    const turn = still ? 0 : now / 60000
    // Each hub's dashed guide ring, round its members (not on the brain, where a hub's members are spread over it).
    if (holo && !brain) {
      ctx.lineWidth = px(1)
      ctx.setLineDash([px(3), px(7)])
      for (const id of graph.hubs) {
        const hub = byId.get(id), ms = members.get(id)
        if (!hub || !ms?.length) continue
        const r = Math.max(...ms.map((m) => Math.hypot(m.x - hub.x, m.y - hub.y) + m.r)) + 8
        ctx.strokeStyle = alpha(kindColor(pal, hub.ek), lit(id) ? (pal.dark ? 0.16 : 0.22) : 0.05)
        ctx.lineDashOffset = turn * 300 * (hash01(id) < 0.5 ? -1 : 1)
        ctx.beginPath(); ctx.arc(hub.x, hub.y, r, 0, Math.PI * 2); ctx.stroke()
      }
      ctx.setLineDash([])
    }
    // Spec 0054 (#4): each hub's orrery ring, a moon on it at the hub's own phase. Spec 0072 (XR-H04): on the brain too,
    // where each hub's cluster is a bubble round it (its size by its members, as they are spread over the brain); a
    // cluster an agent's event names is lit and its moon turns faster.
    let bubbles = 0, orreries = 0, orreriesLit = 0
    if (holo) {
      const evNodes = new Set<string>([...layers.tags.map((x) => x.node), ...layers.arcs.map((x) => x.node), ...layers.orbs.flatMap((x) => x.nodes)])
      for (const id of graph.hubs) {
        const hub = byId.get(id)
        if (!hub || !lit(id) || (!brain && hub.r * v.k < 6)) continue
        const ms = members.get(id) ?? []
        const on = evNodes.has(id) || ms.some((m) => evNodes.has(m.id))
        if (brain) { paintClusterBubble(ctx, hub.x, hub.y, hub.r + px(12) + Math.sqrt(ms.length) * px(7), kindColor(pal, hub.ek), on, pal.dark); bubbles++ }
        paintOrrery(ctx, hub.x, hub.y, hub.r + px(9), kindColor(pal, hub.ek), hash01(id), now, still, px(1), on); orreries++
        if (on) orreriesLit++
      }
    }
    if (brain) (window as unknown as { __FACTS_BRAIN_STATE__?: object }).__FACTS_BRAIN_STATE__ = Object.freeze({ bubbles, orreries, orreries_lit: orreriesLit })
    const touched = new Set(tc.keys())
    // Edges: a gentle curve with a gradient between its two ends' kind colours, fainter the longer it is.
    for (const e of graph.edges) {
      const a = byId.get(e.from), b = byId.get(e.to)
      if (!a || !b) continue
      const way = br?.edges.get(e.id)
      const onPath = pe?.has(e.id) ?? false
      const incident = !!focus && (e.from === focus || e.to === focus)
      const dim = (!!focus && !incident) || (!!pe && !onPath) || (!!brushed && !(brushed.has(e.from) && brushed.has(e.to)))
      const len = Math.hypot(b.x - a.x, b.y - a.y)
      const base = Math.max(0.1, Math.min(0.5, 140 / (len + 60))) * (e.superseded ? 0.6 : 1) * (brain ? 0.25 + 0.75 * Math.min(near01(e.from), near01(e.to)) : 1)
      const al = onPath || incident ? 0.9 : dim ? base * 0.18 : base
      const { cx, cy } = bend(a, b, e.id)
      const ca = kindColor(pal, a.ek), cb = kindColor(pal, b.ek)
      ctx.setLineDash(e.superseded ? [px(5), px(4)] : [])
      if ((incident || onPath) && holo) {
        // The lens streak: a wide, faint stroke under the lit edge.
        ctx.strokeStyle = alpha(onPath ? pal.accent : way === 'in' ? pal.info : ca, pal.dark ? 0.18 : 0.12); ctx.lineWidth = px(7)
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(cx, cy, b.x, b.y); ctx.stroke()
      }
      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y)
      grad.addColorStop(0, alpha(onPath ? pal.accent : ca, al)); grad.addColorStop(1, alpha(onPath ? pal.accent : cb, al))
      ctx.strokeStyle = grad
      ctx.lineWidth = px(incident || onPath ? 2 : 1.1)
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.quadraticCurveTo(cx, cy, b.x, b.y); ctx.stroke()
      // Travelling energy pulses on the active edges: the spotlight, the path, or edges at a touched node.
      const active = !dim && (incident || onPath || way !== undefined || (!focus && (touched.has(e.from) || touched.has(e.to))))
      if (holo && active && !still) {
        for (const k of [0, 0.5]) {
          const t0 = (now / 1700 + hash01(e.id) + k) % 1, t = way === 'in' ? 1 - t0 : t0
          const qx = (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * cx + t * t * b.x, qy = (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * cy + t * t * b.y
          ctx.fillStyle = alpha(onPath ? pal.accent : cb, 0.95)
          ctx.beginPath(); ctx.arc(qx, qy, px(2.4), 0, Math.PI * 2); ctx.fill()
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
        ctx.globalAlpha = Math.max(0, 0.6 * (1 - s))
        ctx.strokeStyle = kindColor(pal, n.ek); ctx.lineWidth = px(2)
        ctx.beginPath(); ctx.arc(n.x, n.y, n.r + px(s * 120), 0, Math.PI * 2); ctx.stroke()
      }
      ctx.globalAlpha = 1
    }
    // Nodes: the kind's layered glow, a crisp disc with a rim, and the kind's glyph or brand mark once it is big enough.
    // On the brain the far side is drawn first and fainter, so the near side stands in front of it.
    const order = brain ? [...graph.nodes].sort((a, b) => near01(a.id) - near01(b.id)) : graph.nodes
    for (const n of order) {
      const dim = !lit(n.id) || (!!pe && !onPathNode(n.id)) || (!focus && !!br && !br.hops.has(n.id))
      const col = kindColor(pal, n.ek)
      const shade = brain ? 0.3 + 0.7 * near01(n.id) : 1
      ctx.globalAlpha = dim ? 0.12 * shade : shade
      if (n.kind === 'literal') {
        ctx.fillStyle = pal.dark ? pal.bg : pal.surface; ctx.strokeStyle = hs.has(n.id) ? pal.warn : pal.border; ctx.lineWidth = px(1.2)
        ctx.beginPath(); ctx.moveTo(n.x, n.y - n.r); ctx.lineTo(n.x + n.r, n.y); ctx.lineTo(n.x, n.y + n.r); ctx.lineTo(n.x - n.r, n.y); ctx.closePath(); ctx.fill(); ctx.stroke()
        ctx.globalAlpha = 1
        continue
      }
      if (holo && !dim) {
        for (const [m, a] of n.id === focus ? GLOW_FOCUS : GLOW) { ctx.fillStyle = alpha(col, pal.dark ? a * 1.4 : a); ctx.beginPath(); ctx.arc(n.x, n.y, n.r * m, 0, Math.PI * 2); ctx.fill() }
      }
      ctx.fillStyle = col
      ctx.strokeStyle = pal.dark ? pal.bg : pal.surface
      ctx.lineWidth = px(1.4)
      ctx.setLineDash(n.ek === 'run' ? [px(4), px(2)] : [])
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
      ctx.setLineDash([])
      // Spec 0054 (#45 / #47): a glossy sphere in the hologram: a crisp highlight and rim, no blur.
      if (holo && !dim) paintGloss(ctx, n.x, n.y, n.r, pal.dark)
      if (n.id === sel) { ctx.strokeStyle = pal.text; ctx.lineWidth = px(2); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + px(4), 0, Math.PI * 2); ctx.stroke() }
      if (ct.has(n.id)) { ctx.strokeStyle = pal.danger; ctx.lineWidth = px(2); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + px(7), 0, Math.PI * 2); ctx.stroke() }
      const onScreen = n.r * v.k
      if (onScreen >= 7) {
        const slug = brandOf(n)
        const mark = slug ? markPath(slug) : null
        const ink = pal.dark ? pal.bg : pal.surface
        if (mark && slug) {
          const s = (n.r * 1.2) / 24
          ctx.save(); ctx.translate(n.x - 12 * s, n.y - 12 * s); ctx.scale(s, s)
          const bm = brandMark(slug)
          if (bm.stroke) { ctx.strokeStyle = ink; ctx.lineWidth = 1.75; ctx.stroke(mark) } else { ctx.fillStyle = ink; ctx.fill(mark, bm.evenodd ? 'evenodd' : 'nonzero') }
          ctx.restore()
        } else {
          const glyph = GLYPH[n.ek ?? 'other']
          ctx.fillStyle = ink; ctx.font = `700 ${n.r * (glyph.length > 1 ? 0.72 : 0.95)}px ui-monospace, SFMono-Regular, Menlo, monospace`
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
          ctx.fillText(glyph, n.x, n.y + n.r * 0.05)
        }
      }
      // Live agent touch rings: one arc per touch, coloured by what the agent did, turning slowly.
      const list = tc.get(n.id)
      if (list?.length && holo) {
        const span = (Math.PI * 2) / list.length
        const spin = still ? 0 : now / 2400
        list.forEach((t, i) => {
          ctx.strokeStyle = touchColor(pal, t.kind); ctx.lineWidth = px(2.2)
          ctx.beginPath(); ctx.arc(n.x, n.y, n.r + px(6), spin + i * span + 0.12, spin + (i + 1) * span - 0.12); ctx.stroke()
        })
      }
      // Search hits.
      if (hs.has(n.id)) { ctx.strokeStyle = pal.warn; ctx.lineWidth = px(2); ctx.setLineDash([px(3), px(3)]); ctx.beginPath(); ctx.arc(n.x, n.y, n.r + px(10), 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]) }
      ctx.globalAlpha = 1
    }
    // Predicate tags on the spotlit node's edges.
    if (focus && byId.has(focus)) {
      ctx.font = `600 ${px(10.5)}px ui-monospace, SFMono-Regular, Menlo, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      const incident = graph.edges.filter((e) => e.from === focus || e.to === focus)
      if (incident.length <= 24) for (const e of incident) {
        const a = byId.get(e.from)!, b = byId.get(e.to)!
        const { cx, cy } = bend(a, b, e.id)
        const mx = 0.25 * a.x + 0.5 * cx + 0.25 * b.x, my = 0.25 * a.y + 0.5 * cy + 0.25 * b.y
        const tw = ctx.measureText(e.predicate).width + px(12), th = px(16)
        ctx.fillStyle = alpha(pal.dark ? pal.bg : pal.surface, 0.92); ctx.strokeStyle = gradeColor(pal, e.grade); ctx.lineWidth = px(1)
        ctx.beginPath(); ctx.roundRect?.(mx - tw / 2, my - th / 2, tw, th, th / 2); ctx.fill(); ctx.stroke()
        ctx.fillStyle = pal.text; ctx.fillText(e.predicate, mx, my + px(0.5))
      }
    }
    ctx.restore()
    // Spec 0054: the agents' activity, in stage pixels: link pulses, contradiction arcs, the lens streak and the orbs.
    const tone: Tones = { bg: pal.bg, surface: pal.dark ? pal.bg : pal.surface, text: pal.text, muted: pal.muted, danger: pal.danger, orb: pal.cat2, verb: verbColor(pal), dark: pal.dark }
    const at = (id: string) => { const n = byId.get(id); return n ? { x: n.x * v.k + v.x, y: n.y * v.k + v.y, r: n.r * v.k } : null }
    if (layers.pulses.length) paintLinkPulses(ctx, layers.pulses, at, tone, now, still)
    // Spec 0062 (XR-LIVING-BRAIN): a comet on each edge an agent's events name, along the edge's own curve.
    if (holo && cs.length) {
      paintComets(ctx, cs.flatMap((c) => {
        const e = edgeById.get(c.edgeId), a = e && byId.get(e.from), b = e && byId.get(e.to)
        if (!e || !a || !b) return []
        const { cx, cy } = bend(a, b, e.id), back = c.from !== e.from
        const curve = (u0: number) => { const u = back ? 1 - u0 : u0, x = (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * cx + u * u * b.x, y = (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * cy + u * u * b.y; return { x: x * v.k + v.x, y: y * v.k + v.y } }
        return [{ edgeId: c.edgeId, verb: c.verb, phase: c.phase, curve }]
      }), tone, now, still)
    }
    if (layers.arcs.length) paintContradictions(ctx, layers.arcs, at, tone)
    if (focus && holo && byId.has(focus)) paintLensStreak(ctx, at(focus)!, w, alpha(pal.info, 0.85))
    if (layers.orbs.length) paintAgentOrbs(ctx, layers.orbs, at, tone, now, still)
    // Labels, in stage pixels so they stay crisp at any zoom: placed greedily (never overlapping, the busiest first),
    // each with a halo in the canvas colour.
    const nearSet = new Set<string>([...(focus ? [focus, ...near!] : []), ...hs, ...(sel ? [sel] : [])])
    const font = (strong: boolean, size: number) => `${strong ? 600 : 500} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`
    const measure = (t: string, size: number) => {
      const key = `${size}|${t}`
      let wv = widths.current.get(key)
      if (wv === undefined) { ctx.font = font(size >= 12, size); wv = ctx.measureText(t).width; widths.current.set(key, wv) }
      return wv
    }
    const labels = placeLabels(graph.nodes, v, w, h, { near: nearSet, hidden: (id) => !lit(id), measure })
    ctx.textBaseline = 'top'; ctx.lineJoin = 'round'
    for (const l of labels) {
      // Spec 0062: a top hub's label that had to stand off its node is joined to it by a thin leader.
      if (l.leader) {
        const lx = Math.min(Math.max(l.leader.x, l.x), l.x + l.w), ly = Math.min(Math.max(l.leader.y, l.y), l.y + l.h)
        const d = Math.hypot(lx - l.leader.x, ly - l.leader.y)
        if (d > l.leader.r + 2) {
          ctx.globalAlpha = 0.55; ctx.strokeStyle = pal.muted; ctx.lineWidth = 1
          ctx.beginPath(); ctx.moveTo(l.leader.x + ((lx - l.leader.x) / d) * l.leader.r, l.leader.y + ((ly - l.leader.y) / d) * l.leader.r); ctx.lineTo(lx, ly); ctx.stroke()
        }
      }
      ctx.font = font(l.strong, l.size)
      ctx.textAlign = l.align
      ctx.globalAlpha = l.alpha
      ctx.lineWidth = 3.5; ctx.strokeStyle = pal.dark ? pal.bg : pal.surface
      ctx.strokeText(l.text, l.tx, l.ty + 1)
      ctx.fillStyle = pal.text; ctx.fillText(l.text, l.tx, l.ty + 1)
    }
    ctx.globalAlpha = 1
    // Spec 0054 (1436): the verb tags last, above the labels.
    if (layers.tags.length) paintVerbTags(ctx, layers.tags, at, tone, now, still, w)
    publishMetrics(graph, v, w, h, labels, sim.current.alpha)
  }

  const local = (e: { clientX: number; clientY: number }) => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const tipNode = tip ? byId.get(tip.id) : null
  return (
    <div className={`lkg-stage${hologram ? ' holo' : ''}`} ref={wrap} data-renderer="canvas-2d">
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
            if (id !== hover.current) { hover.current = id; dirty.current = true; canvas.current!.style.cursor = id ? 'pointer' : 'grab'; onHover?.(id) }
            setTip(id ? { id, x: p.x, y: p.y } : null)
            // Spec 0062 (XR-M03): a pedestal ring under the pointer brushes its nodes, as its stat does.
            const ring = id ? null : pedestalRingAt(rings.current, p.x, p.y)
            if (ring !== ringOn.current) { ringOn.current = ring; onRing(ring) }
            return
          }
          d.moved = Math.max(d.moved, Math.hypot(p.x - d.sx, p.y - d.sy))
          if (d.mode === 'pan') { view.current = { ...view.current, x: d.vx + p.x - d.sx, y: d.vy + p.y - d.sy }; if (d.moved > 3) own.current = true } else if (d.id && d.moved > 3 && !brain) {
            const n = byId.get(d.id)!, v = view.current
            n.x = (p.x - v.x) / v.k; n.y = (p.y - v.y) / v.k; n.pinned = true; own.current = true
            if (!reduced) sim.current.alpha = Math.max(sim.current.alpha, 0.2)
          }
          dirty.current = true
        }}
        onPointerLeave={() => { if (hover.current) { hover.current = null; dirty.current = true; onHover?.(null) } setTip(null); if (ringOn.current !== null) { ringOn.current = null; onRing(null) } }}
        onPointerUp={(e) => {
          const d = drag.current
          drag.current = null
          canvas.current!.releasePointerCapture?.(e.pointerId)
          if (d && d.moved <= 3) onSelect(d.mode === 'node' && d.id ? (d.id === selected ? null : d.id) : null)
        }}
        onDoubleClick={(e) => { const p = local(e), id = hit(p.x, p.y); if (id) { byId.get(id)!.pinned = false; if (!reduced && !brain) sim.current.alpha = 0.2; dirty.current = true } }}
        onKeyDown={(e) => {
          const { w, h } = size()
          const step = 40
          if (e.key === '+' || e.key === '=') view.current = zoomAt(view.current, 1.25, w / 2, h / 2)
          else if (e.key === '-' || e.key === '_') view.current = zoomAt(view.current, 0.8, w / 2, h / 2)
          else if (e.key === '0') { fit(); own.current = false; e.preventDefault(); return }
          else if (e.key === 'ArrowLeft') view.current = { ...view.current, x: view.current.x + step }
          else if (e.key === 'ArrowRight') view.current = { ...view.current, x: view.current.x - step }
          else if (e.key === 'ArrowUp') view.current = { ...view.current, y: view.current.y + step }
          else if (e.key === 'ArrowDown') view.current = { ...view.current, y: view.current.y - step }
          else if (e.key === 'Escape') onSelect(null)
          else return
          own.current = e.key !== 'Escape' || own.current
          e.preventDefault(); dirty.current = true
        }} />
      {tipNode && tip && (
        <div className="lkg-tip" role="tooltip" style={{ left: Math.min(tip.x + 14, Math.max(8, size().w - 300)), top: tip.y + 14 }}><NodeTip n={tipNode} /></div>
      )}
    </div>
  )
}

/** A node's hover card: its name, kind, links and first few values (both stages). */
function NodeTip({ n }: { n: LgNode }) {
  return <>
    <strong>{n.name}</strong>
    <span className="muted small"> · {n.kind === 'literal' ? 'value' : KIND_LABEL[n.ek ?? 'other']} · {n.degree} {n.degree === 1 ? 'link' : 'links'}</span>
    {n.attrs.length > 0 && <AttrList attrs={n.attrs.filter((a) => a.predicate !== 'label').map((a) => ({ ...a, value: a.value.length > 140 ? a.value.slice(0, 139) + '…' : a.value }))} limit={4} />}
  </>
}

/** Spec 0063: the graph's four views. */
type GraphMode = '3d' | 'brain' | '2d' | 'wiki'

// --- the static picture (server, no script) -------------------------------------------------------------------------

function StaticGraph({ g, sel, setSel, setPathTo, pathEdges, pathNodes, contra, xr = NO_XR, still = false }: {
  g: FactsGraph; sel: string | null; setSel: (id: string | null) => void; setPathTo: (v: string) => void
  pathEdges: Set<string> | null; pathNodes: Set<string> | null; contra: ReadonlySet<string>
  /** Spec 0054: the activity overlays, and whether motion is reduced. */
  xr?: XrLayers; still?: boolean
}) {
  const node = sel ? g.nodes.find((n) => n.id === sel) ?? null : null
  const hood = pathEdges && pathNodes ? { nodes: pathNodes, edges: pathEdges } : node ? neighbourhood(g, node.id) : null
  const at = new Map<string, OverlayNode>(g.nodes.map((n) => [n.id, { id: n.id, x: n.x, y: n.y, r: n.kind === 'entity' ? n.r : 11 }]))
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
          <NeighbourSpotlight nodes={at} focus={node?.id ?? null} near={hood?.nodes ?? new Set()} width={g.width} height={g.height} id="fg-spot" dim={false} />
          <ContradictionArc nodes={at} arcs={xr.arcs} />
          <AgentOrbLayer nodes={at} paths={xr.orbs} pulses={xr.pulses} still={still} />
          <VerbTagOverlay nodes={at} tags={xr.tags} still={still} />
        </svg>
      </div>
    </>
  )
}

// --- the pedestal's stats (spec 0062, XR-M03) -----------------------------------------------------------------------------

function PedestalStat({ s, i, ring, setRing, still }: { s: { key: string; label: string; n: number }; i: number; ring: number | null; setRing: (r: number | null) => void; still: boolean }) {
  const n = useCountUp(s.n, { still })
  return (
    <button type="button" className={`lkg-ped-stat lkg-ped-${i}`} aria-pressed={ring === i} data-stat={s.key} data-value={s.n}
      onPointerEnter={() => setRing(i)} onPointerLeave={() => setRing(null)} onFocus={() => setRing(i)} onBlur={() => setRing(null)}
      onClick={() => setRing(ring === i ? null : i)}>
      <span className="lkg-ped-ring" aria-hidden="true" /><strong>{n}</strong> {s.label}
    </button>
  )
}

/** The pedestal's numbers, one for each ring (outer first), counting up as they arrive; hovering or focusing one lights
 *  its ring and spotlights its nodes on the graph, as hovering the ring itself does. */
function PedestalStats({ stats, ring, setRing, still }: { stats: { key: string; label: string; n: number }[]; ring: number | null; setRing: (r: number | null) => void; still: boolean }) {
  return (
    <div className="lkg-ped-stats" role="group" aria-label="Pedestal: hover a number to spotlight its nodes">
      {stats.map((s, i) => <PedestalStat key={s.key} s={s} i={i} ring={ring} setRing={setRing} still={still} />)}
    </div>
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
  /** Spec 0052: each entity's own kind and label, from the entities table. */
  entityMeta?: Readonly<Record<string, EntityMeta>>
  /** Spec 0052: whether values start drawn as leaves; by default they are folded into their entity. */
  initialShowValues?: boolean
  /** Spec 0054: the agents' live activity, and whether the stream is live, as read, paused or kept after a failed read. */
  activity?: HubActivityEvent[]; streamStatus?: StreamStatus
}

const NO_META: Readonly<Record<string, EntityMeta>> = {}

export function LivingKnowledgeGraph({ facts, query, initialGrade = null, initialAsOf = null, ontology = BUNDLED_ONTOLOGY, initialSelected = null, initialPathTo = null, contra = new Set<string>(), runs = null, tasks = null, events = null, initialHologram = true, entityMeta = NO_META, initialShowValues = false, activity = NO_EVENTS, streamStatus = 'recorded' }: LivingGraphProps) {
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
  const [tasteOntology, setTasteOntology] = useState<TasteOntologyGraph | null>(null)
  const [showTaste, setShowTaste] = useState(true)
  useEffect(() => {
    let active = true
    const loadTaste = async () => {
      try {
        const res = await fetch('/api/v1/preferences/ontology', { cache: 'no-store' })
        if (res.ok) {
          const parsed = normalizeTasteOntologyResponse(await res.json())
          if (active && parsed) { setTasteOntology(parsed); return }
        }
        if (res.status === 404) {
          const fb = await fetch('/api/v1/preferences', { cache: 'no-store' })
          if (fb.ok) {
            const parsed = normalizeTasteOntologyResponse(await fb.json())
            if (active && parsed) setTasteOntology(parsed)
          }
        }
      } catch {
        // Non-blocking fallback when loop-engine is offline
      }
    }
    void loadTaste()
    const onUpdated = () => { void loadTaste() }
    window.addEventListener('hub:preferences-updated', onUpdated)
    return () => { active = false; window.removeEventListener('hub:preferences-updated', onUpdated) }
  }, [])
  const mergedInput = useMemo(() => (showTaste ? mergeTasteIntoGraphInput(facts, entityMeta, tasteOntology) : { facts: facts.filter((f) => !isTasteFact(f)), meta: { ...entityMeta } }), [facts, entityMeta, tasteOntology, showTaste])
  const allFacts = mergedInput.facts
  const meta = mergedInput.meta
  const tasteFactCount = tasteOntology?.facts.length ?? facts.filter((f) => isTasteFact(f)).length
  const rTicks = useMemo(() => asOfTicks(allFacts), [allFacts])
  const vTicks = useMemo(() => validTicks(allFacts), [allFacts])
  const [grade, setGrade] = useState<TrustGrade | null>(initialGrade)
  const [kinds, setKinds] = useState<Set<EntityKind> | null>(null)
  const [asOf, setAsOf] = useState<number | null>(initialAsOf)
  const [validIdx, setValidIdx] = useState<number | null>(null)
  const [hologram, setHologram] = useState(initialHologram)
  const [showValues, setShowValues] = useState(initialShowValues)
  // Spec 0062: the pedestal ring brushed. Spec 0063: the view (3D by default; Fibonacci Brain and 2D Flat are the 2D
  // canvas's projections; Compiled Wiki the tree), and whether this browser has no WebGL (3D then draws 2D Flat).
  const [mode, setMode] = useState<GraphMode>('3d')
  const [noGl, setNoGl] = useState(false)
  const wiki = mode === 'wiki'
  const projection: Projection = mode === 'brain' ? 'brain' : 'constellation'
  const show3d = mode === '3d' && !noGl
  // Spec 0072 (XR-H50): the Compiled Wiki has an address, /facts#wiki: it opens on it, and switching to or from it says so.
  useEffect(() => {
    const read = () => { if (window.location.hash === '#wiki') setMode('wiki') }
    read()
    window.addEventListener('hashchange', read)
    return () => window.removeEventListener('hashchange', read)
  }, [])
  const hashRead = useRef(false)
  useEffect(() => {
    if (!hashRead.current) { hashRead.current = true; return }
    if ((window.location.hash === '#wiki') !== wiki) window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${wiki ? '#wiki' : ''}`)
  }, [wiki])
  const [ring, setRing] = useState<number | null>(null)
  // Spec 0070: on a phone the grade and kind pills fold behind one Filters button (app.css), so the 3D stage and the
  // dock reach the first screen; a desktop always shows them.
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [q, setQ] = useState('')
  const [cmd, setCmd] = useState<StageProps['command']>({ op: 'fit', n: 0 })
  const at = asOf === null || rTicks.length < 2 ? null : rTicks[Math.min(asOf, rTicks.length - 1)]
  const vAt = validIdx === null || vTicks.length < 2 ? null : vTicks[Math.min(validIdx, vTicks.length - 1)]
  const known = useMemo(() => factsAsOf(allFacts, at), [allFacts, at])
  const valid = useMemo(() => factsValidAt(known, vAt), [known, vAt])
  const graded = useMemo(() => factsOfGrade(valid, grade), [valid, grade])
  const shown = useMemo(() => (kinds ? filterFacts(graded, kinds, null, meta) : graded), [graded, kinds, meta])
  const lg = useMemo(() => (live ? buildLivingGraph(shown, NODE_CAP, { meta, showValues, includeTaste: showTaste }) : null), [live, shown, meta, showValues, showTaste])
  const sg = useMemo(() => (live ? null : layoutFactsGraph(shown, undefined, meta)), [live, shown, meta])
  const [sel, setSel] = useState<string | null>(initialSelected)
  const [pathTo, setPathTo] = useState(initialPathTo ?? '')
  const nodeIds = useMemo(() => new Set((lg ?? sg)?.nodes.map((n) => n.id) ?? []), [lg, sg])
  const drawnSel = !!sel && nodeIds.has(sel)
  const isEntityNode = drawnSel && !sel!.startsWith('lit:')
  const path = useMemo(() => (isEntityNode && sel && pathTo ? shortestPath(shown, sel, pathTo, 6, ontology) : null), [isEntityNode, sel, pathTo, shown, ontology])
  const pathEdges = path?.found ? new Set(path.path.map((s) => `e:${s.fact.fact_id}`)) : null
  const pathNodes = path?.found ? new Set(path.path.flatMap((s) => [s.from, s.to])) : null
  const blast = useMemo(() => (lg && sel && !path?.found ? blastRadius(lg, sel, 2) : null), [lg, sel, path?.found])
  const touches = useMemo(() => agentTouches({ facts: shown, runs, tasks, events, now, windowHours: TOUCH_HOURS }), [shown, runs, tasks, events, now])
  const hits = useMemo(() => new Set(lg ? searchNodes(lg.nodes, q) : []), [lg, q])
  // Spec 0054: the activity projections over the nodes drawn, and the agents acting on them.
  const xr = useMemo<XrLayers>(() => (activity.length ? { tags: verbTags(activity, nodeIds), orbs: orbPaths(activity, nodeIds), pulses: linkPulses(activity, nodeIds), arcs: contradictionArcs(activity, nodeIds) } : NO_XR), [activity, nodeIds])
  const onGraph = useMemo(() => activity.filter((e) => [e.nodeId, e.target, e.runId ? `loop-run:${e.runId}` : null, e.runId ? `run:${e.runId}` : null].some((x) => !!x && nodeIds.has(x))), [activity, nodeIds])
  const cursors = useMemo(() => agentCursors(onGraph, 6), [onGraph])
  // Spec 0062 (XR-LIVING-BRAIN): comets only on the edges the agents' events name; with no event, none.
  const comets = useMemo(() => (lg && activity.length ? cometsFromEvents(lg.edges, activity, xr.pulses) : []), [lg, activity, xr.pulses])
  // Spec 0062 (XR-M03): the pedestal's three rings, outer first, and the nodes each one brushes: those with a
  // relationship, the constellations' hubs, and those an agent touched (a touch ring, an event, or a comet's ends).
  const pedestal = useMemo(() => {
    if (!lg) return null
    const ids = new Set(lg.nodes.filter((n) => n.kind === 'entity').map((n) => n.id))
    const rel = lg.edges.filter((e) => ids.has(e.from) && ids.has(e.to))
    const touched = new Set([...touches.keys(), ...onGraph.flatMap((e) => [e.nodeId, e.target]), ...comets.flatMap((c) => [c.from, c.to])].filter((x): x is string => !!x && nodeIds.has(x)))
    return [
      { key: 'relationships', label: rel.length === 1 ? 'relationship' : 'relationships', n: rel.length, nodes: new Set(rel.flatMap((e) => [e.from, e.to])) },
      { key: 'hubs', label: lg.hubs.length === 1 ? 'hub' : 'hubs', n: lg.hubs.length, nodes: new Set(lg.hubs) },
      { key: 'touched', label: 'touched by agents', n: touched.size, nodes: touched },
    ]
  }, [lg, touches, onGraph, comets, nodeIds])
  const brush = useMemo(() => (pedestal && ring !== null && pedestal[ring] ? { ring, nodes: pedestal[ring].nodes } : null), [pedestal, ring])
  const oldThen = known.filter((f) => f.superseded_at !== null).length
  // How many entities of each kind the grade and time filters leave, whichever kinds are switched off.
  const counts = useMemo(() => kindCounts(graded, meta), [graded, meta])
  const toggleKind = (k: EntityKind) => setKinds((cur) => {
    const all = counts.map((x) => x.id)
    const next = new Set(cur ?? all)
    if (next.has(k)) next.delete(k); else next.add(k)
    return all.every((x) => next.has(x)) ? null : next
  })
  const focusOn = (id: string) => { setSel(id); setPathTo(''); setCmd((c) => ({ op: 'focus', id, n: c.n + 1 })) }
  const own = sel && drawnSel ? factsOf((lg ?? sg)!.edges, shown, sel) : null
  const selNode = sel && lg ? lg.nodes.find((n) => n.id === sel) ?? null : null
  const selMeta = sel && Object.hasOwn(meta, sel) ? meta[sel] : null
  const selLabel = sel ? (sel.startsWith('lit:') ? sel.split('\u0000')[1] ?? sel : selNode?.name ?? selMeta?.label ?? sel) : null
  const selKind = sel && !sel.startsWith('lit:') ? ENTITY_KINDS.find((k) => k.id === entityKind(sel, selMeta?.kind)) : null
  const subjectOf = sel ? (!sel.startsWith('lit:') ? sel : own?.incoming[0]?.subject_id ?? null) : null
  const myTouches = sel ? touches.get(sel) ?? [] : []
  const touchCount = [...touches.values()].reduce((s, l) => s + l.length, 0)
  const factById = useMemo(() => new Map(shown.map((f) => [f.fact_id, f])), [shown])
  const d = lg ?? sg!
  const ents = d.nodes.filter((n) => n.kind === 'entity').length
  const leaves = d.nodes.length - ents
  const folded = lg ? lg.nodes.reduce((s, n) => s + n.attrs.length, 0) : 0
  const rels = d.edges.filter((e) => !e.to.startsWith('lit:')).length
  const active = touchCount > 0 || onGraph.length > 0
  // Spec 0069: the dock's spotlight and the 3D stage's halo.
  const [hover, setHover] = useState<string | null>(null)
  const latest = useMemo(() => latestEventNode(onGraph, nodeIds), [onGraph, nodeIds])
  const dg = useMemo(() => dockGraph(lg ?? sg!), [lg, sg])
  const spot = dockFocus({ hover, selected: drawnSel ? sel : null, eventNode: latest?.node ?? null, hubs: dg.hubs, drawn: nodeIds })
  // Spec 0073 (XR-H50): the Compiled Wiki's tangle → tree for the dock's chip, lit by the same events as the wiki.
  const treeChip = useMemo(() => {
    if (wiki || !shown.length) return null
    const w = compileWiki(shown, meta)
    const touchedIds = new Set(wikiTouches(onGraph, shown).keys())
    return { tree: tangleTree(w, shown, touchedIds), hubs: w.sections.reduce((n, k) => n + k.hubs.length, 0), kinds: w.sections.length, entities: w.entities }
  }, [wiki, shown, meta, onGraph])
  // Spec 0074 (XR-H50, XR-H12, XR-H45, XR-H47, XR-H04): the beats under the graph on the default view: the Compiled Wiki's
  // preview with the entries the newest events touched, the live log (every activity event, a box's terminal lines
  // among them), the way to ask this graph on /chat and the citation matrix.
  const nodeName = (id: string) => lg?.nodes.find((n) => n.id === id)?.name ?? (Object.hasOwn(meta, id) ? meta[id].label : id)
  const wikiTouched = useMemo(() => [...wikiTouches(onGraph, shown).entries()].sort((a, b) => (a[1].at < b[1].at ? 1 : a[1].at > b[1].at ? -1 : 0))
    .map(([id, t]) => ({ id, name: nodeName(id), verb: t.verb as HubActivityEvent['verb'] })), [onGraph, shown, lg, meta]) // eslint-disable-line react-hooks/exhaustive-deps -- nodeName reads lg and meta
  const cites = useMemo(() => citationMatrix(shown), [shown])
  const fed = useMemo(() => sourcesFed(shown), [shown])

  return (
    <section className={`graph-view lkg${hologram ? ' lkg-holo' : ''}`} aria-label="Knowledge graph">
      <div className="graph-bar fg-bar lkg-bar">
        <div className="lkg-tools" role="toolbar" aria-label="Graph tools">
          {/* Spec 0062 (FACTS-08): the agents' activity on this graph as a status chip on the first screen. */}
          <span className={`lkg-activity-chip${active ? ' on' : ''}`} role="status" data-testid="facts-activity-chip" data-graph-activity={onGraph.length}>
            <span className="lkg-chip-dot" aria-hidden="true" />
            {active ? <>{onGraph.length > 0 ? `${onGraph.length} live ${onGraph.length === 1 ? 'event' : 'events'}` : `${touchCount} recent ${touchCount === 1 ? 'touch' : 'touches'}`}{cursors[0] ? <> · <strong>{cursors[0].agent}</strong> {cursors[0].verb}</> : null}</>
              : `No agent touched this graph in the last ${TOUCH_HOURS}h`}
          </span>
          <label className="lkg-search"><Search size={14} aria-hidden="true" /><span className="sr-only">Search the graph</span>
            <input type="search" value={q} placeholder="Search and focus…" maxLength={256} onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); const first = lg ? searchNodes(lg.nodes, q)[0] : undefined; if (first) focusOn(first) } }} /></label>
          {/* Spec 0070: shown on a phone only, on the search's row. */}
          <button type="button" className="btn sm lkg-filter-toggle" data-testid="facts-filter-toggle" aria-expanded={filtersOpen} aria-controls="lkg-pills"
            onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontal size={14} aria-hidden="true" /> Filters · {valid.length} {valid.length === 1 ? 'fact' : 'facts'}{grade || kinds ? ' · on' : ''}</button>
          <button type="button" className="btn sm" aria-label="Zoom in" onClick={() => setCmd((c) => ({ op: 'in', n: c.n + 1 }))}><Plus size={14} aria-hidden="true" /></button>
          <button type="button" className="btn sm" aria-label="Zoom out" onClick={() => setCmd((c) => ({ op: 'out', n: c.n + 1 }))}><Minus size={14} aria-hidden="true" /></button>
          <button type="button" className="btn sm" onClick={() => setCmd((c) => ({ op: 'fit', n: c.n + 1 }))}><RotateCcw size={14} aria-hidden="true" /> Reset</button>
          <button type="button" className="btn sm lkg-holo-toggle" aria-pressed={hologram} onClick={() => setHologram(!hologram)}><Sparkles size={14} aria-hidden="true" /> <span className="lkg-btn-text">Hologram · Living Brain</span></button>
          <button type="button" className="btn sm lkg-values-toggle" aria-pressed={showValues} title="Draw each value as a leaf of its entity" onClick={() => setShowValues(!showValues)}><Tags size={14} aria-hidden="true" /> <span className="lkg-btn-text">Show values</span></button>
          <button type="button" className="btn sm lkg-taste-toggle" data-testid="lkg-taste-toggle" aria-pressed={showTaste} title="Project Taste & Preferences nodes with PREFERS, CONSTRAINS, and DECIDED_BY edges" onClick={() => setShowTaste(!showTaste)}><Sparkles size={14} aria-hidden="true" /> <span className="lkg-btn-text">Taste{tasteFactCount > 0 ? ` · ${tasteFactCount}` : ''}</span></button>
          {/* Spec 0063: the view switch, 3D WebGL first and the default. */}
          <div className="lkg-modes" role="group" aria-label="Graph view" data-graph-mode={mode}>
            <button type="button" className="btn sm lkg-mode-3d" aria-pressed={mode === '3d'} title={noGl ? 'This browser gives no WebGL: 3D is drawn as 2D Flat' : 'A real 3D force-directed graph: drag to orbit, scroll to zoom'} onClick={() => setMode('3d')}><Box size={14} aria-hidden="true" /> <span className="lkg-btn-text">3D WebGL</span></button>
            <button type="button" className="btn sm lkg-brain-toggle" aria-pressed={mode === 'brain'} title="Lay the nodes on a turning Fibonacci-lattice ellipsoid, each kind a band, the far side faint" onClick={() => { setHologram(true); setMode(mode === 'brain' ? '3d' : 'brain') }}><Brain size={14} aria-hidden="true" /> <span className="lkg-btn-text">Fibonacci Brain</span></button>
            <button type="button" className="btn sm lkg-mode-2d" aria-pressed={mode === '2d'} title="The flat 2D constellations" onClick={() => setMode('2d')}><Square size={14} aria-hidden="true" /> <span className="lkg-btn-text">2D Flat</span></button>
            <button type="button" className="btn sm lkg-wiki-toggle" aria-pressed={wiki} title="Compiled wiki: the tangle as a tree, kind → hub → entity, each fact a sentence" onClick={() => setMode(wiki ? '3d' : 'wiki')}><BookOpenText size={14} aria-hidden="true" /> <span className="lkg-btn-text">Compiled Wiki</span></button>
          </div>
        </div>
        {q && lg && (
          <ul className="lkg-hits" aria-label="Search results">
            {[...hits].map((id) => <li key={id}><button type="button" className="chip" onClick={() => focusOn(id)}><Crosshair size={12} aria-hidden="true" /> {lg.nodes.find((n) => n.id === id)?.name ?? id}</button></li>)}
            {!hits.size && <li className="muted small">No node matches.</li>}
          </ul>
        )}
        <div className={`lkg-pills${filtersOpen ? ' open' : ''}`} id="lkg-pills">
          <div className="sorter-buttons fg-grades" role="group" aria-label="Show one trust grade">
            <button type="button" aria-pressed={grade === null} onClick={() => setGrade(null)}>All <strong>{valid.length}</strong></button>
            {GRADES.map((x) => (
              <button key={x} type="button" aria-pressed={grade === x} onClick={() => setGrade(grade === x ? null : x)}>
                <span className={`dot tg-${x}`} aria-hidden="true" />{x} <strong>{valid.filter((f) => f.trust_grade === x).length}</strong>
              </button>
            ))}
          </div>
          {counts.length > 1 && (
            <div className="ek-legend lkg-kinds" role="group" aria-label="Filter by ontology kind">
              {counts.map((k) => (
                <button key={k.id} type="button" className={`ek-pill ek-${k.id}`} aria-pressed={!kinds || kinds.has(k.id)} onClick={() => toggleKind(k.id)}>
                  <span className="ek-ring" aria-hidden="true">{k.glyph}</span>{k.label} <strong>{k.n}</strong>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      {!shown.length ? <p className="needs">No fact {grade ? `graded ${grade} ` : ''}{vAt ? `held at ${when(vAt, '')} ` : ''}was recorded by {at ? when(at, '') : 'now'}.</p> : wiki ? (
        <FactsWiki facts={shown} meta={meta} onFocus={(id) => { setMode('3d'); focusOn(id) }} events={onGraph} still={reduced} />
      ) : (<>
        <div className="fg-wrap has-insp">
          <div className="lkg-main">
            {cursors.length > 0 && (
              <div className="xr-agents-bar" aria-label="Agents working on this graph" data-agents-on-graph={cursors.length}>
                <LiveBadge status={streamStatus} count={onGraph.length} />
                {cursors.map((c) => <AgentCursor key={c.agent} agent={c.agent} verb={c.verb} target={c.target} />)}
                <ActivityStepper stage={stepperStage(cursors[0].kind)} />
              </div>
            )}
            {lg ? <>
              {show3d ? (
                <Graph3DStage graph={lg} selected={sel} onSelect={(id) => { setSel(id); setPathTo('') }} blast={blast} touches={touches} hologram={hologram} reduced={reduced}
                  hits={hits} pathEdges={pathEdges} contra={contra} command={cmd} xr={xr} comets={comets} brush={brush} onFallback={() => setNoGl(true)} spot={latest?.node ?? null} onHover={setHover}
                  cursor={latest ? { node: latest.node, agent: latest.event.agent, verb: latest.event.verb } : null}
                  tip={(id) => { const n = lg.nodes.find((x) => x.id === id); return n ? <NodeTip n={n} /> : null }} />
              ) : (
                <LiveStage graph={lg} selected={sel} onSelect={(id) => { setSel(id); setPathTo('') }} blast={blast} touches={touches} hologram={hologram} reduced={reduced}
                  hits={hits} pathEdges={pathEdges} contra={contra} command={cmd} xr={xr} projection={projection} comets={comets} brush={brush} onRing={setRing} onHover={setHover} />
              )}
              {hologram && pedestal && <PedestalStats stats={pedestal} ring={ring} setRing={setRing} still={reduced} />}
              <ul className="sr-only" aria-label="Graph nodes">
                {lg.nodes.map((n) => <li key={n.id}><button type="button" aria-pressed={sel === n.id} onClick={() => focusOn(n.id)}>{n.kind === 'entity' ? `${KIND_LABEL[n.ek ?? 'other']} ${n.name} (${n.id})` : `value ${n.label}`}, {n.degree} {n.degree === 1 ? 'link' : 'links'}{touches.get(n.id)?.length ? `, touched by ${touches.get(n.id)!.map((t) => `${t.agent} (${t.kind})`).join(', ')}` : ''}</button></li>)}
              </ul>
              {lg.drawnFacts < lg.facts && <p className="needs"><strong>Not every fact is drawn.</strong> {lg.drawnFacts} of {lg.facts} facts and {lg.nodes.length} of {lg.totalNodes} nodes fit the graph&apos;s limit of {NODE_CAP}; the table and cells show them all.</p>}
            </> : <StaticGraph g={sg!} sel={sel} setSel={setSel} setPathTo={setPathTo} pathEdges={pathEdges} pathNodes={pathNodes} contra={contra} xr={xr} still={reduced} />}
            <div className="fg-legends lkg-status">
              <p className="muted small">{ents} entities, {rels} {rels === 1 ? 'relationship' : 'relationships'}{lg && !showValues ? `, ${folded} ${folded === 1 ? 'value' : 'values'} folded into their entities` : `, ${leaves} ${leaves === 1 ? 'value' : 'values'}`}{lg ? ` (up to ${NODE_CAP} nodes)` : ''}. Hover or pick a node to spotlight it.</p>
              <GradeLegend />
              <span className="muted small fg-old-key"><span className="fg-old-swatch" aria-hidden="true" /> superseded</span>
              {hologram && <ul className="kind-legend lkg-touch-legend" aria-label="Agent touches">{TOUCH_KINDS.map((k) => <li key={k} className={`lkg-t-${k}`}><span className="lkg-t-swatch" aria-hidden="true" />{TOUCH_LABEL[k]}</li>)}{active && <li className="muted">{`${touchCount} recent ${touchCount === 1 ? 'touch' : 'touches'} · ${xr.tags.length} verb ${xr.tags.length === 1 ? 'tag' : 'tags'} · ${xr.orbs.length} ${xr.orbs.length === 1 ? 'orb' : 'orbs'} · ${comets.length} ${comets.length === 1 ? 'comet' : 'comets'} · ${xr.arcs.length} ${xr.arcs.length === 1 ? 'contradiction' : 'contradictions'}`}</li>}{lg && !comets.length && <li className="muted">No comet: no agent event names an edge drawn</li>}</ul>}
            </div>
            {lg && <p className="muted small lkg-hint">{show3d ? 'Drag to orbit, shift-drag to pan, scroll or use + / − to zoom, double-click a node to fly to it.' : 'Drag the background to pan, scroll or use + / − to zoom, drag a node to pin it (double-click releases it).'} {reduced ? 'Motion is reduced: nothing animates.' : ''}{noGl && mode === '3d' ? ' This browser gives no WebGL, so the graph is drawn flat.' : ''}</p>}
          </div>
          <div className="lkg-side">
          <FactsXrDock graph={dg} facts={shown} focus={spot.id} source={spot.source} event={latest?.event ?? null} events={onGraph} onFocus={focusOn} still={reduced} tree={treeChip} />
          {sel && own && (
            <aside className="card inspector lkg-insp glass-panel" aria-label="Selected node">
              <div className="insp-head">
                <span className="muted small">{sel.startsWith('lit:') ? 'Value' : `Entity · ${selKind?.label ?? 'other'}`}</span>
                <button type="button" className="tool" aria-label="Clear the selection" onClick={() => { setSel(null); setPathTo('') }}><X size={16} aria-hidden="true" /></button>
              </div>
              <h3>{sel.startsWith('lit:') ? <code className="wrap">{selLabel}</code> : selLabel}</h3>
              {!sel.startsWith('lit:') && selLabel !== sel && <p className="small muted"><code className="wrap">{sel}</code></p>}
              <p className="small muted">{own.outgoing.length} outgoing · {own.incoming.length} incoming{at ? ` · as recorded at ${when(at, '')}` : ''}{vAt ? ` · valid at ${when(vAt, '')}` : ''}</p>
              {selNode && selNode.attrs.length > 0 && <><h4>Attributes</h4><AttrList attrs={selNode.attrs} facts={factById} /></>}
              {(selNode?.isTaste || own.outgoing.some((f) => tastePredicateOf(f.predicate)) || own.incoming.some((f) => tastePredicateOf(f.predicate))) && (
                <div className="lkg-taste-insp" data-testid="lkg-taste-inspector">
                  <h4>Taste &amp; Provenance</h4>
                  <ul className="insp-list">
                    {[...own.outgoing, ...own.incoming].filter((f) => tastePredicateOf(f.predicate)).map((f) => (
                      <li key={f.fact_id} className="insp-fact">
                        <span className="chip">{f.predicate}</span>{' '}
                        {f.subject_id === sel ? <code>{f.object_value}</code> : <code>{f.subject_id}</code>}
                        {f.superseded_at && <span className="chip">retired</span>}
                        {f.evidence.notes && <><br /><small className="muted">{f.evidence.notes}</small></>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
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
              {(own.outgoing[0] ?? own.incoming[0] ?? (selNode?.attrs[0] ? factById.get(selNode.attrs[0].factId) : undefined)) && (
                <ProofTrailPanel fact={own.outgoing[0] ?? own.incoming[0] ?? factById.get(selNode!.attrs[0].factId)!} events={activity} still={reduced} />
              )}
              {!sel.startsWith('lit:') && <BlastAndPath entity={sel} facts={shown} ontology={ontology} pathTo={pathTo} setPathTo={setPathTo} path={path} />}
              {own.outgoing.length > 0 && <><h4>Outgoing</h4><ul className="insp-list">{own.outgoing.map((f) => <FactLine key={f.fact_id} f={f} self={sel} />)}</ul></>}
              {own.incoming.length > 0 && <><h4>Incoming</h4><ul className="insp-list">{own.incoming.map((f) => <FactLine key={f.fact_id} f={f} self={sel} />)}</ul></>}
              {subjectOf && <Link className="btn" href={`/facts?${new URLSearchParams({ subject: subjectOf, view: 'graph' })}`}>Filter by subject {subjectOf}</Link>}
            </aside>
          )}
          </div>
        </div>
        <div className="fb-beats" data-testid="facts-beats">
          {treeChip && <CompiledWikiPreview {...treeChip} sources={fed} touched={wikiTouched} />}
          <LiveLog events={activity} />
          <CitationMatrixCard m={cites} name={nodeName} />
          <AskYourBrain />
        </div>
      </>)}
      {(rTicks.length >= 2 || vTicks.length >= 2) && (
        <details className="lkg-time-box" open={at !== null || vAt !== null || undefined}>
          <summary><History size={14} aria-hidden="true" /> Time travel <span className="muted small">valid time and recorded time{at || vAt ? ' · on' : ''}</span></summary>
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
        </details>
      )}
    </section>
  )
}
