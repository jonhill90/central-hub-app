import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import {
  CARDS, DICT_META, PAGE_SIZE, PDF_TERMS, PDF_VOCAB, WORDS, dictionaryFacets, pageList, queryDictionary, searchCards, searchVocab,
} from '@/lib/dictionary'
import {
  BOOKMARK_IDS, BOOKMARK_WORDS, DEFAULT_TONE, FAMILIES, MAX_DPR, MIN_FONT_PX, STILL_T, VISUAL_FAMILIES, VW, clampDpr,
  createVisualScheduler, paintFrame, painterFor, type SchedulerEnv, type VisualSpec,
} from '@/lib/dictionary-visual-engine'
import Dictionary from '@/app/dictionary/page'
import { GET } from '@/app/api/v1/dictionary/route'
import { DictionaryExplorer } from '@/components/dictionary/DictionaryExplorer'
import { validator } from '../contract/schema'

// Spec 0055: the complete animated visual dictionary: all 1,453 inbox words and all 996 terms of arXiv:2608.21156v2,
// each with an animated Canvas 2D picture, and the paper's 5,190-word page index.

const DATA = path.join('src', 'lib', 'dictionary-data')
const sha = (f: string) => createHash('sha256').update(readFileSync(path.join(DATA, f))).digest('hex')

// A 2D context that records every call and assignment, so a frame can be compared with another and its fonts read.
function recorder() {
  const log: string[] = []
  const fonts: number[] = []
  const store: Record<string, unknown> = {}
  const f = (v: unknown) => (typeof v === 'number' ? v.toFixed(2) : typeof v === 'string' ? v : typeof v)
  const ctx = new Proxy(store, {
    get(t, p: string) {
      if (p in t) return t[p]
      if (p === 'measureText') return (s: string) => ({ width: s.length * 6.6 })
      if (p === 'createLinearGradient' || p === 'createRadialGradient') return () => ({ addColorStop: (o: number, c: string) => log.push(`stop(${f(o)},${c})`) })
      return (...a: unknown[]) => { log.push(`${p}(${a.map(f).join(',')})`) }
    },
    set(t, p: string, v) {
      t[p] = v
      log.push(`${p}=${f(v)}`)
      if (p === 'font') fonts.push(Number(/(\d+(?:\.\d+)?)px/.exec(String(v))?.[1] ?? 0))
      return true
    },
  }) as unknown as CanvasRenderingContext2D
  return { ctx, log, fonts }
}
const specOf = (c: (typeof CARDS)[number]): VisualSpec => ({ family: c.family, seed: c.seed, term: c.term, category: c.category, num: c.num })
function frame(spec: VisualSpec, t: number) {
  const r = recorder()
  paintFrame(r.ctx, painterFor(spec), t, DEFAULT_TONE, 1)
  return r
}

