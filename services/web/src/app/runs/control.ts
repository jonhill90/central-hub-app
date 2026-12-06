// What the /runs pages offer an admin (spec 0025). The routes check everything again; this only decides what to show.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { canControl, configured, getGraph, graphTopologyFor, graphsNote, listGraphs, startChoices, GRAPHS_OFF, type GraphEntry, type GraphList, type GraphTopology } from '@/lib/loop-control'
import { runDiagnostics, type RunDiagnostics } from '@/lib/run-diagnostics'
import type { RunEvent, RunStatus } from '@/lib/hub'
import { runOfGraph } from '@/lib/graph-layout'
import { loadSchedules } from '@/lib/schedules-control'
import type { SchedulesView } from '@/lib/schedules'

/** Loop control on and the signed-in person an admin. With LOOP_ENGINE_API_URL unset no cookie is even read. */
export async function controlAllowed(): Promise<boolean> {
  if (!configured()) return false
  return canControl((await cookies()).get(SESSION_COOKIE)?.value)
}

/** The valid graphs for an admin's start form (spec 0026), or null to fall back to typing a file name, and whether
 *  loop-engine starts live runs (spec 0040), from one GET /graphs. */
export async function startGraphs(): Promise<{ graphs: GraphEntry[] | null; liveEnabled: boolean }> {
  return startChoices((await cookies()).get(SESSION_COOKIE)?.value)
}

/** The run's diagnosis (spec 0040), or why there is none. */
export async function runDiagnosis(runId: string): Promise<{ diagnostics: RunDiagnostics | null; note: string }> {
  if (!configured()) return runDiagnostics(runId, () => undefined)  // off: no cookie read, no call
  const jar = await cookies()
  return runDiagnostics(runId, () => jar.get(SESSION_COOKIE)?.value)
}

/** Answer while the newest ask has no answer; resume once it has one, or after a failure; steer while not final. */
export function offers(status: RunStatus, events: Pick<RunEvent, 'kind'>[]): { canAnswer: boolean; canResume: boolean; canSteer: boolean } {
  const last = [...events].reverse().find((e) => e.kind === 'ask' || e.kind === 'answer')?.kind
  const paused = status === 'PAUSED_ASK'
  return {
    canAnswer: paused && last !== 'answer',
    canResume: status === 'FAILED' || (paused && last === 'answer'),
    canSteer: status === 'RUNNING' || paused,
  }
}

/** The graphs the /runs graph view offers any signed-in person (spec 0029), or why there are none. No cookie is read,
 *  and nothing is called, while loop control is off. */
export async function viewGraphs(): Promise<{ graphs: GraphEntry[] | null; note: string | null }> {
  if (!configured()) return { graphs: null, note: GRAPHS_OFF }
  const a = await listGraphs((await cookies()).get(SESSION_COOKIE)?.value)
  if (a.body.ok === true) return { graphs: (a.body.result as GraphList).graphs, note: null }
  return { graphs: null, note: graphsNote(a.body.reason) }
}

/** One graph's topology for the first paint of the graph view, or null. */
export async function viewTopology(name: string): Promise<GraphTopology | null> {
  const jar = await cookies()
  return graphTopologyFor(name, () => jar.get(SESSION_COOKIE)?.value)
}

/** The drawing of the graph a run was started from (its graph_id's file in --graphs-dir), or why there is none. */
export async function runTopology(graphId: string): Promise<{ topology: GraphTopology | null; note: string }> {
  if (!configured()) return { topology: null, note: GRAPHS_OFF }
  const name = `${graphId.replace(/\/v[0-9]{1,3}$/, '')}.json`
  const jar = await cookies()
  const a = await getGraph(name, () => jar.get(SESSION_COOKIE)?.value)
  const t = a.body.ok === true ? (a.body.result as GraphTopology | { valid: false }) : null
  if (t && t.valid && runOfGraph(graphId, t)) return { topology: t, note: '' }
  if (t && t.valid) return { topology: null, note: `${name} is now ${t.id}, not this run's ${graphId}, so it is not drawn.` }
  if (t) return { topology: null, note: `${name} is not a valid graph now, so it is not drawn.` }
  return { topology: null, note: a.body.reason === 'not_found' ? `loop-engine has no graph file ${name}.` : graphsNote(a.body.reason) }
}

/** Spec 0047: the Scheduled Loops panel's first read, for any signed-in person; `canWrite` is an admin's with loop
 *  control on. With loop control off no cookie is read and nothing is called. */
export async function viewSchedules(canWrite: boolean): Promise<SchedulesView> {
  if (!configured()) return { state: 'off', list: null, note: null, canWrite: false }
  const jar = await cookies()
  return loadSchedules(() => jar.get(SESSION_COOKIE)?.value, canWrite)
}
