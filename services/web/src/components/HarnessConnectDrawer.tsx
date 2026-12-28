'use client'

// SPEC-0130: the universal harness Connect drawer. One accessible dialog (the shared Spec 0098 <Modal>: Escape and
// backdrop close it, focus is trapped and restored, nothing stays over the page once it is closed) with five ways to
// sign a harness in on the agent box: the 1-click sign-in broker (default), a browser terminal, the box's desktop, an
// optional vault-backed API key and a copyable SSH command.
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Check, Copy, ExternalLink, KeyRound, Monitor, PlugZap, TerminalSquare, Terminal } from 'lucide-react'
import { Modal } from '@/components/ui/Modal'
import {
  ACTION_HEADERS,
  DEFAULT_CONNECT_LINKS,
  STATE_LABEL,
  connectOptions,
  isTerminalState,
  safeAuthUrl,
  type AuthSessionView,
  type ConnectLinks,
  type ConnectOption,
  type ConnectOptionId,
} from '@/lib/harness-connect'

const ICONS: Record<ConnectOptionId, typeof PlugZap> = {
  oauth: PlugZap,
  terminal: TerminalSquare,
  desktop: Monitor,
  'api-key': KeyRound,
  ssh: Terminal,
}
const POLL_MS = 2000

export interface HarnessConnectTarget {
  pack_id: string
  name: string
}

function CopyButton({ text, label, testId, disabled }: { text: string; label: string; testId: string; disabled?: boolean }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number | null>(null)
  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current) }, [])
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1600)
    } catch {
      setCopied(false)
    }
  }
  return (
    <button type="button" className="btn sm ghost shrink-0" onClick={copy} disabled={disabled} data-testid={testId} aria-label={label}>
      {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
    </button>
  )
}

function CommandLine({ command, testId, disabled }: { command: string; testId: string; disabled?: boolean }) {
  return (
    <div className="mt-2 flex min-w-0 items-center gap-2 rounded border border-[var(--border)] px-2 py-1">
      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all text-xs" data-testid={`${testId}-text`}>{command}</code>
      <CopyButton text={command} label={`Copy command: ${command}`} testId={`${testId}-copy`} disabled={disabled} />
    </div>
  )
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  try { return (await res.json()) as Record<string, unknown> } catch { return {} }
}

function OAuthBroker({ harness }: { harness: string }) {
  const [session, setSession] = useState<AuthSessionView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')

  const start = async () => {
    setBusy(true)
    setError(null)
    setSession(null)
    try {
      const res = await fetch('/api/v1/harnesses/connect', { method: 'POST', headers: ACTION_HEADERS, body: JSON.stringify({ harness }), cache: 'no-store' })
      const body = await readJson(res)
      if (res.ok && body.session) setSession(body.session as AuthSessionView)
      else setError(typeof body.error === 'string' ? body.error : `The sign-in broker is unavailable (HTTP ${res.status}).`)
    } catch {
      setError('The sign-in broker could not be reached.')
    } finally {
      setBusy(false)
    }
  }

  const sessionId = session?.session_id
  const done = session ? isTerminalState(session.state) : true
  useEffect(() => {
    if (!sessionId || done) return
    const controller = new AbortController()
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/v1/harnesses/connect/${sessionId}`, { headers: { 'x-central-hub-action': '1' }, cache: 'no-store', signal: controller.signal })
        const body = await readJson(res)
        if (res.ok && body.session) setSession(body.session as AuthSessionView)
        else if (res.status === 404) setSession((s) => (s ? { ...s, state: 'expired', auth_url: null, expires_in_s: 0 } : s))
      } catch { /* the next tick tries again */ }
    }, POLL_MS)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [sessionId, done])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!session) return
    const pasted = code.trim()
    setCode('') // the code leaves the page's state at once
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/v1/harnesses/connect/${session.session_id}`, { method: 'POST', headers: ACTION_HEADERS, body: JSON.stringify({ code: pasted }), cache: 'no-store' })
      const body = await readJson(res)
      if (res.ok && body.session) setSession(body.session as AuthSessionView)
      else setError(typeof body.error === 'string' ? body.error : `The code was not accepted (HTTP ${res.status}).`)
    } catch {
      setError('The code could not be sent.')
    } finally {
      setBusy(false)
    }
  }

  const url = safeAuthUrl(session?.auth_url)
  return (
    <div className="mt-2 grid gap-2" data-testid="harness-connect-oauth-flow">
      {(!session || done) && (
        <button type="button" className="btn sm primary w-fit" onClick={start} disabled={busy} data-testid="harness-connect-oauth-start">
          <PlugZap size={14} aria-hidden="true" /> {session ? 'Start again' : 'Start sign-in'}
        </button>
      )}
      {session && (
        <p role="status" className="m-0 text-xs" data-testid="harness-connect-oauth-state" data-state={session.state}>
          {STATE_LABEL[session.state]}
          {session.error ? ` ${session.error}` : ''}
          {!done && session.expires_in_s > 0 ? ` · ${session.expires_in_s} s left` : ''}
        </p>
      )}
      {url && session?.state === 'awaiting_code' && (
        <>
          <a href={url} target="_blank" rel="noopener noreferrer" className="btn sm w-fit" data-testid="harness-connect-oauth-url">
            <ExternalLink size={14} aria-hidden="true" /> Open sign-in page
          </a>
          <form onSubmit={submit} className="flex min-w-0 flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={`oauth-code-${harness}`}>One-time code</label>
            <input
              id={`oauth-code-${harness}`}
              type="password"
              autoComplete="one-time-code"
              spellCheck={false}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Paste the one-time code"
              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-transparent px-2 py-1 text-xs"
              data-testid="harness-connect-oauth-code"
            />
            <button type="submit" className="btn sm primary" disabled={busy || code.trim().length < 4} data-testid="harness-connect-oauth-submit">Submit code</button>
          </form>
        </>
      )}
      {error && <p role="alert" className="m-0 text-xs text-amber-500" data-testid="harness-connect-oauth-error">{error}</p>}
    </div>
  )
}

