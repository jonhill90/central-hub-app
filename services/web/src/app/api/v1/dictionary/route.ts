import { NextResponse } from 'next/server'
import { dictionaryFacets, queryDictionary } from '@/lib/dictionary'

export const dynamic = 'force-dynamic'

// Spec 0055: one page of the visual dictionary (24 cards) for ?q=, ?source= (all, words, pdf, xr), ?category= and
// ?page=, with the paper's full-text word index for the search; ?facets=1 adds the category menu for the source.
// Read-only: the data is the build's own copy, so nothing is read or called per request.
export function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  const res = queryDictionary({
    q: sp.get('q') ?? '',
    source: sp.get('source') ?? 'all',
    category: sp.get('category') ?? '',
    page: sp.get('page') ?? '1',
    pageSize: sp.get('pageSize') ?? undefined,
  })
  const body = sp.get('facets') === '1' ? { ...res, facets: dictionaryFacets(res.source) } : res
  return NextResponse.json(body, { headers: { 'cache-control': 'private, max-age=300' } })
}
