// Spec 0055 (DICT-ENGINE, DICT-BOOKMARK-WORDS): the animated pictures of the visual dictionary, all Canvas 2D.
//
// - Sixteen parameterized families (graph topology to probability wave) draw every card that is not an X-research
//   word; an entry's seed (its key, term and category) fixes its layout, hues, counts and speed, so no two cards are
//   alike and the same card always looks the same.
// - Words 1436 to 1453 (the X-research bookmark words) each have a routine of their own, redrawn here from the owner's
//   words page for them: verb tag, neighbour spotlight, agent orb, proof trail, evidence-grade cells, ray hub, hologram
//   pedestal, night-shift grid, terminal agent tree, verified stamp, search fan, verdict sorter, one scene per agent,
//   swarm plume, default if no reply, stat sheet, escalation bar and entropy trace.
// - createVisualScheduler() runs them: one IntersectionObserver for every canvas, one requestAnimationFrame loop that
//   paints only the canvases on screen and stops when none is, a device pixel ratio of at most 2, and under reduced
//   motion (the media query, or html[data-motion="reduced"] from /profile) one still frame at t = 0.5 and no loop.
//
// Every routine draws in a 280 x 112 box with text of at least 11px (text() refuses smaller) and is a pure function of
// the time: t counts cycles of the routine's period. Colours are the theme's tokens, read by readTone(); nothing here
// fetches or stores anything. No dependency: Canvas 2D only.

export const VW = 280
export const VH = 112
export const MIN_FONT_PX = 11
export const MAX_DPR = 2
/** The time, in cycles, of the frame drawn under reduced motion and before a canvas first comes on screen. */
export const STILL_T = 0.5

export const FAMILIES = [
  'graph_topology', 'agent_orchestration', 'pipeline_flow', 'memory_retrieval', 'evaluation_metric', 'security_boundary',
  'network_packet', 'ui_layout', 'spatial_geometry', 'data_structure', 'state_machine', 'protocol_handshake',
  'benchmark_radar', 'ontology_hierarchy', 'consensus_vote', 'probability_wave',
] as const
export type FamilyId = (typeof FAMILIES)[number]
export type VisualFamily = FamilyId | 'x_research_motion'
export const VISUAL_FAMILIES: readonly VisualFamily[] = [...FAMILIES, 'x_research_motion']
export const FAMILY_LABELS: Record<VisualFamily, string> = {
  graph_topology: 'Graph topology', agent_orchestration: 'Agent orchestration', pipeline_flow: 'Pipeline flow',
  memory_retrieval: 'Memory retrieval', evaluation_metric: 'Evaluation metric', security_boundary: 'Security boundary',
  network_packet: 'Network packet', ui_layout: 'UI layout', spatial_geometry: 'Spatial geometry', data_structure: 'Data structure',
  state_machine: 'State machine', protocol_handshake: 'Protocol handshake', benchmark_radar: 'Benchmark radar',
  ontology_hierarchy: 'Ontology hierarchy', consensus_vote: 'Consensus vote', probability_wave: 'Probability wave',
  x_research_motion: 'X-research motion',
}

const isFamily = (s: string): s is VisualFamily => (VISUAL_FAMILIES as readonly string[]).includes(s)
/** A data file's family name as a VisualFamily; an unknown name (none ships: spec 0055's test) draws as a graph. */
export const familyOf = (s: string): VisualFamily => (isFamily(s) ? s : 'graph_topology')

/** FNV-1a over an entry's key, term and category: the seed of its picture. */
export function seedOf(key: string, term: string, category: string): number {
  let h = 0x811c9dc5
  for (const ch of `${key}\u0001${term}\u0001${category}`) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}

