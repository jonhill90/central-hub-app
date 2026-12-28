import { PackModsCatalog } from '@/components/PackModsCatalog'
import { connectLinksFrom } from '@/lib/harness-connect'
import { redirect } from 'next/navigation'
import { ConnectClient } from '@/components/ConnectClient'
import { legacyConnectSystemsRedirect, parseConnectSystemsView } from '@/lib/connect-views'
import { connectView, paperclipView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0049 + Spec 0059 + IA v4 Infrastructure -> Service Integrations (/connect/systems), split into single-screen
// ?view=integrations (Saved & Quick-Connect with Spec 0062 c1 egress badges) | ?view=boundaries (Access Modes & c1 Egress).
// SPEC-0129: the Integrations catalog above the client: category tabs, search, live probe states, Add Widget to Workspace.
// SPEC-0130: each Agent Harness pack (and GitHub) has Connect, whose drawer addresses come from the server's settings.
// Legacy ?view=approvals redirects to /operations/approvals and ?view=vault redirects to /connect/guardrails?view=vault.
export default async function ConnectSystems(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const rawView = one(sp.view)
  const legacyTarget = legacyConnectSystemsRedirect(rawView)
  if (legacyTarget) redirect(legacyTarget)
  const { view, harness, vault } = await connectView()
  const paperclip = await paperclipView()
  return (
    <ConnectFrame tab="connectors">
      <PackModsCatalog connectLinks={connectLinksFrom(process.env)} />
      <ConnectClient
        view={view}
        harness={harness}
        vault={vault}
        initialTab="connectors"
        paperclip={paperclip}
        initialSystemsView={parseConnectSystemsView(rawView)}
      />
    </ConnectFrame>
  )
}
