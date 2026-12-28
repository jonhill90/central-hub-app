import type { NextRequest } from 'next/server'
import { localHub, NotebookError } from '@/lib/hub'
import { isCategoryId } from '@/lib/knowledge-taxonomy'
import { answer } from '@/lib/notebook-route'

export const dynamic = 'force-dynamic'

const num = (v: string | null): number | undefined => (v === null || v.trim() === '' ? undefined : Number(v))

export async function GET(req: NextRequest) {
  return answer(async () => {
    const p = req.nextUrl.searchParams
    const category = p.get('category') || undefined
    if (category && category !== 'all' && !isCategoryId(category)) throw new NotebookError(400, 'unknown category')
    return localHub.notebook.browse({
      category, query: p.get('q') ?? undefined, tag: p.get('tag') ?? undefined,
      limit: num(p.get('limit')), offset: num(p.get('offset')),
    })
  })
}
