'use client'
// Spec 0045: the key part of /connect's provider and connector forms. With loop-engine's secret vault writable, a plain
// API Key / Token password field: the form's Save & Test sends it once to /api/v1/workbench/secrets, clears it at once
// and saves the row with the vault:<namespace>/<slug> reference it got back. A key already in the vault shows as a green
// "Key saved in vault" pill with Replace and Remove. A custom openbao: or env: reference stays possible under a shut
// Advanced disclosure. With the vault off, an honest note and the reference inputs as before. The key is never shown,
// stored in the page's state longer than the request, or sent anywhere but the app's own route.
import { useState } from 'react'
import { Eye, EyeOff, KeyRound, LockKeyhole, ShieldCheck } from 'lucide-react'
import type { VaultView } from '@/lib/vault'

export interface VaultKeyProps {
  vault: VaultView
  /** The vault reference this form's row would get, vault:<namespace>/<slug>, for the saved pill. */
  stored: boolean
  storedRef: string
  keyHint: string
  value: string
  onValue: (v: string) => void
  secretRef: string
  onSecretRef: (v: string) => void
  onKeyHint: (v: string) => void
  onReplace: () => void
  onRemove: () => void
  busy: boolean
  refPlaceholder: string
  /** The callout's rule when the vault cannot take a key: raw keys are never stored, and what a reference may name. */
  rule: string
}

/** Whether a form can take a key typed into it: the vault read and writable. */
export const vaultWritable = (v: VaultView) => v.state === 'on' && Boolean(v.status?.writable)

export function VaultKeyField(p: VaultKeyProps) {
  const [show, setShow] = useState(false)
  const writable = vaultWritable(p.vault)
  const refInputs = (
    <div className="wb-frow">
      <label className="wb-fld"><span>Secret Ref</span><input value={p.secretRef} maxLength={140} onChange={(e) => p.onSecretRef(e.target.value)} placeholder={p.refPlaceholder} spellCheck={false} autoCapitalize="none" autoComplete="off" /></label>
      <label className="wb-fld"><span>Key Hint (masked, optional)</span><input value={p.keyHint} maxLength={16} onChange={(e) => p.onKeyHint(e.target.value)} placeholder="••••7Q2f" spellCheck={false} autoComplete="off" /></label>
    </div>
  )
  if (!writable) {
    const backend = p.vault.status?.backend ?? 'disabled'
    return (
      <>
        <p className="vault-off muted"><LockKeyhole size={13} aria-hidden="true" /> {p.vault.status
          ? `The secret vault is off on this server (backend: ${backend}); name where the key is kept instead.`
          : p.vault.state === 'on'
            ? `The secret vault cannot be read${p.vault.note ? ` (${p.vault.note})` : ''}; name where the key is kept instead.`
            : 'The secret vault is not reachable from this page (loop control off or signed out); name where the key is kept instead.'}</p>
        {refInputs}
        <p className="wb-note info wb-callout"><ShieldCheck size={16} aria-hidden="true" /><span><strong>{p.rule}</strong> A key hint shows at most 6 letters or digits. Text that looks like a key is refused here and by loop-engine.</span></p>
      </>
    )
  }
  return (
    <>
      <div className="vault-key">
        {p.stored ? (
          <div className="vault-saved">
            <span className="vault-pill"><KeyRound size={13} aria-hidden="true" />Key saved in vault</span>
            <code className="muted">{p.storedRef}</code>{p.keyHint && <span className="wb-hintkey">{p.keyHint}</span>}
            <span className="vault-acts">
              <button type="button" className="btn sm" disabled={p.busy} onClick={p.onReplace}>Replace key</button>
              <button type="button" className="btn sm danger" disabled={p.busy} onClick={p.onRemove}>{p.busy ? 'Removing…' : 'Remove key'}</button>
            </span>
          </div>
        ) : (
          <label className="wb-fld">
            <span>API Key / Token</span>
            <span className="vault-pw">
              <input type={show ? 'text' : 'password'} autoComplete="new-password" value={p.value} maxLength={8192} spellCheck={false} autoCapitalize="none" autoCorrect="off"
                onChange={(e) => p.onValue(e.target.value)} placeholder="Paste the key; it goes straight to the vault" aria-describedby="vault-key-note" />
              <button type="button" className="wb-ibtn" aria-label={show ? 'Hide the key' : 'Show the key'} aria-pressed={show} onClick={() => setShow(!show)}>{show ? <EyeOff size={15} aria-hidden="true" /> : <Eye size={15} aria-hidden="true" />}</button>
            </span>
          </label>
        )}
        <small id="vault-key-note" className="muted">Kept in the {p.vault.status?.backend === 'k8s-secret' ? 'Kubernetes Secret' : p.vault.status?.backend === 'openbao' ? 'OpenBao' : 'local'} vault, write-only: loop-engine reads it at the call, the row keeps only <code>{p.storedRef}</code> and the last 4 characters. It is never shown again.</small>
      </div>
      <details className="vault-adv">
        <summary>Advanced: custom openbao: or env: reference</summary>
        {refInputs}
        <p className="muted small">Leave the key field empty to keep this reference; a key saved above replaces it.</p>
      </details>
    </>
  )
}
