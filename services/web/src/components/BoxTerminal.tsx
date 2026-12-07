'use client'
// Spec 0058: a running box's interactive terminal, on /agents' Box tab behind HUB_ENABLE_BOX_TTY. On mount it opens a
// session (POST .../tty, the screen's size), then long-polls its output (GET .../tty/<session>?after&wait_ms=2000) and
// writes the bytes to an xterm.js screen; keystrokes are gathered for 20 ms and POSTed as one input, a new size is
// POSTed as cols and rows, and Close (or leaving) DELETEs the session. loop-engine also offers a WebSocket, but a Next
// route handler cannot upgrade a connection, so everything goes through the app's own HTTP routes.
//
// xterm.js touches `window`, so it is loaded only in the browser, by a dynamic import() in the effect; the server never
// evaluates it. If it cannot be loaded, the terminal falls back to plain text and a line input (no dependency at all),
// which is also this component's exit path.
import '@xterm/xterm/css/xterm.css'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Square, TerminalSquare } from 'lucide-react'
import {
  InputBatcher, TTY_WAIT_MS, decodeB64, stripAnsi, textOf, ttyPath, ttySize, ttyStatusLine,
  type WbTtyOutput, type WbTtySession,
} from '@/lib/boxes'
import { send, sentence } from './workbench-api'

type Phase = 'loading' | 'opening' | 'open' | 'closed' | 'error'
type Term = { write(d: Uint8Array | string): void; focus(): void; dispose(): void; cols: number; rows: number; onData(f: (d: string) => void): unknown; onResize(f: (s: { cols: number; rows: number }) => void): unknown }
type Fit = { fit(): void }
const PLAIN_MAX = 64 * 1024
const RETRY_MS = 2000
const DEFAULT_SIZE = { cols: 100, rows: 30 }

/** The screen's colours from the page's theme tokens, so dark and light follow. */
function themeColours(): Record<string, string> {
  if (typeof getComputedStyle !== 'function') return {}
  const css = getComputedStyle(document.documentElement)
  const v = (n: string) => css.getPropertyValue(n).trim()
  const out: Record<string, string> = { background: v('--bg'), foreground: v('--text'), cursor: v('--info'), selectionBackground: v('--accent-soft') }
  return Object.fromEntries(Object.entries(out).filter(([, c]) => c))
}

