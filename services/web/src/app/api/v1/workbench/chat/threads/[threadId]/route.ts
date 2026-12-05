import { respondChatThreads } from '@/lib/workbench-chat'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ threadId: string }> }

// Spec 0043: one thread with its append-only messages in order, and a change to it (rename, archive or restore, link or
// unlink a task or a run). Admins only; a change from this site.
export async function GET(req: Request, { params }: Params) {
  return respondChatThreads(req, 'threads.get', (await params).threadId)
}

export async function PATCH(req: Request, { params }: Params) {
  return respondChatThreads(req, 'threads.update', (await params).threadId)
}
