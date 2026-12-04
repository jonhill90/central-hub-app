import Link from 'next/link'
import { notFound } from 'next/navigation'
import { hub, type FactAnswer, type RunList } from '@/lib/hub'
import { agentTab, buildAgentCharacter } from '@/lib/agent-character'
import { AgentCharacterView, RawSheet } from '@/components/AgentCharacterView'

export const dynamic = 'force-dynamic'

const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0030: the character spec, stat sheet, activity and raw sheet, from the sheet, the catalog and, when they can be
// read, the newest 200 runs and the first 200 facts the graph answers.
export default async function AgentPage({ params, searchParams }: { params: Promise<{ agent: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const { agent: id } = await params
  const sp = (await searchParams) ?? {}
  const api = hub()
  const agent = (await api.getAgents()).find((a) => a.id === id)
  if (!agent) notFound()
  const [catalog, runs, facts] = await Promise.all([
    settle(api.getCatalog()),
    settle<RunList>(api.runs.list({ status: null, limit: 200 })),
    settle<FactAnswer>(api.facts.query({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: 200 })),
  ])
  const tab = agentTab(sp.tab)
  const character = buildAgentCharacter(agent, catalog, runs, facts)
  return (
    <>
      <p><Link href="/">Hub</Link> / <Link href="/agents">Agents</Link></p>
      <h1>{agent.name}</h1>
      <p className="needs">This sheet shows what the agent is <strong>meant to be</strong>, not what it is running as. Authority is a ceiling: the effective permission is the intersection with the dispatch record and the session policy, so it can only be narrower. Unknown stays unknown.</p>
      <AgentCharacterView c={character} tab={tab} raw={<RawSheet sections={agent.sections} notes={agent.notes} />} />
    </>
  )
}
