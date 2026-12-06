import { respondBox } from '@/lib/box-live'

export const dynamic = 'force-dynamic'

// Spec 0046: whether loop-engine launches live boxes (else a dry run only), on which target and namespace, and how many
// are active. Admins only. Never cached.
export async function GET(req: Request) {
  return respondBox(req, 'status')
}
