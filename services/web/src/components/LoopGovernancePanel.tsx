import Link from 'next/link'
import type { GraphTopology } from '@/lib/loop-control'
import { loopRules } from '@/lib/loop-governance'

export function LoopGovernancePanel({ graphs, source }: { graphs: GraphTopology[]; source: 'live' | 'bundled' }) {
  const rules = loopRules(graphs)
  return (
    <section className="hub-card p-4" data-testid="loop-governance" aria-label="Loop Governance">
      <h2>Loop Governance</h2>
      <p className="muted small">
        Round limits, judging steps and exits as each topology declares them ({source === 'live' ? 'live from loop-engine' : 'bundled with this build'}).
        These are limits, not runs; live executions are on <Link href="/runs">Runs</Link>.
      </p>
      {rules.length === 0 ? <p className="muted">No topology declares a retry loop.</p> : (
        <div className="overflow-x-auto">
          <table className="graphs-table">
            <thead><tr><th>Loop</th><th>Iteration limit and when used up</th><th>Judging steps</th><th>Exits</th></tr></thead>
            <tbody>
              {rules.map((r) => (
                <tr key={r.name}>
                  <td><Link href={`/loops?graph=${encodeURIComponent(r.name)}`}>{r.graph}</Link></td>
                  <td>
                    {r.loops.length === 0 ? 'no round limit on a retry edge' : r.loops.map((l) => (
                      <div key={`${l.from}-${l.to}`}>
                        {l.from} to {l.to}: {l.maxRounds === null ? 'no limit declared' : `at most ${l.maxRounds} ${l.maxRounds === 1 ? 'round' : 'rounds'}`}
                        {l.onExhausted ? `, then ${l.onExhausted}` : ''}
                      </div>
                    ))}
                  </td>
                  <td>{r.verifiers.join(', ') || 'none declared'}</td>
                  <td>{r.exits.join(', ') || 'none declared'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
