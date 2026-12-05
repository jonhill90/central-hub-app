import { MessageSquare } from 'lucide-react'
import { ChatWorkspaceClient } from '@/components/ChatWorkspaceClient'
import { workbenchView } from '../workbench-view'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
// Spec 0043: ?thread=<id> opens a kept thread; anything that is not a thread id is ignored.
const threadParam = (v: string | undefined) => (v && /^ct-[0-9a-f]{8,64}$/.test(v) ? v : undefined)

// Spec 0038: the /chat workspace. The workbench's agents, providers (with whether each key is mounted), models and
// today's usage come from loop-engine on this request; each turn goes through /api/v1/workbench/chat, behind
// loop-engine's policy gate. With loop control off the page says so and sends nothing. Spec 0043: each turn is kept in a
// thread; ?agent=<id>&thread=<id> opens one.
export default async function Chat({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams
  const view = await workbenchView()
  return (
    <>
      <div className="wb-page-head">
        <h1><MessageSquare size={24} aria-hidden="true" /> Chat</h1>
        <p className="muted">Talk to a workbench agent on its own model, behind its policy ceiling. Every turn is a real call, written to the usage ledger and kept in its thread; a key never leaves loop-engine.</p>
      </div>
      <ChatWorkspaceClient view={view} initialAgent={one(sp.agent)} initialThread={threadParam(one(sp.thread))} />
    </>
  )
}
