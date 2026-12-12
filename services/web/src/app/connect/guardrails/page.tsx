import { ConnectClient } from '@/components/ConnectClient'
import { parseConnectGuardrailsView } from '@/lib/connect-views'
import { connectView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// Spec 0049 + IA v4: AI & Harnesses -> Guardrails & Vault (/connect/guardrails), split into single-screen
// ?view=budgets (Budgets & Policy Gate) | ?view=vault (Secret Vault — canonical home for provider & connector secrets).
export default async function ConnectGuardrails(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const { view, harness, vault } = await connectView()
  return (
    <ConnectFrame tab="policies">
      <ConnectClient
        view={view}
        harness={harness}
        vault={vault}
        initialTab="policies"
        initialGuardrailsView={parseConnectGuardrailsView(one(sp.view))}
      />
    </ConnectFrame>
  )
}
