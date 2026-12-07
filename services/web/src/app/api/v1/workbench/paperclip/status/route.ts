import { respondPaperclipStatus } from '@/lib/paperclip-control'

export const dynamic = 'force-dynamic'

// Spec 0059: whether loop-engine's Paperclip adapter is on (off by default), its proxy and c1 egress, and its actions.
// Any signed-in caller; nothing in it is secret. Never cached.
export async function GET(req: Request) {
  return respondPaperclipStatus(req)
}
