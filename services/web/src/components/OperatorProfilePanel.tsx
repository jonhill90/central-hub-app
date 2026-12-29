'use client'
// SPEC-0128/0135: the live operator profile on /profile. Everything shown is what loop-engine answered; after each
// change the whole profile is read again, so the byte counter and the slice are never this page's own estimate.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, Lock, Pencil, Plus, ShieldCheck, Trash2, X } from 'lucide-react'
import {
  HARNESS_EXPORTS, exportCommand,
  type HardRule, type OperatorProfile, type SoftRule, type StopVerdict,
} from '@/lib/operator-profile'
import { parsePlainRules, type Sent } from '@/lib/calibration'

const API = '/api/v1/profile/rules'
const DIRECTIVE_MAX = 280
export const STOP_SAMPLES: readonly [string, string][] = [
  ['Promise', "I promise I won't do that again."],
  ['6-row table', `| Item | State |\n|---|---|\n${[1, 2, 3, 4, 5, 6].map((n) => `| ${n} | ok |`).join('\n')}`],
  ['Bare claim', 'All live.'],
  ['Clean reply', 'The build passes [measured].'],
]

export async function send<T>(method: 'GET' | 'POST' | 'DELETE', body?: object, query = ''): Promise<Sent<T>> {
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

export function StopGate({ revision }: { revision: OperatorProfile | null }) {
  const [reply, setReply] = useState('')
  const [answer, setAnswer] = useState<{ reply: string; revision: OperatorProfile | null; sent: Sent<StopVerdict> } | null>(null)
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
      <h2 id="op-gate-h"><ShieldCheck size={18} aria-hidden="true" /> Stop-gate verifier</h2>
      <p className="muted">Paste any agent reply to check it against your saved hard boundaries.</p>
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

function SyncCommands({ actor }: { actor: string }) {
  const [picked, setPicked] = useState<string>(HARNESS_EXPORTS[0].id)
  const [note, setNote] = useState('')
  const harness = HARNESS_EXPORTS.find((h) => h.id === picked) ?? HARNESS_EXPORTS[0]
  const copy = async (h: (typeof HARNESS_EXPORTS)[number]) => {
    setPicked(h.id)
    try { await navigator.clipboard.writeText(exportCommand(h, actor)); setNote(`Copied the ${h.label} command.`) } catch { setNote('This browser would not copy. Select the command below.') }
  }
  return (
    <>
      <p className="muted">Click a harness to copy its sync command. It updates only its own block in that harness&apos;s instruction file.</p>
      <div className="op-tabs" role="group" aria-label="Copy sync command for">
        {HARNESS_EXPORTS.map((h) => <button key={h.id} type="button" className={h.id === picked ? 'btn sm on' : 'btn sm'} aria-pressed={h.id === picked} onClick={() => copy(h)}>{h.label}</button>)}
      </div>
      <pre className="op-code" data-testid="op-command">{exportCommand(harness, actor)}</pre>
      <p className="muted small" role="status">{note}</p>
    </>
  )
}

/** Where a saved rule takes effect, and how strongly. */
function AppliesWhere({ profile, onCompare }: { profile: OperatorProfile; onCompare?: () => void }) {
  const gates = profile.hard.filter((r) => r.gate !== 'custom').length
  return (
    <section className="card ap-card" aria-labelledby="ap-h" data-testid="rules-apply">
      <div className="ap-head">
        <h2 id="ap-h">Where your saved rules apply</h2>
        {onCompare && <button type="button" className="btn sm primary" onClick={onCompare}>Test in Live Compare →</button>}
      </div>
      <ul className="ap-list">
        <li>
          <strong>/chat</strong>
          <span>Auto-injected into the system prompt on every turn.</span>
          <a className="btn sm" href="/chat">Open /chat</a>
        </li>
        <li>
          <strong>Stop-Gate</strong>
          <span>{gates} built-in {gates === 1 ? 'gate checks' : 'gates check'} replies by pattern, in /chat and Live Compare. A reject is flagged, not blocked.</span>
          <span className="cq-badge enforced">Code-checked</span>
        </li>
        <li>
          <strong>CLI harnesses</strong>
          <span>{HARNESS_EXPORTS.map((h) => h.label).join(', ')}: updated when you run that harness&apos;s sync command below.</span>
          <CopyButton text={profile.slice} label="Copy rules text" />
        </li>
      </ul>
    </section>
  )
}

function BulkPlainRules({ existing, busy, onSaveMany }: {
  existing: readonly SoftRule[]
  busy: boolean
  onSaveMany: (lines: string[]) => Promise<{ added: number; skipped: number; failed: number }>
}) {
  const [raw, setRaw] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const rawRef = useRef(raw)
  rawRef.current = raw
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const parsed = parsePlainRules(raw, DIRECTIVE_MAX)
  const locked = busy || submitting
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (locked) return
    if (parsed.tooLong.length > 0) {
      setNote({ kind: 'error', text: `${parsed.tooLong.length} line(s) exceed ${DIRECTIVE_MAX} characters. Shorten before saving.` })
      return
    }
    if (parsed.valid.length === 0) return
    const existingSet = new Set(existing.map((r) => r.directive.trim().toLowerCase()))
    const toAdd = parsed.valid.filter((line) => !existingSet.has(line.toLowerCase()))
    const already = parsed.valid.length - toAdd.length
    if (toAdd.length === 0) {
      setNote({ kind: 'ok', text: `All ${already} rule(s) are already saved.` })
      return
    }
    const submittedRaw = raw
    setSubmitting(true)
    try {
      const res = await onSaveMany(toAdd)
      if (res.failed === 0) {
        if (rawRef.current === submittedRaw) setRaw('')
        setNote({ kind: 'ok', text: `Saved ${res.added} rule(s)${already ? `, ${already} already saved` : ''}.` })
      } else {
        setNote({ kind: 'error', text: `Saved ${res.added}, failed ${res.failed}. Check the 2 KiB budget or error above.` })
      }
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <form className="op-bulk" onSubmit={submit} data-testid="plain-rules-editor">
      <label htmlFor="op-bulk-input" className="op-bulk-label">Write rules in plain English (one per line)</label>
      <textarea
        id="op-bulk-input"
        aria-label="Plain-English rules, one per line"
        rows={3}
        value={raw}
        disabled={locked}
        onChange={(e) => { setRaw(e.target.value); setNote(null) }}
        placeholder={'- Lead with a crisp table or diagram before prose\n- Never mark a user-facing ask DONE until I verify it live'}
      />
      <div className="op-bulk-actions">
        <button type="submit" className="btn sm primary" disabled={locked || parsed.valid.length === 0 || parsed.tooLong.length > 0}>
          <Plus size={14} aria-hidden="true" />Add {parsed.valid.length > 0 ? `${parsed.valid.length} ` : ''}{parsed.valid.length === 1 ? 'rule' : 'rules'}
        </button>
        {parsed.tooLong.length > 0 && <span className="op-error small">{parsed.tooLong.length} line(s) over {DIRECTIVE_MAX} chars</span>}
        {note && <span className={`run-control-note ${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</span>}
      </div>
    </form>
  )
}

/** The profile as loop-engine last answered it. `save` and `remove` resolve true once stored. */
export function OperatorProfileView({ profile, actor, busy, error, save, remove, onCompare }: {
  profile: OperatorProfile; actor: string; busy: boolean; error: string | null
  save: Save; remove: (id: string) => Promise<boolean>; onCompare?: () => void
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const close = () => setEditing(null)
  const off = profile.gates.filter((g) => !profile.hard.some((r) => r.gate === g.id))
  const form = (draft: Draft) => <RuleForm draft={draft} onSave={save} onCancel={close} busy={busy} />

  const saveMany = async (lines: string[]) => {
    let added = 0
    let failed = 0
    for (const directive of lines) {
      const ok = await save({ gate: 'preference', directive, priority: 0 })
      if (ok) added++
      else failed++
    }
    return { added, skipped: 0, failed }
  }

  const rule = (r: SoftRule | HardRule, gate: string) => {
    const hard = gate !== 'preference'
    const applies = gate === 'custom' ? 'Custom check, not run here' : hard ? 'Every reply, checked by the stop gate' : 'Every reply'
    return (
      <li key={r.id} className="rc">
        {editing === r.id ? form({ id: r.id, gate, directive: r.directive, priority: r.priority }) : (
          <>
            <p className="op-text">{r.directive}</p>
            <p className="rc-meta">
              <span className={hard ? 'rc-badge hard' : 'rc-badge'}>{hard ? 'Hard boundary' : 'Saved rule'}</span>
              <span className="muted">Applies to: {applies}</span>
              {profile.omitted.includes(r.id) && <span className="op-error">Not in the slice: no room</span>}
            </p>
            <span className="rc-actions">
              {gate !== 'custom' && <button type="button" className="btn sm ghost" aria-label={`Edit: ${r.directive}`} onClick={() => setEditing(r.id)}><Pencil size={14} aria-hidden="true" />Edit</button>}
              <button type="button" className="btn sm ghost" aria-label={`Deactivate: ${r.directive}`} disabled={busy} onClick={() => remove(r.id)}><Trash2 size={14} aria-hidden="true" />Delete</button>
            </span>
          </>
        )}
      </li>
    )
  }

  return (
    <div className="op-panel" data-testid="operator-profile">
      {error && <p className="run-control-note error" role="alert">{error}</p>}
      <AppliesWhere profile={profile} onCompare={onCompare} />
      <div className="op-cols two">
        <section className="card" aria-labelledby="op-soft-h">
          <h2 id="op-soft-h">Preferences <span className="op-n">{profile.soft.length}</span></h2>
          <BulkPlainRules existing={profile.soft} busy={busy} onSaveMany={saveMany} />
          <ul className="op-rules">
            {profile.soft.map((r) => rule(r, 'preference'))}
            <li>{editing === 'new' ? form({ gate: 'preference', directive: '', priority: 0 })
              : <button type="button" className="btn sm" onClick={() => setEditing('new')}><Plus size={14} aria-hidden="true" />Add single preference</button>}</li>
          </ul>
        </section>

        <section className="card" aria-labelledby="op-hard-h">
          <h2 id="op-hard-h"><Lock size={16} aria-hidden="true" /> Hard boundaries <span className="op-n">{profile.hard.length}</span></h2>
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
      </div>

      <div className="op-cols two">
        <section className="card" aria-labelledby="op-top-h">
          <h2 id="op-top-h">Top 5 priorities</h2>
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

        <section className="card" aria-labelledby="op-export-h">
          <h2 id="op-export-h">Harness sync</h2>
          <div className="op-bytes">
            <progress aria-label="Slice size" max={profile.limit} value={profile.bytes} />
            <span><b>{profile.bytes}</b> / {profile.limit} bytes</span>
          </div>
          <SyncCommands actor={actor} />
          <pre className="op-code op-slice" data-testid="op-slice" tabIndex={0} aria-label="Compiled slice">{profile.slice}</pre>
        </section>
      </div>
    </div>
  )
}

/** The saved rules, read once and again after every change. */
export function useOperatorProfile() {
  const [data, setData] = useState<{ profile: OperatorProfile; actor: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const a = await send<OperatorProfile>('GET')
    if (a.ok) setData({ profile: a.result, actor: a.actor ?? '' })
    else setError(a.error)
  }, [])
  const reload = useCallback(async () => { setError(null); await load() }, [load])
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

  return {
    data, error, busy, reload,
    save: (draft: Draft) => change(() => send('POST', { action: 'save', ...draft })),
    remove: (id: string) => change(() => send('DELETE', undefined, `?id=${encodeURIComponent(id)}`)),
  }
}

export function OperatorProfilePanel({ state, onCompare }: { state: ReturnType<typeof useOperatorProfile>; onCompare?: () => void }) {
  const { data, error, busy, save, remove } = state
  if (!data) {
    return (
      <section className="card op-panel" data-testid="operator-profile" role="status">
        <p className="muted">{error ? 'Your saved rules cannot be shown until the profile is available.' : 'Loading the operator profile…'}</p>
      </section>
    )
  }
  return <OperatorProfileView profile={data.profile} actor={data.actor} busy={busy} error={error} save={save} remove={remove} onCompare={onCompare} />
}
