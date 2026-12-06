// What /facts reads on the server for its ontology and its Assert Fact button (spec 0041). With LOOP_ENGINE_API_URL
// unset no cookie is read and loop-engine is not called: the bundled ontology, and no button.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { loadFactsControl, type FactsControlView } from '@/lib/facts-control'
import { hub, type RunSummary } from '@/lib/hub'
import { loadCoordinationWork } from '@/lib/work-board'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'

export async function factsControlView(): Promise<FactsControlView> {
  if (!configured()) return loadFactsControl(() => undefined)
  const jar = await cookies()
  return loadFactsControl(() => jar.get(SESSION_COOKIE)?.value)
}

/** Spec 0050: what the living graph's agent touch rings are drawn from: the most recently changed loop runs (read where
 *  /runs reads them; none when that read is off or fails) and the /work board's tasks and handoffs (only with loop
 *  control on, on the same cookie). Never a reason to fail the page: anything unread is null. */
export async function factsTouchView(): Promise<{ runs: RunSummary[] | null; tasks: WorkTask[] | null; events: WorkEvent[] }> {
  const runs = await hub().runs.list({ status: null, limit: 40 }).then((a) => (a.available ? a.runs : null)).catch(() => null)
  if (!configured()) return { runs, tasks: null, events: [] }
  const work = await loadCoordinationWork((await cookies()).get(SESSION_COOKIE)?.value).catch(() => null)
  return { runs, tasks: work?.tasks ?? null, events: work?.events ?? [] }
}
