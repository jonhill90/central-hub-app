import Link from 'next/link'
import { ListChecks } from 'lucide-react'
import { hub, type WorkItem } from '@/lib/hub'

export const dynamic = 'force-dynamic'

const age = (s: number) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`)
const live = (o: { state: string; resolved: boolean }) => !o.resolved && ['working', 'blocked', 'review_ready', 'done'].includes(o.state)

function Table({ rows }: { rows: WorkItem[] }) {
  return (
    <table className="sys-table">
      <thead><tr><th>Item</th><th>State</th><th>Owner</th><th>Next step</th><th>Held by</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>{r.title}<br /><small>{r.id}{r.workstream ? ` · workstream ${r.workstream}` : ''}</small></td>
            <td><span className="pill">{r.state}</span></td>
            <td>{r.owners.length ? r.owners.map((o) => (<span key={o.id}>{o.title} <small>({o.resolved ? 'resolved' : o.state}{live(o) ? '' : ', not live'})</small><br /></span>)) : <strong>nobody</strong>}</td>
            <td>{r.nextStep || <strong>none recorded</strong>}</td>
            <td>{r.gates.length ? r.gates.join(', ') : ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default async function Work({ searchParams }: { searchParams: Promise<{ project?: string }> }) {
  const w = await hub().work()
  const project = ((await searchParams).project ?? '').slice(0, 40)
  return (
    <>
      <p><Link href="/">Hub</Link></p>
      <h1><ListChecks size={24} aria-hidden="true" /> Work</h1>
      <p className="needs">Every open task and plan step the agents&apos; notebook tracks, with its owner thread, its state and what is stuck. It shows and never changes anything.</p>
      {!w.connected ? <p className="needs"><strong>Not connected.</strong> {w.reason}.</p> : (() => {
        const g = w.graph
        const steps = g.items.filter((i) => i.kind === 'plan step').sort((a, b) => a.layer.localeCompare(b.layer) || a.id.localeCompare(b.id))
        const asks = g.items.filter((i) => i.kind !== 'plan step')
        return (
          <>
            <p>Built from the live thread read of <time dateTime={g.snapshotReadAt}>{g.snapshotReadAt.replace('T', ' ').slice(0, 16)} UTC</time> ({age(g.ageSeconds)} ago).{g.stale && <strong> This graph is old: the pass that refreshes it may have stopped.</strong>}{' '}
              {g.items.length} open items, {g.findings.length} stuck-work findings.</p>
            <h2>Stuck work</h2>
            {g.findings.length ? (
              <table className="sys-table">
                <thead><tr><th>Kind</th><th>What</th><th>Who fixes it</th></tr></thead>
                <tbody>{g.findings.map((f, i) => (<tr key={f.kind + f.node + i}><td><span className="pill">{f.kind}</span></td><td>{f.node.slice(0, 24)}: {f.what}</td><td>{f.fix}</td></tr>))}</tbody>
              </table>
            ) : <p>No stuck work found in this graph.</p>}
            {g.gates.length > 0 && (<><h2>Waiting on a person</h2><ul>{g.gates.map((x) => (<li key={x.id}>{x.card}</li>))}</ul></>)}
            <h2>Tasks{project ? ` of ${project}` : ' by project'}</h2>
            {(() => {
              const all = g.tasks ?? []
              const projects = [...new Set(all.map((t) => t.project))].sort()
              const rows = (project ? all.filter((t) => t.project === project) : all).sort((a, b) => a.project.localeCompare(b.project) || a.id.localeCompare(b.id))
              return (
                <>
                  <p>Projects: <Link href="/work">all</Link> {projects.map((p) => (<span key={p}> · <Link href={`/work?project=${encodeURIComponent(p)}`}>{p}</Link></span>))}</p>
                  {rows.length ? (
                    <table className="sys-table">
                      <thead><tr><th>Task</th><th>Project</th><th>State</th><th>Owner</th><th>Landed</th></tr></thead>
                      <tbody>{rows.map((t) => (<tr key={t.id + t.project}><td>{t.title}<br /><small>{t.id}</small></td><td>{t.project}</td><td><span className="pill">{t.state}</span></td><td>{t.owner}</td><td>{t.landed}</td></tr>))}</tbody>
                    </table>
                  ) : <p>No open tasks{project ? ` for ${project}` : ''} in this graph.</p>}
                </>
              )
            })()}
            <h2>Plan, in order: harness, loops, graphs, ontology</h2>
            {steps.length ? <Table rows={steps} /> : <p>No open plan steps.</p>}
            <h2>Open asks</h2>
            {asks.length ? <Table rows={asks} /> : <p>No open asks.</p>}
          </>
        )
      })()}
    </>
  )
}
