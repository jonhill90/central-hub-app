'use client'
// /chat, the chat workspace (spec 0038): the workbench's agents on the left, each with whether it can chat now (its
// model, that model's provider and the provider's key status), and the selected agent's conversation on the right.
// Each turn is one POST to /api/v1/workbench/chat: loop-engine's policy gate first, then the provider, then the usage
// ledger. A refusal is shown as loop-engine gave it (the ceiling reached, the key not mounted, the provider's error),
// never as a reply. Only an admin with loop control on may send.
//
// Spec 0043: every turn is kept in a thread on loop-engine (loop.chat_threads, loop.chat_messages), so a reload loses
// nothing. The Threads column lists the selected agent's threads (archived ones on request), each with its linked task
// or run; a click reads its messages back; + New thread starts an empty one. A refused turn stays in the thread as a
// receipt. Each reply has Create Task and Assert Fact, which open a drawer prefilled from it (ChatActionDrawers.tsx).
//
// Spec 0044: a turn on a subscription harness (an acpx_harness provider) runs as a job on an acpx worker. One still
// running when loop-engine's wait ends comes back 202 with its job: the conversation shows a pending reply naming the
// harness and the worker, asks /api/v1/workbench/harness/jobs/<id> every 1.5 seconds (for at most about ten minutes, and
// never once the page is gone), and when the job ends reads the thread again, where loop-engine kept the reply or the
// receipt. Each reply carries a provenance pill: the skills and facts injected into its prompt and the ontology's version.
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Archive, ArchiveRestore, Bot, Box, KeyRound, Lightbulb, ListChecks, ListPlus, MessageSquare, MessagesSquare, Plus, Search, Send, ShieldCheck, Sparkles, Workflow, Wrench } from 'lucide-react'
import {
  CHAT_STARTERS, ceiling, chatHistory, chatModels, money, num, readiness, receipt,
  type WbAgent, type WbChatError, type WbChatResult, type WbUsage, type WorkbenchView,
} from '@/lib/workbench-catalog'
import {
  THREADS_API, threadHistory, threadPath, threadWhen, threadsQuery,
  type WbChatThread, type WbChatThreadDetail, type WbChatThreadList, type WbChatThreadMessage,
} from '@/lib/chat-threads'
import { JOB_DONE, JOB_POLL_MAX, JOB_POLL_MS, harnessJobPath, pendingText, provenanceText, provenanceTitle, type JobStatus, type WbHarnessJob } from '@/lib/acpx'
import { AssertFactDrawer, CreateTaskDrawer, type ReplyRef } from './ChatActionDrawers'
import { send as request, sendChat, sentence } from './workbench-api'
import { BrandIcon } from './BrandIcon'
import { agentSlug } from '@/lib/brand-icons'

/** One message on the page: a kept one (with its id) or one sent a moment ago; a reply sent now carries its receipt. */
interface Turn {
  role: 'user' | 'assistant' | 'system'; status: 'ok' | 'blocked' | 'error'; content: string; message_id: string | null
  result?: WbChatResult; kept?: WbChatThreadMessage
}
const fromKept = (m: WbChatThreadMessage): Turn => ({ role: m.role, status: m.status, content: m.content, message_id: m.message_id, kept: m })
/** A kept reply's receipt line, from what its message row holds. */
const keptReceipt = (m: WbChatThreadMessage) => receipt({
  model_id: m.model_id ?? 'unknown model', tokens_in: m.tokens_in, tokens_out: m.tokens_out,
  latency_ms: typeof m.metadata.latency_ms === 'number' ? m.metadata.latency_ms : 0, cost_usd: m.cost_usd,
  usage_recorded: m.usage_id !== null, truncated: m.metadata.truncated === true,
})

const READ_ONLY = 'Read-only: sending needs loop control on and an admin (lab-admins)'
/** A sentence with a capital and one full stop at its end. */
const said = (s: string) => { const t = sentence(s.trim()); return /[.!?…]$/.test(t) ? t : `${t}.` }
const SECRET_CODES = ['secret_not_mounted', 'secret_ref_missing', 'secret_ref_disallowed', 'secret_invalid']
/** Spec 0044: a harness job /chat is following: the conversation it belongs to, its thread, and what it last said. */
interface PendingJob { key: string; threadId: string | null; agentId: string; job_id: string; harness: string; status: JobStatus; worker: string | null; note: string | null }

