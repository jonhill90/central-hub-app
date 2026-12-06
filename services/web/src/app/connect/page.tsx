import { redirect } from 'next/navigation'
import { ConnectClient } from '@/components/ConnectClient'
import { connectHref, connectTab } from '@/lib/workbench-catalog'
import { connectView } from '../workbench-view'
import { ConnectFrame } from './frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0036: C1 Connect & Guardrails. Providers, models and today's usage come from loop-engine on this request; with
// loop control off the page says so and shows only what can be connected. Spec 0042: the connectors and the marketplace
// too, read on the same request. Spec 0044: the acpx workers that run subscription harnesses, for an admin. Spec 0045: the
// secret vault's status, for an admin, so a provider or connector form takes a key. Spec 0049: this is the workspace's
// first section, AI Models & Harnesses; spec 0036's ?tab=connectors, marketplace (or skills) and policies are sent on to
// /connect/systems, /connect/extensions and /connect/guardrails, so no old link breaks.
export default async function Connect({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  const asked = one(sp.tab)
  if (asked !== undefined && connectTab(asked) !== 'models') redirect(connectHref(connectTab(asked)))
  const { view, harness, vault } = await connectView()
  return (
    <ConnectFrame tab="models">
      <ConnectClient view={view} harness={harness} vault={vault} initialTab="models" initialModal={one(sp.connect) === '1'} />
    </ConnectFrame>
  )
}
