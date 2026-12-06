// Spec 0049: a brand mark, 24 by 24 and inline (src/lib/brand-icons.ts), in place of spec 0036's two-letter monogram. A
// known slug draws its vendor's mark (filled) or the hub's own drawing (stroked), coloured by --brand-<slug> when the
// mark has an accent and by the text colour when it does not; anything else draws the fallback box, marked
// data-fallback, so a test can tell a real mark from it. Decorative unless given a label. Pure: no state, no fetch.
import { brandMark, isBrandSlug } from '@/lib/brand-icons'

export function BrandIcon({ slug, size = 24, className, label }: { slug: string | null | undefined; size?: number; className?: string; label?: string }) {
  const mark = brandMark(slug)
  const known = isBrandSlug(slug)
  const style = known && mark.accent ? { color: `var(--brand-${slug})` } : undefined
  const paint = mark.stroke
    ? { fill: 'none', stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
    : { fill: 'currentColor', ...(mark.evenodd ? { fillRule: 'evenodd' as const, clipRule: 'evenodd' as const } : {}) }
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} className={`brand-icon${className ? ` ${className}` : ''}`} style={style}
      data-brand={known ? slug : 'fallback'} data-fallback={known ? undefined : ''} focusable="false"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}>
      <path d={mark.d} {...paint} />
    </svg>
  )
}

/** The square tile a card or a row puts the mark in: spec 0036's `.wb-pmono` box (xs for a table row). */
export function BrandTile({ slug, xs = false, className }: { slug: string | null | undefined; xs?: boolean; className?: string }) {
  return (
    <span className={`wb-pmono brand-tile${xs ? ' xs' : ''}${className ? ` ${className}` : ''}`} aria-hidden="true">
      <BrandIcon slug={slug} size={xs ? 14 : 20} />
    </span>
  )
}
