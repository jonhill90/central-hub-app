import Link from 'next/link'
import { ListChecks } from 'lucide-react'
import { hub, type WorkItem } from '@/lib/hub'
import { WorkBoardClient } from '@/components/WorkBoardClient'
import { workBoardView, workTaskDetail } from '../work-board-view'
import { controlAllowed, startGraphs } from '../runs/control'
import { activityView } from '../activity-view'
import { WorkActivityDeck } from '@/components/interactions/decks'
import { WorkBacklog } from '@/components/WorkBacklog'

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

// Spec 0039: the live task board (loop-engine's /workbench/tasks, read on this request and changed through
// /api/v1/workbench/tasks/*), and, folded shut, the notebook's work graph (spec 0012) as Legacy Catalog Threads.
// Spec 0070: the notebook's Program Backlog (spec 0067) comes first, right under the head, so its live items are on the
// first screen of a phone and a desktop; then the live coordination (one row while no task event is read), then the
// board.
export default async function Work({ searchParams }: { searchParams: Promise<{ project?: string; view?: string; task?: string }> }) {
  const sp = await searchParams
  const task = (sp.task ?? '').slice(0, 80) || undefined
  // Spec 0067: and the notebook's program backlog, for the Program Backlog panel (spec 0070: first under the head).
  const [w, board, detail, control, backlog] = await Promise.all([hub().work(), workBoardView(), workTaskDetail(task), controlAllowed(),
    hub().notebook.backlog().catch(() => ({ connected: false as const, reason: 'the program backlog cannot be read' }))])
  // Spec 0047: Run Task DAG for an admin, live when loop-engine runs live runs, else a dry run.
  const dagRun = control ? { liveEnabled: (await startGraphs()).liveEnabled } : null
  const project = (sp.project ?? '').slice(0, 40)
  // Spec 0054: the board's live coordination (claims, hand-offs, moves) and its night shift; with loop control off, the
  // read-only copy of the board's tasks.
  const activity = await activityView({ work: true, details: 0, tasks: board.board?.tasks ?? board.fallback?.board?.tasks ?? null, taskDetails: detail ? [detail] : [] })
  return (
    <>
      <div className="wb-page-head">
        <h1><ListChecks size={24} aria-hidden="true" /> Work &amp; Coordination</h1>
        <p className="muted">One shared queue for every agent and the owner: claim a task, hand it off with a note, link its loop run. Every change is kept in the task&apos;s append-only history.</p>
      </div>
      <WorkBacklog read={backlog} />
      <WorkActivityDeck initial={activity.events} poll={activity.poll} now={activity.now} />
      <WorkBoardClient view={board} initialView={sp.view === 'table' ? 'table' : sp.view === 'dag' ? 'dag' : 'board'} initialTask={task} initialDetail={detail} dagRun={dagRun} />
      <details className="wk-legacy" open={Boolean(project) || undefined}>
      <summary>Legacy Catalog Threads <small className="muted">the notebook&apos;s work graph</small></summary>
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
      </details>
    </>
  )
}
