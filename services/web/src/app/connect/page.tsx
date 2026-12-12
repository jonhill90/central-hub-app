import { redirect } from 'next/navigation'
import { ConnectClient } from '@/components/ConnectClient'
import { ConnectAiSummaryStrip } from '@/components/ConnectPillars'
import { parseConnectModelsView } from '@/lib/connect-views'
import { aiPillar } from '@/lib/connector-pillars'
import { connectHref, connectTab } from '@/lib/workbench-catalog'
import { connectView } from '../workbench-view'
import { ConnectFrame } from './frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0036 + Spec 0049 + AI & Harnesses single-screen split: /connect focuses exclusively on AI Models, Providers,
// Subscription Harnesses, and Agent Runtime/Egress (?view=models|harnesses|runtime), with an ultra-compact 4-KPI summary
// row above the top-bar view switcher. Legacy ?tab= links continue redirecting cleanly to /connect/systems,
// /connect/identity, /connect/extensions, and /connect/guardrails.
export default async function Connect(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const asked = one(sp.tab)
  if (asked !== undefined && connectTab(asked) !== 'models') redirect(connectHref(connectTab(asked)))
  const { view, harness, vault } = await connectView()
  const ai = aiPillar(view, harness)
  return (
    <ConnectFrame tab="models">
      <ConnectClient
        view={view}
        harness={harness}
        vault={vault}
        initialTab="models"
        initialModal={one(sp.connect) === '1'}
        initialModelsView={parseConnectModelsView(one(sp.view))}
        lead={<ConnectAiSummaryStrip view={view} harness={harness} ai={ai} />}
      />
    </ConnectFrame>
  )
}
