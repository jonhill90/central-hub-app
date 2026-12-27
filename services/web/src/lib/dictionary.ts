// Spec 0055: the complete visual dictionary: every numbered word of the owner's words pages (1 to 1,453) and every term
// of the paper arXiv:2608.21156v2 (996), each a card with its own animated picture, and the paper's 5,190 normalized
// words with the pages each is on. The data is scripts/import_dictionary_data.py's copy under dictionary-data/ (its
// --check keeps it whole); this module only reads it, filters, searches and pages it. It runs on the server (the page
// and GET /api/v1/dictionary): a client gets one page of cards at a time, never the whole set. Data only.
import wordsRaw from './dictionary-data/words-entries.json'
import termsRaw from './dictionary-data/pdf-terms.json'
import vocabRaw from './dictionary-data/pdf-vocab-index.json'
import metaRaw from './dictionary-data/manifest-meta.json'
import visualsRaw from './dictionary-visuals/visuals-meta.json'
import { familyOf, seedOf } from './dictionary-visual-engine'
import {
  DICT_SOURCES, PAGE_SIZE, normalizeLabel, polysemousLabels, reconcileDictionaryCards,
  type DictCard, type DictResult, type DictSource, type ReconciliationResult, type VocabHit,
} from './dictionary-shared'

export {
  DICT_SOURCES, PAGE_SIZE, contextKey, formatSourceCitation, normalizeDomainContext, normalizeLabel,
  pageList, polysemousLabels, reconcileDictionaryCards,
} from './dictionary-shared'
export type { DictCard, DictResult, DictSource, ReconciliationResult, VocabHit } from './dictionary-shared'

export interface WordEntry { word_id: number; term: string; aka: string; category: string; definition: string; when: string; visual_family: string; draw_key: string; source_group: string }
export interface PdfTerm { id: string; term: string; normalized: string; category: string; pages: number[]; frequency: number; definition: string; context_snippet: string; visual_family: string }
export interface DictionaryMeta {
  schema: string; words: number; pdf_terms: number; pdf_vocab_tokens: number; total_cards: number; x_research_words: number[]
  source_pdf_arxiv: string; source_pdf_title: string; source_pdf_pages: number; source_pdf_sha256: string
  words_manifest_sha256: string; pdf_manifest_sha256: string; visual_families: string[]; files: Record<string, string>
}

const MAX_Q = 80

export const WORDS: readonly WordEntry[] = wordsRaw as WordEntry[]
export const PDF_TERMS: readonly PdfTerm[] = termsRaw as PdfTerm[]
export const PDF_VOCAB: Readonly<Record<string, number[]>> = vocabRaw as unknown as Record<string, number[]>
export const DICT_META: DictionaryMeta = metaRaw as DictionaryMeta
const VOCAB_KEYS = Object.keys(PDF_VOCAB)

/** Spec 0060: which notebook scripts were ported (scripts/import_dictionary_visuals.py), the hand-drawn pack for words 1 to 100, and the paper terms they draw. */
export interface VisualsMeta { packs: string[]; words: number; bespoke_words: number; pdf_terms: number; pdf_bespoke: number; pdf_matches: Record<string, number> }
export const VISUALS_META: VisualsMeta = visualsRaw as unknown as VisualsMeta
const PORTED = new Set(VISUALS_META.packs)
const ported = (drawKey: string) => PORTED.has(drawKey.split('/')[0]) ? drawKey : ''
const WORD_BY_ID = new Map(WORDS.map((w) => [w.word_id, w]))

const wordCard = (w: WordEntry): DictCard => ({
  key: `w${w.word_id}`, source: 'words', num: w.word_id, term: w.term, aka: w.aka, category: w.category, definition: w.definition,
  when: w.when, context: '', pages: [], frequency: 0, family: familyOf(w.visual_family), drawKey: w.draw_key, group: w.source_group,
  seed: seedOf(`w${w.word_id}`, w.term, w.category), visual: ported(w.draw_key), visualFrom: null,
})
const pdfVisual = (t: PdfTerm) => {
  const w = WORD_BY_ID.get(VISUALS_META.pdf_matches[t.id] ?? 0)
  return w && ported(w.draw_key) ? { visual: w.draw_key, visualFrom: w.word_id } : { visual: '', visualFrom: null }
}
const pdfCard = (t: PdfTerm): DictCard => ({
  key: t.id, source: 'pdf', num: null, term: t.term, aka: '', category: t.category, definition: t.definition, when: '',
  context: t.context_snippet, pages: t.pages, frequency: t.frequency, family: familyOf(t.visual_family), drawKey: '', group: `arXiv:${DICT_META.source_pdf_arxiv}`,
  seed: seedOf(t.id, t.term, t.category), ...pdfVisual(t),
})

/** All 2,449 cards reconciled by (normalized_label, domain_context): exact same-context duplicates merge while all
 *  polysemous terms across distinct categories survive intact. */
