'use client'
// Spec 0079: the live agent sprite, the night-shift grid's orange hopping bot with its packet (PickupSprite.tsx, spec
// 0072) made one reusable SVG. It moves only for a live agent that a read found (live-agents.ts): `working` hops with its
// packet, `waiting_ask` stands still in an amber pulse, `handed_off` sends its packet along an arc. With no live agent
// (state null) it is drawn parked, eyes shut and still, when `parked` is set, and not at all otherwise: never a demo. The
// motion is CSS only (styles/sprites.css), off under prefers-reduced-motion and /profile's Reduce motion
// (html[data-motion="reduced"]). `inline` draws it as a nested <svg> at x, y inside another drawing (LoopGraphSvg.tsx).
import { useEffect, useState } from 'react'
import { SPRITE_LABEL, elapsedLabel, secondsBetween, type SpriteState } from '@/lib/live-agents'

export function LiveAgentSprite({ state, label, parked = false, size = 28, inline = null }: {
  state: SpriteState | null
  /** What the sprite stands for, read out to a screen reader (its <title>). */
  label: string
  /** Draw a still, parked sprite when no agent is live (else nothing). */
  parked?: boolean
  size?: number
  inline?: { x: number; y: number } | null
}) {
  if (!state && !parked) return null
  const cls = `las ${state ? `live las-${state}` : 'las-parked'}`
  return (
    <svg className={cls} viewBox="0 0 32 32" width={size} height={size} x={inline?.x} y={inline?.y} role="img" aria-label={label}
      data-testid="live-agent-sprite" data-live={state ? 'true' : 'false'} data-sprite-state={state ?? 'parked'}>
      <title>{label}</title>
      <ellipse className="las-shadow" cx="16" cy="29" rx="8" ry="1.8" />
      {state === 'waiting_ask' && <circle className="las-ring" cx="16" cy="17" r="12" />}
      {state === 'handed_off' && <path className="las-arc" d="M22 18 Q28 4 31 14" />}
      <g className="las-body">
        <line x1="16" y1="3.5" x2="16" y2="8" className="las-ant" />
        <circle cx="16" cy="3.2" r="1.7" className="las-tip" />
        <rect x="7" y="8" width="18" height="15" rx="4.5" className="las-shell" />
        {state ? <><circle cx="12.5" cy="15" r="1.9" className="las-eye" /><circle cx="19.5" cy="15" r="1.9" className="las-eye" /></>
          : <><line x1="10.8" y1="15.5" x2="14.2" y2="15.5" className="las-shut" /><line x1="17.8" y1="15.5" x2="21.2" y2="15.5" className="las-shut" /></>}
        <line x1="11" y1="23" x2="11" y2="26.5" className="las-leg" /><line x1="21" y1="23" x2="21" y2="26.5" className="las-leg" />
        {state !== 'handed_off' && <g className="las-packet"><rect x="21" y="17" width="8" height="6.5" rx="1.2" /><line x1="23.5" y1="17" x2="23.5" y2="15.6" /><line x1="26.5" y1="17" x2="26.5" y2="15.6" /><line x1="23.5" y1="15.6" x2="26.5" y2="15.6" /></g>}
      </g>
      {state === 'handed_off' && <g className="las-packet las-packet-fly"><rect x="20" y="15" width="6" height="5" rx="1" /></g>}
    </svg>
  )
}

/** A live run's elapsed time: as of its last update on the server, then counting on in the browser while it is live. */
export function LiveElapsed({ since, asOf, live }: { since: string; asOf: string; live: boolean }) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    if (!live) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [live])
  return <time className="las-elapsed" dateTime={since} data-elapsed>{elapsedLabel(secondsBetween(since, now ?? asOf))}</time>
}

/** The sprite with its state and, for a run, the step it is at and how long it has run. */
export function LiveAgentBadge({ state, label, node = null, steps = null, since = null, asOf = null }: {
  state: SpriteState; label: string; node?: string | null; steps?: number | null; since?: string | null; asOf?: string | null
}) {
  return (
    <span className={`las-badge las-${state}`} data-testid="live-agent-badge">
      <LiveAgentSprite state={state} label={label} size={26} />
      <span className="las-badge-t">
        <b><i className="las-dot" aria-hidden="true" />live · {SPRITE_LABEL[state]}</b>
        <small>{node && <>at <code>{node}</code></>}{steps != null && <> · step {steps}</>}{since && asOf && <> · <LiveElapsed since={since} asOf={asOf} live /></>}</small>
      </span>
    </span>
  )
}
