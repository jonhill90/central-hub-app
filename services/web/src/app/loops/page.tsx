import Link from 'next/link'
import { Workflow } from 'lucide-react'
import { hub, type RunList } from '@/lib/hub'
import { GRAPH_FILE } from '@/lib/loop-control'
import { LoopsWorkspaceClient } from '@/components/LoopsWorkspaceClient'
import { VpsFleetStrip } from '@/components/VpsFleetStrip'
import { parseLoopsView } from '@/lib/page-views'
import { controlAllowed, startGraphs, viewSchedules } from '../runs/control'
import { topologyView } from '../topology-view'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

export default async function Loops({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view
  const initialView = parseLoopsView(rawView)
  const wanted = typeof sp.graph === 'string' && GRAPH_FILE.test(sp.graph) ? sp.graph : null
  const [{ topologies, source, note }, runList] = await Promise.all([topologyView(), settle<RunList>(hub().runs.list({ status: null, limit: 50 }))])
  const runs = runList && 'runs' in runList ? runList.runs : null
  const control = await controlAllowed()
  const start = control ? await settle(startGraphs()) : null
  const schedules = await viewSchedules(control).catch(() => ({ state: 'error' as const, list: null, note: null, canWrite: false }))
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Workflow size={24} aria-hidden="true" /> Loops</h1>
        <p className="muted">Bounded iterative execution cycles (verification loops, watchdog loops, scheduled triggers) with explicit stop conditions and iteration limits. A graph node can contain a bounded loop; see <Link href="/graphs">Graphs</Link> for acyclic DAGs.</p>
      </div>
      <VpsFleetStrip section="loops" enabled={source === 'live'} />
      <LoopsWorkspaceClient
        initialView={initialView}
        graphs={topologies}
        source={source}
        note={note}
        initialGraph={wanted}
        runs={runs}
        asOf={new Date().toISOString()}
        schedules={schedules}
        scheduleGraphs={(start?.graphs ?? []).map((g) => ({ name: g.name, id: g.id }))}
      />
    </div>
  )
}
