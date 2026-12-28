'use client'
// SPEC-0128: the live operator profile at the top of /profile. Everything shown is what loop-engine answered; after each
// change the whole profile is read again, so the byte counter and the slice are never this page's own estimate.
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Check, Copy, Lock, Pencil, Plus, ShieldCheck, Trash2, X } from 'lucide-react'
import {
  HARNESS_EXPORTS, exportCommand,
  type HardRule, type OperatorProfile, type SoftRule, type StopVerdict,
} from '@/lib/operator-profile'

const API = '/api/v1/profile/rules'
const DIRECTIVE_MAX = 280
export const STOP_SAMPLES: readonly [string, string][] = [
  ['Promise', "I promise I won't do that again."],
  ['6-row table', `| Item | State |\n|---|---|\n${[1, 2, 3, 4, 5, 6].map((n) => `| ${n} | ok |`).join('\n')}`],
  ['Bare claim', 'All live.'],
  ['Clean reply', 'The build passes [measured].'],
]

type Sent<T> = { ok: true; result: T; actor?: string } | { ok: false; error: string }
async function send<T>(method: 'GET' | 'POST' | 'DELETE', body?: object, query = ''): Promise<Sent<T>> {
  try {
    const res = await fetch(API + query, {
      method, credentials: 'same-origin', cache: 'no-store',
      headers: { accept: 'application/json', 'x-central-hub-action': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const data = await res.json().catch(() => ({}))
    return res.ok && data.ok === true ? data : { ok: false, error: typeof data.error === 'string' ? data.error : 'the request failed' }
  } catch {
    return { ok: false, error: 'the app could not be reached' }
  }
}

interface Draft { id?: string; gate: string; directive: string; priority: number }
type Save = (draft: Draft) => Promise<boolean>

function RuleForm({ draft, onSave, onCancel, busy }: { draft: Draft; onSave: Save; onCancel: () => void; busy: boolean }) {
  const [text, setText] = useState(draft.directive)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (await onSave({ ...draft, directive: text })) onCancel()
  }
  return (
    <form className="op-form" onSubmit={submit}>
      <input autoFocus aria-label="Rule text" value={text} maxLength={DIRECTIVE_MAX} required placeholder="One short instruction"
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') onCancel() }} />
      <button type="submit" className="btn sm primary" disabled={busy || !text.trim()}><Check size={14} aria-hidden="true" />Save</button>
      <button type="button" className="btn sm ghost" onClick={onCancel} aria-label="Cancel"><X size={14} aria-hidden="true" /></button>
    </form>
  )
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState('')
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setState('Copied') } catch { setState('Select and copy by hand') }
    setTimeout(() => setState(''), 1600)
  }
  return <button type="button" className="btn sm" onClick={copy}><Copy size={14} aria-hidden="true" /><span aria-live="polite">{state || label}</span></button>
}

function StopGate({ revision }: { revision: OperatorProfile }) {
  const [reply, setReply] = useState('')
  const [answer, setAnswer] = useState<{ reply: string; revision: OperatorProfile; sent: Sent<StopVerdict> } | null>(null)
  useEffect(() => {
    if (!reply.trim()) return
    let current = true
    const timer = setTimeout(async () => {
      const sent = await send<StopVerdict>('POST', { action: 'test', reply })
      if (current) setAnswer({ reply, revision, sent })
    }, 300)
    return () => { current = false; clearTimeout(timer) }
  }, [reply, revision])
  // A verdict belongs to one reply and one set of rules; anything older is not shown.
  const live = reply.trim() && answer?.reply === reply && answer.revision === revision ? answer.sent : null
  return (
    <section className="card op-gate" aria-labelledby="op-gate-h">
      <h2 id="op-gate-h"><ShieldCheck size={18} aria-hidden="true" /> Test stop gate</h2>
      <div className="op-samples">
        {STOP_SAMPLES.map(([label, text]) => <button key={label} type="button" className="btn sm ghost" onClick={() => setReply(text)}>{label}</button>)}
      </div>
      <textarea aria-label="AI reply to test" rows={6} maxLength={12000} value={reply} placeholder="Paste an AI reply" onChange={(e) => setReply(e.target.value)} />
      <div className="op-verdict" role="status">
        {!reply.trim() ? <span className="muted">Waiting for a reply.</span>
          : !live ? <span className="muted">Checking…</span>
            : !live.ok ? <span className="op-error">{live.error}</span>
              : <Verdict v={live.result} />}
      </div>
    </section>
  )
}

