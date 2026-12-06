'use client'
// Spec 0055: one dictionary entry's animated picture. The server renders a sized, labelled <canvas>; in the browser the
// page's one scheduler (dictionary-visual-engine.ts) paints a still frame at once and animates it only while it is on
// screen, at a device pixel ratio of at most 2, and not at all under reduced motion. Unmounting removes it from the
// scheduler, which drops its observer and loop when the last canvas goes.
import { useEffect, useMemo, useRef } from 'react'
import { FAMILY_LABELS, VH, VW, browserScheduler, painterFor, type VisualSpec } from '@/lib/dictionary-visual-engine'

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
  const painter = useMemo(() => painterFor(spec), [spec.family, spec.seed, spec.term, spec.num]) // eslint-disable-line react-hooks/exhaustive-deps
  const clockRef = useRef(clock)
  clockRef.current = clock
  useEffect(() => {
    const c = ref.current, s = browserScheduler()
    if (!c || !s) return
    return s.register(c, painter, { width, clock: () => clockRef.current?.() ?? null })
  }, [painter, width])
  useEffect(() => { if (frameKey !== undefined && ref.current) browserScheduler()?.repaint(ref.current) }, [frameKey])
  const label = `${FAMILY_LABELS[painter.family]} animation for ${spec.term}`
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
    >
      {label}
    </canvas>
  )
}
