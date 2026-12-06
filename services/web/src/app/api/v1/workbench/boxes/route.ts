import { respondBox } from '@/lib/box-live'

export const dynamic = 'force-dynamic'

// Spec 0046: the boxes launched for agents, the newest first, filtered by agent_id and status (admins only: a box's log
// is an admin's to read); and a new box for an agent, a live Kubernetes Job or, with dry_run, its manifests built and
// nothing applied (admins only, from this site). Never cached.
export async function GET(req: Request) {
  return respondBox(req, 'list')
}

export async function POST(req: Request) {
  return respondBox(req, 'launch')
}
