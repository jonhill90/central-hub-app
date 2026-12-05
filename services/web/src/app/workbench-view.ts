// What /agents and /connect read on the server before their first paint (spec 0036). With LOOP_ENGINE_API_URL unset no
// cookie is even read; the reads and their checks are workbench-control.ts's.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { loadWorkbench } from '@/lib/workbench-control'
import type { WorkbenchView } from '@/lib/workbench-catalog'

export async function workbenchView(extras: readonly ('connectors' | 'marketplace')[] = []): Promise<WorkbenchView> {
  if (!configured()) return loadWorkbench(() => undefined, {}, extras)
  const jar = await cookies()
  return loadWorkbench(() => jar.get(SESSION_COOKIE)?.value, {}, extras)
}
