// Spec 0060: the owner's own word pictures, ported from the notebook's thirteen drawing scripts into packs/ by
// scripts/import_dictionary_visuals.py, and words 1 to 100 drawn by hand in packs/foundations.ts (the notebook draws
// those as live HTML, not Canvas 2D). This kit is what a pack runs in:
//
// - A stub of the notebook page. Each pack is its script's code, run as the notebook runs it: it builds its page with
//   el() and createEl(), and at each card hands canvas() (or pix()) its draw routine. Here the page is a tree of plain
//   objects and canvas() calls card(), which keeps the routine under the card's number. No DOM is touched.
// - The theme. The scripts read the notebook's colour variables through rgb(); here rgb() answers with the web app's
//   slate tokens (dark or light), and a theme change reruns the script's own colour reader, as the notebook's
//   css-change event did. A canvas cannot read `var(--font-monospace)`; the pack's font lookup answers a real stack.
// - The painter. A routine draws on its page's box (220 x 80, or words 101 to 138's pixel grid) in milliseconds; the
//   painter scales it into the engine's 280 x 112 box, clips it there, turns the engine's cycles into milliseconds
//   (one cycle a second, the still frame at 1.5 s, the moment the notebook held under reduced motion) and, if the
//   routine throws, draws the entry's concept picture from then on.
//
// - Spec 0068 (DICT-RECONCILE): the readable size. Some routines label their drawings at 8 to 10px on their own box,
//   which the painter scales down further; the painter hands each routine a context whose font is never smaller than
//   MIN_FONT_PX (11px) once drawn, whatever size the routine asks for (minFontContext).
//
// - Spec 0073 (DICT-RECONCILE): every card animates. A routine that draws the same frame at every moment (tried once on
//   an offscreen canvas, isStill) gets the engine's sweep, a soft band of light crossing its picture (paintSweep).
//
// Packs load with a dynamic import (packs/index.ts), once each, so a page fetches only the packs its cards need.
import { MIN_FONT_PX, STILL_T, VH, VW, toRgb, type Painter, type Tone, type VisualFamily } from '../dictionary-visual-engine'
import { PACK_LOADERS } from './packs'

type G = CanvasRenderingContext2D
export type PackDraw = (g: G, ms: number) => void
export interface PackCard { num: string; name: string; w: number; h: number; draw: PackDraw }
export interface PackScope {
  globals: Record<'dv' | 'app' | 'document' | 'window' | 'performance' | 'requestAnimationFrame' | 'getComputedStyle' | 'matchMedia' | 'localStorage', unknown>
  card(box: unknown, draw: (g: G, t: number) => void, w: number, h: number): void
  rgb(name: string): number[]
  node(): unknown
}
export type PackRun = (scope: PackScope, input: { page?: string }) => Promise<void>

export const PACK_IDS: readonly string[] = Object.keys(PACK_LOADERS)
export const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'
/** The notebook's time of the still frame: what its pages drew under reduced motion. */
export const STILL_MS = 1500

// The notebook theme's variables, as the web app's tokens.
const VARS: Record<string, Exclude<keyof Tone, 'dark'>> = {
  '--background-primary': 'bg', '--background-secondary': 'surface', '--background-modifier-border': 'border',
  '--text-normal': 'text', '--text-muted': 'muted', '--text-faint': 'muted', '--interactive-accent': 'accent',
  '--color-red': 'danger', '--color-orange': 'c2', '--color-yellow': 'warn', '--color-green': 'c3', '--color-cyan': 'info',
  '--color-blue': 'c1', '--color-purple': 'purple',
}

