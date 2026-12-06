'use client'
// Spec 0054 (#3 / #26): an agent's holo card: a soft-light 115-degree sheen that follows the pointer (--mx / --my) and a
// gentle perspective tilt of at most 10 degrees, with the agent's bot head, what it is doing now and its fleet. Under
// reduced motion the sheen holds still and the card does not tilt (motion.css). Its content is the caller's.
import { useRef, type PointerEvent, type ReactNode } from 'react'
import type { AgentScene } from '@/lib/hub-activity-stream'
import { BotHead, VerbPill } from './parts'

export function HoloAgentCard({ scene, children, className = '' }: { scene: AgentScene | null; children?: ReactNode; className?: string }) {
  const el = useRef<HTMLElement>(null)
  const move = (e: PointerEvent) => {
    const r = el.current?.getBoundingClientRect()
    if (!r || !el.current) return
    el.current.style.setProperty('--mx', String(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))))
    el.current.style.setProperty('--my', String(Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))))
  }
  const leave = () => { el.current?.style.setProperty('--mx', '.5'); el.current?.style.setProperty('--my', '.5') }
  return (
    <section ref={el} className={`xr-card xr-holo xr-holo-tilt ${className}`} aria-label={scene ? `${scene.agent} now` : 'Agent now'} onPointerMove={move} onPointerLeave={leave} data-holo={scene?.agent ?? 'none'}>
      <div className="xr-head">
        <h3><BotHead agent={scene?.agent ?? '?'} awake={!!scene?.active} /> {scene ? 'Now' : 'Now: standing by'}</h3>
        {scene && <VerbPill verb={scene.verb} />}
      </div>
      <p className="small" style={{ margin: 0 }}>{scene && scene.count ? scene.what : 'No run, task, fact or box names this agent yet; this card lights when one does.'}</p>
      {children}
    </section>
  )
}
