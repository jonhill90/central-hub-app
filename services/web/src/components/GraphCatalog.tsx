// /loops' graph catalog (spec 0047): every graph loop-engine can start, from the GET /graphs the page made already (an
// admin's start form, or the graph view), each linking to its drawing. The operational graphs of arXiv:2608.21156v2
// (task-dag-execute, error-recovery, contradiction-resolve) are marked. No call of its own.
import Link from 'next/link'
import { Workflow } from 'lucide-react'
import type { GraphEntry } from '@/lib/loop-control'

export const OPERATIONAL_GRAPHS: Readonly<Record<string, string>> = {
  'task-dag-execute.json': 'G-Exec · parallel task DAG',
  'error-recovery.json': 'G-Recover · error recovery',
  'contradiction-resolve.json': 'G-Contradict · contradictions',
}

export function GraphCatalog({ graphs }: { graphs: GraphEntry[] }) {
  const valid = graphs.filter((g) => g.valid)
  if (!valid.length) return null
  return (
    <section className="gc-panel" aria-labelledby="gc-title">
      <h2 id="gc-title"><Workflow size={18} aria-hidden="true" /> Graph catalog <span className="wb-count">{valid.length}</span></h2>
      <ul className="gc-list">
        {valid.map((g) => (
          <li key={g.name} className={OPERATIONAL_GRAPHS[g.name] ? 'gc-op' : undefined}>
            <Link href={`/runs?view=graph&graph=${encodeURIComponent(g.name)}`} title={g.description}>
              <b>{g.id ?? g.name}</b>
              <small className="muted">{g.node_count ?? '?'} nodes{g.max_rounds ? ` · ≤${g.max_rounds} rounds` : ''}</small>
              {OPERATIONAL_GRAPHS[g.name] && <span className="gc-tag">{OPERATIONAL_GRAPHS[g.name]}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
