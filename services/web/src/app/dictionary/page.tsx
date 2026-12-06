import { BookA } from 'lucide-react'
import { VisualDictionaryClient } from '@/components/VisualDictionaryClient'
import { DICTIONARY, DICTIONARY_CATEGORIES, type DictionaryCategory } from '@/lib/visual-dictionary'

// Spec 0050: the Visual Dictionary. Every entry is in the page's first paint (a browser with no script reads them all);
// ?category= and ?q= pick the first filter, and the browser filters from there. Nothing is read or called.
type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''

export default async function Dictionary({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  const asked = one(sp.category)
  const category = (DICTIONARY_CATEGORIES.map((c) => c.id) as string[]).includes(asked) ? (asked as DictionaryCategory | 'all') : 'all'
  return (
    <>
      <div className="wb-page-head">
        <h1><BookA size={24} aria-hidden="true" /> Visual Dictionary</h1>
        <p className="muted">The hub&apos;s words, each with its picture. A <strong>Loop</strong> is how one agent keeps going until it is done; a <strong>Graph</strong> is how many things relate; a <strong>Run</strong> is one execution of a Loop. Each card says how much of it the hub has built.</p>
      </div>
      <VisualDictionaryClient entries={DICTIONARY} initialCategory={category} initialQuery={one(sp.q).slice(0, 80)} />
    </>
  )
}
