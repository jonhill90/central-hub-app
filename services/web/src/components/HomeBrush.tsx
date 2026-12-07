'use client'
// Spec 0062 (XR-M03): linked brushing on the Command Center. Pointing at (or focusing) a stat that carries
// data-brush-for="<key>" (a hero ring or count, a key-number tile) sets data-brush="<key>" on this wrapper; the CSS then
// spotlights every item whose data-brush-key names that key (a run's night-shift tile, the run milestones, an ask) and
// dims the rest. The keys are fixed words (BRUSH_KEYS), so app.css can match each. Nothing is changed but this one
// attribute; with no script nothing is brushed and every item shows as it is.
import { useState, type ReactNode, type SyntheticEvent } from 'react'

export const BRUSH_KEYS = ['facts', 'graphs', 'tools', 'runs', 'asks', 'tasks', 'boxes', 'agents', 'providers', 'spend'] as const
export type BrushKey = (typeof BRUSH_KEYS)[number]

const keyOf = (t: EventTarget | null): BrushKey | null => {
  const k = t instanceof Element ? t.closest('[data-brush-for]')?.getAttribute('data-brush-for') : null
  return k && (BRUSH_KEYS as readonly string[]).includes(k) ? (k as BrushKey) : null
}

export function HomeBrush({ children, live = false }: { children: ReactNode
  /** A run is RUNNING: the shell's logo glows while this page shows (spec 0062, XR-HILL90-PATTERNS). */
  live?: boolean }) {
  const [key, setKey] = useState<BrushKey | null>(null)
  const over = (e: SyntheticEvent) => setKey(keyOf(e.target))
  return (
    <div className="home-brush" data-brush={key ?? undefined} data-hub-live={live ? 'true' : undefined} onMouseOver={over} onFocus={over}
      onMouseLeave={() => setKey(null)} onBlur={() => setKey(null)}>
      {children}
    </div>
  )
}