export const RECONCILIATION: ReconciliationResult = reconcileDictionaryCards([...WORDS.map(wordCard), ...PDF_TERMS.map(pdfCard)])
export const POLYSEMOUS_LABELS: ReadonlySet<string> = polysemousLabels(RECONCILIATION.cards)
export const CARDS: readonly DictCard[] = RECONCILIATION.cards.map((c) => ({ ...c, multiContext: POLYSEMOUS_LABELS.has(normalizeLabel(c.term)) }))
const HAY = new Map(CARDS.map((c) => [c.key, [c.term, c.aka, c.category, c.definition, c.when, c.context, c.num !== null ? `#${c.num}` : '', c.key].join(' \u0001 ').toLowerCase()]))

const inSource = (c: DictCard, s: DictSource) => s === 'all' || (s === 'xr' ? c.family === 'x_research_motion' : c.source === s)

/** Each source's card count, and each category's within a source, for the pills and the category menu. */
export function dictionaryFacets(source: DictSource = 'all') {
  const sources = Object.fromEntries(DICT_SOURCES.map((s) => [s, CARDS.filter((c) => inSource(c, s)).length])) as Record<DictSource, number>
  const by = new Map<string, number>()
  for (const c of CARDS) if (inSource(c, source)) by.set(c.category, (by.get(c.category) ?? 0) + 1)
  const categories = [...by].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name))
  return { sources, categories }
}

const tokens = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean)
const subTokens = (q: string) => q.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter((s) => s.length >= 2)
const normalizeQuery = (q: string) => q.replace(/\s+/g, ' ').trim().slice(0, MAX_Q)

function rank(c: DictCard, q: string): number {
  const t = c.term.toLowerCase()
  if (t === q || (c.num !== null && q === `#${c.num}`)) return 0
  if (t.startsWith(q)) return 1
  if (t.includes(q)) return 2
  if (c.aka.toLowerCase().includes(q)) return 3
  return 4
}

/** The cards whose text holds every word of `q` (a query matching nothing is retried on its letters-and-digits
 *  parts, so "pass@k" still finds "pass"), best first: exact term, term prefix, term, other name, the rest. */
export function searchCards(cards: readonly DictCard[], q: string): DictCard[] {
  const nq = normalizeQuery(q).toLowerCase()
  if (!nq) return [...cards]
  const run = (ts: string[]) => cards.filter((c) => { const h = HAY.get(c.key) ?? ''; return ts.every((tk) => h.includes(tk)) })
  let hits = run(tokens(nq))
  if (!hits.length) { const sub = subTokens(nq); if (sub.length && sub.join(' ') !== nq) hits = run(sub) }
  return hits.map((c, i) => ({ c, i, r: rank(c, nq) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.c)
}

/** The paper's full-text index for `q`: each of its words found exactly, then words starting with one (up to `limit`),
 *  and the pages every exact word shares (a phrase's likely pages). */
export function searchVocab(q: string, limit = 12): { hits: VocabHit[]; together: number[] } {
  const words = [...new Set(subTokens(normalizeQuery(q)))]
  if (!words.length) return { hits: [], together: [] }
  const hits: VocabHit[] = []
  const seen = new Set<string>()
  for (const w of words) if (PDF_VOCAB[w]) { hits.push({ word: w, pages: PDF_VOCAB[w], exact: true }); seen.add(w) }
  for (const w of words) {
    if (w.length < 3) continue
    for (const k of VOCAB_KEYS) {
      if (hits.length >= limit) break
      if (!seen.has(k) && k.startsWith(w)) { hits.push({ word: k, pages: PDF_VOCAB[k], exact: false }); seen.add(k) }
    }
  }
  const exact = hits.filter((h) => h.exact)
  const together = exact.length > 1 ? exact.slice(1).reduce((acc, h) => acc.filter((p) => h.pages.includes(p)), exact[0].pages) : []
  return { hits: hits.slice(0, limit), together }
}

export interface DictQuery { q?: string; source?: string; category?: string; page?: number | string; pageSize?: number | string }

/** One page of the dictionary for a query: `source` all, words, pdf or xr (words 1436 to 1453), an exact `category`
 *  (or none), `q` searched as searchCards does, `pageSize` cards a page (default 24, clamped 4..48), page clamped into range. */
export function queryDictionary(query: DictQuery = {}): DictResult {
  const source: DictSource = (DICT_SOURCES as readonly string[]).includes(String(query.source)) ? (query.source as DictSource) : 'all'
  const q = normalizeQuery(String(query.q ?? ''))
  const category = String(query.category ?? '').slice(0, 200)
  const rawSize = Number(String(query.pageSize ?? '').trim() || PAGE_SIZE)
  const pageSize = Number.isFinite(rawSize) ? Math.min(48, Math.max(4, Math.floor(rawSize))) : PAGE_SIZE
  const pool = CARDS.filter((c) => inSource(c, source) && (!category || c.category === category))
  const found = searchCards(pool, q)
  const pages = Math.max(1, Math.ceil(found.length / pageSize))
  const asked = Math.floor(Number(query.page) || 1)
  const page = Math.min(pages, Math.max(1, asked))
  return {
    q, source, category, page, pages, pageSize, total: found.length,
    cards: found.slice((page - 1) * pageSize, page * pageSize), vocab: q ? searchVocab(q) : { hits: [], together: [] },
  }
}
