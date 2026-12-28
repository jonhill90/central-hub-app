import { TinkerChat, type ChatAgentItem } from '@/components/TinkerChat'
import { VpsFleetStrip } from '@/components/VpsFleetStrip'
import { workbenchView } from '../workbench-view'
import { controlAllowed } from '../runs/control'

export const dynamic = 'force-dynamic'

const PROMPT_MAX = 500

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

export default async function Chat({ searchParams }: { searchParams: Search }) {
  const [sp, view, liveControl] = await Promise.all([
    searchParams,
    workbenchView().catch(() => null),
    controlAllowed().catch(() => false),
  ])

  const wbAgents = view && 'agents' in view && Array.isArray(view.agents) ? view.agents : []
  const wbModels = view && 'models' in view && Array.isArray(view.models) ? view.models : []
  const agents: ChatAgentItem[] = wbAgents.map((a) => ({
    id: a.agent_id,
    name: a.display_name || a.handle || a.agent_id,
    role: a.role || 'Workbench agent',
    model: a.primary_model || 'claude-subscription',
    fallbackModel: a.fallback_model ?? undefined,
    status: a.status === 'running' ? 'online' : 'idle',
  }))
  const availableModels = wbModels.filter((m) => m.enabled).map((m) => m.model_id)

  return (
    <>
      <VpsFleetStrip section="chat" enabled={Boolean(view && 'state' in view && view.state === 'on')} />
      <TinkerChat
        agents={agents}
        initialAgent={one(sp.agent)}
        initialThread={one(sp.thread)}
        // Cut by code points, so a surrogate pair at the bound is not split.
        initialPrompt={Array.from(one(sp.q) ?? '').slice(0, PROMPT_MAX).join('') || undefined}
        availableModels={availableModels}
        liveControl={liveControl}
      />
    </>
  )
}
