import { respondVault } from '@/lib/secret-vault'

export const dynamic = 'force-dynamic'

// Spec 0045: which backend loop-engine's secret vault is on, whether it can be written, and the references it holds
// (never a value). Admins only, even to read. Off (503, no call) while LOOP_ENGINE_API_URL is unset.
export async function GET(req: Request) {
  return respondVault(req, 'status')
}