describe('DICT-IMPORT: the data reconciles one to one with the two manifests', () => {
  it('holds all 1,453 numbered words, ids 1..1453 with none missing, and every field the spec names', () => {
    expect(WORDS).toHaveLength(1453)
    expect(WORDS.map((w) => w.word_id)).toEqual(Array.from({ length: 1453 }, (_, i) => i + 1))
    for (const w of WORDS) {
      expect(Object.keys(w).sort()).toEqual(['aka', 'category', 'definition', 'draw_key', 'source_group', 'term', 'visual_family', 'when', 'word_id'])
      expect(w.term.length, `#${w.word_id}`).toBeGreaterThan(0)
      expect(w.definition.length, `#${w.word_id}`).toBeGreaterThan(0)
    }
  })
  it('holds all 996 paper terms, each with its pages, and the 5,190-word index of sorted pages', () => {
    expect(PDF_TERMS).toHaveLength(996)
    expect(new Set(PDF_TERMS.map((t) => t.id)).size).toBe(996)
    for (const t of PDF_TERMS) {
      expect(t.pages.length, t.id).toBeGreaterThan(0)
      expect(t.pages).toEqual([...new Set(t.pages)].sort((a, b) => a - b))
      expect(t.pages.every((p) => p >= 1 && p <= DICT_META.source_pdf_pages)).toBe(true)
    }
    const keys = Object.keys(PDF_VOCAB)
    expect(keys).toHaveLength(5190)
    for (const k of keys) expect(PDF_VOCAB[k], k).toEqual([...new Set(PDF_VOCAB[k])].sort((a, b) => a - b))
  })
  it('states the exact counts and sources in manifest-meta.json, each data file at its recorded sha256, and no private path', () => {
    expect(DICT_META).toMatchObject({ words: 1453, pdf_terms: 996, pdf_vocab_tokens: 5190, total_cards: 2449, source_pdf_arxiv: '2608.21156v2' })
    for (const k of ['source_pdf_sha256', 'words_manifest_sha256', 'pdf_manifest_sha256'] as const) expect(DICT_META[k]).toMatch(/^[0-9a-f]{64}$/)
    for (const f of ['words-entries.json', 'pdf-terms.json', 'pdf-vocab-index.json']) expect(DICT_META.files[f], f).toBe(sha(f))
    for (const f of readdirSync(DATA)) expect(readFileSync(path.join(DATA, f), 'utf8')).not.toMatch(new RegExp(['/Us' + 'ers/', 'agent' + '-notebook', '\\.gem' + 'ini'].join('|')))  // spelled in parts: no file holds the text it looks for
    expect(CARDS).toHaveLength(2449)
    expect(new Set(CARDS.map((c) => c.key)).size).toBe(2449)
  })
})

