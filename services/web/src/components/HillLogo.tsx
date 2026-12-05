import { useId } from 'react'
import { HILL_BACK, HILL_BADGE, HILL_FRONT, HILL_VIEWBOX } from './hill-paths'

/** The H1 mark (spec 0034): a slate hill behind an emerald one on a rounded badge, filled from the slate tokens (no
 *  colour is named here). `src/app/icon.svg` is the same drawing for the browser tab. */
export function HillLogo({ size = 32 }: { size?: number }) {
  const clip = `hill-clip-${useId().replace(/:/g, '')}`
  const { x, y, size: s, r } = HILL_BADGE
  return (
    <svg viewBox={HILL_VIEWBOX} width={size} height={size} role="img" aria-label="Central Hub logo" className="logo">
      <defs><clipPath id={clip}><rect x={x} y={y} width={s} height={s} rx={r} /></clipPath></defs>
      <rect className="hill-badge" x={x} y={y} width={s} height={s} rx={r} />
      <g clipPath={`url(#${clip})`}>
        <path className="hill-back" d={HILL_BACK} />
        <path className="hill-front" d={HILL_FRONT} />
      </g>
      <rect className="hill-edge" x={x + 0.75} y={y + 0.75} width={s - 1.5} height={s - 1.5} rx={r - 0.75} />
    </svg>
  )
}
