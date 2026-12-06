'use client'
// /connect's Run Action drawer (spec 0046), on every GitHub (git_forge) and Obsidian card: choose one of the actions
// loop-engine's connector_exec.py runs, fill its parameters and run it with the connector's key, which loop-engine reads
// at the call and never answers. The answer is shown as cards (pull requests, issues, notes, search hits), the text of a
// file or note, or the repository's facts, with its raw JSON a click away; every run is on loop-engine's change trail.
import { useEffect, useRef, useState } from 'react'
import { Braces, Play, X, Zap } from 'lucide-react'
import { CONNECTOR_KIND_LABELS, type WbConnector } from '@/lib/workbench-catalog'
import { connectorPath, send, sentence } from './workbench-api'

type Field = 'owner' | 'repo' | 'state' | 'limit' | 'path' | 'ref' | 'query'
interface ActionInfo { id: string; label: string; fields: Field[] }
/** The read actions a kind runs (loop-engine's CATALOG); its writes are never run and not offered here. */
export const RUN_ACTIONS: Record<string, ActionInfo[]> = {
  git_forge: [
    { id: 'list_prs', label: 'List pull requests', fields: ['owner', 'repo', 'state', 'limit'] },
    { id: 'list_issues', label: 'List issues', fields: ['owner', 'repo', 'state', 'limit'] },
    { id: 'repo_info', label: 'Repository info', fields: ['owner', 'repo'] },
    { id: 'read_file', label: 'Read a file', fields: ['owner', 'repo', 'path', 'ref'] },
  ],
  obsidian: [
    { id: 'search_notes', label: 'Search notes', fields: ['query', 'limit'] },
    { id: 'read_note', label: 'Read a note', fields: ['path'] },
    { id: 'list_folder', label: 'List a folder', fields: ['path'] },
  ],
}
export const canRun = (c: WbConnector) => c.kind in RUN_ACTIONS

const PLACEHOLDER: Record<Field, string> = { owner: 'octo-org', repo: 'hello-world', state: '', limit: '10', path: 'docs/README.md', ref: 'main (optional)', query: 'release plan' }
const LABEL: Record<Field, string> = { owner: 'Owner', repo: 'Repository', state: 'State', limit: 'Limit (1 to 20)', path: 'Path', ref: 'Ref', query: 'Query' }

export interface RunResult {
  connector_id: string; kind: string; action: string; status: string; http_status: number | null; latency_ms: number | null
  reason: string | null; data: Record<string, unknown> | null; truncated: boolean
}

/** The params body for an action from the form's values: empty optional fields left out, limit a number. */
export function runParams(fields: Field[], values: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const v = (values[f] ?? '').trim()
    if (f === 'limit') { if (v) out.limit = Number(v); continue }
    if (!v && (f === 'ref' || f === 'state')) continue
    out[f] = v // a path may be '' (a vault's root); the server checks the rest
  }
  return out
}

