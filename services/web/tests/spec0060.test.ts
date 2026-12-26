import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import path from 'node:path'
import { CARDS, VISUALS_META, WORDS, queryDictionary } from '@/lib/dictionary'
import { DEFAULT_TONE, STILL_T, VH, VW, conceptLabels, paintFrame, painterFor, type Tone, type VisualSpec } from '@/lib/dictionary-visual-engine'
import { PACK_IDS, bespokePainter, loadBespoke, loadPackPage, parseDrawKey, type PackCard, type PackPage } from '@/lib/dictionary-visuals/kit'
import { PACK_LOADERS } from '@/lib/dictionary-visuals/packs'
import { AnimatedTermVisual } from '@/components/dictionary/AnimatedTermVisual'
import Dictionary from '@/app/dictionary/page'

// Spec 0060: the owner's own word pictures, ported from the notebook's thirteen drawing scripts into lazily loaded
// packs, with words 1 to 100 (live HTML in the notebook) drawn by hand in a fourteenth, so every one of the 1,453 words
// and the paper terms that match one has its own routine, in both themes; every other entry gets a concept picture
// labelled from its own meaning; and no private text in the packs or the built app.

const VIS = path.join('src', 'lib', 'dictionary-visuals')
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

// The light slate theme's tokens (tokens.css), beside DEFAULT_TONE's dark ones.
const LIGHT: Tone = {
  bg: '#eef1f3', surface: '#ffffff', raised: '#e4e9ec', text: '#1c2428', muted: '#4c5a63', border: '#c3cdd2', accent: '#3b7316',
  info: '#1d5a9e', warn: '#7a4b00', danger: '#a4261c', c1: '#2a78d6', c2: '#d95926', c3: '#168a62', purple: '#8e75b2', dark: false,
}