/** Something that answers any property with itself and any call with itself, so a page helper never throws. */
const ANY: unknown = new Proxy(function () {} as unknown as object, {
  get: (_t, k) => (k === 'then' || k === Symbol.iterator ? undefined : k === Symbol.toPrimitive ? () => '' : k === 'length' ? 0 : ANY),
  apply: () => ANY,
})
interface StubNode { tag: string; cls: string; text: string; parent: StubNode | null; kids: StubNode[] }
function node(tag = 'div', cls = '', parent: StubNode | null = null): StubNode {
  const n = { tag, cls, text: '', parent, kids: [] as StubNode[], isConnected: true, clientWidth: 0, clientHeight: 0 } as StubNode & Record<string, unknown>
  const methods: Record<string, unknown> = {
    createEl: (t: string, o?: { cls?: string; text?: unknown }) => { const c = node(t, String(o?.cls ?? ''), n); if (o?.text !== undefined) c.text = String(o.text); n.kids.push(c); return c },
    createDiv: (o?: { cls?: string; text?: unknown }) => (methods.createEl as (t: string, o?: unknown) => StubNode)('div', o),
    createSpan: (o?: { cls?: string; text?: unknown }) => (methods.createEl as (t: string, o?: unknown) => StubNode)('span', o),
    setText: (s: unknown) => { n.text = String(s) },
    appendText: (s: unknown) => { n.text += String(s) },
    querySelector: () => null, querySelectorAll: () => [],
  }
  return new Proxy(n, {
    get: (t, k) => (k in methods ? methods[k as string] : k in t ? (t as Record<string | symbol, unknown>)[k] : k === 'then' || typeof k === 'symbol' ? undefined : ANY),
    set: (t, k, v) => { (t as Record<string | symbol, unknown>)[k] = v; return true },
  })
}
function find(n: StubNode, ok: (x: StubNode) => boolean): StubNode | null {
  if (ok(n)) return n
  for (const k of n.kids) { const f = find(k, ok); if (f) return f }
  return null
}

/** One page of one pack, run: its cards by number, and its theme. */
export interface PackPage { cards: Map<string, PackCard>; setTone(t: Tone): void }

export function runPack(run: PackRun, page: string, tone: Tone): Promise<PackPage> {
  const cards = new Map<string, PackCard>()
  const onTheme: (() => void)[] = []
  let current = tone
  const rgb = (name: string): number[] => toRgb(current[VARS[name] ?? 'muted'])
  const style = { getPropertyValue: (name: string) => (name === '--font-monospace' ? MONO : VARS[name] ? current[VARS[name]] : ''), color: '' }
  const scope: PackScope = {
    globals: {
      dv: new Proxy({ container: node(), pages: () => [], current: () => null }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : ANY) }),
      app: new Proxy({ workspace: new Proxy({ on: (ev: string, cb: () => void) => { if (ev === 'css-change') onTheme.push(cb); return {} }, offref: () => {} }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : ANY) }) }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : ANY) }),
      document: new Proxy({ getElementById: () => null, head: node('head'), body: node('body'), createElement: (t: string) => node(t) }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : ANY) }),
      window: new Proxy({ devicePixelRatio: 1 }, { get: (t, k) => (k in t ? t[k as keyof typeof t] : ANY) }),
      performance: { now: () => 0 },
      requestAnimationFrame: () => 0,
      getComputedStyle: () => style,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    },
    card(box, draw, w, h) {
      const b = box as StubNode
      const num = find(b, (x) => /-n$/.test(x.cls))?.text.trim() ?? ''
      const name = find(b, (x) => x.tag === 'b')?.text ?? ''
      if (num && !cards.has(num)) cards.set(num, { num, name, w, h, draw: draw as PackDraw })
    },
    rgb,
    node: () => node(),
  }
  const setTone = (t: Tone) => { if (t === current) return; current = t; for (const f of onTheme) f() }
  return run(scope, page === 'default' ? {} : { page }).then(() => ({ cards, setTone }))
}

