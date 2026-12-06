import { respondVault } from '@/lib/secret-vault'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ namespace: string; slug: string }> }

// Spec 0045: remove a key from loop-engine's secret vault; the answer is the reference and deleted true. Admins only,
// from this site.
export async function DELETE(req: Request, { params }: Params) {
  const p = await params
  return respondVault(req, 'delete', { namespace: p.namespace, slug: p.slug })
}
