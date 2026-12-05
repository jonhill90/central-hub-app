'use client'
// /connect, C1 Connect & Guardrails (spec 0036): every saved model provider and a slot for each common one not yet
// saved, then four tabs (?tab=models|connectors|skills|policies). Read on the server through /api/v1/workbench/*, changed
// through it by an admin with loop control on; anyone else sees it read-only. A provider names where its key is kept
// (secret_ref) and may show a masked hint; a key is never typed here, sent or shown.
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Activity, Cpu, KeyRound, Plug, Plus, RefreshCw, Search, ShieldCheck, Sparkles, Trash2, Wrench, X } from 'lucide-react'
import {
  CONNECTORS, CONNECT_TABS, COST_RE, HUB_MCP_TOOL_COUNT, KIND_LABELS, PROVIDER_KIND_CHOICES, SECRET_STATUS_LABELS, SKILLS, SKILL_CATEGORIES, STATUS_LABELS, TOOLS,
  costText, ctx, filterModels, filterSkills, looksLikeKey, money, monogram, num, priceText, unsavedSlots,
  type ConnectTab, type ProviderKind, type ProviderSlot, type WbAgent, type WbModel, type WbProvider, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { modelPath, providerPath, send, sentence } from './workbench-api'

const READ_ONLY = 'Read-only: changes need loop control on and an admin (lab-admins)'
const TAB_ICONS: Record<ConnectTab, typeof Cpu> = { models: Cpu, connectors: Plug, skills: Sparkles, policies: ShieldCheck }

type Feedback = { kind: 'ok' | 'error'; text: string } | null
interface ProviderForm { mode: 'create' | 'edit'; provider_id: string; display_name: string; kind: ProviderKind; base_url: string; secret_ref: string; key_hint: string }

const formFor = (p: WbProvider | ProviderSlot, mode: ProviderForm['mode']): ProviderForm => ({
  mode, provider_id: p.provider_id, display_name: p.display_name, kind: p.kind, base_url: p.base_url,
  secret_ref: p.secret_ref ?? '', key_hint: 'key_hint' in p ? p.key_hint ?? '' : '',
})
const BLANK: ProviderForm = { mode: 'create', provider_id: '', display_name: '', kind: 'openai_compatible', base_url: 'https://', secret_ref: 'openbao:c1/providers/', key_hint: '' }

/** The status as a pill: connected, auth required (spec 0040: it answered 401 or 403 to a probe that sends no key),
 *  not connected, degraded or unknown, each its own look. */
function ProviderStatusPill({ status }: { status: WbProvider['status'] | 'unsaved' }) {
  const title = status === 'auth_required' ? 'The provider answered and asks for a key; the probe never sends one, so this is not "connected".' : undefined
  return <span className={`wb-pill ps-${status}`} title={title}><span className="wb-dot" aria-hidden="true" />{status === 'unsaved' ? 'not saved' : STATUS_LABELS[status]}</span>
}

export function ConnectClient({ view, initialTab, initialModal }: { view: WorkbenchView; initialTab: ConnectTab; initialModal?: boolean }) {
  const live = view.state === 'on'
  const [providers, setProviders] = useState<WbProvider[]>(view.providers ?? [])
  const [models, setModels] = useState<WbModel[]>(view.models ?? [])
  const [tab, setTabState] = useState<ConnectTab>(initialTab)
  const [form, setForm] = useState<ProviderForm | null>(initialModal && view.canWrite ? BLANK : null)
  const [fb, setFb] = useState<Feedback>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const canWrite = view.canWrite
  const setTab = (t: ConnectTab) => {
    setTabState(t)
    const u = new URL(window.location.href)
    u.searchParams.set('tab', t)
    window.history.replaceState(null, '', u.pathname + u.search)
  }

  async function test(id: string) {
    setBusy(`test:${id}`); setFb(null)
    const r = await send<{ status: WbProvider['status']; latency_ms: number | null; reason: string | null; checked_at: string }>('POST', `${providerPath(id)}/test`, {})
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setProviders((ps) => ps.map((p) => (p.provider_id === id ? { ...p, status: r.result.status, latency_ms: r.result.latency_ms, last_checked_at: r.result.checked_at } : p)))
    setFb({ kind: r.result.status === 'connected' ? 'ok' : 'error', text: `${id}: ${STATUS_LABELS[r.result.status]}${r.result.latency_ms !== null ? `, ${r.result.latency_ms} ms` : ''}${r.result.reason ? ` (${r.result.reason})` : ''}` })
  }
  async function removeProvider(id: string) {
    setBusy(`rm:${id}`); setFb(null)
    const r = await send('DELETE', providerPath(id))
    setBusy(null); setConfirm(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setProviders((ps) => ps.filter((p) => p.provider_id !== id))
    setModels((ms) => ms.filter((m) => m.provider_id !== id))
    setFb({ kind: 'ok', text: `Removed ${id} and its models.` })
  }

  const slots = unsavedSlots(providers)
  return (
    <>
      {!live && (
        <p className="needs" role="status"><strong>Not connected.</strong> {view.state === 'off'
          ? 'Loop control is off: LOOP_ENGINE_API_URL is not set, so no provider, model or usage can be read or saved. The slots, connectors and skills below show what can be connected.'
          : 'Sign in to read the workbench.'}</p>
      )}
      {live && !canWrite && <p className="needs" role="status"><strong>Read-only.</strong> Connecting, testing and switching models need an admin (lab-admins).</p>}
      {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}

      <div className="wb-cx-head">
        <h2>Model providers <span className="wb-count">{live && view.providers ? providers.length : '—'}</span></h2>
        <button type="button" className="btn primary sm" disabled={!canWrite} title={canWrite ? 'Connect or configure a provider' : READ_ONLY} onClick={() => setForm(BLANK)}><Plus size={15} aria-hidden="true" />Connect / Configure Provider</button>
      </div>
      {view.notes.providers && <p className="needs">The providers cannot be read: {view.notes.providers}.</p>}
      <div className="wb-pvgrid">
        {providers.map((p) => (
          <article key={p.provider_id} className="wb-pv">
            <div className="wb-pv-top">
              <span className={`wb-pmono k-${p.kind}`} aria-hidden="true">{monogram(p.display_name)}</span>
              <span className="wb-pv-t"><b>{p.display_name}</b><small>{KIND_LABELS[p.kind]} · {p.provider_id}</small></span>
              <ProviderStatusPill status={p.status} />
            </div>
            <dl className="wb-pv-meta">
              <div><dt>Latency</dt><dd>{p.latency_ms !== null ? `${num(p.latency_ms)} ms` : p.last_checked_at ? 'No answer' : 'Not tested'}</dd></div>
              <div><dt>Models</dt><dd>{models.filter((m) => m.provider_id === p.provider_id).length}</dd></div>
              <div><dt>Enabled</dt><dd>{p.enabled ? 'yes' : 'no'}</dd></div>
            </dl>
            <p className="wb-pv-key" title={p.secret_ref ?? undefined}><KeyRound size={13} aria-hidden="true" /><code>{p.secret_ref ?? 'no secret_ref'}</code>{p.key_hint && <span className="wb-hintkey">{p.key_hint}</span>}
              {p.secret_status && <span className={`wb-tag wb-secret ${p.secret_status === 'ready' || p.secret_status === 'not_required' ? 'ok' : 'warn'}`} title="Whether loop-engine can find this provider's key now (spec 0038)">{SECRET_STATUS_LABELS[p.secret_status]}</span>}</p>
            <div className="wb-pv-foot">
              <button type="button" className="btn sm" disabled={!canWrite || busy !== null} title={canWrite ? 'Probe the provider\'s model list once, with no key' : READ_ONLY} onClick={() => test(p.provider_id)}><RefreshCw size={14} aria-hidden="true" />{busy === `test:${p.provider_id}` ? 'Testing…' : 'Test'}</button>
              <button type="button" className="btn sm" disabled={!canWrite} title={canWrite ? undefined : READ_ONLY} onClick={() => setForm(formFor(p, 'edit'))}>Configure</button>
              {confirm === p.provider_id ? (
                <>
                  <button type="button" className="btn sm danger" disabled={busy !== null} onClick={() => removeProvider(p.provider_id)}>Remove with models</button>
                  <button type="button" className="btn sm" onClick={() => setConfirm(null)}>Keep</button>
                </>
              ) : <button type="button" className="wb-ibtn x" disabled={!canWrite} aria-label={`Remove ${p.provider_id}`} title={canWrite ? 'Remove' : READ_ONLY} onClick={() => setConfirm(p.provider_id)}><Trash2 size={15} aria-hidden="true" /></button>}
            </div>
          </article>
        ))}
        {slots.map((s) => (
          <article key={s.provider_id} className="wb-pv off">
            <div className="wb-pv-top">
              <span className={`wb-pmono k-${s.kind}`} aria-hidden="true">{monogram(s.display_name)}</span>
              <span className="wb-pv-t"><b>{s.display_name}</b><small>{s.hint}</small></span>
              <ProviderStatusPill status="unsaved" />
            </div>
            <p className="wb-pv-off">Not connected</p>
            <p className="wb-pv-key"><KeyRound size={13} aria-hidden="true" /><code>{s.secret_ref || 'no key needed'}</code></p>
            <div className="wb-pv-foot">
              <button type="button" className="btn sm" disabled={!canWrite} title={canWrite ? `Connect ${s.display_name}` : READ_ONLY} onClick={() => setForm(formFor(s, 'create'))}><Plug size={14} aria-hidden="true" />Connect</button>
            </div>
          </article>
        ))}
      </div>

      <section className="wb-cpanel">
        <div className="wb-tabs" role="tablist" aria-label="Connect">
          {CONNECT_TABS.map((t) => {
            const Icon = TAB_ICONS[t.id]
            const n = t.id === 'models' ? (live ? models.length : null) : t.id === 'connectors' ? CONNECTORS.length + 1 : t.id === 'skills' ? SKILLS.length : null
            return (
              <button key={t.id} type="button" role="tab" id={`cx-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="cx-panel" onClick={() => setTab(t.id)}>
                <Icon size={15} aria-hidden="true" />{t.label}{n !== null && <span className="wb-n">{n}</span>}
              </button>
            )
          })}
        </div>
        <div className="wb-cbody" id="cx-panel" role="tabpanel" aria-labelledby={`cx-tab-${tab}`}>
          {tab === 'models' && <ModelsTab live={live} note={view.notes.models ?? null} providers={providers} models={models} setModels={setModels} canWrite={canWrite} />}
          {tab === 'connectors' && <ConnectorsTab />}
          {tab === 'skills' && <SkillsCatalog />}
          {tab === 'policies' && <PoliciesTab view={view} />}
        </div>
      </section>

      {form && <ProviderModal form={form} onClose={() => setForm(null)} onSaved={(p) => {
        setProviders((ps) => (ps.some((x) => x.provider_id === p.provider_id) ? ps.map((x) => (x.provider_id === p.provider_id ? p : x)) : [...ps, p].sort((a, b) => a.provider_id.localeCompare(b.provider_id))))
        setForm(null); setFb({ kind: 'ok', text: `Saved ${p.provider_id}. Test it to see if it answers.` })
      }} />}
    </>
  )
}

function ProviderModal({ form, onClose, onSaved }: { form: ProviderForm; onClose: () => void; onSaved: (p: WbProvider) => void }) {
  const [f, setF] = useState(form)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const set = <K extends keyof ProviderForm>(k: K, v: ProviderForm[K]) => { setF((x) => ({ ...x, [k]: v })); setErr(null) }
  async function save() {
    if (looksLikeKey(f.secret_ref) || looksLikeKey(f.key_hint)) { setErr('That looks like a key. Raw API keys are never sent or stored: name where it is kept instead.'); return }
    const body: Record<string, unknown> = {
      display_name: f.display_name.trim(), kind: f.kind, base_url: f.base_url.trim(),
      secret_ref: f.secret_ref.trim() || null, key_hint: f.key_hint.trim() || null,
    }
    if (f.mode === 'create') body.provider_id = f.provider_id.trim()
    setBusy(true)
    const r = f.mode === 'create'
      ? await send<{ provider: WbProvider }>('POST', '/api/v1/workbench/providers', body)
      : await send<{ provider: WbProvider }>('PUT', providerPath(f.provider_id), body)
    setBusy(false)
    if (r.ok) onSaved(r.result.provider)
    else setErr(sentence(r.status === 409 ? `a provider ${f.provider_id} already exists` : r.error))
  }
  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <div className="wb-modal-wrap">
        <div className="wb-modal" role="dialog" aria-modal="true" aria-labelledby="wb-pm-title">
          <header className="wb-sh">
            <span className="icon-box"><Plug size={20} aria-hidden="true" /></span>
            <div><h2 id="wb-pm-title">{f.mode === 'create' ? 'Connect a provider' : `Configure ${f.provider_id}`}</h2><small className="muted">Saved in loop-engine&apos;s workbench; test it after saving.</small></div>
            <button type="button" className="wb-ibtn" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button>
          </header>
          <form className="wb-sb" onSubmit={(e) => { e.preventDefault(); save() }}>
            <div className="wb-frow">
              <label className="wb-fld"><span>Provider ID</span><input ref={first} value={f.provider_id} disabled={f.mode === 'edit'} maxLength={64} onChange={(e) => set('provider_id', e.target.value)} placeholder="my-gateway" spellCheck={false} autoCapitalize="none" /></label>
              <label className="wb-fld"><span>Display Name</span><input value={f.display_name} maxLength={128} onChange={(e) => set('display_name', e.target.value)} placeholder="My Gateway" /></label>
            </div>
            <div className="wb-frow">
              <label className="wb-fld"><span>Kind</span><select value={f.kind} onChange={(e) => set('kind', e.target.value as ProviderKind)}>{PROVIDER_KIND_CHOICES.map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}</select></label>
              <label className="wb-fld"><span>Base URL</span><input value={f.base_url} maxLength={512} onChange={(e) => set('base_url', e.target.value)} placeholder="https://api.example.com" spellCheck={false} autoCapitalize="none" /></label>
            </div>
            <div className="wb-frow">
              <label className="wb-fld"><span>Secret Ref</span><input value={f.secret_ref} maxLength={140} onChange={(e) => set('secret_ref', e.target.value)} placeholder="openbao:c1/providers/<id> or env:VARIABLE" spellCheck={false} autoCapitalize="none" /></label>
              <label className="wb-fld"><span>Key Hint (masked, optional)</span><input value={f.key_hint} maxLength={16} onChange={(e) => set('key_hint', e.target.value)} placeholder="••••7Q2f" spellCheck={false} autoComplete="off" /></label>
            </div>
            <p className="wb-note info wb-callout"><ShieldCheck size={16} aria-hidden="true" /><span><strong>Raw API keys are never sent to or stored in PostgreSQL; reference a secret in OpenBao or an environment variable.</strong> A key hint shows at most 6 letters or digits. Text that looks like a key is refused here and by loop-engine.</span></p>
            {err && <p className="wb-note error" role="alert">{err}</p>}
            <footer className="wb-sf">
              <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn primary sm" disabled={busy}>{busy ? 'Saving…' : f.mode === 'create' ? 'Connect provider' : 'Save changes'}</button>
            </footer>
          </form>
        </div>
      </div>
    </>
  )
}

function ModelsTab({ live, note, providers, models, setModels, canWrite }: {
  live: boolean; note: string | null; providers: WbProvider[]; models: WbModel[]; setModels: (f: (m: WbModel[]) => WbModel[]) => void; canWrite: boolean
}) {
  const [q, setQ] = useState('')
  const [pv, setPv] = useState<string[]>([])
  const [on, setOn] = useState(false)
  const [adding, setAdding] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [nm, setNm] = useState({ model_id: '', provider_id: providers[0]?.provider_id ?? '', display_name: '', context_window: '', capabilities: '', input_cost: '', output_cost: '' })
  if (!live) return <p className="wb-empty-s">Not connected: the models are read from loop-engine once loop control is on.</p>
  if (note) return <p className="needs">The models cannot be read: {note}.</p>
  const shown = filterModels(models, q, pv, on)
  const providerId = providers.some((p) => p.provider_id === nm.provider_id) ? nm.provider_id : providers[0]?.provider_id ?? ''

  async function flip(m: WbModel) {
    setBusy(m.model_id); setErr(null)
    const r = await send<{ model: WbModel }>('PATCH', modelPath(m.model_id), { enabled: !m.enabled })
    setBusy(null)
    if (r.ok) setModels((ms) => ms.map((x) => (x.model_id === m.model_id ? r.result.model : x)))
    else setErr(sentence(r.error))
  }
  async function drop(m: WbModel) {
    setBusy(m.model_id); setErr(null)
    const r = await send('DELETE', modelPath(m.model_id))
    setBusy(null)
    if (r.ok) setModels((ms) => ms.filter((x) => x.model_id !== m.model_id))
    else setErr(sentence(r.error))
  }
  async function add() {
    const cw = nm.context_window.trim()
    if (cw && !/^\d{1,9}$/.test(cw)) { setErr('Context window is a whole number of tokens, or empty'); return }
    const caps = nm.capabilities.split(/[\s,]+/).map((c) => c.trim().toLowerCase()).filter(Boolean)
    const prices = [nm.input_cost.trim(), nm.output_cost.trim()]
    if (prices.some((v) => v && !COST_RE.test(v))) { setErr('A price is US dollars a million tokens, up to 9999.999999, or empty (unpriced)'); return }
    setBusy('add'); setErr(null)
    const r = await send<{ model: WbModel }>('POST', '/api/v1/workbench/models', {
      model_id: nm.model_id.trim(), provider_id: providerId, display_name: nm.display_name.trim() || nm.model_id.trim(),
      ...(cw ? { context_window: Number(cw) } : {}), capabilities: caps,
      input_cost_per_mtok: prices[0] || null, output_cost_per_mtok: prices[1] || null,
    })
    setBusy(null)
    if (!r.ok) { setErr(sentence(r.status === 409 ? `a model ${nm.model_id} already exists` : r.error)); return }
    setModels((ms) => [...ms, r.result.model].sort((a, b) => a.provider_id.localeCompare(b.provider_id) || a.model_id.localeCompare(b.model_id)))
    setNm({ ...nm, model_id: '', display_name: '', context_window: '', capabilities: '', input_cost: '', output_cost: '' }); setAdding(false)
  }
  const name = (id: string) => providers.find((p) => p.provider_id === id)?.display_name ?? id

  return (
    <>
      <div className="wb-tools-bar">
        <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models…" aria-label="Search models" /></label>
        <div className="wb-chips" role="group" aria-label="Provider">
          {providers.map((p) => <button key={p.provider_id} type="button" className="wb-chip" aria-pressed={pv.includes(p.provider_id)} onClick={() => setPv((x) => (x.includes(p.provider_id) ? x.filter((y) => y !== p.provider_id) : [...x, p.provider_id]))}>{p.display_name}</button>)}
        </div>
        <button type="button" className="wb-chip" aria-pressed={on} onClick={() => setOn(!on)}>Enabled only</button>
        <span className="wb-cnt"><b>{models.filter((m) => m.enabled).length}</b> / {models.length} on</span>
        <button type="button" className="btn sm" disabled={!canWrite || !providers.length} title={!canWrite ? READ_ONLY : providers.length ? 'Add a model of a saved provider' : 'Save a provider first'} onClick={() => setAdding(!adding)}><Plus size={14} aria-hidden="true" />Add Model</button>
      </div>
      {adding && (
        <form className="wb-addmodel" onSubmit={(e) => { e.preventDefault(); add() }} aria-label="Add a model">
          <label className="wb-fld"><span>Model ID</span><input value={nm.model_id} maxLength={256} onChange={(e) => setNm({ ...nm, model_id: e.target.value })} placeholder="claude-sonnet-5-5" spellCheck={false} autoCapitalize="none" required /></label>
          <label className="wb-fld"><span>Provider</span><select value={providerId} onChange={(e) => setNm({ ...nm, provider_id: e.target.value })}>{providers.map((p) => <option key={p.provider_id} value={p.provider_id}>{p.display_name}</option>)}</select></label>
          <label className="wb-fld"><span>Display Name</span><input value={nm.display_name} maxLength={128} onChange={(e) => setNm({ ...nm, display_name: e.target.value })} placeholder="Claude Sonnet 5.5" /></label>
          <label className="wb-fld"><span>Context Window</span><input inputMode="numeric" value={nm.context_window} onChange={(e) => setNm({ ...nm, context_window: e.target.value })} placeholder="200000" /></label>
          <label className="wb-fld"><span>Capabilities</span><input value={nm.capabilities} onChange={(e) => setNm({ ...nm, capabilities: e.target.value })} placeholder="tools, vision" /></label>
          <label className="wb-fld"><span>$ / Mtok in</span><input inputMode="decimal" value={nm.input_cost} onChange={(e) => setNm({ ...nm, input_cost: e.target.value })} placeholder="Unpriced" /></label>
          <label className="wb-fld"><span>$ / Mtok out</span><input inputMode="decimal" value={nm.output_cost} onChange={(e) => setNm({ ...nm, output_cost: e.target.value })} placeholder="Unpriced" /></label>
          <button type="submit" className="btn primary sm" disabled={busy === 'add'}>{busy === 'add' ? 'Adding…' : 'Add'}</button>
        </form>
      )}
      {err && <p className="wb-note error" role="alert">{err}</p>}
      <div className="wb-table-scroll">
        <table className="wb-mt">
          <thead><tr><th>Model</th><th>Provider</th><th className="num">Context</th><th className="num">$ / Mtok in / out</th><th>Capabilities</th><th>Enabled</th><th><span className="sr-only">Delete</span></th></tr></thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.model_id} className={m.enabled ? undefined : 'dis'}>
                <td><code className="wb-mid">{m.model_id}</code><small className="muted">{m.display_name}</small></td>
                <td><span className={`wb-pmono xs k-${providers.find((p) => p.provider_id === m.provider_id)?.kind ?? 'none'}`} aria-hidden="true">{monogram(name(m.provider_id))}</span>{name(m.provider_id)}</td>
                <td className="num">{ctx(m.context_window)}</td>
                <td className={`num${priceText(m) === 'Unpriced' ? ' muted' : ''}`}>{priceText(m)}</td>
                <td><span className="wb-caps">{m.capabilities.length ? m.capabilities.map((c) => <span key={c} className="wb-cap">{c}</span>) : <span className="muted">—</span>}</span></td>
                <td><button type="button" role="switch" aria-checked={m.enabled} aria-label={`${m.enabled ? 'Disable' : 'Enable'} ${m.model_id}`} className="wb-switch" disabled={!canWrite || busy !== null} title={canWrite ? undefined : READ_ONLY} onClick={() => flip(m)} /></td>
                <td><button type="button" className="wb-ibtn x" aria-label={`Delete ${m.model_id}`} disabled={!canWrite || busy !== null} title={canWrite ? 'Delete' : READ_ONLY} onClick={() => drop(m)}><Trash2 size={14} aria-hidden="true" /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length === 0 && <p className="wb-empty-s">{models.length ? 'No model matches.' : 'No model yet. Save a provider, then add its models.'}</p>}
    </>
  )
}

function ConnectorsTab() {
  const hub = TOOLS.filter((t) => t.group === 'hub-mcp')
  return (
    <>
      <article className="wb-sys wb-hubmcp">
        <div className="wb-sys-r1">
          <span className="icon-box"><Plug size={18} aria-hidden="true" /></span>
          <span className="wb-pv-t"><b>hub-mcp</b><small>The Central Hub&apos;s MCP server in this repository (D-0009): {HUB_MCP_TOOL_COUNT} tools, read-only but for ten opt-in loop and task board tools</small></span>
          <span className="wb-tag ok">Built</span><span className="wb-tag">Read-Only</span>
        </div>
        <div className="wb-chiprow">{hub.map((t) => <span key={t.id} className={`wb-cap${t.writes ? ' w' : ''}`}>{t.id}</span>)}</div>
      </article>
      <h3 className="wb-sub">Connector roadmap <small className="muted">planned seams: none is built or live yet</small></h3>
      <div className="wb-sysgrid">
        {CONNECTORS.map((c) => (
          <article key={c.id} className={`wb-sys${c.mode === 'Approval-Gated' ? ' gated' : ''}`}>
            <div className="wb-sys-r1">
              <span className="wb-pmono k-none" aria-hidden="true">{monogram(c.name)}</span>
              <span className="wb-pv-t"><b>{c.name}</b><small>{c.summary}</small></span>
            </div>
            <div className="wb-chiprow"><span className={`wb-tag${c.mode === 'Approval-Gated' ? ' warn' : ''}`}>{c.mode}</span><span className="wb-tag">Planned seam</span></div>
          </article>
        ))}
      </div>
    </>
  )
}

function SkillsCatalog() {
  const [q, setQ] = useState('')
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const tools = TOOLS.filter((t) => words.every((w) => `${t.id} ${t.group} ${t.summary}`.toLowerCase().includes(w)))
  return (
    <>
      <div className="wb-tools-bar">
        <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search skills and tools…" aria-label="Search skills and tools" /></label>
        <span className="wb-cnt">Attach them to an agent on <Link href="/agents?tab=skills">/agents</Link></span>
      </div>
      <div className="wb-skcats">
        {SKILL_CATEGORIES.map((c) => {
          const list = filterSkills(q, c.id)
          if (!list.length) return null
          return (
            <section key={c.id} className="wb-skcat">
              <h3><Sparkles size={14} aria-hidden="true" />{c.label}<span>{list.length}</span></h3>
              <ul>{list.map((s) => <li key={s.slug}><code>{s.slug}</code><small className="muted">{s.summary}</small></li>)}</ul>
            </section>
          )
        })}
        {tools.length > 0 && (
          <section className="wb-skcat">
            <h3><Wrench size={14} aria-hidden="true" />Tools<span>{tools.length}</span></h3>
            <ul>{tools.map((t) => <li key={t.id}><code>{t.id}</code><small className="muted">{t.group}{t.writes ? ', writes' : ''}</small></li>)}</ul>
          </section>
        )}
      </div>
    </>
  )
}

const GATE_RULES = [
  { t: 'Deny-all by default', s: 'A call with no policy that allows it is refused (spec 0032).' },
  { t: 'Delegation only narrows', s: 'A delegate gets at most its parent\'s tools, models and ceilings, to the depth set per agent.' },
  { t: 'Budgets read from the ledger', s: 'Requests per minute, daily tokens and a daily USD cap, counted in loop.usage_ledger.' },
  { t: 'Fail-closed', s: 'If the ledger cannot be read the call is refused (budget_probe_error), never let through.' },
  { t: 'Gaps are counted', s: 'A usage row that could not be written is counted in usage_write_gaps, not hidden.' },
]

function PoliciesTab({ view }: { view: WorkbenchView }) {
  const u = view.usage
  const agents: WbAgent[] = view.agents ?? []
  return (
    <div className="wb-split">
      <section>
        <h3 className="wb-sub first"><Activity size={15} aria-hidden="true" /> Today&apos;s usage <small className="muted">{u ? `UTC day, as of ${u.as_of.slice(11, 16)} UTC` : ''}</small></h3>
        {!u ? <p className="needs"><strong>Unavailable.</strong> {view.state === 'off' ? 'Loop control is off: LOOP_ENGINE_API_URL is not set.' : view.state === 'signed_out' ? 'Sign in to read the usage.' : `The usage cannot be read: ${view.notes.usage ?? 'loop-engine could not be reached'}.`}</p> : (
          <>
            <div className="wb-kpis">
              <div className="tile"><div className="head">Calls today</div><div className="n">{num(u.calls)}</div><small className="muted">{u.principals} principal{u.principals === 1 ? '' : 's'}</small></div>
              <div className="tile"><div className="head">Tokens today</div><div className="n">{num(u.tokens_total)}</div><small className="muted">{num(u.tokens_in)} in, {num(u.tokens_out)} out</small></div>
              <div className="tile"><div className="head">Spend today</div><div className={`n${u.cost_usd === null ? ' absent' : ''}`}>{money(u.cost_usd)}</div><small className="muted">{u.priced_calls} priced, {u.unpriced_calls} unpriced</small></div>
            </div>
            {u.by_principal.length ? (
              <div className="wb-table-scroll">
                <table className="wb-mt">
                  <thead><tr><th>Principal</th><th className="num">Calls</th><th className="num">Tokens</th><th className="num">Spend</th></tr></thead>
                  <tbody>{u.by_principal.map((p) => <tr key={p.principal}><td><code className="wb-mid">{p.principal}</code></td><td className="num">{num(p.calls)}</td><td className="num">{num(p.tokens_total)}</td><td className="num">{money(p.cost_usd)}</td></tr>)}</tbody>
                </table>
              </div>
            ) : <p className="wb-empty-s">No calls yet today.</p>}
          </>
        )}
      </section>
      <section>
        <h3 className="wb-sub first"><ShieldCheck size={15} aria-hidden="true" /> Policy gate <span className="wb-tag ok">deny-all</span></h3>
        <ul className="wb-gate">{GATE_RULES.map((r) => <li key={r.t}><b>{r.t}</b><small className="muted">{r.s}</small></li>)}</ul>
        {agents.length > 0 && (
          <>
            <h3 className="wb-sub">Agent ceilings</h3>
            <div className="wb-table-scroll">
              <table className="wb-mt">
                <thead><tr><th>Agent</th><th className="num">RPM</th><th className="num">Tokens / day</th><th className="num">USD / day</th><th className="num">Depth</th></tr></thead>
                <tbody>{agents.map((a) => <tr key={a.agent_id}><td>{a.display_name}</td><td className="num">{a.rpm_limit}</td><td className="num">{num(a.daily_tokens_limit)}</td><td className="num">{a.daily_cost_usd_limit === null ? <span className="muted">Unset</span> : `$${costText(a.daily_cost_usd_limit)}`}</td><td className="num">{a.max_delegation_depth}</td></tr>)}</tbody>
              </table>
            </div>
          </>
        )}
      </section>
    </div>
  )
}
