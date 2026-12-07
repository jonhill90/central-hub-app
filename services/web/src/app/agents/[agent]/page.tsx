import { notFound } from 'next/navigation'
import { hub, type FactAnswer, type RunList } from '@/lib/hub'
import { agentTab, buildAgentCharacter } from '@/lib/agent-character'
import { AgentCharacterView, RawSheet } from '@/components/AgentCharacterView'
import { activityView } from '../../activity-view'
import { AgentDetailDeck } from '@/components/interactions/decks'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { turnRuns, turnView } from '@/lib/harness-visuals'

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
  // Spec 0054: what this agent is doing now and its 20-segment stat sheet, from the same runs read and the /work board.
  const [activity, fleet] = await Promise.all([activityView({ runs: runs && runs.available ? runs.runs : null, work: true }), settle(api.getAgents())])
  const st = character.stats
  // Spec 0062 (XR-M24): the agent's newest turn: the newest run of a graph with a node that runs as it (the graphs this
  // build ships with say which), and that run's newest step at such a node, read from the run's own steps.
  const listed = runs && runs.available ? runs.runs : null
  // Spec 0064: the newest such run may not have reached the agent's node; the next few are read until one has.
  // With none, the newest run's reason stands.
  const candidates = listed ? turnRuns(agent.id, listed, BUNDLED_GRAPHS) : []
  let turn = turnView(agent.id, listed, null, [], BUNDLED_GRAPHS)
  for (const [i, run] of candidates.entries()) {
    const detail = await settle(api.runs.get(run.run_id))
    const view = turnView(agent.id, listed, run, detail && detail.available ? detail.steps : null, BUNDLED_GRAPHS)
    if (view.turn || i === 0) turn = view
    if (view.turn) break
  }
  return (
    <>
      {/* Spec 0053: the shell's breadcrumb is the page's only one, and AgentCharacterView's identity header its only h1. */}
      <AgentCharacterView c={character} tab={tab} raw={<RawSheet sections={agent.sections} notes={agent.notes} />}
        live={<AgentDetailDeck initial={activity.events} poll={activity.poll} now={activity.now} agent={agent.id} fleet={(fleet ?? []).map((a) => a.id)} turn={turn}
          stats={{ sectionsDefined: st.coverage.defined, sectionsTotal: st.coverage.total, fieldsKnown: st.fieldsKnown.known, fieldsTotal: st.fieldsKnown.total, tools: st.tools, budgetLeft: null }} />} />
      <p className="needs small">This sheet shows what the agent is <strong>meant to be</strong>, not what it is running as. Authority is a ceiling: the effective permission is the intersection with the dispatch record and the session policy, so it can only be narrower. Unknown stays unknown.</p>
    </>
  )
}
