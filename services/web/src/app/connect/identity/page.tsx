import { ConnectClient } from '@/components/ConnectClient'
import { AuthReplaceabilityPanel } from '@/components/AuthReplaceabilityPanel'
import { loadConfig } from '@/lib/auth/config'
import { identityView } from '@/lib/identity'
import { adminGroups } from '@/lib/loop-control'
import { readViewer } from '@/lib/viewer'
import { connectView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

// Spec 0049: Identity & Access: the sign-in provider as the app is set (from the same settings sign-in reads, never the
// client secret), who is signed in, and the identity providers sign-in could use instead. Spec 0077: then the Identity &
// Auth Replaceability Matrix (AuthReplaceabilityPanel.tsx) from the same settings.
export default async function ConnectIdentity() {
  const [{ view, harness, vault }, viewer] = await Promise.all([connectView(), readViewer()])
  const admins = [...adminGroups()]
  const admin = viewer.signedIn && viewer.groups.some((g) => admins.includes(g))
  const identity = identityView(loadConfig(), viewer, admins, admin)
  return <ConnectFrame tab="identity"><ConnectClient view={view} harness={harness} vault={vault} initialTab="identity" identity={identity}
    tail={<AuthReplaceabilityPanel identity={identity} />} /></ConnectFrame>
}
