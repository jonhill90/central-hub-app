import { ConnectClient } from '@/components/ConnectClient'
import { connectView } from '../../workbench-view'
import { ConnectFrame } from '../frame'

export const dynamic = 'force-dynamic'

// Spec 0049: Guardrails & Vault: the policy gate, the agents' ceilings and today's usage (spec 0036), and the secret
// vault's backend and the references it holds (spec 0045), never a value.
export default async function ConnectGuardrails() {
  const { view, harness, vault } = await connectView()
  return <ConnectFrame tab="policies"><ConnectClient view={view} harness={harness} vault={vault} initialTab="policies" /></ConnectFrame>
}
