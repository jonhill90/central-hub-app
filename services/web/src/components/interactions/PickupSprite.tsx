'use client'
// Spec 0072 (XR-H27): the task pick-up sprite (#27's hopping mascot) on the night-shift grid. It hops tile to tile in
// the order the jobs were picked up (pickupHops), landing last on the newest, then starts again from the oldest; each
// hop moves it to the tile's centre and bounces it once. The server, a page with no script and reduced motion show it
// parked on the newest job's tile. With no job there is no sprite.
import { useEffect, useState } from 'react'

export const HOP_MS = 1400

/** The tile the sprite stands on at `tick` (the newest job's tile at the last tick), or null with no stop. */
export function spriteStop(hops: readonly number[], tick: number): number | null {
  if (!hops.length) return null
  return hops[((tick % hops.length) + hops.length) % hops.length]
}

/** A tile's centre in the grid, as shares of its width and height. */
export function tileCentre(i: number, cols: number, size: number): { x: number; y: number } {
  const rows = Math.max(1, Math.ceil(size / Math.max(1, cols)))
  return { x: ((i % cols) + 0.5) / cols, y: (Math.floor(i / cols) + 0.5) / rows }
}

export function PickupSprite({ hops, cols, size, still = false, tick: start }: { hops: readonly number[]; cols: number; size: number; still?: boolean
  /** The first tick shown (default: the newest job's tile). */
  tick?: number }) {
  const [tick, setTick] = useState(start ?? hops.length - 1)
  useEffect(() => {
    if (still || hops.length < 2) { setTick(hops.length - 1); return }
    const id = setInterval(() => setTick((t) => t + 1), HOP_MS)
    return () => clearInterval(id)
  }, [still, hops.length])
  const at = spriteStop(hops, tick)
  if (at === null) return null
  const c = tileCentre(at, cols, size)
  return (
    <span className="xr-pickup-sprite" data-testid="pickup-sprite" data-hops={hops.length} data-hop-tile={at} data-hop-step={((tick % hops.length) + hops.length) % hops.length}
      style={{ left: `${(c.x * 100).toFixed(2)}%`, top: `${(c.y * 100).toFixed(2)}%` }} aria-hidden="true">
      <span key={tick} className={still ? 'xr-sprite-body' : 'xr-sprite-body hub-sprite-hop'}>
        <svg viewBox="0 0 20 20" width="20" height="20">
          <rect x="4" y="5" width="12" height="10" rx="3" fill="var(--raised)" stroke="var(--cat-2)" strokeWidth="1.4" />
          <circle cx="8" cy="10" r="1.4" fill="var(--text)" /><circle cx="12" cy="10" r="1.4" fill="var(--text)" />
          <line x1="10" y1="1.5" x2="10" y2="5" stroke="var(--cat-2)" strokeWidth="1.2" /><circle cx="10" cy="1.6" r="1.2" fill="var(--cat-2)" />
          <rect x="13" y="12" width="6" height="5" rx="1" fill="var(--info)" />
        </svg>
      </span>
    </span>
  )
}
