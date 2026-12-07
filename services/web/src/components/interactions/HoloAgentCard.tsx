'use client'
// Spec 0054 (#3 / #26): an agent's holo card: a soft-light 115-degree sheen that follows the pointer (--mx / --my) and a
// gentle perspective tilt of at most 10 degrees, with the agent's bot head, what it is doing now and its fleet. Under
// reduced motion the sheen holds still and the card does not tilt (motion.css). Its content is the caller's.
// Spec 0064 (XR-HOLO-CARD): under reduced motion (the system's or /profile's switch) the pointer handler writes nothing,
// so --mx / --my stay where they are and the sheen does not move, rather than only having its transition dropped.
import { useRef, type PointerEvent, type ReactNode } from 'react'
import type { AgentScene } from '@/lib/hub-activity-stream'
import { BotHead, VerbPill } from './parts'
import { useReducedMotion } from '../useHubActivityStream'

type Styled = { style: Pick<CSSStyleDeclaration, 'setProperty'>; getBoundingClientRect(): Pick<DOMRect, 'left' | 'top' | 'width' | 'height'> }

/** Moves the sheen to the pointer (0..1 across and down the card); false, and nothing written, under reduced motion. */
export function holoSheen(el: Styled | null, clientX: number, clientY: number, reduced: boolean): boolean {
  if (reduced || !el) return false
  const r = el.getBoundingClientRect()
  if (!r.width || !r.height) return false
  el.style.setProperty('--mx', String(Math.max(0, Math.min(1, (clientX - r.left) / r.width))))
  el.style.setProperty('--my', String(Math.max(0, Math.min(1, (clientY - r.top) / r.height))))
  return true
}

/** Back to the centre when the pointer leaves; under reduced motion it never moved, so nothing is written. */
export function holoRest(el: Styled | null, reduced: boolean): boolean {
  if (reduced || !el) return false
  el.style.setProperty('--mx', '.5')
  el.style.setProperty('--my', '.5')
  return true
}

export function HoloAgentCard({ scene, children, className = '' }: { scene: AgentScene | null; children?: ReactNode; className?: string }) {
  const el = useRef<HTMLElement>(null)
  const reduced = useReducedMotion()
  const move = (e: PointerEvent) => { holoSheen(el.current, e.clientX, e.clientY, reduced) }
  const leave = () => { holoRest(el.current, reduced) }
  return (
    <section ref={el} className={`xr-card xr-holo xr-holo-tilt ${className}`} aria-label={scene ? `${scene.agent} now` : 'Agent now'} onPointerMove={move} onPointerLeave={leave} data-holo={scene?.agent ?? 'none'} data-holo-still={reduced || undefined}>
      <div className="xr-head">
        <h3><BotHead agent={scene?.agent ?? '?'} awake={!!scene?.active} /> {scene ? 'Now' : 'Now: standing by'}</h3>
        {scene && <VerbPill verb={scene.verb} />}
      </div>
      <p className="small" style={{ margin: 0 }}>{scene && scene.count ? scene.what : 'No run, task, fact or box names this agent yet; this card lights when one does.'}</p>
      {children}
    </section>
  )
}
