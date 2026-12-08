import { MessageSquare } from 'lucide-react'
import { ChatWorkspaceClient } from '@/components/ChatWorkspaceClient'
import { hub } from '@/lib/hub'
import { readPendingAsks } from '@/lib/viewer'
import { RUNS_UNKNOWN, type ChatRunState } from '@/lib/chat-workspace'
import { workbenchView } from '../workbench-view'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
// Spec 0043: ?thread=<id> opens a kept thread; anything that is not a thread id is ignored.
const threadParam = (v: string | undefined) => (v && /^ct-[0-9a-f]{8,64}$/.test(v) ? v : undefined)

// Spec 0038: the /chat workspace. The workbench's agents, providers (with whether each key is mounted), models and
// today's usage come from loop-engine on this request; each turn goes through /api/v1/workbench/chat, behind
// loop-engine's policy gate. With loop control off the page says so and sends nothing. Spec 0043: each turn is kept in a
// thread; ?agent=<id>&thread=<id> opens one. Spec 0077: and the runs paused on a question or running now, read here for
// the threads' Needs approval and Active run pills (unknown, and said so, when the runs cannot be read).
export default async function Chat({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  const [view, runs] = await Promise.all([workbenchView(), chatRuns()])
  return (
    <>
      <div className="wb-page-head ch-page-head">
        <h1><MessageSquare size={24} aria-hidden="true" /> Chat</h1>
        <p className="muted">Talk to a workbench agent on its own model, behind its policy ceiling. Every turn is a real call, written to the usage ledger and kept in its thread; a key never leaves loop-engine.</p>
      </div>
      <ChatWorkspaceClient view={view} initialAgent={one(sp.agent)} initialThread={threadParam(one(sp.thread))} runs={runs} />
    </>
  )
}

async function chatRuns(): Promise<ChatRunState> {
  try {
    const [asks, running] = await Promise.all([readPendingAsks(), hub().runs.list({ status: 'RUNNING', limit: 50 })])
    if (!asks.known || !running.available) return RUNS_UNKNOWN
    return { known: true, asks: asks.items.map((a) => a.run_id), running: running.runs.map((r) => r.run_id) }
  } catch {
    return RUNS_UNKNOWN
  }
}
