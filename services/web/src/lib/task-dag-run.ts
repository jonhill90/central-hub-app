// Spec 0047: /work's Run Task DAG. A parent task whose sub-tasks (their parent_task_id) form a DAG by depends_on is
// run by loop-engine's task-dag-execute graph (G-Exec): its topological waves dispatched up to max_parallel at once, each
// verified before the next. It starts through the app's own POST /api/v1/runs (admins only, from this site), live when
// loop-engine runs live runs and else a dry run, which reads the board and changes nothing. Spec 0056: by default it also
// starts a child run per ready sub-task (dispatch_child_runs, child_graph), so the wave is worked, not only marked.
import type { WorkTask } from './work-board-catalog'

export const TASK_DAG_GRAPH = 'task-dag-execute.json'
export const MAX_PARALLEL_DEFAULT = 3
export const MAX_PARALLEL_MAX = 16

/** The tasks whose parent is `parentId`. */
export const subTasks = (tasks: readonly WorkTask[], parentId: string) => tasks.filter((t) => t.parent_task_id === parentId)

/** Whether Run Task DAG is offered on a task: it has a sub-task and is not closed. */
export const isDagParent = (t: WorkTask, tasks: readonly WorkTask[]) => t.status !== 'done' && t.status !== 'cancelled' && subTasks(tasks, t.id).length > 0

/** Spec 0049: a task's descendants, by parent_task_id, each once (a cycle a hand-made board might hold is not followed
 *  twice). */
export function descendants(tasks: readonly WorkTask[], id: string): Set<string> {
  const out = new Set<string>()
  const walk = (p: string) => { for (const t of subTasks(tasks, p)) if (!out.has(t.id) && t.id !== id) { out.add(t.id); walk(t.id) } }
  walk(id)
  return out
}

/** Spec 0049: the tasks /work offers as a task's Parent Task / Epic: open ones, never itself or one of its own
 *  sub-tasks (which would make a loop), epics (tasks that already have sub-tasks) first, then by title. `self` is null
 *  for a new task. */
export function parentChoices(tasks: readonly WorkTask[], self: string | null): WorkTask[] {
  const below = self ? descendants(tasks, self) : new Set<string>()
  const epic = (t: WorkTask) => (subTasks(tasks, t.id).length > 0 ? 0 : 1)
  return tasks.filter((t) => t.id !== self && !below.has(t.id) && t.status !== 'done' && t.status !== 'cancelled')
    .sort((a, b) => epic(a) - epic(b) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
}

/** Spec 0049: /work's auto-refresh period, and the key its on/off choice is kept under in the browser. */
export const AUTO_REFRESH_MS = 5000
export const AUTO_REFRESH_KEY = 'hub-work-auto-refresh'

/** Spec 0056: the loops a sub-task's child run may run when it has no `graph:<file>` label of its own. */
export const CHILD_GRAPHS = ['pr-review-loop.json', 'bugfix-reproduce-loop.json', 'research-synthesize-loop.json',
  'deep-research-verify-loop.json', 'infra-change-loop.json'] as const
export const CHILD_GRAPH_DEFAULT = 'pr-review-loop.json'
export interface DagRunOptions {
  /** Spec 0056: start a child run per ready sub-task (dispatch_child_runs), each with its assignee or the agent whose
   *  capabilities cover its `cap:` labels, the parent parked (no slot held) until they stop. */
  childRuns?: boolean
  /** The loop a child runs when its sub-task names none (a `graph:<file>.json` label wins). */
  childGraph?: string
}

/** POST /api/v1/runs' body for a parent task. With child runs (spec 0056) it sends dispatch_child_runs and child_graph. */
export function taskDagRunBody(parentId: string, liveEnabled: boolean, maxParallel = MAX_PARALLEL_DEFAULT, options: DagRunOptions = {}): Record<string, unknown> {
  const n = Math.min(MAX_PARALLEL_MAX, Math.max(1, Math.trunc(maxParallel)))
  const inputs: Record<string, string> = { parent_task_id: parentId, max_parallel: String(n) }
  if (options.childRuns) {
    inputs.dispatch_child_runs = 'true'
    inputs.child_graph = (CHILD_GRAPHS as readonly string[]).includes(options.childGraph ?? '') ? options.childGraph! : CHILD_GRAPH_DEFAULT
  }
  return { graph: TASK_DAG_GRAPH, inputs, dry_run: !liveEnabled }
}
