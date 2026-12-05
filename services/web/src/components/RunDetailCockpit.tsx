'use client'
// One run's visual cockpit on /runs/[runId] (spec 0029): its graph with each step's latest verdict on it, the receipt
// stamp once delivered, and one timeline of its steps and events, oldest first. The tables tab holds the page's step
// and event tables unchanged; both are in the page, and the tab only chooses which shows.
import { useState, type ReactNode } from 'react'
import { Network, Table2 } from 'lucide-react'
import type { RunEvent, RunStep, RunSummary } from '@/lib/hub'
import type { GraphTopology } from '@/lib/loop-control'
import { nodeMarks } from '@/lib/graph-layout'
import { GraphTopologySvg, ReceiptStamp } from './GraphTopologySvg'
import { short, when } from './RunParts'

type Item = { at: string; order: number; step?: RunStep; event?: RunEvent }
const TONE: Record<string, string> = { PASS: 'pass', FAIL: 'fail', BLOCKED: 'blocked', ESCALATE: 'blocked' }

/** Steps and events in one list, oldest first; at the same instant an event comes before the step it names. */
export function timeline(steps: RunStep[], events: RunEvent[]): Item[] {
  const items: Item[] = [
    ...events.map((e, i) => ({ at: e.created_at, order: i, event: e })),
    ...steps.map((s, i) => ({ at: s.created_at, order: events.length + i, step: s })),
  ]
  return items.sort((a, b) => a.at.localeCompare(b.at) || a.order - b.order)
}

function EventTimeline({ steps, events }: { steps: RunStep[]; events: RunEvent[] }) {
  const items = timeline(steps, events)
  if (!items.length) return <p className="muted">No step or event yet.</p>
  return (
    <ol className="timeline">
      {items.map((it, i) => {
        if (it.event) {
          const e = it.event
          return (
            <li key={`e${i}`} className={`tl-item tl-event ev-${e.kind}`}>
              <span className="tl-dot" aria-hidden="true" />
              <div className="tl-body">
                <div className="tl-head"><strong>{e.kind}</strong>{e.node_id && <> at <code>{e.node_id}</code></>}{e.step_index !== null && <span className="muted"> · step {e.step_index}</span>}</div>
                <small className="muted">{when(e.created_at, '')}</small>
              </div>
            </li>
          )
        }
        const s = it.step!
        const tone = s.status !== 'ok' ? 'fail' : s.verdict ? TONE[s.verdict] ?? 'done' : 'done'
        return (
          <li key={`s${i}`} className={`tl-item tl-step m-${tone}`}>
            <span className="tl-dot" aria-hidden="true" />
            <div className="tl-body">
              <div className="tl-head">
                <span className="muted">#{s.step_index}</span> <strong>{s.node_id}</strong> <span className="muted">round {s.round_num}</span>
                <span className={`pill verdict m-${tone}`}>{s.status !== 'ok' ? s.status : s.verdict ?? 'done'}</span>
              </div>
              <details>
                <summary><small>{when(s.created_at, '')} · {s.tokens_in}/{s.tokens_out} tokens · receipt {short(s.receipt_sha256)}</small></summary>
                <dl className="kv small"><dt>Status</dt><dd>{s.status}</dd><dt>Verdict</dt><dd>{s.verdict ?? 'none'}</dd><dt>Receipt</dt><dd><code className="wrap">sha256 {s.receipt_sha256}</code></dd></dl>
              </details>
            </div>
          </li>
        )
      })}
    </ol>
  )
}

export function RunDetailCockpit({ run, steps, events, topology, topologyNote, tables }: {
  run: RunSummary; steps: RunStep[]; events: RunEvent[]; topology: GraphTopology | null; topologyNote: string; tables: ReactNode
}) {
  const [tab, setTab] = useState<'cockpit' | 'tables'>('cockpit')
  const marks = nodeMarks(steps, events, run.status)
  return (
    <>
      <div className="tabs" role="tablist" aria-label="Run views">
        <button type="button" role="tab" id="tab-cockpit" aria-controls="panel-cockpit" aria-selected={tab === 'cockpit'} onClick={() => setTab('cockpit')}><Network size={16} aria-hidden="true" />Visual cockpit</button>
        <button type="button" role="tab" id="tab-tables" aria-controls="panel-tables" aria-selected={tab === 'tables'} onClick={() => setTab('tables')}><Table2 size={16} aria-hidden="true" />Detailed tables</button>
      </div>
      <section id="panel-cockpit" role="tabpanel" aria-labelledby="tab-cockpit" hidden={tab !== 'cockpit'}>
        {run.status === 'DELIVERED' && run.receipt_sha256 && <ReceiptStamp sha={run.receipt_sha256} />}
        <h2>Graph</h2>
        {topology
          ? <GraphTopologySvg topology={topology} marks={marks} highlight={run.final_node} status={run.status} steps={steps} idPrefix="run-graph" label={`${topology.id} with this run's latest verdict on each step`} />
          : <p className="needs">{topologyNote}</p>}
        <h2>Timeline</h2>
        <EventTimeline steps={steps} events={events} />
      </section>
      <section id="panel-tables" role="tabpanel" aria-labelledby="tab-tables" hidden={tab !== 'tables'}>
        {tables}
      </section>
    </>
  )
}
