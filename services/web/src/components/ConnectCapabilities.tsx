'use client'
// /connect's two spec 0042 tabs. MCP & Connectors: the systems agents may reach, saved in loop-engine's workbench
// (loop.workbench_connectors), each with its probe status, its key's reference and status, and quick-connect templates
// for the six common ones. Marketplace & Skills: jonhill90/skills at the pinned commit and the plugins beside it, each
// installed and switched on or off in loop.workbench_plugins, and a skill assigned to an agent in one step. A change
// needs an admin with loop control on; anyone else reads the same tabs. A key is never shown. Spec 0045: with
// loop-engine's secret vault writable, every connector form (Proxmox VE, Grafana, OPNsense, Keycloak, Obsidian, Azure
// OpenTofu and a custom one) takes the key in a password field and Save & Test stores it in the vault, saves the
// connector with its vault:connectors/<id> reference and probes it (VaultKeyField.tsx). Spec 0046: a GitHub or Obsidian
// card has Run Action, which opens ConnectorRunAction.tsx's drawer. Spec 0049: this is /connect/systems, Systems &
// Infrastructure; every system has its brand mark (BrandIcon.tsx), and OpenBao, Kubernetes (c1), Paperclip, Tailscale
// and GitHub are quick-connect cards beside spec 0042's six. Spec 0059: every saved connector and template loop-engine's
// c1 NetworkPolicy blocks wears an honest `Unreachable from c1` (or `Needs egress switch`) badge (C1EgressBadge.tsx),
// the approval queue of write actions sits above the saved systems (ApprovalQueue.tsx), and a Paperclip card says
// whether its adapter's switch is on (PaperclipStatusCard.tsx).
import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Boxes, KeyRound, Pin, Plug, Plus, RefreshCw, Search, ShieldCheck, Sparkles, Trash2, UserPlus, X, Zap } from 'lucide-react'
import {
  ACCESS_MODE_CHOICES, ACCESS_MODE_LABELS, CONNECTOR_KIND_CHOICES, CONNECTOR_KIND_LABELS, CONNECTOR_STATUS_LABELS, CONNECTOR_TEMPLATES,
  HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT, SECRET_STATUS_LABELS, SKILLS_CATALOG, TOOLS, bundledMarketplace, filterMarket, installBody, looksLikeKey, num, pinnedEndpointProblem,
  type AccessMode, type ConnectorKind, type ConnectorStatus, type ConnectorTemplate, type MarketItem, type WbAgent, type WbConnector, type WbMarketplace, type WbPlugin, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { agentPath, connectorPath, pluginPath, send, sentence } from './workbench-api'
import { VaultKeyField, vaultWritable } from './VaultKeyField'
import { ConnectorRunDrawer, canRun } from './ConnectorRunAction'
import { SECRETS_API, maskedHint, secretPath, storedInVault, vaultRef, type VaultStored, type VaultView } from '@/lib/vault'
import { connectorSlug } from '@/lib/brand-icons'
import { BrandIcon, BrandTile } from './BrandIcon'
import { C1EgressBadge } from './C1EgressBadge'
import { ApprovalQueue } from './ApprovalQueue'
import { PaperclipStatusCard } from './PaperclipStatusCard'
import { c1EgressStatus } from '@/lib/c1-egress'
import type { ApprovalsView } from '@/lib/approvals'
import type { PaperclipView } from '@/lib/paperclip'

const READ_ONLY = 'Read-only: changes need loop control on and an admin (lab-admins)'
type Feedback = { kind: 'ok' | 'error'; text: string } | null

/** A connector's status in the provider pills' looks: connected, auth required, not tested (dashed), unreachable, error. */
const PILL: Record<ConnectorStatus, string> = { connected: 'connected', auth_required: 'auth_required', not_tested: 'unknown', unreachable: 'not_connected', error: 'degraded' }
function ConnectorPill({ status }: { status: ConnectorStatus }) {
  const title = status === 'auth_required' ? 'The system answered and asks for a key; the probe never sends one, so this is not "connected".' : undefined
  return <span className={`wb-pill ps-${PILL[status]}`} title={title}><span className="wb-dot" aria-hidden="true" />{CONNECTOR_STATUS_LABELS[status]}</span>
}

const host = (url: string) => { try { return new URL(url).host } catch { return url } }

export interface ConnectorForm { mode: 'create' | 'edit'; version: number; id: string; name: string; kind: ConnectorKind; endpoint_url: string; access_mode: AccessMode; secret_ref: string; key_hint: string; notes: string }
const fromTemplate = (t: ConnectorTemplate): ConnectorForm => ({ mode: 'create', version: 0, id: t.id, name: t.name, kind: t.kind, endpoint_url: t.endpoint, access_mode: t.access_mode, secret_ref: t.secret_ref, key_hint: '', notes: '' })
const fromConnector = (c: WbConnector): ConnectorForm => ({ mode: 'edit', version: c.version, id: c.id, name: c.name, kind: c.kind, endpoint_url: c.endpoint_url, access_mode: c.access_mode, secret_ref: c.secret_ref ?? '', key_hint: c.key_hint ?? '', notes: c.notes })
const BLANK: ConnectorForm = { mode: 'create', version: 0, id: '', name: '', kind: 'mcp_server', endpoint_url: 'https://', access_mode: 'read_only', secret_ref: 'openbao:c1/connectors/', key_hint: '', notes: '' }

const VAULT_OFF: VaultView = { state: 'off', status: null, note: null }
type ConnectorProbe = { status: ConnectorStatus; latency_ms: number | null; reason: string | null; checked_at: string }
const probeText = (id: string, r: ConnectorProbe) => `${id}: ${CONNECTOR_STATUS_LABELS[r.status]}${r.latency_ms !== null ? `, ${r.latency_ms} ms` : ''}${r.reason ? ` (${r.reason})` : ''}`

export function ConnectorsTab({ view, vault = VAULT_OFF, onVault = () => undefined, approvals, paperclip }: {
  view: WorkbenchView; vault?: VaultView; onVault?: (ref: string, present: boolean) => void
  /** Spec 0059: the approval queue's first read and Paperclip's status (absent on a page that does not read them). */
  approvals?: ApprovalsView; paperclip?: PaperclipView
}) {
  const live = view.state === 'on'
  const canWrite = view.canWrite
  const [connectors, setConnectors] = useState<WbConnector[]>(view.connectors ?? [])
  const [form, setForm] = useState<ConnectorForm | null>(null)
  const [fb, setFb] = useState<Feedback>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [running, setRunning] = useState<WbConnector | null>(null)
  const hub = TOOLS.filter((t) => t.group === 'hub-mcp')
  const hubGroups = [
    { id: 'ro', label: `Read-only (${HUB_MCP_TOOL_COUNT - HUB_MCP_ADMIN_TOOL_COUNT})`, tools: hub.filter((t) => !t.writes) },
    { id: 'admin', label: `Admin-gated control (${HUB_MCP_ADMIN_TOOL_COUNT})`, tools: hub.filter((t) => t.writes) },
  ]
  const templates = CONNECTOR_TEMPLATES.filter((t) => !connectors.some((c) => c.id === t.id || c.kind === t.kind))

  async function test(id: string) {
    setBusy(`test:${id}`); setFb(null)
    const r = await send<ConnectorProbe>('POST', `${connectorPath(id)}/test`, {})
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setConnectors((cs) => cs.map((c) => (c.id === id ? { ...c, status: r.result.status, last_latency_ms: r.result.latency_ms, last_checked_at: r.result.checked_at } : c)))
    setFb({ kind: r.result.status === 'connected' ? 'ok' : 'error', text: probeText(id, r.result) })
  }
  async function remove(id: string) {
    setBusy(`rm:${id}`); setFb(null)
    const r = await send('DELETE', connectorPath(id))
    setBusy(null); setConfirm(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setConnectors((cs) => cs.filter((c) => c.id !== id))
    setFb({ kind: 'ok', text: `Removed ${id}.` })
  }

  return (
    <>
      {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}
      <article className="wb-sys wb-hubmcp">
        <div className="wb-sys-r1">
          <span className="wb-pmono brand-tile cx-hub-mark" aria-hidden="true"><BrandIcon slug="hub-mcp" size={20} /></span>
          <span className="wb-pv-t"><b>hub-mcp</b><small>The Central Hub&apos;s MCP server in this repository (D-0009): {HUB_MCP_TOOL_COUNT} tools, {HUB_MCP_TOOL_COUNT - HUB_MCP_ADMIN_TOOL_COUNT} read-only and {HUB_MCP_ADMIN_TOOL_COUNT} admin-gated control tools, each off unless loop control is set and refused to a caller outside its admin groups</small></span>
          <span className="wb-tag ok">Built</span>
          <span className="wb-pin" title={`The central-hub-mcp skill that teaches these tools: ${SKILLS_CATALOG.pinned_commit}`}><Pin size={13} aria-hidden="true" />{SKILLS_CATALOG.source_repo} @ <code>{SKILLS_CATALOG.pinned_ref}</code></span>
        </div>
        {hubGroups.map((g) => (
          <div key={g.id} className={`wb-hubmcp-g ${g.id}`}>
            <span className="wb-hubmcp-gl">{g.label}</span>
            <div className="wb-chiprow" role="list" aria-label={`hub-mcp ${g.label}`}>{g.tools.map((t) => <span key={t.id} role="listitem" className={`wb-cap${t.writes ? ' w' : ''}`} title={t.summary}>{t.id}</span>)}</div>
          </div>
        ))}
      </article>

      <ApprovalQueue view={approvals} />

      <div className="wb-cx-head wb-cn-head">
        <h3 className="wb-sub first">Connected systems <span className="wb-count">{live && view.connectors ? connectors.length : '—'}</span></h3>
        <button type="button" className="btn primary sm" disabled={!canWrite} title={canWrite ? 'Save a system agents may reach' : READ_ONLY} onClick={() => setForm(BLANK)}><Plus size={15} aria-hidden="true" />Connect System</button>
      </div>
      {!live && <p className="wb-empty-s">Not connected: saved systems are read from loop-engine once loop control is on. The templates below show what can be connected.</p>}
      {live && view.notes.connectors && <p className="needs">The connectors cannot be read: {view.notes.connectors}.</p>}
      {live && view.connectors && connectors.length === 0 && <p className="wb-empty-s">No system saved yet. Start from a template below.</p>}
      {connectors.length > 0 && (
        <div className="wb-pvgrid">
          {connectors.map((c) => (
            <article key={c.id} className={`wb-pv wb-cn${c.access_mode === 'approval_gated' ? ' gated' : ''}${c.enabled ? '' : ' dis'}`}>
              <div className="wb-pv-top">
                <BrandTile slug={connectorSlug(c.kind)} />
                <span className="wb-pv-t"><b>{c.name}</b><small>{CONNECTOR_KIND_LABELS[c.kind]} · {c.id}</small></span>
                <ConnectorPill status={c.status} />
              </div>
              <C1EgressBadge egress={c.c1_egress ?? c1EgressStatus(c.kind, c.endpoint_url)} />
              <dl className="wb-pv-meta">
                <div><dt>Endpoint</dt><dd title={c.endpoint_url}>{host(c.endpoint_url)}</dd></div>
                <div><dt>Latency</dt><dd>{c.last_latency_ms !== null ? `${num(c.last_latency_ms)} ms` : c.last_checked_at ? 'No answer' : 'Not tested'}</dd></div>
                <div><dt>Access</dt><dd>{ACCESS_MODE_LABELS[c.access_mode]}</dd></div>
              </dl>
              <p className="wb-pv-key" title={c.secret_ref ?? undefined}><KeyRound size={13} aria-hidden="true" />{storedInVault(c.secret_ref, vault.status) && <span className="vault-pill">In vault</span>}<code>{c.secret_ref ?? 'no secret_ref'}</code>{c.key_hint && <span className="wb-hintkey">{c.key_hint}</span>}
                <span className={`wb-tag wb-secret ${c.secret_status === 'ready' || c.secret_status === 'not_required' ? 'ok' : 'warn'}`} title="Whether loop-engine can find this connector's key now; the probe never sends it">{SECRET_STATUS_LABELS[c.secret_status]}</span></p>
              <div className="wb-pv-foot">
                <button type="button" className="btn sm" disabled={!canWrite || busy !== null} title={canWrite ? 'Ask its keyless health path once' : READ_ONLY} onClick={() => test(c.id)}><RefreshCw size={14} aria-hidden="true" />{busy === `test:${c.id}` ? 'Testing…' : 'Test'}</button>
                <button type="button" className="btn sm" disabled={!canWrite} title={canWrite ? undefined : READ_ONLY} onClick={() => setForm(fromConnector(c))}>Configure</button>
                {canRun(c) && <button type="button" className="btn sm" disabled={!canWrite || !c.enabled} title={!canWrite ? READ_ONLY : c.enabled ? 'Run one of its read actions with its key' : 'Switched off'} onClick={() => setRunning(c)}><Zap size={14} aria-hidden="true" />Run Action</button>}
                {!c.enabled && <span className="wb-tag">off</span>}
                {confirm === c.id ? (
                  <>
                    <button type="button" className="btn sm danger" disabled={busy !== null} onClick={() => remove(c.id)}>Remove</button>
                    <button type="button" className="btn sm" onClick={() => setConfirm(null)}>Keep</button>
                  </>
                ) : <button type="button" className="wb-ibtn x" disabled={!canWrite} aria-label={`Remove ${c.id}`} title={canWrite ? 'Remove' : READ_ONLY} onClick={() => setConfirm(c.id)}><Trash2 size={15} aria-hidden="true" /></button>}
              </div>
            </article>
          ))}
        </div>
      )}

      {templates.length > 0 && <h3 className="wb-sub">Quick connect <small className="muted">a starting form for each; replace the example endpoint</small></h3>}
      <div className="wb-sysgrid">
        {templates.map((t) => (
          <article key={t.id} className={`wb-sys${t.access_mode === 'approval_gated' ? ' gated' : ''}`} data-kind={t.kind}>
            <div className="wb-sys-r1">
              <BrandTile slug={connectorSlug(t.kind)} />
              <span className="wb-pv-t"><b>{t.name}</b><small>{t.summary}</small></span>
            </div>
            <div className="wb-chiprow">
              <span className={`wb-tag${t.access_mode === 'approval_gated' ? ' warn' : ''}`}>{ACCESS_MODE_LABELS[t.access_mode]}</span>
              <C1EgressBadge egress={c1EgressStatus(t.kind, t.endpoint, {})} />
              <button type="button" className="btn sm wb-push" disabled={!canWrite} title={canWrite ? `Connect ${t.name}` : READ_ONLY} onClick={() => setForm(fromTemplate(t))}><Plug size={14} aria-hidden="true" />Connect</button>
            </div>
          </article>
        ))}
      </div>

      <h3 className="wb-sub">Paperclip</h3>
      <PaperclipStatusCard view={paperclip} />

      {running && <ConnectorRunDrawer connector={running} onClose={() => setRunning(null)} />}
      {form && <ConnectorDrawer form={form} taken={connectors.map((c) => c.id)} vault={vault} onVault={onVault} onClose={() => setForm(null)}
        onChanged={(c) => setConnectors((cs) => cs.map((x) => (x.id === c.id ? c : x)))}
        onSaved={(c, note) => {
          setConnectors((cs) => (cs.some((x) => x.id === c.id) ? cs.map((x) => (x.id === c.id ? c : x)) : [...cs, c].sort((a, b) => a.id.localeCompare(b.id))))
          setForm(null); setFb(note ?? { kind: 'ok', text: `Saved ${c.id}. Test it to see if it answers.` })
        }} />}
    </>
  )
}

export function ConnectorDrawer({ form, taken, vault, onVault, onClose, onSaved, onChanged }: {
  form: ConnectorForm; taken: string[]; vault: VaultView; onVault: (ref: string, present: boolean) => void; onClose: () => void
  onSaved: (c: WbConnector, note?: Feedback) => void; onChanged: (c: WbConnector) => void
}) {
  // Spec 0045: with the vault writable, a new connector starts with no reference; the key field fills it.
  const [f, setF] = useState(() => (vaultWritable(vault) && form.mode === 'create' ? { ...form, secret_ref: '' } : form))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  // The key typed into the password field, held only until Save & Test sends it, and cleared then.
  const [key, setKey] = useState('')
  const [replacing, setReplacing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const writable = vaultWritable(vault)
  const slug = f.id.trim()
  const ownRef = slug ? vaultRef('connectors', slug) : 'vault:connectors/<id>'
  const stored = !replacing && f.secret_ref === ownRef && storedInVault(f.secret_ref, vault.status)
  const first = useRef<HTMLSelectElement>(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const set = <K extends keyof ConnectorForm>(k: K, v: ConnectorForm[K]) => { setF((x) => ({ ...x, [k]: v })); setErr(null) }
  async function save(andTest: boolean) {
    const typed = writable ? key : ''
    setKey('') // spec 0045: the key leaves the page's state now, whatever happens next
    if (looksLikeKey(f.secret_ref) || looksLikeKey(f.key_hint)) { setErr('That looks like a key. Raw keys are never sent or stored: name where it is kept instead.'); return }
    if (f.mode === 'create' && taken.includes(slug)) { setErr(`A connector ${slug} already exists`); return }
    // Spec 0080: a pinned kind's wrong endpoint is refused here, before the key or the connector is sent anywhere.
    const pinProblem = pinnedEndpointProblem(f.kind, f.endpoint_url)
    if (pinProblem) { setErr(pinProblem); return }
    let secretRef = f.secret_ref.trim() || null
    let keyHint = f.key_hint.trim() || null
    setBusy(true); setErr(null)
    if (typed) {
      if (!slug) { setBusy(false); setErr('Name the connector ID first: the key is kept under it.'); return }
      const s = await send<VaultStored>('POST', SECRETS_API, { namespace: 'connectors', slug, value: typed })
      if (!s.ok) { setBusy(false); setErr(`The key was not saved: ${s.error}. Type it again to retry.`); return }
      secretRef = s.result.secret_ref; keyHint = maskedHint(s.result.hint)
      onVault(secretRef, true); setReplacing(false)
      setF((x) => ({ ...x, secret_ref: secretRef ?? '', key_hint: keyHint ?? '' }))
    }
    const body: Record<string, unknown> = {
      name: f.name.trim(), kind: f.kind, endpoint_url: f.endpoint_url.trim(), access_mode: f.access_mode,
      secret_ref: secretRef, key_hint: keyHint, notes: f.notes,
    }
    if (f.mode === 'create') body.id = slug
    else body.version = f.version
    const r = f.mode === 'create'
      ? await send<{ connector: WbConnector }>('POST', '/api/v1/workbench/connectors', body)
      : await send<{ connector: WbConnector }>('PATCH', connectorPath(f.id), body)
    if (!r.ok) { setBusy(false); setErr(sentence(r.status === 409 ? (f.mode === 'create' ? `a connector ${f.id} already exists` : 'this connector changed since it was read; reload the page') : r.error)); return }
    const saved = r.result.connector
    if (!andTest) { setBusy(false); onSaved(saved); return }
    const t = await send<ConnectorProbe>('POST', `${connectorPath(saved.id)}/test`, {})
    setBusy(false)
    if (!t.ok) { onSaved(saved, { kind: 'error', text: `Saved ${saved.id}${typed ? ' with its key in the vault' : ''}, but the test failed: ${t.error}` }); return }
    onSaved({ ...saved, status: t.result.status, last_latency_ms: t.result.latency_ms, last_checked_at: t.result.checked_at },
      { kind: t.result.status === 'connected' ? 'ok' : 'error', text: `Saved${typed ? ' with its key in the vault' : ''}. ${probeText(saved.id, t.result)}` })
  }
  /** Spec 0045: take the key out of the vault, then the reference off a saved connector (at the version read). */
  async function removeKey() {
    setRemoving(true); setErr(null)
    const d = await send('DELETE', secretPath('connectors', slug))
    if (!d.ok) { setRemoving(false); setErr(`The key was not removed: ${d.error}`); return }
    onVault(ownRef, false)
    setF((x) => ({ ...x, secret_ref: '', key_hint: '' }))
    if (f.mode === 'edit') {
      const r = await send<{ connector: WbConnector }>('PATCH', connectorPath(f.id), { secret_ref: null, key_hint: null, version: f.version })
      if (r.ok) { onChanged(r.result.connector); setF((x) => ({ ...x, version: r.result.connector.version })) }
      else setErr(`The key is out of the vault, but the connector still names it: ${r.error}`)
    }
    setRemoving(false)
  }
  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <aside className="wb-slide" role="dialog" aria-modal="true" aria-labelledby="wb-cn-title">
        <header className="wb-sh">
          <span className="icon-box"><Plug size={20} aria-hidden="true" /></span>
          <div><h2 id="wb-cn-title">{f.mode === 'create' ? 'Connect a system' : `Configure ${f.id}`}</h2><small className="muted">Saved in loop-engine&apos;s workbench; test it after saving.</small></div>
          <button type="button" className="wb-ibtn" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button>
        </header>
        <form className="wb-sb" onSubmit={(e) => { e.preventDefault(); save(writable) }}>
          <div className="wb-frow">
            <label className="wb-fld"><span>Kind</span><select ref={first} value={f.kind} onChange={(e) => set('kind', e.target.value as ConnectorKind)}>{CONNECTOR_KIND_CHOICES.map((k) => <option key={k} value={k}>{CONNECTOR_KIND_LABELS[k]}</option>)}</select></label>
            <label className="wb-fld"><span>Connector ID</span><input value={f.id} disabled={f.mode === 'edit'} maxLength={64} onChange={(e) => set('id', e.target.value)} placeholder="grafana" spellCheck={false} autoCapitalize="none" /></label>
          </div>
          <label className="wb-fld"><span>Name</span><input value={f.name} maxLength={120} onChange={(e) => set('name', e.target.value)} placeholder="Grafana" /></label>
          <label className="wb-fld"><span>Endpoint URL</span><input value={f.endpoint_url} maxLength={512} onChange={(e) => set('endpoint_url', e.target.value)} placeholder="https://grafana.example.com" spellCheck={false} autoCapitalize="none" /></label>
          <div className="wb-tgts two" role="radiogroup" aria-label="Access mode">
            {ACCESS_MODE_CHOICES.map((m) => <button key={m} type="button" role="radio" aria-checked={f.access_mode === m} className="wb-tgt" onClick={() => set('access_mode', m)}><b>{ACCESS_MODE_LABELS[m]}</b><small>{m === 'read_only' ? 'Agents only read from it' : 'Each change waits for a person'}</small></button>)}
          </div>
          <VaultKeyField vault={vault} stored={stored} storedRef={ownRef} keyHint={f.key_hint} value={key} onValue={(v) => { setKey(v); setErr(null) }}
            secretRef={f.secret_ref} onSecretRef={(v) => set('secret_ref', v)} onKeyHint={(v) => set('key_hint', v)}
            onReplace={() => setReplacing(true)} onRemove={removeKey} busy={removing || busy}
            refPlaceholder="openbao:c1/connectors/<id> or env:HUB_CONNECTOR_…" rule="Raw keys are never sent to or stored in PostgreSQL; reference a secret in OpenBao or a HUB_CONNECTOR_ variable." />
          <label className="wb-fld"><span>Notes</span><textarea value={f.notes} maxLength={1000} rows={2} onChange={(e) => set('notes', e.target.value)} placeholder="What agents may do with it" /></label>
          <p className="wb-note info wb-callout"><ShieldCheck size={16} aria-hidden="true" /><span><strong>http is only for a keyless system on loopback or a cluster Service.</strong> The test asks the system&apos;s keyless health path and sends no key.</span></p>
          {err && <p className="wb-note error" role="alert">{err}</p>}
          <footer className="wb-sf">
            <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
            {writable ? (
              <>
                <button type="button" className="btn sm" disabled={busy || removing} onClick={() => save(false)}>{f.mode === 'create' ? 'Save only' : 'Save without test'}</button>
                <button type="submit" className="btn primary sm" disabled={busy || removing}>{busy ? 'Saving…' : 'Save & Test'}</button>
              </>
            ) : <button type="submit" className="btn primary sm" disabled={busy}>{busy ? 'Saving…' : f.mode === 'create' ? 'Connect system' : 'Save changes'}</button>}
          </footer>
        </form>
      </aside>
    </>
  )
}

// --- the marketplace ----------------------------------------------------------------------------------------------------

const KIND_TAGS: Record<MarketItem['kind'], string> = { skill: 'skill', plugin: 'plugin', mcp_bundle: 'MCP' }

export function MarketplaceTab({ view }: { view: WorkbenchView }) {
  const live = view.state === 'on' && Boolean(view.marketplace)
  const canWrite = view.canWrite && live
  const [market, setMarket] = useState<WbMarketplace>(view.marketplace ?? bundledMarketplace())
  const [agents, setAgents] = useState<WbAgent[]>(view.agents ?? [])
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('all')
  const [mine, setMine] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [assign, setAssign] = useState<string | null>(null)
  const [fb, setFb] = useState<Feedback>(null)
  // What is installed comes first, in catalog order, so the switches are where an operator looks; the rest follow.
  const shown = filterMarket(market.items, q, cat, mine).sort((a, b) => Number(b.installed) - Number(a.installed))
  const installed = market.items.filter((i) => i.installed).length
  const enabled = market.items.filter((i) => i.enabled).length

  const replace = (id: string, change: Partial<MarketItem>) => setMarket((m) => ({ ...m, items: m.items.map((i) => (i.id === id ? { ...i, ...change } : i)) }))
  async function install(i: MarketItem) {
    setBusy(i.id); setFb(null)
    const r = await send<{ plugin: WbPlugin }>('POST', '/api/v1/workbench/plugins', installBody(i))
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.status === 409 ? `${i.id} is already installed; reload the page` : r.error) }); return }
    replace(i.id, { installed: true, enabled: r.result.plugin.enabled, installed_version: r.result.plugin.version, installed_ref: r.result.plugin.pinned_ref, pin_matches: true })
    setFb({ kind: 'ok', text: `Installed ${i.name}.` })
  }
  async function flip(i: MarketItem) {
    setBusy(i.id); setFb(null)
    const r = await send<{ plugin: WbPlugin }>('PATCH', pluginPath(i.id), { enabled: !i.enabled, ...(i.installed_version ? { version: i.installed_version } : {}) })
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.status === 409 ? `${i.id} changed since it was read; reload the page` : r.error) }); return }
    replace(i.id, { enabled: r.result.plugin.enabled, installed_version: r.result.plugin.version })
  }
  async function uninstall(i: MarketItem) {
    setBusy(i.id); setFb(null)
    const r = await send('DELETE', pluginPath(i.id))
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    if (i.listed) replace(i.id, { installed: false, enabled: false, installed_version: null, installed_ref: null, pin_matches: null })
    else setMarket((m) => ({ ...m, items: m.items.filter((x) => x.id !== i.id) }))
    setFb({ kind: 'ok', text: `Uninstalled ${i.name}.` })
  }
  async function assignTo(i: MarketItem, agentId: string) {
    const a = agents.find((x) => x.agent_id === agentId)
    if (!a) return
    if (a.skills.includes(i.slug)) { setFb({ kind: 'ok', text: `${a.display_name} already has ${i.slug}.` }); setAssign(null); return }
    setBusy(`assign:${i.id}`); setFb(null)
    const r = await send<{ agent: WbAgent }>('PUT', agentPath(a.agent_id), { skills: [...a.skills, i.slug], version: a.version })
    setBusy(null); setAssign(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.status === 409 ? `${a.display_name} changed since it was read; reload the page` : r.error) }); return }
    setAgents((xs) => xs.map((x) => (x.agent_id === a.agent_id ? r.result.agent : x)))
    setFb({ kind: 'ok', text: `Assigned ${i.slug} to ${r.result.agent.display_name} (v${r.result.agent.version}).` })
  }

  return (
    <>
      <div className="wb-mk-head">
        <span className="wb-pin" title={market.pinned_commit}><Pin size={13} aria-hidden="true" />{market.source_repo} @ <code>{market.pinned_ref}</code></span>
        <span className="muted">{market.skills} skills · {market.items.length - market.skills} plugins · {live ? `${installed} installed, ${enabled} enabled` : 'install state needs loop control'}</span>
        <span className="wb-cnt">Agents get skills on <Link href="/agents?tab=skills">/agents</Link></span>
      </div>
      {!live && <p className="needs" role="status"><strong>{view.state === 'on' ? 'Installed state unavailable.' : 'Not connected.'}</strong> {view.state === 'on' ? `The marketplace cannot be read: ${view.notes.marketplace ?? 'loop-engine could not be reached'}. The pinned catalog is shown.` : 'This is the pinned catalog bundled with the app; installing needs loop control on.'}</p>}
      {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}
      <div className="wb-tools-bar">
        <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search skills and plugins…" aria-label="Search skills and plugins" /></label>
        <div className="wb-chips" role="group" aria-label="Category">
          {[{ id: 'all', label: 'All' }, ...market.categories].map((c) => <button key={c.id} type="button" className="wb-chip" aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>{c.label}</button>)}
        </div>
        <button type="button" className="wb-chip" aria-pressed={mine} disabled={!live} onClick={() => setMine(!mine)}>Installed only</button>
      </div>
      <div className="wb-mkgrid">
        {shown.map((i) => (
          <article key={i.id} className={`wb-mk${i.installed ? ' inst' : ''}${i.installed && !i.enabled ? ' dis' : ''}`}>
            <div className="wb-mk-top">
              <span className="wb-mk-ic" aria-hidden="true">{i.kind === 'skill' ? <Sparkles size={15} /> : <Boxes size={15} />}</span>
              <span className="wb-mk-t"><b>{i.kind === 'skill' ? i.slug : i.name}</b><small>{i.category}</small></span>
              <span className={`wb-tag k-${i.kind}`}>{KIND_TAGS[i.kind]}</span>
            </div>
            <p className="wb-mk-d">{i.description}</p>
            <div className="wb-mk-meta">
              {i.sha256 ? <code title={`sha256 ${i.sha256}`}>sha256 {i.sha256.slice(0, 12)}…</code> : <span className="muted">no content hash</span>}
              {i.pinned_ref ? <span className="wb-tag ok" title="The commit this item is pinned at">@ {i.pinned_ref}</span> : <span className="wb-tag" title="Pin a release before use">unpinned</span>}
              {!i.listed && <span className="wb-tag warn">not in catalog</span>}
              {i.pin_matches === false && <span className="wb-tag warn" title={`Installed at ${i.installed_ref || 'no ref'}`}>pin differs</span>}
            </div>
            <div className="wb-mk-foot">
              {i.installed ? (
                <>
                  <button type="button" role="switch" aria-checked={i.enabled} aria-label={`${i.enabled ? 'Disable' : 'Enable'} ${i.id}`} className="wb-switch" disabled={!canWrite || busy !== null} title={canWrite ? undefined : READ_ONLY} onClick={() => flip(i)} />
                  <span className="wb-mk-st">{i.enabled ? 'Enabled' : 'Installed, off'}</span>
                </>
              ) : (
                <button type="button" className="btn sm" disabled={!canWrite || busy !== null} title={canWrite ? `Install ${i.name} at its pin` : READ_ONLY} onClick={() => install(i)}><Plus size={14} aria-hidden="true" />{busy === i.id ? 'Installing…' : 'Install'}</button>
              )}
              {i.kind === 'skill' && (assign === i.id ? (
                <select className="wb-mk-assign" autoFocus aria-label={`Assign ${i.slug} to an agent`} defaultValue="" disabled={busy !== null} onBlur={() => setAssign(null)} onChange={(e) => assignTo(i, e.target.value)}>
                  <option value="" disabled>Choose an agent…</option>
                  {agents.map((a) => <option key={a.agent_id} value={a.agent_id}>{a.display_name}{a.skills.includes(i.slug) ? ' (has it)' : ''}</option>)}
                </select>
              ) : (
                <button type="button" className="btn sm ghost" disabled={!canWrite || !agents.length || busy !== null} title={!canWrite ? READ_ONLY : agents.length ? 'Add this skill to an agent' : 'No workbench agent yet'} onClick={() => setAssign(i.id)}><UserPlus size={14} aria-hidden="true" />Assign to agent</button>
              ))}
              {i.installed && <button type="button" className="wb-ibtn x" aria-label={`Uninstall ${i.id}`} disabled={!canWrite || busy !== null} title={canWrite ? 'Uninstall' : READ_ONLY} onClick={() => uninstall(i)}><Trash2 size={14} aria-hidden="true" /></button>}
            </div>
          </article>
        ))}
      </div>
      {shown.length === 0 && <p className="wb-empty-s">Nothing matches.</p>}
    </>
  )
}
