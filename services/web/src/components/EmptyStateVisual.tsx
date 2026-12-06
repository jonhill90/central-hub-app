// Spec 0053: the one illustrated empty state every page uses instead of a bare "Nothing here.": a small drawing of what
// would be here, a heading, one plain line saying why it is empty, and the next step. Plain SVG and the theme's tokens;
// no hook, so a server page and a client component both draw it. The drawing is decoration (aria-hidden); the heading
// and the line carry the meaning.
import Link from 'next/link'
import type { ReactNode } from 'react'

export type EmptyArt = 'runs' | 'board' | 'agents' | 'rack' | 'branch' | 'graph' | 'notebook' | 'templates'

function Art({ art }: { art: EmptyArt }) {
  switch (art) {
    case 'runs':  // a loop: three steps round a ring, one dot waiting to start
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          <circle cx="60" cy="40" r="26" className="es-line es-dash" />
          <rect x="22" y="31" width="20" height="18" rx="5" className="es-box" />
          <rect x="78" y="31" width="20" height="18" rx="5" className="es-box" />
          <rect x="50" y="4" width="20" height="16" rx="5" className="es-box es-accent" />
          <path d="M50 66 l20 0" className="es-line" />
          <circle cx="60" cy="66" r="4" className="es-dot" />
        </svg>
      )
    case 'board':  // three lanes, ghost cards
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          {[6, 44, 82].map((x, i) => (
            <g key={x}>
              <rect x={x} y="6" width="32" height="68" rx="5" className="es-lane" />
              <rect x={x + 4} y="14" width="24" height="12" rx="3" className={`es-box${i === 1 ? ' es-accent' : ''}`} />
              {i !== 2 && <rect x={x + 4} y="30" width="24" height="12" rx="3" className="es-box es-ghost" />}
            </g>
          ))}
        </svg>
      )
    case 'agents':  // three blueprint heads joined by dashed links
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          <path d="M30 52 L60 24 L90 52" className="es-line es-dash" />
          {[[30, 52], [60, 24], [90, 52]].map(([x, y], i) => (
            <g key={i}>
              <circle cx={x} cy={y} r="13" className={`es-box${i === 1 ? ' es-accent' : ''}`} />
              <circle cx={x - 4} cy={y - 2} r="1.8" className="es-dot" /><circle cx={x + 4} cy={y - 2} r="1.8" className="es-dot" />
              <path d={`M${x - 4} ${y + 4} q4 3 8 0`} className="es-line" />
            </g>
          ))}
        </svg>
      )
    case 'rack':  // a dashed rack waiting for its first probe
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          <rect x="34" y="4" width="52" height="72" rx="5" className="es-line es-dash" />
          {[12, 30, 48].map((y) => (
            <g key={y}>
              <rect x="40" y={y} width="40" height="13" rx="3" className="es-box es-ghost" />
              <circle cx="73" cy={y + 6.5} r="2" className="es-dot" />
            </g>
          ))}
          <path d="M92 30 a12 12 0 0 1 0 20 M98 24 a20 20 0 0 1 0 32" className="es-line es-accent-line" />
        </svg>
      )
    case 'branch':  // a branch with empty leaves
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          <path d="M20 40 H50 M50 40 C62 40 62 16 78 16 M50 40 H78 M50 40 C62 40 62 64 78 64" className="es-line" />
          <circle cx="20" cy="40" r="8" className="es-box es-accent" />
          {[16, 40, 64].map((y) => <rect key={y} x="78" y={y - 8} width="28" height="16" rx="4" className="es-box es-ghost" />)}
        </svg>
      )
    case 'graph':  // a tiny loop graph
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          <path d="M28 40 H52 M68 40 H92 M60 32 C60 12 28 12 28 32" className="es-line" />
          <rect x="8" y="30" width="22" height="20" rx="4" className="es-box" />
          <path d="M60 28 L72 40 L60 52 L48 40 Z" className="es-box es-accent" />
          <rect x="92" y="30" width="22" height="20" rx="10" className="es-box" />
        </svg>
      )
    case 'notebook':  // pages in orbit
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          <ellipse cx="60" cy="40" rx="44" ry="20" className="es-line es-dash" />
          <rect x="48" y="24" width="24" height="32" rx="3" className="es-box es-accent" />
          <path d="M53 33 h14 M53 39 h14 M53 45 h9" className="es-line" />
          <circle cx="16" cy="40" r="4" className="es-dot" /><circle cx="104" cy="40" r="4" className="es-dot" /><circle cx="60" cy="60" r="3" className="es-dot" />
        </svg>
      )
    case 'templates':  // a box with its bounds
      return (
        <svg viewBox="0 0 120 80" className="es-art" aria-hidden="true">
          <path d="M60 8 L94 24 L94 58 L60 74 L26 58 L26 24 Z" className="es-box es-ghost" />
          <path d="M26 24 L60 40 L94 24 M60 40 V74" className="es-line" />
          <path d="M60 8 L94 24 L60 40 L26 24 Z" className="es-box es-accent" />
        </svg>
      )
  }
}

/** The empty state: a drawing, a heading, one line, and an action (a link, or any node such as a button) when there is
 *  one. `children` go under the line, for a preview (ghost cards, a night-shift strip). */
export function EmptyStateVisual({ art, title, text, action, extra, children, compact, headingLevel = 2 }: {
  art: EmptyArt; title: string; text: ReactNode
  action?: { href: string; label: string } | null
  /** A second action, or a button the client component owns. */
  extra?: ReactNode
  children?: ReactNode
  compact?: boolean
  headingLevel?: 2 | 3
}) {
  const H = headingLevel === 3 ? 'h3' : 'h2'
  return (
    <section className={`empty-visual${compact ? ' compact' : ''}`} data-empty-state={art} aria-label={title}>
      <Art art={art} />
      <div className="es-body">
        <H className="es-title">{title}</H>
        <p className="es-text muted">{text}</p>
        {(action || extra) && (
          <div className="es-actions">
            {action && <Link className="btn primary sm" href={action.href}>{action.label}</Link>}
            {extra}
          </div>
        )}
        {children}
      </div>
    </section>
  )
}
