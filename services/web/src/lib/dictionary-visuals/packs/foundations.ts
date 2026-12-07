// Spec 0060: words 1 to 100, drawn by hand. The notebook shows these as live HTML and SVG fed by its own task and note
// data (try-ui.js, pages words and more-words; lab-ui.js, page words-3), not as Canvas 2D routines, so the importer has
// nothing to port. This pack redraws each card's example in Canvas 2D, on the same 220 x 80 box and the same theme
// variables as the ported packs, with fixed sample data in place of the notebook's live counts.
//
// It runs in the kit like a ported pack: it builds a stub card (a number and a bold name) for each word of the page it
// is asked for and hands its routine to card(). packs/index.ts loads it for the draw keys try/... and lab/...
import type { PackScope } from '../kit'

type G = CanvasRenderingContext2D
type RGB = readonly number[]
type Draw = (g: G, s: number) => void
interface StubEl { createEl(tag: string, o?: { cls?: string; text?: string }): StubEl }

const W = 220, H = 80
const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
const TAU = Math.PI * 2

// ---------- the theme: the notebook's variables, answered by the kit from the slate tokens ----------
interface Pal { bg: RGB; bg2: RGB; tx: RGB; mu: RGB; line: RGB; acc: RGB; r: RGB; o: RGB; y: RGB; g: RGB; c: RGB; b: RGB; p: RGB; dark: boolean; ser: RGB[] }
let C: Pal
const k = (c: RGB, a = 1) => `rgba(${c.map((v) => Math.round(Math.max(0, Math.min(255, v)))).join(',')},${a})`

// ---------- drawing kit ----------
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v))
const ease = (x: number) => { const v = clamp(x); return v * v * (3 - 2 * v) }
/** 0 to 1 and back over `p` seconds. */
const wave = (s: number, p: number, o = 0) => (Math.sin(((s / p) + o) * TAU) + 1) / 2
/** 0 to 1 over `p` seconds, then again. */
const saw = (s: number, p: number) => ((s % p) + p) % p / p
/** 0 to 1 over the first 1.4 s of every 5 s, then held whole, so a chart is drawn in full most of the time. */
const grown = (s: number) => ease(saw(s, 5) * 3.5)
const hash = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }

function rr(g: G, x: number, y: number, w: number, h: number, r = 3) {
  const q = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2))
  g.beginPath(); g.moveTo(x + q, y); g.arcTo(x + w, y, x + w, y + h, q); g.arcTo(x + w, y + h, x, y + h, q)
  g.arcTo(x, y + h, x, y, q); g.arcTo(x, y, x + w, y, q); g.closePath()
}
function box(g: G, x: number, y: number, w: number, h: number, fill: string | null, stroke: string | null = null, r = 3) {
  rr(g, x, y, w, h, r)
  if (fill) { g.fillStyle = fill; g.fill() }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.stroke() }
}
function text(g: G, s: string, x: number, y: number, size = 9, c: string = k(C.tx), align: CanvasTextAlign = 'left', weight = '', font = SANS) {
  g.font = `${weight ? weight + ' ' : ''}${size}px ${font}`; g.textAlign = align; g.textBaseline = 'middle'; g.fillStyle = c; g.fillText(s, x, y)
}
function line(g: G, x1: number, y1: number, x2: number, y2: number, c: string, w = 1) {
  g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke()
}
function dot(g: G, x: number, y: number, r: number, fill: string, stroke: string | null = null) {
  g.beginPath(); g.arc(x, y, Math.max(0, r), 0, TAU); g.fillStyle = fill; g.fill()
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1; g.stroke() }
}
function arrow(g: G, x1: number, y1: number, x2: number, y2: number, c: string, w = 1) {
  line(g, x1, y1, x2, y2, c, w)
  const a = Math.atan2(y2 - y1, x2 - x1)
  g.fillStyle = c; g.beginPath(); g.moveTo(x2, y2)
  g.lineTo(x2 - 5 * Math.cos(a - 0.45), y2 - 5 * Math.sin(a - 0.45)); g.lineTo(x2 - 5 * Math.cos(a + 0.45), y2 - 5 * Math.sin(a + 0.45)); g.closePath(); g.fill()
}
function poly(g: G, pts: number[][], stroke: string | null, fill: string | null = null, w = 1.5) {
  g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)))
  if (fill) { g.fillStyle = fill; g.closePath(); g.fill() }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = w; g.lineJoin = 'round'; g.stroke() }
}
function wedge(g: G, cx: number, cy: number, r0: number, r1: number, a0: number, a1: number, fill: string) {
  g.beginPath(); g.arc(cx, cy, r1, a0, a1); g.arc(cx, cy, r0, a1, a0, true); g.closePath(); g.fillStyle = fill; g.fill()
}
/** The notebook's wire(): tiles on a 12 x 8 grid; a tile marked hi is the accent's. */
function wire(g: G, tiles: (number | string)[][], x0 = 10, y0 = 4, w = 200, h = 72, pulse = -1) {
  const cw = w / 12, ch = h / 8
  tiles.forEach(([x, y, tw, th, hi], i) => {
    const on = hi === 'hi', lit = i === pulse
    box(g, x0 + (x as number) * cw + 1.5, y0 + (y as number) * ch + 1.5, (tw as number) * cw - 3, (th as number) * ch - 3,
      on ? k(C.acc, lit ? 0.5 : 0.32) : k(C.tx, lit ? 0.16 : 0.07), on ? k(C.acc, 0.9) : k(C.line), 3)
  })
}
/** A line through `vals`, scaled into the box; returns its points. */
function spark(g: G, vals: number[], x: number, y: number, w: number, h: number, c: string, lw = 1.5, lo = Math.min(...vals), hi = Math.max(...vals)) {
  const P = vals.map((v, i) => [x + (i * w) / Math.max(1, vals.length - 1), y + h - ((v - lo) / Math.max(1e-9, hi - lo)) * h])
  poly(g, P, c, null, lw)
  return P
}
/** The notebook's nodes(): small labelled boxes joined by lines; `hot` ones in the accent. */
function nodes(g: G, ns: [number, number, string?][], edges: number[][], hot: number[] = [], wide = 34) {
  for (const [a, z] of edges) { const A = ns[a], Z = ns[z]; line(g, A[0], A[1], Z[0], Z[1], hot.includes(a) && hot.includes(z) ? k(C.acc) : k(C.mu, 0.7), 1.2) }
  ns.forEach(([x, y, t], i) => {
    const on = hot.includes(i)
    box(g, x - wide / 2, y - 8, wide, 16, on ? k(C.acc, 0.35) : k(C.bg2), on ? k(C.acc) : k(C.mu, 0.8), 3)
    if (t) text(g, t, x, y + 0.5, 8, k(C.tx), 'center')
  })
}
/** The notebook's t-chain: pills joined by arrows, the lit one stepping along. */
function chain(g: G, labels: string[], y: number, s: number, size = 8) {
  g.font = `${size}px ${SANS}`
  const ws = labels.map((l) => g.measureText(l).width + 10), gap = 12
  const total = ws.reduce((a, b) => a + b, 0) + gap * (labels.length - 1)
  let x = (W - total) / 2
  const lit = Math.floor(s / 0.9) % labels.length
  labels.forEach((l, i) => {
    if (i) arrow(g, x - gap + 2, y, x - 2, y, k(C.mu), 1)
    box(g, x, y - 8, ws[i], 16, i === lit ? k(C.acc, 0.35) : k(C.bg2), i === lit ? k(C.acc) : k(C.line), 8)
    text(g, l, x + ws[i] / 2, y + 0.5, size, k(C.tx), 'center')
    x += ws[i] + gap
  })
}
function caption(g: G, s: string, y = 74) { text(g, s, W / 2, y, 8, k(C.mu), 'center') }
const DAYS14 = [3, 5, 4, 7, 6, 9, 5, 8, 11, 7, 10, 12, 9, 13]

