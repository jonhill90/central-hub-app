'use client'
// Spec 0063: /facts' living graph in real 3D, its default view. webgl-graph-3d.ts draws it with WebGL 1 (glowing point
// sprites, depth-shaded curved edges, a starfield and grid floor, comets along the edges an agent's events name) and
// facts-graph-3d.ts lays it out (a seeded 3D force layout over a Barnes-Hut octree, each constellation a volumetric
// cluster round its hub). A 2D canvas over it draws what must stay crisp: the labels (placed in stage pixels, never
// overlapping, the TOP_HUBS busiest always), the rings on picked, searched, contradicted and agent-touched nodes, and the
// agents' activity (verb tags, orbs, link pulses, contradiction arcs) with the same painters as the 2D stage.
//
// Drag to orbit (with inertia), shift- or right-drag to pan, wheel or pinch to zoom, double-click a node to fly to it;
// + / - / 0 / arrows on the keyboard. Idle, the camera orbits slowly; prefers-reduced-motion (or Reduced motion on
// /profile) settles the layout before the first frame and draws only when something changes, with no orbit, comet or
// pulse in motion, and the camera still the person's to turn. When the browser gives no WebGL context, or loses it, the
// stage calls onFallback and the page draws its 2D canvas instead.
// Spec 0069 (XR-T02): the spotlit node (hovered, else picked, else the node of the newest agent event, `spot`) gets a
// lens streak and its 1-hop neighbours a thin halo; a spot alone dims nothing, so the labels stay as they were. The
// hovered node is reported (onHover) for /facts' dock.
// Spec 0072 (XR-H04, XR-H12, XR-H45, XR-H47): every node a glossy sphere (in the dark theme's glow too), each busy hub's
// cluster a bubble with an orrery ring round the hub (lit, its moon faster, when an agent's event lands in it), and the
// newest event's agent cursor at its node; the frame reports what it drew (`xr`).
// Spec 0070 (XR-HILL90-PATTERNS): besides the orbit, each node drifts a little round its place (idleDrift, a slow
// harmonic wobble); reduced motion holds every node exactly where the layout put it. The stage, its labels and its
// picking all read the drifted positions; the layout and the positions kept for the next graph do not.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { EntityKind } from '@/lib/facts-graph-layout'
import { graphMetrics, neighbours, type BlastRadius, type GraphMetrics, type LivingGraph, type Touch } from '@/lib/living-graph'
import type { Comet } from '@/lib/facts-brain'
import type { ContradictionArc, LinkPulse, OrbPath, VerbTag } from '@/lib/hub-activity-stream'
import { THEME_EVENT } from '@/lib/profile-prefs'
import { autoSpinYaw, bodyRadius, driftAmplitude, idleDrift, layoutFacts3D, placeLabels3D, spriteSize } from '@/lib/facts-graph-3d'
import {
  GLOSSY_SPHERES, Graph3DRenderer, PITCH_MAX, curvePoint, ease, fitDistance, gridFloor, mix, pickRay, pixelScale, project, readTheme, rgba, scale, screenRay, starfield,
  viewProjection, type Camera, type Frame, type GlTheme, type Layout3D, type LineBatch, type PointBatch, type Rgb, type Vec3,
} from '@/lib/webgl-graph-3d'
import { paintAgentCursor, paintAgentOrbs, paintClusterBubble, paintContradictions, paintLensStreak, paintLinkPulses, paintOrrery, paintVerbTags, type Tones } from './interactions/canvas'

export interface Graph3DCommand { op: 'in' | 'out' | 'fit' | 'focus'; id?: string; n: number }
export interface Graph3DStageProps {
  graph: LivingGraph; selected: string | null; onSelect: (id: string | null) => void; blast: BlastRadius | null
  touches: Map<string, Touch[]>; hologram: boolean; reduced: boolean; hits: ReadonlySet<string>
  pathEdges: ReadonlySet<string> | null; contra: ReadonlySet<string>; command: Graph3DCommand
  xr: { tags: VerbTag[]; orbs: OrbPath[]; pulses: LinkPulse[]; arcs: ContradictionArc[] }
  comets: Comet[]; brush: { ring: number; nodes: ReadonlySet<string> } | null
  /** No WebGL here (or the context was lost): draw the 2D canvas instead. */
  onFallback: () => void
  /** The hover card for a node. */
  tip: (id: string) => ReactNode
  /** Spec 0069: the node of the newest agent event, haloed with its neighbours when nothing is hovered or picked. */
  spot?: string | null
  /** Spec 0069: called when the hovered node changes (null when none). */
  onHover?: (id: string | null) => void
  /** Spec 0072 (XR-H12): the agent of the newest event drawn, its verb and its node: its cursor is drawn there. */
  cursor?: { node: string; agent: string; verb: string } | null
}

/** Spec 0072: how many of the agents' overlays the last frame drew, for the harness (counts and flags only). */
export interface FactsXrState {
  gloss: boolean; lens: boolean; tags: number; pulses: number; arcs: number; orbs: number
  bubbles: number; orreries: number; orreries_lit: number; cursor: boolean
}
/** Spec 0072 (XR-H04): the hubs whose clusters get a bubble and an orrery on the 3D stage, the busiest first. */
export const ORRERY_HUBS = 12

