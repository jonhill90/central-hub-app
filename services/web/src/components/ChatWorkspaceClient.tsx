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
//
// Spec 0077: the phone-first command workspace (ChatWorkspace.tsx, chat-workspace.ts, workspace-v2.css). The threads rail
// is on the left (280px) with search, pins (this device's), rename and archive, each thread under its title (never its
// id) with its Needs approval or Active run pill; the agents and spend sit in a right Context rail that can be closed;
// the header picks the agent and the mode. A reply is drawn from its Markdown with action cards from what its turn
// carried; slash chips sit above the composer; the Channels strip says Web · Phone · Rex. On a phone the rail is a
// slide-over drawer behind a Threads button and the composer stays at thumb height.
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Bot, Box, KeyRound, Lightbulb, ListChecks, ListPlus, MessageSquare, MessagesSquare, PanelRight, Plus, Search, Send, ShieldCheck, Sparkles, Workflow, Wrench } from 'lucide-react'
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
import {
  PINS_KEY, RUNS_UNKNOWN, arrangeThreads, hasDefaultTitle, parseSlash, readPins, slashDraft, threadTitle, titleFromPrompt, togglePin, turnCards,
  type ChatRunState, type SlashCommand,
} from '@/lib/chat-workspace'
import { ChannelsStrip, RichMessage, SlashChips, ThreadRow, TurnCards } from './ChatWorkspace'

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

/** Spec 0077: what a reply's turn carried, for its action cards: the injected context and the harness that ran it. */
const turnMeta = (t: Pick<Turn, 'result' | 'kept'>) => {
  const h = t.kept?.metadata.harness
  return { context: t.result?.context ?? t.kept?.metadata.context ?? null, harness: t.result?.harness ?? (typeof h === 'string' ? h : null) }
}

/** A reply's provenance pill (spec 0044): what was injected into its prompt, and the harness that ran it. */
export function ProvenancePill({ turn }: { turn: Pick<Turn, 'result' | 'kept'> }) {
  const ctx = turn.result?.context ?? turn.kept?.metadata.context
  const meta = turn.kept?.metadata.harness
  const via = turn.result?.harness ?? (typeof meta === 'string' ? meta : null)
  if (!ctx && !via) return null
  const label = ctx ? provenanceTitle(ctx, via) : `Run via ${via}.`
  return <span className="ch-prov" title={label} aria-label={label}><Sparkles size={11} aria-hidden="true" />{ctx ? provenanceText(ctx, via) : `via ${via}`}</span>
}

