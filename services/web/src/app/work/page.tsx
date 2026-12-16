import { hub } from '@/lib/hub'
import type { WorkTask } from '@/lib/work-board-catalog'
import { HubWorkManager, type ManagedTask } from '@/components/studio/HubWorkManager'
import { VpsFleetStrip } from '@/components/VpsFleetStrip'
import { workBoardView } from '../work-board-view'

export const dynamic = 'force-dynamic'

function fromWorkTask(t: WorkTask): ManagedTask {
  const status: ManagedTask['status'] =
    t.status === 'done' || t.status === 'cancelled'
      ? 'done'
      : t.status === 'review'
        ? 'merged'
        : t.status === 'blocked'
          ? 'blocked_owner'
          : t.status === 'in_progress'
            ? 'in_progress'
            : 'open'
  const priority = t.priority.toUpperCase() as ManagedTask['priority']
  const waveLabel = t.labels.find((l) => l.startsWith('wave:'))?.replace(/^wave:/, 'Wave ') || 'Board'
  return {
    id: t.id,
    title: t.title,
    status,
    wave: waveLabel,
    labels: [...t.labels],
    priority,
    assignee: t.claimed_by || t.assignee_agent_id || 'Unassigned',
    doneWhen: t.acceptance.map((c) => c.text).join('; ') || undefined,
    notes: t.description || undefined,
    hasProof: t.status === 'done',
    source: 'api',
    version: t.version,
    updatedAt: t.updated_at,
  }
}

export default async function Work(_props: { searchParams?: Promise<{ project?: string; view?: string; task?: string }> }) {
  const [board, backlog] = await Promise.all([
    workBoardView(),
    hub().notebook.backlog().catch(() => ({ connected: false as const, reason: 'the program backlog cannot be read' })),
  ])

  const liveTasks = (board.board?.tasks ?? board.fallback?.board?.tasks ?? []).map(fromWorkTask)
  const seen = new Set(liveTasks.map((t) => t.id))

  const backlogTasks: ManagedTask[] = backlog.connected
    ? backlog.items
        .filter((x) => !seen.has(x.id))
        .map((x) => {
          const status: ManagedTask['status'] =
            x.bucket === 'done'
              ? 'done'
              : x.bucket === 'merged'
                ? 'merged'
                : x.bucket === 'owner'
                  ? 'blocked_owner'
                  : x.status === 'in_progress'
                    ? 'in_progress'
                    : 'open'
          return {
            id: x.id,
            title: x.title,
            status,
            wave: x.wave ? `Wave ${String(x.wave).replace(/^wave\s*/i, '')}` : 'Backlog',
            priority: x.status === 'merged' || x.id.startsWith('CUT-') ? 'P0' : x.ownerGated ? 'P1' : 'P2',
            assignee: x.ownerGated || status === 'blocked_owner' ? 'Owner' : x.owner || 'Builder',
            pr: x.pr || null,
            doneWhen: x.doneWhen || undefined,
            notes: x.note || undefined,
            hasProof: x.bucket === 'done',
            source: 'backlog',
          }
        })
    : []

  return (
    <>
      <VpsFleetStrip section="work" enabled={board.state === 'on'} />
      <HubWorkManager
        initialTasks={[...liveTasks, ...backlogTasks]}
        liveApi={board.state === 'on' && board.board !== null}
        canWrite={board.canWrite}
        agents={board.agents ?? []}
      />
    </>
  )
}
