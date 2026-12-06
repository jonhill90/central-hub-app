import { respondBoxTemplates } from '@/lib/box-templates-control'

export const dynamic = 'force-dynamic'

// Spec 0050: the agent-box templates (a digest-pinned image, an argv command, bounds and an egress policy), and a new
// one: admins only (a change also from this site). Never cached.
export async function GET(req: Request) {
  return respondBoxTemplates(req, 'list')
}

export async function POST(req: Request) {
  return respondBoxTemplates(req, 'create')
}