// ---------- the words ----------
const PAGES: Record<string, [number, string, Draw][]> = {
  words: [
    // Page layouts
    [1, 'Bento grid', (g, s) => { wire(g, [[0, 0, 6, 5, 'hi'], [6, 0, 3, 2], [9, 0, 3, 2], [6, 2, 6, 3], [0, 5, 4, 3], [4, 5, 8, 3]], 10, 4, 200, 72, Math.floor(s / 0.8) % 6); text(g, 'hero', 60, 34, 9, k(C.tx), 'center', '600') }],
    [2, 'Stratified layout', (g, s) => {
      wire(g, [[0, 0, 3, 2, 'hi'], [3, 0, 3, 2, 'hi'], [6, 0, 3, 2, 'hi'], [9, 0, 3, 2, 'hi'], [0, 2, 12, 3], [0, 5, 12, 3]])
      const v = ['42', '7', '93%', '+12']
      v.forEach((n, i) => text(g, n, 10 + 200 * (i * 3 + 1.5) / 12, 13, 10, k(C.tx), 'center', '700'))
      spark(g, DAYS14.map((d, i) => d + Math.sin(s * 1.5 + i) * 1.2), 18, 26, 184, 18, k(C.acc))
      for (let i = 0; i < 3; i++) box(g, 18, 60 + i * 5 - 2, 60 + 50 * hash(i + 1), 2.5, k(C.mu, 0.5), null, 1)
    }],
    [3, 'Screenfit', (g, s) => {
      box(g, 8, 3, 204, 74, null, k(C.acc, 0.6 + 0.4 * wave(s, 2)), 5)
      wire(g, [[0, 0, 4, 8], [4, 0, 8, 4], [4, 4, 8, 4]], 10, 5, 200, 70)
      spark(g, DAYS14, 82, 14, 116, 18, k(C.acc))
      for (let i = 0; i < 6; i++) box(g, 18, 12 + i * 10, 44, 4, k(C.mu, 0.45), null, 2)
      for (let i = 0; i < 4; i++) box(g, 82 + i * 30, 56 - 12 * hash(i + 3), 20, 12 * hash(i + 3) + 12, k(C.b, 0.7), null, 2)
      text(g, 'no scroll', 205, 72, 8, k(C.acc, 0.6 + 0.4 * wave(s, 2)), 'right', '600')
    }],
    [4, 'Tabs', (g, s) => {
      const on = Math.floor(s / 1.4) % 3, names = ['Flow', 'Board', 'List']
      names.forEach((n, i) => { box(g, 14 + i * 58, 8, 54, 18, i === on ? k(C.acc, 0.3) : k(C.bg2), i === on ? k(C.acc) : k(C.line), 4); text(g, n, 41 + i * 58, 17.5, 9, i === on ? k(C.tx) : k(C.mu), 'center', i === on ? '600' : '') })
      line(g, 10, 28, 210, 28, k(C.line)); line(g, 14 + on * 58, 28, 68 + on * 58, 28, k(C.acc), 2)
      box(g, 14, 33, 192, 42, k(C.bg2, 0.6), k(C.line), 4)
      if (on === 0) { chain(g, ['in', 'work', 'out'], 54, 0) } else if (on === 1) { for (let c = 0; c < 3; c++) for (let r = 0; r < 3 - c; r++) box(g, 26 + c * 62, 39 + r * 11, 44, 8, k(C.ser[c], 0.6), null, 2) } else { for (let r = 0; r < 4; r++) { box(g, 22, 39 + r * 9, 5, 5, k(C.acc, 0.7), null, 1); box(g, 32, 40 + r * 9, 90 + 60 * hash(r), 3, k(C.mu, 0.5), null, 1) } }
    }],
    [5, 'Drill-down', (g, s) => {
      const lvl = Math.floor(s / 1.1) % 3, parts = ['Projects', 'Hub', 'Task']
      let x = 14
      g.font = `10px ${SANS}`
      parts.slice(0, lvl + 1).forEach((p, i) => { if (i) { text(g, '›', x + 3, 14, 10, k(C.mu), 'center'); x += 10 } const w = g.measureText(p).width; text(g, p, x, 14, 10, i === lvl ? k(C.tx) : k(C.acc), 'left', i === lvl ? '600' : ''); if (i < lvl) line(g, x, 19, x + w, 19, k(C.acc, 0.6)); x += w + 4 })
      const n = [6, 4, 3][lvl]
      for (let i = 0; i < n; i++) { const yy = 28 + i * (48 / n); box(g, 14 + lvl * 8, yy, 192 - lvl * 16, 48 / n - 3, i === 0 ? k(C.acc, 0.25) : k(C.bg2), k(C.line), 3); text(g, '›', 200 - lvl * 8, yy + (48 / n - 3) / 2, 9, k(C.mu), 'right') }
    }],
    [6, 'Details on demand', (g, s) => {
      const open = ease(wave(s, 3.2, -0.25) * 1.6 - 0.3)
      box(g, 14, 8, 192, 18, k(C.bg2), k(C.line), 4)
      g.save(); g.translate(24, 17); g.rotate(open * Math.PI / 2); g.fillStyle = k(C.acc); g.beginPath(); g.moveTo(-3, -4); g.lineTo(4, 0); g.lineTo(-3, 4); g.closePath(); g.fill(); g.restore()
      text(g, '12 open tasks', 34, 17.5, 10, k(C.tx), 'left', '600')
      text(g, open > 0.5 ? 'hide' : 'show', 200, 17.5, 8, k(C.mu), 'right')
      const h = 46 * open
      if (h > 2) { box(g, 14, 28, 192, h, k(C.bg2, 0.5), k(C.line), 4); g.save(); g.beginPath(); g.rect(14, 28, 192, h); g.clip(); for (let i = 0; i < 4; i++) { dot(g, 26, 37 + i * 10, 2, k(C.ser[i])); box(g, 34, 35 + i * 10, 70 + 80 * hash(i + 9), 4, k(C.mu, 0.45), null, 2) } g.restore() }
    }],
    [7, 'Multi-column', (g, s) => {
      for (let c = 0; c < 3; c++) {
        const x = 12 + c * 67
        box(g, x, 6, 62, 68, k(C.bg2, 0.6), k(C.line), 4)
        box(g, x + 6, 12, 28, 5, k(C.acc, 0.8), null, 2)
        for (let r = 0; r < 6; r++) { const lit = (Math.floor(s / 0.5) % 18) === c * 6 + r; box(g, x + 6, 24 + r * 8, 50 - 18 * hash(c * 7 + r), 3.5, lit ? k(C.acc) : k(C.mu, 0.5), null, 2) }
      }
    }],
    [8, 'Card view', (g, s) => {
      const items: [string, string, RGB][] = [['Hub', 'deploy web app', C.g], ['Notes', 'tidy the inbox', C.b], ['Tasks', 'review queue', C.o]]
      items.forEach(([t, d, c], i) => {
        const lift = i === Math.floor(s / 1.2) % 3 ? -3 : 0, x = 10 + i * 68
        box(g, x, 10 + lift, 64, 60, k(C.bg2), lift ? k(C.acc) : k(C.line), 5)
        box(g, x, 10 + lift, 64, 5, k(c, 0.9), null, 2)
        text(g, t, x + 6, 24 + lift, 10, k(C.tx), 'left', '700')
        text(g, d, x + 6, 37 + lift, 7.5, k(C.mu))
        for (let r = 0; r < 2; r++) box(g, x + 6, 48 + r * 8 + lift, 30 + 20 * hash(i * 3 + r), 3.5, k(C.mu, 0.4), null, 2)
      })
    }],
    // Numbers and charts
    [9, 'Stat tile', (g, s) => {
      box(g, 50, 6, 120, 68, k(C.bg2), k(C.line), 6)
      const n = Math.round(30 + 12 * ease(saw(s, 4) * 2))
      text(g, String(n), 110, 34, 30, k(C.tx), 'center', '700')
      text(g, 'open tasks', 110, 60, 9, k(C.mu), 'center')
    }],
    [10, 'Trend arrow', (g, s) => {
      box(g, 40, 6, 140, 68, k(C.bg2), k(C.line), 6)
      text(g, '128', 100, 32, 28, k(C.tx), 'right', '700')
      const up = ease(saw(s, 2.4) * 2)
      g.globalAlpha = 0.4 + 0.6 * up
      text(g, '▲', 116, 32 - 4 * up, 14, k(C.g), 'center')
      text(g, '+12%', 128, 32, 11, k(C.g), 'left', '700')
      g.globalAlpha = 1
      text(g, 'notes this week vs last', 110, 60, 8.5, k(C.mu), 'center')
    }],
    [11, 'Sparkline', (g, s) => {
      const n = 14, P = spark(g, DAYS14, 22, 16, 176, 44, k(C.acc), 1.8)
      const i = Math.floor(s / 0.35) % n, [x, y] = P[i]
      dot(g, P[n - 1][0], P[n - 1][1], 3, k(C.acc))
      dot(g, x, y, 4, k(C.acc, 0.35)); dot(g, x, y, 2, k(C.tx))
      text(g, String(DAYS14[i]), x, y - 9, 8, k(C.tx), 'center', '600')
      caption(g, 'notes a day, last 14 days')
    }],
    [12, 'Progress bar', (g, s) => {
      const f = 0.15 + 0.7 * ease(saw(s, 4) * 1.4)
      box(g, 18, 26, 184, 16, k(C.tx, 0.08), k(C.line), 8)
      if (f > 0.02) box(g, 18, 26, 184 * f, 16, k(C.acc, 0.85), null, 8)
      text(g, `${Math.round(f * 100)}%`, 110, 34.5, 9, k(C.tx), 'center', '700')
      caption(g, `${Math.round(f * 40)} of 40 tasks done`, 58)
    }],
    [13, 'Progress ring', (g, s) => {
      const f = 0.72 * grown(s), cx = 110, cy = 40
      g.lineCap = 'round'; g.lineWidth = 9
      g.strokeStyle = k(C.tx, 0.1); g.beginPath(); g.arc(cx, cy, 28, 0, TAU); g.stroke()
      if (f > 0.005) { g.strokeStyle = k(C.acc); g.beginPath(); g.arc(cx, cy, 28, -Math.PI / 2, -Math.PI / 2 + f * TAU); g.stroke() }
      g.lineCap = 'butt'
      text(g, `${Math.round(f * 100)}%`, cx, cy + 1, 13, k(C.tx), 'center', '700')
      text(g, 'done', 160, 40, 9, k(C.mu))
    }],
    [14, 'Stacked bar', (g, s) => {
      const parts: [string, number, RGB][] = [['done', 14, C.g], ['doing', 6, C.b], ['ready', 9, C.c], ['waiting', 4, C.y], ['blocked', 3, C.r]]
      const tot = parts.reduce((a, p) => a + p[1], 0), grow = grown(s)
      let x = 14
      parts.forEach(([, v, c], i) => { const w = (192 * v) / tot * grow; if (w > 0.5) box(g, x, 22, w, 20, k(c, 0.85), null, i === 0 || i === parts.length - 1 ? 4 : 0); if (grow > 0.95 && w > 26) text(g, String(v), x + w / 2, 32.5, 9, k(C.bg), 'center', '700'); x += w })
      parts.forEach(([n, , c], i) => { dot(g, 22 + i * 40, 58, 3, k(c)); text(g, n, 28 + i * 40, 58.5, 7.5, k(C.mu)) })
    }],
    [15, 'Heatmap', (g, s) => {
      const sweep = Math.floor(s / 0.12) % 56
      for (let c = 0; c < 8; c++) for (let r = 0; r < 7; r++) {
        const i = c * 7 + r, v = hash(i * 3.1), on = i <= sweep
        box(g, 52 + c * 15, 6 + r * 9.5, 13, 8, on ? k(C.acc, 0.12 + 0.88 * v * v) : k(C.tx, 0.06), null, 2)
      }
      ;['M', 'W', 'F'].forEach((d, i) => text(g, d, 44, 10 + (i * 2 + 1) * 9.5, 7.5, k(C.mu), 'right'))
      text(g, 'less', 176, 70, 7, k(C.mu), 'right'); for (let i = 0; i < 4; i++) box(g, 180 + i * 7, 66, 6, 6, k(C.acc, 0.2 + i * 0.27), null, 1)
    }],
    [16, 'Small multiples', (g, s) => {
      const names = ['research', 'handbook', 'tasks', 'atomic'], hi = 14
      names.forEach((n, i) => {
        const x = 8 + (i % 2) * 104, y = 3 + Math.floor(i / 2) * 39
        box(g, x, y, 100, 36, k(C.bg2, 0.6), k(C.line), 4)
        text(g, n, x + 5, y + 8, 7.5, k(C.mu))
        const vals = DAYS14.map((d, j) => clamp(d * (0.4 + 0.3 * i) + 3 * Math.sin(j * (i + 1) * 0.7 + s * 1.2), 0, hi))
        spark(g, vals, x + 6, y + 14, 88, 18, k(C.ser[i]), 1.4, 0, hi)
      })
    }],
    [17, 'Treemap', (g, s) => {
      const T: [number, number, number, number, string, RGB][] = [[0, 0, 0.46, 1, 'notes', C.g], [0.46, 0, 0.32, 0.6, 'tasks', C.b], [0.78, 0, 0.22, 0.6, 'docs', C.o], [0.46, 0.6, 0.22, 0.4, 'logs', C.p], [0.68, 0.6, 0.18, 0.4, 'api', C.c], [0.86, 0.6, 0.14, 0.4, '', C.y]]
      const lit = Math.floor(s / 0.9) % T.length
      T.forEach(([x, y, w, h, n, c], i) => { box(g, 10 + x * 200 + 1, 5 + y * 70 + 1, w * 200 - 2, h * 70 - 2, k(c, i === lit ? 0.95 : 0.6), i === lit ? k(C.tx) : null, 3); if (n) text(g, n, 10 + x * 200 + 6, 5 + y * 70 + 10, 9, k(C.bg), 'left', '700') })
    }],
    // Time
    [18, 'Timeline', (g, s) => {
      line(g, 10, 36, 210, 36, k(C.mu), 1.5)
      const v = [2, 5, 0, 8, 3, 6, 4], days = ['01', '02', '03', '04', '05', '06', '07'], now = Math.floor(s / 0.7) % 7
      v.forEach((n, i) => { const x = 22 + i * 30; dot(g, x, 36, n ? Math.min(9, 2.5 + Math.sqrt(n) * 2) : 3, n ? k(C.acc, i === now ? 1 : 0.6) : k(C.bg2), n ? null : k(C.mu)); text(g, days[i], x, 58, 8, k(C.mu), 'center'); if (i === now) text(g, `${n} notes`, x, 16, 8, k(C.tx), 'center', '600') })
    }],
    [19, 'Gantt chart', (g, s) => {
      const bars: [number, number, number, string, boolean][] = [[0, 5, 0, 'Plan', true], [3, 5, 1, 'Build', false], [6, 4, 2, 'Test', false], [8, 4, 3, 'Ship', true]]
      for (let c = 0; c < 12; c += 3) { line(g, 44 + c * 13.5, 6, 44 + c * 13.5, 72, k(C.line)); text(g, `W${c / 3 + 1}`, 50 + c * 13.5, 76, 7, k(C.mu), 'left') }
      bars.forEach(([x, w, r, n, hi]) => { text(g, n, 8, 13 + r * 16, 8, k(C.mu)); box(g, 44 + x * 13.5, 7 + r * 16, w * 13.5, 11, hi ? k(C.acc, 0.85) : k(C.b, 0.7), null, 3) })
      const px = 44 + saw(s, 6) * 162; line(g, px, 4, px, 72, k(C.r), 1.5); dot(g, px, 4, 2.5, k(C.r))
    }],
    [20, 'Now / Next / Later', (g, s) => {
      const cols: [string, number, RGB][] = [['Now', 3, C.g], ['Next', 5, C.b], ['Later', 8, C.mu]]
      cols.forEach(([n, v, c], i) => {
        const x = 10 + i * 68
        box(g, x, 5, 64, 70, k(C.bg2, 0.6), k(C.line), 5)
        text(g, n, x + 6, 15, 10, k(C.tx), 'left', '700'); text(g, String(v), x + 58, 15, 10, k(c), 'right', '700')
        for (let r = 0; r < Math.min(4, v); r++) box(g, x + 6, 25 + r * 12, 52, 9, k(c, i === Math.floor(s / 1.1) % 3 && r === 0 ? 0.8 : 0.35), null, 3)
      })
    }],
    [21, 'Calendar view', (g, s) => {
      const off = 3, dim = 30, due = new Set([9, 17, 24]), today = 1 + Math.floor(s / 0.25) % dim
      ;['S', 'M', 'T', 'W', 'T', 'F', 'S'].forEach((d, i) => text(g, d, 58 + i * 16, 6, 7, k(C.mu), 'center'))
      for (let d = 1; d <= dim; d++) {
        const i = d - 1 + off, x = 51 + (i % 7) * 16, y = 11 + Math.floor(i / 7) * 13.5
        box(g, x, y, 14, 12, due.has(d) ? k(C.o, 0.8) : d === today ? k(C.acc, 0.6) : k(C.tx, 0.06), null, 2)
        text(g, String(d), x + 7, y + 6.5, 7, due.has(d) ? k(C.bg) : k(C.tx, 0.8), 'center')
      }
      text(g, 'due', 172, 30, 8, k(C.o), 'left', '600')
    }],
    // Boards and maps
    [22, 'Kanban board', (g, s) => {
      const cols = ['Todo', 'Doing', 'Done'], cs = [C.c, C.b, C.g], counts = [3, 2, 2]
      cols.forEach((n, i) => { const x = 10 + i * 68; box(g, x, 4, 64, 72, k(C.bg2, 0.6), k(C.line), 5); text(g, n, x + 6, 13, 9, k(C.tx), 'left', '700'); for (let r = 0; r < counts[i]; r++) box(g, x + 5, 22 + r * 14, 54, 11, k(cs[i], 0.45), null, 3) })
      const f = saw(s, 3.6), step = f < 0.5 ? 0 : 1, m = ease((f % 0.5) * 2.4)
      const x = 15 + (step + m) * 68, y = 22 + 3 * 14 - (step ? 14 : 0) * m
      box(g, x, y, 54, 11, k(C.acc, 0.9), k(C.tx, 0.6), 3)
    }],
    [23, 'Swimlanes', (g, s) => {
      const lanes: [string, RGB, number[]][] = [['Owner', C.o, [0, 2]], ['Agents', C.b, [1, 2, 3]], ['Team', C.p, [0, 3]]]
      ;['ready', 'doing', 'review', 'done'].forEach((c, i) => text(g, c, 76 + i * 37, 6, 7, k(C.mu), 'center'))
      lanes.forEach(([n, c, at], r) => {
        const y = 12 + r * 22
        box(g, 6, y, 208, 20, k(C.bg2, r % 2 ? 0.3 : 0.6), k(C.line), 3)
        text(g, n, 12, y + 10.5, 8.5, k(C.tx), 'left', '600')
        at.forEach((a, j) => { const slide = r === 1 && j === 0 ? ease(wave(s, 4)) * 37 : 0; box(g, 60 + a * 37 + slide, y + 4, 32, 12, k(c, 0.75), null, 3) })
      })
    }],
    [24, 'Tech tree', (g, s) => {
      const n = [[14, 32], [72, 12], [72, 52], [132, 32], [182, 32]]
      const phase = [['done', 'done', 'ready', 'lock', 'lock'], ['done', 'done', 'done', 'ready', 'lock'], ['done', 'done', 'done', 'done', 'ready']][Math.floor(s / 1.6) % 3]
      const state = (i: number) => phase[i]
      for (const [a, z] of [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4]]) arrow(g, n[a][0] + 26, n[a][1] + 8, n[z][0] - 1, n[z][1] + 8, state(z) === 'lock' ? k(C.mu, 0.5) : k(C.acc), 1.2)
      n.forEach(([x, y], i) => { const st = state(i); box(g, x, y, 26, 16, st === 'done' ? k(C.acc, 0.85) : st === 'ready' ? k(C.y, 0.3) : k(C.bg2), st === 'ready' ? k(C.y) : st === 'lock' ? k(C.mu, 0.6) : null, 4); if (st === 'lock') { box(g, x + 9, y + 7, 8, 6, k(C.mu), null, 1); g.strokeStyle = k(C.mu); g.lineWidth = 1.2; g.beginPath(); g.arc(x + 13, y + 7, 2.5, Math.PI, 0); g.stroke() } else text(g, st === 'done' ? '✓' : '◆', x + 13, y + 8.5, 8, st === 'done' ? k(C.bg) : k(C.tx), 'center') })
      ;['done', 'ready', 'locked'].forEach((t, i) => text(g, t, 30 + i * 60, 76, 7.5, k([C.acc, C.y, C.mu][i]), 'center'))
    }],
    [25, 'Metro map', (g, s) => {
      g.lineCap = 'round'; g.lineJoin = 'round'
      poly(g, [[8, 16], [92, 16], [112, 38], [212, 38]], k(C.g), null, 5); poly(g, [[8, 62], [92, 62], [112, 38]], k(C.o), null, 5)
      g.lineCap = 'butt'
      for (const x of [32, 62]) { dot(g, x, 16, 4, k(C.bg), k(C.tx)); dot(g, x, 62, 4, k(C.bg), k(C.tx)) }
      dot(g, 112, 38, 8, k(C.bg), k(C.tx)); dot(g, 112, 38, 3, k(C.tx)); dot(g, 168, 38, 4, k(C.bg), k(C.tx))
      text(g, 'gate', 112, 54, 8, k(C.tx), 'center', '600'); text(g, 'Web', 8, 7, 8, k(C.g)); text(g, 'API', 8, 73, 8, k(C.o))
      const f = saw(s, 4), x = f < 0.5 ? 8 + f * 2 * 84 : 92 + (f - 0.5) * 2 * 120, y = f < 0.5 ? 16 : x < 112 ? 16 + (x - 92) * 1.1 : 38
      dot(g, x, y, 3, k(C.y))
    }],
    [26, 'Table', (g, s) => {
      const rows = [['Task', 'State', 'When'], ['Deploy', 'doing', 'Now'], ['Review', 'ready', 'Next'], ['Tidy', 'waiting', 'Later']]
      const lit = 1 + Math.floor(s / 1) % 3
      rows.forEach((r, i) => { const y = 6 + i * 17; if (i === lit) box(g, 10, y, 200, 16, k(C.acc, 0.18), null, 2); if (i) line(g, 10, y, 210, y, k(C.line)); r.forEach((c, j) => text(g, c, 16 + j * 68, y + 8.5, 9, i ? k(C.tx) : k(C.mu), 'left', i ? '' : '700')) })
      box(g, 10, 6, 200, 68, null, k(C.line), 3)
    }],
    // Writing patterns
    [27, 'Bottom line up front', (g, s) => {
      box(g, 10, 6, 200, 22, k(C.acc, 0.22), k(C.acc), 4)
      text(g, '2 asks need you; 5 tasks are moving.', 18, 17.5, 9, k(C.tx), 'left', '700')
      for (let i = 0; i < 4; i++) box(g, 18, 38 + i * 9, 150 - i * 20 * hash(i + 2), 4, k(C.mu, 0.35 - i * 0.05), null, 2)
      g.globalAlpha = wave(s, 1.6); text(g, 'answer first', 205, 38, 7.5, k(C.acc), 'right'); g.globalAlpha = 1
    }],
    [28, 'Inverted pyramid', (g, s) => {
      poly(g, [[40, 6], [180, 6], [110, 76]], k(C.line), k(C.tx, 0.05))
      const lvl = Math.floor(s / 1) % 3
      const bands: [number, number, string][] = [[6, 26, 'answer'], [26, 46, 'why'], [46, 66, 'detail']]
      bands.forEach(([y0, y1, t], i) => { const hw0 = 70 * (1 - (y0 - 6) / 70), hw1 = 70 * (1 - (y1 - 6) / 70); poly(g, [[110 - hw0, y0], [110 + hw0, y0], [110 + hw1, y1], [110 - hw1, y1]], null, k(C.acc, i === lvl ? 0.55 : 0.15 + 0.15 * (2 - i))); text(g, t, 110, (y0 + y1) / 2, 9 - i, k(C.tx), 'center', i === 0 ? '700' : '') })
    }],
    [29, 'Callout', (g, s) => {
      for (let i = 0; i < 2; i++) box(g, 14, 6 + i * 7, 180 - i * 40, 3.5, k(C.mu, 0.35), null, 2)
      const pulse = wave(s, 2)
      box(g, 14, 24, 192, 32, k(C.b, 0.18 + 0.08 * pulse), null, 4); box(g, 14, 24, 4, 32, k(C.b), null, 2)
      text(g, 'ⓘ', 28, 35, 10, k(C.b), 'center'); text(g, 'Note', 38, 35, 9, k(C.b), 'left', '700'); text(g, 'One point, set apart.', 38, 47, 9, k(C.tx))
      for (let i = 0; i < 2; i++) box(g, 14, 64 + i * 7, 170 - i * 50, 3.5, k(C.mu, 0.35), null, 2)
    }],
    [30, 'Feed', (g, s) => {
      const items: [string, string][] = [['Deploy finished', '1m'], ['Note added: Hub', '4m'], ['Task moved to Done', '12m'], ['Review requested', '1h'], ['Backup ran', '2h']]
      const sh = ease(saw(s, 3) * 3) * 15
      g.save(); g.beginPath(); g.rect(8, 4, 204, 72); g.clip()
      items.forEach(([t, a], i) => { const y = 4 + (i - 1) * 15 + sh; const fresh = i === 0; box(g, 10, y, 200, 13, fresh ? k(C.acc, 0.2) : null, null, 3); dot(g, 18, y + 6.5, 2.5, fresh ? k(C.acc) : k(C.mu, 0.6)); text(g, t, 26, y + 7, 8.5, k(C.tx)); text(g, a, 205, y + 7, 8, k(C.mu), 'right') })
      g.restore()
    }],
    [31, 'Annotation', (g, s) => {
      const P = spark(g, DAYS14, 14, 26, 192, 42, k(C.acc), 1.6)
      const mx = DAYS14.indexOf(Math.max(...DAYS14)), [x, y] = P[mx], a = ease(wave(s, 3) * 1.5)
      dot(g, x, y, 3.5, k(C.o))
      g.globalAlpha = a; g.setLineDash([2, 2]); line(g, x, y - 4, x - 30, 14, k(C.o)); g.setLineDash([])
      text(g, 'busiest day: 13 notes', x - 32, 10, 8.5, k(C.o), 'right', '600'); g.globalAlpha = 1
    }],
    [32, 'Last-updated stamp', (g, s) => {
      box(g, 10, 6, 200, 50, k(C.bg2, 0.6), k(C.line), 4)
      spark(g, DAYS14, 20, 14, 180, 30, k(C.acc))
      const sec = Math.floor(s) % 60
      dot(g, 20, 68, 3, k(C.g, 0.5 + 0.5 * wave(s, 1)))
      text(g, `Read 09:41:${String(sec).padStart(2, '0')} · live`, 28, 68.5, 9, k(C.mu), 'left', '', MONO)
    }],
    [33, 'Semantic colour', (g, s) => {
      const pills: [string, RGB][] = [['ready', C.g], ['waiting', C.y], ['blocked', C.r]]
      const lit = Math.floor(s / 1) % 3
      pills.forEach(([n, c], i) => { const x = 16 + i * 66; box(g, x, 26, 58, 22, k(c, i === lit ? 0.4 : 0.2), k(c), 11); dot(g, x + 12, 37, 4, k(c)); text(g, n, x + 20, 37.5, 9, k(C.tx), 'left', '600') })
      text(g, 'go', 45, 60, 8, k(C.mu), 'center'); text(g, 'wait', 111, 60, 8, k(C.mu), 'center'); text(g, 'stuck', 177, 60, 8, k(C.mu), 'center')
    }],
  ],
  'more-words': [
    // Plan and dependency diagrams
    [34, 'PERT chart', (g, s) => {
      const hot = [[0, 1, 3, 4], [0, 2, 3, 4]][Math.floor(s / 1.5) % 2]
      nodes(g, [[26, 40, 'A 2d'], [84, 18, 'B 3d'], [84, 62, 'C 1d'], [146, 40, 'D 2d'], [194, 40, 'end']], [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4]], hot)
    }],
    [35, 'Critical path', (g, s) => {
      const ns: [number, number, string][] = [[24, 40, 'A'], [74, 16, 'B'], [74, 64, 'C'], [126, 16, 'D'], [126, 64, 'E'], [190, 40, 'end']]
      const crit = [0, 1, 3, 5], step = Math.floor(s / 0.6) % (crit.length + 2)
      nodes(g, ns, [[0, 1], [0, 2], [1, 3], [2, 4], [3, 5], [4, 5]], crit.slice(0, step), 26)
      text(g, '9d longest', 110, 40, 9, k(C.acc), 'center', '700')
    }],
    [36, 'Prerequisite tree', (g, s) => {
      const lit = Math.floor(s / 0.8) % 4
      const hot = [[3, 4], [3, 4, 1], [3, 4, 1, 5, 2], [3, 4, 1, 5, 2, 0]][lit]
      nodes(g, [[110, 12, 'goal'], [62, 40, 'step'], [158, 40, 'step'], [34, 68, 'do'], [90, 68, 'do'], [158, 68, 'do']], [[1, 0], [2, 0], [3, 1], [4, 1], [5, 2]], hot)
    }],
    [37, 'Goal tree', (g, s) => {
      const lit = Math.floor(s / 0.9) % 3
      nodes(g, [[110, 12, 'goal'], [40, 40, 'CSF'], [110, 40, 'CSF'], [180, 40, 'CSF'], [40, 68, 'NC'], [110, 68, 'NC'], [180, 68, 'NC']], [[1, 0], [2, 0], [3, 0], [4, 1], [5, 2], [6, 3]], [0, lit + 1, lit + 4])
    }],
    [38, 'Logic model', (g, s) => { chain(g, ['inputs', 'activities', 'outputs', 'outcomes', 'impact'], 40, s, 7.5); caption(g, 'how work leads to a result', 66) }],
    [39, 'Impact map', (g, s) => {
      const lit = Math.floor(s / 0.7) % 4, hot = [[0], [0, 1], [0, 1, 3], [0, 1, 3, 5]][lit]
      nodes(g, [[24, 40, 'why'], [78, 20, 'who'], [78, 60, 'who'], [136, 20, 'how'], [136, 60, 'how'], [192, 20, 'what'], [192, 60, 'what']], [[0, 1], [0, 2], [1, 3], [2, 4], [3, 5], [4, 6]], hot)
    }],
    [40, 'User story map', (g, s) => {
      wire(g, [[0, 0, 3, 1.5, 'hi'], [3, 0, 3, 1.5, 'hi'], [6, 0, 3, 1.5, 'hi'], [9, 0, 3, 1.5, 'hi'], [0, 2.5, 3, 1.2], [3, 2.5, 3, 1.2], [6, 2.5, 3, 1.2], [0, 4.5, 3, 1.2], [6, 4.5, 3, 1.2], [9, 4.5, 3, 1.2], [3, 6.5, 3, 1.2]], 10, 4, 200, 72)
      const y = 4 + (2.25 + 2 * (Math.floor(s / 1.2) % 3)) * 9
      g.setLineDash([4, 3]); line(g, 8, y, 212, y, k(C.o), 1.2); g.setLineDash([])
      text(g, 'release', 212, y - 4, 7, k(C.o), 'right')
    }],
    [41, 'Wardley map', (g, s) => {
      line(g, 10, 68, 212, 68, k(C.mu)); line(g, 10, 4, 10, 68, k(C.mu))
      const drift = wave(s, 5) * 30
      const P: [number, number, string][] = [[160, 12, 'user'], [118, 30, 'app'], [74 + drift, 48, 'cluster'], [186, 56, 'power']]
      for (const [a, z] of [[0, 1], [1, 2], [2, 3]]) line(g, P[a][0], P[a][1], P[z][0], P[z][1], k(C.mu, 0.7))
      P.forEach(([x, y, t], i) => { dot(g, x, y, 4, i === 2 ? k(C.o) : k(C.bg), k(C.tx)); text(g, t, x + 7, y, 8, k(C.tx)) })
      text(g, 'new', 14, 75, 7.5, k(C.mu)); text(g, 'commodity', 212, 75, 7.5, k(C.mu), 'right'); text(g, 'visible', 14, 8, 7, k(C.mu))
    }],
    [42, 'Dependency matrix', (g, s) => {
      const n = 7, cs = 9.5, x0 = 76, y0 = 6, names = ['Web', 'API', 'DB', 'Auth', 'Jobs', 'Mail', 'Logs']
      const need = (i: number, j: number) => i !== j && hash(i * 7 + j) > (j > i ? 0.86 : 0.55)
      const scan = Math.floor(s / 0.4) % n
      for (let i = 0; i < n; i++) { text(g, names[i], x0 - 4, y0 + i * cs + 5, 7, i === scan ? k(C.tx) : k(C.mu), 'right'); for (let j = 0; j < n; j++) box(g, x0 + j * cs, y0 + i * cs, cs - 1, cs - 1, i === j ? k(C.mu, 0.6) : need(i, j) ? (j > i ? k(C.r, 0.85) : k(C.acc, i === scan ? 1 : 0.7)) : k(C.tx, i === scan ? 0.12 : 0.05), null, 1) }
      text(g, 'above: loop', 150, 74, 7.5, k(C.r))
    }],
    [43, 'Capability heat map', (g, s) => {
      const a = ['Web', 'API', 'Docs', 'Data', 'Auth', 'Ops', 'Tests', 'Mail', 'Jobs', 'Infra', 'UI', 'Logs']
      a.forEach((n, i) => { const x = 10 + (i % 4) * 50, y = 5 + Math.floor(i / 4) * 24, v = clamp(hash(i + 4) + 0.15 * Math.sin(s * 1.3 + i)); box(g, x, y, 48, 22, k(C.acc, 0.12 + 0.8 * v), null, 3); text(g, n, x + 24, y + 11.5, 8.5, v > 0.55 ? k(C.bg) : k(C.tx), 'center', '600') })
    }],
    [44, 'AND/OR tree', (g, s) => {
      const lit = Math.floor(s / 1) % 2
      nodes(g, [[110, 10, 'goal'], [60, 40, 'AND'], [160, 40, 'OR'], [32, 70], [88, 70], [136, 70], [184, 70]], [[1, 0], [2, 0], [3, 1], [4, 1], [5, 2], [6, 2]], lit ? [0, 2, 5 + Math.floor(s / 2) % 2] : [0, 1, 3, 4], 30)
      g.strokeStyle = k(C.tx); g.lineWidth = 1.2; g.beginPath(); g.moveTo(44, 55); g.quadraticCurveTo(60, 47, 76, 55); g.stroke()
    }],
    // More dashboard patterns
    [45, 'Threshold', (g, s) => {
      const f = 0.2 + 0.65 * wave(s, 4)
      box(g, 18, 24, 184, 16, k(C.tx, 0.08), k(C.line), 8)
      box(g, 18, 24, 184 * f, 16, f >= 0.5 ? k(C.g, 0.85) : k(C.o, 0.85), null, 8)
      g.setLineDash([3, 2]); line(g, 110, 16, 110, 48, k(C.tx), 1.5); g.setLineDash([])
      text(g, 'target 50%', 110, 10, 8, k(C.tx), 'center', '600')
      caption(g, `${Math.round(f * 100)}% done · ${f >= 0.5 ? 'above' : 'below'} target`, 60)
    }],
    [46, 'Derived value', (g, s) => {
      const a = 42, b = 7, show = Math.floor(s / 1.2) % 3
      text(g, `${a} notes`, 34, 22, 10, k(C.mu), 'center'); text(g, '÷', 70, 22, 12, k(C.mu), 'center'); text(g, `${b} days`, 104, 22, 10, k(C.mu), 'center')
      g.globalAlpha = show ? 1 : 0.25; arrow(g, 134, 22, 150, 22, k(C.acc)); text(g, (a / b).toFixed(1), 182, 24, 20, k(C.tx), 'center', '700'); g.globalAlpha = 1
      caption(g, 'notes a day, 7-day average', 56)
    }],
    [47, 'Pictogram', (g, s) => {
      const on = Math.floor(s / 0.25) % 22
      for (let i = 0; i < 20; i++) { const x = 22 + (i % 10) * 18, y = 12 + Math.floor(i / 10) * 22; const done = i < Math.min(on, 13); dot(g, x + 6, y + 3, 3, done ? k(C.acc) : k(C.tx, 0.15)); box(g, x + 1.5, y + 7, 9, 9, done ? k(C.acc) : k(C.tx, 0.15), null, 3) }
      caption(g, 'one figure = 10 tasks · green = done', 66)
    }],
    [48, 'Detailed chart', (g, s) => {
      const v = [14, 6, 9, 4, 3], n = ['done', 'doin', 'read', 'wait', 'bloc'], mx = 14, grow = grown(s)
      line(g, 30, 66, 212, 66, k(C.mu)); line(g, 30, 4, 30, 66, k(C.mu))
      for (const t of [0, 7, 14]) { const y = 66 - (60 * t) / mx; line(g, 27, y, 30, y, k(C.mu)); text(g, String(t), 25, y, 7, k(C.mu), 'right') }
      v.forEach((x, i) => { const h = (60 * x) / mx * grow; box(g, 40 + i * 34, 66 - h, 22, h, k(C.ser[i], 0.85), null, 0); text(g, n[i], 51 + i * 34, 74, 7, k(C.mu), 'center') })
    }],
    [49, 'Data source note', (g, s) => {
      box(g, 10, 4, 200, 44, k(C.bg2, 0.6), k(C.line), 4)
      for (let i = 0; i < 5; i++) { const h = 6 + 26 * hash(i + 11); box(g, 22 + i * 36, 42 - h, 22, h, k(C.b, 0.7), null, 2) }
      g.globalAlpha = 0.6 + 0.4 * wave(s, 2.5)
      text(g, 'ⓘ', 14, 59, 9, k(C.mu)); text(g, 'Source: task front matter, 40 notes,', 26, 59, 8, k(C.mu))
      text(g, 'read 09:41. Counts, not estimates.', 26, 70, 8, k(C.mu)); g.globalAlpha = 1
    }],
    [50, 'Grouped layout', (g, s) => {
      box(g, 8, 4, 104, 72, null, k(C.acc, 0.8), 5); box(g, 116, 4, 96, 72, null, k(C.b, 0.8), 5)
      text(g, 'Work', 14, 12, 8, k(C.acc), 'left', '700'); text(g, 'Notes', 122, 12, 8, k(C.b), 'left', '700')
      const lit = Math.floor(s / 1) % 4
      ;[[14, 20, 44, 22], [62, 20, 44, 22], [14, 46, 92, 24], [122, 20, 84, 50]].forEach(([x, y, w, h], i) => box(g, x, y, w, h, i === lit ? k(i < 3 ? C.acc : C.b, 0.4) : k(C.tx, 0.07), k(C.line), 3))
    }],
    [51, 'Schematic layout', (g, s) => {
      const N: [number, number, string][] = [[38, 40, 'router'], [110, 18, 'node 1'], [110, 62, 'node 2'], [182, 40, 'storage']]
      for (const [a, z] of [[0, 1], [0, 2], [1, 3], [2, 3]]) line(g, N[a][0], N[a][1], N[z][0], N[z][1], k(C.mu, 0.8), 1.2)
      const f = saw(s, 2.4), path = f < 0.5 ? [N[0], N[1]] : [N[1], N[3]], q = (f % 0.5) * 2
      dot(g, path[0][0] + (path[1][0] - path[0][0]) * q, path[0][1] + (path[1][1] - path[0][1]) * q, 3, k(C.y))
      N.forEach(([x, y, t]) => { box(g, x - 26, y - 9, 52, 18, k(C.bg2), k(C.c), 4); text(g, t, x, y + 0.5, 8, k(C.tx), 'center') })
    }],
    [52, 'Parameterized', (g, s) => {
      const states: [string, number][] = [['ready', 9], ['doing', 6], ['done', 14], ['waiting', 4]]
      const i = Math.floor(s / 1.3) % 4
      box(g, 14, 10, 80, 20, k(C.bg2), k(C.acc), 4); text(g, states[i][0], 22, 20.5, 9, k(C.tx)); text(g, '▾', 86, 20.5, 9, k(C.mu), 'right')
      text(g, 'State:', 14, 4, 7, k(C.mu))
      text(g, String(states[i][1]), 150, 28, 26, k(C.tx), 'center', '700'); text(g, 'tasks in this state', 150, 50, 8, k(C.mu), 'center')
      for (let j = 0; j < 4; j++) box(g, 14 + j * 21, 40, 18, 4, j === i ? k(C.acc) : k(C.tx, 0.12), null, 2)
    }],
    [53, 'Personalization', (g, s) => {
      const names = ['Asks', 'Doing', 'Heatmap'], off = Math.floor(s / 1.4) % 3
      names.forEach((n, i) => { const on = i !== off, y = 10 + i * 20; box(g, 12, y, 12, 12, on ? k(C.acc) : null, k(on ? C.acc : C.mu), 3); if (on) text(g, '✓', 18, y + 6.5, 9, k(C.bg), 'center', '700'); text(g, n, 30, y + 6.5, 9, k(C.tx)) })
      let y = 8
      names.forEach((n, i) => { if (i === off) return; box(g, 104, y, 106, 30, k(C.ser[i], 0.3), k(C.ser[i]), 4); text(g, n, 112, y + 15, 9, k(C.tx), 'left', '600'); y += 34 })
    }],
    [54, 'Emotive colour', (g, s) => {
      const moods: [string, RGB, number][] = [['calm', C.b, 0.25], ['warm', C.o, 0.25], ['alert', C.r, 0.25]]
      moods.forEach(([n, c], i) => { const x = 10 + i * 68, b = 0.4 + 0.4 * wave(s, 2 + i * 0.7); const gr = g.createLinearGradient(x, 0, x + 64, 80); gr.addColorStop(0, k(c, b)); gr.addColorStop(1, k(c, b * 0.3)); g.fillStyle = gr; rr(g, x, 8, 64, 64, 8); g.fill(); text(g, n, x + 32, 40, 11, k(C.tx), 'center', '600') })
    }],
    // Look and feel
    [55, 'Information hierarchy', (g, s) => {
      const f = wave(s, 3)
      text(g, 'Rebuild web app', 14, 18, 17, k(C.tx), 'left', '700')
      text(g, 'Waits on backups', 14, 40, 11, k(C.tx, 0.85), 'left', '600')
      text(g, 'Last touched 2 h ago', 14, 58, 8.5, k(C.mu))
      box(g, 196, 10, 14 * (0.6 + 0.4 * f), 16, k(C.acc, 0.6), null, 2); box(g, 196, 33, 10, 12, k(C.acc, 0.4), null, 2); box(g, 196, 53, 6, 8, k(C.acc, 0.25), null, 2)
    }],
    [56, 'Type scale', (g, s) => {
      const sc: [string, number][] = [['Display', 20], ['Headline', 15], ['Title', 12], ['Body', 10], ['Label', 8]]
      let y = 4
      const lit = Math.floor(s / 0.8) % 5
      sc.forEach(([n, z], i) => { y += z * 0.6 + 2; text(g, n, 14, y, z, i === lit ? k(C.acc) : k(C.tx), 'left', i < 2 ? '700' : ''); text(g, `${z}px`, 206, y, 8, k(C.mu), 'right', '', MONO); y += z * 0.6 })
    }],
    [57, 'Density', (g, s) => {
      const names = ['Deploy', 'Review', 'Tidy', 'Backup', 'Notes', 'Docs']
      const comp = ease(wave(s, 4))
      text(g, 'compact', 54, 6, 7.5, k(C.mu), 'center'); text(g, 'comfortable', 164, 6, 7.5, k(C.mu), 'center')
      names.forEach((n, i) => { box(g, 10, 12 + i * 10.5, 88, 9, k(C.tx, 0.07), null, 2); text(g, n, 14, 17 + i * 10.5, 7.5, k(C.tx)) })
      const gap = 18 + 2 * comp
      names.slice(0, 3).forEach((n, i) => { box(g, 118, 12 + i * gap, 92, gap - 4, k(C.tx, 0.07), null, 4); text(g, n, 126, 12 + i * gap + (gap - 4) / 2, 9, k(C.tx)) })
    }],
    [58, 'Contrast ratio', (g, s) => {
      const lum = (c: RGB) => { const l = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2] }
      const ratio = (a: RGB, b: RGB) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
      box(g, 10, 6, 200, 68, k(C.bg2), k(C.line), 5)
      const rows: [string, RGB][] = [['main text', C.tx], ['muted text', C.mu], ['border', C.line]]
      rows.forEach(([n, c], i) => { const r = ratio(c, C.bg2), ok = r >= 4.5, y = 20 + i * 20; text(g, n, 20, y, 10, k(c), 'left', '600'); text(g, `${r.toFixed(1)} : 1`, 150, y, 9, k(C.tx), 'right', '', MONO); box(g, 160, y - 7, 40, 14, k(ok ? C.g : C.r, 0.25 + 0.15 * wave(s, 2, i / 3)), null, 7); text(g, ok ? 'pass' : 'fail', 180, y + 0.5, 8, k(ok ? C.g : C.r), 'center', '700') })
    }],
    [59, 'Colour role', (g, s) => {
      const roles: [string, RGB, RGB][] = [['primary', C.acc, C.bg], ['surface', C.bg2, C.tx], ['warning', C.y, C.bg], ['error', C.r, C.bg]]
      const lit = Math.floor(s / 1) % 4
      roles.forEach(([n, bg, fg], i) => { const x = 10 + i * 51; box(g, x, 14 - (i === lit ? 3 : 0), 47, 40, k(bg), k(C.line), 5); text(g, n, x + 23.5, 34 - (i === lit ? 3 : 0), 8.5, k(fg), 'center', '600'); text(g, `on-${n.slice(0, 4)}`, x + 23.5, 64, 7, k(C.mu), 'center') })
    }],
    [60, 'Theme', (g, s) => {
      const f = ease(wave(s, 4) * 1.4 - 0.2)
      const ink = C.dark ? C.bg : C.tx, paper = C.dark ? C.tx : C.bg
      const pair: [string, RGB, RGB][] = [['Dark', ink, paper], ['Light', paper, ink]]
      pair.forEach(([n, bg, fg], i) => { const x = 12 + i * 102, on = i === (f > 0.5 ? 1 : 0); box(g, x, 8 - (on ? 2 : 0), 94, 64, k(bg), on ? k(C.acc) : k(C.line), 6); text(g, n, x + 8, 20, 10, k(fg), 'left', '700'); text(g, 'same page', x + 8, 34, 8, k(fg, 0.75)); box(g, x + 8, 44, 40, 4, k(C.acc), null, 2); box(g, x + 8, 54, 60, 4, k(fg, 0.3), null, 2) })
    }],
    [61, 'Component and variant', (g, s) => {
      const v: [string, string | null, string | null, string][] = [['primary', k(C.acc), null, k(C.bg)], ['secondary', k(C.tx, 0.12), k(C.line), k(C.tx)], ['ghost', null, null, k(C.acc)], ['danger', k(C.r), null, k(C.bg)]]
      text(g, 'Button', 14, 12, 9, k(C.mu), 'left', '600')
      const lit = Math.floor(s / 0.9) % 4
      v.forEach(([n, bg, bd, fg], i) => { const x = 10 + i * 51, y = 32 - (i === lit ? 2 : 0); box(g, x, y, 47, 20, bg, bd ?? (i === 2 ? k(C.acc, 0.4) : null), 5); text(g, n, x + 23.5, y + 10.5, 8, fg, 'center', '600') })
    }],
    [62, 'State', (g, s) => {
      const st = ['rest', 'hover', 'focus', 'disabled'], lit = Math.floor(s / 0.9) % 4
      st.forEach((n, i) => {
        const x = 10 + i * 51, y = 30, a = i === 3 ? 0.35 : 1
        if (i === 2) box(g, x - 2, y - 2, 51, 24, null, k(C.b), 7)
        box(g, x, y, 47, 20, k(C.acc, (i === 1 ? 1 : 0.8) * a), null, 5)
        text(g, n, x + 23.5, y + 10.5, 8, k(C.bg, i === 3 ? 0.6 : 1), 'center', '600')
        if (i === lit) text(g, '▲', x + 23.5, y + 32, 8, k(C.acc), 'center')
      })
      if (lit === 1) { poly(g, [[78, 42], [78, 54], [81, 51], [84, 56], [86, 55], [83, 50], [87, 50]], k(C.bg), k(C.tx), 0.8) }
    }],
    [63, 'Breakpoint', (g, s) => {
      const f = ease(wave(s, 4) * 1.4 - 0.2), w = 200 - 120 * f, narrow = w < 120
      box(g, 10, 4, w, 70, null, k(C.acc), 4)
      if (!narrow) for (let i = 0; i < 3; i++) box(g, 14 + i * ((w - 8) / 3), 8, (w - 8) / 3 - 4, 62, k(C.tx, 0.08), k(C.line), 3)
      else for (let i = 0; i < 3; i++) box(g, 14, 8 + i * 21, w - 8, 18, k(C.tx, 0.08), k(C.line), 3)
      text(g, narrow ? '1 column' : '3 columns', 212, 76, 7.5, k(C.acc), 'right', '600')
      g.setLineDash([2, 2]); line(g, 130, 2, 130, 78, k(C.o)); g.setLineDash([])
    }],
    [64, 'Pattern, template, page', (g, s) => {
      const lit = Math.floor(s / 1.1) % 3
      const xs = [12, 82, 152]
      ;['pattern', 'template', 'page'].forEach((n, i) => { box(g, xs[i], 8, 56, 50, k(C.bg2), i === lit ? k(C.acc) : k(C.line), 4); text(g, n, xs[i] + 28, 68, 8, i === lit ? k(C.acc) : k(C.mu), 'center', '600'); if (i) arrow(g, xs[i] - 12, 33, xs[i] - 3, 33, k(C.mu)) })
      box(g, 22, 26, 36, 14, k(C.acc, 0.5), null, 3)
      g.setLineDash([2, 2]); for (const [x, y, w, h] of [[88, 14, 44, 8], [88, 26, 20, 26], [112, 26, 20, 26]]) box(g, x, y, w, h, null, k(C.mu), 2); g.setLineDash([])
      box(g, 158, 14, 44, 8, k(C.tx, 0.4), null, 2); box(g, 158, 26, 20, 26, k(C.b, 0.6), null, 2); box(g, 182, 26, 20, 26, k(C.acc, 0.5), null, 2)
    }],
  ],
  'words-3': [
    // Compare amounts
    [65, 'Bar chart', (g, s) => {
      const v = [42, 30, 24, 18, 12, 9, 6], n = ['notes', 'tasks', 'docs', 'logs', 'api', 'ui', 'ops'], grow = grown(s)
      v.forEach((x, i) => { const h = (x / 42) * 58 * grow; box(g, 12 + i * 29, 64 - h, 23, h, k(C.ser[i], 0.85), null, 2); text(g, n[i], 23.5 + i * 29, 73, 7, k(C.mu), 'center') })
    }],
    [66, 'Lollipop chart', (g, s) => {
      const v = [42, 30, 24, 18, 12, 9, 6], n = ['notes', 'tasks', 'docs', 'logs', 'api', 'ui', 'ops'], grow = grown(s)
      v.forEach((x, i) => { const y = 7 + i * 10.5, e = 52 + (x / 42) * 150 * grow; text(g, n[i], 46, y, 7.5, k(C.mu), 'right'); line(g, 52, y, e, y, k(C.mu, 0.7)); dot(g, e, y, 3.5, k(C.ser[i])) })
    }],
    [67, 'Slope chart', (g, s) => {
      const p = [[40, 20], [30, 50], [10, 35], [55, 15]], f = ease(saw(s, 3.5) * 1.5)
      line(g, 50, 6, 50, 72, k(C.line)); line(g, 170, 6, 170, 72, k(C.line))
      text(g, 'before', 50, 76, 7.5, k(C.mu), 'center'); text(g, 'after', 170, 76, 7.5, k(C.mu), 'center')
      p.forEach(([a, z], i) => { const y1 = 72 - a, y2 = 72 - z, ex = 50 + 120 * f, ey = y1 + (y2 - y1) * f; line(g, 50, y1, ex, ey, k(C.ser[i]), 2); dot(g, 50, y1, 3, k(C.ser[i])); dot(g, ex, ey, 3, k(C.ser[i])); if (f > 0.97) text(g, z > a ? '▲' : '▼', 180, y2, 7, k(z > a ? C.g : C.r)) })
    }],
    [68, 'Dumbbell chart', (g, s) => {
      const p = [[30, 120], [60, 90], [20, 170], [80, 140]], f = ease(wave(s, 4))
      p.forEach(([a, z], i) => { const y = 12 + i * 16, x2 = a + (z - a) * (0.3 + 0.7 * f); line(g, 20 + a, y, 20 + x2, y, k(C.mu, 0.45), 5); dot(g, 20 + a, y, 4.5, k(C.b)); dot(g, 20 + x2, y, 4.5, k(C.y)) })
      dot(g, 40, 75, 3, k(C.b)); text(g, 'planned', 46, 75, 7.5, k(C.mu)); dot(g, 110, 75, 3, k(C.y)); text(g, 'actual', 116, 75, 7.5, k(C.mu))
    }],
    [69, 'Radar chart', (g, s) => {
      const cx = 110, cy = 40, n = 6, R = 32
      for (const r of [R / 3, (2 * R) / 3, R]) poly(g, Array.from({ length: n + 1 }, (_, i) => [cx + r * Math.cos((i / n) * TAU - Math.PI / 2), cy + r * Math.sin((i / n) * TAU - Math.PI / 2)]), k(C.line), null, 1)
      for (let i = 0; i < n; i++) { const a = (i / n) * TAU - Math.PI / 2; line(g, cx, cy, cx + R * Math.cos(a), cy + R * Math.sin(a), k(C.line)); text(g, ['speed', 'cost', 'scale', 'ease', 'docs', 'tests'][i], cx + (R + 12) * Math.cos(a), cy + (R + 6) * Math.sin(a), 7, k(C.mu), 'center') }
      const A = [0.9, 0.5, 0.7, 0.3, 0.8, 0.6], B = [0.4, 0.8, 0.5, 0.9, 0.4, 0.7], f = wave(s, 4)
      const pts = A.map((v, i) => { const r = R * (v + (B[i] - v) * f), a = (i / n) * TAU - Math.PI / 2; return [cx + r * Math.cos(a), cy + r * Math.sin(a)] })
      poly(g, pts, k(C.b), k(C.b, 0.3), 1.5)
    }],
    [70, 'Waterfall chart', (g, s) => {
      const steps: [string, number][] = [['start', 50], ['lost', -15], ['won', 20], ['churn', -10]]
      const base = 70, sc = 0.9, shown = 1 + Math.floor(s / 0.8) % 6
      let y = 0
      steps.forEach(([n, v], i) => { const top = i === 0 ? v : v > 0 ? y + v : y; const h = Math.abs(v); if (i < shown) box(g, 12 + i * 40, base - top * sc, 30, h * sc, i === 0 ? k(C.b, 0.85) : v > 0 ? k(C.g, 0.85) : k(C.r, 0.85), null, 1); if (i) { g.setLineDash([2, 2]); line(g, 12 + i * 40 - 10, base - y * sc, 12 + i * 40, base - y * sc, k(C.mu)); g.setLineDash([]) } y = i === 0 ? v : y + v; text(g, n, 27 + i * 40, 76, 7, k(C.mu), 'center') })
      if (shown > 4) box(g, 172, base - y * sc, 30, y * sc, k(C.b, 0.85), null, 1)
      text(g, 'end', 187, 76, 7, k(C.mu), 'center')
    }],
    // Parts of a whole
    [71, 'Pie and donut chart', (g, s) => {
      const v = [14, 6, 9, 4, 3], tot = 36, grow = grown(s)
      let a0 = -Math.PI / 2
      v.forEach((x, i) => { const a1 = a0 + (x / tot) * TAU * grow; wedge(g, 64, 40, 0, 30, a0, a1, k(C.ser[i], 0.9)); wedge(g, 156, 40, 17, 30, a0, a1, k(C.ser[i], 0.9)); a0 = a1 })
      text(g, '36', 156, 40.5, 11, k(C.tx), 'center', '700')
      text(g, 'pie', 64, 76, 7.5, k(C.mu), 'center'); text(g, 'donut', 156, 76, 7.5, k(C.mu), 'center')
    }],
    [72, 'Waffle chart', (g, s) => {
      const parts: [number, RGB][] = [[38, C.g], [17, C.b], [25, C.c], [12, C.y], [8, C.r]]
      const fill = Math.floor(grown(s) * 100)
      let i = 0
      parts.forEach(([n, c]) => { for (let j = 0; j < n; j++, i++) box(g, 60 + (i % 10) * 7.2, 4 + Math.floor(i / 10) * 7.2, 6.2, 6.2, i < fill ? k(c, 0.9) : k(C.tx, 0.08), null, 1) })
      text(g, '1 square', 145, 30, 8, k(C.mu)); text(g, '= 1%', 145, 42, 8, k(C.mu))
    }],
    [73, 'Sunburst', (g, s) => {
      const cx = 110, cy = 40, v = [14, 10, 6, 4], tot = 34, rot = s * 0.25
      let a0 = rot
      v.forEach((x, i) => {
        const a1 = a0 + (x / tot) * TAU
        wedge(g, cx, cy, 8, 19, a0 + 0.02, a1 - 0.02, k(C.ser[i], 0.95))
        const kids = 2 + (i % 2)
        for (let j = 0; j < kids; j++) { const b0 = a0 + ((a1 - a0) * j) / kids, b1 = a0 + ((a1 - a0) * (j + 1)) / kids; wedge(g, cx, cy, 20, 33, b0 + 0.02, b1 - 0.02, k(C.ser[i], 0.45 + 0.15 * j)) }
        a0 = a1
      })
      dot(g, cx, cy, 6, k(C.tx, 0.2))
      text(g, 'parent', 30, 30, 8, k(C.mu)); text(g, 'children', 160, 52, 8, k(C.mu))
    }],
    [74, 'Circle packing', (g, s) => {
      const cx = 110, cy = 40
      dot(g, cx, cy, 36, k(C.tx, 0.04), k(C.mu, 0.6))
      const C2: [number, number, number, number][] = [[-12, -6, 17, 0], [16, -10, 11, 1], [12, 14, 10, 2], [-14, 20, 7, 3], [26, 8, 5, 4]]
      C2.forEach(([x, y, r, i]) => { const b = 1 + 0.06 * Math.sin(s * 2 + i); dot(g, cx + x, cy + y, r * b, k(C.ser[i], 0.75)) })
      for (let j = 0; j < 3; j++) dot(g, cx - 12 + (j - 1) * 8, cy - 6 + (j % 2) * 6, 4, k(C.bg, 0.35))
    }],
    [75, 'Tree diagram', (g, s) => {
      const P = [[110, 8], [60, 36], [160, 36], [32, 66], [88, 66], [132, 66], [188, 66]], E = [[0, 1], [0, 2], [1, 3], [1, 4], [2, 5], [2, 6]]
      const lit = Math.floor(s / 0.7) % 7
      E.forEach(([a, z]) => { g.strokeStyle = k(C.mu); g.lineWidth = 1.2; g.beginPath(); g.moveTo(P[a][0], P[a][1]); g.lineTo(P[a][0], (P[a][1] + P[z][1]) / 2); g.lineTo(P[z][0], (P[a][1] + P[z][1]) / 2); g.lineTo(P[z][0], P[z][1]); g.stroke() })
      P.forEach(([x, y], i) => dot(g, x, y, i === 0 ? 6 : 4.5, i === lit ? k(C.acc) : k(C.bg2), k(C.tx)))
    }],
    [76, 'Radial tree', (g, s) => {
      const cx = 110, cy = 40, rot = s * 0.2
      for (let i = 0; i < 5; i++) {
        const a = rot + (i / 5) * TAU, x1 = cx + 16 * Math.cos(a), y1 = cy + 16 * Math.sin(a)
        line(g, cx, cy, x1, y1, k(C.mu), 1.2)
        for (const d of [-0.3, 0.3]) { const x2 = cx + 34 * Math.cos(a + d), y2 = cy + 34 * Math.sin(a + d); line(g, x1, y1, x2, y2, k(C.mu, 0.7)); dot(g, x2, y2, 2.5, k(C.ser[i])) }
        dot(g, x1, y1, 3.5, k(C.ser[i]))
      }
      dot(g, cx, cy, 5, k(C.acc))
    }],
    // Relationships and flow
    [77, 'Scatter plot', (g, s) => {
      line(g, 12, 72, 212, 72, k(C.mu)); line(g, 12, 4, 12, 72, k(C.mu))
      for (let i = 0; i < 60; i++) { const x = hash(i) ** 1.4, y = clamp(x * 0.75 + (hash(i + 99) - 0.5) * 0.35) ; dot(g, 16 + x * 190, 68 - y * 60, 2, k(C.ser[i % 4], 0.75)) }
      const ox = 16 + 0.15 * 190, oy = 68 - 0.9 * 60; dot(g, ox, oy, 2.5 + 2 * wave(s, 1.5), k(C.r)); text(g, 'outlier', ox + 8, oy, 7.5, k(C.r))
    }],
    [78, 'Bubble chart', (g, s) => {
      line(g, 12, 72, 212, 72, k(C.mu)); line(g, 12, 4, 12, 72, k(C.mu))
      const B = [[40, 46, 8], [84, 24, 14], [130, 52, 6], [176, 30, 18], [60, 60, 5]]
      B.forEach(([x, y, r], i) => dot(g, x, y, r * (1 + 0.08 * Math.sin(s * 1.6 + i)), k(C.ser[i], 0.6), k(C.ser[i])))
    }],
    [79, 'Sankey diagram', (g, s) => {
      const out: [string, number, RGB][] = [['done', 26, C.g], ['doing', 16, C.y], ['drop', 6, C.r]], sc = 60 / 48
      box(g, 6, 10, 8, 60, k(C.tx, 0.6), null, 1); text(g, 'in', 18, 6, 7.5, k(C.mu))
      let ya = 10, yb = 4
      out.forEach(([n, v, c], i) => {
        const h = v * sc, a = ya + h / 2, b = yb + h / 2
        g.strokeStyle = k(c, 0.4 + 0.25 * wave(s, 2.5, i / 3)); g.lineWidth = h; g.beginPath(); g.moveTo(14, a); g.bezierCurveTo(105, a, 105, b, 196, b); g.stroke()
        box(g, 196, yb, 8, h, k(c), null, 1); text(g, n, 192, b, 7.5, k(C.tx), 'right', '600')
        ya += h; yb += h + 6
      })
    }],
    [80, 'Chord diagram', (g, s) => {
      const cx = 110, cy = 40, r = 32, ang = [0, 1.3, 2.6, 3.9, 5.2], rot = s * 0.15
      ;[[0, 2], [1, 3], [0, 4], [2, 4], [1, 4]].forEach(([a, z], i) => { const lit = i === Math.floor(s / 0.8) % 5; g.strokeStyle = k(C.ser[a], lit ? 0.85 : 0.35); g.lineWidth = lit ? 4 : 3; g.beginPath(); g.moveTo(cx + (r - 4) * Math.cos(rot + ang[a] + 0.45), cy + (r - 4) * Math.sin(rot + ang[a] + 0.45)); g.quadraticCurveTo(cx, cy, cx + (r - 4) * Math.cos(rot + ang[z] + 0.45), cy + (r - 4) * Math.sin(rot + ang[z] + 0.45)); g.stroke() })
      ang.forEach((a, i) => { g.strokeStyle = k(C.ser[i]); g.lineWidth = 6; g.beginPath(); g.arc(cx, cy, r, rot + a, rot + a + 0.9); g.stroke() })
    }],
    [81, 'Force-directed graph', (g, s) => {
      const n = 14, P = Array.from({ length: n }, (_, i) => [30 + hash(i * 2) * 160 + 6 * Math.sin(s * 0.9 + i), 10 + hash(i * 2 + 1) * 60 + 5 * Math.cos(s * 0.7 + i * 1.3)])
      for (let i = 1; i < n; i++) { const j = Math.floor(hash(i + 50) * i); line(g, P[i][0], P[i][1], P[j][0], P[j][1], k(C.mu, 0.55)) }
      P.forEach(([x, y], i) => dot(g, x, y, i === 0 ? 5 : 3, k(C.ser[i % 4])))
    }],
    [82, 'Arc diagram', (g, s) => {
      for (let i = 0; i < 9; i++) dot(g, 26 + i * 21, 66, 3.5, k(C.acc))
      ;[[0, 3], [1, 7], [2, 4], [4, 8], [5, 6]].forEach(([a, z], i) => { const x1 = 26 + a * 21, x2 = 26 + z * 21, lit = i === Math.floor(s / 0.8) % 5; g.strokeStyle = lit ? k(C.o) : k(C.b, 0.7); g.lineWidth = lit ? 2 : 1.2; g.beginPath(); g.arc((x1 + x2) / 2, 66, (x2 - x1) / 2, Math.PI, 0); g.stroke() })
    }],
    [83, 'Parallel coordinates', (g, s) => {
      const ax = ['speed', 'cost', 'size', 'score']
      ax.forEach((a, i) => { line(g, 24 + i * 58, 10, 24 + i * 58, 68, k(C.mu)); text(g, a, 24 + i * 58, 75, 7, k(C.mu), 'center') })
      const lit = Math.floor(s / 0.6) % 8
      for (let j = 0; j < 8; j++) poly(g, [0, 1, 2, 3].map((i) => [24 + i * 58, 10 + hash(j * 4 + i + 7) * 58]), k(C.ser[j % 7], j === lit ? 1 : 0.4), null, j === lit ? 2 : 1)
    }],
    // Time and spread
    [84, 'Line chart', (g, s) => {
      line(g, 12, 70, 212, 70, k(C.mu)); line(g, 12, 6, 12, 70, k(C.mu))
      const n = Math.max(2, Math.floor(2 + saw(s, 5) * 13))
      const P = spark(g, DAYS14.slice(0, n), 16, 10, (192 * (n - 1)) / 13, 56, k(C.acc), 2, 3, 13)
      dot(g, P[n - 1][0], P[n - 1][1], 3, k(C.acc))
    }],
    [85, 'Area chart', (g, s) => {
      const vals = DAYS14.map((d, i) => d + 1.5 * Math.sin(s + i * 0.6)), lo = 0, hi = 15
      const P = vals.map((v, i) => [12 + (i * 196) / 13, 72 - ((v - lo) / (hi - lo)) * 64])
      poly(g, [[12, 72], ...P, [208, 72]], null, k(C.acc, 0.3)); poly(g, P, k(C.acc), null, 2)
      line(g, 12, 72, 208, 72, k(C.mu))
    }],
    [86, 'Streamgraph', (g, s) => {
      for (let j = 0; j < 4; j++) {
        const top: number[][] = [], bot: number[][] = []
        for (let i = 0; i <= 22; i++) { const x = i * 10, c = 40 + (j - 1.5) * 10 + Math.sin(i / 3 + j + s * 0.5) * 6, w = 4 + 3 * Math.sin(i / 4 + j * 2 + s * 0.3) + 2; top.push([x, c - w]); bot.unshift([x, c + w]) }
        poly(g, [...top, ...bot], null, k(C.ser[j], 0.75))
      }
    }],
    [87, 'Horizon chart', (g, s) => {
      for (let r = 0; r < 3; r++) {
        const y0 = 6 + r * 23
        text(g, ['web', 'api', 'db'][r], 8, y0 + 10, 7, k(C.mu))
        for (let i = 0; i < 36; i++) { const v = (Math.sin(i / 4 + r * 1.7 + s * 0.8) + 1) / 2, band = v > 0.66 ? 0.95 : v > 0.33 ? 0.6 : 0.3, h = ((v * 3) % 1 || 1) * 20; box(g, 30 + i * 5, y0 + 20 - h, 5, h, k(C.acc, band), null, 0) }
      }
    }],
    [88, 'Histogram', (g, s) => {
      const bins = [3, 8, 15, 22, 18, 12, 8, 5, 3, 2], grow = grown(s)
      bins.forEach((v, i) => { const h = (v / 22) * 56 * grow; box(g, 14 + i * 19.5, 64 - h, 18.5, h, k(C.b, 0.8), null, 0) })
      line(g, 12, 64, 210, 64, k(C.mu))
      ;['0', '6', '12', '18', '24+'].forEach((t, i) => text(g, t, 14 + i * 39, 72, 7, k(C.mu), 'center'))
    }],
    [89, 'Box plot', (g, s) => {
      const B = [[20, 50, 70, 110, 160], [40, 70, 90, 120, 180], [10, 30, 60, 80, 120]]
      B.forEach(([lo, q1, md, q3, hi], i) => { const y = 16 + i * 22, j = 4 * Math.sin(s + i); line(g, 20 + lo, y, 20 + hi, y, k(C.mu)); line(g, 20 + lo, y - 5, 20 + lo, y + 5, k(C.mu)); line(g, 20 + hi, y - 5, 20 + hi, y + 5, k(C.mu)); box(g, 20 + q1, y - 7, q3 - q1, 14, k(C.ser[i], 0.55), k(C.ser[i]), 2); line(g, 20 + md + j, y - 7, 20 + md + j, y + 7, k(C.tx), 2) })
    }],
    [90, 'Uncertainty band', (g, s) => {
      const P = Array.from({ length: 12 }, (_, i) => [10 + i * 18, 40 - i * 2 + Math.sin(i) * 4])
      const sp = (i: number) => 3 + i * 1.4 * (0.8 + 0.2 * wave(s, 3))
      poly(g, [...P.map(([x, y], i) => [x, y - sp(i)]), ...P.slice().reverse().map(([x, y], j) => [x, y + sp(11 - j)])], null, k(C.b, 0.25))
      poly(g, P.slice(0, 6), k(C.b), null, 2)
      g.setLineDash([4, 3]); poly(g, P.slice(5), k(C.b), null, 2); g.setLineDash([])
      text(g, 'estimate', 150, 70, 7.5, k(C.mu))
    }],
    [91, 'Word cloud', (g, s) => {
      const words: [string, number, number, number][] = [['agents', 20, 108, 38], ['notes', 14, 50, 22], ['tasks', 15, 168, 22], ['hub', 13, 46, 58], ['api', 10, 170, 58], ['loops', 11, 112, 64], ['docs', 9, 20, 40], ['graph', 9, 196, 42], ['web', 8, 82, 12], ['tests', 8, 140, 10]]
      words.forEach(([w, z, x, y], i) => { const b = 1 + 0.06 * Math.sin(s * 1.5 + i); text(g, w, x, y, z * b, k(C.ser[i % 7]), 'center', z > 12 ? '700' : '') })
    }],
    [92, 'Choropleth map', (g, s) => {
      const shapes = [[[10, 10], [60, 6], [70, 30], [20, 36]], [[60, 6], [120, 10], [110, 40], [70, 30]], [[120, 10], [200, 14], [190, 50], [110, 40]], [[20, 36], [70, 30], [80, 70], [14, 68]], [[70, 30], [110, 40], [120, 70], [80, 70]], [[110, 40], [190, 50], [180, 72], [120, 70]]]
      shapes.forEach((p, i) => poly(g, p.map(([x, y]) => [x + 6, y + 2]), k(C.bg), k(C.acc, 0.15 + 0.8 * clamp(hash(i + 2) + 0.2 * Math.sin(s * 0.8 + i))), 1.5))
      for (let i = 0; i < 4; i++) box(g, 196, 60 - i * 6, 10, 6, k(C.acc, 0.2 + i * 0.25), null, 0)
    }],
    // Metaphors
    [93, 'Code city', (g, s) => {
      line(g, 4, 74, 216, 74, k(C.mu))
      for (let i = 0; i < 12; i++) {
        const h = 10 + hash(i + 31) * 50, x = 8 + i * 17, w = 13, c = C.ser[i % 4]
        box(g, x, 74 - h, w, h, k(c, 0.85), null, 1)
        poly(g, [[x, 74 - h], [x + 4, 70 - h], [x + w + 4, 70 - h], [x + w, 74 - h]], null, k(c, 0.5))
        for (let r = 0; r < h / 8 - 1; r++) box(g, x + 3, 78 - h + r * 8, 3, 3, k(C.y, (Math.floor(s * 2 + i + r) % 4) ? 0.15 : 0.9), null, 0)
      }
    }],
    [94, 'Factory', (g, s) => {
      box(g, 10, 44, 200, 8, k(C.mu, 0.4), null, 2)
      for (const [x, n] of [[10, 'parse'], [90, 'build'], [170, 'ship']] as [number, string][]) { box(g, x, 22, 40, 36, k(C.bg2), k(C.b), 4); text(g, n, x + 20, 32, 8, k(C.tx), 'center', '600'); box(g, x + 14, 12, 6, 10, k(C.mu, 0.6), null, 1) }
      for (let i = 0; i < 6; i++) { const x = 50 + ((i * 20 + s * 18) % 120); if (x < 86 || x > 134) box(g, x, 40, 7, 7, k(C.o), null, 1) }
      for (let i = 0; i < 3; i++) { const p = saw(s + i * 0.6, 1.8); dot(g, 107 + p * 4, 10 - p * 8, 2 + p * 3, k(C.mu, 0.4 * (1 - p))) }
    }],
    [95, 'Neural map', (g, s) => {
      g.strokeStyle = k(C.line); g.lineWidth = 1; g.beginPath(); g.ellipse(110, 40, 92, 34, 0, 0, TAU); g.stroke()
      const n = 16, P = Array.from({ length: n }, (_, i) => [40 + hash(i * 3 + 5) * 140, 14 + hash(i * 3 + 6) * 52])
      for (let i = 1; i < n; i++) line(g, P[i][0], P[i][1], P[i - 1][0], P[i - 1][1], k(C.p, 0.4))
      const f = saw(s, 3) * (n - 1), i = Math.floor(f), q = f - i
      P.forEach(([x, y], j) => dot(g, x, y, 3, j === i || j === i + 1 ? k(C.y) : k(C.p, 0.85)))
      dot(g, P[i][0] + (P[i + 1][0] - P[i][0]) * q, P[i][1] + (P[i + 1][1] - P[i][1]) * q, 2.5, k(C.y))
    }],
    [96, 'Orrery', (g, s) => {
      const cx = 110, cy = 40
      dot(g, cx, cy, 7, k(C.y))
      ;[16, 26, 36].forEach((r, i) => { g.strokeStyle = k(C.line); g.lineWidth = 1; g.beginPath(); g.ellipse(cx, cy, r * 1.6, r, 0, 0, TAU); g.stroke(); const a = i * 2 + s * (1.2 - i * 0.35), px = cx + r * 1.6 * Math.cos(a), py = cy + r * Math.sin(a); dot(g, px, py, 4 - i * 0.5 + 1, k(C.ser[i])); if (i === 2) dot(g, px + 7 * Math.cos(s * 3), py + 7 * Math.sin(s * 3), 1.5, k(C.mu)) })
    }],
    [97, 'Garden', (g, s) => {
      box(g, 4, 72, 212, 6, k(C.o, 0.45), null, 1)
      for (let i = 0; i < 10; i++) {
        const h = 14 + hash(i + 70) * 40, x = 16 + i * 21, fresh = hash(i + 80) > 0.35, sway = Math.sin(s * 1.3 + i) * (fresh ? 2 : 1)
        const tx = x + (fresh ? sway : 8 + sway), ty = 72 - h * (fresh ? 1 : 0.7)
        g.strokeStyle = fresh ? k(C.g) : k(C.o, 0.8); g.lineWidth = 2; g.beginPath(); g.moveTo(x, 72); g.quadraticCurveTo(x, (72 + ty) / 2, tx, ty); g.stroke()
        dot(g, tx, ty, fresh ? 4.5 : 3.5, fresh ? k(C.p) : k(C.mu, 0.7))
      }
    }],
    [98, 'Archipelago', (g, s) => {
      const isl: [number, number, number, string][] = [[36, 32, 22, 'notes'], [104, 20, 16, 'tasks'], [168, 44, 24, 'docs'], [92, 58, 12, 'api']]
      g.setLineDash([3, 3]); g.lineDashOffset = -s * 6; g.strokeStyle = k(C.mu); g.lineWidth = 1.2
      g.beginPath(); g.moveTo(56, 30); g.quadraticCurveTo(78, 10, 90, 20); g.moveTo(120, 20); g.quadraticCurveTo(150, 16, 152, 34); g.moveTo(104, 28); g.quadraticCurveTo(98, 50, 94, 50); g.stroke()
      g.setLineDash([]); g.lineDashOffset = 0
      isl.forEach(([x, y, r, n], i) => { g.beginPath(); g.ellipse(x, y, r, r * 0.6, 0, 0, TAU); g.fillStyle = k(C.ser[i], 0.7); g.fill(); text(g, n, x, y + 0.5, 8, k(C.tx), 'center', '600') })
    }],
    [99, 'Growth replay', (g, s) => {
      const n = 30, shown = Math.floor(saw(s, 6) * (n + 6))
      for (let i = 0; i < Math.min(n, shown); i++) {
        const a = hash(i + 200) * TAU, r = 8 + hash(i + 300) * 30, x = 110 + r * Math.cos(a) * 1.8, y = 40 + r * Math.sin(a)
        line(g, 110, 40, x, y, k(C.mu, 0.3)); dot(g, x, y, i === shown - 1 ? 4 : 2.2, k(C.ser[i % 5]))
      }
      dot(g, 110, 40, 4, k(C.acc)); text(g, `day ${Math.min(n, shown)}`, 212, 74, 8, k(C.mu), 'right', '', MONO)
    }],
    [100, 'Weather report', (g, s) => {
      const cx = 58, cy = 36, rot = s * 0.4
      for (let i = 0; i < 8; i++) { const a = rot + (i / 8) * TAU; line(g, cx + 17 * Math.cos(a), cy + 17 * Math.sin(a), cx + 24 * Math.cos(a), cy + 24 * Math.sin(a), k(C.y), 2) }
      dot(g, cx, cy, 12, k(C.y))
      const dx = 6 * Math.sin(s * 0.6)
      for (const [x, y, r] of [[146, 34, 13], [162, 28, 16], [180, 36, 12]]) dot(g, x + dx, y, r, k(C.mu, 0.75))
      for (let i = 0; i < 4; i++) { const p = saw(s + i * 0.3, 1.2); line(g, 150 + i * 9 + dx, 46 + p * 22, 147 + i * 9 + dx, 52 + p * 22, k(C.b, 1 - p), 1.5) }
      text(g, 'clear', cx, 70, 8, k(C.mu), 'center'); text(g, '3 blocked', 164, 70, 8, k(C.mu), 'center')
    }],
  ],
}

