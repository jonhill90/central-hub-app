// Spec 0053: /notebook's orbit card: the fact graph's entities as dots on a slowly drawn sphere (plain SVG, no WebGL),
// one colour per kind, with the live counts by kind and the most used predicates beside it, each linking into /facts.
// The numbers are what the page read on this request (src/lib/notebook-orbit.ts); a graph that cannot be read says so.
// No hook.
import Link from 'next/link'
import type { NotebookOrbit } from '@/lib/notebook-orbit'

const R = 92

export function NotebookOrbitCard({ orbit, note }: { orbit: NotebookOrbit | null; note: string | null }) {
  if (!orbit) return <p className="needs"><strong>The fact graph cannot be read.</strong> {note ?? 'No answer'}; the notebook&apos;s orbit appears once it can.</p>
  const back = orbit.dots.filter((d) => !d.front)
  const front = orbit.dots.filter((d) => d.front)
  return (
    <section className="card nbo" aria-labelledby="nbo-title">
      <svg viewBox="-110 -110 220 220" className="nbo-svg" role="img" aria-label={`${orbit.entities} entities on a sphere, coloured by kind: ${orbit.kinds.map((k) => `${k.label} ${k.count}`).join(', ')}`}>
        <circle r={R + 6} className="nbo-halo" />
        <ellipse rx={R} ry={R * 0.32} className="nbo-eq" />
        <ellipse rx={R * 0.32} ry={R} className="nbo-eq" />
        <g className="nbo-back">{back.map((d, i) => <circle key={i} cx={d.x * R} cy={d.y * R} r={d.r * 0.8} className={`nbo-dot k-${d.kind}`} />)}</g>
        <circle r={R} className="nbo-rim" />
        <g className="nbo-front">{front.map((d, i) => <circle key={i} cx={d.x * R} cy={d.y * R} r={d.r} className={`nbo-dot k-${d.kind}`} />)}</g>
      </svg>
      <div className="nbo-side">
        <h2 id="nbo-title">Indexed in the fact graph</h2>
        <p className="nbo-total"><Link href="/facts"><strong>{orbit.entities.toLocaleString('en-US')}</strong> entities</Link> · <strong>{orbit.facts.toLocaleString('en-US')}</strong> facts{orbit.truncated ? ' (the first read; more exist)' : ''}</p>
        <ul className="nbo-kinds">
          {orbit.kinds.map((k) => (
            <li key={k.id}><span className={`nbo-sw k-${k.id}`} aria-hidden="true">{k.glyph}</span>{k.label}<strong>{k.count}</strong></li>
          ))}
        </ul>
        {orbit.predicates.length > 0 && (
          <p className="muted small nbo-preds">Most said: {orbit.predicates.map((p, i) => <span key={p.predicate}>{i ? ' · ' : ''}<Link href={`/facts?view=table&predicate=${encodeURIComponent(p.predicate)}`}>{p.predicate}</Link> {p.count}</span>)}</p>
        )}
      </div>
    </section>
  )
}
