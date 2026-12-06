import { respondBox } from '@/lib/box-live'

export const dynamic = 'force-dynamic'

// Spec 0046: one box and its lifecycle, log and terminal lines after ?after_seq, in order, which /agents polls to watch it.
// Admins only. Never cached.
export async function GET(req: Request, { params }: { params: Promise<{ boxId: string }> }) {
  return respondBox(req, 'detail', (await params).boxId)
}
