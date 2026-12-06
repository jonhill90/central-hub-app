'use client'
// Spec 0047: Run Task DAG on a parent task of /work. One button starts loop-engine's task-dag-execute graph for the
// task's sub-tasks, through POST /api/v1/runs, and says which run it started and whether it is a dry run. Spec 0056: it
// says whether each ready sub-task gets its own child run (on by default) and which loop a child runs.
import Link from 'next/link'
import { useState } from 'react'
import { GitBranch, Network } from 'lucide-react'
import { CHILD_GRAPHS, CHILD_GRAPH_DEFAULT, MAX_PARALLEL_DEFAULT, MAX_PARALLEL_MAX, taskDagRunBody } from '@/lib/task-dag-run'
import { send, sentence } from './workbench-api'

export function RunTaskDag({ parentId, subTaskCount, liveEnabled, withParallel = false }: { parentId: string; subTaskCount: number; liveEnabled: boolean; withParallel?: boolean }) {
  const [state, setState] = useState<{ kind: 'busy' | 'ok' | 'error'; text: string; runId?: string } | null>(null)
  const [parallel, setParallel] = useState(MAX_PARALLEL_DEFAULT)
  const [childRuns, setChildRuns] = useState(true)
  const [childGraph, setChildGraph] = useState<string>(CHILD_GRAPH_DEFAULT)
  async function run() {
    setState({ kind: 'busy', text: 'Starting…' })
    const r = await send<{ run_id: string }>('POST', '/api/v1/runs', taskDagRunBody(parentId, liveEnabled, parallel, { childRuns, childGraph }))
    if (!r.ok || typeof r.result?.run_id !== 'string') return setState({ kind: 'error', text: `Not started: ${sentence(r.ok ? 'no run id came back' : r.error)}` })
    const children = childRuns ? `, a child run per ready sub-task (${childGraph} unless a task names its own)` : ''
    setState({ kind: 'ok', text: liveEnabled ? `Live run started${children}` : `Dry run started (reads the board, changes nothing${childRuns ? '; names the child runs it would start' : ''})`, runId: r.result.run_id })
  }
  const mode = liveEnabled ? 'live' : 'dry run'
  return (
    <span className="dag-run">
      {withParallel && (
        <label className="dag-par" title="At most this many sub-tasks open at once">Max parallel
          <input type="number" min={1} max={MAX_PARALLEL_MAX} value={parallel} onChange={(e) => setParallel(Number(e.target.value) || 1)} />
        </label>
      )}
      {withParallel && (
        <label className="dag-par" title="Start a child run per ready sub-task, as its assignee or the agent whose capabilities cover it; the DAG run waits without holding a slot">
          <input type="checkbox" checked={childRuns} onChange={(e) => setChildRuns(e.target.checked)} />Child runs
        </label>
      )}
      {withParallel && childRuns && (
        <label className="dag-par" title="The loop a child runs when its sub-task has no graph: label">Child loop
          <select value={childGraph} onChange={(e) => setChildGraph(e.target.value)}>
            {CHILD_GRAPHS.map((g) => <option key={g} value={g}>{g.replace(/\.json$/, '')}</option>)}
          </select>
        </label>
      )}
      <button type="button" className="btn sm dag-btn" disabled={state?.kind === 'busy'} onClick={run}
        title={`Run task-dag-execute over this task's ${subTaskCount} sub-task${subTaskCount === 1 ? '' : 's'} (${mode}${childRuns ? `, child runs of ${childGraph}` : ''})`}>
        <Network size={13} aria-hidden="true" />Run Task DAG<span className="dag-mode">{mode}</span>{childRuns && <span className="dag-mode" data-child-runs="on">child runs</span>}
      </button>
      {state && <span className={`dag-note ${state.kind}`} role="status">{state.text}{state.runId && <> · <Link href={`/runs/${encodeURIComponent(state.runId)}`}><GitBranch size={12} aria-hidden="true" />{state.runId}</Link></>}</span>}
    </span>
  )
}