/** What the harness reads besides __HUB_GRAPH_METRICS__: which renderer drew, and how. */
export interface FactsGraphState {
  renderer: 'webgl-3d' | 'canvas-2d'; settled: boolean; nodes: number; edges: number; layout_ticks: number; layout_alpha: number
  nan_positions: number; camera: { yaw: number; pitch: number; dist: number }; fit_distance: number
  lit_pixel_ratio: number | null; visible_labels: number; top_hubs_labelled: number; label_overlap_ratio: number
  theme: 'dark' | 'light'; reduced: boolean; selected: string | null
  /** Spec 0070: the hovered node, how far each node drifts (world units, 0 when still) and where the busiest labelled
   *  hub is on the stage (stage pixels), for the harness's neighbour-hover check. */
  hovered: string | null; drift: number; probe: { id: string; x: number; y: number } | null
  /** Spec 0072: the gloss, lens streak, verb tags, pulses, arcs, orbs, cluster bubbles, orreries and cursor drawn. */
  xr: FactsXrState
}
type Win = { __HUB_GRAPH_METRICS__?: GraphMetrics; __FACTS_GRAPH_STATE__?: FactsGraphState }

/** Spec 0064: whether the stage draws a new frame each tick for the agents' activity (comets, touch rings, verb tags,
 *  orbs, link pulses) or a hover, focus or ripple (`focused`); never under reduced motion, where it draws only on a
 *  change. With no event and nothing in focus it idles. */
export function stageAnimates(p: Pick<Graph3DStageProps, 'reduced' | 'comets' | 'touches' | 'xr'>, focused = false): boolean {
  return !p.reduced && (p.comets.length > 0 || p.touches.size > 0 || p.xr.tags.length + p.xr.orbs.length + p.xr.pulses.length > 0 || focused)
}

/** Each kind's glow, from the theme's tokens: the notebook's neon set (emerald, cyan, violet, amber) over the categorical
 *  hues, so every kind keeps the colour family it has in 2D. */
export function kindRgb(t: GlTheme, ek: EntityKind | null): Rgb {
  const c = t.c
  switch (ek) {
    case 'agent': case 'project': return c['--cat-1']
    case 'system': case 'decision': return c['--cat-2']
    case 'host': case 'area': return c['--cat-3']
    case 'research_batch': return c['--gl-cyan']
    case 'handbook_page': return c['--warn']
    case 'requirement': return c['--danger']
    case 'db': case 'repository': return c['--gl-violet']
    case 'note': case 'run': return c['--info']
    case null: return c['--border']
    default: return c['--muted']
  }
}
const verbRgb = (t: GlTheme, verb: string): Rgb => {
  const c = t.c
  switch (verb) {
    case 'reading': case 'searching': case 'running': return c['--info']
    case 'asserting': case 'delivering': return c['--cat-3']
    case 'verifying': case 'claiming': case 'coordinating': return c['--cat-1']
    case 'contradicting': return c['--danger']
    case 'escalating': return c['--warn']
    default: return c['--cat-2']
  }
}
const touchRgb = (t: GlTheme, k: Touch['kind']): Rgb => (k === 'read' ? t.c['--info'] : k === 'asserted' ? t.c['--cat-3'] : t.c['--warn'])

/** Segments per edge curve. */
const SEG = 10
/** How far an edge bows toward the graph's centre (0 straight): the edges gather into soft bundles. */
const BOW = 0.24
const font = (strong: boolean, size: number) => `${strong ? 600 : 500} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`

