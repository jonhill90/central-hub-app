import { Plug } from 'lucide-react'
import { ConnectClient } from '@/components/ConnectClient'
import { connectTab } from '@/lib/workbench-catalog'
import { connectView } from '../workbench-view'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0036: C1 Connect & Guardrails. Providers, models and today's usage come from loop-engine on this request; with
// loop control off the page says so and shows only what can be connected. Spec 0042: the connectors and the marketplace
// too, read on the same request. Spec 0044: the acpx workers that run subscription harnesses, for an admin. Spec 0045: the
// secret vault's status, for an admin, so a provider or connector form takes a key.
export default async function Connect({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  const { view, harness, vault } = await connectView()
  return (
    <>
      <div className="wb-page-head">
        <h1><Plug size={24} aria-hidden="true" /> Connect &amp; Guardrails</h1>
        <p className="muted">Model providers and their models, the systems and skills agents may use, and the policy gate that limits them.</p>
      </div>
      <ConnectClient view={view} harness={harness} vault={vault} initialTab={connectTab(one(sp.tab))} initialModal={one(sp.connect) === '1'} />
    </>
  )
}
