'use client'
// Spec 0066: the top bar's Pin mode, on every page (the shell mounts it beside the theme toggle). With Pin on, pointing at
// any element of the page outlines its box (dashed, in the accent) with a small label (route · test id, section heading
// or tag), and a click opens a popover by the click: a one-line note and a severity (Fix, Replace, Remove, Idea). Saving
// leaves a numbered badge on that spot, kept in this browser across routes (feedback-pins.ts, PINS_KEY). The Pins drawer
// lists every pin of every page, jumps to or deletes one, and copies a Markdown brief or downloads JSON to hand an agent.
// While Pin is on the page's own clicks are held (captured, not passed on); Escape or the button turns it off. The
// overlay's own parts carry data-pin-ui and are never pinned. Nothing is sent anywhere by itself.
// Spec 0067: a click also measures the element (its size and viewport place, computed font size and colours, test id),
// shown in the popover and the drawer and kept with the pin. The drawer copies the brief as Markdown or JSON, and Send to
// /work posts one pin as a task to the app's own task route when the layout says this viewer may create one (loop
// control on, an admin); otherwise the button is off and says why.
import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Braces, ClipboardCopy, Download, MapPin, MapPinned, Send, Trash2, X } from 'lucide-react'
import { PINS_KEY, PIN_TASK_API, SEVERITIES, addPin, cssIdent, describe, formatGeometry, parsePins, pinTaskBody, pinsBrief, pinsJson, removePin, type ElementInfo, type Pin, type PinGeometry, type Severity } from '@/lib/feedback-pins'
import { send, sentence } from './workbench-api'

const UI = '[data-pin-ui]'
const JUMP_KEY = 'central-hub-pin-jump'

/** What names an element: its own or nearest test id, its id, the heading of the section it is in, its tag and classes. */
function info(el: Element): ElementInfo {
  const t = el.closest('[data-testid]')
  const sec = el.closest('section, article, aside, [role="region"], main')
  const h = sec?.querySelector('h1, h2, h3')
  const own = el.matches('button, a, h1, h2, h3, h4, label') ? (el.textContent ?? '').trim() : ''
  return {
    tag: el.tagName.toLowerCase(), testid: t?.getAttribute('data-testid') ?? null, id: el.id || null,
    heading: (h?.textContent ?? '').trim() || null, classes: Array.from(el.classList).filter((c) => !c.startsWith('pin-')).slice(0, 2), text: own || null,
  }
}

/** A selector that finds the element again: its id or test id when unique, else a chain of :nth-of-type steps up to the
 *  nearest ancestor that has one (or main). */
