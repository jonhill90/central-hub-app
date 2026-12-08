// Spec 0054: the same fact-graph interactions as GraphOverlays.tsx, painted on a Canvas 2D context, for the living
// graph on /facts: verb tags (1436), the lens streak of the neighbour spotlight (1437), agent orbs gliding along the
// nodes they touched (1438), link pulses (759), contradiction arcs (1046), and the hologram's pedestal rings, glossy
// spheres and hub orrery rings (#3, #45 / #47, #4). Each painter draws one frame at time `t` (ms); with `still` true it
// draws the frame a person would see with motion reduced (no travel, no pulse), so nothing is hidden by stillness.
// Colours come in from the caller (the theme's tokens); nothing here reads the page.
import type { ContradictionArc, LinkPulse, OrbPath, VerbTag } from '@/lib/hub-activity-stream'
import { agentMark } from '@/lib/hub-activity-stream'

export interface Pt { x: number; y: number; r: number }
export interface Tones { bg: string; surface: string; text: string; muted: string; danger: string; orb: string; verb: (verb: string) => string; dark: boolean }
const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2)

/** World -> screen for a view { x, y, k }. */
export const toScreen = (p: { x: number; y: number }, v: { x: number; y: number; k: number }) => ({ x: p.x * v.k + v.x, y: p.y * v.k + v.y })

/** 1436: in screen pixels, a ring pulse (r = 6 + u*9, alpha 1 - u) and an AGENT / VERB pill above each tagged node. */
export function paintVerbTags(ctx: CanvasRenderingContext2D, tags: readonly VerbTag[], at: (id: string) => Pt | null, tone: Tones, t: number, still: boolean, w: number) {
  ctx.save()
  ctx.font = '600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace'
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
  tags.forEach((tag, i) => {
    const p = at(tag.node)
    if (!p) return
    const c = tone.verb(tag.verb)
    const u = still ? 0.35 : ((t + i * 410) % 2400) / 2400
    ctx.strokeStyle = c; ctx.lineWidth = 1.6
    ctx.globalAlpha = still ? 0.8 : 1 - u
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 6 + u * 9, 0, Math.PI * 2); ctx.stroke()
    ctx.globalAlpha = 1
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 3, 0, Math.PI * 2); ctx.stroke()
    const text = `${tag.agent.length > 18 ? `${tag.agent.slice(0, 17)}…` : tag.agent} / ${tag.verb.toUpperCase()}`
    const tw = ctx.measureText(text).width + 14
    const x = Math.min(w - tw - 4, p.x + p.r + 8), y = p.y - p.r - 20
    ctx.fillStyle = tone.surface; ctx.strokeStyle = c; ctx.lineWidth = 1.2
    ctx.beginPath(); ctx.roundRect?.(x, y, tw, 18, 9); ctx.fill(); ctx.stroke()
    ctx.fillStyle = c; ctx.fillText(text, x + 7, y + 9.5)
  })
  ctx.restore()
}

/** 1437: a one-pixel lens streak through the focus, brightest at the node, fading to the stage's edges. */
export function paintLensStreak(ctx: CanvasRenderingContext2D, p: { x: number; y: number }, w: number, color: string) {
  const g = ctx.createLinearGradient(0, 0, w, 0)
  const at = Math.max(0, Math.min(1, p.x / Math.max(1, w)))
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(at, color); g.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.save(); ctx.globalAlpha = 0.7; ctx.fillStyle = g; ctx.fillRect(0, p.y - 0.75, w, 1.5); ctx.restore()
}

/** 759: dots flowing from one node to the next along each pulse, in the verb's colour. */
export function paintLinkPulses(ctx: CanvasRenderingContext2D, pulses: readonly LinkPulse[], at: (id: string) => Pt | null, tone: Tones, t: number, still: boolean) {
  ctx.save()
  pulses.forEach((p, i) => {
    const a = at(p.from), b = at(p.to)
    if (!a || !b) return
    const c = tone.verb(p.verb)
    ctx.strokeStyle = c; ctx.globalAlpha = 0.55; ctx.lineWidth = 2; ctx.setLineDash([6, 6]); ctx.lineDashOffset = still ? 0 : -(t / 40) % 12
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
    ctx.setLineDash([]); ctx.globalAlpha = 1
    if (still) return
    const u = ((t + i * 300) % 1600) / 1600
    ctx.fillStyle = c
    ctx.beginPath(); ctx.arc(a.x + (b.x - a.x) * u, a.y + (b.y - a.y) * u, 3, 0, Math.PI * 2); ctx.fill()
  })
  ctx.restore()
}

