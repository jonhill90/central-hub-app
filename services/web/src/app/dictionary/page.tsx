import { BookA } from 'lucide-react'
import { DictionaryExplorer } from '@/components/dictionary/DictionaryExplorer'
import { DICT_META, dictionaryFacets, queryDictionary } from '@/lib/dictionary'

// Spec 0055: the complete visual dictionary: the owner's 1,453 inbox words and the 996 terms of arXiv:2608.21156v2,
// each with its own animated picture, and the paper's 5,190-word index. The server renders the first page of 24 cards
// for the address (?source=, ?category=, ?q=, ?page=), so the page opens small and a browser with no script still
// pages through every card with its links; the browser asks GET /api/v1/dictionary for every page after that.
type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''

export default async function Dictionary({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  const initial = queryDictionary({ q: one(sp.q), source: one(sp.source), category: one(sp.category), page: one(sp.page) })
  const m = DICT_META
  return (
    <>
      <div className="wb-page-head">
        <h1><BookA size={24} aria-hidden="true" /> Visual Dictionary</h1>
        <p className="muted">Every word in the owner&apos;s words inbox and every term of the paper <em>{m.source_pdf_title}</em> (arXiv:{m.source_pdf_arxiv}), each drawn as its own live picture. Search any word of the paper to see every page it is on; open a card for the whole entry.</p>
      </div>
      <DictionaryExplorer
        initial={initial}
        facets={dictionaryFacets(initial.source)}
        counts={{ words: m.words, pdfTerms: m.pdf_terms, vocab: m.pdf_vocab_tokens, total: m.total_cards, arxiv: m.source_pdf_arxiv, title: m.source_pdf_title, xr: m.x_research_words }}
      />
    </>
  )
}