export function BoxTerminal({ boxId, onClose }: { boxId: string; onClose?: () => void }) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Term | null>(null)
  const batcher = useRef<InputBatcher | null>(null)
  const sid = useRef<string | null>(null)
  const alive = useRef(false)
  const [phase, setPhase] = useState<Phase>('loading')
  const [session, setSession] = useState<WbTtySession | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [plainMode, setPlainMode] = useState(false)
  const [plain, setPlain] = useState('')
  const [line, setLine] = useState('')
  const plainRef = useRef<HTMLPreElement>(null)

  const close = useCallback(async () => {
    alive.current = false
    const id = sid.current
    sid.current = null
    if (!id) return
    await batcher.current?.flush()
    batcher.current?.dispose()
    const r = await send<{ session: WbTtySession }>('DELETE', ttyPath(boxId, id))
    if (r.ok) setSession(r.result.session)
    setPhase('closed')
  }, [boxId])

  useEffect(() => {
    let cancelled = false
    let ro: ResizeObserver | null = null
    let resizeTimer: ReturnType<typeof setTimeout> | null = null
    const decoder = new TextDecoder()
    const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
    ;(async () => {
      let t: Term | null = null
      let fit: Fit | null = null
      try {
        const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')])
        if (cancelled || !host.current) return
        const x = new Terminal({ cursorBlink: true, fontSize: 12.5, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', scrollback: 2000, theme: themeColours() })
        const f = new FitAddon()
        x.loadAddon(f)
        x.open(host.current)
        f.fit()
        t = x as unknown as Term
        fit = f
        term.current = t
      } catch {
        if (cancelled) return
        setPlainMode(true)
      }
      setPhase('opening')
      const size = (t && ttySize(t.cols, t.rows)) || DEFAULT_SIZE
      const r = await send<{ session: WbTtySession }>('POST', ttyPath(boxId), size)
      if (cancelled) {
        if (r.ok) void send('DELETE', ttyPath(boxId, r.result.session.session_id))
        return
      }
      if (!r.ok) { setError(sentence(r.error)); setPhase('error'); return }
      const id = r.result.session.session_id
      sid.current = id
      alive.current = true
      setSession(r.result.session)
      setPhase('open')
      const b = new InputBatcher(async (input) => {
        const s = await send<{ session: WbTtySession }>('POST', ttyPath(boxId, id), { input })
        if (s.ok) setSession(s.result.session)
        else if (alive.current) setNote(sentence(s.error))
      })
      batcher.current = b
      if (t) {
        t.onData((d) => b.push(d))
        t.onResize(({ cols, rows }) => {
          if (resizeTimer) clearTimeout(resizeTimer)
          resizeTimer = setTimeout(() => {
            const sz = ttySize(cols, rows)
            if (sz && alive.current) void send<{ session: WbTtySession }>('POST', ttyPath(boxId, id), sz).then((s) => { if (s.ok) setSession(s.result.session) })
          }, 150)
        })
        if (typeof ResizeObserver === 'function' && host.current && fit) {
          const ff = fit
          ro = new ResizeObserver(() => { try { ff.fit() } catch { /* a hidden screen has no size */ } })
          ro.observe(host.current)
        }
        t.focus()
      }
      let offset = 0
      while (!cancelled && alive.current) {
        const p = await send<WbTtyOutput>('GET', `${ttyPath(boxId, id)}?after=${offset}&wait_ms=${TTY_WAIT_MS}`)
        if (cancelled || !alive.current) break
        if (!p.ok) {
          setNote(sentence(p.error))
          if (p.status === 404 || p.status === 409 || p.status === 401 || p.status === 403) { alive.current = false; setPhase('closed'); break }
          await wait(RETRY_MS)
          continue
        }
        setNote(p.result.truncated ? 'Some earlier output was dropped before it was read.' : null)
        const bytes = decodeB64(p.result.output_b64)
        if (bytes.length) {
          if (term.current) term.current.write(bytes)
          else setPlain((old) => (old + stripAnsi(textOf(bytes, decoder))).slice(-PLAIN_MAX))
        }
        offset = p.result.next_offset
        setSession(p.result.session)
        if (p.result.closed) { alive.current = false; sid.current = null; setPhase('closed'); break }
      }
    })()
    return () => {
      cancelled = true
      alive.current = false
      if (resizeTimer) clearTimeout(resizeTimer)
      ro?.disconnect()
      const id = sid.current
      sid.current = null
      batcher.current?.dispose()
      batcher.current = null
      if (id) void send('DELETE', ttyPath(boxId, id))
      term.current?.dispose()
      term.current = null
    }
  }, [boxId])

  useEffect(() => { plainRef.current?.scrollTo({ top: plainRef.current.scrollHeight }) }, [plain])

  const open = phase === 'open'
  return (
    <section className="bxt" aria-label="Interactive box terminal">
      <div className="bxt-bar">
        <span className={`bxt-phase p-${phase}`}><TerminalSquare size={13} aria-hidden="true" />{phase === 'loading' ? 'Loading terminal…' : phase === 'opening' ? 'Opening session…' : phase === 'error' ? 'Not opened' : ttyStatusLine(session)}</span>
        <div className="bxw-acts">
          <button type="button" className="btn sm danger" disabled={!open} onClick={() => { void close() }}><Square size={13} aria-hidden="true" />Close session</button>
          {onClose && <button type="button" className="btn sm" onClick={onClose}>Hide</button>}
        </div>
      </div>
      {error && <p className="wb-note error" role="alert">{error}</p>}
      {note && <p className="wb-hint" role="status">{note}</p>}
      {plainMode ? (
        <>
          <pre ref={plainRef} className="bxt-plain" aria-label="Terminal output (plain text)" aria-live="polite" tabIndex={0}>{plain}</pre>
          <form className="bxw-term" onSubmit={(e) => { e.preventDefault(); batcher.current?.push(`${line}\r`); setLine('') }}>
            <span aria-hidden="true">&gt;</span>
            <input value={line} onChange={(e) => setLine(e.target.value)} disabled={!open} spellCheck={false} autoCapitalize="none" autoComplete="off" aria-label="Terminal input: a line, sent with Enter" />
            <button type="submit" className="btn sm" disabled={!open}>Send</button>
            <button type="button" className="btn sm" disabled={!open} onClick={() => batcher.current?.push('\x03')} title="Send Ctrl-C">^C</button>
          </form>
        </>
      ) : (
        <div ref={host} className="bxt-screen" role="group" aria-label="Terminal screen: click or Tab here to type into the box" onClick={() => term.current?.focus()} />
      )}
    </section>
  )
}
