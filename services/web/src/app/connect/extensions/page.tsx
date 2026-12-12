import { ConnectClient } from '@/components/ConnectClient'
import { parseConnectExtensionsView } from '@/lib/connect-views'
import { connectView, skillSourcesView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0049 + Extensions & MCP single-screen split (?view=skills|mcp).
export default async function ConnectExtensions(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const { view, harness, vault } = await connectView()
  const sources = await skillSourcesView(view.canWrite)
  return (
    <ConnectFrame tab="marketplace">
      <ConnectClient
        view={view}
        harness={harness}
        vault={vault}
        initialTab="marketplace"
        sources={sources}
        initialExtensionsView={parseConnectExtensionsView(one(sp.view))}
      />
    </ConnectFrame>
  )
}
