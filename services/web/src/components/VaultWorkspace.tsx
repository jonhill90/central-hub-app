'use client'
// Spec 0084: /connect/guardrails?view=vault, the vault's workspace for a person. The backends bar names the backend
// loop-engine reports (never a guess), says plainly that SOPS bundles are not read here, and links OpenBao's and
// Vaultwarden's own UIs only when NEXT_PUBLIC_OPENBAO_URL / NEXT_PUBLIC_VAULTWARDEN_URL are set. The table lists the
// references held, masked; Reveal asks the human-only route (X-Central-Hub-Action: 1, X-Central-Hub-Reveal: human) and
// shows the value for 15 seconds, or until Hide or the tab is hidden; Copy copies it (revealing it first if needed,
// without showing it). The form stores a value by the write-only route, and the SOPS helper copies key names only. A
// value lives in this component's state for at most its countdown and is never logged or sent anywhere else.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Copy, ExternalLink, Eye, EyeOff, FileLock, KeyRound, Lock, RotateCw, Search, ShieldCheck, Timer, Trash2, WandSparkles, X } from 'lucide-react'
import { send, sentence } from './workbench-api'
import {
  REVEAL_HEADER, SECRETS_API, VAULT_BACKEND_LABELS, VAULT_NAMESPACES, filterVaultRows, generatePassword, revealPath, secretPath, sopsTemplate, vaultRef, vaultRows,
  type VaultBackend, type VaultLinks, type VaultNamespace, type VaultRevealed, type VaultStored, type VaultView,
} from '@/lib/vault'

export const REVEAL_SECONDS = 15
const MASK = '••••••••••••'
const NS_LABELS: Record<VaultNamespace | 'all', string> = { all: 'All', credentials: 'Credentials', providers: 'Providers', connectors: 'Connectors' }
const BACKENDS: readonly VaultBackend[] = ['openbao', 'k8s-secret', 'file', 'disabled']

type Feedback = { kind: 'ok' | 'error'; text: string } | null
type Shown = { value: string; until: number }
const drop = (s: Record<string, Shown>, ref: string) => { const next = { ...s }; delete next[ref]; return next }

/** One reveal through the app's human-only route; the value, or the route's fixed sentence. */
async function reveal(namespace: VaultNamespace, slug: string, signal?: AbortSignal): Promise<{ ok: true; result: VaultRevealed } | { ok: false; error: string; aborted?: boolean }> {
  try {
    const res = await fetch(revealPath(namespace, slug), {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { accept: 'application/json', 'x-central-hub-action': '1', [REVEAL_HEADER]: 'human' },
    })
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (signal?.aborted) return { ok: false, error: 'cancelled', aborted: true }
    if (res.ok && data.ok === true) return { ok: true, result: data.result as VaultRevealed }
    return { ok: false, error: typeof data.error === 'string' ? data.error : 'the secret could not be revealed' }
  } catch {
    if (signal?.aborted) return { ok: false, error: 'cancelled', aborted: true }
    return { ok: false, error: 'the app could not be reached' }
  }
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { return false }
}

