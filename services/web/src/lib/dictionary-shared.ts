// Spec 0055: what the dictionary's server side (dictionary.ts) and its browser side (components/dictionary/) share:
// the card and result shapes, the sources and the page size. No data: a client importing this gets none of the
// dictionary's JSON.
// Spec 0098: pure context-aware reconciliation helpers ((normalized_label, domain_context)) so polysemous terms
// survive intact while exact same-context duplicates merge cleanly, plus specific source citation formatting.
import type { VisualFamily } from './dictionary-visual-engine'

export type DictSource = 'all' | 'words' | 'pdf' | 'xr'
export const DICT_SOURCES: readonly DictSource[] = ['all', 'words', 'pdf', 'xr']
export const PAGE_SIZE = 24

/** One card as the browser gets it: an inbox word (`w<n>`) or a paper term (`pdf-…`). */
export interface DictCard {
  key: string; source: 'words' | 'pdf'; num: number | null; term: string; aka: string; category: string; definition: string
  when: string; context: string; pages: number[]; frequency: number; family: VisualFamily; drawKey: string; group: string; seed: number
  /** Spec 0060: the draw key of the owner's own routine that draws this card ('' for a concept picture), and for a
   *  paper term drawn by a word's routine, that word's number. */
  visual: string; visualFrom: number | null
  /** Spec 0098: true when this card's normalized label appears in more than one domain context across the full catalog. */
  multiContext?: boolean
}
export interface VocabHit { word: string; pages: number[]; exact: boolean }
export interface DictResult {
  q: string; source: DictSource; category: string; page: number; pages: number; pageSize: number; total: number
  cards: DictCard[]; vocab: { hits: VocabHit[]; together: number[] }
}

export interface ReconciliationResult {
  cards: DictCard[]
  rawCount: number
  reconciledCount: number
  mergedDuplicates: number
  polysemousLabelCount: number
}

/** Canonical term label normalization for context-aware reconciliation. */
export function normalizeLabel(term: string): string {
  return term.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Canonical domain context normalization (category scope). */
export function normalizeDomainContext(category: string): string {
  return category.trim().toLowerCase().replace(/\s+/g, ' ')
}

/** Composite reconciliation key: (normalized_label, domain_context). Never blind slug-only dedupe. */
export function contextKey(card: Pick<DictCard, 'term' | 'category'>): string {
  return `${normalizeLabel(card.term)}\u0000${normalizeDomainContext(card.category)}`
}

/**
 * Reconciles cards by (normalized_label, domain_context):
 * - Merges TRUE duplicates that share both the same normalized label AND the same domain context
 *   (combining sorted unique pages, summing frequency, keeping richer metadata).
 * - Preserves ALL distinct meanings of polysemous terms (same label across different domain contexts).
 */
export function reconcileDictionaryCards(rawCards: readonly DictCard[]): ReconciliationResult {
  const byKey = new Map<string, DictCard>()
  const out: DictCard[] = []
  let mergedDuplicates = 0

  for (const card of rawCards) {
    const ck = contextKey(card)
    const existing = byKey.get(ck)
    if (!existing) {
      const copy: DictCard = { ...card, pages: [...card.pages] }
      byKey.set(ck, copy)
      out.push(copy)
      continue
    }
    mergedDuplicates++
    const mergedPages = [...new Set([...existing.pages, ...card.pages])].sort((a, b) => a - b)
    existing.pages = mergedPages
    existing.frequency += card.frequency
    if (!existing.aka && card.aka) existing.aka = card.aka
    else if (card.aka && !existing.aka.toLowerCase().includes(card.aka.toLowerCase())) {
      existing.aka = `${existing.aka}, ${card.aka}`
    }
    if (card.definition.length > existing.definition.length) existing.definition = card.definition
    if (!existing.when && card.when) existing.when = card.when
    if (!existing.context && card.context) existing.context = card.context
    if (!existing.visual && card.visual) {
      existing.visual = card.visual
      existing.visualFrom = card.visualFrom
    }
  }

  const labelContexts = new Map<string, Set<string>>()
  for (const c of out) {
    const lbl = normalizeLabel(c.term)
    const set = labelContexts.get(lbl) ?? new Set<string>()
    set.add(normalizeDomainContext(c.category))
    labelContexts.set(lbl, set)
  }
  let polysemousLabelCount = 0
  for (const set of labelContexts.values()) {
    if (set.size > 1) polysemousLabelCount++
  }

  return {
    cards: out,
    rawCount: rawCards.length,
    reconciledCount: out.length,
    mergedDuplicates,
    polysemousLabelCount,
  }
}

/** Returns normalized labels that appear in more than one distinct domain context. */
export function polysemousLabels(cards: readonly Pick<DictCard, 'term' | 'category'>[]): Set<string> {
  const byLabel = new Map<string, Set<string>>()
  for (const c of cards) {
    const lbl = normalizeLabel(c.term)
    const set = byLabel.get(lbl) ?? new Set<string>()
    set.add(normalizeDomainContext(c.category))
    byLabel.set(lbl, set)
  }
  const result = new Set<string>()
  for (const [lbl, set] of byLabel) {
    if (set.size > 1) result.add(lbl)
  }
  return result
}

/** Specific, honest source citation for a dictionary card (never generic notebook-source fallback text). */
export function formatSourceCitation(c: Pick<DictCard, 'num' | 'group' | 'category'>, arxiv: string): string {
  if (c.num !== null) {
    const groupLabel = c.group ? c.group.replace(/-/g, ' ') : 'curated glossary'
    return `Words collection · ${groupLabel} · ${c.category}`
  }
  return `arXiv:${arxiv} · ${c.category}`
}

/** "p. 1, 4, 18" with a long list cut to its first `max` pages and a count of the rest. */
export function pageList(pages: readonly number[], max = 12): string {
  if (!pages.length) return ''
  const shown = pages.slice(0, max).join(', ')
  return `p. ${shown}${pages.length > max ? ` … (+${pages.length - max})` : ''}`
}
