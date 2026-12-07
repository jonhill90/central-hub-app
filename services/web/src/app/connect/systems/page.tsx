import { ConnectClient } from '@/components/ConnectClient'
import { connectView, systemsExtras } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

// Spec 0049: Systems & Infrastructure: hub-mcp's tools, the saved connectors and the quick-connect templates (spec 0042),
// read on this request as /connect reads them. Spec 0059: and the approval queue of write actions (an admin's) and
// Paperclip's status, read after them.
export default async function ConnectSystems() {
  const { view, harness, vault } = await connectView()
  const { approvals, paperclip } = await systemsExtras(view.canWrite)
  return <ConnectFrame tab="connectors"><ConnectClient view={view} harness={harness} vault={vault} initialTab="connectors" approvals={approvals} paperclip={paperclip} /></ConnectFrame>
}