// ---------- colours ----------
export interface Tone { bg: string; surface: string; raised: string; text: string; muted: string; border: string; accent: string; info: string; warn: string; danger: string; c1: string; c2: string; c3: string; purple: string; dark: boolean }
/** The dark slate theme's tokens (tokens.css): the server's and the tests' tone, and the browser's before it reads its own. */
export const DEFAULT_TONE: Tone = {
  bg: 'rgb(17,23,26)', surface: 'rgb(26,34,39)', raised: 'rgb(35,45,51)', text: 'rgb(226,232,236)', muted: 'rgb(154,171,178)', border: 'rgb(60,74,82)', accent: 'rgb(109,179,58)',
  info: 'rgb(143,188,240)', warn: 'rgb(251,191,36)', danger: 'rgb(244,151,142)', c1: 'rgb(57,135,229)', c2: 'rgb(217,89,38)', c3: 'rgb(25,158,112)', purple: 'rgb(142,117,178)', dark: true,
}
const TOKEN: Record<Exclude<keyof Tone, 'dark'>, string> = {
  bg: '--bg', surface: '--surface', raised: '--raised', text: '--text', muted: '--muted', border: '--border', accent: '--accent',
  info: '--info', warn: '--warn', danger: '--danger', c1: '--cat-1', c2: '--cat-2', c3: '--cat-3', purple: '--brand-gemini',
}
/** The page's own tokens, read once per theme (the scheduler rereads them when html's theme attributes change). */
export function readTone(el: Element): Tone {
  const cs = getComputedStyle(el)
  const t = { ...DEFAULT_TONE }
  for (const [k, v] of Object.entries(TOKEN) as [Exclude<keyof Tone, 'dark'>, string][]) { const s = cs.getPropertyValue(v).trim(); if (s) t[k] = s }
  const [r, g, b] = toRgb(t.bg)
  t.dark = (r + g + b) / 3 < 128
  return t
}
const RGB = new Map<string, [number, number, number]>()
/** A colour token (#hex or rgb()) as its red, green and blue. */
export function toRgb(c: string): [number, number, number] {
  const hit = RGB.get(c)
  if (hit) return hit
  let v: [number, number, number] = [128, 128, 128]
  const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim())
  if (h) { const s = h[1].length === 3 ? h[1].split('').map((x) => x + x).join('') : h[1]; v = [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) as [number, number, number] }
  else { const m = c.match(/[\d.]+/g); if (m && m.length >= 3) v = [Number(m[0]), Number(m[1]), Number(m[2])] }
  RGB.set(c, v)
  return v
}
/** A colour with alpha `a`. */
export const al = (c: string, a = 1) => { const [r, g, b] = toRgb(c); return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a))})` }

// ---------- drawing kit ----------
type G = CanvasRenderingContext2D
const TAU = Math.PI * 2
const fract = (x: number) => x - Math.floor(x)
const ease = (u: number) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2)
const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
const hash = (i: number) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
// The scale the current routine draws at (1 for the families; 280/220 for the bookmark words, drawn on their own
// page's 220 x 80 box): text() undoes it so its pixels are real ones.
let unit = 1

/** Text at `size` px, never under MIN_FONT_PX, in real pixels whatever the routine's scale. */
function text(g: G, s: string, x: number, y: number, color: string, size = MIN_FONT_PX, weight = 600, align: CanvasTextAlign = 'left') {
  g.save()
  g.translate(x, y)
  if (unit !== 1) g.scale(1 / unit, 1 / unit)
  g.font = `${weight} ${Math.max(MIN_FONT_PX, size * unit)}px ${MONO}`
  g.textAlign = align; g.textBaseline = 'alphabetic'; g.fillStyle = color
  g.fillText(s, 0, 0)
  g.restore()
}
/** `s` cut with an ellipsis to fit `maxW` in text()'s font. */
function fit(g: G, s: string, maxW: number, size = MIN_FONT_PX): string {
  if (measure(g, s, size) <= maxW) return s
  let t = s
  while (t.length > 1 && measure(g, `${t}…`, size) > maxW) t = t.slice(0, -1)
  return `${t.trimEnd()}…`
}
/** The width `s` takes in text()'s font, in the routine's own units. */
function measure(g: G, s: string, size = MIN_FONT_PX): number {
  g.save(); g.font = `600 ${Math.max(MIN_FONT_PX, size * unit)}px ${MONO}`
  const w = g.measureText(s).width
  g.restore()
  return (Number.isFinite(w) && w > 0 ? w : s.length * 6.6) / unit
}
function rrPath(g: G, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath()
  if (typeof g.roundRect === 'function') { g.roundRect(x, y, w, h, r); return }
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath()
}
function rr(g: G, x: number, y: number, w: number, h: number, r: number, fill?: string | null, stroke?: string | null, lw = 1) {
  rrPath(g, x, y, w, h, r)
  if (fill) { g.fillStyle = fill; g.fill() }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw; g.stroke() }
}
const rect = (g: G, x: number, y: number, w: number, h: number, c: string) => { g.fillStyle = c; g.fillRect(x, y, w, h) }
const dot = (g: G, x: number, y: number, r: number, c: string) => { g.beginPath(); g.arc(x, y, Math.max(0.1, r), 0, TAU); g.fillStyle = c; g.fill() }
const ring = (g: G, x: number, y: number, r: number, c: string, w = 1) => { g.beginPath(); g.arc(x, y, Math.max(0.1, r), 0, TAU); g.strokeStyle = c; g.lineWidth = w; g.stroke() }
function line(g: G, pts: readonly (readonly [number, number])[], c: string, w = 1.5) {
  g.strokeStyle = c; g.lineWidth = w; g.beginPath()
  pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)))
  g.stroke()
}
function arrow(g: G, x1: number, y1: number, x2: number, y2: number, c: string, w = 1.4) {
  line(g, [[x1, y1], [x2, y2]], c, w)
  const a = Math.atan2(y2 - y1, x2 - x1)
  g.fillStyle = c; g.beginPath(); g.moveTo(x2, y2)
  g.lineTo(x2 - 7 * Math.cos(a - 0.45), y2 - 7 * Math.sin(a - 0.45)); g.lineTo(x2 - 7 * Math.cos(a + 0.45), y2 - 7 * Math.sin(a + 0.45)); g.fill()
}
const halo = (g: G, c: string, blur: number, fn: () => void) => { g.shadowColor = c; g.shadowBlur = blur; fn(); g.shadowBlur = 0 }
/** A label chip; returns its width. */
function chip(g: G, s: string, x: number, y: number, c: string, C: Tone, size = MIN_FONT_PX) {
  const w = measure(g, s, size) + 12 / unit, h = (size + 6) / unit
  rr(g, x, y, w, h, h / 2, al(C.bg, 0.92), c, 1)
  text(g, s, x + 6 / unit, y + h - 5 / unit, c, size)
  return w
}
const yes = (g: G, x: number, y: number, c: string, s = 4) => line(g, [[x - s, y], [x - s / 3, y + s * 0.8], [x + s, y - s * 0.8]], c, 1.8)
const cross = (g: G, x: number, y: number, c: string, s = 3.5) => { line(g, [[x - s, y - s], [x + s, y + s]], c, 1.8); line(g, [[x + s, y - s], [x - s, y + s]], c, 1.8) }
function noise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, s = (u: number) => u * u * (3 - 2 * u)
  const h = (a: number, b: number) => hash(a * 57 + b * 131)
  const a = h(xi, yi), b = h(xi + 1, yi), c = h(xi, yi + 1), d = h(xi + 1, yi + 1)
  return a + (b - a) * s(xf) + (c - a) * s(yf) + (a - b - c + d) * s(xf) * s(yf)
}
/** A seeded stream of numbers in [0, 1). */
function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

// ---------- an entry's picture ----------
export interface VisualSpec {
  family: VisualFamily | string; seed: number; term: string; category?: string; num?: number | null
  /** The entry's meaning and other names: a concept picture labels its parts with their words (spec 0060). */
  definition?: string; aka?: string
  /** The draw key of the owner's own routine for it, when the notebook draws it (spec 0060). */
  visual?: string
}
type Draw = (g: G, t: number, C: Tone) => void
/** `concept`: a family layout labelled from the entry; `bespoke`: the notebook's own routine (spec 0060); `pending`: a
 *  bespoke routine still loading. */
export type PainterKind = 'concept' | 'bespoke' | 'pending'
export interface Painter { family: VisualFamily; routine: string; periodMs: number; draw: Draw; kind: PainterKind }
interface Params {
  seed: number; r: () => number; hue: (C: Tone) => string; hue2: (C: Tone) => string; n: number; variant: number; speed: number
  word: string; term: string; labels: string[]; lab: (i: number) => string
}

const HUES: ((C: Tone) => string)[] = [(C) => C.accent, (C) => C.info, (C) => C.c1, (C) => C.c2, (C) => C.c3, (C) => C.warn, (C) => C.purple]
/** The first word of a term, at most 12 characters, for a chip on the picture. */
export function shortWord(term: string): string {
  const w = term.replace(/[()[\]"“”]/g, ' ').trim().split(/\s+/)[0] ?? ''
  return w.length > 12 ? `${w.slice(0, 11)}…` : w || '·'
}

// Words that say nothing about a term on their own, and the paper manifest's stock phrases.
const STOP = new Set(('a an the and or nor but if of to in on for with by from as at is are was were be been being this that these those it its '
  + 'their they them we our you your he she his her which who whom whose what when where why how than then so such not no into onto over under '
  + 'about across after before between through during without within while also can could may might must shall should will would do does did '
  + 'done has have had having there here more most less least very much many few each every any all some other another same own only just both '
  + 'either neither one two three first second new well via per etc vs further however therefore thus whereas whether rather often usually '
  + 'including include includes like using use used uses based paper word words names named name figure table page sentence context acronym '
  + 'method methods system systems approach work works recent instead because since once still even way ways thing things something make makes '
  + 'made making get gets going goes see shows show shown one\'s it\'s want wants need needs ask lets let different most matters').split(' '))
const STOCK = /^an? (?:method or system|word|acronym) the paper names only in a figure or table \(page \d+\), with no sentence about it; its context:\s*/i
const clipWord = (w: string) => (w.length > 14 ? `${w.slice(0, 13)}…` : w)
/** Up to `max` short labels for an entry's picture: its other names, then the words of its meaning nearest the term,
 *  leaving out stop words, citations, numbers and the term's own words. */
export function conceptLabels(term: string, definition = '', aka = '', max = 6): string[] {
  const own = new Set(term.toLowerCase().split(/[^a-z0-9+#]+/).filter(Boolean))
  const seen = new Set<string>(), out: string[] = []
  const push = (w: string) => {
    const k = w.toLowerCase()
    if (out.length >= max || k.length < 3 || STOP.has(k) || own.has(k) || own.has(k.replace(/s$/, '')) || seen.has(k) || /^\d/.test(k)) return
    seen.add(k); out.push(clipWord(w))
  }
  for (const a of aka.split(/[,;]/)) { const s = a.trim(); if (s && s.length <= 14 && !own.has(s.toLowerCase())) push(s) }
  const d = definition.replace(STOCK, '').replace(/\([^)]*(?:benchmark or evaluation protocol|released dataset|interactive environment)[^)]*\)/gi, ' ').replace(/\[[\d,\s–-]+\]/g, ' ')
  const toks = d.match(/[A-Za-z][A-Za-z0-9+#-]*[A-Za-z0-9+#]/g) ?? []
  const at = toks.findIndex((t) => own.has(t.toLowerCase()))
  const order = toks.map((t, i) => ({ t, k: at < 0 ? i : Math.abs(i - at) + (i < at ? 0.5 : 0) })).sort((a, b) => a.k - b.k)
  for (const { t } of order) push(t)
  return out
}
// The words a family falls back on when an entry's meaning gives too few.
const SPARE = ['input', 'step', 'check', 'output', 'result', 'state']
function params(spec: VisualSpec): Params {
  const r = rng(spec.seed)
  const h1 = Math.floor(r() * HUES.length), h2 = (h1 + 1 + Math.floor(r() * (HUES.length - 1))) % HUES.length
  const labels = conceptLabels(spec.term, spec.definition, spec.aka)
  const pool = [...labels, ...SPARE.filter((s) => !labels.includes(s))]
  return {
    seed: spec.seed, r, hue: HUES[h1], hue2: HUES[h2], n: Math.floor(r() * 1000), variant: Math.floor(r() * 3), speed: 0.85 + r() * 0.35,
    word: shortWord(spec.term), term: spec.term, labels, lab: (i: number) => pool[i % pool.length],
  }
}

// ---------- the sixteen families ----------
type Factory = (P: Params) => Draw

const graphTopology: Factory = (P) => {
  const n = 7 + (P.n % 4), cells = Array.from({ length: 12 }, (_, i) => i).sort(() => P.r() - 0.5)
  const N = Array.from({ length: n }, (_, i) => { const c = cells[i]; return [26 + (c % 4) * 74 + (P.r() - 0.5) * 30, 22 + Math.floor(c / 4) * 34 + (P.r() - 0.5) * 14] as [number, number] })
  const E: [number, number][] = []
  for (let i = 1; i < n; i++) { let best = 0, bd = Infinity; for (let j = 0; j < i; j++) { const d = Math.hypot(N[i][0] - N[j][0], N[i][1] - N[j][1]); if (d < bd) { bd = d; best = j } } E.push([best, i]) }
  for (let k = 0; k < 2; k++) { const a = Math.floor(P.r() * n), b = Math.floor(P.r() * n); if (a !== b) E.push([a, b]) }
  const pos = (i: number, t: number): [number, number] => [N[i][0] + Math.sin(t * TAU + i) * 2.2, N[i][1] + Math.cos(t * TAU * 0.8 + i * 2) * 2.2]
  return (g, t, C) => {
    const hue = P.hue(C), k = Math.floor(t * 3) % E.length, u = fract(t * 3), [a, b] = E[k]
    E.forEach(([x, y], i) => line(g, [pos(x, t), pos(y, t)], i === k ? al(hue, 0.95) : al(C.muted, 0.35), i === k ? 2 : 1))
    N.forEach((_, i) => { const p = pos(i, t); dot(g, p[0], p[1], i === 0 ? 7 : 4.5, al(i === b ? hue : C.muted, i === b ? 1 : 0.7)) })
    const pa = pos(a, t), pb = pos(b, t)
    halo(g, hue, 10, () => dot(g, pa[0] + (pb[0] - pa[0]) * ease(u), pa[1] + (pb[1] - pa[1]) * ease(u), 3.2, hue))
    ring(g, pb[0], pb[1], 6 + u * 10, al(hue, 1 - u), 1.4)
    for (let i = 1; i < Math.min(4, n); i++) { const p = pos(i, t), s = fit(g, P.lab(i - 1), 84); text(g, s, Math.min(VW - 4 - measure(g, s), p[0] + 7), p[1] < 20 ? p[1] + 16 : p[1] - 7, i === b ? hue : C.muted) }
    const p0 = pos(0, t), w0 = fit(g, P.term, 150)
    chip(g, w0, Math.min(VW - measure(g, w0) - 16, Math.max(2, p0[0] - 20)), p0[1] > 56 ? p0[1] - 30 : p0[1] + 10, hue, C)
  }
}

const agentOrchestration: Factory = (P) => {
  const m = 3 + (P.n % 3)
  const W = Array.from({ length: m }, (_, i) => [214 + (i % 2) * 34, 16 + i * (80 / Math.max(1, m - 1))] as [number, number])
  return (g, t, C) => {
    const hue = P.hue(C), j = Math.floor(t * m) % m, u = fract(t * m)
    rr(g, 12, 36, 104, 40, 8, al(hue, 0.18), hue, 1.4)
    text(g, fit(g, P.term, 92), 20, 52, C.text); text(g, fit(g, `→ ${P.lab(j)}`, 92), 20, 68, hue)
    W.forEach(([x, y], i) => {
      line(g, [[116, 56], [x - 13, y]], al(C.muted, 0.35), 1)
      const done = i < j || (i === j && u > 0.6), now = i === j
      dot(g, x, y, 12, al(now ? hue : C.surface, now ? 0.35 : 1)); ring(g, x, y, 12, now ? hue : al(C.muted, 0.6), now ? 1.8 : 1)
      if (done) yes(g, x, y, C.c3, 4); else text(g, `${i + 1}`, x, y + 4, C.text, 11, 600, 'center')
    })
    const [x, y] = W[j], v = u < 0.6 ? ease(u / 0.6) : 1 - ease((u - 0.6) / 0.4)
    halo(g, hue, 10, () => dot(g, 116 + (x - 13 - 116) * v, 56 + (y - 56) * v, 3.4, u < 0.6 ? hue : C.c3))
    text(g, `${j}/${m} done`, 12, 100, C.muted)
    text(g, fit(g, W.map((_, i) => P.lab(i)).join(' · '), 190), 12, 22, C.muted)
  }
}

const pipelineFlow: Factory = (P) => {
  const names = [0, 1, 2, 3].map((i) => P.lab(i))
  const items = 5 + (P.n % 3)
  return (g, t, C) => {
    const hue = P.hue(C), hue2 = P.hue2(C)
    chip(g, fit(g, P.term, 170), 8, 4, hue, C)
    const xs = names.map((_, i) => 10 + i * 68)
    const at = Array.from({ length: items }, (_, i) => 6 + fract(t + i / items) * 268)
    names.forEach((s, i) => {
      const x = xs[i], inside = at.some((p) => p >= x && p <= x + 56)
      rr(g, x, 42, 56, 34, 6, al(inside ? hue : C.surface, inside ? 0.28 : 1), inside ? hue : al(C.muted, 0.6), inside ? 1.6 : 1)
      text(g, fit(g, s, 54), x + 28, 63, C.text, 11, 600, 'center')
      if (i < names.length - 1) arrow(g, x + 57, 59, x + 67, 59, al(C.muted, 0.8), 1.2)
    })
    at.forEach((p, i) => rr(g, p - 4, 86 + (i % 2) * 8, 8, 6, 2, al(i % 2 ? hue2 : hue, 0.9)))
    text(g, `${Math.floor(t * items) % 1000} items`, 272, 18, C.muted, 11, 600, 'right')
  }
}

const memoryRetrieval: Factory = (P) => {
  const top = new Set<number>(); while (top.size < 3) top.add(Math.floor(P.r() * 18))
  const sim = Array.from({ length: 18 }, (_, i) => (top.has(i) ? 0.75 + P.r() * 0.24 : P.r() * 0.6))
  return (g, t, C) => {
    const hue = P.hue(C), sweep = fract(t) * 1.25
    chip(g, fit(g, P.term, 76), 6, 8, hue, C)
    text(g, fit(g, P.lab(0), 82), 8, 48, C.muted)
    rr(g, 8, 54, 64, 22, 5, al(hue, 0.2), hue)
    for (let j = 0; j < 4; j++) rect(g, 14 + j * 13, 63, 9, 4, al(hue, 0.4 + 0.15 * Math.sin(t * TAU + j)))
    for (let i = 0; i < 18; i++) {
      const x = 96 + (i % 6) * 30, y = 12 + Math.floor(i / 6) * 30, seen = (x - 96) / 180 < sweep, hit = seen && top.has(i)
      rr(g, x, y, 26, 24, 3, al(hit ? hue : C.surface, hit ? 0.35 : 1), hit ? hue : al(C.muted, 0.45))
      for (let l = 0; l < 3; l++) rect(g, x + 4, y + 5 + l * 5, l === 2 ? 10 : 18, 2, al(C.muted, seen ? 0.7 : 0.3))
      if (hit) { line(g, [[72, 65], [x, y + 12]], al(hue, 0.6), 1); rect(g, x + 2, y + 21, 22 * sim[i], 2, C.c3) }
    }
    const sx = 96 + Math.min(1, sweep) * 180
    if (sweep < 1) line(g, [[sx, 8], [sx, 104]], al(hue, 0.8), 1.5)
    text(g, fit(g, sweep >= 1 ? `found: ${P.lab(1)}` : `scanning ${P.lab(2)}`, 180), 272, 108, sweep >= 1 ? C.c3 : C.muted, 11, 600, 'right')
  }
}

const evaluationMetric: Factory = (P) => {
  const base = Array.from({ length: 7 }, () => 0.3 + P.r() * 0.6), target = 60 + Math.floor(P.r() * 38)
  return (g, t, C) => {
    const hue = P.hue(C), u = ease(clamp01(fract(t) * 1.6))
    text(g, fit(g, P.term, 96), 8, 18, C.text)
    text(g, `${(target * u).toFixed(1)}%`, 8, 44, hue, 22, 700)
    if (P.variant === 2) {
      const cx = 200, cy = 86, r = 54
      for (let i = 0; i <= 10; i++) { const a = Math.PI + (Math.PI * i) / 10; line(g, [[cx + Math.cos(a) * (r + 8), cy + Math.sin(a) * (r + 8)], [cx + Math.cos(a) * (r + (i % 5 ? 11 : 14)), cy + Math.sin(a) * (r + (i % 5 ? 11 : 14))]], al(C.muted, 0.6), 1) }
      text(g, '0', cx - r, cy + 16, C.muted, 11, 500, 'center'); text(g, '100', cx + r, cy + 16, C.muted, 11, 500, 'center')
      g.lineCap = 'round'; g.lineWidth = 10
      g.strokeStyle = al(C.muted, 0.25); g.beginPath(); g.arc(cx, cy, r, Math.PI, TAU); g.stroke()
      g.strokeStyle = hue; g.beginPath(); g.arc(cx, cy, r, Math.PI, Math.PI + Math.PI * (target / 100) * u); g.stroke(); g.lineCap = 'butt'
      const a = Math.PI + Math.PI * (target / 100) * u
      line(g, [[cx, cy], [cx + Math.cos(a) * (r - 14), cy + Math.sin(a) * (r - 14)]], C.text, 2); dot(g, cx, cy, 4, C.text)
    } else if (P.variant === 1) {
      const pts = base.map((v, i) => [110 + i * 26, 96 - (v * 0.6 + 0.4 * Math.sin(t * TAU + i * 0.8) * 0.3 + 0.1) * 80] as [number, number])
      for (let i = 0; i < 4; i++) line(g, [[104, 28 + i * 24], [272, 28 + i * 24]], al(C.muted, 0.15), 1)
      line(g, [[104, 100], [272, 100]], al(C.muted, 0.5), 1)
      const k = u * (pts.length - 1), m = Math.floor(k)
      pts.slice(0, m + 1).forEach(([x, y]) => dot(g, x, y, 2.6, al(hue, 0.7)))
      line(g, [...pts.slice(0, m + 1), m < pts.length - 1 ? [pts[m][0] + (pts[m + 1][0] - pts[m][0]) * (k - m), pts[m][1] + (pts[m + 1][1] - pts[m][1]) * (k - m)] as [number, number] : pts[m]], hue, 2)
      const e = m < pts.length - 1 ? [pts[m][0] + (pts[m + 1][0] - pts[m][0]) * (k - m), pts[m][1] + (pts[m + 1][1] - pts[m][1]) * (k - m)] : pts[m]
      halo(g, hue, 8, () => dot(g, e[0], e[1], 4, hue))
    } else {
      base.forEach((v, i) => { const h = 76 * v * clamp01(u * 1.4 - i * 0.06) * (0.92 + 0.08 * Math.sin(t * TAU * 2 + i)); rr(g, 110 + i * 23, 100 - h, 16, h, 3, al(i === 6 ? hue : C.muted, i === 6 ? 0.95 : 0.55)) })
      line(g, [[104, 100], [272, 100]], al(C.muted, 0.5), 1)
    }
    text(g, fit(g, P.lab(0), 92), 8, 70, C.muted); text(g, fit(g, P.lab(1), 92), 8, 98, C.muted); rect(g, 8, 78, 80, 4, al(C.muted, 0.3)); rect(g, 8, 78, 80 * (target / 100) * u, 4, hue)
  }
}

const securityBoundary: Factory = (P) => {
  const pk = Array.from({ length: 7 }, (_, i) => ({ y: 22 + P.r() * 70, ok: P.r() > 0.35, off: i / 7 }))
  return (g, t, C) => {
    const hue = P.hue(C)
    g.setLineDash([6, 5]); g.lineDashOffset = -t * 44; rr(g, 120, 12, 120, 90, 10, al(hue, 0.08), hue, 1.6); g.setLineDash([]); g.lineDashOffset = 0
    rr(g, 166, 46, 28, 22, 4, al(hue, 0.3), hue); g.strokeStyle = hue; g.lineWidth = 2; g.beginPath(); g.arc(180, 46, 8, Math.PI, TAU); g.stroke()
    let allowed = 0, denied = 0
    pk.forEach((p, i) => {
      const u = fract(t + p.off)
      if (p.ok) { const x = 8 + u * 260; if (u > 0.5) allowed++; dot(g, x, p.y, 3.4, al(C.c3, x > 236 ? 1 - (x - 236) / 32 : 1)) }
      else {
        const x = u < 0.5 ? 8 + (u / 0.5) * 108 : 116 - ((u - 0.5) / 0.5) * 50
        if (u > 0.5) { denied++; cross(g, x, p.y, al(C.danger, 1 - (u - 0.5) * 2), 3.5) } else dot(g, x, p.y, 3.4, C.danger)
        if (u > 0.48 && u < 0.62 && i % 2 === 0) text(g, 'denied', 60, p.y - 6, C.danger)
      }
    })
    chip(g, fit(g, P.term, 104), 130, 82, hue, C)
    text(g, fit(g, P.lab(0), 104), 128, 28, hue)
    text(g, `allowed ${allowed} · denied ${denied}`, 8, 108, C.muted)
  }
}

const networkPacket: Factory = (P) => {
  const names = [['client', 'dns', 'lb'], ['host', 'switch', 'router'], ['edge', 'cdn', 'proxy']][P.variant].concat([P.lab(0), P.lab(1)])
  const ys = names.map(() => 46 + (P.r() - 0.5) * 30), base = 8 + Math.floor(P.r() * 30)
  return (g, t, C) => {
    const hue = P.hue(C), hop = Math.floor(t * 4) % 4, u = fract(t * 4)
    const xs = names.map((_, i) => 26 + i * 57)
    for (let i = 0; i < 4; i++) line(g, [[xs[i], ys[i]], [xs[i + 1], ys[i + 1]]], al(i === hop ? hue : C.muted, i === hop ? 0.9 : 0.35), i === hop ? 2 : 1)
    names.forEach((s, i) => { rr(g, xs[i] - 12, ys[i] - 10, 24, 20, 4, al(i === hop + 1 ? hue : C.surface, i === hop + 1 ? 0.35 : 1), al(C.muted, 0.7)); text(g, fit(g, s, 54), xs[i], ys[i] + 26, C.text, 11, 600, 'center') })
    const x = xs[hop] + (xs[hop + 1] - xs[hop]) * ease(u), y = ys[hop] + (ys[hop + 1] - ys[hop]) * ease(u)
    rr(g, x - 7, y - 5, 14, 10, 2, hue); text(g, `ttl ${64 - hop}`, x, y - 10, hue, 11, 600, 'center')
    text(g, `rtt ${base + hop * 3 + Math.round(u * 3)} ms`, 272, 16, C.muted, 11, 600, 'right')
    text(g, fit(g, P.term, 180), 8, 16, C.text)
  }
}

const uiLayout: Factory = (P) => {
  const tiles = Array.from({ length: 6 }, (_, i) => i).sort(() => P.r() - 0.5)
  return (g, t, C) => {
    const hue = P.hue(C)
    rr(g, 10, 6, 260, 100, 6, C.surface, al(C.muted, 0.5))
    rect(g, 10, 6, 260, 22, al(hue, 0.18)); text(g, fit(g, P.term, 200), 20, 21, C.text)
    for (let i = 0; i < 3; i++) dot(g, 246 - i * 12, 17, 3.5, al(C.muted, 0.6))
    rect(g, 10, 28, 46, 78, al(C.muted, 0.1)); for (let i = 0; i < 4; i++) rr(g, 16, 36 + i * 16, 34, 8, 3, al(C.muted, 0.35))
    const step = Math.floor(t * 3) % 3, act = tiles[step], u = fract(t * 3)
    const T = Array.from({ length: 6 }, (_, i) => [64 + (i % 3) * 68, 34 + Math.floor(i / 3) * 36] as [number, number])
    const sh = fract(t * 1.5) * 300 - 40
    T.forEach(([x, y], i) => {
      rr(g, x, y, 62, 30, 4, al(i === act ? hue : C.raised, i === act ? 0.3 : 1), i === act ? hue : al(C.muted, 0.35))
      const gr = g.createLinearGradient(sh - 30, 0, sh + 30, 0); gr.addColorStop(0, al(C.text, 0)); gr.addColorStop(0.5, al(C.text, 0.12)); gr.addColorStop(1, al(C.text, 0))
      g.fillStyle = gr; g.fillRect(x + 6, y + 6, 40, 4)
      rect(g, x + 6, y + 6, 40, 4, al(C.muted, 0.25)); text(g, fit(g, P.lab(i), 52), x + 6, y + 24, i === act ? C.text : C.muted)
    })
    const prev = T[tiles[(step + 2) % 3]], cur = T[act], v = ease(clamp01(u * 1.6))
    const cx = prev[0] + 40 + (cur[0] - prev[0]) * v, cy = prev[1] + 20 + (cur[1] - prev[1]) * v
    if (u > 0.62) ring(g, cur[0] + 40, cur[1] + 20, (u - 0.62) * 40, al(hue, 1 - (u - 0.62) / 0.38), 1.5)
    g.fillStyle = C.text; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx, cy + 13); g.lineTo(cx + 4, cy + 10); g.lineTo(cx + 9, cy + 11); g.closePath(); g.fill()
  }
}

const spatialGeometry: Factory = (P) => {
  let pts: [number, number, number][] = []
  let edges: [number, number][] = []
  if (P.variant === 0) {
    pts = [-1, 1].flatMap((x) => [-1, 1].flatMap((y) => [-1, 1].map((z) => [x, y, z] as [number, number, number])))
    edges = pts.flatMap((a, i) => pts.map((b, j) => [i, j] as [number, number]).filter(([, j]) => j > i && Math.abs(a[0] - pts[j][0]) + Math.abs(a[1] - pts[j][1]) + Math.abs(a[2] - pts[j][2]) === 2))
  } else if (P.variant === 1) {
    pts = Array.from({ length: 90 }, (_, i) => { const th = Math.acos(1 - (2 * (i + 0.5)) / 90), ph = i * 2.39996; return [Math.sin(th) * Math.cos(ph), Math.cos(th), Math.sin(th) * Math.sin(ph)] })
  } else {
    pts = Array.from({ length: 96 }, (_, i) => { const a = (i % 16) / 16 * TAU, b = Math.floor(i / 16) / 6 * TAU; return [(1 + 0.4 * Math.cos(b)) * Math.cos(a) * 0.8, 0.4 * Math.sin(b) * 0.8, (1 + 0.4 * Math.cos(b)) * Math.sin(a) * 0.8] })
  }
  const tilt = 0.4 + P.r() * 0.4
  return (g, t, C) => {
    const hue = P.hue(C), a = t * TAU * 0.5
    for (let i = 0; i < 6; i++) { const y = 82 + i * 5; line(g, [[40 - i * 14, y], [240 + i * 14, y]], al(C.muted, 0.12 + i * 0.03), 1) }
    for (let i = -4; i <= 4; i++) line(g, [[140 + i * 14, 82], [140 + i * 34, 110]], al(C.muted, 0.15), 1)
    const pr = pts.map(([x, y, z]) => {
      const X = x * Math.cos(a) - z * Math.sin(a), Z0 = x * Math.sin(a) + z * Math.cos(a)
      const Y = y * Math.cos(tilt) - Z0 * Math.sin(tilt), Z = y * Math.sin(tilt) + Z0 * Math.cos(tilt) + 4
      return [140 + (X * 120) / Z, 48 + (Y * 120) / Z, 4 / Z] as [number, number, number]
    })
    edges.forEach(([i, j]) => line(g, [[pr[i][0], pr[i][1]], [pr[j][0], pr[j][1]]], al(hue, 0.85), 1.5))
    pr.forEach(([x, y, s]) => dot(g, x, y, edges.length ? 2.6 : 1.4 * s, al(hue, Math.min(1, 0.35 + (s - 0.8) * 2))))
    chip(g, fit(g, P.term, 150), 8, 6, hue, C)
    text(g, `θ ${Math.round((a % TAU) * 57.3)}°`, 272, 20, C.muted, 11, 600, 'right')
    for (let i = 0; i < 3; i++) text(g, fit(g, P.lab(i), 70), 272, 44 + i * 16, i === Math.floor(t * 3) % 3 ? hue : C.muted, 11, 600, 'right')
  }
}

const dataStructure: Factory = (P) => {
  const vals = Array.from({ length: 9 }, () => 1 + Math.floor(P.r() * 98))
  return (g, t, C) => {
    const hue = P.hue(C)
    if (P.variant === 0) {
      const N: [number, number][] = []
      for (let d = 0; d < 4; d++) for (let i = 0; i < 2 ** d; i++) N.push([140 + (i - (2 ** d - 1) / 2) * (240 / 2 ** d), 14 + d * 28])
      const order: number[] = []; const dfs = (i: number) => { if (i >= N.length) return; order.push(i); dfs(2 * i + 1); dfs(2 * i + 2) }; dfs(0)
      const k = Math.floor(fract(t) * order.length), at = order[k], seen = new Set(order.slice(0, k + 1))
      N.forEach((p, i) => { if (i) { const q = N[(i - 1) >> 1]; line(g, [q, p], al(seen.has(i) ? hue : C.muted, seen.has(i) ? 0.8 : 0.3), 1.2) } })
      N.forEach((p, i) => { dot(g, p[0], p[1], i === at ? 8 : 6, al(seen.has(i) ? hue : C.surface, seen.has(i) ? 0.85 : 1)); ring(g, p[0], p[1], i === at ? 8 : 6, al(C.muted, 0.6)) })
      text(g, `visit ${k + 1}/15`, 8, 108, C.muted); text(g, fit(g, P.term, 150), 272, 108, hue, 11, 600, 'right')
      const q = N[at]; text(g, fit(g, P.lab(k), 80), Math.min(q[0] + 11, VW - 84), q[1] > 80 ? q[1] - 11 : q[1] + 4, C.text)
    } else if (P.variant === 1) {
      const pass = Math.floor(t * 8) % 8, u = fract(t * 8), v = [...vals]
      for (let p = 0; p < pass; p++) if (v[p] > v[p + 1]) [v[p], v[p + 1]] = [v[p + 1], v[p]]
      v.forEach((x, i) => {
        const cmp = i === pass || i === pass + 1, swap = cmp && v[pass] > v[pass + 1], dx = swap ? (i === pass ? 1 : -1) * 30 * ease(u) : 0
        rr(g, 6 + i * 30 + dx, 40 - (cmp ? 6 : 0), 28, 28, 4, al(cmp ? hue : C.surface, cmp ? 0.35 : 1), al(C.muted, 0.6))
        text(g, String(x), 20 + i * 30 + dx, 59 - (cmp ? 6 : 0), C.text, 11, 600, 'center'); text(g, String(i), 20 + i * 30, 84, C.muted, 11, 500, 'center')
      })
      text(g, `${fit(g, P.term, 170)} [${pass}]`, 8, 20, hue); text(g, fit(g, `${P.lab(0)} · ${P.lab(1)}`, 264), 8, 104, C.muted)
    } else {
      const u = fract(t), slide = ease(clamp01(u * 1.5))
      for (let i = 0; i < 4; i++) {
        const x = 8 + i * 70 + (i === 3 ? (1 - slide) * 40 : 0), a = i === 3 ? slide : 1
        rr(g, x, 34, 54, 40, 5, al(hue, 0.2 * a), al(hue, a))
        text(g, `#${(vals[i] * 37).toString(16).slice(0, 4)}`, x + 6, 50, al(C.text, a)); text(g, `prev ${i ? (vals[i - 1] * 37).toString(16).slice(0, 2) : '00'}`, x + 6, 66, al(C.muted, a))
        if (i) arrow(g, x - 16, 54, x - 2, 54, al(C.muted, a), 1.2)
        text(g, fit(g, P.lab(i), 60), x, 92, al(C.muted, a))
      }
      text(g, fit(g, P.term, 180), 8, 20, hue); text(g, `block ${100 + Math.floor(t)}`, 272, 20, C.muted, 11, 600, 'right')
    }
  }
}

