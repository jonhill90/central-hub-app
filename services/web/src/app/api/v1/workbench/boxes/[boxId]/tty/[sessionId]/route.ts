import { respondTty } from '@/lib/box-tty'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ boxId: string; sessionId: string }> }

// Spec 0058: one terminal session. GET long-polls its output after a byte offset (?after, ?wait_ms up to 5000), POST
// sends keystrokes and a new size, DELETE closes it. loop-engine also offers these as a WebSocket, but a route handler
// cannot upgrade a connection, so the app uses the HTTP forms only. Behind HUB_ENABLE_BOX_TTY; admins only; a change
// from this site. Never cached.
export async function GET(req: Request, { params }: Params) {
  const p = await params
  return respondTty(req, 'poll', p.boxId, p.sessionId)
}

export async function POST(req: Request, { params }: Params) {
  const p = await params
  return respondTty(req, 'input', p.boxId, p.sessionId)
}

export async function DELETE(req: Request, { params }: Params) {
  const p = await params
  return respondTty(req, 'close', p.boxId, p.sessionId)
}
