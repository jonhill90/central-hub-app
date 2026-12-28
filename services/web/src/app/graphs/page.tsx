import Link from 'next/link'
import { Network } from 'lucide-react'
import { hub, type RunList } from '@/lib/hub'
import { GRAPH_FILE } from '@/lib/loop-control'
import { parseGraphsView } from '@/lib/page-views'
import { GraphsWorkspaceClient, type KnowledgeCount } from '@/components/GraphsWorkspaceClient'
import { topologyView } from '../topology-view'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
const n = (v: number) => v.toLocaleString('en-US')

async function factCount(): Promise<KnowledgeCount> {
  try {
    const s = await hub().facts.stats()
    return s.available ? { ok: true, text: `${n(s.entities)} entities, ${n(s.facts)} facts` } : { ok: false, reason: s.reason }
  } catch { return { ok: false, reason: 'the fact graph cannot be read' } }
}

async function vaultCount(): Promise<KnowledgeCount> {
  try {
    const g = await hub().notebook.graph()
    return g.connected ? { ok: true, text: `${n(g.nodes.length)} notes, ${n(g.edges.length)} links${g.truncated ? ' (more notes than were read)' : ''}` } : { ok: false, reason: g.reason }
  } catch { return { ok: false, reason: 'the notebook cannot be read' } }
}

export default async function Graphs({ searchParams }: { searchParams?: Promise<Search> } = {}) {
  const sp = (await searchParams) ?? {}
  const view = parseGraphsView(Array.isArray(sp.view) ? sp.view[0] : sp.view)
  const wanted = typeof sp.graph === 'string' && GRAPH_FILE.test(sp.graph) ? sp.graph : null
  const runsRead = async () => { try { return await hub().runs.list({ status: null, limit: 50 }) as RunList } catch { return null } }
  const [{ topologies, source, note }, runList, factGraph, vaultGraph] = await Promise.all([topologyView(), runsRead(), factCount(), vaultCount()])
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Network size={24} aria-hidden="true" /> Graphs</h1>
        <p className="muted">Task execution topologies (pure acyclic DAGs, and DAGs with bounded retry loops), the delivery pipeline speed graph, and knowledge graphs. Bounded iterative cycles are on <Link href="/loops">Loops</Link>; the fact graph is on <Link href="/facts">Facts</Link>.</p>
      </div>
      <GraphsWorkspaceClient
        initialView={view}
        graphs={topologies}
        source={source}
        note={note}
        initialGraph={wanted}
        runs={runList && 'runs' in runList ? runList.runs : null}
        asOf={new Date().toISOString()}
        factGraph={factGraph}
        vaultGraph={vaultGraph}
      />
    </div>
  )
}
