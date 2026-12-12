import { redirect } from 'next/navigation'
import { ConnectClient } from '@/components/ConnectClient'
import { ConnectAiSummaryStrip } from '@/components/ConnectPillars'
import { isLegacyHarnessesQuery, parseConnectModelsView } from '@/lib/connect-views'
import { aiPillar } from '@/lib/connector-pillars'
import { connectHref, connectTab } from '@/lib/workbench-catalog'
import { connectView } from '../workbench-view'
import { ConnectFrame } from './frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// IA v4: /connect (`Models & Providers`) focuses on API, open-weight, and local model providers, enabled models, and
// provider c1 egress (?view=models|egress), with a compact 4-KPI summary row above ONE ConnectViewSwitcher.
// Legacy ?tab= links and ?view=harnesses|workers|acpx redirect cleanly to their dedicated IA v4 routes.
export default async function Connect(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const asked = one(sp.tab)
  if (asked !== undefined && connectTab(asked) !== 'models') redirect(connectHref(connectTab(asked)))
  const rawView = one(sp.view)
  if (isLegacyHarnessesQuery(rawView)) {
    const k = (rawView ?? '').trim().toLowerCase()
    redirect(k === 'workers' ? '/connect/harnesses?view=workers' : '/connect/harnesses')
  }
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
        initialModelsView={parseConnectModelsView(rawView)}
        lead={<ConnectAiSummaryStrip view={view} harness={harness} ai={ai} />}
      />
    </ConnectFrame>
  )
}