export function ChatWorkspaceClient({ view, initialAgent, initialThread, runs = RUNS_UNKNOWN }: { view: WorkbenchView; initialAgent?: string; initialThread?: string; runs?: ChatRunState }) {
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
  // Spec 0077: the rail's search and this device's pins, the phone's threads drawer and the desktop's Context rail.
  const [threadQ, setThreadQ] = useState('')
  const [pins, setPins] = useState<string[]>([])
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [ctxOpen, setCtxOpen] = useState(true)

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
  useEffect(() => { try { setPins(readPins(window.localStorage.getItem(PINS_KEY))) } catch { /* no storage: no pins */ } }, [])
  function pin(id: string) {
    setPins((p) => {
      const next = togglePin(p, id)
      try { window.localStorage.setItem(PINS_KEY, JSON.stringify(next)) } catch { /* kept for this page only */ }
      return next
    })
  }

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
    setDrawerOpen(false)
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
    setDrawerOpen(false)
    box.current?.focus()
  }

  /** Spec 0077: a new name for a thread, through the same PATCH as archive; false (and the reason shown) when refused. */
  async function rename(t: WbChatThread, title: string): Promise<boolean> {
    const r = await request<{ thread: WbChatThread }>('PATCH', threadPath(t.thread_id), { title })
    if (!r.ok) { setListErr(sentence(r.error)); return false }
    replaceThread(r.result.thread)
    return true
  }

  /** Spec 0077: a slash chip or a typed command. A prompt fills the composer to be read first; a link opens its page. */
  function runSlash(c: SlashCommand, rest = '') {
    const text = slashDraft(c, rest)
    if (text !== null) { setDraft(text); box.current?.focus(); return }
    if (c.kind === 'link') window.location.assign(c.href)
  }
  function submit() {
    const slash = parseSlash(draft)
    if (slash) runSlash(slash.command, slash.rest)
    else void send(draft)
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
    // Spec 0077: an empty thread made with + New thread is named from its first prompt, as loop-engine names one it makes.
    const rename1 = active && hasDefaultTitle(active, agent.display_name) ? titleFromPrompt(content) : null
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
      if (tid && threadsOn) void (rename1 && active && tid === active.thread_id ? rename(active, rename1) : readList(id, archived))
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

  const shownThreads = list ? arrangeThreads(list, pins, threadQ) : undefined
  const asks = runs.known ? runs.asks.length : null
  const awaiting = Boolean(active?.run_id && runs.known && runs.asks.includes(active.run_id))
  return (
    <div className="chw" data-chat-workspace="v2">
      <ChannelsStrip />
      {threadsOn && agent && (
        <div className="chw-bar" data-testid="chat-mobile-bar">
          <button type="button" className="btn sm chw-bar-threads" aria-expanded={drawerOpen} aria-controls="chw-threads" onClick={() => setDrawerOpen((o) => !o)}>
            <MessagesSquare size={15} aria-hidden="true" />Threads{list ? <span className="wb-count">{list.length}</span> : null}
          </button>
          <span className="chw-bar-t">{active ? threadTitle(active) : 'New conversation'}</span>
          <button type="button" className="btn sm primary chw-bar-new" onClick={newThread} disabled={busy} aria-label="New thread" title="New thread"><Plus size={15} aria-hidden="true" /></button>
        </div>
      )}
      <div className={`ch-ws${threadsOn ? ' with-threads' : ''}${ctxOpen ? '' : ' no-ctx'}`}>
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

        {threadsOn && agent && drawerOpen && <button type="button" className="chw-scrim" aria-label="Close threads" onClick={() => setDrawerOpen(false)} />}
        {threadsOn && agent && (
          <aside id="chw-threads" className={`ch-threads${drawerOpen ? ' open' : ''}`} aria-label={`${agent.display_name}'s threads`}>
            <div className="ch-th-head">
              <strong><MessagesSquare size={15} aria-hidden="true" />Threads</strong>
              <span className="wb-count">{list ? list.length : '—'}</span>
              <button type="button" className="btn sm primary ch-th-new" onClick={newThread} disabled={busy}><Plus size={14} aria-hidden="true" />New thread</button>
            </div>
            <label className="wb-search chw-th-search"><Search size={14} aria-hidden="true" /><input type="search" value={threadQ} onChange={(e) => setThreadQ(e.target.value)} placeholder="Search threads…" aria-label="Search threads" /></label>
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
              {list && list.length > 0 && shownThreads?.length === 0 && <li className="ch-th-empty muted">No thread matches “{threadQ.trim()}”.</li>}
              {shownThreads?.map((t) => (
                <ThreadRow key={t.thread_id} t={t} on={t.thread_id === openId} pinned={pins.includes(t.thread_id)} runs={runs}
                  onOpen={() => openThread(t.thread_id)} onPin={() => pin(t.thread_id)} onRename={(title) => rename(t, title)} onArchive={() => setArchive(t, !t.archived)} />
              ))}
            </ol>
            <p className="chw-th-foot muted">Pins are kept on this device; names and archives in loop-engine.</p>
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
                    <h2>{active ? threadTitle(active) : agent.display_name}</h2>
                    <small className="muted">{active ? <>{agent.display_name} · {active.message_count} kept message{active.message_count === 1 ? '' : 's'}{active.archived ? ' · archived' : ''}</> : (agent.role || agent.handle)}</small>
                    {(active?.task_id || active?.run_id) && (
                      <span className="ch-head-pills">
                        {awaiting && <span className="chw-pill p-approval">Needs approval</span>}
                        {active.task_id && <Link className="ch-pill task" href={`/work?task=${encodeURIComponent(active.task_id)}`}><ListChecks size={12} aria-hidden="true" />{active.task_id}</Link>}
                        {active.run_id && <Link className="ch-pill run" href={`/runs/${encodeURIComponent(active.run_id)}`}><Workflow size={12} aria-hidden="true" />{active.run_id}</Link>}
                      </span>
                    )}
                  </div>
                  <div className="chw-modes" role="group" aria-label="Agent and mode">
                    <span className={`ch-ready r-${ready?.state}`} title={ready?.detail}><span className="ch-rdot" aria-hidden="true" />{ready?.label}</span>
                    <label className="chw-sel"><span className="sr-only">Agent</span>
                      <select value={agent.agent_id} onChange={(e) => pick(e.target.value)} aria-label="Agent">
                        {agents.map((a) => <option key={a.agent_id} value={a.agent_id}>{a.display_name} · {readiness(a, view.models, view.providers).label}</option>)}
                      </select>
                    </label>
                    <label className="chw-sel"><span className="sr-only">Mode</span>
                      <select defaultValue="agent" aria-label="Mode">
                        <option value="agent">Workbench agent</option>
                        <option value="graph" disabled>Direct Graph Chat · not wired yet</option>
                      </select>
                    </label>
                  </div>
                  <div className="ch-head-acts">
                    <button type="button" className="btn sm chw-ctx-btn" aria-pressed={ctxOpen} onClick={() => setCtxOpen((o) => !o)} title={ctxOpen ? 'Hide the Context rail' : 'Show the Context rail'}><PanelRight size={14} aria-hidden="true" />Context</button>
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
                      <h3>{active ? `${threadTitle(active)}: no messages yet` : `Start a conversation with ${agent.display_name}`}</h3>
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
                              : t.role === 'assistant' ? <div className="ch-bubble md"><RichMessage text={t.content} /></div>
                              : <div className="ch-bubble">{t.content}</div>}
                            {t.result && <p className="ch-receipt"><code>{receipt(t.result)}</code>{t.result.reply_truncated && <span> · reply cut at 32,000 characters</span>}</p>}
                            {!t.result && t.kept && t.role === 'assistant' && <p className="ch-receipt"><code>{keptReceipt(t.kept)}</code></p>}
                            {t.role === 'assistant' && <ProvenancePill turn={t} />}
                            {t.role === 'assistant' && t.status === 'ok' && <TurnCards cards={turnCards(turnMeta(t), { run_id: active?.run_id ?? null, awaiting })} />}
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
                          <div className="ch-msg-b"><div className="ch-bubble"><span className="ch-dots" aria-label="Waiting for the reply"><i /><i /><i /></span> {agent.display_name} is typing on {model}…</div></div>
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
                <form className="ch-composer" onSubmit={(e) => { e.preventDefault(); submit() }}>
                  <SlashChips onPrompt={(c) => runSlash(c)} disabled={!view.canWrite || !model || Boolean(active?.archived)} asks={asks} />
                  <div className="ch-comp-row">
                    <label className="ch-model"><span>Model</span>
                      <select value={model ?? ''} disabled={choices.length < 2 || busy} onChange={(e) => setPicked((p) => ({ ...p, [agent.agent_id]: e.target.value }))}>
                        {choices.length === 0 && <option value="">No model</option>}
                        {choices.map((m, i) => <option key={m} value={m}>{m}{i === 0 ? ' (primary)' : ' (fallback)'}</option>)}
                      </select>
                    </label>
                    <span className="ch-hint">Enter sends · Shift+Enter for a new line · / for commands</span>
                  </div>
                  <div className="ch-comp-in">
                    <textarea ref={box} rows={2} value={draft} maxLength={32000} aria-label={`Message ${agent.display_name}`} placeholder={canSend || busy ? `Message ${agent.display_name}…` : view.canWrite ? 'Set a model in Studio to chat' : READ_ONLY}
                      disabled={!view.canWrite || !model || active?.archived} onChange={(e) => setDraft(e.target.value)} enterKeyHint="send"
                      onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
                    <button type="submit" className="btn primary" disabled={!canSend || !draft.trim() || active?.archived} title={view.canWrite ? undefined : READ_ONLY}><Send size={15} aria-hidden="true" />{busy ? 'Sending…' : 'Send'}</button>
                  </div>
                </form>
              </>
            )}
        </section>
      </div>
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
