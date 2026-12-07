import { notFound } from 'next/navigation'
import { Activity } from 'lucide-react'
import { RunsError, hub, type RunDetail } from '@/lib/hub'
import { RunPill, short, when } from '@/components/RunParts'
import { RunActions } from '@/components/RunControls'
import { OriginBadge, RunDetailCockpit } from '@/components/RunDetailCockpit'
import { originOf } from '@/lib/acpx'
import { controlAllowed, offers, runDiagnosis, runTopology } from '../control'
import { operationalBadge } from '@/lib/operational-graphs'
import { messageText, normalizeActivity } from '@/lib/hub-activity-stream'
import { RunDetailActivityDeck } from '@/components/interactions/decks'
import { boxActivity } from '../../activity-view'

export const dynamic = 'force-dynamic'

type Failed = { failed: true; status: 400 | 500; error: string }

export default async function Run({ params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params
  let answer: RunDetail | Failed
  try { answer = await hub().runs.get(runId) } catch (e) {
    if (!(e instanceof RunsError)) throw e
    if (e.status === 404) notFound()
    answer = { failed: true, status: e.status, error: e.message }
  }
  const control = 'failed' in answer || !answer.available ? false : await controlAllowed()
  // Spec 0029: the run's graph, drawn with its verdicts, when loop-engine can be asked for it.
  const drawn = 'failed' in answer || !answer.available ? null : await runTopology(answer.run.graph_id)
  // Spec 0040: the stall and fault localization, read from loop-engine.
  const dx = 'failed' in answer || !answer.available ? null : await runDiagnosis(answer.run.run_id)
  // Spec 0062: the runs beside it, for its parent and children in the org chart, and the agent boxes it ran (an admin's,
  // loop control on); either read failing is none, never a failed page.
  const live = 'failed' in answer || !answer.available ? null : answer
  const family = live ? await hub().runs.list({ status: null, limit: 100 }).then((l) => (l.available ? l.runs : [])).catch(() => []) : []
  const boxes = live ? await boxActivity({ runId: live.run.run_id, limit: 50, details: 4 }) : null
  return (
    <>
      {/* Spec 0053: the shell's breadcrumb (Central Hub / Loops / <run>) is the page's only one. */}
      <div className="wb-page-head"><h1><Activity size={24} aria-hidden="true" /> Run</h1></div>
      {'failed' in answer ? (answer.status === 400 ? <p className="needs"><strong>This is not a run id.</strong> {answer.error}.</p> : <p className="needs"><strong>The run cannot be read.</strong> {answer.error}.</p>)
        : !answer.available ? <p className="needs"><strong>Not connected.</strong> {answer.detail}.</p>
        : (
          <>
            {/* Spec 0068 (UI-LAYOUT): the id and the receipt wrap, so the table fits a 390px phone without scrolling. */}
            <table className="sys-table rd-summary">
              <tbody>
                <tr><th>Run</th><td><code className="wrap">{answer.run.run_id}</code></td></tr>
                <tr><th>Status</th><td><RunPill status={answer.run.status} /></td></tr>
                <tr><th>Graph</th><td>{answer.run.graph_id}{operationalBadge(answer.run.graph_id) && <> <span className="gc-tag">{operationalBadge(answer.run.graph_id)}</span></>}</td></tr>
                <tr><th>Final node</th><td>{answer.run.final_node ?? <span className="muted">none yet</span>}</td></tr>
                <tr><th>Tokens</th><td>{answer.run.total_tokens_in} in, {answer.run.total_tokens_out} out</td></tr>
                <tr><th>Started</th><td>{when(answer.run.created_at, '')}</td></tr>
                <tr><th>Finished</th><td>{answer.run.finished_at ? when(answer.run.finished_at, '') : <span className="muted">not yet (updated {when(answer.run.updated_at, '')})</span>}</td></tr>
                <tr><th>Receipt</th><td>{answer.run.receipt_sha256 ? <code className="wrap">sha256 {answer.run.receipt_sha256}</code> : <span className="muted">none yet</span>}</td></tr>
              </tbody>
            </table>
            {/* Spec 0054: this run's escalation, checks and stamp, tree, judges and search, from its own steps and events. */}
            <RunDetailActivityDeck initial={normalizeActivity({ runs: [answer.run], details: [{ run: answer.run, steps: answer.steps, events: answer.events }], boxes: boxes?.boxes, boxEvents: boxes?.boxEvents })}
              poll={answer.run.status === 'RUNNING' || answer.run.status === 'PAUSED_ASK'} now={Date.now()} run={answer.run} family={family} />
            {control && <RunActions runId={answer.run.run_id} dryRun={dx?.diagnostics?.dry_run ?? null} {...offers(answer.run.status, answer.events)} />}
            <RunDetailCockpit run={answer.run} steps={answer.steps} events={answer.events} topology={drawn?.topology ?? null} topologyNote={drawn?.note ?? ''}
              diagnostics={dx?.diagnostics ?? null} diagnosticsNote={dx?.note ?? ''} now={Date.now()} tables={<>
              <h2>Steps</h2>
              {answer.steps_total > answer.steps.length && <p><strong>Showing the newest {answer.steps.length} of {answer.steps_total} steps.</strong></p>}
              {answer.steps.length ? (
                <table className="sys-table">
                  <thead><tr><th>#</th><th>Node</th><th>Round</th><th>Status</th><th>Verdict</th><th>Tokens</th><th>Receipt</th><th>At</th></tr></thead>
                  <tbody>
                    {answer.steps.map((s) => (
                      <tr key={`${s.step_index}-${s.node_id}-${s.receipt_sha256}`}>
                        <td>{s.step_index}</td><td>{s.node_id}<OriginBadge origin={originOf(dx?.diagnostics?.origins ?? [], s)} /></td><td>{s.round_num}</td><td>{s.status}</td>
                        <td>{s.verdict ?? <span className="muted">none</span>}</td>
                        <td>{s.tokens_in} in<br /><small>{s.tokens_out} out</small></td>
                        <td><code title={s.receipt_sha256}>{short(s.receipt_sha256)}</code></td>
                        <td>{when(s.created_at, '')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p>No step has settled yet.</p>}
              <h2>Events</h2>
              {answer.events_total > answer.events.length && <p><strong>Showing the newest {answer.events.length} of {answer.events_total} events.</strong></p>}
              {answer.events.length ? (
                <table className="sys-table">
                  <thead><tr><th>Kind</th><th>Node</th><th>Step</th><th>At</th></tr></thead>
                  <tbody>
                    {answer.events.map((e, i) => (
                      <tr key={i}><td>{e.kind}{e.message && <> · {messageText(e.message)}</>}</td><td>{e.node_id ?? ''}</td><td>{e.step_index ?? ''}</td><td>{when(e.created_at, '')}</td></tr>
                    ))}
                  </tbody>
                </table>
              ) : <p>No event yet.</p>}
            </>} />
          </>
        )}
    </>
  )
}
