// Spec 0053: every loop definition as a card with its picture: the graph's small drawing (GraphThumb), its id, its
// counts and its description, linking to the full drawing on /loops (spec 0076; it was /runs' graph view). /harness
// shows it to every visitor, so the catalog is never "None to show.": the bundled graphs (src/lib/bundled-graphs.ts)
// are drawn when loop-engine's own list cannot be read, and the heading says which list it is. No hook.
import Link from 'next/link'
import { Workflow } from 'lucide-react'
import type { GraphEntry } from '@/lib/loop-control'
import { BUNDLED_SOURCE, bundledTopology } from '@/lib/bundled-graphs'
import { OPERATIONAL_GRAPHS, isOperational } from '@/lib/operational-graphs'
import { GraphThumb } from './GraphThumb'

export function LoopGraphGallery({ graphs, source, note }: { graphs: GraphEntry[]; source: 'live' | 'bundled'; note?: string | null }) {
  const valid = graphs.filter((g) => g.valid)
  return (
    <section className="lgg" aria-labelledby="lgg-title" data-graph-source={source}>
      <div className="lgg-head">
        <h2 id="lgg-title"><Workflow size={20} aria-hidden="true" /> Loop graphs <span className="muted small">{valid.length}</span></h2>
        <span className={`pill ${source === 'live' ? 'ok' : ''}`}>{source === 'live' ? 'live from loop-engine' : BUNDLED_SOURCE}</span>
      </div>
      {source === 'bundled' && note && <p className="muted small lgg-note">{note} These are the graphs this build ships with; a run starts only once loop control is on.</p>}
      <ul className="lgg-grid">
        {valid.map((g) => {
          const t = bundledTopology(g.name)
          const op = isOperational(g.name)
          return (
            <li key={g.name} className={`card lgg-card${op ? ' lgg-op' : ''}`}>
              <Link href={`/loops?graph=${encodeURIComponent(g.name)}`} className="lgg-link">
                <div className="lgg-thumb">{t ? <GraphThumb topology={t} label={`${g.id ?? g.name}: ${t.nodes.length} steps`} /> : <span className="muted small">drawn on /runs</span>}</div>
                <div className="lgg-top">
                  <strong className="lgg-id">{g.id ?? g.name}</strong>
                  <span className="badge">{op ? 'operational' : 'delivery'}</span>
                </div>
                <small className="lgg-counts muted">
                  {g.node_count ?? t?.nodes.length ?? '?'} nodes{t ? ` · ${t.edges.length} edges` : ''}{t && t.panels.length ? ` · ${t.panels.length} panel${t.panels.length === 1 ? '' : 's'}` : ''}{g.max_rounds ? ` · ≤${g.max_rounds} rounds` : ''}
                </small>
                {op && <small className="gc-tag">{OPERATIONAL_GRAPHS[g.name]}</small>}
                {g.description && <p className="lgg-desc small">{g.description}</p>}
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