export function Graph3DStage(props: Graph3DStageProps) {
  const { graph, reduced, command, onFallback, tip: renderTip } = props
  const wrap = useRef<HTMLDivElement>(null)
  const glCanvas = useRef<HTMLCanvasElement>(null)
  const overlay = useRef<HTMLCanvasElement>(null)
  const renderer = useRef<Graph3DRenderer | null>(null)
  const theme = useRef<GlTheme | null>(null)
  const layout = useRef<Layout3D | null>(null)
  const positions = useRef(new Map<string, Vec3>())
  const cam = useRef<Camera>({ yaw: 0.62, pitch: 0.32, dist: 900, tx: 0, ty: 0, tz: 0 })
  const goal = useRef<Partial<Camera> | null>(null)
  const fit = useRef({ dist: 900, c: [0, 0, 0] as Vec3, r: 200 })
  const vel = useRef({ yaw: 0, pitch: 0 })
  const own = useRef(false)
  const lastInput = useRef(0)
  const hover = useRef<string | null>(null)
  const drag = useRef<{ x: number; y: number; moved: boolean; pan: boolean; id: string | null; t: number } | null>(null)
  const pinch = useRef(new Map<number, { x: number; y: number }>())
  const ripple = useRef<{ id: string; t0: number } | null>(null)
  const dirty = useRef(true)
  const lit = useRef<number | null>(null)
  const widths = useRef(new Map<string, number>())
  const drawn = useRef<{ x: Float32Array; y: Float32Array; z: Float32Array } | null>(null)
  const live = useRef(props)
  live.current = props
  const [tip, setTip] = useState<{ id: string; x: number; y: number } | null>(null)

  const index = useMemo(() => new Map(graph.nodes.map((n, i) => [n.id, i])), [graph])
  const nbrs = useMemo(() => neighbours(graph), [graph])
  const edgeById = useMemo(() => new Map(graph.edges.map((x) => [x.id, x])), [graph])
  const sizes = useMemo(() => Float32Array.from(graph.nodes, (n) => spriteSize(n.degree, n.kind === 'literal')), [graph])
  const radii = useMemo(() => Float32Array.from(sizes, (s) => bodyRadius(s) * 1.15), [sizes])
  // Spec 0072 (XR-H04): each hub's cluster (it and the nodes that hang off it), the busiest ORRERY_HUBS of them.
  const clusters = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const nd of graph.nodes) if (nd.parent) m.set(nd.parent, [...(m.get(nd.parent) ?? []), nd.id])
    return graph.hubs.map((h) => ({ hub: h, members: m.get(h) ?? [] })).filter((c) => c.members.length > 0)
      .sort((a, b) => b.members.length - a.members.length || (a.hub < b.hub ? -1 : 1)).slice(0, ORRERY_HUBS)
  }, [graph])

  const size = () => { const c = glCanvas.current; return c ? { w: Math.max(1, c.clientWidth), h: Math.max(1, c.clientHeight) } : { w: 800, h: 560 } }
  /** Frames the settled (or settling) cloud: its median centre, the distance that holds 92% of it. */
  const refit = (now: boolean) => {
    const L = layout.current
    if (!L) return
    const { w, h } = size()
    const { c, r } = L.extent(0.86)
    fit.current = { dist: fitDistance(r + 12, w, h, 0.96), c, r }
    const g = { tx: c[0], ty: c[1], tz: c[2], dist: fit.current.dist }
    if (now) { Object.assign(cam.current, g); goal.current = null } else goal.current = g
    dirty.current = true
  }

  // The renderer, once: or the 2D fallback when there is no WebGL. The theme's colours, read again when it changes.
  useEffect(() => {
    const c = glCanvas.current
    if (!c) return
    const r = Graph3DRenderer.create(c)
    if (!r) { onFallback(); return }
    renderer.current = r
    const read = () => { theme.current = readTheme(wrap.current); widths.current.clear(); lit.current = null; dirty.current = true }
    read()
    const lost = (e: Event) => { e.preventDefault(); onFallback() }
    c.addEventListener('webglcontextlost', lost)
    const mq = window.matchMedia?.('(prefers-color-scheme: light)')
    document.addEventListener(THEME_EVENT, read); mq?.addEventListener?.('change', read)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (!own.current) refit(true); dirty.current = true })
    ro?.observe(c)
    return () => {
      c.removeEventListener('webglcontextlost', lost)
      document.removeEventListener(THEME_EVENT, read); mq?.removeEventListener?.('change', read); ro?.disconnect()
      r.dispose(); renderer.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // A new graph (a filter changed it): lay it out from where its nodes were drawn, settled at once when motion is reduced.
  useEffect(() => {
    const kept = positions.current
    const L = layoutFacts3D(graph, kept)
    const known = graph.nodes.filter((n) => kept.has(n.id)).length
    if (known > graph.nodes.length * 0.6) L.alpha = 0.35
    if (reduced) L.run()
    lit.current = null
    layout.current = L
    if (!known || reduced || !own.current) refit(true)
    dirty.current = true
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, reduced])

  useEffect(() => { dirty.current = true }, [props.selected, props.hits, props.pathEdges, props.contra, props.brush, props.touches, props.xr, props.comets, props.hologram, props.spot])
  useEffect(() => { dirty.current = true }, [props.cursor])
  useEffect(() => { if (props.selected && !reduced) ripple.current = { id: props.selected, t0: performance.now() } }, [props.selected, reduced])

  const flyTo = (id: string, closer: boolean) => {
    const L = layout.current, i = index.get(id)
    if (!L || i === undefined) return
    goal.current = { tx: L.x[i], ty: L.y[i], tz: L.z[i], dist: closer ? Math.min(cam.current.dist, fit.current.dist * 0.5) : cam.current.dist }
    own.current = true; lastInput.current = performance.now(); dirty.current = true
  }
  const zoomBy = (f: number) => {
    const d = Math.min(fit.current.dist * 4, Math.max(fit.current.dist * 0.06, (goal.current?.dist ?? cam.current.dist) * f))
    goal.current = { ...(goal.current ?? {}), dist: d }
    own.current = true; lastInput.current = performance.now(); dirty.current = true
  }

  useEffect(() => {
    if (command.n === 0) return
    if (command.op === 'fit') { own.current = false; refit(false) }
    else if (command.op === 'in' || command.op === 'out') zoomBy(command.op === 'in' ? 0.8 : 1.25)
    else if (command.op === 'focus' && command.id) flyTo(command.id, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [command])

  // The wheel zooms; non-passive so the page does not scroll under it.
  useEffect(() => {
    const c = glCanvas.current
    if (!c) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const d = Math.min(fit.current.dist * 4, Math.max(fit.current.dist * 0.06, cam.current.dist * Math.exp(e.deltaY * 0.0012)))
      cam.current.dist = d
      if (goal.current) goal.current.dist = undefined
      own.current = true; lastInput.current = performance.now(); dirty.current = true
    }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => c.removeEventListener('wheel', wheel)
  }, [])

  // The frame loop.
  useEffect(() => {
    let raf = 0, last = 0
    // Pools reused frame to frame.
    const n = graph.nodes.length, e = graph.edges.length
    const node: PointBatch = { pos: new Float32Array(n * 3), col: new Float32Array(n * 3), size: new Float32Array(n), alpha: new Float32Array(n), count: n, sort: false }
    const edge: LineBatch = { pos: new Float32Array(e * SEG * 6), col: new Float32Array(e * SEG * 8), count: 0 }
    const MAXC = 600
    const spark: PointBatch = { pos: new Float32Array(MAXC * 3), col: new Float32Array(MAXC * 3), size: new Float32Array(MAXC), alpha: new Float32Array(MAXC), count: 0 }
    let stars: PointBatch | null = null, starsFor: GlTheme | null = null
    let floor: LineBatch | null = null, floorKey = ''
    let settledOnce = false
    const D = { x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n) }
    drawn.current = null

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      const r = renderer.current, t = theme.current, L = layout.current, gc = glCanvas.current, oc = overlay.current
      if (!r || !t || !L || !gc || !oc) return
      const p = live.current
      const dt = last ? Math.min(100, now - last) : 16
      last = now
      const c = cam.current
      let moving = false
      if (!L.settled) {
        const t0 = performance.now()
        do L.tick(); while (!L.settled && performance.now() - t0 < 7)
        moving = true
        if (!own.current) refit(L.settled ? false : true)
      }
      if (goal.current) {
        const g = goal.current, k = ease(dt)
        let left = 0
        for (const key of ['tx', 'ty', 'tz', 'dist'] as const) {
          const v = g[key]
          if (v === undefined) continue
          c[key] += (v - c[key]) * k
          left += Math.abs(v - c[key])
        }
        if (left < 0.5) goal.current = null
        moving = true
      }
      if (!drag.current && (Math.abs(vel.current.yaw) > 1e-5 || Math.abs(vel.current.pitch) > 1e-5)) {
        c.yaw += vel.current.yaw * dt; c.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, c.pitch + vel.current.pitch * dt))
        const keep = Math.pow(0.04, dt / 1000)
        vel.current.yaw *= keep; vel.current.pitch *= keep
        moving = true
      }
      // Spec 0079 (XR-H12): the self-turn after ORBIT_IDLE_MS idle (autoSpinYaw).
      const spun = autoSpinYaw(c.yaw, dt, now, lastInput.current, p.reduced, !!drag.current)
      if (spun !== c.yaw) { c.yaw = spun; moving = true }
      const focus = hover.current ?? p.selected
      const animating = stageAnimates(p, !!focus || (ripple.current !== null && now - ripple.current.t0 < 1600))
      const drifting = !p.reduced
      if (!moving && !animating && !drifting && !dirty.current) return
      dirty.current = false
      const amp = drifting ? driftAmplitude(fit.current.r) : 0
      idleDrift(L, n, now, amp, D)
      drawn.current = D

      const { w, h } = size()
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const dark = t.dark
      const still = p.reduced
      // Which nodes are lit: the spotlit node and its neighbours; else a brushed pedestal ring's; the path's.
      const near = focus ? nbrs.get(focus) ?? new Set<string>() : null
      const brushed = !focus && p.brush ? p.brush.nodes : null
      const pathNodes = p.pathEdges ? new Set(graph.edges.filter((x) => p.pathEdges!.has(x.id)).flatMap((x) => [x.from, x.to])) : null
      const isLit = (id: string) => (focus ? id === focus || near!.has(id) : !brushed || brushed.has(id)) && (!pathNodes || pathNodes.has(id))

      // Nodes.
      for (let i = 0; i < n; i++) {
        const nd = graph.nodes[i]
        node.pos[i * 3] = D.x[i]; node.pos[i * 3 + 1] = D.y[i]; node.pos[i * 3 + 2] = D.z[i]
        const col = kindRgb(t, nd.ek)
        node.col.set(dark ? mix(col, [1, 1, 1], 0.06) : col, i * 3)
        const on = isLit(nd.id)
        const big = nd.id === p.selected ? 1.45 : nd.id === hover.current ? 1.3 : p.hits.has(nd.id) ? 1.25 : 1
        const touched = p.touches.has(nd.id)
        const breathe = touched && !still ? 1 + 0.12 * Math.sin(now / 420 + i) : 1
        node.size[i] = sizes[i] * big * breathe * (dark ? 1.3 : 1)
        node.alpha[i] = !on ? (dark ? 0.1 : 0.16) : dark ? (nd.id === focus ? 1.6 : focus ? 1.15 : 1) : 1
      }
      node.sort = !dark
      // Edges: curves bowed toward the centre, each end its kind's colour, fainter far away (the fog) and when dimmed.
      const ctr = fit.current.c
      let v = 0, cv = 0
      for (const x of graph.edges) {
        const a = index.get(x.from), b = index.get(x.to)
        if (a === undefined || b === undefined || a === b) continue
        const A: Vec3 = [D.x[a], D.y[a], D.z[a]], B: Vec3 = [D.x[b], D.y[b], D.z[b]]
        const onPath = p.pathEdges?.has(x.id) ?? false
        const incident = !!focus && (x.from === focus || x.to === focus)
        const dim = (!!focus && !incident) || (!!p.pathEdges && !onPath) || (!!brushed && !(brushed.has(x.from) && brushed.has(x.to)))
        const base = dark ? 0.34 : 0.42
        const al = (onPath || incident ? (dark ? 0.95 : 0.85) : dim ? base * 0.12 : base) * (x.superseded ? 0.6 : 1)
        let ca = kindRgb(t, graph.nodes[a].ek), cb = kindRgb(t, graph.nodes[b].ek)
        if (onPath) ca = cb = t.c['--cat-3']
        if (!dark) { ca = mix(ca, t.c['--text'], 0.3); cb = mix(cb, t.c['--text'], 0.3) }
        let prev = A
        for (let s = 1; s <= SEG; s++) {
          const u = s / SEG
          const q = s === SEG ? B : curvePoint(A, B, ctr, BOW, u)
          // A superseded fact's edge is dashed: every other segment.
          if (!x.superseded || s % 2) {
            edge.pos.set(prev, v); edge.pos.set(q, v + 3); v += 6
            const c0 = mix(ca, cb, (s - 1) / SEG), c1 = mix(ca, cb, u)
            edge.col.set([...c0, al, ...c1, al], cv); cv += 8
          }
          prev = q
        }
      }
      edge.count = v / 3
      // Sparks: comets on the edges an agent's events name, and energy pulses on the spotlit node's edges.
      let m = 0
      const put = (q: Vec3, col: Rgb, sz: number, al: number) => {
        if (m >= MAXC) return
        spark.pos.set(q, m * 3); spark.col.set(col, m * 3); spark.size[m] = sz; spark.alpha[m] = al; m++
      }
      const along = (fromI: number, toI: number, u: number) => curvePoint([D.x[fromI], D.y[fromI], D.z[fromI]], [D.x[toI], D.y[toI], D.z[toI]], ctr, BOW, u)
      if (p.hologram) for (const cm of p.comets) {
        const x = edgeById.get(cm.edgeId)
        const a = x && index.get(cm.from), b = x && index.get(cm.to)
        if (a === undefined || b === undefined) continue
        const head = still ? 0.6 : (now / 1700 + cm.phase) % 1
        const col = verbRgb(t, cm.verb)
        for (let k = 0; k < 7; k++) {
          const u = head - k * 0.035
          if (u < 0) break
          put(along(a, b, u), dark ? mix(col, [1, 1, 1], k === 0 ? 0.45 : 0) : col, (k === 0 ? 15 : 11 - k) * 1.1, dark ? 1.4 - k * 0.18 : 0.95 - k * 0.12)
        }
      }
      if (p.hologram && focus && !still) for (const x of graph.edges) {
        if (x.from !== focus && x.to !== focus) continue
        const a = index.get(x.from), b = index.get(x.to)
        if (a === undefined || b === undefined) continue
        for (const k of [0, 0.5]) put(along(a, b, (now / 1600 + k + (a * 0.137) % 1) % 1), kindRgb(t, graph.nodes[b].ek), 9, dark ? 1.2 : 0.9)
      }
      spark.count = m

      // The backdrop: a deep-space gradient with a starfield and a grid floor (dark), a clean light field (light).
      if (starsFor !== t) { stars = dark ? starfield(900, 3500, 9000, [t.c['--gl-cyan'], t.c['--gl-violet'], t.c['--cat-3']]) : null; if (stars) for (let i = 0; i < stars.count; i++) stars.alpha[i] *= 2.6; starsFor = t }
      const key = `${dark}|${L.settled}|${Math.round(fit.current.r)}`
      if (key !== floorKey) {
        const { c: fc, r: fr } = fit.current
        floor = gridFloor(fc[0], fc[2], fc[1] - fr * 1.05, Math.max(20, fr / 5), 16, dark ? mix(t.c['--canvas-dot'], t.c['--gl-cyan'], 0.35) : t.c['--border'], dark ? 0.55 : 0.6)
        floorKey = key
      }
      const fogNear = Math.max(1, c.dist - fit.current.r), fogFar = c.dist + fit.current.r * 1.6
      const f: Frame = {
        camera: c, width: w, height: h, dpr, light: !dark, fog: [fogNear, fogFar],
        bg: dark ? { inner: mix(t.c['--gl-space'], t.c['--surface'], 0.6), outer: t.c['--gl-space'], tint: scale(t.c['--gl-violet'], 0.09) }
          : { inner: t.c['--surface'], outer: mix(t.c['--surface'], t.c['--bg'], 0.9), tint: [0, 0, 0] },
        lines: [...(p.hologram && floor ? [floor] : []), edge],
        points: [...(p.hologram && stars ? [stars] : []), node, spark],
      }
      const settled = L.settled && !goal.current
      // Once settled, how much of the stage the graph's own pixels light: a blank or failed canvas reads 0.
      if (settled && lit.current === null) lit.current = r.litRatio({ ...f, points: [node], lines: [edge] })
      r.render(f)
      settledOnce ||= settled

      // The 2D overlay: rings, activity and labels, in stage pixels.
      if (oc.width !== Math.round(w * dpr) || oc.height !== Math.round(h * dpr)) { oc.width = Math.round(w * dpr); oc.height = Math.round(h * dpr) }
      const ctx = oc.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      const vp = viewProjection(c, w, h), ks = pixelScale(h)
      const screen = new Map<string, { x: number; y: number; r: number; w: number }>()
      graph.nodes.forEach((nd, i) => {
        const q = project(vp, D.x[i], D.y[i], D.z[i], w, h)
        if (q) screen.set(nd.id, { x: q.x, y: q.y, r: (bodyRadius(node.size[i]) * ks) / q.w, w: q.w })
      })
      const at = (id: string) => screen.get(id) ?? null
      const css = (k: Parameters<typeof rgba>[0], a = 1) => rgba(k, a)
      const ink = dark ? t.c['--gl-space'] : t.c['--surface']
      const ring = (id: string, col: Rgb, pad: number, lw: number, dash: number[] = [], a = 1) => {
        const s = screen.get(id)
        if (!s) return
        ctx.globalAlpha = a; ctx.strokeStyle = css(col); ctx.lineWidth = lw; ctx.setLineDash(dash)
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r + pad, 0, Math.PI * 2); ctx.stroke()
        ctx.setLineDash([]); ctx.globalAlpha = 1
      }
      // Agent touches: one turning arc per touch, coloured by what the agent did.
      for (const [id, list] of p.touches) {
        const s = screen.get(id)
        if (!s || !list.length || (focus && !isLit(id))) continue
        const span = (Math.PI * 2) / list.length, spin = still ? 0 : now / 2400
        list.forEach((tc, i) => {
          ctx.strokeStyle = css(touchRgb(t, tc.kind)); ctx.lineWidth = 2.2
          ctx.beginPath(); ctx.arc(s.x, s.y, s.r + 6, spin + i * span + 0.12, spin + (i + 1) * span - 0.12); ctx.stroke()
        })
      }
      for (const id of p.hits) ring(id, t.c['--warn'], 9, 2, [3, 3])
      for (const id of p.contra) ring(id, t.c['--danger'], 7, 2)
      if (p.selected) ring(p.selected, t.c['--text'], 4, 2)
      const lens = focus ?? (p.spot && index.has(p.spot) ? p.spot : null)
      let lensDrawn = false
      if (lens) {
        for (const id of nbrs.get(lens) ?? []) ring(id, t.c['--info'], 3, 1.25, [], 0.7)
        ring(lens, t.c['--info'], 8, 1.5, [], 0.9)
        const s = screen.get(lens)
        if (s) { paintLensStreak(ctx, s, w, css(t.c['--info'], 0.85)); lensDrawn = true }
      }
      // Spec 0072 (XR-H04): each busy hub's cluster as a bubble round its members and an orrery ring round the hub; a
      // cluster an agent's event names (a tag, an arc, an orb's stop or the spot) is lit and its moon turns faster.
      const evNodes = new Set<string>([...p.xr.tags.map((x) => x.node), ...p.xr.arcs.map((x) => x.node), ...p.xr.orbs.flatMap((x) => x.nodes), ...(p.spot ? [p.spot] : [])])
      let bubbles = 0, orreries = 0, orreriesLit = 0
      if (p.hologram) for (const cl of clusters) {
        const hs = screen.get(cl.hub)
        if (!hs || (focus && !isLit(cl.hub))) continue
        const col = kindRgb(t, graph.nodes[index.get(cl.hub)!].ek)
        const lit = evNodes.has(cl.hub) || cl.members.some((m) => evNodes.has(m))
        let r = hs.r + 14
        for (const m of cl.members) { const q = screen.get(m); if (q) r = Math.max(r, Math.hypot(q.x - hs.x, q.y - hs.y) + q.r + 6) }
        r = Math.min(r, Math.min(w, h) * 0.32)
        paintClusterBubble(ctx, hs.x, hs.y, r, css(col), lit, dark); bubbles++
        paintOrrery(ctx, hs.x, hs.y, hs.r + 9, css(col), (index.get(cl.hub)! * 0.618) % 1, now, still, 1, lit); orreries++
        if (lit) orreriesLit++
      }
      const rp = ripple.current
      if (rp && !still) {
        const s = screen.get(rp.id), u = (now - rp.t0) / 1600
        if (s && u < 1) for (const k of [0, 0.22, 0.44]) {
          const q = u - k
          if (q > 0) { ctx.globalAlpha = Math.max(0, 0.6 * (1 - q)); ctx.strokeStyle = css(kindRgb(t, graph.nodes[index.get(rp.id)!]?.ek ?? null)); ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(s.x, s.y, s.r + q * 120, 0, Math.PI * 2); ctx.stroke() }
        }
        ctx.globalAlpha = 1
      }
      const tone: Tones = { bg: css(ink), surface: css(ink), text: css(t.c['--text']), muted: css(t.c['--muted']), danger: css(t.c['--danger']), orb: css(t.c['--cat-2']), verb: (vb) => css(verbRgb(t, vb)), dark }
      if (p.xr.pulses.length) paintLinkPulses(ctx, p.xr.pulses, at, tone, now, still)
      if (p.xr.arcs.length) paintContradictions(ctx, p.xr.arcs, at, tone)
      if (p.xr.orbs.length) paintAgentOrbs(ctx, p.xr.orbs, at, tone, now, still)
      const cur = p.cursor ? screen.get(p.cursor.node) : undefined
      if (p.cursor && cur) paintAgentCursor(ctx, cur, p.cursor.agent, p.cursor.verb, tone, now, still, w)
      // Labels: greedy in stage pixels, never overlapping; nearer labels stronger.
      const nearSet = new Set<string>([...(focus ? [focus, ...near!] : []), ...p.hits, ...(p.selected ? [p.selected] : [])])
      const measure = (text: string, px: number) => {
        const k = `${px}|${text}`
        let wv = widths.current.get(k)
        if (wv === undefined) { ctx.font = font(px >= 12, px); wv = ctx.measureText(text).width; widths.current.set(k, wv) }
        return wv
      }
      const { labels, depth } = placeLabels3D(graph.nodes, D, c, w, h, { near: nearSet, hidden: (id) => !isLit(id), measure })
      ctx.textBaseline = 'top'; ctx.lineJoin = 'round'
      for (const l of labels) {
        const dz = depth.get(l.id) ?? 0
        const a = l.alpha * (l.hub || nearSet.has(l.id) ? Math.max(0.82, 1 - 0.3 * dz) : 1 - 0.5 * dz)
        if (l.leader) {
          const lx = Math.min(Math.max(l.leader.x, l.x), l.x + l.w), ly = Math.min(Math.max(l.leader.y, l.y), l.y + l.h)
          const d = Math.hypot(lx - l.leader.x, ly - l.leader.y)
          if (d > l.leader.r + 2) {
            ctx.globalAlpha = 0.55 * a; ctx.strokeStyle = css(t.c['--muted']); ctx.lineWidth = 1
            ctx.beginPath(); ctx.moveTo(l.leader.x + ((lx - l.leader.x) / d) * l.leader.r, l.leader.y + ((ly - l.leader.y) / d) * l.leader.r); ctx.lineTo(lx, ly); ctx.stroke()
          }
        }
        ctx.font = font(l.strong, l.size); ctx.textAlign = l.align; ctx.globalAlpha = a
        ctx.lineWidth = 3.5; ctx.strokeStyle = css(ink, dark ? 0.92 : 0.95); ctx.strokeText(l.text, l.tx, l.ty + 1)
        ctx.fillStyle = css(t.c['--text']); ctx.fillText(l.text, l.tx, l.ty + 1)
      }
      ctx.globalAlpha = 1
      if (p.xr.tags.length) paintVerbTags(ctx, p.xr.tags, at, tone, now, still, w)

      // What the frame drew, for the real-data harness. Spec 0070: the probe is the busiest labelled hub well inside the
      // stage, so a pointer moved there hovers it.
      const probeLabel = labels.find((l) => l.hub && (() => { const q = screen.get(l.id); return !!q && q.x > 40 && q.x < w - 40 && q.y > 40 && q.y < h - 40 })())
      const probeAt = probeLabel ? screen.get(probeLabel.id)! : null
      const probe = probeLabel && probeAt ? { id: probeLabel.id, x: Math.round(probeAt.x), y: Math.round(probeAt.y) } : null
      const boxes = labels.map(({ id, x, y, w: bw, h: bh }) => ({ id, x, y, w: bw, h: bh }))
      const metrics = graphMetrics(graph, fit.current.dist / Math.max(c.dist, 1), w, h, boxes, settledOnce ? 0 : Math.max(L.alpha, 0.01))
      let nan = 0
      for (let i = 0; i < n; i++) if (!Number.isFinite(L.x[i]) || !Number.isFinite(L.y[i]) || !Number.isFinite(L.z[i])) nan++
      const win = window as unknown as Win
      win.__HUB_GRAPH_METRICS__ = Object.freeze(metrics)
      win.__FACTS_GRAPH_STATE__ = Object.freeze({
        renderer: 'webgl-3d' as const, settled: settledOnce, nodes: n, edges: graph.edges.length, layout_ticks: L.ticks, layout_alpha: Math.round(L.alpha * 1e4) / 1e4,
        nan_positions: nan, camera: { yaw: Math.round(c.yaw * 1000) / 1000, pitch: Math.round(c.pitch * 1000) / 1000, dist: Math.round(c.dist) }, fit_distance: Math.round(fit.current.dist),
        lit_pixel_ratio: lit.current, visible_labels: metrics.visible_labels, top_hubs_labelled: metrics.top_hubs_labelled, label_overlap_ratio: metrics.label_overlap_ratio,
        theme: dark ? 'dark' as const : 'light' as const, reduced: still, selected: p.selected,
        hovered: hover.current, drift: Math.round(amp * 100) / 100, probe,
        xr: { gloss: GLOSSY_SPHERES, lens: lensDrawn, tags: p.xr.tags.filter((x) => screen.has(x.node)).length,
          pulses: p.xr.pulses.filter((x) => screen.has(x.from) && screen.has(x.to)).length, arcs: p.xr.arcs.filter((x) => screen.has(x.node)).length,
          orbs: p.xr.orbs.filter((x) => x.nodes.some((id) => screen.has(id))).length, bubbles, orreries, orreries_lit: orreriesLit, cursor: !!(p.cursor && cur) },
      })
      // Keep the latest positions, so a filtered graph starts where this one was.
      if (moving || !positions.current.size) { const kept = new Map<string, Vec3>(); graph.nodes.forEach((nd, i) => kept.set(nd.id, [L.x[i], L.y[i], L.z[i]])); positions.current = kept }
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [graph, index, nbrs, sizes, edgeById, clusters])

  const local = (e: { clientX: number; clientY: number }) => { const r = glCanvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }
  const pick = (x: number, y: number) => {
    const L = layout.current
    if (!L) return null
    const { w, h } = size()
    // Where the last frame drew each node (drifted), else the layout's own place.
    const P = drawn.current && drawn.current.x.length === graph.nodes.length ? drawn.current : L
    const pos = new Float64Array(graph.nodes.length * 3)
    for (let i = 0; i < graph.nodes.length; i++) { pos[i * 3] = P.x[i]; pos[i * 3 + 1] = P.y[i]; pos[i * 3 + 2] = P.z[i] }
    const i = pickRay(screenRay(cam.current, w, h, x, y), pos, radii, h, 7)
    return i >= 0 ? graph.nodes[i].id : null
  }
  const touchInput = () => { lastInput.current = performance.now(); dirty.current = true }

  return (
    <div className="lkg-stage lkg-stage-3d holo" ref={wrap} data-renderer="webgl-3d">
      <canvas ref={glCanvas} className="lkg-canvas lkg-gl" tabIndex={0} role="img"
        aria-label={`Living knowledge graph in 3D: ${graph.nodes.length} nodes and ${graph.edges.length} edges. Drag to orbit, shift-drag to pan, scroll or press + and - to zoom, 0 to fit, arrows to turn; pick nodes from the list after the graph.`}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          const p = local(e)
          glCanvas.current!.setPointerCapture?.(e.pointerId)
          pinch.current.set(e.pointerId, p)
          drag.current = { x: p.x, y: p.y, moved: false, pan: e.button === 2 || e.shiftKey, id: pick(p.x, p.y), t: performance.now() }
          vel.current = { yaw: 0, pitch: 0 }
          touchInput()
        }}
        onPointerMove={(e) => {
          const p = local(e), d = drag.current
          if (pinch.current.has(e.pointerId) && pinch.current.size === 2) {
            const [a, b] = [...pinch.current.values()]
            const before = Math.hypot(a.x - b.x, a.y - b.y)
            pinch.current.set(e.pointerId, p)
            const [a2, b2] = [...pinch.current.values()]
            const after = Math.hypot(a2.x - b2.x, a2.y - b2.y)
            if (before > 4 && after > 4) cam.current.dist = Math.min(fit.current.dist * 4, Math.max(fit.current.dist * 0.06, cam.current.dist * (before / after)))
            if (d) d.moved = true
            own.current = true; touchInput(); return
          }
          if (pinch.current.has(e.pointerId)) pinch.current.set(e.pointerId, p)
          if (!d) {
            const id = pick(p.x, p.y)
            if (id !== hover.current) { hover.current = id; dirty.current = true; glCanvas.current!.style.cursor = id ? 'pointer' : 'grab'; props.onHover?.(id) }
            setTip(id ? { id, x: p.x, y: p.y } : null)
            return
          }
          const dx = p.x - d.x, dy = p.y - d.y
          if (!d.moved && Math.abs(dx) + Math.abs(dy) > 3) d.moved = true
          if (!d.moved) return
          const c = cam.current
          if (d.pan) {
            const k = c.dist * 0.0012, cy = Math.cos(c.yaw), sy = Math.sin(c.yaw)
            c.tx -= cy * dx * k; c.tz += sy * dx * k; c.ty += dy * k
          } else {
            c.yaw -= dx * 0.005; c.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, c.pitch + dy * 0.005))
            const ms = Math.max(8, performance.now() - d.t)
            vel.current = { yaw: (-dx * 0.005) / ms, pitch: (dy * 0.005) / ms }
          }
          d.x = p.x; d.y = p.y; d.t = performance.now()
          goal.current = null; own.current = true; setTip(null); touchInput()
        }}
        onPointerLeave={() => { if (hover.current) { hover.current = null; dirty.current = true; props.onHover?.(null) } setTip(null) }}
        onPointerUp={(e) => {
          const d = drag.current
          pinch.current.delete(e.pointerId)
          if (pinch.current.size) return
          drag.current = null
          glCanvas.current!.releasePointerCapture?.(e.pointerId)
          // A drag released after a pause does not fling.
          if (d && performance.now() - d.t > 80) vel.current = { yaw: 0, pitch: 0 }
          if (d && !d.moved) { const sel = live.current.selected; props.onSelect(d.id ? (d.id === sel ? null : d.id) : null); if (d.id && d.id !== sel) flyTo(d.id, false) }
          touchInput()
        }}
        onPointerCancel={(e) => { pinch.current.delete(e.pointerId); drag.current = null }}
        onDoubleClick={(e) => { const p = local(e), id = pick(p.x, p.y); if (id) { props.onSelect(id); flyTo(id, true) } }}
        onKeyDown={(e) => {
          const c = cam.current
          if (e.key === '+' || e.key === '=') zoomBy(0.8)
          else if (e.key === '-' || e.key === '_') zoomBy(1.25)
          else if (e.key === '0') { own.current = false; refit(false) }
          else if (e.key === 'ArrowLeft') c.yaw += 0.12
          else if (e.key === 'ArrowRight') c.yaw -= 0.12
          else if (e.key === 'ArrowUp') c.pitch = Math.min(PITCH_MAX, c.pitch + 0.1)
          else if (e.key === 'ArrowDown') c.pitch = Math.max(-PITCH_MAX, c.pitch - 0.1)
          else if (e.key === 'Escape') props.onSelect(null)
          else return
          if (e.key !== 'Escape') own.current = true
          e.preventDefault(); touchInput()
        }} />
      <canvas ref={overlay} className="lkg-gl-labels" aria-hidden="true" />
      {tip && (
        <div className="lkg-tip" role="tooltip" style={{ left: Math.min(tip.x + 14, Math.max(8, size().w - 300)), top: tip.y + 14 }}>{renderTip(tip.id)}</div>
      )}
    </div>
  )
}