describe('DICT-ENGINE and DICT-BOOKMARK-WORDS: every card has a genuine animated picture', () => {
  it('maps every one of the 2,449 entries to a known family, with 0 unmapped', () => {
    expect(VISUAL_FAMILIES).toEqual([...FAMILIES, 'x_research_motion'])
    expect(FAMILIES).toHaveLength(16)
    const raw = [...WORDS.map((w) => w.visual_family), ...PDF_TERMS.map((t) => t.visual_family)]
    expect(raw.filter((f) => !(VISUAL_FAMILIES as readonly string[]).includes(f))).toEqual([])
    expect(DICT_META.visual_families).toEqual([...VISUAL_FAMILIES])
    // Every family draws some card, so none is dead code.
    for (const f of VISUAL_FAMILIES) expect(CARDS.some((c) => c.family === f), f).toBe(true)
  })
  it('binds all 18 X-research words, 1436 to 1453, to routines of their own, named as the manifest names them', () => {
    expect(BOOKMARK_IDS).toEqual(Array.from({ length: 18 }, (_, i) => 1436 + i))
    expect(DICT_META.x_research_words).toEqual([...BOOKMARK_IDS])
    for (const id of BOOKMARK_IDS) {
      const w = WORDS[id - 1]
      expect(w.visual_family, `#${id}`).toBe('x_research_motion')
      expect(BOOKMARK_WORDS[id].term).toBe(w.term)
      expect(w.draw_key).toBe(`bookmark-animation-words/default#${id}`)
      expect(painterFor({ family: w.visual_family, seed: 1, term: w.term, num: id }).routine).toBe(`bookmark-${id}`)
    }
    expect(WORDS.filter((w) => w.visual_family === 'x_research_motion').map((w) => w.word_id)).toEqual([...BOOKMARK_IDS])
    expect(BOOKMARK_IDS.map((id) => BOOKMARK_WORDS[id].term)).toEqual([
      'Verb tag', 'Neighbour spotlight', 'Agent orb', 'Proof trail', 'Evidence-grade cells', 'Ray hub', 'Hologram pedestal', 'Night-shift grid',
      'Terminal agent tree', 'Verified stamp', 'Search fan', 'Verdict sorter', 'One scene per agent', 'Swarm plume', 'Default if no reply',
      'Stat sheet', 'Escalation bar', 'Entropy trace',
    ])
  })
  it('animates every one of the 2,449 cards (0 static): two moments of each draw differently, and each is deterministic', () => {
    const still: string[] = []
    for (const c of CARDS) {
      const s = specOf(c)
      const a = frame(s, 0.13).log.join(';'), b = frame(s, 0.61).log.join(';')
      // A frame that draws next to nothing would pass the difference check vacuously; each draws a real picture.
      if (a === b || frame(s, 0.13).log.filter((l) => /^(fill|stroke|fillText|fillRect)\(/.test(l)).length < 12) still.push(c.key)
    }
    expect(still).toEqual([])
    const s = specOf(CARDS[0])
    expect(frame(s, STILL_T).log).toEqual(frame(s, STILL_T).log)
  })
  it('seeds each picture from the entry: cards of one family differ from each other', () => {
    for (const f of FAMILIES) {
      const two = CARDS.filter((c) => c.family === f).slice(0, 2)
      expect(frame(specOf(two[0]), STILL_T).log.join(';'), f).not.toBe(frame(specOf(two[1]), STILL_T).log.join(';'))
    }
    expect(new Set(CARDS.map((c) => c.seed)).size).toBeGreaterThan(2440)
  })
  it(`draws no text under ${MIN_FONT_PX}px in any card, in real pixels, and draws text on every card`, () => {
    const small: string[] = []
    for (const c of CARDS) {
      const r = frame(specOf(c), STILL_T)
      if (!r.fonts.length || r.fonts.some((px) => px < MIN_FONT_PX)) small.push(c.key)
    }
    expect(small).toEqual([])
    // The bookmark words draw on their page's 220 x 80 box scaled up; their text undoes that scale before it is set.
    const r = frame(specOf(CARDS[1435]), STILL_T).log.join(';')
    expect(r).toMatch(/scale\(0\.79,0\.79\);font=600 1[1-9](\.\d+)?px/)
  })
  it(`clamps the device pixel ratio to ${MAX_DPR}`, () => {
    expect([clampDpr(3), clampDpr(2), clampDpr(1.5), clampDpr(0), clampDpr(undefined)]).toEqual([2, 2, 1.5, 1, 1])
  })
})

// A scheduler with a fake observer, frame loop and canvases.
function harness(opts: { reduced?: boolean; dpr?: number } = {}) {
  let ioCb: ((e: { target: unknown; isIntersecting: boolean }[]) => void) | null = null
  const observed = new Set<unknown>()
  const io = { disconnected: false }
  class FakeIO {
    constructor(cb: typeof ioCb) { ioCb = cb }
    observe(el: unknown) { observed.add(el) }
    unobserve(el: unknown) { observed.delete(el) }
    disconnect() { io.disconnected = true; observed.clear() }
  }
  const frames: ((now: number) => void)[] = []
  let cancelled = 0, unwatched = 0
  const env: SchedulerEnv = {
    IntersectionObserver: FakeIO as unknown as typeof IntersectionObserver,
    requestAnimationFrame: (cb) => { frames.push(cb); return frames.length },
    cancelAnimationFrame: () => { cancelled++ },
    devicePixelRatio: () => opts.dpr ?? 1,
    reducedMotion: () => !!opts.reduced,
    tone: () => DEFAULT_TONE,
    watch: () => () => { unwatched++ },
  }
  const s = createVisualScheduler(env)
  const canvas = () => { const r = recorder(); return { c: { width: 0, height: 0, clientWidth: 300, getContext: () => r.ctx } as unknown as HTMLCanvasElement, r } }
  const show = (el: unknown, on: boolean) => ioCb!([{ target: el, isIntersecting: on }])
  return { s, canvas, show, frames, observed, io, cancelled: () => cancelled, unwatched: () => unwatched }
}

describe('the shared scheduler: one IntersectionObserver, one loop, reduced motion and clean removal', () => {
  const painter = painterFor(specOf(CARDS[0]))
  it('paints a still frame at once and animates only the canvases on screen', () => {
    const h = harness()
    const a = h.canvas(), b = h.canvas()
    const offA = h.s.register(a.c, painter), offB = h.s.register(b.c, painter)
    expect(h.s.stats()).toMatchObject({ registered: 2, visible: 0, running: false, stillFrames: 2 })
    expect(h.observed.size).toBe(2)
    h.show(a.c, true)
    expect(h.s.stats()).toMatchObject({ visible: 1, running: true })
    const before = b.r.log.length
    h.frames.shift()!(1234)
    expect(b.r.log.length).toBe(before) // off screen: not painted
    expect(a.r.log.length).toBeGreaterThan(0)
    h.show(a.c, false)
    expect(h.s.stats()).toMatchObject({ visible: 0, running: false })
    expect(h.cancelled()).toBe(1)
    offA(); offB()
    expect(h.s.stats().registered).toBe(0)
    expect(h.io.disconnected).toBe(true)
    expect(h.unwatched()).toBe(1)
  })
  it('under reduced motion draws one still frame at t = 0.5 and never starts the loop', () => {
    const h = harness({ reduced: true })
    const a = h.canvas()
    h.s.register(a.c, painter)
    h.show(a.c, true)
    expect(h.frames).toHaveLength(0)
    expect(h.s.stats()).toMatchObject({ reduced: true, running: false, stillFrames: 1, frames: 0 })
    const expected = recorder()
    paintFrame(expected.ctx, painter, STILL_T, DEFAULT_TONE, (300 / VW) * 1)
    expect(a.r.log).toEqual(expected.log)
  })
  it('sizes each canvas at a device pixel ratio of at most 2', () => {
    const h = harness({ dpr: 3 })
    const a = h.canvas()
    h.s.register(a.c, painter)
    expect([a.c.width, a.c.height]).toEqual([600, 240])
    expect(h.s.stats().dpr).toBe(2)
  })
})

describe('search and pages', () => {
  it('finds inbox words, paper terms and the X-research words by name or number', () => {
    expect(searchCards(CARDS, 'Verb tag')[0].key).toBe('w1436')
    expect(searchCards(CARDS, '#1453')[0].key).toBe('w1453')
    const ge = searchCards(CARDS, 'graph engineering').slice(0, 2).map((c) => c.term)
    expect(ge).toEqual(['Graph engineering', 'Graph Engineering'])
    expect(searchCards(CARDS, 'ontology').some((c) => c.source === 'pdf' && c.term === 'ontology')).toBe(true)
    expect(searchCards(CARDS, 'ontology').some((c) => c.source === 'words')).toBe(true)
  })
  it('shows every page of the paper a searched word is on, for any of its 5,190 words', () => {
    const ge = searchVocab('graph engineering')
    expect(ge.hits.filter((h) => h.exact).map((h) => h.word)).toEqual(['graph', 'engineering'])
    expect(ge.hits[0].pages).toEqual(PDF_VOCAB.graph)
    expect(ge.together.length).toBeGreaterThan(0)
    expect(ge.together.every((p) => PDF_VOCAB.graph.includes(p) && PDF_VOCAB.engineering.includes(p))).toBe(true)
    expect(searchVocab('ontology').hits[0]).toEqual({ word: 'ontology', pages: PDF_VOCAB.ontology, exact: true })
    // pass@k is not one of the paper's words; its parts are: "pass" is on page 18.
    expect(searchVocab('pass@k').hits[0]).toEqual({ word: 'pass', pages: [18], exact: true })
    expect(searchVocab('zzzzqq').hits).toEqual([])
    expect(pageList([1, 4, 18])).toBe('p. 1, 4, 18')
  })
  it(`pages in ${PAGE_SIZE}s with the page clamped, and filters by source and category`, () => {
    const all = queryDictionary({})
    expect(all).toMatchObject({ total: 2449, page: 1, pages: 103, pageSize: 24 })
    expect(all.cards).toHaveLength(24)
    expect(queryDictionary({ page: 0 }).page).toBe(1)
    const last = queryDictionary({ page: 9999 })
    expect(last).toMatchObject({ page: 103 })
    expect(last.cards).toHaveLength(2449 - 102 * 24)
    expect(queryDictionary({ source: 'words' }).total).toBe(1453)
    expect(queryDictionary({ source: 'pdf' }).total).toBe(996)
    expect(queryDictionary({ source: 'xr' }).cards.map((c) => c.num)).toEqual([...BOOKMARK_IDS])
    expect(queryDictionary({ source: 'nonsense' }).source).toBe('all')
    expect(queryDictionary({ source: 'pdf', category: 'benchmark' }).cards.every((c) => c.category === 'benchmark')).toBe(true)
    const f = dictionaryFacets()
    expect(f.sources).toEqual({ all: 2449, words: 1453, pdf: 996, xr: 18 })
    expect(f.categories.reduce((n, c) => n + c.count, 0)).toBe(2449)
  })
  it('answers GET /api/v1/dictionary with one page, the word index and, asked, the categories', async () => {
    const r = await GET(new Request('http://hub.test/api/v1/dictionary?q=ontology&source=pdf&facets=1'))
    const body = await r.json()
    expect(body.cards.length).toBeLessThanOrEqual(24)
    expect(body.cards.every((c: { source: string }) => c.source === 'pdf')).toBe(true)
    expect(body.vocab.hits[0].word).toBe('ontology')
    expect(body.facets.sources.pdf).toBe(996)
    // The answer is openapi/hub-api.yaml's DictionaryPage, with and without facets.
    const check = validator('DictionaryPage')
    expect(check(body).errors).toEqual([])
    expect(check(await (await GET(new Request('http://hub.test/api/v1/dictionary?source=xr'))).json()).ok).toBe(true)
  })
})

describe('/dictionary', () => {
  it('renders the coverage strip, the four source pills and the first 24 animated cards on the server', async () => {
    const h = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({}) }))
    expect(h).toContain('Visual Dictionary')
    expect(h).toMatch(/2,449<\/strong> <span>animated cards/)
    for (const s of ['1,453</strong> <span class="muted">inbox 00w-words', '996</strong> <span class="muted">arXiv:2608.21156v2 PDF terms', '5,190</strong> <span class="muted">searchable PDF vocabulary words']) expect(h).toContain(s)
    for (const s of ['All (2,449)', 'Inbox Words (1,453)', 'PDF Terms (996)', 'X-Research Motion (18 · #1436–1453)']) expect(h).toContain(`>${s}</a>`)
    expect(h.match(/class="card dv-card /g)).toHaveLength(24)
    expect(h.match(/<canvas /g)).toHaveLength(24)
    expect(h.match(/<canvas [^>]*data-family="[a-z_]+"/g)).toHaveLength(24)
    expect(h).toContain('Page 1 of 103')
    expect(h).toContain('Jump to page')
    expect(h).toMatch(/<select name="category"/)
  })
  it('opens on the address: the X-research words with their own routines, a search with its page index', async () => {
    const xr = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({ source: 'xr' }) }))
    expect(xr.match(/data-routine="bookmark-14\d\d"/g)).toHaveLength(18)
    const q = renderToStaticMarkup(await Dictionary({ searchParams: Promise.resolve({ q: 'ontology' }) }))
    expect(q).toContain('PDF full-text word index')
    expect(q).toContain(`<code>ontology</code>`)
    expect(q).toContain(pageList(PDF_VOCAB.ontology, 40))
    const none = renderToStaticMarkup(createElement(DictionaryExplorer, {
      initial: queryDictionary({ q: 'zzzzqq' }), facets: dictionaryFacets(),
      counts: { words: 1453, pdfTerms: 996, vocab: 5190, total: 2449, arxiv: '2608.21156v2', title: 't', xr: [...BOOKMARK_IDS] },
    }))
    expect(none).toContain('No card matches')
    expect(none).toContain('5,190-word index')
  })
  it('keeps the data on the server: no browser-side file imports the dictionary data, and cards are never under 280px', () => {
    for (const f of readdirSync(path.join('src', 'components', 'dictionary'))) {
      const src = readFileSync(path.join('src', 'components', 'dictionary', f), 'utf8')
      expect(src, f).not.toMatch(/@\/lib\/dictionary['"]|dictionary-data|\.json['"]/)
      expect(src, f).not.toMatch(/Math\.random/)
    }
    const engine = readFileSync(path.join('src', 'lib', 'dictionary-visual-engine.ts'), 'utf8')
    expect(engine).not.toMatch(/dictionary-data|Math\.random|<svg|emoji/)
    expect(engine).toContain("matchMedia('(prefers-reduced-motion: reduce)')")
    const css = readFileSync(path.join('src', 'styles', 'app.css'), 'utf8')
    expect(css).toMatch(/\.dv-canvas \{[^}]*min-width: 280px/)
  })
})
