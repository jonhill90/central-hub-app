'use client'
// /chat, the chat workspace (spec 0038): the workbench's agents on the left, each with whether it can chat now (its
// model, that model's provider and the provider's key status), and the selected agent's conversation on the right.
// Each turn is one POST to /api/v1/workbench/chat: loop-engine's policy gate first, then the provider, then the usage
// ledger. A refusal is shown as loop-engine gave it (the ceiling reached, the key not mounted, the provider's error),
// never as a reply. Only an admin with loop control on may send; the conversation lives in this page only.
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Bot, Box, Eraser, KeyRound, MessageSquare, Search, Send, ShieldCheck, Sparkles, Wrench } from 'lucide-react'
import {
  CHAT_STARTERS, ceiling, chatHistory, chatModels, money, monogram, num, readiness, receipt,
  type ChatMessage, type WbAgent, type WbChatError, type WbChatResult, type WbUsage, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { sendChat, sentence } from './workbench-api'

interface Turn extends ChatMessage { result?: WbChatResult }

const READ_ONLY = 'Read-only: sending needs loop control on and an admin (lab-admins)'
/** A sentence with a capital and one full stop at its end. */
const said = (s: string) => { const t = sentence(s.trim()); return /[.!?…]$/.test(t) ? t : `${t}.` }
const SECRET_CODES = ['secret_not_mounted', 'secret_ref_missing', 'secret_ref_disallowed', 'secret_invalid']

export function ChatWorkspaceClient({ view, initialAgent }: { view: WorkbenchView; initialAgent?: string }) {
  const live = view.state === 'on' && view.agents !== null
  const agents = view.agents ?? []
  const [selected, setSelected] = useState<string | null>(() => (agents.find((a) => a.agent_id === initialAgent) ?? agents[0])?.agent_id ?? null)
  const [q, setQ] = useState('')
  const [threads, setThreads] = useState<Record<string, Turn[]>>({})
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<WbChatError | null>(null)
  const [spent, setSpent] = useState({ turns: 0, tokens: 0, cost: 0, priced: 0, recorded: 0, recordedCost: 0, recordedPriced: 0 })
  const stream = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  const agent = agents.find((a) => a.agent_id === selected) ?? null
  const thread = (agent && threads[agent.agent_id]) || []
  const choices = agent ? chatModels(agent) : []
  const model = agent ? (picked[agent.agent_id] && choices.includes(picked[agent.agent_id]) ? picked[agent.agent_id] : choices[0] ?? null) : null
  const ready = agent ? readiness(agent, view.models, view.providers, model) : null
  const canSend = view.canWrite && live && agent !== null && model !== null && !busy
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const shown = agents.filter((a) => words.every((w) => `${a.display_name} ${a.handle} ${a.agent_id} ${a.role} ${a.primary_model ?? ''}`.toLowerCase().includes(w)))

  useEffect(() => { stream.current?.scrollTo({ top: stream.current.scrollHeight }) }, [thread.length, busy, selected])

  function pick(id: string) {
    setSelected(id); setErr(null)
    const u = new URL(window.location.href)
    u.searchParams.set('agent', id)
    window.history.replaceState(null, '', u.pathname + u.search)
  }

  async function send(text: string) {
    const content = text.trim()
    if (!agent || !model || !canSend || !content) return
    const id = agent.agent_id
    const messages = chatHistory(thread.map(({ role, content: c }) => ({ role, content: c })), content)
    setThreads((t) => ({ ...t, [id]: [...(t[id] ?? []), { role: 'user', content }] }))
    setDraft(''); setBusy(true); setErr(null)
    const r = await sendChat({ agent_id: id, messages, model_id: model })
    setBusy(false)
    if (r.ok) {
      const res = r.result
      setThreads((t) => ({ ...t, [id]: [...(t[id] ?? []), { role: 'assistant', content: res.reply, result: res }] }))
      const cost = res.cost_usd === null ? 0 : Number(res.cost_usd)
      const priced = res.cost_usd === null ? 0 : 1
      // A turn the ledger recorded is part of today's numbers, which were read when the page loaded.
      const kept = res.usage_recorded ? 1 : 0
      setSpent((s) => ({ turns: s.turns + 1, tokens: s.tokens + (res.tokens_in ?? 0) + (res.tokens_out ?? 0), cost: s.cost + cost, priced: s.priced + priced,
        recorded: s.recorded + kept, recordedCost: s.recordedCost + cost * kept, recordedPriced: s.recordedPriced + priced * kept }))
    } else {
      // The message was not answered: take it back out of the conversation and give it back to the composer.
      setThreads((t) => ({ ...t, [id]: (t[id] ?? []).slice(0, -1) }))
      setDraft(content); setErr(r.error)
      box.current?.focus()
    }
  }

  return (
    <div className="ch-ws">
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
                <span className={`wb-mono st-${a.status}`} aria-hidden="true">{monogram(a.display_name)}</span>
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

      <section className="ch-main" aria-label="Conversation">
        {live && agents.length > 0 && (
          <label className="ch-picker"><span>Agent</span>
            <select value={selected ?? ''} onChange={(e) => pick(e.target.value)}>
              {agents.map((a) => <option key={a.agent_id} value={a.agent_id}>{a.display_name} · {readiness(a, view.models, view.providers).label}</option>)}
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
                <span className={`wb-mono lg st-${agent.status}`} aria-hidden="true">{monogram(agent.display_name)}</span>
                <div className="ch-head-t">
                  <h2>{agent.display_name}</h2>
                  <small className="muted">{agent.role || agent.handle}</small>
                </div>
                <div className="ch-head-acts">
                  <Link className="btn sm" href={`/agents?agent=${encodeURIComponent(agent.agent_id)}`}>Edit in Studio</Link>
                  <button type="button" className="btn sm" disabled={thread.length === 0 || busy} onClick={() => { setThreads((t) => ({ ...t, [agent.agent_id]: [] })); setErr(null) }}><Eraser size={15} aria-hidden="true" />Clear</button>
                </div>
              </header>
              <ul className="ch-facts" aria-label="Agent summary">
                <li className="ch-badge"><span className={`ch-ready r-${ready?.state}`}><span className="ch-rdot" aria-hidden="true" />{ready?.label}</span><code>{model ?? 'no model'}</code></li>
                <li><Sparkles size={13} aria-hidden="true" />{agent.skills.length} skill{agent.skills.length === 1 ? '' : 's'}</li>
                <li><Wrench size={13} aria-hidden="true" />{agent.tools.length} tools &amp; MCP</li>
                <li><Box size={13} aria-hidden="true" />{agent.box_runtime} on {agent.box_target}</li>
                <li><ShieldCheck size={13} aria-hidden="true" />{ceiling(agent)}</li>
              </ul>
              {view.canWrite ? null : <p className="wb-note info ch-note">{READ_ONLY}.</p>}
              <SetupNotice agent={agent} ready={ready} />
              <div className="ch-stream" ref={stream} aria-live="polite">
                {thread.length === 0 && !busy ? (
                  <div className="ch-empty">
                    <span className="icon-box"><MessageSquare size={20} aria-hidden="true" /></span>
                    <h3>Start a conversation with {agent.display_name}</h3>
                    <p className="muted">{model ? <>On <code>{model}</code>, within {ceiling(agent)}.</> : 'This agent has no model yet.'}</p>
                    <div className="ch-starters">
                      {CHAT_STARTERS.map((s) => <button key={s} type="button" className="ch-starter" disabled={!canSend} title={view.canWrite ? undefined : READ_ONLY} onClick={() => send(s)}>{s}</button>)}
                    </div>
                  </div>
                ) : (
                  <ol className="ch-msgs">
                    {thread.map((t, i) => (
                      <li key={i} className={`ch-msg ${t.role === 'user' ? 'u' : 'a'}`}>
                        {t.role === 'assistant' && <span className={`wb-mono sm st-${agent.status}`} aria-hidden="true">{monogram(agent.display_name)}</span>}
                        <div className="ch-msg-b">
                          <div className="ch-bubble">{t.content}</div>
                          {t.result && <p className="ch-receipt"><code>{receipt(t.result)}</code>{t.result.reply_truncated && <span> · reply cut at 32,000 characters</span>}</p>}
                        </div>
                      </li>
                    ))}
                    {busy && (
                      <li className="ch-msg a pending">
                        <span className={`wb-mono sm st-${agent.status}`} aria-hidden="true">{monogram(agent.display_name)}</span>
                        <div className="ch-msg-b"><div className="ch-bubble"><span className="ch-dots" aria-label="Waiting for the reply"><i /><i /><i /></span> Asking {model}…</div></div>
                      </li>
                    )}
                  </ol>
                )}
              </div>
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
                    disabled={!view.canWrite || !model} onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft) } }} />
                  <button type="submit" className="btn primary" disabled={!canSend || !draft.trim()} title={view.canWrite ? undefined : READ_ONLY}><Send size={15} aria-hidden="true" />{busy ? 'Sending…' : 'Send'}</button>
                </div>
              </form>
            </>
          )}
      </section>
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