// ---------- draw keys and loading ----------
export interface DrawKey { pack: string; page: string; num: string }
/** A draw key (pack/page, a hash sign, the number: effect-words, page catalogue, word 224) as its pack, page and number; null for a key no pack draws. */
export function parseDrawKey(key: string): DrawKey | null {
  const m = /^([a-z0-9-]+)\/([a-z0-9-]+)#([0-9]+[a-z]?)$/.exec(key)
  return m && PACK_IDS.includes(m[1]) ? { pack: m[1], page: m[2], num: m[3] } : null
}

const pages = new Map<string, Promise<PackPage>>()
const stats = { packs: 0, pages: 0, cards: 0, errors: 0, failedPages: 0 }
export const bespokeStats = () => ({ ...stats })
function publish() {
  if (typeof window !== 'undefined') (window as unknown as { __HUB_DICTIONARY_BESPOKE__?: typeof stats }).__HUB_DICTIONARY_BESPOKE__ = { ...stats }
}
const loaded = new Set<string>()

/** The page of a pack, run once and kept. */
export function loadPackPage(pack: string, page: string, tone: Tone): Promise<PackPage> {
  const id = `${pack}/${page}`
  let p = pages.get(id)
  if (!p) {
    const load = PACK_LOADERS[pack]
    p = (load ? load() : Promise.reject(new Error(`no pack ${pack}`)))
      .then((m) => { if (!loaded.has(pack)) { loaded.add(pack); stats.packs++ } return runPack(m.default, page, tone) })
      .then((pg) => { stats.pages++; stats.cards += pg.cards.size; publish(); return pg })
      .catch((e) => { stats.failedPages++; publish(); throw e })
    pages.set(id, p)
  }
  return p
}

/** Spec 0068: `font` with its px size raised to at least `min` (a CSS font shorthand; other sizes and units kept). */
export function clampFont(font: string, min: number): string {
  return String(font).replace(/(\d+(?:\.\d+)?)px/, (m, n) => (Number(n) < min ? `${Math.ceil(min * 100) / 100}px` : m))
}

const fontContexts = new WeakMap<object, Map<number, G>>()
/** Spec 0068: `g` as a routine sees it: every property and method the real context's, but a font set smaller than `min`
 *  (in the routine's own units) is set at `min`. One per context and size, kept; methods bound to the real context. */
export function minFontContext(g: G, min: number): G {
  let bySize = fontContexts.get(g)
  if (!bySize) { bySize = new Map(); fontContexts.set(g, bySize) }
  const known = bySize.get(min)
  if (known) return known
  const bound = new Map<PropertyKey, unknown>()
  const ctx = new Proxy(g, {
    get(target, key) {
      const v = Reflect.get(target, key, target)
      if (typeof v !== 'function') return v
      if (!bound.has(key)) bound.set(key, (v as (...a: unknown[]) => unknown).bind(target))
      return bound.get(key)
    },
    set(target, key, value) { return Reflect.set(target, key, key === 'font' ? clampFont(value, min) : value, target) },
  })
  bySize.set(min, ctx)
  return ctx
}

/** The painter of a ported routine: the card's own drawing, scaled into the engine's box; `fallback` if it ever throws. */
/** Spec 0073 (DICT-RECONCILE): a routine that draws the same frame at every time is still; it gets the engine's sweep (a
 *  soft band of light crossing its picture every SWEEP_S cycles), so every card animates. Pure: `t` in cycles. */
export const SWEEP_S = 3.2
export function paintSweep(g: G, t: number, tone: Tone) {
  const u = (((t % SWEEP_S) + SWEEP_S) % SWEEP_S) / SWEEP_S, x = -40 + u * (VW + 80)
  const [r, gr, b] = toRgb(tone.info)
  const band = g.createLinearGradient(x - 28, 0, x + 28, 0)
  band.addColorStop(0, `rgba(${r},${gr},${b},0)`); band.addColorStop(0.5, `rgba(${r},${gr},${b},0.22)`); band.addColorStop(1, `rgba(${r},${gr},${b},0)`)
  g.save(); g.globalCompositeOperation = 'source-over'; g.globalAlpha = 1; g.fillStyle = band; g.fillRect(x - 28, 0, 56, VH)
  g.fillStyle = `rgba(${r},${gr},${b},0.55)`; g.fillRect(x - 0.5, VH - 3, 1.5, 3); g.restore()
}

