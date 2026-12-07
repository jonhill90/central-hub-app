// Spec 0053: the home page's first screen. An orbital "hologram pedestal" drawn from the real counts the page read (the
// fact graph's facts and entities, the loop graphs, hub-mcp's tools): one ring of dots per count, a wireframe sphere on a
// pedestal at the centre with the fact count, and the two first actions. A count that could not be read is a dashed,
// empty ring and says "Unavailable", never 0. Plain SVG; the rings' dashes drift and stop when motion is reduced. No hook.
// Spec 0062: a compact form for the Command Center's first screen (the night shift and the milestones beside and under
// it), each number counting up to itself (CountUp; the server renders the final number), and each ring and count a
// linked-brushing source (data-brush-for, HomeBrush.tsx) that spotlights the items of its kind on the page.
// Spec 0063: once the page runs with WebGL, HomeBrain3D.tsx draws the same counts as a real 3D orbital brain in the SVG's
// place, at its size; the SVG stays the server's, the no-script page's and a no-WebGL browser's picture.
import Link from 'next/link'
import { Activity, Waypoints } from 'lucide-react'
import { CountUp } from './CountUp'
import { HomeBrain3D, type BrainCount as BrainShellCount } from './HomeBrain3D'

export interface HeroCount { label: string; value: number | null; detail: string; href: string
  /** Spec 0062: the brushing key this count spotlights (a BRUSH_KEYS word). */
  brush?: string }

const CX = 180, CY = 118
const RINGS = [{ rx: 74, ry: 24 }, { rx: 118, ry: 40 }, { rx: 162, ry: 56 }]
const TONES = ['h-c1', 'h-c2', 'h-c3']
const DOT_MAX = 64
const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/** Where a ring's dots sit: spread by the golden angle so any count looks even, at most DOT_MAX (one dot then stands for
 *  several, which the legend says). */
export function orbitDots(n: number, ring: number): { x: number; y: number }[] {
  const { rx, ry } = RINGS[ring]
  const k = Math.min(Math.max(0, Math.round(n)), DOT_MAX)
  return Array.from({ length: k }, (_, i) => {
    const a = (i * GOLDEN + ring * 0.7) % (Math.PI * 2)
    return { x: +(CX + rx * Math.cos(a)).toFixed(1), y: +(CY + ry * Math.sin(a)).toFixed(1) }
  })
}

const fmt = (n: number | null) => (n == null ? 'Unavailable' : n.toLocaleString('en-US'))
const Num = ({ n }: { n: number | null }) => (n == null ? <>Unavailable</> : <CountUp value={n} />)

export function HomeHero({ facts, rings, stats = [], compact = false }: {
  /** The centre: the fact graph's fact count and what it says under it. */
  facts: HeroCount
  /** Three counts, inner ring first. */
  rings: [HeroCount, HeroCount, HeroCount]
  /** Spec 0062: more live counts as chips under the legend (the runs read, the asks waiting). */
  stats?: HeroCount[]
  /** Spec 0062: the Command Center's first-screen form: a smaller pedestal, no lede. */
  compact?: boolean
}) {
  const label = [facts, ...rings].map((c) => `${c.label} ${fmt(c.value)}`).join(', ')
  return (
    <section className="home-hero card" data-variant={compact ? 'compact' : undefined} aria-labelledby="home-hero-title">
      <HomeBrain3D label={label} core={{ value: facts.value, brush: facts.brush, label: facts.label }}
        shells={[0, 1, 2].map((i) => ({ value: rings[i].value, brush: rings[i].brush, label: rings[i].label })) as [BrainShellCount, BrainShellCount, BrainShellCount]}>
        <svg viewBox="0 0 360 250" className="hh-svg" role="img" aria-label={label}>
          <defs>
            <radialGradient id="hh-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0" className="hh-glow-in" /><stop offset="1" className="hh-glow-out" />
            </radialGradient>
            <linearGradient id="hh-beam" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0" className="hh-beam-a" /><stop offset="1" className="hh-beam-b" />
            </linearGradient>
          </defs>
          <ellipse cx={CX} cy={CY} rx="172" ry="64" fill="url(#hh-glow)" />
          <path d={`M${CX - 46} 222 L${CX - 22} ${CY + 6} L${CX + 22} ${CY + 6} L${CX + 46} 222 Z`} fill="url(#hh-beam)" className="hh-beam" />
          <ellipse cx={CX} cy="224" rx="62" ry="13" className="hh-pedestal" />
          <ellipse cx={CX} cy="220" rx="46" ry="8" className="hh-pedestal-top" />
          {RINGS.map((r, i) => {
            const c = rings[i]
            return (
              <g key={i} className={`hh-ring ${TONES[i]}${c.value == null ? ' hh-absent' : ''}`} data-brush-for={c.brush} data-brush-key={c.brush}>
                <ellipse cx={CX} cy={CY} rx={r.rx} ry={r.ry} className="hh-orbit" />
                {c.value != null && orbitDots(c.value, i).map((d, j) => <circle key={j} cx={d.x} cy={d.y} r={i === 2 ? 2.2 : 3} className="hh-dot" />)}
              </g>
            )
          })}
          <g className="hh-sphere" data-brush-for={facts.brush} data-brush-key={facts.brush}>
            <circle cx={CX} cy={CY} r="30" className="hh-sphere-face" />
            <ellipse cx={CX} cy={CY} rx="30" ry="10" className="hh-wire" />
            <ellipse cx={CX} cy={CY} rx="12" ry="30" className="hh-wire" />
            <ellipse cx={CX} cy={CY} rx="24" ry="30" className="hh-wire" />
            <text x={CX} y={CY + 5} textAnchor="middle" className="hh-n">{facts.value == null ? '—' : <CountUp value={facts.value} />}</text>
          </g>
        </svg>
      </HomeBrain3D>
      <div className="hh-side">
        <h2 id="home-hero-title" className="hh-title">The hub at a glance</h2>
        {!compact && <p className="muted hh-lede">Read live on this request: the notebook&apos;s fact graph, the loop graphs and hub-mcp&apos;s tools.</p>}
        <ul className="hh-legend">
          <li className="hh-centre" data-brush-for={facts.brush} data-brush-key={facts.brush}><span className="hh-swatch h-c0" aria-hidden="true" /><Link href={facts.href}><strong><Num n={facts.value} /></strong> {facts.label}</Link><small className="muted">{facts.detail}</small></li>
          {rings.map((c, i) => (
            <li key={c.label} data-brush-for={c.brush} data-brush-key={c.brush}><span className={`hh-swatch ${TONES[i]}`} aria-hidden="true" /><Link href={c.href}><strong><Num n={c.value} /></strong> {c.label}</Link><small className="muted">{c.detail}</small></li>
          ))}
        </ul>
        {stats.length > 0 && (
          <ul className="hh-stats" aria-label="Live counts">
            {stats.map((c) => <li key={c.label} data-brush-for={c.brush} data-brush-key={c.brush}><Link href={c.href} title={c.detail}><strong><Num n={c.value} /></strong> {c.label}</Link></li>)}
          </ul>
        )}
        <div className="hh-actions">
          <Link className="btn primary" href="/runs"><Activity size={16} aria-hidden="true" />Start a run</Link>
          <Link className="btn" href="/facts"><Waypoints size={16} aria-hidden="true" />Explore facts</Link>
        </div>
      </div>
    </section>
  )
}
