import { respondVault } from '@/lib/secret-vault'

export const dynamic = 'force-dynamic'

// Spec 0045: store one provider's or connector's key in loop-engine's secret vault, {namespace, slug, value}; the answer
// is only where it is kept (vault:<namespace>/<slug>), stored true and at most its last 4 characters, never the key.
// Admins only, from this site. The body is never logged; the answer is never cached.
export async function POST(req: Request) {
  return respondVault(req, 'store')
}