/** A reply's provenance pill (spec 0044): what was injected into its prompt, and the harness that ran it. */
export function ProvenancePill({ turn }: { turn: Pick<Turn, 'result' | 'kept'> }) {
  const ctx = turn.result?.context ?? turn.kept?.metadata.context
  const meta = turn.kept?.metadata.harness
  const via = turn.result?.harness ?? (typeof meta === 'string' ? meta : null)
  if (!ctx && !via) return null
  const label = ctx ? provenanceTitle(ctx, via) : `Run via ${via}.`
  return <span className="ch-prov" title={label} aria-label={label}><Sparkles size={11} aria-hidden="true" />{ctx ? provenanceText(ctx, via) : `via ${via}`}</span>
}

export function ChatWorkspaceClient({ view, initialAgent, initialThread }: { view: WorkbenchView; initialAgent?: string; initialThread?: string }) {
  const live = view.state === 'on' && view.agents !== null
  const agents = view.agents ?? []
  const [selected, setSelected] = useState<string | null>(() => (agents.find((a) => a.agent_id === initialAgent) ?? agents[0])?.agent_id ?? null)
  const [q, setQ] = useState('')
  // Spec 0043: the threads of each agent read so far, the open thread of each, and each thread's messages.
  const [lists, setLists] = useState<Record<string, WbChatThread[] | null>>({})
  const [listErr, setListErr] = useState<string | null>(null)
  const [archived, setArchived] = useState(false)
  const [open, setOpen] = useState<Record<string, string | null>>(() => (initialAgent && initialThread ? { [initialAgent]: initialThread } : {}))
  const [turns, setTurns] = useState<Record<string, Turn[]>>({})
  const [loading, setLoading] = useState<string | null>(null)
  const [drawer, setDrawer] = useState<{ kind: 'task' | 'fact'; reply: ReplyRef } | null>(null)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<WbChatError | null>(null)
  const [spent, setSpent] = useState({ turns: 0, tokens: 0, cost: 0, priced: 0, recorded: 0, recordedCost: 0, recordedPriced: 0 })
  const [job, setJob] = useState<PendingJob | null>(null)
  const [jobNote, setJobNote] = useState<string | null>(null)
  const stream = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  const agent = agents.find((a) => a.agent_id === selected) ?? null
  const threadsOn = live && view.canWrite
  const list = agent ? lists[agent.agent_id] : undefined
  const openId = agent ? open[agent.agent_id] ?? null : null
  const active = (openId && list?.find((t) => t.thread_id === openId)) || null
  const thread = (openId && turns[openId]) || (agent ? turns[`new:${agent.agent_id}`] : undefined) || []
  const choices = agent ? chatModels(agent) : []
  const model = agent ? (picked[agent.agent_id] && choices.includes(picked[agent.agent_id]) ? picked[agent.agent_id] : choices[0] ?? null) : null
  const ready = agent ? readiness(agent, view.models, view.providers, model) : null
  const threadKey = agent ? openId ?? `new:${agent.agent_id}` : ''
  const waiting = job !== null && job.key === threadKey
  const canSend = view.canWrite && live && agent !== null && model !== null && !busy && !waiting
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = agents.filter((a) => words.every((w) => `${a.display_name} ${a.handle} ${a.agent_id} ${a.role} ${a.primary_model ?? ''}`.toLowerCase().includes(w)))

  useEffect(() => { stream.current?.scrollTo({ top: stream.current.scrollHeight }) }, [thread.length, busy, selected, openId])

  const address = useCallback((agentId: string, threadId: string | null) => {
    const u = new URL(window.location.href)
    u.searchParams.set('agent', agentId)
    if (threadId) u.searchParams.set('thread', threadId); else u.searchParams.delete('thread')
    window.history.replaceState(null, '', u.pathname + u.search)
  }, [])

  /** The agent's threads, read again (after a turn, a rename, an archive). */
  const readList = useCallback(async (agentId: string, withArchived: boolean) => {
    const r = await request<WbChatThreadList>('GET', threadsQuery(agentId, withArchived))
    if (r.ok) { setLists((l) => ({ ...l, [agentId]: r.result.threads })); setListErr(null) } else { setLists((l) => ({ ...l, [agentId]: null })); setListErr(sentence(r.error)) }
  }, [])

  /** One thread's kept messages, read back from loop-engine. */
  const readThread = useCallback(async (threadId: string) => {
    setLoading(threadId)
    const r = await request<WbChatThreadDetail>('GET', threadPath(threadId))
    setLoading(null)
    if (r.ok) setTurns((t) => ({ ...t, [threadId]: r.result.messages.map(fromKept) }))
    else setListErr(sentence(r.error))
  }, [])

  // Spec 0044: follow a queued harness job until it ends, then read its thread again; stop when the page goes.
  const jobId = job?.job_id ?? null
  useEffect(() => {
    if (!job) return
    const { job_id: id, threadId, key, agentId } = job
    let stop = false
    let n = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      if (stop) return
      n += 1
      const r = await request<{ job: WbHarnessJob }>('GET', harnessJobPath(id))
      if (stop) return
      if (r.ok && JOB_DONE.includes(r.result.job.status)) {
        const j = r.result.job
        setJob(null)
        if (threadId) { void readThread(threadId); if (threadsOn) void readList(agentId, archived) }
        else {
          const done: Turn = j.status === 'completed' && j.result_text !== null
            ? { role: 'assistant', status: 'ok', content: j.result_text, message_id: null }
            : { role: 'system', status: 'error', content: j.error_text ?? `the ${j.harness} job ended ${j.status}`, message_id: null }
          setTurns((t) => ({ ...t, [key]: [...(t[key] ?? []), done] }))
        }
        if (j.status !== 'completed') setJobNote(`The ${j.harness} job ended ${j.status}${j.error_text ? `: ${j.error_text}` : ''}.`)
        return
      }
      if (r.ok) setJob((cur) => (cur && cur.job_id === id ? { ...cur, status: r.result.job.status, worker: r.result.job.claimed_by, note: r.result.job.progress_note } : cur))
      if (n >= JOB_POLL_MAX) {
        setJob(null)
        setJobNote(`The ${job.harness} job is still running after ten minutes; loop-engine keeps its reply in the thread when it ends. Open the thread again later.`)
        return
      }
      timer = setTimeout(tick, JOB_POLL_MS)
    }
    timer = setTimeout(tick, JOB_POLL_MS)
    return () => { stop = true; if (timer) clearTimeout(timer) }
    // The job's id alone restarts the loop; its status changes as it is followed.
  }, [jobId])

  useEffect(() => {
    if (threadsOn && agent && lists[agent.agent_id] === undefined) void readList(agent.agent_id, archived)
  }, [threadsOn, agent, lists, archived, readList])
  useEffect(() => {
    if (threadsOn && openId && turns[openId] === undefined && loading !== openId) void readThread(openId)
  }, [threadsOn, openId, turns, loading, readThread])

  function pick(id: string) {
    setSelected(id); setErr(null)
    address(id, open[id] ?? null)
  }

  function openThread(threadId: string | null) {
    if (!agent) return
    setOpen((o) => ({ ...o, [agent.agent_id]: threadId })); setErr(null)
    if (threadId) setTurns((t) => { const { [threadId]: _, ...rest } = t; return rest }) // read it again: another tab may have added to it
    else setTurns((t) => ({ ...t, [`new:${agent.agent_id}`]: [] }))
    address(agent.agent_id, threadId)
  }

  async function newThread() {
    if (!agent) return
    const r = await request<{ thread: WbChatThread }>('POST', THREADS_API, { agent_id: agent.agent_id })
    if (!r.ok) { setListErr(sentence(r.error)); return }
    const t = r.result.thread
    setLists((l) => ({ ...l, [agent.agent_id]: [t, ...(l[agent.agent_id] ?? [])] }))
    setTurns((m) => ({ ...m, [t.thread_id]: [] }))
    setOpen((o) => ({ ...o, [agent.agent_id]: t.thread_id }))
    address(agent.agent_id, t.thread_id)
  }

  async function setArchive(t: WbChatThread, value: boolean) {
    const r = await request<{ thread: WbChatThread }>('PATCH', threadPath(t.thread_id), { archived: value })
    if (!r.ok) { setListErr(sentence(r.error)); return }
    replaceThread(r.result.thread)
    if (value && !archived && agent && open[agent.agent_id] === t.thread_id) openThread(null)
  }

  function replaceThread(t: WbChatThread) {
    setLists((l) => {
      const cur = l[t.agent_id] ?? []
      const next = cur.some((x) => x.thread_id === t.thread_id) ? cur.map((x) => (x.thread_id === t.thread_id ? t : x)) : [t, ...cur]
      return { ...l, [t.agent_id]: archived ? next : next.filter((x) => !x.archived) }
    })
  }

  function showArchived(value: boolean) {
    setArchived(value)
    if (agent) void readList(agent.agent_id, value)
    setLists((l) => Object.fromEntries(Object.entries(l).filter(([k]) => k === agent?.agent_id)))
  }

  async function send(text: string) {
    const content = text.trim()
    if (!agent || !model || !canSend || !content) return
    const id = agent.agent_id
    const key = openId ?? `new:${id}`
    // The kept conversation goes back as history: answered prompts and their replies, never a refusal's receipt.
    const messages = chatHistory(threadHistory(thread), content)
    setTurns((t) => ({ ...t, [key]: [...(t[key] ?? []), { role: 'user', status: 'ok', content, message_id: null }] }))
    setDraft(''); setBusy(true); setErr(null); setJobNote(null)
    const r = await sendChat({ agent_id: id, messages, model_id: model, ...(openId ? { thread_id: openId } : {}) })
    setBusy(false)
    if (r.ok && 'queued' in r) {
      // Spec 0044: the prompt is kept and a worker has the job; the reply comes into the thread when it ends.
      const q = r.queued
      const tid = q.thread_id
      const sent = [...(turns[key] ?? []), { role: 'user' as const, status: 'ok' as const, content, message_id: q.user_message_id }]
      setTurns((t) => ({ ...t, [tid ?? key]: sent, ...(tid && tid !== key ? { [key]: [] } : {}) }))
      if (tid && tid !== openId) { setOpen((o) => ({ ...o, [id]: tid })); address(id, tid) }
      if (tid && threadsOn) void readList(id, archived)
      setJob({ key: tid ?? key, threadId: tid, agentId: id, job_id: q.job_id, harness: q.harness, status: q.status, worker: null, note: null })
    } else if (r.ok) {
      const res = r.result
      const sent = [...(turns[key] ?? []), { role: 'user' as const, status: 'ok' as const, content, message_id: res.user_message_id ?? null },
        { role: 'assistant' as const, status: 'ok' as const, content: res.reply, message_id: res.assistant_message_id ?? null, result: res }]
      const tid = res.thread_id ?? null
      setTurns((t) => ({ ...t, [tid ?? key]: sent, ...(tid && tid !== key ? { [key]: [] } : {}) }))
      if (tid && tid !== openId) { setOpen((o) => ({ ...o, [id]: tid })); address(id, tid) }
      if (tid && threadsOn) void readList(id, archived)
      const cost = res.cost_usd === null ? 0 : Number(res.cost_usd)
      const priced = res.cost_usd === null ? 0 : 1
      // A turn the ledger recorded is part of today's numbers, which were read when the page loaded.
      const kept = res.usage_recorded ? 1 : 0
      setSpent((s) => ({ turns: s.turns + 1, tokens: s.tokens + (res.tokens_in ?? 0) + (res.tokens_out ?? 0), cost: s.cost + cost, priced: s.priced + priced,
        recorded: s.recorded + kept, recordedCost: s.recordedCost + cost * kept, recordedPriced: s.recordedPriced + priced * kept }))
    } else if (r.error.history_recorded && r.error.thread_id) {
      // Spec 0043: the refusal was kept in the thread as the prompt and a receipt; show both, as a reload would.
      const tid = r.error.thread_id
      const receiptText = r.error.detail ?? r.error.error
      const kept = [...(turns[key] ?? []), { role: 'user' as const, status: 'ok' as const, content, message_id: r.error.user_message_id ?? null },
        { role: 'system' as const, status: (r.error.status === 502 ? 'error' : 'blocked') as Turn['status'], content: receiptText, message_id: r.error.assistant_message_id ?? null }]
      setTurns((t) => ({ ...t, [tid]: kept, ...(tid !== key ? { [key]: [] } : {}) }))
      if (tid !== openId) { setOpen((o) => ({ ...o, [id]: tid })); address(id, tid) }
      if (threadsOn) void readList(id, archived)
      setDraft(content); setErr(r.error)
      box.current?.focus()
    } else {
      // The message was not answered and not kept: take it back out of the conversation and give it back to the composer.
      setTurns((t) => ({ ...t, [key]: (t[key] ?? []).slice(0, -1) }))
      setDraft(content); setErr(r.error)
      box.current?.focus()
    }
  }

  return (
    <div className={`ch-ws${threadsOn ? ' with-threads' : ''}`}>
      <aside className="ch-rail" aria-label="Agents">
        <div className="wb-ro-head">
          <div className="wb-ro-r1"><strong>Agents</strong><span className="wb-count">{live ? agents.length : '—'}</span></div>
          <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter agents…" aria-label="Filter agents" /></label>
        </div>
        <div className="ch-list">
          {live && shown.map((a) => {
            const r = readiness(a, view.models, view.providers)
            return (
              <button key={a.agent_id} type="button" className={`ch-ag${a.agent_id === selected ? ' on' : ''}`} aria-pressed={a.agent_id === selected} onClick={() => pick(a.agent_id)}>
                <span className={`wb-mono st-${a.status}`} aria-hidden="true"><BrandIcon slug={agentSlug(a, view.models, view.providers)} size={18} /></span>
                <span className="ch-ag-t">
                  <b>{a.display_name}</b>
                  <small>{a.role || a.handle}</small>
                  <small className="ch-ag-m"><span className={`ch-ready r-${r.state}`} title={r.detail}><span className="ch-rdot" aria-hidden="true" />{r.label}</span><code>{a.primary_model ?? 'no model'}</code></small>
                </span>
              </button>
            )
          })}
          {live && agents.length > 0 && shown.length === 0 && <p className="wb-empty-s">Nothing matches.</p>}
          {live && agents.length === 0 && <p className="wb-empty-s">No workbench agent yet: <Link href="/agents?new=1">create one in Studio</Link>.</p>}
          {!live && <p className="wb-empty-s">Workbench agents appear here once loop control is on.</p>}
        </div>
        <dl className="wb-ro-foot" aria-label="Spend">
          <div><dt>Spend today</dt><dd>{view.usage ? todaySpend(view.usage, spent) : 'Unavailable'}</dd></div>
          <div><dt>Calls today</dt><dd>{view.usage ? num(view.usage.calls + spent.recorded) : 'Unavailable'}</dd></div>
          <div><dt>This page</dt><dd>{spent.turns === 0 ? 'No turns yet' : `${spent.turns} turn${spent.turns === 1 ? '' : 's'} · ${num(spent.tokens)} tok${spent.priced ? ` · $${spent.cost.toFixed(4)}` : ''}`}</dd></div>
        </dl>
      </aside>

      {threadsOn && agent && (
        <aside className="ch-threads" aria-label={`${agent.display_name}'s threads`}>
          <div className="ch-th-head">
            <strong><MessagesSquare size={15} aria-hidden="true" />Threads</strong>
            <span className="wb-count">{list ? list.length : '—'}</span>
            <button type="button" className="btn sm primary ch-th-new" onClick={newThread} disabled={busy}><Plus size={14} aria-hidden="true" />New thread</button>
          </div>
          <label className="ch-th-arch"><input type="checkbox" checked={archived} onChange={(e) => showArchived(e.target.checked)} />Show archived</label>
          {listErr && <p className="wb-note error ch-th-err">{listErr}</p>}
          <ol className="ch-th-list">
            <li>
              <button type="button" className={`ch-th${openId === null ? ' on' : ''}`} aria-current={openId === null ? 'true' : undefined} onClick={() => openThread(null)}>
                <span className="ch-th-t"><b>New conversation</b><small>Kept as a thread once you send</small></span>
              </button>
            </li>
            {list === undefined && <li className="ch-th-empty muted">Reading threads…</li>}
            {list && list.length === 0 && <li className="ch-th-empty muted">No {archived ? '' : 'open '}threads with {agent.display_name} yet.</li>}
            {list?.map((t) => (
              <li key={t.thread_id} className={t.archived ? 'arch' : undefined}>
                <button type="button" className={`ch-th${t.thread_id === openId ? ' on' : ''}`} aria-current={t.thread_id === openId ? 'true' : undefined} onClick={() => openThread(t.thread_id)} title={t.title}>
                  <span className="ch-th-t">
                    <b>{t.title}</b>
                    <small>{t.message_count} message{t.message_count === 1 ? '' : 's'} · {threadWhen(t.last_message_at)}{t.archived ? ' · archived' : ''}</small>
                  </span>
                </button>
                {(t.task_id || t.run_id) && (
                  <span className="ch-th-pills">
                    {t.task_id && <Link className="ch-pill task" href={`/work?task=${encodeURIComponent(t.task_id)}`} title={`Task ${t.task_id} on /work`}><ListChecks size={11} aria-hidden="true" />{t.task_id}</Link>}
                    {t.run_id && <Link className="ch-pill run" href={`/runs/${encodeURIComponent(t.run_id)}`} title={`Run ${t.run_id}`}><Workflow size={11} aria-hidden="true" />{t.run_id}</Link>}
                  </span>
                )}
                <button type="button" className="tool ch-th-act" aria-label={t.archived ? `Restore ${t.title}` : `Archive ${t.title}`} title={t.archived ? 'Restore' : 'Archive'} onClick={() => setArchive(t, !t.archived)}>
                  {t.archived ? <ArchiveRestore size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
                </button>
              </li>
            ))}
          </ol>
        </aside>
      )}

      <section className="ch-main" aria-label="Conversation">
        {live && agents.length > 0 && (
          <label className="ch-picker"><span>Agent</span>
            <select value={selected ?? ''} onChange={(e) => pick(e.target.value)}>
              {agents.map((a) => <option key={a.agent_id} value={a.agent_id}>{a.display_name} · {readiness(a, view.models, view.providers).label}</option>)}
            </select>
          </label>
        )}
        {threadsOn && agent && list && (
          <label className="ch-picker ch-th-picker"><span>Thread</span>
            <select value={openId ?? ''} onChange={(e) => openThread(e.target.value || null)}>
              <option value="">New conversation</option>
              {list.map((t) => <option key={t.thread_id} value={t.thread_id}>{t.title}{t.archived ? ' (archived)' : ''}</option>)}
            </select>
          </label>
        )}
        {!live ? <Absence view={view} />
          : !agent ? (
            <div className="wb-empty">
              <span className="icon-box"><Bot size={22} aria-hidden="true" /></span>
              <h2>No workbench agent yet</h2>
              <p className="muted">Create an agent in Studio, give it a model, and talk to it here.</p>
              <Link className="btn primary" href="/agents?new=1">Open Studio</Link>
            </div>
          ) : (
            <>
              <header className="ch-head">
                <span className={`wb-mono lg st-${agent.status}`} aria-hidden="true"><BrandIcon slug={agentSlug(agent, view.models, view.providers)} size={24} /></span>
                <div className="ch-head-t">
                  <h2>{active ? active.title : agent.display_name}</h2>
                  <small className="muted">{active ? <>{agent.display_name} · {active.message_count} kept message{active.message_count === 1 ? '' : 's'}{active.archived ? ' · archived' : ''}</> : (agent.role || agent.handle)}</small>
                  {(active?.task_id || active?.run_id) && (
                    <span className="ch-head-pills">
                      {active.task_id && <Link className="ch-pill task" href={`/work?task=${encodeURIComponent(active.task_id)}`}><ListChecks size={12} aria-hidden="true" />{active.task_id}</Link>}
                      {active.run_id && <Link className="ch-pill run" href={`/runs/${encodeURIComponent(active.run_id)}`}><Workflow size={12} aria-hidden="true" />{active.run_id}</Link>}
                    </span>
                  )}
                </div>
                <div className="ch-head-acts">
                  <Link className="btn sm" href={`/agents?agent=${encodeURIComponent(agent.agent_id)}`}>Edit in Studio</Link>
                </div>
              </header>
              <ul className="ch-facts" aria-label="Agent summary">
                <li className="ch-badge"><span className={`ch-ready r-${ready?.state}`}><span className="ch-rdot" aria-hidden="true" />{ready?.label}</span><code>{model ?? 'no model'}</code></li>
                <li><Sparkles size={13} aria-hidden="true" />{agent.skills.length} skill{agent.skills.length === 1 ? '' : 's'}</li>
                <li><Wrench size={13} aria-hidden="true" />{agent.tools.length} tools &amp; MCP</li>
                <li><Box size={13} aria-hidden="true" />{agent.box_runtime} on {agent.box_target}</li>
                <li><ShieldCheck size={13} aria-hidden="true" />{ceiling(agent)}</li>
              </ul>
              {view.canWrite ? null : <p className="wb-note info ch-note">{READ_ONLY}. Threads are kept for admins only.</p>}
              {active?.archived && <p className="wb-note info ch-note">This thread is archived: restore it to add to it, or start a new one.</p>}
              <SetupNotice agent={agent} ready={ready} />
              <div className="ch-stream" ref={stream} aria-live="polite" aria-busy={loading !== null}>
                {loading !== null && loading === openId ? <p className="muted ch-loading">Reading the thread…</p>
                  : thread.length === 0 && !busy ? (
                  <div className="ch-empty">
                    <span className="icon-box"><MessageSquare size={20} aria-hidden="true" /></span>
                    <h3>{active ? `${active.title}: no messages yet` : `Start a conversation with ${agent.display_name}`}</h3>
                    <p className="muted">{model ? <>On <code>{model}</code>, within {ceiling(agent)}.{threadsOn ? ' Kept as a thread.' : ''}</> : 'This agent has no model yet.'}</p>
                    <div className="ch-starters">
                      {CHAT_STARTERS.map((s) => <button key={s} type="button" className="ch-starter" disabled={!canSend || active?.archived} title={view.canWrite ? undefined : READ_ONLY} onClick={() => send(s)}>{s}</button>)}
                    </div>
                  </div>
                ) : (
                  <ol className="ch-msgs">
                    {thread.map((t, i) => (
                      <li key={t.message_id ?? `p${i}`} className={`ch-msg ${t.role === 'user' ? 'u' : t.role === 'system' ? `s ${t.status}` : 'a'}`}>
                        {t.role === 'assistant' && <span className={`wb-mono sm st-${agent.status}`} aria-hidden="true"><BrandIcon slug={agentSlug(agent, view.models, view.providers)} size={16} /></span>}
                        {t.role === 'system' && <span className="ch-sys-ic" aria-hidden="true"><AlertTriangle size={14} /></span>}
                        <div className="ch-msg-b">
                          {t.role === 'system' ? <div className="ch-bubble"><strong>{t.status === 'error' ? 'Failed' : 'Refused'}</strong>{t.kept && typeof t.kept.metadata.code === 'string' ? <code className="ch-code">{t.kept.metadata.code}</code> : null} {said(t.content)}</div>
                            : <div className="ch-bubble">{t.content}</div>}
                          {t.result && <p className="ch-receipt"><code>{receipt(t.result)}</code>{t.result.reply_truncated && <span> · reply cut at 32,000 characters</span>}</p>}
                          {!t.result && t.kept && t.role === 'assistant' && <p className="ch-receipt"><code>{keptReceipt(t.kept)}</code></p>}
                          {t.role === 'assistant' && <ProvenancePill turn={t} />}
                          {t.role === 'assistant' && t.status === 'ok' && view.canWrite && (
                            <div className="ch-acts" role="group" aria-label="Act on this reply">
                              <button type="button" className="ch-act" onClick={() => setDrawer({ kind: 'task', reply: { content: t.content, message_id: t.message_id, agent, thread: active } })}><ListPlus size={13} aria-hidden="true" />Create Task</button>
                              <button type="button" className="ch-act" onClick={() => setDrawer({ kind: 'fact', reply: { content: t.content, message_id: t.message_id, agent, thread: active } })}><Lightbulb size={13} aria-hidden="true" />Assert Fact</button>
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                    {busy && (
                      <li className="ch-msg a pending">
                        <span className={`wb-mono sm st-${agent.status}`} aria-hidden="true"><BrandIcon slug={agentSlug(agent, view.models, view.providers)} size={16} /></span>
                        <div className="ch-msg-b"><div className="ch-bubble"><span className="ch-dots" aria-label="Waiting for the reply"><i /><i /><i /></span> Asking {model}…</div></div>
                      </li>
                    )}
                    {waiting && job && (
                      <li className="ch-msg a pending ch-job" aria-busy="true">
                        <span className={`wb-mono sm st-${agent.status}`} aria-hidden="true"><BrandIcon slug={agentSlug(agent, view.models, view.providers)} size={16} /></span>
                        <div className="ch-msg-b">
                          <div className="ch-bubble"><span className="ch-dots" aria-hidden="true"><i /><i /><i /></span> {pendingText(job.harness, job.status, job.worker)}</div>
                          <p className="ch-receipt"><code>{job.job_id} · {job.status}{job.note ? ` · ${job.note}` : ''}</code></p>
                        </div>
                      </li>
                    )}
                  </ol>
                )}
              </div>
              {jobNote && <p className="wb-note info ch-note" role="status">{jobNote}</p>}
              {err && <ChatErrorCallout err={err} />}
              <form className="ch-composer" onSubmit={(e) => { e.preventDefault(); send(draft) }}>
                <div className="ch-comp-row">
                  <label className="ch-model"><span>Model</span>
                    <select value={model ?? ''} disabled={choices.length < 2 || busy} onChange={(e) => setPicked((p) => ({ ...p, [agent.agent_id]: e.target.value }))}>
                      {choices.length === 0 && <option value="">No model</option>}
                      {choices.map((m, i) => <option key={m} value={m}>{m}{i === 0 ? ' (primary)' : ' (fallback)'}</option>)}
                    </select>
                  </label>
                  <span className="ch-hint">Enter sends · Shift+Enter for a new line</span>
                </div>
                <div className="ch-comp-in">
                  <textarea ref={box} rows={2} value={draft} maxLength={32000} aria-label={`Message ${agent.display_name}`} placeholder={canSend || busy ? `Message ${agent.display_name}…` : view.canWrite ? 'Set a model in Studio to chat' : READ_ONLY}
                    disabled={!view.canWrite || !model || active?.archived} onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft) } }} />
                  <button type="submit" className="btn primary" disabled={!canSend || !draft.trim() || active?.archived} title={view.canWrite ? undefined : READ_ONLY}><Send size={15} aria-hidden="true" />{busy ? 'Sending…' : 'Send'}</button>
                </div>
              </form>
            </>
          )}
      </section>
      {drawer?.kind === 'task' && <CreateTaskDrawer reply={drawer.reply} agents={agents} onClose={() => setDrawer(null)} onLinked={replaceThread} />}
      {drawer?.kind === 'fact' && <AssertFactDrawer reply={drawer.reply} onClose={() => setDrawer(null)} />}
    </div>
  )
}

/** Today's spend: the ledger's sum read with the page, and the turns it has recorded since; "Not reported" when no call
 *  of either reported a cost, never $0 for unknown. */
function todaySpend(u: WbUsage, s: { recorded: number; recordedCost: number; recordedPriced: number }): string {
  if (u.calls + s.recorded === 0) return 'No calls yet'
  if (u.priced_calls + s.recordedPriced === 0) return money(null)
  return money((Number(u.cost_usd ?? '0') + s.recordedCost).toFixed(6))
}

/** Why there is no live chat: loop control off, no session, or the agents' read failed. */
function Absence({ view }: { view: WorkbenchView }) {
  const text = view.state === 'off' ? 'Loop control is off: LOOP_ENGINE_API_URL is not set, so there is no agent to talk to and nothing is sent.'
    : view.state === 'signed_out' ? 'Sign in to chat with a workbench agent.'
    : `The workbench agents cannot be read: ${view.notes.agents ?? 'loop-engine could not be reached'}.`
  return (
    <div className="wb-empty">
      <span className="icon-box"><MessageSquare size={22} aria-hidden="true" /></span>
      <h2>Not connected</h2>
      <p className="muted">{text}</p>
    </div>
  )
}

/** What must be fixed before the agent can answer: its key, or its model. Nothing is claimed that loop-engine did not say. */
function SetupNotice({ agent, ready }: { agent: WbAgent; ready: ReturnType<typeof readiness> | null }) {
  if (!ready || ready.state === 'ready') return null
  if (ready.state === 'no_model') {
    return <p className="wb-note info ch-note">{ready.detail}. <Link href={`/agents?agent=${encodeURIComponent(agent.agent_id)}&tab=policy`}>Model &amp; Policy in Studio</Link></p>
  }
  if (ready.state === 'unknown') return <p className="wb-note info ch-note">{ready.detail}.</p>
  const p = ready.provider!
  const why = p.secret_status === 'missing_ref' ? <>has no <code>secret_ref</code>: name where its key is kept.</>
    : p.secret_status === 'disallowed' ? <>names <code>{p.secret_ref}</code>, which loop-engine may not read (env: takes only provider key variables).</>
    : <>needs its key: loop-engine cannot find <code>{p.secret_ref}</code>. Mount it (an <code>openbao:</code> path under LOOP_ENGINE_PROVIDER_SECRETS_DIR, an <code>env:</code> variable in loop-engine&apos;s environment), then send.</>
  return (
    <div className="ch-setup" role="status">
      <KeyRound size={18} aria-hidden="true" />
      <p><strong>Key needed.</strong> {p.display_name} {why} No call is made until it is there.</p>
      <Link className="btn sm" href="/connect">Open Connect</Link>
    </div>
  )
}

function ChatErrorCallout({ err }: { err: WbChatError }) {
  const p = err.policy
  const usage = p && p.rpm_limit !== undefined ? `${p.requests_last_60s ?? '?'} of ${p.rpm_limit} requests in the last minute · ${num(p.daily_tokens ?? 0)} of ${num(p.daily_tokens_limit ?? 0)} tokens today${p.daily_cost_usd_limit ? ` · $${p.daily_cost_usd} of $${p.daily_cost_usd_limit}` : ''}` : null
  return (
    <div className="ch-error" role="alert">
      <AlertTriangle size={18} aria-hidden="true" />
      <div>
        <p><strong>{said(err.error)}</strong>{err.code && <code className="ch-code">{err.code}</code>}{err.status ? <span className="muted"> HTTP {err.status}</span> : null}</p>
        {err.detail && <p>{said(err.detail)}</p>}
        {usage && <p className="muted">{usage}</p>}
        {err.code && SECRET_CODES.includes(err.code) && <p>{err.provider_name ?? err.provider_id}{err.secret_ref ? <> · <code>{err.secret_ref}</code></> : null} · <Link href="/connect">Open Connect</Link></p>}
      </div>
    </div>
  )
}
