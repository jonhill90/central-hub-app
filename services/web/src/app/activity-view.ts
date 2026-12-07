// Spec 0054 (XR-STREAM): what a page reads on the server for its X-research interactions, normalized into
// HubActivityEvents: the newest loop runs (where /runs reads them), the steps and events of the few most recent ones,
// and, with loop control on and on the visitor's own cookie, the /work board's tasks and hand-offs. A caller that has
// already read a source passes it in, so nothing is read twice. Never a reason to fail the page: a source that cannot
// be read adds no event, and `poll` says whether the browser may ask the runs routes again (only when they answered).
// Spec 0062: and, when a page asks (`boxRead`), the agent boxes and their terminal and lifecycle lines (box-activity.ts).
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { hub, type Fact, type RunSummary } from '@/lib/hub'
import { loadCoordinationWork } from '@/lib/work-board'
import type { WorkEvent, WorkTask, WorkTaskDetail } from '@/lib/work-board-catalog'
import type { WbBox } from '@/lib/boxes'
import { normalizeActivity, type BoxEventRows, type ContradictionRows, type HubActivityEvent, type RunDetailRows } from '@/lib/hub-activity-stream'
import { NO_BOXES, readBoxActivity, type BoxActivity, type BoxActivityRead } from '@/lib/box-activity'

export interface ActivityView { events: HubActivityEvent[]; poll: boolean; now: number; runs: RunSummary[] | null }
export interface ActivityRead {
  /** Runs already read (null: their read failed or is closed); left out, the newest `runLimit` are read here. */
  runs?: RunSummary[] | null; runLimit?: number
  /** How many runs (still going first, then the newest) to read the steps and events of. */
  details?: number
  /** Read the /work board's hand-offs (loop control on only), or pass what was read: `tasks` with `workEvents` is the
   *  whole read; `tasks` alone (or a task's history in `taskDetails`) is reused, and only the hand-offs are read. */
  work?: boolean; tasks?: WorkTask[] | null; workEvents?: WorkEvent[] | null; taskDetails?: WorkTaskDetail[]
  facts?: Fact[] | null; contradictions?: ContradictionRows[] | null; boxes?: WbBox[] | null; boxEvents?: BoxEventRows[] | null
  /** Spec 0062: read the agent boxes and their events too (an admin's, loop control on): the newest, or one run's. */
  boxRead?: BoxActivityRead
}

/** Spec 0062 (XR-STREAM): loop.box_executions and loop.box_events through the box routes' own reader, on the visitor's
 *  cookie; with loop control off no cookie is read and nothing is called, and a failed read is no box. */
export async function boxActivity(o: BoxActivityRead = {}): Promise<BoxActivity> {
  if (!configured()) return NO_BOXES
  const c = await cookies().then((j) => j.get(SESSION_COOKIE)?.value).catch(() => undefined)
  return readBoxActivity(c, o)
}

const ACTIVE = new Set(['RUNNING', 'PAUSED_ASK', 'WAITING_CHILDREN'])

export async function activityView(o: ActivityRead = {}): Promise<ActivityView> {
  const api = hub()
  const runs = o.runs !== undefined ? o.runs : await api.runs.list({ status: null, limit: o.runLimit ?? 40 }).then((a) => (a.available ? a.runs : null)).catch(() => null)
  const pick = (runs ?? []).slice().sort((a, b) => Number(ACTIVE.has(b.status)) - Number(ACTIVE.has(a.status))).slice(0, o.details ?? 3)
  const details = (await Promise.all(pick.map((r) => api.runs.get(r.run_id).then((d): RunDetailRows | null => (d.available ? { run: d.run, steps: d.steps, events: d.events } : null)).catch(() => null))))
    .filter((d): d is RunDetailRows => d !== null)
  let tasks = o.tasks ?? null, workEvents = o.workEvents ?? null
  if (o.work && workEvents === null && configured()) {
    const w = await loadCoordinationWork((await cookies()).get(SESSION_COOKIE)?.value, {}, { tasks, details: o.taskDetails }).catch(() => null)
    tasks = w?.tasks ?? tasks; workEvents = w?.events ?? null
  }
  // A task's own history the page read (its claims, moves and comments as well as its hand-offs).
  if (o.taskDetails?.length) workEvents = [...(workEvents ?? []).filter((e) => !o.taskDetails!.some((d) => d.task.id === e.task_id)), ...o.taskDetails.flatMap((d) => d.events)]
  const box = o.boxRead ? await boxActivity(o.boxRead) : null
  const events = normalizeActivity({ runs, details, tasks, workEvents, facts: o.facts ?? null, contradictions: o.contradictions ?? null,
    boxes: [...(o.boxes ?? []), ...(box?.boxes ?? [])], boxEvents: [...(o.boxEvents ?? []), ...(box?.boxEvents ?? [])] })
  return { events, poll: runs !== null, now: Date.now(), runs }
}
