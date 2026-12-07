'use client'
// Spec 0062 (XR-M03): a number that counts up to its value, smoothly (ease-out cubic), from 0 the first time and from the
// last shown value when it changes. With motion reduced (prefers-reduced-motion, Reduce motion on /profile, or `still`)
// it is the value at once. The server and a page with no script render the value itself, never a half-way number.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

const useIso = typeof window === 'undefined' ? useEffect : useLayoutEffect

/** Whether this page asks for still motion: the media query or /profile's Reduce motion (html[data-motion="reduced"]). */
export function motionReduced(): boolean {
  if (typeof window === 'undefined') return true
  return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || document.documentElement.dataset.motion === 'reduced'
}

/** The value eased from where it was to `target` over `ms`; whole numbers unless `decimals` says otherwise. */
export function countUpAt(from: number, target: number, elapsed: number, ms: number, decimals = 0): number {
  const u = ms <= 0 ? 1 : Math.min(1, Math.max(0, elapsed / ms))
  const v = from + (target - from) * (1 - Math.pow(1 - u, 3))
  const f = 10 ** decimals
  return u >= 1 ? target : Math.round(v * f) / f
}

export function useCountUp(target: number, { ms = 900, still = false, decimals = 0 }: { ms?: number; still?: boolean; decimals?: number } = {}): number {
  const [value, setValue] = useState(target)
  const last = useRef<number | null>(null)
  useIso(() => {
    const from = last.current ?? 0
    last.current = target
    if (still || motionReduced() || from === target || typeof requestAnimationFrame === 'undefined') { setValue(target); return }
    setValue(from)
    let raf = 0
    const t0 = performance.now()
    const tick = (now: number) => {
      const v = countUpAt(from, target, now - t0, ms, decimals)
      setValue(v)
      if (v !== target) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(raf); setValue(target) }
  }, [target, still, ms, decimals])
  return value
}