/** 1438: each agent an orb gliding node to node along its route (2.4 s a hop, arcing up), with its mark and a chip
 *  with its verb; still, it rests on its newest node. */
export function paintAgentOrbs(ctx: CanvasRenderingContext2D, paths: readonly OrbPath[], at: (id: string) => Pt | null, tone: Tones, t: number, still: boolean) {
  ctx.save()
  paths.forEach((p, i) => {
    const pts = p.nodes.map(at).filter((x): x is Pt => !!x)
    if (!pts.length) return
    let x = pts[pts.length - 1].x, y = pts[pts.length - 1].y - pts[pts.length - 1].r - 10
    if (!still && pts.length > 1) {
      const hop = 2400, n = pts.length - 1, k = Math.floor((t + i * 700) / hop) % n, u = ease(Math.min(1, (((t + i * 700) % hop) / hop) * 1.5))
      const A = pts[k], B = pts[k + 1]
      x = A.x + (B.x - A.x) * u; y = A.y + (B.y - A.y) * u - Math.sin(u * Math.PI) * 18 - 10
    }
    if (pts.length > 1) {
      ctx.strokeStyle = tone.orb; ctx.globalAlpha = 0.45; ctx.lineWidth = 1.2; ctx.setLineDash([3, 4])
      ctx.beginPath(); pts.forEach((q, j) => (j ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1
    }
    for (const [m, a] of [[2.4, 0.08], [1.7, 0.16]] as const) { ctx.globalAlpha = a; ctx.fillStyle = tone.orb; ctx.beginPath(); ctx.arc(x, y, 7 * m, 0, Math.PI * 2); ctx.fill() }
    ctx.globalAlpha = 1
    const g = ctx.createRadialGradient(x - 2.5, y - 2.5, 1, x, y, 7)
    g.addColorStop(0, tone.dark ? 'white' : tone.surface); g.addColorStop(0.35, tone.orb); g.addColorStop(1, tone.orb)
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill()
    ctx.fillStyle = tone.bg; ctx.font = '700 7px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText(agentMark(p.agent), x, y + 0.5)
    ctx.font = '600 10px ui-monospace, monospace'; ctx.textAlign = 'left'
    const chip = `${p.verb}`, cw = ctx.measureText(chip).width + 10
    ctx.fillStyle = tone.surface; ctx.strokeStyle = tone.orb; ctx.lineWidth = 1
    ctx.beginPath(); ctx.roundRect?.(x + 10, y - 7, cw, 14, 7); ctx.fill(); ctx.stroke()
    ctx.fillStyle = tone.text; ctx.fillText(chip, x + 15, y + 0.5)
  })
  ctx.restore()
}

/** 1046: a red dashed arc over each contradicted node and its tag. Spec 0073 (XR-H12): the tag is the beat sheet's CONTRA
 *  pill (a filled red pill with the count of values that disagree). */
export function paintContradictions(ctx: CanvasRenderingContext2D, arcs: readonly ContradictionArc[], at: (id: string) => Pt | null, tone: Tones) {
  ctx.save()
  ctx.strokeStyle = tone.danger; ctx.fillStyle = tone.danger; ctx.lineWidth = 1.8; ctx.setLineDash([5, 4])
  ctx.font = '600 10px ui-monospace, monospace'; ctx.textBaseline = 'middle'
  for (const c of arcs) {
    const p = at(c.node)
    if (!p) continue
    const r = p.r + 12
    ctx.beginPath(); ctx.arc(p.x, p.y, r, Math.PI, Math.PI * 2); ctx.stroke()
    const text = `CONTRA · ${c.values}`, w = ctx.measureText(text).width + 10, x = p.x + r + 4
    ctx.save(); ctx.setLineDash([]); ctx.beginPath(); ctx.roundRect(x, p.y - 8, w, 16, 8); ctx.fill(); ctx.restore()
    ctx.save(); ctx.fillStyle = tone.surface; ctx.fillText(text, x + 5, p.y); ctx.restore()
  }
  ctx.restore()
}

/** #3: the hologram pedestal under the graph, in screen pixels: three thin projection rings at the graph's foot, their
 *  dashes turning slowly (still: not turning). Thin strokes only: no wash, no fog. */
export function paintPedestal(ctx: CanvasRenderingContext2D, box: { minX: number; maxX: number; maxY: number }, color: string, t: number, still: boolean, h: number, lit: number | null = null) {
  ctx.save()
  ctx.strokeStyle = color
  pedestalRings(box, h).forEach((r, i) => {
    // Spec 0062 (XR-M03): the ring a person brushes (its stat hovered, or the ring itself) is drawn bright and solid.
    ctx.globalAlpha = lit === i ? 0.85 : lit === null ? [0.22, 0.16, 0.12][i] : 0.08
    ctx.lineWidth = lit === i ? 2 : 1
    ctx.setLineDash(i === 0 || lit === i ? [] : [4, 6]); ctx.lineDashOffset = still ? 0 : (i % 2 ? 1 : -1) * (t / 90)
    ctx.beginPath(); ctx.ellipse(r.cx, r.cy, r.rx, r.ry, 0, 0, Math.PI * 2); ctx.stroke()
  })
  ctx.setLineDash([]); ctx.restore()
}

/** The pedestal's three rings, outer first, in stage pixels (spec 0062: so a pointer can find the one it is on). */
export function pedestalRings(box: { minX: number; maxX: number; maxY: number }, h: number): { cx: number; cy: number; rx: number; ry: number }[] {
  const cx = (box.minX + box.maxX) / 2
  const rx = Math.max(60, (box.maxX - box.minX) * 0.42)
  const cy = Math.min(h - 14, box.maxY + 10)
  return [1, 0.78, 0.56].map((s, i) => ({ cx, cy: cy - i * 5, rx: rx * s, ry: rx * s * 0.11 }))
}

/** The ring the point (x, y) lies on, within `tol` pixels of its line, innermost first; else null. */
export function pedestalRingAt(rings: readonly { cx: number; cy: number; rx: number; ry: number }[], x: number, y: number, tol = 5): number | null {
  for (let i = rings.length - 1; i >= 0; i--) {
    const r = rings[i]
    const d = Math.hypot((x - r.cx) / r.rx, (y - r.cy) / Math.max(r.ry, 1))
    // The distance from the line, roughly in pixels: how far d is from 1, scaled by the radius along that way.
    const scale = Math.hypot((x - r.cx) / Math.max(d, 1e-6), (y - r.cy) / Math.max(d, 1e-6))
    if (Math.abs(d - 1) * scale <= tol) return i
  }
  return null
}

/** Spec 0062 (XR-LIVING-BRAIN): comets along the edges an agent's events name: a bright head with a tapering tail
 *  travelling from one end to the other along the edge's curve (`curve(u)` gives the point at u in stage pixels). Still,
 *  each comet is drawn once where its phase puts it and does not move. */
export function paintComets(ctx: CanvasRenderingContext2D, comets: readonly { edgeId: string; verb: string; phase: number; curve: (u: number) => { x: number; y: number } | null }[], tone: Tones, t: number, still: boolean) {
  ctx.save()
  ctx.lineCap = 'round'
  for (const c of comets) {
    const head = still ? 0.35 + c.phase * 0.4 : (t / 2200 + c.phase) % 1
    const col = tone.verb(c.verb)
    const TAIL = 0.22, STEPS = 10
    let prev = c.curve(Math.max(0, head - TAIL))
    if (!prev) continue
    for (let k = 1; k <= STEPS; k++) {
      const u = Math.max(0, head - TAIL + (TAIL * k) / STEPS), p = c.curve(u)
      if (!p) break
      ctx.strokeStyle = col; ctx.globalAlpha = (k / STEPS) * 0.8; ctx.lineWidth = 0.6 + (k / STEPS) * 2.6
      ctx.beginPath(); ctx.moveTo(prev.x, prev.y); ctx.lineTo(p.x, p.y); ctx.stroke()
      prev = p
    }
    const p = c.curve(head)
    if (!p) continue
    ctx.globalAlpha = 0.25; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.fill()
    ctx.globalAlpha = 1; ctx.fillStyle = tone.dark ? tone.text : col; ctx.beginPath(); ctx.arc(p.x, p.y, 2.8, 0, Math.PI * 2); ctx.fill()
  }
  ctx.restore()
}

/** #45 / #47: a glossy sphere: the flat disc already drawn, then a crisp specular highlight up-left and a darker rim
 *  below, so the node reads as a lit ball without blur. */
export function paintGloss(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, dark: boolean) {
  const hi = ctx.createRadialGradient(x - r * 0.38, y - r * 0.42, 0, x - r * 0.38, y - r * 0.42, r * 0.85)
  hi.addColorStop(0, dark ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.7)'); hi.addColorStop(1, 'rgba(255,255,255,0)')
  ctx.fillStyle = hi; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
  const lo = ctx.createRadialGradient(x, y, r * 0.55, x, y, r)
  lo.addColorStop(0, 'rgba(0,0,0,0)'); lo.addColorStop(1, dark ? 'rgba(0,0,0,0.32)' : 'rgba(0,0,0,0.16)')
  ctx.fillStyle = lo; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
}

/** #4: an orrery ring round a hub, a small moon on it at the hub's own phase (still: at rest). Spec 0072 (XR-H04): `lit`
 *  (an agent event in the hub's cluster) draws it brighter, its moon turning three times as fast. */
export function paintOrrery(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, phase: number, t: number, still: boolean, lw: number, lit = false) {
  const a = phase * Math.PI * 2 + (still ? 0 : (t / 9000) * (lit ? 3 : 1))
  ctx.save(); ctx.strokeStyle = color; ctx.globalAlpha = lit ? 0.75 : 0.35; ctx.lineWidth = lit ? lw * 1.6 : lw
  ctx.beginPath(); ctx.ellipse(x, y, r, r * 0.34, -0.35, 0, Math.PI * 2); ctx.stroke()
  ctx.globalAlpha = 0.9; ctx.fillStyle = color
  const mx = x + Math.cos(a) * r * Math.cos(-0.35) - Math.sin(a) * r * 0.34 * Math.sin(-0.35)
  const my = y + Math.cos(a) * r * Math.sin(-0.35) + Math.sin(a) * r * 0.34 * Math.cos(-0.35)
  ctx.beginPath(); ctx.arc(mx, my, lw * 2.2, 0, Math.PI * 2); ctx.fill()
  ctx.restore()
}

/** Spec 0072 (XR-H04): a hub's cluster as one bubble round its members, a faint fill and rim in its kind's colour;
 *  `lit` (an agent event in the cluster) draws it stronger. */
export function paintClusterBubble(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, lit: boolean, dark: boolean) {
  ctx.save()
  const g = ctx.createRadialGradient(x, y, r * 0.2, x, y, r)
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, color)
  ctx.globalAlpha = (lit ? 0.22 : 0.08) * (dark ? 1 : 0.8)
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill()
  ctx.globalAlpha = lit ? 0.6 : 0.2; ctx.strokeStyle = color; ctx.lineWidth = lit ? 1.4 : 1
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke()
  ctx.restore()
}

/** Spec 0072 (XR-H12, 731): the agent's cursor on the stage: a pointer at the node it last acted on, with its mark,
 *  its name and its verb. Still, it rests there; else it bobs a little toward the node. */
export function paintAgentCursor(ctx: CanvasRenderingContext2D, p: Pt, agent: string, verb: string, tone: Tones, t: number, still: boolean, w: number) {
  const bob = still ? 0 : Math.sin(t / 520) * 2.5
  const x = p.x + p.r * 0.7 + bob, y = p.y + p.r * 0.7 + bob
  const c = tone.verb(verb)
  ctx.save()
  ctx.fillStyle = c; ctx.strokeStyle = tone.surface; ctx.lineWidth = 1.5
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 4, y + 14); ctx.lineTo(x + 7, y + 9); ctx.lineTo(x + 13, y + 8); ctx.closePath(); ctx.fill(); ctx.stroke()
  ctx.font = '600 10px ui-monospace, monospace'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
  const text = `${agentMark(agent)} ${agent.length > 16 ? `${agent.slice(0, 15)}…` : agent} · ${verb}`
  const tw = ctx.measureText(text).width + 12
  const bx = Math.min(w - tw - 4, x + 12), by = y + 12
  ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect?.(bx, by, tw, 16, 8); ctx.fill()
  ctx.fillStyle = tone.dark ? tone.bg : tone.surface; ctx.fillText(text, bx + 6, by + 8.5)
  ctx.restore()
}