const stateMachine: Factory = (P) => {
  const names = [0, 1, 2, 3].map((i) => P.lab(i))
  const S = names.map((_, i) => [40 + i * 66, 50 + (i % 2 ? 10 : -10)] as [number, number])
  return (g, t, C) => {
    const hue = P.hue(C), k = Math.floor(t * 4) % 4, u = fract(t * 4)
    for (let i = 0; i < 3; i++) arrow(g, S[i][0] + 17, S[i][1], S[i + 1][0] - 18, S[i + 1][1], al(C.muted, 0.6), 1.2)
    g.strokeStyle = al(C.muted, 0.45); g.lineWidth = 1.2; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(S[3][0], S[3][1] + 17); g.bezierCurveTo(S[3][0], 104, S[0][0], 104, S[0][0], S[0][1] + 17); g.stroke(); g.setLineDash([])
    names.forEach((s, i) => { const on = i === k; dot(g, S[i][0], S[i][1], 16, al(on ? hue : C.surface, on ? 0.4 : 1)); ring(g, S[i][0], S[i][1], 16, on ? hue : al(C.muted, 0.6), on ? 2 : 1); text(g, fit(g, s, 58), S[i][0], S[i][1] - 22, on ? C.text : C.muted, 11, 600, 'center') })
    const a = S[k], b = S[(k + 1) % 4]
    if (k < 3) { const v = ease(clamp01((u - 0.5) * 2)); halo(g, hue, 8, () => dot(g, a[0] + (b[0] - a[0]) * v, a[1] + (b[1] - a[1]) * v, 4, hue)) }
    else { const v = clamp01((u - 0.5) * 2); dot(g, a[0] + (b[0] - a[0]) * v, 98 - Math.sin(v * Math.PI) * 4, 4, hue) }
    ring(g, a[0], a[1], 16 + fract(u * 2) * 8, al(hue, 1 - fract(u * 2)), 1.2)
    text(g, fit(g, P.term, 260), 8, 108, C.muted)
  }
}

