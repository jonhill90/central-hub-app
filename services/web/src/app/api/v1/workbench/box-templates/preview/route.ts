import { respondBoxTemplates } from '@/lib/box-templates-control'

export const dynamic = 'force-dynamic'

// Spec 0050: an unsaved box template's hardened Job and NetworkPolicy as YAML, with its security checklist, for the Box
// Builder's live preview; nothing is kept. Admins only, from this site. Never cached.
export async function POST(req: Request) {
  return respondBoxTemplates(req, 'preview')
}
