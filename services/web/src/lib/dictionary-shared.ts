// Spec 0055: what the dictionary's server side (dictionary.ts) and its browser side (components/dictionary/) share:
// the card and result shapes, the sources and the page size. No data: a client importing this gets none of the
// dictionary's JSON.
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
}
export interface VocabHit { word: string; pages: number[]; exact: boolean }
export interface DictResult {
  q: string; source: DictSource; category: string; page: number; pages: number; pageSize: number; total: number
  cards: DictCard[]; vocab: { hits: VocabHit[]; together: number[] }
}

/** "p. 1, 4, 18" with a long list cut to its first `max` pages and a count of the rest. */
export function pageList(pages: readonly number[], max = 12): string {
  if (!pages.length) return ''
  const shown = pages.slice(0, max).join(', ')
  return `p. ${shown}${pages.length > max ? ` … (+${pages.length - max})` : ''}`
}