const protocolHandshake: Factory = (P) => {
  const ends = [['client', 'server'], ['agent', 'tool'], ['caller', 'api']][P.variant]
  const msgs = [0, 1, 2, 3].map((i) => P.lab(i))
  return (g, t, C) => {
    const hue = P.hue(C), hue2 = P.hue2(C), n = msgs.length, k = Math.floor(fract(t) * (n + 1)), u = fract(fract(t) * (n + 1))
    const L = 40, R = 240
    ends.forEach((s, i) => { const x = i ? R : L; rr(g, x - 30, 4, 60, 18, 4, al(C.surface, 1), al(C.muted, 0.6)); text(g, s, x, 17, C.text, 11, 600, 'center'); g.setLineDash([3, 3]); line(g, [[x, 22], [x, 108]], al(C.muted, 0.5), 1); g.setLineDash([]) })
    for (let i = 0; i < Math.min(k + 1, n); i++) {
      const y = 36 + i * 19, right = i % 2 === 0, x1 = right ? L : R, x2 = right ? R : L, v = i < k ? 1 : ease(u)
      arrow(g, x1, y, x1 + (x2 - x1) * v, y, i === k ? (right ? hue : hue2) : al(C.muted, 0.8), 1.4)
      if (v > 0.2) text(g, fit(g, msgs[i], 180), 140, y - 4, i === k ? C.text : C.muted, 11, 600, 'center')
    }
    text(g, fit(g, P.term, 260), 272, 108, C.muted, 11, 600, 'right')
  }
}

const benchmarkRadar: Factory = (P) => {
  const A = Array.from({ length: 6 }, () => 0.35 + P.r() * 0.6), B = Array.from({ length: 6 }, () => 0.35 + P.r() * 0.6)
  const names = [P.lab(0), P.lab(1), 'baseline']
  return (g, t, C) => {
    const hue = P.hue(C), hue2 = P.hue2(C), cx = 66, cy = 58, R = 44, m = 0.5 + 0.5 * Math.sin(t * TAU)
    for (let l = 1; l <= 3; l++) { g.beginPath(); for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU - Math.PI / 2; const x = cx + Math.cos(a) * R * l / 3, y = cy + Math.sin(a) * R * l / 3; i ? g.lineTo(x, y) : g.moveTo(x, y) } g.closePath(); g.strokeStyle = al(C.muted, 0.3); g.lineWidth = 1; g.stroke() }
    for (let i = 0; i < 6; i++) { const a = (i / 6) * TAU - Math.PI / 2; line(g, [[cx, cy], [cx + Math.cos(a) * R, cy + Math.sin(a) * R]], al(C.muted, 0.3), 1) }
    const poly = (V: number[], c: string) => { g.beginPath(); V.forEach((v, i) => { const a = (i / 6) * TAU - Math.PI / 2; const x = cx + Math.cos(a) * R * v, y = cy + Math.sin(a) * R * v; i ? g.lineTo(x, y) : g.moveTo(x, y) }); g.closePath(); g.fillStyle = al(c, 0.22); g.fill(); g.strokeStyle = c; g.lineWidth = 1.6; g.stroke() }
    poly(B.map((v, i) => v * (0.85 + 0.15 * m) + 0.05 * Math.sin(t * TAU + i)), hue2)
    poly(A.map((v, i) => v * (1 - 0.15 * m) + 0.05 * Math.cos(t * TAU + i)), hue)
    const s = [A.reduce((x, y) => x + y) * (1 - 0.15 * m), B.reduce((x, y) => x + y) * (0.85 + 0.15 * m), 2.6]
    const order = [0, 1, 2].sort((a, b) => s[b] - s[a])
    text(g, fit(g, P.term, 140), 132, 16, C.text)
    order.forEach((i, row) => { const y = 34 + row * 24, c = [hue, hue2, C.muted][i]; text(g, fit(g, names[i], 72), 132, y + 10, C.text); rr(g, 206, y, 66 * (s[i] / 6), 12, 3, al(c, 0.8)); text(g, (s[i] * 16.6).toFixed(1), 272, y + 26 - 6, C.muted, 11, 500, 'right') })
  }
}

