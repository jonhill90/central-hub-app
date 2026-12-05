import { respondChatThreads } from '@/lib/workbench-chat'

export const dynamic = 'force-dynamic'

// Spec 0043: /chat's threads (loop-engine GET and POST /workbench/chat/threads): the list, by agent and with or without
// the archived ones, and a new, empty thread. Admins only; a new thread from this site. Off (503, no call) while
// LOOP_ENGINE_API_URL is unset.
export async function GET(req: Request) {
  return respondChatThreads(req, 'threads.list')
}

export async function POST(req: Request) {
  return respondChatThreads(req, 'threads.create')
}
