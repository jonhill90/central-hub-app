import { respondTty } from '@/lib/box-tty'

export const dynamic = 'force-dynamic'

// Spec 0058: whether the box's watch sidecar is on and reachable, and with ?snapshot=1 its screen as base64 (loop-engine
// GET /workbench/boxes/<id>/watch), read-only. Behind HUB_ENABLE_BOX_TTY; admins only. Never cached.
export async function GET(req: Request, { params }: { params: Promise<{ boxId: string }> }) {
  return respondTty(req, 'watch', (await params).boxId)
}