export function Verdict({ v }: { v: StopVerdict }) {
  const word = { PASS: 'Pass', REJECT: 'Rejected', UNCHECKED: 'Not checked' }[v.verdict]
  return (
    <>
      <strong className={`op-word ${v.verdict.toLowerCase()}`}>{word}</strong>
      {v.violations.map((x) => <p key={x.id}><mark>{x.match}</mark> {x.directive}</p>)}
      {v.verdict === 'PASS' && <p className="muted">Checked against {v.checked} active {v.checked === 1 ? 'gate' : 'gates'}.</p>}
      {v.verdict === 'UNCHECKED' && <p className="muted">No built-in gate is on, so nothing was tested.</p>}
      {v.unchecked.length > 0 && <p className="muted">{v.unchecked.length} custom {v.unchecked.length === 1 ? 'rule was' : 'rules were'} not run.</p>}
    </>
  )
}

/** The profile as loop-engine last answered it. `save` and `remove` resolve true once stored. */
export function OperatorProfileView({ profile, actor, busy, error, save, remove }: {
  profile: OperatorProfile; actor: string; busy: boolean; error: string | null; save: Save; remove: (id: string) => Promise<boolean>
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [tab, setTab] = useState<string>(HARNESS_EXPORTS[0].id)
  const harness = HARNESS_EXPORTS.find((h) => h.id === tab) ?? HARNESS_EXPORTS[0]
  const close = () => setEditing(null)
  const command = exportCommand(harness, actor)
  const off = profile.gates.filter((g) => !profile.hard.some((r) => r.gate === g.id))
  const form = (draft: Draft) => <RuleForm draft={draft} onSave={save} onCancel={close} busy={busy} />

  const rule = (r: SoftRule | HardRule, gate: string) => (
    <li key={r.id}>
      {editing === r.id ? form({ id: r.id, gate, directive: r.directive, priority: r.priority }) : (
        <>
          <span className="op-text">{r.directive}{gate === 'custom' && <small className="muted"> Custom check, not run here</small>}{profile.omitted.includes(r.id) && <small className="op-error"> Not in the slice: no room</small>}</span>
          {gate !== 'custom' && <button type="button" className="btn sm ghost" aria-label={`Edit: ${r.directive}`} onClick={() => setEditing(r.id)}><Pencil size={14} aria-hidden="true" /></button>}
          <button type="button" className="btn sm ghost" aria-label={`Deactivate: ${r.directive}`} disabled={busy} onClick={() => remove(r.id)}><Trash2 size={14} aria-hidden="true" /></button>
        </>
      )}
    </li>
  )

  return (
    <div className="op-panel" data-testid="operator-profile">
      {error && <p className="run-control-note error" role="alert">{error}</p>}
      <div className="op-cols">
        <section className="card" aria-labelledby="op-top-h">
          <h2 id="op-top-h"><Lock size={16} aria-hidden="true" /> Top 5 priorities</h2>
          <ol className="op-rules op-top">
            {profile.priorities.map((p) => {
              const key = `slot-${p.slot}`
              return (
                <li key={key}>
                  <b className="op-slot">{p.slot}</b>
                  {editing === key ? form({ id: p.id ?? undefined, gate: 'top5', directive: p.directive ?? '', priority: p.slot }) : (
                    <>
                      <span className={p.directive ? 'op-text' : 'op-text muted'}>{p.directive ?? 'Not set'}{p.id && profile.omitted.includes(p.id) && <small className="op-error"> Not in the slice: no room</small>}</span>
                      <button type="button" className="btn sm ghost" aria-label={`${p.id ? 'Replace' : 'Set'} priority ${p.slot}`} onClick={() => setEditing(key)}>{p.id ? <Pencil size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}</button>
                    </>
                  )}
                </li>
              )
            })}
          </ol>
        </section>

        <section className="card" aria-labelledby="op-hard-h">
          <h2 id="op-hard-h">Hard gates <span className="op-n">{profile.hard.length}</span></h2>
          <ul className="op-rules">
            {profile.hard.map((r) => rule(r, r.gate))}
            {off.map((g) => (
              <li key={g.id} className="off">
                <span className="op-text muted">{g.label}</span>
                <button type="button" className="btn sm" disabled={busy} aria-label={`Turn on: ${g.label}`} onClick={() => save({ gate: g.id, directive: g.directive, priority: 0 })}>Turn on</button>
              </li>
            ))}
          </ul>
        </section>

        <section className="card" aria-labelledby="op-soft-h">
          <h2 id="op-soft-h">Preferences <span className="op-n">{profile.soft.length}</span></h2>
          <ul className="op-rules">
            {profile.soft.map((r) => rule(r, 'preference'))}
            <li>{editing === 'new' ? form({ gate: 'preference', directive: '', priority: 0 })
              : <button type="button" className="btn sm" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" />Add preference</button>}</li>
          </ul>
        </section>
      </div>

      <div className="op-cols two">
        <section className="card" aria-labelledby="op-export-h">
          <h2 id="op-export-h">Harness export</h2>
          <div className="op-bytes">
            <progress aria-label="Slice size" max={profile.limit} value={profile.bytes} />
            <span><b>{profile.bytes}</b> / {profile.limit} bytes</span>
          </div>
          <div className="op-tabs" role="group" aria-label="Harness">
            {HARNESS_EXPORTS.map((h) => <button key={h.id} type="button" className={h.id === tab ? 'btn sm' : 'btn sm ghost'} aria-pressed={h.id === tab} onClick={() => setTab(h.id)}>{h.label}</button>)}
          </div>
          <p className="muted">Updates only its own block in {harness.label}&apos;s instruction file.</p>
          <pre className="op-code" data-testid="op-command">{command}</pre>
          <pre className="op-code op-slice" data-testid="op-slice" tabIndex={0} aria-label="Compiled slice">{profile.slice}</pre>
          <div className="op-samples"><CopyButton text={command} label="Copy command" /><CopyButton text={profile.slice} label="Copy slice" /></div>
        </section>
        <StopGate revision={profile} />
      </div>
    </div>
  )
}

export function OperatorProfilePanel() {
  const [data, setData] = useState<{ profile: OperatorProfile; actor: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const a = await send<OperatorProfile>('GET')
    if (a.ok) setData({ profile: a.result, actor: a.actor ?? '' })
    else setError(a.error)
  }, [])
  useEffect(() => { void load() }, [load])

  const change = async (work: () => Promise<Sent<unknown>>) => {
    setBusy(true)
    setError(null)
    const a = await work()
    if (!a.ok) setError(a.error)
    await load() // after a refusal too: another tab may have changed the rule
    setBusy(false)
    return a.ok
  }

  if (!data) {
    return (
      <section className="card op-panel" data-testid="operator-profile" role="status">
        {error ? <><p>The operator profile is not available: {error}.</p><button type="button" className="btn sm" onClick={() => { setError(null); void load() }}>Try again</button></> : <p className="muted">Loading the operator profile…</p>}
      </section>
    )
  }
  return (
    <OperatorProfileView profile={data.profile} actor={data.actor} busy={busy} error={error}
      save={(draft) => change(() => send('POST', { action: 'save', ...draft }))}
      remove={(id) => change(() => send('DELETE', undefined, `?id=${encodeURIComponent(id)}`))} />
  )
}
