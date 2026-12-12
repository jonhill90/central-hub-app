import { ConnectClient } from '@/components/ConnectClient'
import { parseConnectHarnessesView } from '@/lib/connect-views'
import { connectView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// IA v4 depth-2 route: AI & Harnesses -> Agent Harnesses (/connect/harnesses), split into single-screen
// ?view=harnesses (Subscription & CLI Harnesses) | ?view=workers (acpx Workers & Queue).
export default async function ConnectHarnessesPage(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const { view, harness, vault } = await connectView()
  return (
    <ConnectFrame tab="harnesses">
      <ConnectClient
        view={view}
        harness={harness}
        vault={vault}
        initialTab="harnesses"
        initialModal={one(sp.connect) === '1'}
        initialHarnessesView={parseConnectHarnessesView(one(sp.view))}
      />
    </ConnectFrame>
  )
}
