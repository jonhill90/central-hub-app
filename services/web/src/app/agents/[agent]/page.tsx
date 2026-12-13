import { notFound } from 'next/navigation'
import { hub, type FactAnswer, type RunList } from '@/lib/hub'
import { buildAgentCharacter } from '@/lib/agent-character'
import { parseAgentTabView } from '@/lib/page-views'
import { AgentCharacterView, RawSheet } from '@/components/AgentCharacterView'
import { activityView } from '../../activity-view'
import { AgentDetailDeck } from '@/components/interactions/decks'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { turnRuns, turnView } from '@/lib/harness-visuals'
import { SESSIONS_MAX, agentLoops, agentSessions, graphAgents, type SheetStats } from '@/lib/agent-roster'
import { workbenchView } from '../../workbench-view'
import type { RunStep } from '@/lib/hub'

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
  const tab = parseAgentTabView(Array.isArray(sp.tab) ? sp.tab[0] : sp.tab)
  const character = buildAgentCharacter(agent, catalog, runs, facts)
  // Spec 0054: what this agent is doing now and its 20-segment stat sheet, from the same runs read and the /work board.
  const [activity, fleet] = await Promise.all([activityView({ runs: runs && runs.available ? runs.runs : null, work: true }), settle(api.getAgents())])
  const st = character.stats
  // Spec 0062 (XR-M24): the agent's newest turn: the newest run of a graph with a node that runs as it (the graphs this
  // build ships with say which), and that run's newest step at such a node, read from the run's own steps.
  const listed = runs && runs.available ? runs.runs : null
  // Spec 0064: the newest such run may not have reached the agent's node; the next few are read until one has.
  // With none, the newest run's reason stands. Spec 0071 (XR-M24): the newest SESSIONS_MAX such runs' steps are read
  // (one at a time), for the sessions list: each run in which a step at one of its nodes settled.
  const candidates = listed ? turnRuns(agent.id, listed, BUNDLED_GRAPHS, SESSIONS_MAX) : []
  const steps: Record<string, RunStep[] | null> = {}
  let turn = turnView(agent.id, listed, null, [], BUNDLED_GRAPHS)
  let found = false
  for (const [i, run] of candidates.entries()) {
    const detail = await settle(api.runs.get(run.run_id))
    steps[run.run_id] = detail && detail.available ? detail.steps : null
    if (found) continue
    const view = turnView(agent.id, listed, run, steps[run.run_id], BUNDLED_GRAPHS)
    if (view.turn || i === 0) turn = view
    if (view.turn) found = true
  }
  const map = graphAgents(BUNDLED_GRAPHS)
  const rows = listed ? agentSessions(agent.id, candidates, steps, map) : []
  const loops = agentLoops(map, agent.id)
  const sessionsNote = !listed ? 'The runs cannot be read here (sign-in or the loop schema is off), so no session is shown.'
    : !loops.nodes ? `No loop graph has a node that runs as ${agent.id}, so it takes no session in a loop.`
    : !candidates.length ? `No session yet: no run of ${loops.loops.length === 1 ? 'its loop' : `its ${loops.loops.length} loops`} is recorded; each run that reaches its nodes is listed here.`
    : `No session yet: ${candidates.length} run${candidates.length === 1 ? '' : 's'} of its loops did not reach a node that runs as it.`
  // Spec 0071 (XR-T10, XR-HI1): I1's rows from the sheet, the graphs and its workbench entry (its box), and its rules.
  const field = (section: string, label: string) => agent.sections.find((x) => x.title === section)?.fields.find((f) => f.label === label)?.value ?? 'unknown'
  const ceiling = agent.sections.find((x) => x.title === 'Authority (ceiling)')?.fields ?? []
  const stated = (v: string) => v !== 'unknown' && v !== 'none listed' && v !== ''
  const wb = await workbenchView().then((v) => (v.agents ?? []).find((a) => a.agent_id.toLowerCase() === agent.id.toLowerCase()) ?? null).catch(() => null)
  const sheetStats: SheetStats = { skills: st.methods, tools: st.tools, loops: loops.loops.length, loopsTotal: BUNDLED_GRAPHS.length,
    ceilingKnown: ceiling.filter((f) => stated(f.value)).length, ceilingTotal: ceiling.length, approvalGates: st.approvalGates,
    box: wb ? `${wb.box_runtime}/${wb.box_target}` : null, rules: [] }
  const rules = [
    stated(field('Authority (ceiling)', 'sandbox')) ? `Sandbox: ${field('Authority (ceiling)', 'sandbox')}` : null,
    stated(field('Authority (ceiling)', 'write')) ? `Writes: ${field('Authority (ceiling)', 'write')}` : null,
    st.approvalGates ? `${st.approvalGates} action${st.approvalGates === 1 ? '' : 's'} need a person first` : null,
    'Authority is a ceiling: it can only be narrower in a run',
  ].filter((x): x is string => !!x)
  return (
    // Spec 0053: the shell's breadcrumb is the page's only one, and AgentCharacterView's identity header its only h1.
    <div className="hub-sf-page" data-testid="screenfit-page">
      <AgentCharacterView c={character} tab={tab} raw={<RawSheet sections={agent.sections} notes={agent.notes} />} sections={agent.sections}
        footnote={<p className="needs small">This sheet shows what the agent is <strong>meant to be</strong>, not what it is running as. Authority is a ceiling: the effective permission is the intersection with the dispatch record and the session policy, so it can only be narrower. Unknown stays unknown.</p>}
        live={<AgentDetailDeck initial={activity.events} poll={activity.poll} now={activity.now} agent={agent.id} fleet={(fleet ?? []).map((a) => a.id)} turn={turn}
          stats={{ sectionsDefined: st.coverage.defined, sectionsTotal: st.coverage.total, fieldsKnown: st.fieldsKnown.known, fieldsTotal: st.fieldsKnown.total, tools: st.tools, budgetLeft: null }}
          sheet={{ name: agent.name, meaning: agent.purpose || 'What its sheet says it is meant to be, and what its runs show.', rules, stats: sheetStats, runsKnown: listed !== null }}
          sessions={{ rows, note: sessionsNote }} map={map} />} />
    </div>
  )
}
