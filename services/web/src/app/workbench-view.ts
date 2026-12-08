// What /agents and /connect read on the server before their first paint (spec 0036). With LOOP_ENGINE_API_URL unset no
// cookie is even read; the reads and their checks are workbench-control.ts's.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { loadWorkbench } from '@/lib/workbench-control'
import { loadHarness } from '@/lib/harness-workers'
import type { HarnessView, WbHarnessWorkers } from '@/lib/acpx'
import { boxRequest } from '@/lib/box-live'
import type { WbBoxStatus } from '@/lib/boxes'
import { loadVault, type VaultView } from '@/lib/secret-vault'
import type { WorkbenchView } from '@/lib/workbench-catalog'
import { loadCoordinationWork } from '@/lib/work-board'
import type { CoordinationWork } from '@/lib/coordination-graph'
import { loadSkillSources } from '@/lib/skill-sources-control'
import type { SkillSourcesView } from '@/lib/skill-sources'
import { listBoxTemplates } from '@/lib/box-templates-control'
import type { BoxTemplatesRead } from '@/lib/box-templates'
import { loadApprovals } from '@/lib/approvals-control'
import type { ApprovalsView } from '@/lib/approvals'
import { loadPaperclip } from '@/lib/paperclip-control'
import type { PaperclipView } from '@/lib/paperclip'

export async function workbenchView(extras: readonly ('connectors' | 'marketplace')[] = []): Promise<WorkbenchView> {
  if (!configured()) return loadWorkbench(() => undefined, {}, extras)
  const jar = await cookies()
  return loadWorkbench(() => jar.get(SESSION_COOKIE)?.value, {}, extras)
}

/** Spec 0043: what /agents reads: the workbench with its connectors, and the /work board's tasks and handoffs for the
 *  coordination graph, on one cookie read. With loop control off nothing is read or called. (Spec 0050's box templates
 *  are read by systemsView since spec 0067.) */
export async function agentsView(): Promise<{ view: WorkbenchView; work: CoordinationWork }> {
  if (!configured()) return { view: await loadWorkbench(() => undefined, {}, ['connectors']), work: await loadCoordinationWork(undefined) }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const [view, work] = await Promise.all([loadWorkbench(() => c, {}, ['connectors']), loadCoordinationWork(c)])
  return { view, work }
}

/** Spec 0067: what /systems reads besides the Proxmox feed: the workbench with its connectors (the Box Builder's agents
 *  and connectors, and the GitHub, hub-mcp and VPS cards), the box templates (an admin's), the secret vault's status and
 *  Paperclip's, one after the other on one cookie read (loop-engine's server takes a bounded burst of new connections).
 *  With loop control off nothing is read or called. */
export async function systemsView(): Promise<{ view: WorkbenchView; templates: BoxTemplatesRead; vault: VaultView; paperclip: PaperclipView }> {
  if (!configured()) {
    return { view: await loadWorkbench(() => undefined, {}, ['connectors']), templates: await listBoxTemplates(() => undefined, false), vault: await loadVault(() => undefined), paperclip: await loadPaperclip(() => undefined) }
  }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const view = await loadWorkbench(() => c, {}, ['connectors'])
  return { view, templates: await listBoxTemplates(() => c, view.canWrite), vault: await loadVault(() => c), paperclip: await loadPaperclip(() => c) }
}

/** Spec 0044: what /connect reads: the workbench with its connectors and marketplace, and the acpx workers an admin is
 *  shown, on one cookie read. Spec 0045: and, for an admin, the secret vault's status. With loop control off nothing is
 *  read or called. */
export async function connectView(): Promise<{ view: WorkbenchView; harness: HarnessView; vault: VaultView }> {
  const extras = ['connectors', 'marketplace'] as const
  if (!configured()) return { view: await loadWorkbench(() => undefined, {}, extras), harness: await loadHarness(() => undefined), vault: await loadVault(() => undefined) }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const [view, harness] = await Promise.all([loadWorkbench(() => c, {}, extras), loadHarness(() => c)])
  // After the seven reads above, not beside them: loop-engine's server takes a bounded burst of new connections.
  return { view, harness, vault: await loadVault(() => c) }
}

/** Spec 0049: the skill source registry's first read for /connect/extensions, an admin's: with loop control off no
 *  cookie is read and nothing is called. */
export async function skillSourcesView(canWrite: boolean): Promise<SkillSourcesView> {
  if (!configured()) return loadSkillSources(() => undefined, false)
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  return loadSkillSources(() => c, canWrite)
}

/** Spec 0059: what /connect/systems reads besides connectView: the pending approvals (an admin's; a viewer's is not asked
 *  for) and Paperclip's status, one after the other on one cookie read. With loop control off nothing is read or called. */
export async function systemsExtras(canWrite: boolean): Promise<{ approvals: ApprovalsView; paperclip: PaperclipView }> {
  if (!configured()) return { approvals: await loadApprovals(() => undefined, false), paperclip: await loadPaperclip(() => undefined) }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  return { approvals: await loadApprovals(() => c, canWrite), paperclip: await loadPaperclip(() => c) }
}

/** Spec 0079: whether c1's agents are at work, for /systems' live agent sprite: the acpx workers (an admin's read) and the
 *  agent boxes' status (GET /workbench/boxes/status, an admin's too), one after the other on one cookie read. A refused
 *  or failed read is null, never a guess; with loop control off nothing is read or called. */
export async function liveAgentsView(): Promise<{ workers: WbHarnessWorkers | null; boxes: WbBoxStatus | null }> {
  if (!configured()) return { workers: null, boxes: null }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const harness = await loadHarness(() => c)
  const req = new Request('http://app.invalid/api/v1/workbench/boxes/status', { headers: c ? { cookie: `${SESSION_COOKIE}=${c}` } : {} })
  const a = await boxRequest(req, 'status').catch(() => null)
  return { workers: harness.workers, boxes: a?.body.ok === true ? a.body.result as unknown as WbBoxStatus : null }
}