/** Spec 0073: whether a routine draws the same pixels at three moments of its cycle, tried once on an offscreen canvas;
 *  null where the page has none (the server, the tests), which leaves the routine as it is. */
export function isStill(paint: (g: G, t: number) => void): boolean | null {
  if (typeof OffscreenCanvas === 'undefined') return null
  try {
    const frames = [STILL_T, STILL_T + 0.7, STILL_T + 1.9].map((t) => {
      const c = new OffscreenCanvas(VW, VH), g = c.getContext('2d') as unknown as G | null
      if (!g) return null
      paint(g, t)
      return g.getImageData(0, 0, VW, VH).data
    })
    if (frames.some((f) => !f)) return null
    const [a, ...rest] = frames as Uint8ClampedArray[]
    return rest.every((f) => f.length === a.length && f.every((v, i) => v === a[i]))
  } catch {
    return null
  }
}

export function bespokePainter(key: string, page: PackPage, card: PackCard, family: VisualFamily, fallback: Painter): Painter {
  let failed = false
  let still: boolean | null | undefined
  const s = Math.min(VW / card.w, VH / card.h)
  // Spec 0068: the smallest font, in the routine's units, that is MIN_FONT_PX once scaled by s into the engine's box
  // (whose 280 units are drawn at least 280 CSS px wide on a card).
  const minFont = MIN_FONT_PX / s
  const paint = (g: G, t: number) => {
    g.save()
    try {
      g.translate((VW - card.w * s) / 2, (VH - card.h * s) / 2); g.scale(s, s)
      g.beginPath(); g.rect(0, 0, card.w, card.h); g.clip()
      g.globalAlpha = 1; g.globalCompositeOperation = 'source-over'; g.shadowBlur = 0; g.shadowOffsetX = 0; g.shadowOffsetY = 0
      g.setLineDash([]); g.lineDashOffset = 0; g.lineWidth = 1; g.lineCap = 'butt'; g.lineJoin = 'miter'; g.filter = 'none'
      g.font = `${Math.max(10, Math.ceil(minFont * 100) / 100)}px ${MONO}`; g.textAlign = 'start'; g.textBaseline = 'alphabetic'; g.imageSmoothingEnabled = true
      card.draw(minFontContext(g, minFont), Math.max(0, (t - STILL_T) * 1000 + STILL_MS))
    } finally {
      g.restore()
    }
  }
  return {
    family, routine: `notebook:${key}`, periodMs: 1000, kind: 'bespoke',
    draw(g, t, tone) {
      if (failed) { fallback.draw(g, t, tone); return }
      page.setTone(tone)
      try {
        // Spec 0073: tried once, after the tone is set, whether this routine moves at all.
        if (still === undefined) still = isStill(paint)
        paint(g, t)
        if (still) paintSweep(g, t, tone)
      } catch {
        failed = true; stats.errors++; publish()
      }
    },
  }
}

/** The ported routine for `key`, ready to paint; null when no pack draws it or its pack fails to load. */
export async function loadBespoke(key: string, family: VisualFamily, fallback: Painter, tone: Tone): Promise<Painter | null> {
  const k = parseDrawKey(key)
  if (!k) return null
  try {
    const page = await loadPackPage(k.pack, k.page, tone)
    const card = page.cards.get(k.num)
    return card ? bespokePainter(key, page, card, family, fallback) : null
  } catch {
    return null
  }
}

/** What a bespoke card shows while its pack loads: nothing but its background, so no other picture flashes first. */
export function pendingPainter(key: string, family: VisualFamily): Painter {
  return { family, routine: `notebook:${key}`, periodMs: 1000, kind: 'pending', draw: () => {} }
}
