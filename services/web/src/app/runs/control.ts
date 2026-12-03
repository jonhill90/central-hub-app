// What the /runs pages offer an admin (spec 0025). The routes check everything again; this only decides what to show.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { canControl, configured, graphChoices, type GraphEntry } from '@/lib/loop-control'
import type { RunEvent, RunStatus } from '@/lib/hub'

/** Loop control on and the signed-in person an admin. With LOOP_ENGINE_API_URL unset no cookie is even read. */
export async function controlAllowed(): Promise<boolean> {
  if (!configured()) return false
  return canControl((await cookies()).get(SESSION_COOKIE)?.value)
}

/** The valid graphs for an admin's start form (spec 0026), or null to fall back to typing a file name. */
export async function startGraphs(): Promise<GraphEntry[] | null> {
  return graphChoices((await cookies()).get(SESSION_COOKIE)?.value)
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