const ontologyHierarchy: Factory = (P) => {
  const kids = [2 + (P.n % 2), 2, 3 - (P.n % 2)]
  return (g, t, C) => {
    const hue = P.hue(C), wave = fract(t) * 3.4
    const root: [number, number] = [140, 18]
    const cls = kids.map((_, i) => [52 + i * 88, 56] as [number, number])
    const word = fit(g, P.term, 200), w = measure(g, word) + 14
    cls.forEach((c, i) => {
      line(g, [[root[0], root[1] + 9], [c[0], c[1] - 9]], al(wave > 1 ? hue : C.muted, wave > 1 ? 0.8 : 0.35), 1.3)
      for (let j = 0; j < kids[i]; j++) {
        const x = c[0] + (j - (kids[i] - 1) / 2) * 26, y = 96, on = wave > 2 + j * 0.25
        line(g, [[c[0], c[1] + 9], [x, y - 6]], al(on ? hue : C.muted, on ? 0.7 : 0.3), 1)
        dot(g, x, y, 6, al(on ? hue : C.surface, on ? 0.7 : 1)); ring(g, x, y, 6, al(C.muted, 0.6))
      }
      const on = wave > 1.2
      rr(g, c[0] - 40, c[1] - 9, 80, 18, 4, al(on ? hue : C.surface, on ? 0.3 : 1), al(C.muted, 0.6)); text(g, fit(g, P.lab(i), 76), c[0], c[1] + 4, C.text, 11, 600, 'center')
    })
    text(g, 'is-a', 92, 38, C.muted)
    rr(g, root[0] - w / 2, root[1] - 10, w, 20, 5, al(hue, wave > 0.2 ? 0.35 : 0.1), hue, 1.4); text(g, word, root[0], root[1] + 4, C.text, 11, 600, 'center')
  }
}

const consensusVote: Factory = (P) => {
  const N = 7 + 2 * (P.n % 2), v = Array.from({ length: N }, () => P.r() > 0.3)
  return (g, t, C) => {
    const hue = P.hue(C), cast = Math.min(N, Math.floor(fract(t) * (N + 3)))
    let yes_ = 0, no = 0
    for (let i = 0; i < N; i++) {
      const a = Math.PI + (i + 0.5) / N * Math.PI, x = 140 + Math.cos(a) * 110, y = 88 + Math.sin(a) * 70, done = i < cast
      dot(g, x, y, 10, al(done ? (v[i] ? C.c3 : C.danger) : C.surface, done ? 0.35 : 1)); ring(g, x, y, 10, al(C.muted, 0.6))
      if (done) { if (v[i]) { yes_++; yes(g, x, y, C.c3, 4) } else { no++; cross(g, x, y, C.danger, 3.5) } }
    }
    const q = Math.ceil((N * 2) / 3)
    rr(g, 70, 74, 140, 10, 3, al(C.muted, 0.2)); rr(g, 70, 74, 140 * (yes_ / N), 10, 3, al(C.c3, 0.85))
    line(g, [[70 + 140 * (q / N), 70], [70 + 140 * (q / N), 88]], C.text, 1.5)
    text(g, `${yes_} yes · ${no} no · quorum ${q}`, 140, 104, C.muted, 11, 600, 'center')
    if (cast === N) chip(g, yes_ >= q ? 'approved' : 'rejected', 110, 40, yes_ >= q ? C.c3 : C.danger, C)
    else text(g, fit(g, P.term, 150), 140, 50, hue, 11, 600, 'center')
    text(g, fit(g, `on: ${P.lab(0)}`, 120), 8, 16, C.muted)
  }
}

const probabilityWave: Factory = (P) => {
  const m2 = 0.25 + P.r() * 0.5, s1 = 0.08 + P.r() * 0.06
  const drops = Array.from({ length: 14 }, () => P.r())
  return (g, t, C) => {
    const hue = P.hue(C), hue2 = P.hue2(C), mu = 0.35 + 0.2 * Math.sin(t * TAU)
    const f = (x: number) => 0.7 * Math.exp(-((x - mu) ** 2) / (2 * s1 * s1)) + 0.45 * Math.exp(-((x - m2) ** 2) / (2 * 0.12 * 0.12))
    const X = (x: number) => 12 + x * 256, Y = (y: number) => 70 - y * 52
    g.beginPath(); for (let i = 0; i <= 64; i++) { const x = i / 64; i ? g.lineTo(X(x), Y(f(x))) : g.moveTo(X(x), Y(f(x))) }
    g.lineTo(X(1), 70); g.lineTo(X(0), 70); g.closePath(); g.fillStyle = al(hue, 0.18); g.fill()
    line(g, Array.from({ length: 65 }, (_, i) => [X(i / 64), Y(f(i / 64))] as [number, number]), hue, 2)
    line(g, [[12, 70], [268, 70]], al(C.muted, 0.5), 1)
    const bins = new Array(16).fill(0)
    drops.forEach((d, i) => {
      const u = fract(t * 1.5 + i / 14), x = Math.abs((d + mu - 0.35) % 1), b = Math.min(15, Math.floor(x * 16))
      bins[b] += u > 0.6 ? 1 : 0
      if (u <= 0.6) dot(g, X(x), Y(f(x)) + (u / 0.6) * (100 - Y(f(x))), 2.4, hue2)
    })
    bins.forEach((c, i) => c && rect(g, 12 + i * 16, 108 - c * 5, 14, c * 5, al(hue2, 0.7)))
    text(g, `μ ${mu.toFixed(2)}  σ ${s1.toFixed(2)}`, 272, 16, C.muted, 11, 600, 'right')
    text(g, fit(g, P.term, 150), 8, 16, C.text)
    text(g, fit(g, P.lab(0), 120), 12, 84, C.muted); text(g, fit(g, P.lab(1), 120), 268, 84, C.muted, 11, 600, 'right')
  }
}

const FACTORIES: Record<FamilyId, Factory> = {
  graph_topology: graphTopology, agent_orchestration: agentOrchestration, pipeline_flow: pipelineFlow, memory_retrieval: memoryRetrieval,
  evaluation_metric: evaluationMetric, security_boundary: securityBoundary, network_packet: networkPacket, ui_layout: uiLayout,
  spatial_geometry: spatialGeometry, data_structure: dataStructure, state_machine: stateMachine, protocol_handshake: protocolHandshake,
  benchmark_radar: benchmarkRadar, ontology_hierarchy: ontologyHierarchy, consensus_vote: consensusVote, probability_wave: probabilityWave,
}
const FAMILY_PERIOD_MS: Record<FamilyId, number> = {
  graph_topology: 4800, agent_orchestration: 4200, pipeline_flow: 5200, memory_retrieval: 4400, evaluation_metric: 5000,
  security_boundary: 5600, network_packet: 4400, ui_layout: 5400, spatial_geometry: 9000, data_structure: 6400,
  state_machine: 4800, protocol_handshake: 5200, benchmark_radar: 6000, ontology_hierarchy: 4400, consensus_vote: 6200,
  probability_wave: 7000,
}

// ---------- words 1436 to 1453: one routine each, on their page's 220 x 80 box ----------
const BW = 220, BH = 80, BS = VW / BW // 1.2727…
// Their page's hues, as this theme's tokens.
const H = (C: Tone, n: string) => ({ red: C.danger, orange: C.c2, yellow: C.warn, green: C.c3, cyan: C.info, blue: C.c1, purple: C.purple, mu: C.muted, tx: C.text, bg: C.bg, bg2: C.surface }[n] ?? C.muted)
const loop = (ms: number, p: number) => fract(ms / p)
const GN: [number, number][] = [[40, 20], [80, 14], [120, 30], [170, 18], [60, 52], [104, 60], [150, 56], [190, 50], [24, 64], [200, 28], [132, 8]]
const GL: [number, number][] = [[0, 1], [1, 2], [2, 3], [0, 4], [4, 5], [5, 2], [5, 6], [6, 7], [3, 9], [2, 10], [6, 2]]
const gpos = (i: number, m: number): [number, number] => [GN[i][0] + Math.sin(m / 900 + i) * 2, GN[i][1] + Math.cos(m / 1100 + i * 2) * 2]
const FAN = (() => {
  const N: { x: number; y: number; a: number; p: number; d: number }[] = [{ x: 110, y: 78, a: -Math.PI / 2, p: -1, d: 0 }]
  let front = [0]
  for (let d = 1; d <= 5; d++) {
    const nx: number[] = []
    for (const pi of front) { const Pn = N[pi], kids = d < 3 ? 3 : 2; for (let c = 0; c < kids; c++) { const a = Pn.a + (c - (kids - 1) / 2) * (1.15 / d) + (hash(pi * 7 + c) - 0.5) * 0.2, r = d * 14.4; N.push({ x: 110 + Math.cos(a) * r * 1.45, y: 78 + Math.sin(a) * r, a, p: pi, d }); nx.push(N.length - 1) } }
    front = nx
  }
  return N
})()
const proj = (x: number, y: number, z: number, a: number, f = 160): [number, number, number] => { const c = Math.cos(a), s = Math.sin(a); const X = x * c - z * s, Z = x * s + z * c + 120; return [BW / 2 + (X * f) / Z, BH / 2 + (y * f) / Z, f / Z] }
const hex = (g: G, x: number, y: number, r: number, c: string, fill: string | null) => { g.beginPath(); for (let i = 0; i < 6; i++) { const a = Math.PI / 6 + (i * Math.PI) / 3; i ? g.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r) : g.moveTo(x + Math.cos(a) * r, y + Math.sin(a) * r) } g.closePath(); if (fill) { g.fillStyle = fill; g.fill() } g.strokeStyle = c; g.lineWidth = 0.8; g.stroke() }
const critter = (g: G, x: number, y: number, c: string, bg: string) => { rect(g, x - 4, y - 5, 8, 5, c); rect(g, x - 5, y - 1, 2, 3, c); rect(g, x + 3, y - 1, 2, 3, c); rect(g, x - 2, y - 4, 1.5, 1.5, bg); rect(g, x + 1, y - 4, 1.5, 1.5, bg) }

