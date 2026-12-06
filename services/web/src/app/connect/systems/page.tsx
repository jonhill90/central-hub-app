import { ConnectClient } from '@/components/ConnectClient'
import { connectView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

// Spec 0049: Systems & Infrastructure: hub-mcp's tools, the saved connectors and the quick-connect templates (spec 0042),
// read on this request as /connect reads them.
export default async function ConnectSystems() {
  const { view, harness, vault } = await connectView()
  return <ConnectFrame tab="connectors"><ConnectClient view={view} harness={harness} vault={vault} initialTab="connectors" /></ConnectFrame>
}