// A strict stand-in for CanvasRenderingContext2D: only the real API's methods exist, so a routine calling anything else
// throws here as it would in a browser; every fill and stroke colour is recorded.
function strictCtx() {
  const fills: string[] = []
  const texts: string[] = []
  const fonts: number[] = []
  let ops = 0
  let geo = 0 // a checksum of every call's numbers and every property set, so a moved or faded shape is a changed picture
  const mark = (v: unknown) => { for (const ch of String(v)) geo = (geo * 31 + ch.charCodeAt(0)) % 1e9 }
  const grad = () => ({ addColorStop: (o: number, c: string) => { if (!(o >= 0 && o <= 1)) throw new RangeError(`colour stop ${o}`); mark(c) } })
  const methods = {
    save() {}, restore() {}, scale() {}, rotate() {}, translate() {}, transform() {}, setTransform() {}, resetTransform() {}, getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    createLinearGradient: grad, createRadialGradient: (...a: number[]) => { if (a[2] < 0 || a[5] < 0) throw new RangeError('negative radius'); return grad() }, createConicGradient: grad,
    createPattern: () => null, clearRect() {}, fillRect() { ops++ }, strokeRect() { ops++ }, beginPath() {}, closePath() {}, fill() { ops++ }, stroke() { ops++ }, clip() {},
    isPointInPath: () => false, isPointInStroke: () => false, fillText(s: string) { ops++; texts.push(String(s)) }, strokeText() { ops++ },
    measureText: (s: string) => ({ width: String(s).length * 6, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
    drawImage() { ops++ }, createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(Math.max(0, w * h * 4)) }), putImageData() {},
    moveTo() {}, lineTo() {}, bezierCurveTo() {}, quadraticCurveTo() {},
    arc(_x: number, _y: number, r: number) { if (r < 0) throw new RangeError(`negative radius ${r}`) },
    arcTo(_a: number, _b: number, _c: number, _d: number, r: number) { if (r < 0) throw new RangeError(`negative radius ${r}`) },
    ellipse(_x: number, _y: number, rx: number, ry: number) { if (rx < 0 || ry < 0) throw new RangeError('negative radius') },
    rect() {}, roundRect(_x: number, _y: number, _w: number, _h: number, r?: number | number[]) { if ([r ?? 0].flat().some((v) => v < 0)) throw new RangeError('negative radius') },
    setLineDash() {}, getLineDash: () => [], drawFocusIfNeeded() {},
  }
  const props: Record<string, unknown> = { canvas: { width: VW * 2, height: VH * 2 }, fillStyle: '#000', strokeStyle: '#000', globalAlpha: 1, font: '10px sans-serif' }
  const ctx = new Proxy(props, {
    get: (t, k: string) => {
      if (!(k in methods)) return t[k]
      const m = methods[k as keyof typeof methods] as (...a: unknown[]) => unknown
      return (...a: unknown[]) => { for (const v of a) if (typeof v === 'number') geo = (geo * 31 + Math.round(v * 100)) % 1e9; return m(...a) }
    },
    set: (t, k: string, v) => {
      t[k] = v
      mark(`${k}=${typeof v === 'object' ? 'gradient' : v}`)
      if (k === 'fillStyle' || k === 'strokeStyle') fills.push(String(v))
      if (k === 'font') fonts.push(Number(/(\d+(?:\.\d+)?)px/.exec(String(v))?.[1] ?? 0))
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return { ctx, fills, texts, fonts, ops: () => ops, geo: () => geo }
}

const pageCache = new Map<string, Promise<PackPage>>()
const page = (pack: string, pg: string) => { const id = `${pack}/${pg}`; if (!pageCache.has(id)) pageCache.set(id, loadPackPage(pack, pg, DEFAULT_TONE)); return pageCache.get(id)! }
const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const META_PAGES = VISUALS_META as unknown as { pages: Record<string, Record<string, number[]>>; files: Record<string, string> }

describe('VIS-PIPELINE: thirteen ported packs and one drawn by hand, loaded on demand', () => {
  it('lists the thirteen drawing scripts and the hand-drawn pack, each at its recorded sha256, one dynamic import each', () => {
    expect(VISUALS_META.packs).toEqual([
      'words', 'effect-words', 'round-two-words', 'new-category-words', 'method-words', 'gap-words', 'wall-words',
      'vocabulary-words', 'networking-words', 'crypto-words', 'agent-design-words', 'bookmark-animation-words', 'word-versions',
      'try', 'lab',
    ])
    expect((VISUALS_META as unknown as { hand_drawn: Record<string, string> }).hand_drawn).toEqual({ try: 'foundations', lab: 'foundations' })
    expect([...PACK_IDS]).toEqual(VISUALS_META.packs)
    expect(Object.keys(PACK_LOADERS)).toEqual(VISUALS_META.packs)
    for (const [f, want] of Object.entries(META_PAGES.files)) expect(sha(readFileSync(path.join(VIS, f))), f).toBe(want)
    const index = readFileSync(path.join(VIS, 'packs', 'index.ts'), 'utf8')
    expect(index.match(/\(\) => import\('\.\/[a-z-]+'\)/g)).toHaveLength(15)
    expect(index).toContain("'try': () => import('./foundations')")
    expect(index).toContain("'lab': () => import('./foundations')")
    // No file outside packs/index.ts imports a pack statically, so the app's first load carries none of them.
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p] })
    for (const f of walk('src').filter((f) => /\.tsx?$/.test(f) && !f.includes(`${path.sep}packs${path.sep}`))) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/from ['"][^'"]*dictionary-visuals\/packs\/[a-z-]+['"]/)
    }
  })
})

