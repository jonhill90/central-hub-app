'use client'
// One run's visual cockpit on /runs/[runId] (spec 0029): its graph with each step's latest verdict on it, the receipt
// stamp once delivered, and one timeline of its steps and events, oldest first. The tables tab holds the page's step
// and event tables unchanged; both are in the page, and the tab only chooses which shows. Spec 0040: above the graph, the
// Diagnosis & Recovery Frontier card shows loop-engine's stall assessment and fault localization, and the graph rings
// the frontier node. Spec 0044: the Lease panel (who holds the run, its heartbeat and expiry), and each step a
// deterministic engine decided or an acpx harness ran marked as such in the timeline and the steps table. Spec 0062
// (XR-HILL90-PATTERNS): beside the graph, the run inspector on a frosted glass side panel (.glass-panel): the lease, where
// the run stands, its verdicts and the run that started it; the graph's own node inspector is glass too (app.css).
import Link from 'next/link'
import { useState, type ReactNode } from 'react'
import { Activity, CircleAlert, CircleCheck, Cpu, HeartPulse, LifeBuoy, Lock, Network, ShieldCheck, Table2 } from 'lucide-react'
import type { RunDiagnostics, StepOrigin } from '@/lib/run-diagnostics'
import type { RunEvent, RunLease, RunStep, RunSummary } from '@/lib/hub'
import { ageSeconds, heartbeatAge, originOf } from '@/lib/acpx'
import type { GraphTopology } from '@/lib/loop-control'
import { nodeMarks } from '@/lib/graph-layout'
import { GraphTopologySvg, ReceiptStamp } from './GraphTopologySvg'
import { AgentTraceTimeline, buildTraceNodesFromRun } from './AgentTraceTimeline'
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

const LEASE_TEXT: Record<RunLease['state'], string> = { active: 'held', expired: 'expired', released: 'released', ended: 'ended', none: 'no lease' }

/** Spec 0044: the run's lease. `now` is the server's clock at render, so the page and the browser say the same age. */
export function LeasePanel({ lease, now }: { lease: RunLease | null; now: number }) {
  if (!lease) return null
  const hb = now ? ageSeconds(lease.heartbeat_at, now) : null
  const until = lease.expires_at ? Date.parse(lease.expires_at) : NaN
  const left = now && !Number.isNaN(until) ? Math.max(0, Math.round((until - now) / 1000)) : null
  return (
    <section className={`lease-card l-${lease.state}`} aria-label="Lease">
      <h2><Lock size={16} aria-hidden="true" />Lease <span className={`lease-pill l-${lease.state}`}><span className="wb-dot" aria-hidden="true" />{LEASE_TEXT[lease.state]}</span></h2>
      <dl className="lease-kv">
        <div><dt>Owner</dt><dd>{lease.owner ? <code>{lease.owner}</code> : <span className="muted">nobody</span>}</dd></div>
        <div><dt><HeartPulse size={12} aria-hidden="true" /> Heartbeat</dt><dd title={lease.heartbeat_at ?? undefined}>{lease.heartbeat_at ? (hb !== null ? heartbeatAge(hb) : when(lease.heartbeat_at, '')) : <span className="muted">none</span>}</dd></div>
        <div><dt>Expires</dt><dd title={lease.expires_at ?? undefined}>{lease.expires_at ? `${when(lease.expires_at, '')}${lease.state === 'active' && left !== null ? ` (in ${heartbeatAge(left).replace(' ago', '')})` : ''}` : <span className="muted">never set</span>}</dd></div>
      </dl>
    </section>
  )
}

/** Spec 0044: a step's origin badge: "deterministic · blast_radius" for an engine, "via codex-acpx" for a harness. */
export function OriginBadge({ origin }: { origin: StepOrigin | undefined }) {
  if (!origin) return null
  return (
    <>
      {origin.engine && <span className="og-badge det" title={`Decided by loop-engine's deterministic ${origin.engine} engine, not a model`}><ShieldCheck size={11} aria-hidden="true" />deterministic · {origin.engine}</span>}
      {origin.harness && <span className="og-badge via" title={`Run by an acpx worker through ${origin.harness}`}><Cpu size={11} aria-hidden="true" />via {origin.harness}</span>}
    </>
  )
}

