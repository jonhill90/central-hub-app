'use client'

// A quick chat beside the screens, through the same /api/v1/workbench/chat as /chat. A turn that a worker runs is
// polled as a job until it ends. Nothing here invents a reply or an agent.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Send, X } from 'lucide-react'
import { send } from '@/components/workbench-api'
import { JOB_POLL_MAX, JOB_POLL_MS, harnessJobPath, pendingText, type WbHarnessJob } from '@/lib/acpx'
import type { WbAgent, WbChatQueued, WbChatResult } from '@/lib/workbench-catalog'

interface Line {
  role: 'user' | 'assistant' | 'error'
  content: string
}

export function ScreenChatPanel({ onClose }: { onClose: () => void }) {
  const [agents, setAgents] = useState<WbAgent[] | null>(null)
  const [agentId, setAgentId] = useState('')
  const [lines, setLines] = useState<Line[]>([])
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const thread = useRef<string | null>(null)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    void send<{ agents: WbAgent[] }>('GET', '/api/v1/workbench/agents').then((r) => {
      if (!alive.current) return
      if (!r.ok) return setLoadError(r.error)
      setAgents(r.result.agents)
      setAgentId(r.result.agents[0]?.agent_id ?? '')
    })
    return () => {
      alive.current = false
    }
  }, [])

  const add = (line: Line) => setLines((prev) => [...prev, line])

  async function waitForJob(queued: WbChatQueued) {
    setPending(pendingText(queued.harness, queued.status, null))
    for (let i = 0; i < JOB_POLL_MAX && alive.current; i++) {
      await new Promise((resolve) => setTimeout(resolve, JOB_POLL_MS))
      const r = await send<{ job: WbHarnessJob }>('GET', harnessJobPath(queued.job_id))
      if (!alive.current) return
      if (!r.ok) continue
      const job = r.result.job
      if (job.status === 'completed') return add({ role: 'assistant', content: job.result_text || 'The worker returned no text.' })
      if (job.status !== 'queued' && job.status !== 'claimed' && job.status !== 'running') {
        return add({ role: 'error', content: job.error_text || `The job ${job.status}.` })
      }
      setPending(pendingText(queued.harness, job.status, job.claimed_by))
    }
    if (alive.current) add({ role: 'error', content: `Stopped waiting for job ${queued.job_id}. Open Chat to read its reply.` })
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const content = draft.trim()
    if (!content || !agentId || pending) return
    const history = lines.filter((l) => l.role !== 'error').slice(-39).map((l) => ({ role: l.role, content: l.content }))
    add({ role: 'user', content })
    setDraft('')
    setPending('Waiting for the reply…')
    const r = await send<WbChatResult | WbChatQueued>('POST', '/api/v1/workbench/chat', {
      agent_id: agentId,
      messages: [...history, { role: 'user', content }],
      ...(thread.current ? { thread_id: thread.current } : {}),
    })
    if (!alive.current) return
    if (!r.ok) {
      add({ role: 'error', content: r.error })
      setDraft(content)
    } else {
      if (r.result.thread_id) thread.current = r.result.thread_id
      if ('reply' in r.result) add({ role: 'assistant', content: r.result.reply })
      else await waitForJob(r.result)
    }
    if (alive.current) setPending(null)
  }

  return (
    <aside className="hub-screen-chat" data-testid="screen-chat-panel" aria-label="Talk to Agent">
      <div className="hub-screen-chat-head">
        <strong>Talk to Agent</strong>
        <button type="button" className="hub-icon-btn" aria-label="Close agent chat" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <select
        className="hub-studio-input"
        aria-label="Agent"
        value={agentId}
        disabled={!agents?.length || Boolean(pending)}
        onChange={(e) => {
          setAgentId(e.target.value)
          thread.current = null
          setLines([])
        }}
      >
        {(agents ?? []).map((a) => (
          <option key={a.agent_id} value={a.agent_id}>
            {a.display_name}
          </option>
        ))}
      </select>
      <div className="hub-screen-chat-log" role="log" aria-live="polite">
        {loadError && <div className="hub-job-error" role="alert">{loadError}</div>}
        {!loadError && agents === null && <div className="apg-muted">Loading agents…</div>}
        {agents?.length === 0 && <div className="apg-muted">No agents yet. Add one under Agents.</div>}
        {lines.map((line, i) => (
          <div key={i} data-role={line.role} className={line.role === 'error' ? 'hub-job-error' : 'hub-screen-chat-line'}>
            {line.content}
          </div>
        ))}
        {pending && <div className="apg-muted">{pending}</div>}
      </div>
      <form className="hub-screen-chat-form" onSubmit={submit}>
        <textarea
          className="hub-studio-input"
          rows={3}
          aria-label="Message to agent"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }}
        />
        <button type="submit" className="apg-btn apg-btn-sm" disabled={!agentId || !draft.trim() || Boolean(pending)}>
          <Send size={12} aria-hidden="true" />
          <span>Send</span>
        </button>
      </form>
    </aside>
  )
}