describe('VIS-BESPOKE: every ported routine draws, in both themes, with 0 thrown errors', () => {
  it('runs each pack page and keeps exactly the words its draw keys name, each under its own term', async () => {
    let n = 0
    const misnamed: string[] = []
    for (const [pack, pages] of Object.entries(META_PAGES.pages)) {
      for (const [pg, ids] of Object.entries(pages)) {
        const p = await page(pack, pg)
        if (pack === 'word-versions') { expect(p.cards.size).toBe(48); continue }
        expect([...p.cards.keys()].map(Number), `${pack}/${pg}`).toEqual(ids)
        for (const id of ids) { const w = WORDS[id - 1]; if (norm(p.cards.get(String(id))!.name) !== norm(w.term)) misnamed.push(`#${id}`) }
        n += ids.length
      }
    }
    expect(misnamed).toEqual([])
    expect(n).toBe(1453)
  })
  it('draws every one of the 1,501 routines (1,453 words and 48 versions) at t = 0 and t = 1.2, dark and light, without a throw', async () => {
    const failed: string[] = []
    let drawn = 0
    for (const [pack, pages] of Object.entries(META_PAGES.pages)) {
      for (const pg of Object.keys(pages)) {
        const p = await page(pack, pg)
        for (const card of p.cards.values()) {
          const key = `${pack}/${pg}#${card.num}`
          for (const tone of [DEFAULT_TONE, LIGHT]) {
            for (const t of [0, 1.2]) {
              const r = strictCtx()
              p.setTone(tone)
              try { card.draw(r.ctx, Math.max(0, (t - STILL_T) * 1000 + 1500)); drawn++ } catch (e) { failed.push(`${key} t=${t} ${tone.dark ? 'dark' : 'light'}: ${(e as Error).message}`) }
              if (r.ops() === 0) failed.push(`${key}: drew nothing`)
            }
          }
        }
      }
    }
    expect(failed).toEqual([])
    expect(drawn).toBe(1501 * 4)
  }, 60_000)
  it('draws words 1 to 100 by hand, each its own picture, in the theme\'s colours and with no hex literal', async () => {
    const sigs = new Map<string, number>()
    const themed: number[] = [], still: number[] = []
    for (const w of WORDS.slice(0, 100)) {
      const k = parseDrawKey(w.draw_key)!
      const p = await page(k.pack, k.page)
      const card = p.cards.get(k.num)!
      expect([card.w, card.h], w.draw_key).toEqual([220, 80])
      const paint = (tone: Tone) => { p.setTone(tone); const r = strictCtx(); card.draw(r.ctx, 1500); return r }
      const dark = paint(DEFAULT_TONE), light = paint(LIGHT)
      const sig = `${dark.ops()}|${dark.geo()}|${dark.texts.join('|')}|${dark.fills.join('|')}`
      if (sigs.has(sig)) throw new Error(`#${w.word_id} draws the same picture as #${sigs.get(sig)}`)
      sigs.set(sig, w.word_id)
      if (dark.fills.join() !== light.fills.join()) themed.push(w.word_id)
      // Animated: the picture changes over a few seconds.
      p.setTone(DEFAULT_TONE)
      const frames = new Set([1500, 2300, 3100, 4400, 5300].map((ms) => { const r = strictCtx(); card.draw(r.ctx, ms); return `${r.texts.join('|')}|${r.fills.join('|')}|${r.ops()}|${r.geo()}` }))
      if (frames.size < 2) still.push(w.word_id)
    }
    expect(sigs.size).toBe(100)
    expect(themed).toHaveLength(100)
    expect(still).toEqual([])
    const src = readFileSync(path.join(VIS, 'packs', 'foundations.ts'), 'utf8')
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(src).not.toMatch(/@ts-nocheck|eslint-disable/)
  })
  it('reads the theme: the same routine paints with the dark tokens in dark and the light ones in light', async () => {
    const p = await page('agent-design-words', 'default')
    const card = p.cards.get('1403')!
    const paint = (tone: Tone) => { p.setTone(tone); const r = strictCtx(); card.draw(r.ctx, 1500); return r.fills.join(' ') }
    const dark = paint(DEFAULT_TONE), light = paint(LIGHT)
    expect(dark).not.toBe(light)
    expect(dark).toContain('rgba(154,171,178') // --muted, dark
    expect(light).toContain('rgba(76,90,99') // --muted, light
  })
  it('paints a ported routine through the engine scaled into its 280 x 112 box, and falls back to the concept picture if it throws', async () => {
    const w = WORDS[1402]
    const concept = painterFor({ family: w.visual_family, seed: 1, term: w.term })
    const p = await loadBespoke(w.draw_key, concept.family, concept, DEFAULT_TONE)
    expect(p).toMatchObject({ kind: 'bespoke', routine: 'notebook:agent-design-words/default#1403', periodMs: 1000 })
    const r = strictCtx()
    paintFrame(r.ctx, p!, STILL_T, DEFAULT_TONE, 1)
    expect(r.texts).toContain('question')
    const boom: PackCard = { num: '1', name: 'x', w: 220, h: 80, draw: () => { throw new Error('boom') } }
    const pageStub: PackPage = { cards: new Map(), setTone() {} }
    const safe = bespokePainter('words/words-4#101', pageStub, boom, 'ui_layout', concept)
    expect(() => paintFrame(strictCtx().ctx, safe, 0.2, DEFAULT_TONE, 1)).not.toThrow()
    const after = strictCtx(); safe.draw(after.ctx, 0.3, DEFAULT_TONE)
    expect(after.texts.length).toBeGreaterThan(0) // the concept picture now
    expect(await loadBespoke('try/words#1', 'ui_layout', concept, DEFAULT_TONE)).toMatchObject({ kind: 'bespoke', routine: 'notebook:try/words#1' })
    expect(parseDrawKey('lab/words-3#65')).toEqual({ pack: 'lab', page: 'words-3', num: '65' })
    expect(parseDrawKey('nope/words#1')).toBeNull()
  })
})

