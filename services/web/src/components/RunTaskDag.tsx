'use client'
// Spec 0047: Run Task DAG on a parent task of /work. One button starts loop-engine's task-dag-execute graph for the
// task's sub-tasks, through POST /api/v1/runs, and says which run it started and whether it is a dry run.
import Link from 'next/link'
import { useState } from 'react'
import { GitBranch, Network } from 'lucide-react'
import { MAX_PARALLEL_DEFAULT, MAX_PARALLEL_MAX, taskDagRunBody } from '@/lib/task-dag-run'
import { send, sentence } from './workbench-api'

export function RunTaskDag({ parentId, subTaskCount, liveEnabled, withParallel = false }: { parentId: string; subTaskCount: number; liveEnabled: boolean; withParallel?: boolean }) {
  const [state, setState] = useState<{ kind: 'busy' | 'ok' | 'error'; text: string; runId?: string } | null>(null)
  const [parallel, setParallel] = useState(MAX_PARALLEL_DEFAULT)
  async function run() {
    setState({ kind: 'busy', text: 'Starting…' })
    const r = await send<{ run_id: string }>('POST', '/api/v1/runs', taskDagRunBody(parentId, liveEnabled, parallel))
    if (!r.ok || typeof r.result?.run_id !== 'string') return setState({ kind: 'error', text: `Not started: ${sentence(r.ok ? 'no run id came back' : r.error)}` })
    setState({ kind: 'ok', text: liveEnabled ? 'Live run started' : 'Dry run started (reads the board, changes nothing)', runId: r.result.run_id })
  }
  const mode = liveEnabled ? 'live' : 'dry run'
  return (
    <span className="dag-run">
      {withParallel && (
        <label className="dag-par" title="At most this many sub-tasks open at once">Max parallel
          <input type="number" min={1} max={MAX_PARALLEL_MAX} value={parallel} onChange={(e) => setParallel(Number(e.target.value) || 1)} />
        </label>
      )}
      <button type="button" className="btn sm dag-btn" disabled={state?.kind === 'busy'} onClick={run}
        title={`Run task-dag-execute over this task's ${subTaskCount} sub-task${subTaskCount === 1 ? '' : 's'} (${mode})`}>
        <Network size={13} aria-hidden="true" />Run Task DAG<span className="dag-mode">{mode}</span>
      </button>
      {state && <span className={`dag-note ${state.kind}`} role="status">{state.text}{state.runId && <> · <Link href={`/runs/${encodeURIComponent(state.runId)}`}><GitBranch size={12} aria-hidden="true" />{state.runId}</Link></>}</span>}
    </span>
  )
}
