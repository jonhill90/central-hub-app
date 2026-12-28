// What /agents, /connect/*, /operations/approvals, /systems and /systems/sandboxes read on the server before first paint.
// With LOOP_ENGINE_API_URL unset no cookie is even read; the reads and their checks are workbench-control.ts's.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { loadWorkbench } from '@/lib/workbench-control'
import { loadHarness } from '@/lib/harness-workers'
import type { HarnessView, WbHarnessWorkers } from '@/lib/acpx'
import { boxRequest } from '@/lib/box-live'
import type { WbBoxList, WbBoxStatus } from '@/lib/boxes'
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
import { loadPaperclip, loadPaperclipOverview } from '@/lib/paperclip-control'
import type { PaperclipOverviewView, PaperclipView } from '@/lib/paperclip'
import { readPendingAsks, type PendingAsks } from '@/lib/viewer'

export async function workbenchView(extras: readonly ('connectors' | 'marketplace')[] = []): Promise<WorkbenchView> {
  if (!configured()) return loadWorkbench(() => undefined, {}, extras)
  const jar = await cookies()
  return loadWorkbench(() => jar.get(SESSION_COOKIE)?.value, {}, extras)
}

/** Spec 0043: what /agents reads: the workbench with its connectors, and the /work board's tasks and handoffs for the
 *  coordination graph, on one cookie read. With loop control off nothing is read or called. */
export async function agentsView(): Promise<{ view: WorkbenchView; work: CoordinationWork }> {
  if (!configured()) return { view: await loadWorkbench(() => undefined, {}, ['connectors']), work: await loadCoordinationWork(undefined) }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const [view, work] = await Promise.all([loadWorkbench(() => c, {}, ['connectors']), loadCoordinationWork(c)])
  return { view, work }
}

/** Spec 0067 + IA v4: what /systems reads besides the Proxmox feed: the workbench with its connectors, the secret vault
 *  status and Paperclip's status, sequentially on one cookie read. With loop control off nothing is read or called. */
export async function systemsView(): Promise<{ view: WorkbenchView; templates: BoxTemplatesRead; vault: VaultView; paperclip: PaperclipView }> {
  if (!configured()) {
    return { view: await loadWorkbench(() => undefined, {}, ['connectors']), templates: await listBoxTemplates(() => undefined, false), vault: await loadVault(() => undefined), paperclip: await loadPaperclip(() => undefined) }
  }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const view = await loadWorkbench(() => c, {}, ['connectors'])
  return { view, templates: await listBoxTemplates(() => c, view.canWrite), vault: await loadVault(() => c), paperclip: await loadPaperclip(() => c) }
}

/** Spec 0044 + Spec 0045: what /connect* reads: the workbench with its connectors and marketplace, the acpx workers, and
 *  the secret vault status, on one cookie read. With loop control off nothing is read or called. */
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

export async function harnessWorkersView(): Promise<WbHarnessWorkers | null> {
  if (!configured()) return null
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  return (await loadHarness(() => c)).workers
}

/** Paperclip status read for /connect/systems. With loop control off no cookie is read and nothing is called. */
export async function paperclipView(): Promise<PaperclipView> {
  if (!configured()) return loadPaperclip(() => undefined)
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  return loadPaperclip(() => c)
}

/** Live VPS Paperclip fleet overview (agents, tasks, routines) for /agents, /work, /loops and /chat. */
export async function paperclipOverviewView(): Promise<PaperclipOverviewView> {
  if (!configured()) return loadPaperclipOverview(() => undefined)
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  return loadPaperclipOverview(() => c)
}

/** Backwards-compatible combined approvals + Paperclip read. */
export async function systemsExtras(canWrite: boolean): Promise<{ approvals: ApprovalsView; paperclip: PaperclipView }> {
  if (!configured()) return { approvals: await loadApprovals(() => undefined, false), paperclip: await loadPaperclip(() => undefined) }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  return { approvals: await loadApprovals(() => c, canWrite), paperclip: await loadPaperclip(() => c) }
}