describe('VIS-COVERAGE: which cards the notebook draws', () => {
  it('draws all 1,453 words with their own routine: 1,353 ported, words 1 to 100 drawn by hand', () => {
    const bespoke = CARDS.filter((c) => c.source === 'words' && c.visual)
    expect(bespoke).toHaveLength(1453)
    expect(VISUALS_META.bespoke_words).toBe(1453)
    expect(CARDS.filter((c) => c.source === 'words' && !c.visual)).toEqual([])
    expect(bespoke.filter((c) => /^(try|lab)\//.test(c.visual)).map((c) => c.num)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1))
    expect(bespoke.every((c) => c.visual === c.drawKey && parseDrawKey(c.visual))).toBe(true)
  })
  it('draws the paper terms that name a ported word with that word\'s routine, the agent-design words first', () => {
    const pdf = CARDS.filter((c) => c.source === 'pdf' && c.visual)
    expect(pdf).toHaveLength(VISUALS_META.pdf_bespoke)
    expect(pdf.length).toBe(99)
    const ge = CARDS.find((c) => c.source === 'pdf' && c.term === 'Harness Engineering')!
    expect(ge).toMatchObject({ visual: 'agent-design-words/default#1411', visualFrom: 1411 })
    expect(CARDS.find((c) => c.source === 'pdf' && c.term === 'RAG')).toMatchObject({ visualFrom: 1084 })
    for (const c of pdf) expect(WORDS[c.visualFrom! - 1].draw_key, c.key).toBe(c.visual)
    // Homonyms keep a concept picture: the paper's ACE is not the notebook's Atlas-Calendar-Efforts folders.
    // The paper's state is an agent's, not word 62's look of a button.
    for (const t of ['ACE', 'HARBOR', 'base', 'validators', 'state', 'states']) expect(CARDS.find((c) => c.source === 'pdf' && c.term === t)!.visual, t).toBe('')
  })
  it('labels every concept picture with the entry\'s own term and words from its meaning, at 11px or more', () => {
    const missing: string[] = []
    for (const c of CARDS.filter((x) => !x.visual)) {
      const spec: VisualSpec = { family: c.family, seed: c.seed, term: c.term, category: c.category, num: c.num, definition: c.definition, aka: c.aka }
      const r = strictCtx()
      paintFrame(r.ctx, painterFor(spec), STILL_T, DEFAULT_TONE, 1)
      const drawn = r.texts.join(' | ')
      const words = conceptLabels(c.term, c.definition, c.aka)
      const head = c.term.slice(0, 4)
      if (!drawn.includes(head) && !words.some((w) => drawn.includes(w.replace('…', '').slice(0, 4)))) missing.push(c.key)
      if (r.fonts.some((px) => px < 11)) missing.push(`${c.key}: text under 11px`)
    }
    expect(missing).toEqual([])
    expect(conceptLabels('benchmark', 'A benchmark defines tasks, an evaluation protocol, and scoring rules.')).toEqual(['defines', 'tasks', 'evaluation', 'protocol', 'scoring', 'rules'])
    expect(conceptLabels('callbacks', 'A word the paper names only in a figure or table (page 30), with no sentence about it; its context: task ownership, shared state, persistence, callbacks, and tracing [12, 40]'))
      .toEqual(['persistence', 'tracing', 'state', 'shared', 'ownership', 'task'])
  })
})

describe('VIS-UI: the card says whose picture it is', () => {
  it('renders a ported word\'s canvas as the notebook\'s, a matched paper term\'s too, and a concept one otherwise', async () => {
    const card = (key: string) => CARDS.find((c) => c.key === key)!
    const html = (key: string) => { const c = card(key); return renderToStaticMarkup(createElement(AnimatedTermVisual, { spec: { family: c.family, seed: c.seed, term: c.term, num: c.num, definition: c.definition, aka: c.aka, visual: c.visual } })) }
    expect(html('w1403')).toMatch(/data-routine="notebook:agent-design-words\/default#1403" data-visual="bespoke" data-painter="pending"/)
    expect(html('w1436')).toMatch(/data-routine="bookmark-1436" data-visual="bespoke" data-painter="bespoke"/)
    expect(html('w1')).toMatch(/data-routine="notebook:try\/words#1" data-visual="bespoke" data-painter="pending"/)
    expect(html('w65')).toContain('data-routine="notebook:lab/words-3#65"')
    const first = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({}) }))
    expect(first.match(/data-visual="bespoke"/g)).toHaveLength(24)
    expect(first).not.toContain('data-visual="concept"')
    const pdfKey = CARDS.find((c) => c.source === 'pdf' && c.visualFrom === 1411)!.key
    expect(html(pdfKey)).toContain('data-routine="notebook:agent-design-words/default#1411"')
    const page = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({ source: 'words', page: '60' }) }))
    expect(page.match(/data-visual="bespoke"/g)).toHaveLength(24)
    expect(page).toContain('class="chip dv-vis dv-vis-bespoke"')
    const pdf = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({ source: 'pdf', q: 'Harness Engineering' }) }))
    expect(pdf).toContain('notebook · as #1411')
    expect(queryDictionary({ source: 'pdf' }).cards.every((c) => typeof c.visual === 'string')).toBe(true)
  })
})

