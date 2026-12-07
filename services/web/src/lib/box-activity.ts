// Spec 0062 (XR-STREAM): the agent boxes' rows for the live activity stream, read on the server the way the box routes
// read them: box-live.ts's boxRequest (GET /api/v1/workbench/boxes and .../boxes/<id>, an admin's only, through
// `loop-engine serve`), so loop.box_executions and loop.box_events reach /runs/[runId] (the boxes of that run) and
// /harness (the newest boxes) with the same checks, masking and contract as /agents' box panel. Never a reason to fail
// a page: loop control off, signed out, a viewer, or a read that fails is no box and no event, and no call is made
// before the session is known to be an admin's. The box details are read one after another (loop-engine's server takes a
// bounded burst of new connections), the still-going boxes first.
import { SESSION_COOKIE } from './auth/guard'
import { configured, isAdmin, sessionFrom, type Deps } from './loop-control'
import { boxRequest } from './box-live'
import { isFinal, type WbBox, type WbBoxEvent } from './boxes'
import type { BoxEventRows } from './hub-activity-stream'

export interface BoxActivityRead {
  /** Only the boxes of this run (loop.box_executions.run_id); left out, the newest boxes. */
  runId?: string | null
  /** How many boxes to list (1 to 200), and how many of them to read the events of. */
  limit?: number; details?: number
  /** How many of each box's newest events to read (1 to 2000). */
  events?: number
}
export interface BoxActivity { boxes: WbBox[]; boxEvents: BoxEventRows[] }
export const NO_BOXES: BoxActivity = { boxes: [], boxEvents: [] }

const req = (path: string, cookie: string) => new Request(`http://app.invalid${path}`, { headers: { cookie: `${SESSION_COOKIE}=${cookie}` } })

export async function readBoxActivity(cookie: string | undefined, o: BoxActivityRead = {}, deps: Deps = {}): Promise<BoxActivity> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env) || !cookie || !isAdmin(sessionFrom(cookie, env, deps.now), env)) return NO_BOXES
    const limit = Math.max(1, Math.min(200, Math.floor(o.limit ?? 20)))
    const list = await boxRequest(req(`/api/v1/workbench/boxes?limit=${limit}`, cookie), 'list', null, deps)
    const all = list.body.ok === true ? ((list.body.result as { boxes?: WbBox[] }).boxes ?? []) : []
    const boxes = o.runId ? all.filter((b) => b.run_id === o.runId) : all
    const pick = [...boxes].sort((a, b) => Number(isFinal(a.status)) - Number(isFinal(b.status)) || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
      .slice(0, Math.max(0, o.details ?? 3))
    const boxEvents: BoxEventRows[] = []
    const n = Math.max(1, Math.min(2000, Math.floor(o.events ?? 40)))
    for (const b of pick) {
      const d = await boxRequest(req(`/api/v1/workbench/boxes/${encodeURIComponent(b.box_id)}?limit=${n}`, cookie), 'detail', b.box_id, deps).catch(() => null)
      const events = d && d.body.ok === true ? ((d.body.result as { events?: WbBoxEvent[] }).events ?? []) : null
      if (events) boxEvents.push({ box: { box_id: b.box_id, agent_id: b.agent_id, run_id: b.run_id }, events })
    }
    return { boxes, boxEvents }
  } catch {
    return NO_BOXES
  }
}
