// Spec 0054: /work and /notebook's X-research interactions.
//   TaskCoordinationStrip   who claimed which task, the hand-off arrows agent A -> agent B, and the coordination
//                           between agents, from the task board's real rows
//   NotebookReadActivityCard the notes agents read (a runtime fact citing a notebook note, or a run event naming one)
//                           and the facts they asserted from them
// No hook.
import Link from 'next/link'
import { BookOpen } from 'lucide-react'
import { ago, handoffFlows, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { IdleNote, VerbPill } from './parts'

const short = (s: string, n = 24) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function TaskCoordinationStrip({ events, now = null }: { events: readonly HubActivityEvent[]; now?: number | null }) {
  const claims = events.filter((e) => e.kind === 'task_claimed').slice(0, 6)
  const flows = handoffFlows(events).slice(0, 6)
  const moves = events.filter((e) => e.kind === 'task_moved' || e.kind === 'task_completed').slice(0, 4)
  const empty = !claims.length && !flows.length && !moves.length
  return (
    <section className="xr-card" aria-label="Task coordination" data-claims={claims.length} data-handoffs={flows.length}>
      <div className="xr-head"><h3>Task coordination</h3><span className="xr-sub">claims, hand-offs and moves between agents, from the board&apos;s history</span></div>
      {empty ? <IdleNote>No agent has claimed or handed off a task yet: a claim, an arrow from one agent to the next, and each move will show here as it happens.</IdleNote> : (
        <div className="xr-grid-3" style={{ margin: 0 }}>
          <div><h4 className="small muted" style={{ margin: '0 0 6px' }}>Claims</h4>
            {claims.length ? <ul className="xr-list">{claims.map((e) => <li key={e.id} data-claim={e.taskId}><VerbPill verb="claiming" /><strong>{short(e.agent)}</strong>{e.href ? <Link href={e.href}>{short(e.taskId ?? '', 28)}</Link> : null}<span className="xr-when">{ago(e.at, now)}</span></li>)}</ul> : <p className="muted small">None yet.</p>}
          </div>
          <div><h4 className="small muted" style={{ margin: '0 0 6px' }}>Hand-offs</h4>
            {flows.length ? <ul className="xr-list">{flows.map((f) => <li key={`${f.from}>${f.to}`} data-handoff={`${f.from}>${f.to}`}><span className="xr-handoff-arrow">{short(f.from, 16)} <i aria-hidden="true" /> {short(f.to, 16)}</span><span className="muted small">{f.count} {f.count === 1 ? 'task' : 'tasks'}</span></li>)}</ul> : <p className="muted small">None yet.</p>}
          </div>
          <div><h4 className="small muted" style={{ margin: '0 0 6px' }}>Moves</h4>
            {moves.length ? <ul className="xr-list">{moves.map((e) => <li key={e.id}><VerbPill verb={e.verb} /><span className="small">{e.label}</span></li>)}</ul> : <p className="muted small">None yet.</p>}
          </div>
        </div>
      )}
    </section>
  )
}

export function NotebookReadActivityCard({ events, now = null }: { events: readonly HubActivityEvent[]; now?: number | null }) {
  const reads = events.filter((e) => e.kind === 'notebook_read').slice(0, 8)
  const asserted = events.filter((e) => e.kind === 'fact_asserted' && reads.some((r) => r.factId === e.factId))
  return (
    <section className="xr-card" aria-label="Agent notebook reads" data-notebook-reads={reads.length}>
      <div className="xr-head"><h2><BookOpen size={16} aria-hidden="true" /> Agents reading the notebook</h2><span className="xr-sub">{reads.length ? `${reads.length} recent ${reads.length === 1 ? 'read' : 'reads'} · ${asserted.length} facts asserted from them` : 'live from the agents\' runtime facts and run events'}</span></div>
      {!reads.length ? <IdleNote>No agent has read a note lately: when one cites a note in a fact it asserts, the note, the agent and the fact show here.</IdleNote> : (
        <ul className="xr-list">
          {reads.map((e) => (
            <li key={e.id} className="xr-nb-read" data-read={e.target}>
              <span aria-hidden="true"><BookOpen size={16} /></span>
              <span><strong>{e.agent}</strong> <VerbPill verb="reading" /> <code>{e.target}</code>
                {e.nodeId && <> → <Link href={`/facts?${new URLSearchParams({ view: 'graph', focus: e.nodeId })}`}>{e.nodeId}</Link></>}
                <span className="xr-when"> · {ago(e.at, now) || e.at.slice(0, 16).replace('T', ' ')}</span></span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