// The image hygiene check's pattern (ci/image), and the owner's first name by its sha256 so the test never spells it.
const HYGIENE = /(BEGIN [A-Z ]*PRIVATE KEY|ts\.net|100\.[0-9]+\.[0-9]+\.[0-9]+|10\.[0-9]+\.[0-9]+\.[0-9]+)/
// A home folder, the notebook's repository name and a tool's private folder, each spelled in parts so no tracked file holds it.
const PRIVATE = new RegExp(['/Us' + 'ers/', 'agent' + '-notebook', '\\.gem' + 'ini(?![A-Za-z0-9])'].join('|'))
const OWNER_SHA = 'bb472edb86809a761936d90c70aeb4346618aa71da7a00c16e334863499108fd'
const DICT_CHUNK = /w[45]-card|notebook:[a-z-]+\/|dv-canvas/
const ownerIn = (s: string, prefix: boolean) => (s.match(/[A-Za-z]+/g) ?? []).some((w) => sha((prefix ? w.slice(0, 3) : w).toLowerCase()) === OWNER_SHA)

describe('VIS-HYGIENE: nothing private in the packs or the built app', () => {
  it('has no private address, tailnet name, home folder, notebook name or owner\'s name in src/lib/dictionary-visuals', () => {
    for (const f of [...readdirSync(VIS).map((f) => path.join(VIS, f)), ...readdirSync(path.join(VIS, 'packs')).map((f) => path.join(VIS, 'packs', f))]) {
      if (statSync(f).isDirectory()) continue
      const s = readFileSync(f, 'utf8')
      expect(s, f).not.toMatch(HYGIENE)
      expect(s, f).not.toMatch(PRIVATE)
      expect(ownerIn(s, true), f).toBe(false)
    }
    // The networking pictures keep their lessons with documentation addresses.
    const net = readFileSync(path.join(VIS, 'packs', 'networking-words.ts'), 'utf8')
    for (const s of ['"192.0.2.2"', '"to 192.0.2.7"', '["192.0/16", "via A"]', '"/26 is longest: wins"', '["10/8", 0]', '"192.0.2.0/24"', 'nd(g, 4, 10, 46, 16']) expect(net).toContain(s)
  })
  it.skipIf(!existsSync(path.join('.next', 'static')))('has none of them in the built .next output either', () => {
    // Spec 0062: next build writes this checkout's own absolute folder into its server manifests (outputFileTracingRoot,
    // appDir), which on a developer's machine is under a home folder. That folder, and only it, is masked before the
    // check, so any other home folder, notebook name or address still fails; the image's /app and CI's checkout hold none.
    const roots = [...new Set([process.cwd(), path.resolve('..', '..')].flatMap((r) => [r, realpathSync(r)]))].sort((a, b) => b.length - a.length)
    const unroot = (s: string) => roots.reduce((t, r) => t.split(r).join('<checkout>'), s)
    expect(PRIVATE.test(unroot(`${roots[0]}/x ${'/Us' + 'ers/'}someone-else/y`))).toBe(true)  // only the checkout is masked
    const hits: string[] = []
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f)
        if (f === 'cache' || f === 'node_modules') continue
        const st = statSync(p)
        if (st.isDirectory()) { walk(p); continue }
        if (st.size > 8_000_000 || !/\.(js|json|html|rsc|txt|css|map|body|meta)$/.test(f)) continue
        const s = unroot(readFileSync(p, 'utf8'))
        // The owner's name is checked in the dictionary's own chunks (the packs, the kit, the page); other pages are not this spec's.
        if (HYGIENE.test(s) || PRIVATE.test(s) || (DICT_CHUNK.test(s) && ownerIn(s, false))) hits.push(p)
      }
    }
    walk('.next')
    expect(hits).toEqual([])
  })
})
