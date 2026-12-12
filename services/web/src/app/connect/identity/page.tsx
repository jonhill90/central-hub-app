import { ConnectClient } from '@/components/ConnectClient'
import { loadConfig } from '@/lib/auth/config'
import { parseConnectIdentityView } from '@/lib/connect-views'
import { identityView } from '@/lib/identity'
import { adminGroups } from '@/lib/loop-control'
import { readViewer } from '@/lib/viewer'
import { connectView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0049 + Admin drawer Identity & SSO: sign-in provider, RBAC groups, and OIDC clients/replaceability split into
// single-screen views synced via ?view=sso|groups|clients.
export default async function ConnectIdentityPage(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const [{ view, harness, vault }, viewer] = await Promise.all([connectView(), readViewer()])
  const admins = [...adminGroups()]
  const admin = viewer.signedIn && viewer.groups.some((g) => admins.includes(g))
  const identity = identityView(loadConfig(), viewer, admins, admin)
  return (
    <ConnectFrame tab="identity">
      <ConnectClient
        view={view}
        harness={harness}
        vault={vault}
        initialTab="identity"
        identity={identity}
        initialIdentityView={parseConnectIdentityView(one(sp.view))}
      />
    </ConnectFrame>
  )
}
