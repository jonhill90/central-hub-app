import { ConnectClient } from '@/components/ConnectClient'
import { parseConnectSystemsView } from '@/lib/connect-views'
import { connectView, systemsExtras } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0049 + Spec 0059 + Infra -> Platform Connectors single-screen split (?view=connectors|approvals|vault).
export default async function ConnectSystems(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const { view, harness, vault } = await connectView()
  const { approvals, paperclip } = await systemsExtras(view.canWrite)
  return (
    <ConnectFrame tab="connectors">
      <ConnectClient
        view={view}
        harness={harness}
        vault={vault}
        initialTab="connectors"
        approvals={approvals}
        paperclip={paperclip}
        initialSystemsView={parseConnectSystemsView(one(sp.view))}
      />
    </ConnectFrame>
  )
}
