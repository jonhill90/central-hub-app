// Spec 0047: /work's Run Task DAG. A parent task whose sub-tasks (their parent_task_id) form a DAG by depends_on is
// run by loop-engine's task-dag-execute graph (G-Exec): its topological waves dispatched up to max_parallel at once, each
// verified before the next. It starts through the app's own POST /api/v1/runs (admins only, from this site), live when
// loop-engine runs live runs and else a dry run, which reads the board and changes nothing.
import type { WorkTask } from './work-board-catalog'

export const TASK_DAG_GRAPH = 'task-dag-execute.json'
export const MAX_PARALLEL_DEFAULT = 3
export const MAX_PARALLEL_MAX = 16

/** The tasks whose parent is `parentId`. */
export const subTasks = (tasks: readonly WorkTask[], parentId: string) => tasks.filter((t) => t.parent_task_id === parentId)

/** Whether Run Task DAG is offered on a task: it has a sub-task and is not closed. */
export const isDagParent = (t: WorkTask, tasks: readonly WorkTask[]) => t.status !== 'done' && t.status !== 'cancelled' && subTasks(tasks, t.id).length > 0

/** POST /api/v1/runs' body for a parent task. */
export function taskDagRunBody(parentId: string, liveEnabled: boolean, maxParallel = MAX_PARALLEL_DEFAULT): Record<string, unknown> {
  const n = Math.min(MAX_PARALLEL_MAX, Math.max(1, Math.trunc(maxParallel)))
  return { graph: TASK_DAG_GRAPH, inputs: { parent_task_id: parentId, max_parallel: String(n) }, dry_run: !liveEnabled }
}