function selectorOf(el: Element): string {
  const unique = (s: string) => { try { return document.querySelectorAll(s).length === 1 } catch { return false } }
  const anchor = (e: Element): string | null => {
    if (e.id && unique(`#${cssIdent(e.id)}`)) return `#${cssIdent(e.id)}`
    const t = e.getAttribute('data-testid')
    if (t && unique(`[data-testid="${t.replace(/"/g, '\\"')}"]`)) return `[data-testid="${t.replace(/"/g, '\\"')}"]`
    return e.tagName === 'MAIN' ? 'main' : null
  }
  const steps: string[] = []
  for (let e: Element | null = el, d = 0; e && d < 14; e = e.parentElement, d++) {
    const a = anchor(e)
    if (a) { steps.unshift(a); break }
    const parent: Element | null = e.parentElement
    const tag = e.tagName.toLowerCase()
    const same = parent ? Array.from(parent.children).filter((c) => c.tagName === e!.tagName) : []
    steps.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(e) + 1})` : tag)
    if (!parent || parent === document.body) break
  }
  return steps.join(' > ')
}

/** Spec 0067: the element's box and computed style. The background is the first one painted, from the element up. */
function measure(el: Element): PinGeometry {
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  let background = ''
  for (let e: Element | null = el; e && !background; e = e.parentElement) {
    const b = getComputedStyle(e).backgroundColor
    if (b && b !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(b)) background = b
  }
  return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top), fontSize: cs.fontSize, color: cs.color, background, testid: el.closest('[data-testid]')?.getAttribute('data-testid') ?? null }
}

function findPin(p: Pin): { x: number; y: number; el: Element | null } {
  let el: Element | null = null
  try { el = p.selector ? document.querySelector(p.selector) : null } catch { el = null }
  if (el) { const r = el.getBoundingClientRect(); if (r.width || r.height) return { x: r.left + window.scrollX + r.width * p.fx, y: r.top + window.scrollY + r.height * p.fy, el } }
  return { x: p.px, y: p.py, el: null }
}

function save(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

interface Draft { x: number; y: number; selector: string; label: string; fx: number; fy: number; px: number; py: number; geom: PinGeometry }
type Sent = { kind: 'busy' } | { kind: 'ok'; task: string } | { kind: 'error'; text: string }
const SEND_OFF = 'Send to /work needs loop control on and an admin signed in; copy the Markdown or JSON instead.'

export function PinFeedbackOverlay({ canSendTasks = false }: { canSendTasks?: boolean }) {
  const route = usePathname() ?? '/'
  const [on, setOn] = useState(false)
  const [pins, setPins] = useState<Pin[]>([])
  const [drawer, setDrawer] = useState(false)
  const [hl, setHl] = useState<{ top: number; left: number; width: number; height: number; label: string } | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [note, setNote] = useState('')
  const [sev, setSev] = useState<Severity>('Fix')
  const [copied, setCopied] = useState<'md' | 'json' | null>(null)
  const [sent, setSent] = useState<Record<string, Sent>>({})
  const [, setTick] = useState(0)
  const [mounted, setMounted] = useState(false)
  const noteRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setMounted(true)
    const read = () => { try { setPins(parsePins(localStorage.getItem(PINS_KEY))) } catch { /* private window */ } }
    read()
    const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === PINS_KEY) read() }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  const keep = useCallback((next: Pin[]) => { setPins(next); try { localStorage.setItem(PINS_KEY, JSON.stringify(next)) } catch { /* private window or full */ } }, [])

  // Pin mode: outline what is pointed at, take the click, Escape leaves.
  useEffect(() => {
    if (!on) { setHl(null); document.documentElement.removeAttribute('data-pin-mode'); return }
    document.documentElement.setAttribute('data-pin-mode', 'on')
    const target = (e: Event) => { const t = e.target; return t instanceof Element && !t.closest(UI) ? t : null }
    const move = (e: MouseEvent) => {
      const t = target(e)
      if (!t || draft) return
      const r = t.getBoundingClientRect()
      setHl({ top: r.top, left: r.left, width: r.width, height: r.height, label: describe(route, info(t)) })
    }
    const click = (e: MouseEvent) => {
      const t = target(e)
      if (!t) return
      e.preventDefault(); e.stopPropagation()
      const r = t.getBoundingClientRect()
      setDraft({ x: e.clientX, y: e.clientY, selector: selectorOf(t), label: describe(route, info(t)),
        fx: r.width ? (e.clientX - r.left) / r.width : 0.5, fy: r.height ? (e.clientY - r.top) / r.height : 0.5, px: e.pageX, py: e.pageY, geom: measure(t) })
      setNote(''); setSev('Fix')
    }
    const hold = (e: Event) => { if (target(e)) { e.preventDefault(); e.stopPropagation() } }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { if (draft) setDraft(null); else setOn(false) } }
    document.addEventListener('mousemove', move, true)
    document.addEventListener('click', click, true)
    for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'submit']) document.addEventListener(t, hold, true)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('mousemove', move, true)
      document.removeEventListener('click', click, true)
      for (const t of ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick', 'submit']) document.removeEventListener(t, hold, true)
      document.removeEventListener('keydown', key)
      document.documentElement.removeAttribute('data-pin-mode')
    }
  }, [on, route, draft])

  useEffect(() => { if (draft) noteRef.current?.focus() }, [draft])
  // Badges follow the page's layout: redraw on a resize and once the route's page has drawn.
  useEffect(() => {
    const bump = () => setTick((t) => t + 1)
    window.addEventListener('resize', bump)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(bump)
    ro?.observe(document.body)
    const t = setTimeout(bump, 400)
    return () => { window.removeEventListener('resize', bump); ro?.disconnect(); clearTimeout(t) }
  }, [route])
  // A jump from the drawer to another page lands here: scroll to the pin and flash it.
  useEffect(() => {
    let id: string | null = null
    try { id = sessionStorage.getItem(JUMP_KEY) } catch { /* none */ }
    if (!id) return
    const p = pins.find((x) => x.id === id && x.route === route)
    if (!p) return
    try { sessionStorage.removeItem(JUMP_KEY) } catch { /* none */ }
    const t = setTimeout(() => { const at = findPin(p); window.scrollTo({ top: Math.max(0, at.y - window.innerHeight / 3), behavior: 'smooth' }); document.getElementById(`pinb-${p.id}`)?.classList.add('flash') }, 300)
    return () => clearTimeout(t)
  }, [route, pins])

  const commit = () => {
    if (!draft || !note.trim()) return
    keep(addPin(pins, { route, selector: draft.selector, label: draft.label, fx: draft.fx, fy: draft.fy, px: draft.px, py: draft.py, note, severity: sev, geom: draft.geom }, new Date()))
    setDraft(null); setNote('')
  }
  const jump = (p: Pin) => {
    if (p.route === route) { const at = findPin(p); window.scrollTo({ top: Math.max(0, at.y - window.innerHeight / 3), behavior: 'smooth' }); document.getElementById(`pinb-${p.id}`)?.classList.add('flash'); return }
    try { sessionStorage.setItem(JUMP_KEY, p.id) } catch { /* none */ }
    setDrawer(false); window.location.assign(p.route)
  }
  const copy = async (what: 'md' | 'json') => {
    try { await navigator.clipboard.writeText(what === 'md' ? pinsBrief(pins) : pinsJson(pins)); setCopied(what); setTimeout(() => setCopied(null), 1500) } catch { setCopied(null) }
  }
  const toWork = async (p: Pin) => {
    if (!canSendTasks) return
    setSent((m) => ({ ...m, [p.id]: { kind: 'busy' } }))
    const r = await send<{ task: { id: string } }>('POST', PIN_TASK_API, pinTaskBody(p))
    setSent((m) => ({ ...m, [p.id]: r.ok ? { kind: 'ok', task: r.result.task.id } : { kind: 'error', text: sentence(r.error) } }))
  }
  const here = pins.filter((p) => p.route === route)
  const routes = [...new Set(pins.map((p) => p.route))]

  return (
    <>
      <button type="button" className={`tool pin-toggle${on ? ' on' : ''}`} data-pin-ui data-testid="pin-toggle" aria-pressed={on} onClick={() => { setOn(!on); setDraft(null) }}
        aria-label={on ? 'Leave Pin mode' : 'Pin mode: point at anything on the page and leave a note'} title={on ? 'Pin mode on: click an element (Esc leaves)' : 'Pin feedback on this page'}>
        <MapPin size={20} aria-hidden="true" /><span className="pin-word">Pin</span>
      </button>
      <button type="button" className="tool pin-count" data-pin-ui data-testid="pin-drawer-toggle" aria-expanded={drawer} onClick={() => setDrawer(!drawer)} aria-label={`Pins: ${pins.length}`} title="All pins">
        <MapPinned size={20} aria-hidden="true" />{pins.length > 0 && <span className="pin-n">{pins.length}</span>}
      </button>
      {mounted && createPortal(
        <>
          {on && hl && !draft && (
            <div className="pin-hl" data-pin-ui aria-hidden="true" style={{ top: hl.top, left: hl.left, width: hl.width, height: hl.height }}>
              <span className="pin-hl-label">{hl.label}</span>
            </div>
          )}
          {here.map((p) => {
            const at = findPin(p)
            return (
              <button key={p.id} id={`pinb-${p.id}`} type="button" className={`pin-badge sev-${p.severity.toLowerCase()}`} data-pin-ui style={{ top: at.y, left: at.x }}
                title={`${p.n}. ${p.severity}: ${p.note}`} aria-label={`Pin ${p.n}, ${p.severity}: ${p.note}`} onClick={() => setDrawer(true)}>{p.n}</button>
            )
          })}
          {draft && (
            <form className="pin-pop card" data-pin-ui role="dialog" aria-label="New pin" style={{ top: Math.min(draft.y + 10, window.innerHeight - 216), left: Math.min(draft.x + 10, window.innerWidth - 330) }}
              onSubmit={(e) => { e.preventDefault(); commit() }}>
              <p className="pin-pop-label small muted">{draft.label}</p>
              <p className="pin-geom small muted" data-testid="pin-geometry">{formatGeometry(draft.geom)}</p>
              <input ref={noteRef} value={note} maxLength={280} placeholder="e.g. make wider, kill this card" aria-label="Your note" onChange={(e) => setNote(e.target.value)} />
              <div className="pin-sev" role="radiogroup" aria-label="Severity">
                {SEVERITIES.map((s) => <button key={s} type="button" role="radio" aria-checked={sev === s} className={`sev-${s.toLowerCase()}`} onClick={() => setSev(s)}>{s}</button>)}
              </div>
              <div className="pin-pop-actions">
                <button type="button" className="btn sm" onClick={() => setDraft(null)}>Cancel</button>
                <button type="submit" className="btn primary sm" disabled={!note.trim()}>Save pin {pins.length + 1}</button>
              </div>
            </form>
          )}
          {drawer && (
            <aside className="pin-drawer card" data-pin-ui data-testid="pin-drawer" aria-label="Pins">
              <div className="pin-drawer-head">
                <h2>Pins <span className="muted">{pins.length}</span></h2>
                <button type="button" className="tool" aria-label="Close the pins" onClick={() => setDrawer(false)}><X size={16} aria-hidden="true" /></button>
              </div>
              <div className="pin-drawer-actions">
                <button type="button" className="btn sm primary" onClick={() => copy('md')} disabled={!pins.length}><ClipboardCopy size={15} aria-hidden="true" />{copied === 'md' ? 'Copied' : 'Copy Markdown'}</button>
                <button type="button" className="btn sm" onClick={() => copy('json')} disabled={!pins.length}><Braces size={15} aria-hidden="true" />{copied === 'json' ? 'Copied' : 'Copy JSON'}</button>
                <button type="button" className="btn sm" onClick={() => save('central-hub-pins.json', pinsJson(pins), 'application/json')} disabled={!pins.length}><Download size={15} aria-hidden="true" />Download JSON</button>
                {pins.length > 0 && <button type="button" className="btn sm" onClick={() => keep([])}><Trash2 size={15} aria-hidden="true" />Clear all</button>}
              </div>
              {pins.length > 0 && !canSendTasks && <p className="muted small pin-send-hint" data-testid="pin-send-hint">{SEND_OFF}</p>}
              {!pins.length && <p className="muted small">No pin yet. Turn on <strong>Pin</strong> in the top bar, then click anything on any page to leave a note on it.</p>}
              {routes.map((r) => (
                <section key={r} className="pin-route">
                  <h3><code>{r}</code></h3>
                  <ol>
                    {pins.filter((p) => p.route === r).map((p) => {
                      const st = sent[p.id]
                      return (
                        <li key={p.id}>
                          <span className={`pin-dot sev-${p.severity.toLowerCase()}`}>{p.n}</span>
                          <span className="pin-text"><strong>{p.severity}</strong> {p.note}<small className="muted">{p.label}</small>
                            {p.geom && <small className="muted pin-geom">{formatGeometry(p.geom)}</small>}
                            {st?.kind === 'ok' && <small className="pin-sent" role="status">Sent to /work as <a href={`/work?task=${encodeURIComponent(st.task)}`}>{st.task}</a></small>}
                            {st?.kind === 'error' && <small className="pin-sent error" role="alert">{st.text}</small>}</span>
                          <button type="button" className="btn sm" onClick={() => jump(p)}>Jump</button>
                          <button type="button" className="btn sm" data-testid="pin-send-work" disabled={!canSendTasks || st?.kind === 'busy' || st?.kind === 'ok'} title={canSendTasks ? 'Create a /work task from this pin' : SEND_OFF}
                            onClick={() => toWork(p)}><Send size={14} aria-hidden="true" />{st?.kind === 'busy' ? 'Sending…' : st?.kind === 'ok' ? 'Sent' : 'Send to /work'}</button>
                          <button type="button" className="tool" aria-label={`Delete pin ${p.n}`} onClick={() => keep(removePin(pins, p.id))}><Trash2 size={14} aria-hidden="true" /></button>
                        </li>
                      )
                    })}
                  </ol>
                </section>
              ))}
            </aside>
          )}
        </>,
        document.body,
      )}
    </>
  )
}
