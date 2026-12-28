// Spec 0134: the notebook's faceted taxonomy. Pure functions over note metadata: no file reads, so the client may import
// the labels and notebook.ts may share the matcher. A note's category comes from its path alone.
import type { NoteMeta } from './hub'

export const KNOWLEDGE_CATEGORIES = [
  { id: 'research', label: 'Research & Evidence', prefix: '01-notes/01r-research/' },
  { id: 'handbooks', label: 'Handbooks & Guides', prefix: '01-notes/01h-handbook/' },
  { id: 'areas', label: 'Domains & Areas', prefix: '03-areas/' },
  { id: 'atomic', label: 'Atomic Concepts', prefix: '01-notes/01a-atomic/' },
  { id: 'repos', label: 'Repository Notes', prefix: '04-resources/04r-repos/' },
  { id: 'other', label: 'Other Notes', prefix: null },
] as const

export type KnowledgeCategoryId = (typeof KNOWLEDGE_CATEGORIES)[number]['id']

export const BROWSE_LIMIT = 40
export const BROWSE_LIMIT_MAX = 100
export const TOP_TAGS = 15
export const QUERY_MAX = 300
export const TAG_MAX = 80

/** The first max code points of s: a cut by UTF-16 units could split a surrogate pair, which a URL cannot carry. */
const cut = (s: string, max: number): string => Array.from(s).slice(0, max).join('')

/** The one form a tag is counted and matched in; '' for a blank one. */
export const normalizeTag = (t: string): string => cut(t.trim().toLowerCase(), TAG_MAX).trimEnd()

export interface BrowseOptions { category?: string; query?: string; tag?: string; limit?: number; offset?: number }
export interface BrowseItem extends NoteMeta { category: KnowledgeCategoryId }
export interface BrowseResult {
  total: number
  matched: number
  /** Per category, of the notes matching the query and tag: what picking that category would show. */
  counts: Record<KnowledgeCategoryId, number>
  topTags: { tag: string; count: number }[]
  items: BrowseItem[]
  hasMore: boolean
}

export const isCategoryId = (v: string): v is KnowledgeCategoryId => KNOWLEDGE_CATEGORIES.some((c) => c.id === v)
export const categoryLabel = (id: KnowledgeCategoryId): string => KNOWLEDGE_CATEGORIES.find((c) => c.id === id)!.label

export function classifyNoteCategory(relPath: string): KnowledgeCategoryId {
  return KNOWLEDGE_CATEGORIES.find((c) => c.prefix !== null && relPath.startsWith(c.prefix))?.id ?? 'other'
}

/** The notes matching every word of q (at most 8 words), best first: title, then tags, description and path. */
export function rankNotes(notes: readonly NoteMeta[], q: string): NoteMeta[] {
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)
  if (!terms.length) return []
  const scored: { n: NoteMeta; s: number }[] = []
  for (const n of notes) {
    const t = n.title.toLowerCase(), d = n.description.toLowerCase(), g = n.tags.join(' ').toLowerCase(), p = n.path.toLowerCase()
    let s = 0
    for (const w of terms) {
      const hit = (t.includes(w) ? 10 : 0) + (g.includes(w) ? 4 : 0) + (d.includes(w) ? 3 : 0) + (p.includes(w) ? 1 : 0)
      if (!hit) { s = 0; break }
      s += hit
    }
    if (s) scored.push({ n, s })
  }
  return scored.sort((a, b) => b.s - a.s || a.n.path.localeCompare(b.n.path)).map((x) => x.n)
}

/** The browse route's query string for these options; empty ones are left out. */
export function browseParams(opts: BrowseOptions): string {
  const p = new URLSearchParams()
  if (opts.category) p.set('category', opts.category)
  if (opts.query) p.set('q', opts.query)
  if (opts.tag) p.set('tag', opts.tag)
  if (opts.limit !== undefined) p.set('limit', String(opts.limit))
  if (opts.offset !== undefined) p.set('offset', String(opts.offset))
  return p.toString()
}

const whole = (v: number | undefined, fallback: number, min: number, max: number): number =>
  v === undefined || !Number.isFinite(v) ? fallback : Math.min(max, Math.max(min, Math.trunc(v)))

/** Filter by query, tag (exact once normalized) and category; an overlong query or tag is cut. With no query the order is by path; an unknown category
 *  filters nothing (the route refuses it before this). */
export function browseNotes(notes: readonly NoteMeta[], opts: BrowseOptions = {}): BrowseResult {
  const query = cut(opts.query?.trim() ?? '', QUERY_MAX)
  const tag = normalizeTag(opts.tag ?? '')
  const category = opts.category && isCategoryId(opts.category) ? opts.category : null
  const limit = whole(opts.limit, BROWSE_LIMIT, 1, BROWSE_LIMIT_MAX)
  const offset = whole(opts.offset, 0, 0, Number.MAX_SAFE_INTEGER)

  let found = query ? rankNotes(notes, query) : [...notes].sort((a, b) => a.path.localeCompare(b.path))
  if (tag) found = found.filter((n) => n.tags.some((t) => normalizeTag(t) === tag))

  const counts = Object.fromEntries(KNOWLEDGE_CATEGORIES.map((c) => [c.id, 0])) as Record<KnowledgeCategoryId, number>
  const slice: BrowseItem[] = []
  const tags = new Map<string, number>()
  for (const n of found) {
    const c = classifyNoteCategory(n.path)
    counts[c]++
    if (category && c !== category) continue
    slice.push({ path: n.path, title: n.title, description: n.description, tags: n.tags, category: c })
    for (const t of new Set(n.tags.map(normalizeTag).filter(Boolean))) tags.set(t, (tags.get(t) ?? 0) + 1)
  }
  const topTags = [...tags].map(([t, count]) => ({ tag: t, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)).slice(0, TOP_TAGS)

  return {
    total: notes.length,
    matched: slice.length,
    counts,
    topTags,
    items: slice.slice(offset, offset + limit),
    hasMore: offset + limit < slice.length,
  }
}