export function ConnectorRunDrawer({ connector, onClose }: { connector: WbConnector; onClose: () => void }) {
  const actions = RUN_ACTIONS[connector.kind] ?? []
  const [action, setAction] = useState<ActionInfo>(actions[0])
  const [values, setValues] = useState<Record<string, string>>({ state: 'open', limit: '5' })
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [result, setResult] = useState<RunResult | null>(null)
  const [raw, setRaw] = useState(false)
  const first = useRef<HTMLSelectElement>(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  async function run() {
    setBusy(true); setErr(null)
    const r = await send<RunResult>('POST', `${connectorPath(connector.id)}/execute`, { action: action.id, params: runParams(action.fields, values) })
    setBusy(false)
    if (!r.ok) { setErr(sentence(r.error)); return }
    setResult(r.result)
  }
  const set = (f: Field, v: string) => { setValues((x) => ({ ...x, [f]: v })); setErr(null) }
  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <aside className="wb-slide" role="dialog" aria-modal="true" aria-labelledby="cn-run-title">
        <header className="wb-sh">
          <span className="icon-box"><Zap size={20} aria-hidden="true" /></span>
          <div><h2 id="cn-run-title">Run Action · {connector.name}</h2><small className="muted">{CONNECTOR_KIND_LABELS[connector.kind]} · {connector.id}; run by loop-engine with the connector&apos;s key, which never comes back</small></div>
          <button type="button" className="wb-ibtn" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </header>
        <form className="wb-sb cn-run" onSubmit={(e) => { e.preventDefault(); run() }}>
          <label className="wb-fld"><span>Action</span>
            <select ref={first} value={action.id} onChange={(e) => { setAction(actions.find((a) => a.id === e.target.value) ?? actions[0]); setResult(null); setErr(null) }}>
              {actions.map((a) => <option key={a.id} value={a.id}>{a.label} ({a.id})</option>)}
            </select>
          </label>
          <div className="wb-frow">
            {action.fields.map((f) => (
              <label key={f} className="wb-fld"><span>{LABEL[f]}</span>
                {f === 'state' ? (
                  <select value={values.state ?? 'open'} onChange={(e) => set('state', e.target.value)}>{['open', 'closed', 'all'].map((s) => <option key={s} value={s}>{s}</option>)}</select>
                ) : <input value={values[f] ?? ''} inputMode={f === 'limit' ? 'numeric' : undefined} maxLength={f === 'query' ? 200 : 512} onChange={(e) => set(f, e.target.value)}
                  placeholder={connector.kind === 'obsidian' && f === 'path' ? (action.id === 'list_folder' ? 'Projects/ (empty: the root)' : 'Projects/Hub Plan.md') : PLACEHOLDER[f]} spellCheck={false} autoCapitalize="none" />}
              </label>
            ))}
          </div>
          {err && <p className="wb-note error" role="alert">{err}</p>}
          <footer className="wb-sf">
            <span className="wb-hint">Read-only actions; a write waits for a person and is never run here.</span>
            <button type="button" className="btn sm" onClick={onClose}>Close</button>
            <button type="submit" className="btn primary sm" disabled={busy}><Play size={14} aria-hidden="true" />{busy ? 'Running…' : 'Run'}</button>
          </footer>
          {result && (
            <div className="cn-run-out" aria-live="polite">
              <div className="cn-run-meta">
                <span className={`wb-pill ps-${result.status === 'ok' ? 'connected' : result.status === 'auth_required' ? 'auth_required' : 'degraded'}`}><span className="wb-dot" aria-hidden="true" />{result.status.replace('_', ' ')}</span>
                <code>{result.connector_id}.{result.action}</code>
                {result.http_status !== null && <span>HTTP {result.http_status}</span>}
                {result.latency_ms !== null && <span>{result.latency_ms} ms</span>}
                {result.truncated && <span className="wb-tag warn">cut to its bound</span>}
                {result.reason && <span className="wb-tag">{result.reason}</span>}
                <button type="button" className="btn sm ghost" aria-pressed={raw} onClick={() => setRaw(!raw)}><Braces size={13} aria-hidden="true" />{raw ? 'Cards' : 'JSON'}</button>
              </div>
              {raw ? <pre aria-label="The answer as JSON">{JSON.stringify(result.data, null, 2)}</pre> : <ResultView result={result} />}
            </div>
          )}
        </form>
      </aside>
    </>
  )
}

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v))

function ResultView({ result }: { result: RunResult }) {
  const d = result.data
  if (!d) return <p className="wb-hint">No data: {result.status.replace('_', ' ')}{result.reason ? ` (${result.reason})` : ''}.</p>
  const items = Array.isArray(d.items) ? d.items as Record<string, unknown>[] : null
  if (items) {
    if (!items.length) return <p className="wb-hint">Nothing found.</p>
    return (
      <ul className="cn-run-cards" aria-label="Results">
        {items.map((i, n) => (
          <li key={n}>
            {result.action === 'search_notes' ? (
              <><b>{s(i.filename)}</b><small>{s(i.context)}</small><small>{s(i.matches)} match{i.matches === 1 ? '' : 'es'} · score {s(i.score)}</small></>
            ) : (
              <><b>#{s(i.number)} {s(i.title)}</b>
                <small>{[s(i.state), i.draft ? 'draft' : '', i.user ? `by ${s(i.user)}` : '', i.head_ref ? `${s(i.head_ref)} → ${s(i.base_ref)}` : '', Array.isArray(i.labels) && i.labels.length ? (i.labels as string[]).join(', ') : '', i.updated_at ? `updated ${s(i.updated_at).slice(0, 10)}` : ''].filter(Boolean).join(' · ')}</small></>
            )}
          </li>
        ))}
      </ul>
    )
  }
  if (Array.isArray(d.files)) {
    return <ul className="cn-run-cards" aria-label="Folder">{(d.files as string[]).map((f) => <li key={f}><b>{f}</b><small>{f.endsWith('/') ? 'folder' : 'note'}</small></li>)}</ul>
  }
  if (typeof d.text === 'string') {
    return <><p className="cn-run-meta"><code>{s(d.path)}</code>{d.size !== undefined && <span>{s(d.size)} bytes</span>}{d.bytes !== undefined && <span>{s(d.bytes)} bytes</span>}</p><pre aria-label="The text">{d.text}</pre></>
  }
  return (
    <dl className="wb-kv">
      {Object.entries(d).filter(([, v]) => v !== null && typeof v !== 'object').map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{s(v)}</dd></div>)}
    </dl>
  )
}
