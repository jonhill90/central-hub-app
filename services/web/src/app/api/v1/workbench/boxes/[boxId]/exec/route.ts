import { respondBox } from '@/lib/box-live'

export const dynamic = 'force-dynamic'

// Spec 0046: one allowlisted command (no shell) run in the box's pod, or a note, appended to its terminal feed with the
// command's output. Admins only, from this site. Never cached.
export async function POST(req: Request, { params }: { params: Promise<{ boxId: string }> }) {
  return respondBox(req, 'exec', (await params).boxId)
}