type BDraw = (g: G, m: number, C: Tone) => void
interface Bookmark { term: string; periodMs: number; phaseMs: number; draw: BDraw }
/** Words 1436 to 1453, each its own routine. `phaseMs` sets the still frame (t = 0.5) on the moment that tells it best. */
export const BOOKMARK_WORDS: Readonly<Record<number, Bookmark>> = {
  1436: { term: 'Verb tag', periodMs: 9000, phaseMs: 2800, draw: (g, m, C) => {
    const V: [string, string, string, number][] = [['CLAUDE.md', 'LOADED', 'yellow', 2], ['rules.md', 'MATCHED', 'yellow', 5], ['review', 'RUN', 'orange', 6], ['memory.md', 'SAVED', 'green', 1], ['writing.md', 'CONFLICT', 'red', 3]]
    const i = Math.floor(m / 1800) % V.length, u = loop(m, 1800), [f, v, h, n] = V[i], hc = H(C, h)
    GL.forEach(([a, b]) => line(g, [gpos(a, m), gpos(b, m)], al(C.muted, 0.3), 1)); GN.forEach((_, j) => { const p = gpos(j, m); dot(g, p[0], p[1], 3, al(C.muted, 0.55)) })
    const p = gpos(n, m); halo(g, hc, 12, () => dot(g, p[0], p[1], 5, hc)); ring(g, p[0], p[1], 6 + u * 9, al(hc, 1 - u), 1.2)
    const s = `${f} / ${v}`, w = measure(g, s) + 8, x = Math.min(BW - w - 2, p[0] + 9), y = p[1] < 40 ? p[1] + 6 : p[1] - 18
    rr(g, x, y, w, 12, 2, al(C.bg, 0.92), hc); text(g, s, x + 4, y + 9.5, hc)
  } },
  1437: { term: 'Neighbour spotlight', periodMs: 10000, phaseMs: 0, draw: (g, m, C) => {
    const sel = [2, 5, 0, 6][Math.floor(m / 2500) % 4], nb = new Set([sel]); GL.forEach(([a, b]) => { if (a === sel) nb.add(b); if (b === sel) nb.add(a) })
    GL.forEach(([a, b]) => { const on = a === sel || b === sel; line(g, [gpos(a, m), gpos(b, m)], on ? al(C.info, 0.9) : al(C.muted, 0.14), on ? 1.4 : 1) })
    GN.forEach((_, j) => { const p = gpos(j, m), on = nb.has(j); if (on) halo(g, C.info, 8, () => dot(g, p[0], p[1], j === sel ? 5 : 3.5, al(j === sel ? C.text : C.info, 0.95))); else dot(g, p[0], p[1], 3, al(C.muted, 0.22)) })
    const p = gpos(sel, m), gr = g.createLinearGradient(0, 0, BW, 0); gr.addColorStop(0, al(C.info, 0)); gr.addColorStop(clamp01(p[0] / BW), al(C.info, 0.75)); gr.addColorStop(1, al(C.info, 0)); g.fillStyle = gr; g.fillRect(0, p[1] - 0.6, BW, 1.2)
    text(g, `${nb.size - 1} neighbours lit`, 4, 78, C.muted)
  } },
  1438: { term: 'Agent orb', periodMs: 7200, phaseMs: 1500, draw: (g, m, C) => {
    const CL: [number, number, string][] = [[40, 42, C.c1], [110, 26, C.purple], [180, 48, C.c3]]
    CL.forEach(([cx, cy, h], c) => { for (let j = 0; j < 16; j++) { const a = hash(c * 50 + j) * 6.28, r = 4 + hash(c * 90 + j) * 15; dot(g, cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.7, 1.6, al(h, 0.55)) } })
    const seg = Math.floor(m / 2400) % 3, u = ease(Math.min(1, loop(m, 2400) * 1.6)), A = CL[seg], B = CL[(seg + 1) % 3]
    const x = A[0] + (B[0] - A[0]) * u, y = A[1] + (B[1] - A[1]) * u - Math.sin(u * Math.PI) * 12
    halo(g, C.c2, 14, () => dot(g, x, y, 5, C.c2))
    const s = ['read', 'think', 'act', 'remember'][Math.floor(m / 1200) % 4]
    chip(g, s, Math.min(x + 8, BW - measure(g, s) - 14), Math.max(1, y - 18), C.c2, C)
    text(g, `jobs done ${3 + (Math.floor(m / 2400) % 40)}`, 216, 78, C.muted, 11, 600, 'right')
  } },
  1439: { term: 'Proof trail', periodMs: 13200, phaseMs: 0, draw: (g, m, C) => {
    const n = Math.floor(m / 1100) % 6, bad = Math.floor(m / 6600) % 2 === 1, ok = bad ? C.danger : C.c3
    const S: [string, string][] = [['source.ttl', C.muted], ['rule: part of', C.c1], ['derived fact', ok], ['check', ok]]
    S.forEach(([s, h], i) => { const y = 3 + i * 17, on = i < n; rr(g, 2, y, 104, 13, 3, al(on ? h : C.muted, on ? 0.3 : 0.08), al(on ? h : C.muted, on ? 0.9 : 0.3)); text(g, s, 6, y + 10, al(C.text, on ? 1 : 0.45)); if (i) line(g, [[50, y - 4], [50, y]], al(C.muted, 0.5), 1) })
    if (n >= 4) { if (bad) { cross(g, 116, 74, C.danger, 3.5); text(g, 'rejected', 123, 77, C.danger) } else { yes(g, 116, 74, C.c3, 4); text(g, 'certified', 123, 77, C.c3) } }
    const N: [number, number][] = [[146, 14], [180, 8], [210, 26], [152, 46], [196, 52]], lit = n >= 3
    ;[[0, 1], [1, 2], [0, 3], [3, 4], [2, 4]].forEach(([a, b], i) => { const on = i === 4 && lit; if (on && bad) g.setLineDash([3, 2]); line(g, [N[a], N[b]], al(on ? ok : C.muted, on ? 0.9 : 0.4), on ? 1.8 : 1); g.setLineDash([]) })
    N.forEach((p, i) => dot(g, p[0], p[1], 3.5, al(i === 2 || i === 4 ? ok : C.info, 0.8)))
  } },
  1440: { term: 'Evidence-grade cells', periodMs: 9000, phaseMs: 2500, draw: (g, m, C) => {
    const cols = 24, rows = 4, s = 7, gp = 1.6, n = Math.floor(Math.min(1, loop(m, 9000) * 1.2) * cols * rows), cnt = [0, 0, 0]
    for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
      const i = r * cols + q, x = 6 + q * (s + gp), y = 4 + r * (s + gp), v = hash(i), kind = v < 0.45 ? 0 : v < 0.75 ? 1 : 2
      if (i >= n) { rr(g, x, y, s, s, 1, al(C.muted, 0.12)); continue }
      cnt[kind]++
      if (kind === 0) rr(g, x, y, s, s, 1, al(C.text, 0.9))
      else if (kind === 1) { rr(g, x, y, s, s, 1, null, al(C.text, 0.8)); g.fillStyle = al(C.text, 0.85); g.beginPath(); g.moveTo(x, y + s); g.lineTo(x + s, y); g.lineTo(x + s, y + s); g.fill() }
      else { g.setLineDash([1.5, 1.5]); rr(g, x + 0.5, y + 0.5, s - 1, s - 1, 1, null, al(C.text, 0.7)); g.setLineDash([]) }
    }
    rr(g, 6, 44, 7, 7, 1, al(C.text, 0.9)); text(g, `confirmed ${cnt[0]}`, 16, 51, C.muted)
    rr(g, 118, 44, 7, 7, 1, null, al(C.text, 0.8)); text(g, `strong ${cnt[1]}`, 128, 51, C.muted)
    g.setLineDash([1.5, 1.5]); rr(g, 6.5, 60.5, 6, 6, 1, null, al(C.text, 0.7)); g.setLineDash([]); text(g, `suspected ${cnt[2]}`, 16, 67, C.muted)
    text(g, `${Math.min(n, cols * rows)} of ${cols * rows}`, 214, 67, C.text, 11, 600, 'right')
  } },
  1441: { term: 'Ray hub', periodMs: 15000, phaseMs: 0, draw: (g, m, C) => {
    const cx = 110, cy = 38, act = Math.floor(m / 1500) % 10
    for (let i = 0; i < 80; i++) { const a = hash(i) * 6.283, r = 30 + hash(i + 7) * 72; line(g, [[cx + Math.cos(a) * 16, cy + Math.sin(a) * 16], [cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.45]], al(C.purple, 0.14 + 0.22 * hash(i + 3)), 0.6) }
    for (let i = 0; i < 10; i++) { const a = (i / 10) * 6.283 + 0.3, x = cx + Math.cos(a) * 88 - 9, y = cy + Math.sin(a) * 29 - 5, on = i === act
      rr(g, x, y, 18, 11, 1.5, on ? al(C.purple, 0.5) : al(C.surface, 0.95), al(on ? C.purple : C.muted, on ? 1 : 0.5)); for (let l = 0; l < 2; l++) rect(g, x + 3, y + 3 + l * 3, on ? 12 : 9, 1.2, al(on ? C.text : C.muted, 0.7)) }
    dot(g, cx, cy, 16, C.bg); ring(g, cx, cy, 16, al(C.purple, 0.9), 1.2)
    g.fillStyle = al(C.purple, 0.8); g.beginPath(); g.moveTo(cx, cy - 9); g.lineTo(cx + 6, cy - 2); g.lineTo(cx + 3, cy + 8); g.lineTo(cx - 4, cy + 8); g.lineTo(cx - 6, cy - 1); g.closePath(); g.fill()
    text(g, `panel ${act + 1} of 10`, 2, 78, C.muted)
  } },
  1442: { term: 'Hologram pedestal', periodMs: 7000, phaseMs: 0, draw: (g, m, C) => {
    const a = m / 3500
    for (let i = 0; i < 110; i++) { const th = Math.acos(1 - (2 * (i + 0.5)) / 110), ph = i * 2.39996, x = Math.sin(th) * Math.cos(ph) * 24, y = Math.cos(th) * 24, z = Math.sin(th) * Math.sin(ph) * 24; const [px, py, s] = proj(x, y, z, a, 120); dot(g, px, py - 10, 0.7 + 0.8 * (s - 0.8), al(C.c3, Math.max(0.12, Math.min(0.9, (s - 0.8) * 3)))) }
    const b = m / 1600, [ox, oy] = proj(Math.cos(b) * 40, -4, Math.sin(b) * 40, 0, 120); rr(g, ox - 4, oy - 13, 8, 6, 1, al(C.c3, 0.3), al(C.c3, 0.9))
    g.strokeStyle = al(C.c3, 0.55); g.lineWidth = 1; [[64, 46, 4], [69, 38, 3.4], [74, 30, 2.8]].forEach(([y, rx, ry]) => { g.beginPath(); g.ellipse(110, y, rx, ry, 0, 0, TAU); g.stroke() })
    for (let i = 0; i < 8; i++) { const h = 4 + noise(i * 0.7, m / 500) * 12; rect(g, 18 + i * 5, 76 - h, 3.5, h, al(C.c3, 0.6)); rect(g, 166 + i * 5, 76 - h, 3.5, h, al(C.c3, 0.6)) }
    text(g, (1203 + (Math.floor(m / 400) % 240)).toLocaleString('en-US'), 4, 12, C.text, 12, 700); text(g, 'notes', 44, 12, C.muted)
  } },
  1443: { term: 'Night-shift grid', periodMs: 12000, phaseMs: 0, draw: (g, m, C) => {
    const cyc = loop(m, 12000), done = Math.floor(cyc * 10), mins = 22 * 60 + 35 + Math.floor(cyc * 445), hh = String(Math.floor(mins / 60) % 24).padStart(2, '0'), mm = String(mins % 60).padStart(2, '0')
    rr(g, 4, 6, 44, 68, 3, C.surface, al(C.muted, 0.5)); text(g, 'brief', 8, 18, C.muted); text(g, `${Math.min(done, 9)}/9`, 8, 40, C.c2, 13, 700); text(g, `${hh}:${mm}`, 8, 62, C.muted)
    for (let i = 0; i < 9; i++) { const x = 124 + (i % 3) * 31, y = 6 + Math.floor(i / 3) * 24, ok = i < done, cur = i === Math.min(done, 8)
      for (let s = 0; s < 3; s++) { g.strokeStyle = al(C.text, 0.13); g.lineWidth = 0.6; g.beginPath(); g.moveTo(48, 22 + i * 4 + s); g.bezierCurveTo(82, 22 + i * 4 + s, 92, y + 10, x, y + 10); g.stroke() }
      rr(g, x, y, 28, 20, 2, ok ? al(C.c3, 0.25) : C.surface, al(cur && !ok ? C.c2 : ok ? C.c3 : C.muted, cur && !ok ? 1 : 0.5)); if (ok) yes(g, x + 14, y + 10, C.c3, 3.5) }
    const c = Math.min(done, 8); critter(g, 124 + (c % 3) * 31 + 14, 6 + Math.floor(c / 3) * 24 + 1 - Math.abs(Math.sin(m / 180)) * 3, C.c2, C.bg)
  } },
  1444: { term: 'Terminal agent tree', periodMs: 4500, phaseMs: 400, draw: (g, m, C) => {
    const bx = (x: number, y: number, w: number, h: number, s: string, hue: string, on: boolean) => { rr(g, x, y, w, h, 1, al(hue, on ? 0.18 : 0.06), al(hue, on ? 0.95 : 0.55)); text(g, s, x + 3, y + 10, hue) }
    bx(62, 1, 96, 14, 'main · plans', C.c2, true); bx(54, 23, 112, 14, 'fork layer ▮▮▮▯', C.c3, true)
    const st = Math.floor(m / 1500), X = [1, 77, 153]
    ;['worker', 'explorer', 'research'].forEach((s, i) => { const on = st % 3 === i; bx(X[i], 50, 66, 28, s, C.info, on); text(g, on ? '● running' : '✓ done', X[i] + 3, 74, on ? C.info : C.c3) })
    g.setLineDash([2, 2]); line(g, [[110, 15], [110, 23]], al(C.muted, 0.6), 1); line(g, [[34, 50], [34, 44], [186, 44], [186, 50]], al(C.muted, 0.6), 1); line(g, [[110, 37], [110, 44]], al(C.muted, 0.6), 1); g.setLineDash([])
    const u = loop(m, 1500), tg = X[st % 3] + 33; if (u < 0.5) dot(g, 110 + (tg - 110) * u * 2, 44, 2, C.warn); else dot(g, tg, 44 + (u - 0.5) * 12, 2, C.warn); dot(g, 110, 15 + u * 8, 1.8, C.c2)
  } },
  1445: { term: 'Verified stamp', periodMs: 7000, phaseMs: 2600, draw: (g, m, C) => {
    const u = loop(m, 7000) * 4
    ;['tests', 'verify', 'property'].forEach((s, i) => { const f = clamp01(u - i), y = 6 + i * 20, ok = f >= 1; rr(g, 4, y, 128, 15, 2, ok ? al(C.info, 0.15) : C.surface, al(ok ? C.info : C.muted, ok ? 1 : 0.4)); text(g, s, 8, y + 11, C.text); rect(g, 64, y + 5, 54 * f, 5, al(ok ? C.info : C.warn, 0.8)); if (ok) yes(g, 126, y + 7.5, C.info, 3) })
    if (u > 3.2) { const s = Math.min(1, (u - 3.2) * 3); g.save(); g.translate(178, 40); g.rotate(-0.18); g.scale(1.6 - 0.6 * s, 1.6 - 0.6 * s); g.globalAlpha = s; rr(g, -34, -11, 68, 22, 3, null, C.c3, 2); text(g, 'VERIFIED', 0, 4, C.c3, 11, 700, 'center'); g.restore(); g.globalAlpha = 1 }
    else text(g, 'commit waits', 178, 44, C.muted, 11, 600, 'center')
  } },
  1446: { term: 'Search fan', periodMs: 5200, phaseMs: 0, draw: (g, m, C) => {
    FAN.forEach((n) => { if (n.p >= 0) { const Pn = FAN[n.p]; line(g, [[Pn.x, Pn.y], [n.x, n.y]], al(C.muted, 0.3), 0.7) } })
    const leaves = FAN.filter((n) => n.d === 5), leaf = leaves[Math.floor(hash(Math.floor(m / 2600)) * leaves.length)], path: typeof FAN = []
    for (let n: (typeof FAN)[number] | null = leaf; n; n = n.p >= 0 ? FAN[n.p] : null) path.unshift(n)
    const u = Math.min(1, loop(m, 2600) * 1.8), k = u * (path.length - 1)
    for (let i = 0; i < Math.floor(k); i++) line(g, [[path[i].x, path[i].y], [path[i + 1].x, path[i + 1].y]], al(C.text, 0.95), 2)
    const fr = path[Math.min(path.length - 1, Math.floor(k) + 1)]
    for (let j = 0; j < 7; j++) { const s = Math.floor(m / 90) * 11 + j * 4; line(g, [[fr.x + (hash(s) - 0.5) * 18, fr.y + (hash(s + 1) - 0.5) * 10], [fr.x + (hash(s + 2) - 0.5) * 18, fr.y + (hash(s + 3) - 0.5) * 10]], al(C.text, 0.5), 0.8) }
    dot(g, 110, 78, 3, C.text); chip(g, u < 1 ? 'search front' : 'active route', 2, 1, u < 1 ? C.c2 : C.c3, C)
  } },
  1447: { term: 'Verdict sorter', periodMs: 4000, phaseMs: 0, draw: (g, m, C) => {
    const B: [string, string][] = [['clean', C.c3], ['agent fail', C.c2], ['reward hack', C.purple], ['sabotage', C.danger], ['env fail', C.c1]]
    for (let i = 0; i < 9; i++) line(g, [[4, 8 + i * 7], [80, 38]], al(C.muted, 0.12), 0.6)
    rr(g, 80, 10, 10, 56, 2, al(C.purple, 0.2), al(C.purple, 0.9)); text(g, 'judge', 85, 8, C.purple, 11, 600, 'center')
    B.forEach(([s, h], i) => { const y = 1 + i * 13.4; rr(g, 140, y, 78, 12, 2, al(h, 0.25), al(h, 0.9)); text(g, s, 143, y + 9.5, C.text); line(g, [[90, 38], [140, y + 6]], al(h, 0.14), 0.8) })
    for (let p = 0; p < 28; p++) { const u = loop(m + hash(p) * 4000, 4000), b = hash(p + 50) < 0.55 ? 0 : Math.floor(1 + hash(p + 9) * 4), y0 = 8 + Math.floor(hash(p + 3) * 9) * 7
      if (u < 0.5) { const v = u / 0.5; dot(g, 4 + 76 * v, y0 + (38 - y0) * v, 1.3, al(C.muted, 0.75)) } else { const v = (u - 0.5) / 0.5, y1 = 1 + b * 13.4 + 6; dot(g, 90 + 50 * v, 38 + (y1 - 38) * v, 1.6, B[b][1]) } }
    text(g, `runs judged ${1000 + Math.floor(m / 120)}`, 4, 78, C.muted)
  } },
  1448: { term: 'One scene per agent', periodMs: 8000, phaseMs: 0, draw: (g, m, C) => {
    const act = Math.floor(m / 2000) % 4, face = (x: number, y: number) => { dot(g, x, y, 5, al(C.text, 0.95)); dot(g, x + 1.5, y - 1, 1.6, C.bg) }
    const pan = (i: number, name: string, h: string) => { const x = 3 + i * 54; rr(g, x, 2, 51, 76, 3, al(h, 0.06), al(h, i === act ? 1 : 0.35)); text(g, name, x + 3, 14, i === act ? C.text : C.muted); return x }
    let x = pan(0, 'web', C.c3); const sw = Math.sin(m / 600) * 8; for (let j = 0; j < 5; j++) line(g, [[x + 5 + j * 10, 18], [x + 25 + sw, 48]], al(C.c3, 0.4), 0.6); face(x + 25 + sw, 52)
    x = pan(1, 'radar', C.info); const a = m / 700; g.fillStyle = al(C.info, 0.25); g.beginPath(); g.moveTo(x + 25, 48); g.arc(x + 25, 48, 22, a, a + 0.6); g.fill(); ring(g, x + 25, 48, 22, al(C.info, 0.3), 0.8); face(x + 25, 48); dot(g, x + 25 + Math.cos(1.2) * 15, 48 + Math.sin(1.2) * 15, 1.6, C.danger)
    x = pan(2, 'orbit', C.warn); ring(g, x + 25, 48, 16, al(C.warn, 0.35), 0.8); const b = m / 900; dot(g, x + 25 + Math.cos(b) * 16, 48 + Math.sin(b) * 16, 2.5, C.warn); halo(g, C.warn, 8, () => face(x + 25, 48))
    x = pan(3, 'hive', C.purple); for (let j = 0; j < 7; j++) { const hx = x + 12 + (j % 3) * 13 + (Math.floor(j / 3) % 2) * 6, hy = 28 + Math.floor(j / 3) * 12, on = j === Math.floor(m / 500) % 7; hex(g, hx, hy, 6, al(C.purple, 0.8), on ? al(C.purple, 0.6) : null) } face(x + 38, 68)
  } },
  1449: { term: 'Swarm plume', periodMs: 15000, phaseMs: 0, draw: (g, m, C) => {
    for (let i = 0; i < 260; i++) { const u = loop(m * 0.6 + hash(i) * 9000, 9000), lane = hash(i + 1), x = 10 + u * 150 + lane * 50 * u * u, y = 78 - Math.pow(u, 1.6) * 64 - lane * 6, hue = u < 0.25 ? C.danger : u < 0.5 ? C.c2 : u < 0.7 ? C.warn : u < 0.85 ? C.text : C.purple; dot(g, x + (hash(i + 2) - 0.5) * u * u * 20, y, 0.9 + u * 0.5, al(hue, 0.75)) }
    text(g, '300 agents, one dot each', 4, 11, C.muted)
  } },
  1450: { term: 'Default if no reply', periodMs: 8000, phaseMs: 2400, draw: (g, m, C) => {
    const u = loop(m, 8000), left = Math.max(0, 1 - u / 0.75)
    rr(g, 3, 2, 214, 76, 5, al(C.danger, 0.08), al(C.danger, 0.7)); text(g, 'NEEDS YOUR CALL', 9, 14, C.danger); text(g, 'Switch payments to live?', 9, 28, C.text)
    rr(g, 9, 34, 40, 14, 3, al(C.c3, 0.2), al(C.c3, 0.8)); text(g, 'yes', 29, 44.5, C.text, 11, 600, 'center'); rr(g, 54, 34, 40, 14, 3, al(C.muted, 0.15), al(C.muted, 0.6)); text(g, 'no', 74, 44.5, C.text, 11, 600, 'center')
    rect(g, 9, 54, 202 * left, 3, al(left < 0.25 ? C.danger : C.warn, 0.85)); text(g, left > 0 ? `no reply in ${Math.ceil(left * 10)} min → test mode` : 'no reply: kept test mode', 9, 70, C.muted)
    if (left <= 0) { rr(g, 104, 32, 106, 17, 3, al(C.info, 0.25), C.info); text(g, 'fallback taken ✓', 157, 44, C.info, 11, 600, 'center') }
  } },
  1451: { term: 'Stat sheet', periodMs: 8000, phaseMs: 2000, draw: (g, m, C) => {
    const Q = ['reasoning', 'asking', 'endurance', 'creativity', 'memory'], who = Math.floor(m / 4000) % 2, V = who ? [0.9, 0.45, 0.4, 0.75, 0.85] : [0.6, 0.8, 0.7, 0.4, 0.55], u = ease(Math.min(1, loop(m, 4000) * 2.5))
    text(g, who ? 'builder' : 'reviewer', 216, 9, C.muted, 11, 600, 'right')
    Q.forEach((s, i) => { const y = 12 + i * 13.5; text(g, s.toUpperCase(), 2, y + 8.5, C.text); const n = Math.round(V[i] * 16 * clamp01(u * 1.3 - i * 0.06)); for (let c = 0; c < 16; c++) rect(g, 76 + c * 8.8, y + 1, 7, 8, al(c < n ? C.c1 : C.muted, c < n ? 0.9 : 0.15)) })
  } },
  1452: { term: 'Escalation bar', periodMs: 6000, phaseMs: 2600, draw: (g, m, C) => {
    const Dq: [string, number][] = [['file exists?', 0.92], ['which tool?', 0.41], ['keep going?', 0.78], ['merge now?', 0.28], ['retry it?', 0.66], ['root cause?', 0.35]]
    const cyc = Math.floor(m / 6000), u = loop(m, 6000), TH = 0.6, x0 = 72, bw = 66, lx = x0 + bw * TH
    let sharp = 0, split = 0
    g.setLineDash([2, 2]); line(g, [[lx, 1], [lx, 64]], al(C.muted, 0.6), 1); g.setLineDash([])
    for (let i = 0; i < 4; i++) { const [s, v] = Dq[(cyc + i) % Dq.length], y = 2 + i * 15.5, f = clamp01(u * 1.8 - i * 0.18), done = f >= 1, hi = v >= TH, hue = !done ? C.c1 : hi ? C.c3 : v < 0.4 ? C.danger : C.c2
      text(g, s, 2, y + 9, C.text); rr(g, x0, y, bw, 10, 2, al(C.muted, 0.12)); rr(g, x0, y, bw * v * f, 10, 2, al(hue, 0.8))
      if (done) { if (hi) sharp++; else split++; text(g, hi ? '→ code' : '→ opus', x0 + bw + 4, y + 9, hi ? C.c3 : hue) } }
    text(g, `${sharp} sharp · ${split} up to the big model`, 2, 78, C.muted)
  } },
  1453: { term: 'Entropy trace', periodMs: 24 * 380 + 1600, phaseMs: 0, draw: (g, m, C) => {
    const N = 24, STEP = 380, Pd = N * STEP + 1600, cyc = Math.floor(m / Pd), s = Math.min(N - 1, Math.floor((m % Pd) / STEP)), SP = [4, 11, 17]
    const e = (i: number) => { let v = 0.14 + 0.1 * hash(i + cyc * 31); for (const sp of SP) if (i >= sp) v += 0.72 * Math.exp(-(i - sp) / 1.5); return Math.min(1, v) }
    const X = (i: number) => 8 + i * 5.6, Y = (v: number) => 72 - v * 52, last = SP.filter((sp) => sp <= s).pop(), fresh = last !== undefined && s - last < 3
    text(g, 'entropy', 4, 11, C.muted); line(g, [[6, 72], [140, 72]], al(C.muted, 0.4), 1)
    SP.filter((sp) => sp <= s).forEach((sp) => { g.setLineDash([2, 2]); line(g, [[X(sp), 72], [X(sp), Y(e(sp))]], al(C.c2, 0.5), 1); g.setLineDash([]) })
    line(g, Array.from({ length: s + 1 }, (_, i) => [X(i), Y(e(i))] as [number, number]), al(C.purple, 0.95), 1.5); dot(g, X(s), Y(e(s)), 2.4, fresh ? C.c2 : C.purple)
    if (fresh && last !== undefined) text(g, 'new front', Math.min(X(last) + 4, 84), Math.max(24, Y(e(last)) + 2), C.c2)
    text(g, `step ${s + 1}`, 140, 11, C.muted, 11, 600, 'right')
    const rx = 184, ry = 76, open = 1 + SP.filter((sp) => sp <= s).length
    for (let b = 0; b < 4; b++) { const a = -Math.PI / 2 + (b - 1.5) * 0.42, ex = rx + Math.cos(a) * 30, ey = ry + Math.sin(a) * 44, on = b < open, now = on && b === open - 1
      const c = !on ? al(C.muted, 0.18) : now ? al(fresh ? C.c2 : C.text, 0.95) : al(C.muted, 0.55); line(g, [[rx, ry], [ex, ey]], c, now ? 1.8 : 1)
      for (let j = -1; j <= 1; j += 2) line(g, [[ex, ey], [ex + j * 6 + Math.cos(a) * 5, ey - 10]], c, 0.8)
      if (now && fresh) for (let j = 0; j < 4; j++) { const q = Math.floor(m / 90) * 7 + j * 3; line(g, [[ex + (hash(q) - 0.5) * 14, ey - 4 + (hash(q + 1) - 0.5) * 10], [ex + (hash(q + 2) - 0.5) * 14, ey - 4 + (hash(q + 3) - 0.5) * 10]], al(C.c2, 0.7), 0.7) } }
    dot(g, rx, ry, 2.5, C.text)
  } },
}
export const BOOKMARK_IDS: readonly number[] = Object.keys(BOOKMARK_WORDS).map(Number)

