import { respondBox } from '@/lib/box-live'

export const dynamic = 'force-dynamic'

// Spec 0046: stop the box: its Job, pod and NetworkPolicy deleted, its status stopped. Admins only, from this site.
export async function POST(req: Request, { params }: { params: Promise<{ boxId: string }> }) {
  return respondBox(req, 'stop', (await params).boxId)
}
