import { cookies } from 'next/headers'
import { Radar } from 'lucide-react'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { loadSignalsView } from '@/lib/signals-control'
import { SignalsRadar } from '@/components/SignalsRadar'
import { parseSignalsTab } from '@/lib/page-views'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>

export default async function SignalsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = (await searchParams) ?? {}
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view
  const initialTab = parseSignalsTab(rawView)

  const view = !configured()
    ? await loadSignalsView(() => undefined)
    : await (async () => {
        const jar = await cookies()
        return loadSignalsView(() => jar.get(SESSION_COOKIE)?.value)
      })()

  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1>
          <Radar size={24} aria-hidden="true" /> Signals
        </h1>
        <p className="muted">
          Research &amp; Signal Radar: strict-FOSS public feeds (arXiv, Hugging Face Daily Papers, lab research blogs,
          and GitHub releases), System-1 topic &amp; entity triage, and opt-in Hybrid Dense RAG indexing.
        </p>
      </div>
      <div className="hub-sf-scroll" data-testid="signals-screenfit-body">
        <SignalsRadar initialView={view} initialTab={initialTab} />
      </div>
    </div>
  )
}
