import { respondTty } from '@/lib/box-tty'

export const dynamic = 'force-dynamic'

// Spec 0058: open an interactive terminal session in a running box, {cols?, rows?} (loop-engine POST
// /workbench/boxes/<id>/tty). Behind HUB_ENABLE_BOX_TTY; admins only, from this site. Never cached.
export async function POST(req: Request, { params }: { params: Promise<{ boxId: string }> }) {
  return respondTty(req, 'open', (await params).boxId)
}