/** The painter of one entry: its own routine for words 1436 to 1453, else its family's, seeded by the entry. */
export function painterFor(spec: VisualSpec): Painter {
  const fam = familyOf(String(spec.family))
  const bm = spec.num != null && fam === 'x_research_motion' ? BOOKMARK_WORDS[spec.num] : undefined
  if (bm) {
    return {
      family: 'x_research_motion', routine: `bookmark-${spec.num}`, periodMs: bm.periodMs, kind: 'bespoke',
      // t = 0.5 lands on the routine's telling moment: phaseMs shifts the cycle so its middle is that moment.
      draw: (g, t, C) => {
        const m = Math.max(0, (t - STILL_T) * bm.periodMs + bm.periodMs * 4 + bm.phaseMs)
        g.save(); g.translate(0, (VH - BH * BS) / 2); g.scale(BS, BS); unit = BS
        try { bm.draw(g, m, C) } finally { unit = 1; g.restore() }
      },
    }
  }
  // An X-research family with no routine (none ships) draws as a graph, still animated.
  const id: FamilyId = fam === 'x_research_motion' ? 'graph_topology' : fam
  const P = params(spec)
  const draw = FACTORIES[id](P)
  return { family: fam, routine: id, periodMs: Math.round(FAMILY_PERIOD_MS[id] / P.speed), draw, kind: 'concept' }
}