export default async function run(__hub: PackScope, input: { page?: string }): Promise<void> {
  const rgb = (name: string): RGB => __hub.rgb(name)
  let mine: Pal
  const col = () => {
    const bg = rgb('--background-primary')
    mine = C = {
      bg, bg2: rgb('--background-secondary'), tx: rgb('--text-normal'), mu: rgb('--text-muted'), line: rgb('--background-modifier-border'), acc: rgb('--interactive-accent'),
      r: rgb('--color-red'), o: rgb('--color-orange'), y: rgb('--color-yellow'), g: rgb('--color-green'), c: rgb('--color-cyan'), b: rgb('--color-blue'), p: rgb('--color-purple'),
      dark: (bg[0] + bg[1] + bg[2]) / 3 < 128, ser: [],
    }
    C.ser = [C.g, C.b, C.o, C.p, C.c, C.y, C.r]
  }
  col()
  const ws = (__hub.globals.app as { workspace: { on(ev: string, cb: () => void): unknown } }).workspace
  ws.on('css-change', col)
  for (const [num, name, draw] of PAGES[input?.page ?? 'words'] ?? []) {
    const box = __hub.node() as StubEl
    box.createEl('span', { cls: 'f-n', text: String(num) })
    box.createEl('b', { text: name })
    __hub.card(box, (g, ms) => { C = mine; draw(g, ms / 1000) }, W, H)
  }
}
