import { respondImport } from '@/lib/marketplace-import-control'

export const dynamic = 'force-dynamic'

// Spec 0059: inspect a registered skill source's manifest (what it declares), or install one of its items, fetched by
// loop-engine at the source's pinned ref. Admins only, from this site. Never cached.
export async function POST(req: Request) {
  return respondImport(req)
}