/** One frame: the context reset to the painter's 280 x 112 box at `scale`, cleared, then drawn at time `t` (cycles). */
export function paintFrame(g: G, p: Painter, t: number, tone: Tone = DEFAULT_TONE, scale = 1) {
  g.setTransform(scale, 0, 0, scale, 0, 0)
  g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.shadowBlur = 0; g.setLineDash([]); g.lineDashOffset = 0; g.lineCap = 'butt'
  g.clearRect(0, 0, VW, VH)
  try { p.draw(g, t, tone) } catch { /* one card failing must not stop the others */ }
}

// ---------- the shared scheduler ----------
export const clampDpr = (d: number | undefined) => Math.min(MAX_DPR, Math.max(1, Number.isFinite(d) && d ? d : 1))

export interface SchedulerEnv {
  IntersectionObserver?: typeof IntersectionObserver
  requestAnimationFrame: (cb: (now: number) => void) => number
  cancelAnimationFrame: (id: number) => void
  devicePixelRatio: () => number
  reducedMotion: () => boolean
  tone: () => Tone
  /** Called with a function to run when the theme or the motion setting changes; returns its own removal. */
  watch?: (onChange: () => void) => () => void
  publish?: (stats: SchedulerStats) => void
}
export interface SchedulerStats { registered: number; visible: number; running: boolean; reduced: boolean; dpr: number; frames: number; stillFrames: number }
export interface RegisterOptions { width?: number; height?: number; /** a fixed time in cycles (a paused or scrubbed preview) */ clock?: () => number | null }
interface Slot { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null; painter: Painter; scale: number; opts: RegisterOptions }

/** One IntersectionObserver and one animation loop for every dictionary canvas on the page. */
export function createVisualScheduler(env: SchedulerEnv) {
  const slots = new Map<HTMLCanvasElement, Slot>()
  const visible = new Set<HTMLCanvasElement>()
  let io: IntersectionObserver | null = null
  let raf = 0, frames = 0, stillFrames = 0, reduced = env.reducedMotion(), tone = env.tone(), unwatch: (() => void) | null = null

  const stats = (): SchedulerStats => ({ registered: slots.size, visible: visible.size, running: raf !== 0, reduced, dpr: clampDpr(env.devicePixelRatio()), frames, stillFrames })
  const publish = () => env.publish?.(stats())

  function size(s: Slot) {
    const dpr = clampDpr(env.devicePixelRatio())
    const cssW = Math.max(1, s.opts.width ?? (s.canvas.clientWidth || VW)), cssH = s.opts.height ?? (cssW * VH) / VW
    const w = Math.round(cssW * dpr), h = Math.round(cssH * dpr)
    if (s.canvas.width !== w) s.canvas.width = w
    if (s.canvas.height !== h) s.canvas.height = h
    s.scale = (cssW / VW) * dpr
  }
  const paint = (s: Slot, t: number) => { if (s.ctx) paintFrame(s.ctx, s.painter, t, tone, s.scale) }
  const still = (s: Slot) => { paint(s, s.opts.clock?.() ?? STILL_T); stillFrames++ }

  function frame(now: number) {
    raf = 0
    if (reduced || !visible.size) { publish(); return }
    for (const c of visible) { const s = slots.get(c); if (s) { const fixed = s.opts.clock?.(); paint(s, fixed ?? now / s.painter.periodMs + STILL_T) } }
    frames++
    raf = env.requestAnimationFrame(frame)
    if (frames % 30 === 0) publish()
  }
  function sync() {
    const want = !reduced && visible.size > 0
    if (want && !raf) raf = env.requestAnimationFrame(frame)
    if (!want && raf) { env.cancelAnimationFrame(raf); raf = 0 }
    publish()
  }
  function onChange() {
    reduced = env.reducedMotion(); tone = env.tone()
    for (const s of slots.values()) { size(s); still(s) }
    sync()
  }
  function ensureIo() {
    if (io || !env.IntersectionObserver) return
    io = new env.IntersectionObserver((entries) => {
      for (const e of entries) {
        const c = e.target as HTMLCanvasElement
        if (!slots.has(c)) continue
        if (e.isIntersecting) visible.add(c); else visible.delete(c)
      }
      sync()
    }, { rootMargin: '120px 0px' })
    unwatch = env.watch?.(onChange) ?? null
  }

  return {
    /** Paint `canvas` with `painter`: one still frame now, then animated while it is on screen. Returns its removal. */
    register(canvas: HTMLCanvasElement, painter: Painter, opts: RegisterOptions = {}): () => void {
      const s: Slot = { canvas, ctx: canvas.getContext('2d'), painter, scale: 1, opts }
      slots.set(canvas, s)
      size(s); still(s)
      ensureIo()
      if (io) io.observe(canvas); else visible.add(canvas)
      sync()
      return () => {
        if (!slots.delete(canvas)) return
        visible.delete(canvas)
        io?.unobserve(canvas)
        if (!slots.size) { io?.disconnect(); io = null; unwatch?.(); unwatch = null }
        sync()
      }
    },
    /** Repaint one canvas now (a paused preview after a scrub). */
    repaint(canvas: HTMLCanvasElement) { const s = slots.get(canvas); if (s) still(s) },
    resize() { for (const s of slots.values()) { size(s); still(s) } },
    stats,
  }
}
export type VisualScheduler = ReturnType<typeof createVisualScheduler>

let shared: VisualScheduler | null = null
/** The page's one scheduler, made on first use in a browser. */
export function browserScheduler(): VisualScheduler | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  if (shared) return shared
  const mq = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null
  shared = createVisualScheduler({
    IntersectionObserver: typeof IntersectionObserver === 'function' ? IntersectionObserver : undefined,
    requestAnimationFrame: (cb) => window.requestAnimationFrame(cb),
    cancelAnimationFrame: (id) => window.cancelAnimationFrame(id),
    devicePixelRatio: () => window.devicePixelRatio || 1,
    reducedMotion: () => !!mq?.matches || document.documentElement.getAttribute('data-motion') === 'reduced',
    tone: () => readTone(document.documentElement),
    watch: (onChange) => {
      const mo = new MutationObserver(onChange)
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-motion', 'class', 'style'] })
      mq?.addEventListener?.('change', onChange)
      let timer: ReturnType<typeof setTimeout> | undefined
      const onResize = () => { clearTimeout(timer); timer = setTimeout(() => shared?.resize(), 150) }
      window.addEventListener('resize', onResize)
      return () => { mo.disconnect(); mq?.removeEventListener?.('change', onChange); window.removeEventListener('resize', onResize); clearTimeout(timer) }
    },
    publish: (s) => { (window as unknown as { __HUB_DICTIONARY_METRICS__?: SchedulerStats }).__HUB_DICTIONARY_METRICS__ = s },
  })
  return shared
}
