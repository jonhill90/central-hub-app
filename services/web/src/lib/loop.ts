// The pickup loop's decisions (spec 0013). Pure: it takes the board and its own memory and says which project's
// worker to wake. It reads no file and makes no call; src/lib/loop-run.ts does that around it.
export interface Task { label: string; state: string; pickup: string; doneWhen: boolean; jonAction: boolean; waitsOn: string[]; planOrder: number | null; doingSince: string }
export interface Ring { step: 'claim' | 'work'; label: string; opened: string; fires: string[]; shown: string | null }
export interface State { rings: Record<string, Ring>; fires: Record<string, string[]> }   // rings by project; fire times by project
export interface Wake { project: string; step: 'claim' | 'work'; label: string; restart: boolean }

export const GAPS = [30, 60, 120]        // minutes after fire n before fire n+1, then before "unanswered"
export const REVIVE_AFTER = 60           // minutes an unanswered ring stays quiet before the loop restarts it
export const DAY_FIRES = 12              // at most this many wakes per project in 24 hours, restarts included
export const STALE_HOURS = 3             // a claim older than this is the worker's to hand back, not ours to ring for

const min = (a: string, b: Date): number => Math.floor((b.getTime() - Date.parse(a)) / 60000)

/** The project's first ready task, by the board's own rule: ready, picked up by the project, a done-when, no owner action, every waits-on done. */
export function ready(tasks: Task[], project: string): Task[] {
  const done = new Set(tasks.filter((t) => t.state === 'done').map((t) => t.label))
  return tasks.filter((t) => t.state === 'ready' && t.pickup === project && t.doneWhen && !t.jonAction && t.waitsOn.every((w) => done.has(w)))
    .sort((a, b) => (a.planOrder ?? 1e9) - (b.planOrder ?? 1e9) || a.label.localeCompare(b.label))
}

/** What to wake now. Returns the wakes and the new memory; the caller fires and records each fire with `fired`. */
export function decide(tasks: Task[], projects: string[], state: State, now: Date): { wakes: Wake[]; state: State; unanswered: string[] } {
  const next: State = { rings: { ...state.rings }, fires: { ...state.fires } }
  const wakes: Wake[] = []
  const unanswered: string[] = []
  const cutoff = now.getTime() - 24 * 3600 * 1000
  for (const p of projects) {
    next.fires[p] = (next.fires[p] ?? []).filter((t) => Date.parse(t) > cutoff)
    const doing = tasks.filter((t) => t.state === 'doing' && t.pickup === p)
    const first = ready(tasks, p)[0]
    const want = doing[0] ? { step: 'work' as const, label: doing[0].label } : first ? { step: 'claim' as const, label: first.label } : null
    if (!want) { delete next.rings[p]; continue }                       // nothing to do: the ring is answered
    const old = next.rings[p]
    let restart = false
    if (old && old.step === want.step && old.label === want.label) {
      const n = old.fires.length
      const since = n ? min(old.fires[n - 1], now) : 1e9
      if (n && since < GAPS[Math.min(n, GAPS.length) - 1]) continue     // wait for its own gap
      if (n >= GAPS.length) {                                            // out of tries: report, then restart after REVIVE_AFTER
        if (!old.shown) { next.rings[p] = { ...old, shown: now.toISOString() }; unanswered.push(p); continue }
        if (min(old.shown, now) < REVIVE_AFTER) continue
        restart = true
      }
    }
    if (next.fires[p].length >= DAY_FIRES) continue                       // capped for the day
    wakes.push({ project: p, step: want.step, label: want.label, restart })
  }
  return { wakes, state: next, unanswered }
}

/** Record a wake that was fired at `now`: a ring for the same step and task counts it; a new step or a restart opens a new ring. */
export function fired(state: State, w: Wake, now: Date): State {
  const t = now.toISOString()
  const old = state.rings[w.project]
  const same = old && old.step === w.step && old.label === w.label && !w.restart
  const ring: Ring = same ? { ...old, fires: [...old.fires, t] } : { step: w.step, label: w.label, opened: t, fires: [t], shown: null }
  return { rings: { ...state.rings, [w.project]: ring }, fires: { ...state.fires, [w.project]: [...(state.fires[w.project] ?? []), t] } }
}
