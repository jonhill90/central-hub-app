import { ConnectClient } from '@/components/ConnectClient'
import { connectView, skillSourcesView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

// Spec 0049: Marketplaces, Plugins & Skills: the skill source registry (added marketplaces, plugin repositories and
// custom skills, an admin's) above the bundled marketplace (spec 0042).
export default async function ConnectExtensions() {
  const { view, harness, vault } = await connectView()
  const sources = await skillSourcesView(view.canWrite)
  return <ConnectFrame tab="marketplace"><ConnectClient view={view} harness={harness} vault={vault} initialTab="marketplace" sources={sources} /></ConnectFrame>
}
