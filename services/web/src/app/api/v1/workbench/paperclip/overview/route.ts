import { respondPaperclipOverview } from '@/lib/paperclip-control'

export const dynamic = 'force-dynamic'

// Read-only live VPS Paperclip fleet overview (agents, tasks, routines) routed through loop-engine's gated vps-egress proxy.
// Any signed-in caller; nothing secret is returned. Never cached.
export async function GET(req: Request) {
  return respondPaperclipOverview(req)
}