function OptionCard({ option, harness }: { option: ConnectOption; harness: string }) {
  const Icon = ICONS[option.id]
  const pricey = option.id === 'api-key'
  return (
    <li className="rounded-md border border-[var(--border)] p-3" data-testid={`harness-connect-option-${option.id}`} data-available={option.available}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon size={16} aria-hidden="true" />
        <h3 className="m-0 text-sm font-semibold">{option.title}</h3>
        <span
          className={`rounded-full border px-2 py-0.5 text-[11px] ${pricey ? 'border-amber-500/50 text-amber-500' : option.id === 'oauth' ? 'border-emerald-500/50 text-emerald-500' : 'border-[var(--border)] text-[var(--muted)]'}`}
          data-testid={`harness-connect-badge-${option.id}`}
        >
          {option.badge}
        </span>
      </div>
      <p className="muted m-0 mt-1 text-xs">{option.summary}</p>
      {!option.available && option.unavailableReason && (
        <p className="muted m-0 mt-1 text-xs italic" data-testid={`harness-connect-unavailable-${option.id}`}>{option.unavailableReason}</p>
      )}
      {option.id === 'oauth' && option.available && <OAuthBroker harness={harness} />}
      {(option.id === 'terminal' || option.id === 'desktop' || option.id === 'api-key') && option.href && (
        <a
          href={option.href}
          {...(option.href.startsWith('https://') ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          className="btn sm mt-2 w-fit"
          data-testid={`harness-connect-link-${option.id}`}
        >
          <ExternalLink size={14} aria-hidden="true" />
          {option.id === 'terminal' ? 'Open terminal' : option.id === 'desktop' ? 'Open VM desktop' : 'Add an API key'}
        </a>
      )}
      {option.id === 'terminal' && option.command && <CommandLine command={option.command} testId="harness-connect-terminal-cmd" />}
      {option.id === 'ssh' && option.command && (
        <CommandLine command={option.command} testId="harness-connect-ssh-cmd" />
      )}
    </li>
  )
}

export function HarnessConnectDrawer({
  target,
  links = DEFAULT_CONNECT_LINKS,
  onClose,
}: {
  target: HarnessConnectTarget | null
  links?: ConnectLinks
  onClose: () => void
}) {
  const close = useCallback(() => onClose(), [onClose])
  if (!target) return null
  const options = connectOptions(target.pack_id, links)
  return (
    <Modal
      open
      onClose={close}
      title={`Connect ${target.name}`}
      subtitle="Five ways to sign in on the agent box. The 1-click sign-in is the default."
      icon={<PlugZap size={18} />}
      size="lg"
      testId="harness-connect-drawer"
      closeLabel={`Close Connect ${target.name}`}
    >
      <ol className="m-0 grid list-none gap-2 p-0" aria-label={`Ways to connect ${target.name}`}>
        {options.map((o) => <OptionCard key={o.id} option={o} harness={target.pack_id} />)}
      </ol>
    </Modal>
  )
}
