'use client'
// Spec 0058: a box's watch view, read-only, on /agents' Box tab behind HUB_ENABLE_BOX_TTY. Every 3 seconds while the
// panel is on screen and the tab is visible it reads GET /api/v1/workbench/boxes/<id>/watch?snapshot=1: whether the
// watch sidecar is on and reachable (it listens on the box's loopback only) and, when it is, the screen as text, its
// escape sequences taken out. Nothing here can type into the box.
import { useEffect, useRef, useState } from 'react'
import { Eye } from 'lucide-react'
import { WATCH_OFF_SENTENCE, WATCH_POLL_MS, decodeB64, stripAnsi, watchPath, type WbBoxWatch } from '@/lib/boxes'
import { send, sentence } from './workbench-api'

const LABEL: Record<WbBoxWatch['status'], string> = { disabled: 'Disabled', ready: 'Ready', unreachable: 'Unreachable', box_not_running: 'Box not running' }

/** The snapshot as plain text, or null when there is none. */
export function watchText(w: WbBoxWatch | null): string | null {
  if (!w?.snapshot_b64) return null
  return stripAnsi(new TextDecoder().decode(decodeB64(w.snapshot_b64)))
}

export function BoxWatchPanel({ boxId }: { boxId: string }) {
  const box = useRef<HTMLElement>(null)
  const [watch, setWatch] = useState<WbBoxWatch | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [seen, setSeen] = useState(true)

  useEffect(() => {
    if (typeof IntersectionObserver !== 'function' || !box.current) return
    const io = new IntersectionObserver((es) => setSeen(es.some((e) => e.isIntersecting)))
    io.observe(box.current)
    return () => io.disconnect()
  }, [])

  useEffect(() => {
    if (!seen) return
    let stop = false
    const read = async () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const r = await send<WbBoxWatch>('GET', `${watchPath(boxId)}?snapshot=1`)
      if (stop) return
      if (r.ok) { setWatch(r.result); setError(null) } else setError(sentence(r.error))
    }
    void read()
    const t = setInterval(read, WATCH_POLL_MS)
    return () => { stop = true; clearInterval(t) }
  }, [boxId, seen])

  const text = watchText(watch)
  return (
    <section ref={box} className="bxt bxt-watch" aria-label="Box watch view (read-only)">
      <div className="bxt-bar">
        <span className="bxt-phase"><Eye size={13} aria-hidden="true" />Watch</span>
        {watch && (
          <span className="bxt-badges">
            <span className={`bxt-badge${watch.enabled ? ' on' : ''}`}>{watch.enabled ? 'Sidecar on' : 'Sidecar off'}</span>
            <span className={`bxt-badge s-${watch.status}`}>{LABEL[watch.status]}</span>
            <span className="bxt-badge"><code>{watch.bind}:{watch.port}</code> in the box</span>
          </span>
        )}
      </div>
      {error && <p className="wb-note error" role="alert">{error}</p>}
      {watch && !watch.enabled ? <p className="wb-hint">{WATCH_OFF_SENTENCE}{watch.detail ? ` — ${watch.detail}` : ''}.</p>
        : watch && watch.detail ? <p className="wb-hint">{watch.detail}</p> : null}
      {text !== null && <pre className="bxt-plain" aria-label="Watch snapshot, read-only" tabIndex={0}>{text}</pre>}
      {watch?.enabled && text === null && <p className="wb-hint">No snapshot yet.</p>}
    </section>
  )
}
