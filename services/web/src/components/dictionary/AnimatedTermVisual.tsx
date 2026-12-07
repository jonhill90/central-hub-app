'use client'
// Spec 0055: one dictionary entry's animated picture. The server renders a sized, labelled <canvas>; in the browser the
// page's one scheduler (dictionary-visual-engine.ts) paints a still frame at once and animates it only while it is on
// screen, at a device pixel ratio of at most 2, and not at all under reduced motion. Unmounting removes it from the
// scheduler, which drops its observer and loop when the last canvas goes.
// Spec 0060: an entry the owner's notebook draws (`spec.visual`, a draw key) loads that routine's pack and paints it;
// until it arrives the canvas holds its background (an X-research word shows its redrawn routine), and if the pack
// fails to load or the routine throws, the entry's concept picture takes its place.
import { useEffect, useMemo, useRef, useState } from 'react'
import { FAMILY_LABELS, VH, VW, DEFAULT_TONE, browserScheduler, painterFor, readTone, type Painter, type VisualSpec } from '@/lib/dictionary-visual-engine'
import { loadBespoke, parseDrawKey, pendingPainter } from '@/lib/dictionary-visuals/kit'

export interface AnimatedTermVisualProps {
  spec: VisualSpec
  /** CSS width in px; omitted, the canvas fills its box (280px at least). */
  width?: number
  /** A fixed time in cycles (a paused or scrubbed preview), read on every frame; null animates. */
  clock?: () => number | null
  /** Changing it repaints the canvas now (a scrub while paused, which no animation frame may follow). */
  frameKey?: number
  className?: string
}

export function AnimatedTermVisual({ spec, width, clock, frameKey, className }: AnimatedTermVisualProps) {
  const ref = useRef<HTMLCanvasElement>(null)
  const concept = useMemo(() => painterFor(spec), [spec.family, spec.seed, spec.term, spec.num, spec.definition, spec.aka]) // eslint-disable-line react-hooks/exhaustive-deps
  const key = spec.visual && parseDrawKey(spec.visual) ? spec.visual : ''
  const [bespoke, setBespoke] = useState<{ key: string; painter: Painter | null } | null>(null)
  useEffect(() => {
    if (!key) return
    let live = true
    const tone = typeof document === 'undefined' ? DEFAULT_TONE : readTone(document.documentElement)
    loadBespoke(key, concept.family, concept, tone).then((painter) => { if (live) setBespoke({ key, painter }) })
    return () => { live = false }
  }, [key, concept])
  const ready = bespoke && bespoke.key === key ? bespoke : null
  const painter: Painter = !key ? concept
    : ready ? ready.painter ?? concept
    : concept.kind === 'bespoke' ? concept : pendingPainter(key, concept.family)
  const clockRef = useRef(clock)
  clockRef.current = clock
  useEffect(() => {
    const c = ref.current, s = browserScheduler()
    if (!c || !s) return
    return s.register(c, painter, { width, clock: () => clockRef.current?.() ?? null })
  }, [painter, width])
  useEffect(() => { if (frameKey !== undefined && ref.current) browserScheduler()?.repaint(ref.current) }, [frameKey])
  const visual = key ? (ready && !ready.painter ? 'concept' : 'bespoke') : 'concept'
  const label = `${key ? "The owner's notebook" : FAMILY_LABELS[painter.family]} animation for ${spec.term}`
  return (
    <canvas
      ref={ref}
      className={`dv-canvas${className ? ` ${className}` : ''}`}
      width={(width ?? VW) * 2}
      height={Math.round(((width ?? VW) * VH * 2) / VW)}
      style={width ? { width, height: (width * VH) / VW } : undefined}
      role="img"
      aria-label={label}
      data-family={painter.family}
      data-routine={painter.routine}
      data-visual={visual}
      data-painter={painter.kind}
    >
      {label}
    </canvas>
  )
}