function EventTimeline({ steps, events, origins = [] }: { steps: RunStep[]; events: RunEvent[]; origins?: StepOrigin[] }) {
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
                <OriginBadge origin={originOf(origins, s)} />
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

const ACTION_TEXT: Record<string, string> = {
  retry: 'Retry it where it failed: the step crashed, timed out or answered malformed.',
  rework: 'Rework from the worker whose output the gate judged; the gate runs again on the new output.',
  decide: 'A person decides: the check was answered BLOCKED or ESCALATE, not crashed.',
}
const STALL_LABEL: Record<string, string> = { moving: 'Moving', stalled_unacknowledged: 'Stalled', stalled_already_escalated: 'Stalled, escalated', unreadable: 'Unreadable' }

/** Spec 0040: where the run deviated, what is safe to keep, what is affected, and the node to resume from. */
export function DiagnosisCard({ d, note }: { d: RunDiagnostics | null; note: string }) {
  if (!d) return <section className="dx-card" aria-label="Diagnosis and recovery frontier"><h2><LifeBuoy size={18} aria-hidden="true" />Diagnosis &amp; Recovery Frontier</h2><p className="muted small">{note}</p></section>
  const f = d.fault
  const healthy = f.first_deviation_node === null
  // A run that is not running is not "moving": the stall reading is of its steps, said so only while it runs.
  const stallLabel = !d.stall.active && d.stall.state === 'moving' ? 'Stopped' : STALL_LABEL[d.stall.state]
  const stallText = d.stall.active ? d.stall.reason : 'it is not running now'
  return (
    <section className={`dx-card${healthy ? ' ok' : ''}`} aria-label="Diagnosis and recovery frontier">
      <h2><LifeBuoy size={18} aria-hidden="true" />Diagnosis &amp; Recovery Frontier
        <span className={`dx-stall s-${d.stall.active ? d.stall.state : `${d.stall.state} idle`}`} title={d.stall.reason}><Activity size={13} aria-hidden="true" />{stallLabel}{d.stall.idle_steps ? ` · ${d.stall.idle_steps} idle step${d.stall.idle_steps === 1 ? '' : 's'}` : ''}</span>
        {d.dry_run !== null && <span className={`dx-mode${d.dry_run ? '' : ' live'}`}>{d.dry_run ? 'dry run' : 'live run'}</span>}
      </h2>
      <p className="dx-summary">{f.summary}</p>
      {healthy ? (
        <p className="dx-ok"><CircleCheck size={15} aria-hidden="true" />No unrecovered deviation{f.checkpoint_next_node ? <> · the checkpoint resumes at <code>{f.checkpoint_next_node}</code></> : null}.</p>
      ) : (
        <div className="dx-grid">
          <div className="dx-cell dx-dev">
            <span className="dx-k"><CircleAlert size={13} aria-hidden="true" />First deviation</span>
            <code className="dx-node">{f.first_deviation_node}</code>
            {f.first_deviation && <small className="muted">step {f.first_deviation.step_index ?? '?'} · {f.first_deviation.verdict ?? f.first_deviation.status}{f.first_deviation.panel ? ` · in ${f.first_deviation.panel}` : ''}</small>}
          </div>
          <div className="dx-cell dx-frontier">
            <span className="dx-k"><LifeBuoy size={13} aria-hidden="true" />Recovery frontier</span>
            <code className="dx-node">{f.recovery_frontier_node ?? '—'}</code>
            {f.recovery_action && <small>{f.recovery_action}: {ACTION_TEXT[f.recovery_action]}</small>}
          </div>
          <div className="dx-cell">
            <span className="dx-k"><ShieldCheck size={13} aria-hidden="true" />Trusted, kept ({f.trusted_nodes.length})</span>
            <span className="dx-chips">{f.trusted_nodes.length ? f.trusted_nodes.map((n) => <code key={n} className="dx-chip ok">{n}</code>) : <small className="muted">none upstream</small>}</span>
          </div>
          <div className="dx-cell">
            <span className="dx-k"><CircleAlert size={13} aria-hidden="true" />Affected downstream ({f.affected_nodes.length})</span>
            <span className="dx-chips">{f.affected_nodes.map((n) => <code key={n} className={`dx-chip${n === f.recovery_frontier_node ? ' frontier' : ''}`}>{n}</code>)}</span>
          </div>
        </div>
      )}
      <p className="muted small dx-foot">From the run&apos;s recorded steps{f.basis === 'graph' ? ' and its graph' : ' (its graph file is not on loop-engine now)'}; {stallText}.{f.checkpoint_next_node && !healthy ? <> The checkpoint&apos;s own next node is <code>{f.checkpoint_next_node}</code>.</> : null}</p>
    </section>
  )
}

/** Spec 0062: the run inspector, a glass side panel: its lease, where it stands, its verdicts and its parent run. */
export function RunInspector({ run, steps, lease, frontier, now }: { run: RunSummary; steps: RunStep[]; lease: RunLease | null; frontier: string | null; now: number }) {
  const verdicts = steps.filter((s) => s.verdict)
  const pass = verdicts.filter((s) => s.verdict === 'PASS' || s.verdict === 'YES').length
  return (
    <aside className="glass-panel rd-inspector" aria-label="Run inspector">
      <h2>Inspector</h2>
      <dl className="kv small">
        <dt>Status</dt><dd><code>{run.status}</code></dd>
        <dt>At</dt><dd>{run.final_node ? <code>{run.final_node}</code> : <span className="muted">no node yet</span>}</dd>
        {frontier && <><dt>Frontier</dt><dd><code>{frontier}</code></dd></>}
        <dt>Steps</dt><dd>{steps.length} read · {verdicts.length ? `${pass}/${verdicts.length} verdicts passed` : 'no verdict yet'}</dd>
        <dt>Tokens</dt><dd>{run.total_tokens_in} in · {run.total_tokens_out} out</dd>
        <dt>Started by</dt><dd>{run.parent_run_id ? <Link href={`/runs/${encodeURIComponent(run.parent_run_id)}`}>{run.parent_run_id}</Link> : <span className="muted">no parent run</span>}</dd>
      </dl>
      <LeasePanel lease={lease} now={now} />
    </aside>
  )
}

export function RunDetailCockpit({ run, steps, events, topology, topologyNote, tables, diagnostics = null, diagnosticsNote = '', now = 0 }: {
  run: RunSummary; steps: RunStep[]; events: RunEvent[]; topology: GraphTopology | null; topologyNote: string; tables: ReactNode
  diagnostics?: RunDiagnostics | null; diagnosticsNote?: string; now?: number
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
        <DiagnosisCard d={diagnostics} note={diagnosticsNote} />
        <div className="rd-graph-grid">
          <div className="rd-graph">
            <h2>Graph</h2>
            {topology
              ? <GraphTopologySvg topology={topology} marks={marks} highlight={run.final_node} frontier={diagnostics?.fault.recovery_frontier_node ?? null} status={run.status} steps={steps} idPrefix="run-graph" label={`${topology.id} with this run's latest verdict on each step`} />
              : <p className="needs">{topologyNote}</p>}
          </div>
          <RunInspector run={run} steps={steps} lease={diagnostics?.lease ?? run.lease ?? null} frontier={diagnostics?.fault.recovery_frontier_node ?? null} now={now} />
        </div>
        <h2>Timeline</h2>
        <div className="mb-3">
          <AgentTraceTimeline
            title="Agent Trace Tree"
            nodes={buildTraceNodesFromRun(steps, events, diagnostics?.origins ?? [])}
          />
        </div>
        <EventTimeline steps={steps} events={events} origins={diagnostics?.origins ?? []} />
      </section>
      <section id="panel-tables" role="tabpanel" aria-labelledby="tab-tables" hidden={tab !== 'tables'}>
        {tables}
      </section>
    </>
  )
}