export function VaultWorkspace({ vault, links, onVault }: {
  vault: VaultView
  links: VaultLinks
  /** A reference stored (true) or removed (false), so the rest of /connect knows. */
  onVault: (ref: string, present: boolean) => void
}) {
  const st = vault.status
  const live = vault.state === 'on' && Boolean(st) && st!.backend !== 'disabled'
  const writable = live && Boolean(st?.writable)
  const [tab, setTab] = useState<VaultNamespace | 'all'>('all')
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState<Record<string, Shown>>({})
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [note, setNote] = useState<Feedback>(null)
  const [form, setForm] = useState<{ namespace: VaultNamespace; slug: string; value: string }>({ namespace: 'credentials', slug: '', value: '' })
  const [showValue, setShowValue] = useState(false)
  const valueInput = useRef<HTMLInputElement>(null)

  const rows = useMemo(() => vaultRows(st?.refs ?? []), [st])
  const visible = useMemo(() => filterVaultRows(rows, tab, query), [rows, tab, query])
  const counts = useMemo(() => Object.fromEntries((['all', ...VAULT_NAMESPACES] as const).map((n) => [n, n === 'all' ? rows.length : rows.filter((r) => r.namespace === n).length])), [rows])

  const revealGen = useRef(0)
  const revealCtls = useRef<Set<AbortController>>(new Set())

  const hideAll = useCallback(() => {
    revealGen.current += 1
    for (const ctl of revealCtls.current) ctl.abort()
    revealCtls.current.clear()
    setShown({})
    setBusy((b) => (b === 'form' ? b : null))
  }, [])
  // The countdown: a tick a second while anything is shown, each value dropped when its 15 seconds are up.
  const anyShown = Object.keys(shown).length > 0
  useEffect(() => {
    if (!anyShown) return
    const t = setInterval(() => {
      const at = Date.now()
      setNow(at)
      setShown((s) => {
        const kept = Object.fromEntries(Object.entries(s).filter(([, v]) => v.until > at))
        return Object.keys(kept).length === Object.keys(s).length ? s : kept
      })
    }, 1000)
    return () => clearInterval(t)
  }, [anyShown])
  // Hidden the moment the tab is, and gone when the page leaves.
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') hideAll() }
    document.addEventListener('visibilitychange', onHide)
    return () => { document.removeEventListener('visibilitychange', onHide); hideAll() }
  }, [hideAll])

  async function onReveal(ns: VaultNamespace, slug: string, ref: string) {
    const gen = revealGen.current
    const ctl = new AbortController()
    revealCtls.current.add(ctl)
    setBusy(ref); setNote(null)
    try {
      const r = await reveal(ns, slug, ctl.signal)
      if (ctl.signal.aborted || revealGen.current !== gen || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
      setBusy(null)
      if (!r.ok) { if (!r.aborted) setNote({ kind: 'error', text: sentence(r.error) }); return }
      const at = Date.now()
      setNow(at)
      setShown((s) => ({ ...s, [ref]: { value: r.result.value, until: at + REVEAL_SECONDS * 1000 } }))
    } finally {
      revealCtls.current.delete(ctl)
    }
  }

  async function onCopy(ns: VaultNamespace, slug: string, ref: string) {
    setNote(null)
    let value = shown[ref]?.value
    if (!value) {
      const gen = revealGen.current
      const ctl = new AbortController()
      revealCtls.current.add(ctl)
      setBusy(ref)
      try {
        const r = await reveal(ns, slug, ctl.signal)
        if (ctl.signal.aborted || revealGen.current !== gen || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
        setBusy(null)
        if (!r.ok) { if (!r.aborted) setNote({ kind: 'error', text: sentence(r.error) }); return }
        value = r.result.value
      } finally {
        revealCtls.current.delete(ctl)
      }
    }
    setNote(await copyText(value) ? { kind: 'ok', text: `Copied ${ref}.` } : { kind: 'error', text: 'The browser refused the clipboard.' })
  }

  async function onDelete(ns: VaultNamespace, slug: string, ref: string) {
    setBusy(ref); setNote(null)
    const r = await send('DELETE', secretPath(ns, slug))
    setBusy(null); setConfirm(null)
    if (!r.ok) { setNote({ kind: 'error', text: sentence(r.error) }); return }
    setShown((s) => drop(s, ref))
    onVault(ref, false)
    setNote({ kind: 'ok', text: `Removed ${ref}.` })
  }

  function onRotate(ns: VaultNamespace, slug: string) {
    setForm({ namespace: ns, slug, value: '' })
    setShowValue(false)
    setNote(null)
    valueInput.current?.focus()
  }

  async function onSave() {
    const ref = vaultRef(form.namespace, form.slug.trim())
    setBusy('form'); setNote(null)
    const r = await send<VaultStored>('POST', SECRETS_API, { namespace: form.namespace, slug: form.slug.trim(), value: form.value })
    setBusy(null)
    // The value leaves the page's state whatever the answer: it is typed again rather than kept.
    setForm((f) => ({ ...f, value: '' }))
    setShowValue(false)
    if (!r.ok) { setNote({ kind: 'error', text: sentence(r.error) }); return }
    setShown((s) => drop(s, ref))
    onVault(r.result.secret_ref, true)
    setNote({ kind: 'ok', text: `Saved ${r.result.secret_ref}${r.result.hint ? ` (••••${r.result.hint})` : ''}.` })
  }

  async function onSops() {
    setNote(await copyText(sopsTemplate(st?.refs ?? [])) ? { kind: 'ok', text: 'Copied the SOPS template: key names only, no value.' } : { kind: 'error', text: 'The browser refused the clipboard.' })
  }

  return (
    <div className="vw" data-testid="vault-workspace">
      <div className="vw-bar" data-testid="vault-backends-bar">
        <div className="vw-backends" role="list" aria-label="Vault backends">
          {BACKENDS.map((b) => {
            const on = st?.backend === b
            return (
              <div key={b} role="listitem" className={`vw-be${on ? ' on' : ''}`} data-backend={b}>
                <b>{VAULT_BACKEND_LABELS[b]}</b>
                <span className={`wb-tag${on && b !== 'disabled' ? ' ok' : ''}`}>{on ? (b === 'disabled' ? 'in use · off' : st!.writable ? 'in use · writable' : 'in use · read-only') : st ? 'not used' : '—'}</span>
              </div>
            )
          })}
        </div>
        <div className="vw-ext">
          <span className="vw-sops" data-testid="vault-sops-posture"><FileLock size={13} aria-hidden="true" /><b>SOPS (age)</b><small className="muted">GitOps bundles are encrypted in their repository and not read by this page.</small></span>
          {([['OpenBao UI', links.openbao], ['Vaultwarden', links.vaultwarden]] as const).map(([label, href]) => href
            ? <a key={label} className="btn sm" href={href} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} aria-hidden="true" />{label}</a>
            : <span key={label} className="vw-ext-off muted" title="Set its NEXT_PUBLIC_*_URL to link it">{label}: Not configured</span>)}
        </div>
      </div>

      {vault.state === 'off' && <p className="needs"><strong>Not connected.</strong> Loop control is off, so the vault&apos;s backend cannot be read.</p>}
      {vault.state === 'signed_out' && <p className="needs">Sign in to read the vault&apos;s status.</p>}
      {vault.state === 'viewer' && <p className="needs" role="status"><strong>An admin&apos;s.</strong> The vault&apos;s status is shown to admins (lab-admins) only.</p>}
      {vault.state === 'on' && !st && <p className="needs">The vault cannot be read: {vault.note ?? 'loop-engine could not be reached'}.</p>}
      {st?.backend === 'disabled' && <p className="needs">The vault is disabled: keys are named by openbao: or env: references only.</p>}

      <div className="vw-tools">
        <div className="vw-tabs" role="tablist" aria-label="Vault namespaces">
          {(['all', ...VAULT_NAMESPACES] as const).map((n) => (
            <button key={n} type="button" role="tab" aria-selected={tab === n} className={`vw-tab${tab === n ? ' on' : ''}`} data-ns={n} onClick={() => setTab(n)}>
              {NS_LABELS[n]}<span className="vw-count">{counts[n]}</span>
            </button>
          ))}
        </div>
        <label className="vw-search"><Search size={13} aria-hidden="true" /><input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search references" aria-label="Search references" spellCheck={false} autoComplete="off" /></label>
        <button type="button" className="btn sm" onClick={onSops} data-testid="vault-sops-copy" title="Copies key names and the sops -e command; never a value"><FileLock size={13} aria-hidden="true" />Copy SOPS template</button>
      </div>

      {note && <p className={`wb-note ${note.kind}`} role={note.kind === 'error' ? 'alert' : 'status'}>{note.text}</p>}

      <div className="vw-table-wrap" data-testid="vault-secret-table">
        <table className="vw-table">
          <thead><tr><th scope="col">Reference</th><th scope="col">Namespace</th><th scope="col">Value</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {visible.length === 0 && <tr><td colSpan={4} className="muted vw-empty">{rows.length ? 'No reference matches.' : st ? 'No secret is held yet.' : 'The vault’s references are shown to admins with the vault connected.'}</td></tr>}
            {visible.map((r) => {
              const s = shown[r.ref]
              const left = s ? Math.max(0, Math.ceil((s.until - now) / 1000)) : 0
              const working = busy === r.ref
              return (
                <tr key={r.ref} data-ref={r.ref}>
                  <td><code>{r.ref}</code></td>
                  <td><span className={`vw-ns vw-ns-${r.namespace}`}>{r.namespace}</span> <span className="muted small">{r.slug}</span></td>
                  <td className="vw-val">
                    {s
                      ? <><code className="vw-plain" data-testid="vault-revealed-value">{s.value}</code><span className="vw-left" aria-live="polite"><Timer size={12} aria-hidden="true" />{left}s</span><button type="button" className="wb-ibtn" aria-label={`Hide ${r.ref}`} title="Hide" onClick={() => setShown((x) => drop(x, r.ref))}><EyeOff size={14} aria-hidden="true" /></button></>
                      : <span className="vw-mask" aria-label="masked">{MASK}</span>}
                  </td>
                  <td className="vw-acts">
                    {!s && <button type="button" className="btn sm" disabled={!live || working} onClick={() => onReveal(r.namespace, r.slug, r.ref)} title="Reveal for 15 seconds (audited)"><Eye size={13} aria-hidden="true" />Reveal</button>}
                    <button type="button" className="wb-ibtn" disabled={!live || working} aria-label={`Copy ${r.ref}`} title="Copy the value" onClick={() => onCopy(r.namespace, r.slug, r.ref)}><Copy size={14} aria-hidden="true" /></button>
                    <button type="button" className="wb-ibtn" disabled={!writable || working} aria-label={`Rotate ${r.ref}`} title="Rotate / edit" onClick={() => onRotate(r.namespace, r.slug)}><RotateCw size={14} aria-hidden="true" /></button>
                    {confirm === r.ref
                      ? <span className="vw-confirm"><span className="small">Delete?</span><button type="button" className="btn sm danger" disabled={working} onClick={() => onDelete(r.namespace, r.slug, r.ref)}><Check size={13} aria-hidden="true" />Delete</button><button type="button" className="wb-ibtn" aria-label="Keep it" onClick={() => setConfirm(null)}><X size={14} aria-hidden="true" /></button></span>
                      : <button type="button" className="wb-ibtn x" disabled={!writable || working} aria-label={`Delete ${r.ref}`} title="Delete" onClick={() => setConfirm(r.ref)}><Trash2 size={14} aria-hidden="true" /></button>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <form className="vw-form" data-testid="vault-secret-form" onSubmit={(e) => { e.preventDefault(); if (writable && form.slug.trim() && form.value) void onSave() }}>
        <h3><KeyRound size={14} aria-hidden="true" />Add or update a secret</h3>
        <div className="vw-frow">
          <label className="wb-fld"><span>Namespace</span>
            <select value={form.namespace} onChange={(e) => setForm((f) => ({ ...f, namespace: e.target.value as VaultNamespace }))} disabled={!writable}>
              {(['credentials', 'providers', 'connectors'] as const).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="wb-fld"><span>Slug</span><input value={form.slug} maxLength={64} onChange={(e) => setForm((f) => ({ ...f, slug: e.target.value.toLowerCase() }))} placeholder="proxmox-root" spellCheck={false} autoCapitalize="none" autoComplete="off" disabled={!writable} /></label>
          <label className="wb-fld vw-secret"><span>Value</span>
            <span className="vw-secret-in">
              <input ref={valueInput} type={showValue ? 'text' : 'password'} value={form.value} onChange={(e) => setForm((f) => ({ ...f, value: e.target.value }))} placeholder="Paste or generate" spellCheck={false} autoCapitalize="none" autoComplete="new-password" disabled={!writable} />
              <button type="button" className="wb-ibtn" aria-label={showValue ? 'Hide the value' : 'Show the value'} onClick={() => setShowValue((v) => !v)} disabled={!writable}>{showValue ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}</button>
            </span>
          </label>
        </div>
        <div className="vw-frow vw-fbtns">
          <button type="button" className="btn sm" disabled={!writable} onClick={() => setForm((f) => ({ ...f, value: generatePassword() }))} data-testid="vault-generate"><WandSparkles size={13} aria-hidden="true" />Generate 32-char password</button>
          <button type="submit" className="btn sm primary" disabled={!writable || busy === 'form' || !form.slug.trim() || !form.value}><Lock size={13} aria-hidden="true" />Save to vault</button>
          <span className="muted small"><ShieldCheck size={12} aria-hidden="true" /> Stored by the write-only route; a reveal is human-only, admin-only and recorded.</span>
        </div>
      </form>
    </div>
  )
}