/** IA v4: what /operations/approvals reads: queued connector write approvals, approval-gated connectors, and PAUSED_ASK
 *  runs. With LOOP_ENGINE_API_URL unset no cookie is read and no network call is made. */
export async function operationsApprovalsView(): Promise<{
  loopConfigured: boolean
  view: WorkbenchView
  approvals: ApprovalsView
  vault: VaultView
  asks: PendingAsks
}> {
  if (!configured()) {
    return {
      loopConfigured: false,
      view: await loadWorkbench(() => undefined, {}, ['connectors']),
      approvals: await loadApprovals(() => undefined, false),
      vault: await loadVault(() => undefined),
      asks: { known: false, items: [], truncated: false, detail: 'LOOP_ENGINE_API_URL is not set' },
    }
  }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const view = await loadWorkbench(() => c, {}, ['connectors'])
  const approvals = await loadApprovals(() => c, view.canWrite)
  const vault = await loadVault(() => c)
  const asks = await readPendingAsks()
  return { loopConfigured: true, view, approvals, vault, asks }
}

/** IA v4: what /systems/sandboxes reads: box templates, workbench agents/connectors, and (for an admin) active box status & list. */
export async function sandboxesPageView(): Promise<{
  state: 'off' | 'signed_out' | 'viewer' | 'on'
  view: WorkbenchView
  templates: BoxTemplatesRead
  boxStatus: WbBoxStatus | null
  boxList: WbBoxList | null
  boxNote: string | null
}> {
  if (!configured()) {
    return {
      state: 'off',
      view: await loadWorkbench(() => undefined, {}, ['connectors']),
      templates: await listBoxTemplates(() => undefined, false),
      boxStatus: null,
      boxList: null,
      boxNote: null,
    }
  }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const view = await loadWorkbench(() => c, {}, ['connectors'])
  const templates = await listBoxTemplates(() => c, view.canWrite)
  if (view.state === 'signed_out') {
    return { state: 'signed_out', view, templates, boxStatus: null, boxList: null, boxNote: null }
  }
  if (!view.canWrite) {
    return { state: 'viewer', view, templates, boxStatus: null, boxList: null, boxNote: null }
  }
  const headers: Record<string, string> = c ? { cookie: `${SESSION_COOKIE}=${c}` } : {}
  const stAns = await boxRequest(new Request('http://app.invalid/api/v1/workbench/boxes/status', { headers }), 'status').catch(() => null)
  const lsAns = await boxRequest(new Request('http://app.invalid/api/v1/workbench/boxes?limit=25', { headers }), 'list').catch(() => null)
  const boxStatus = stAns?.body.ok === true ? (stAns.body.result as unknown as WbBoxStatus) : null
  const boxList = lsAns?.body.ok === true ? (lsAns.body.result as unknown as WbBoxList) : null
  const boxNote = !boxStatus && typeof stAns?.body.error === 'string' ? stAns.body.error : null
  return { state: 'on', view, templates, boxStatus, boxList, boxNote }
}

/** Spec 0079: whether c1's agents are at work, for /systems' live agent sprite: the acpx workers and the agent boxes'
 *  status, one after the other on one cookie read. With loop control off nothing is read or called. */
export async function liveAgentsView(): Promise<{ workers: WbHarnessWorkers | null; boxes: WbBoxStatus | null }> {
  if (!configured()) return { workers: null, boxes: null }
  const c = (await cookies()).get(SESSION_COOKIE)?.value
  const harness = await loadHarness(() => c)
  const req = new Request('http://app.invalid/api/v1/workbench/boxes/status', { headers: c ? { cookie: `${SESSION_COOKIE}=${c}` } : {} })
  const a = await boxRequest(req, 'status').catch(() => null)
  return { workers: harness.workers, boxes: a?.body.ok === true ? a.body.result as unknown as WbBoxStatus : null }
}
