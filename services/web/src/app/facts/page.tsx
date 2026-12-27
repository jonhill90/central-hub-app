import { redirect } from 'next/navigation'
import { Waypoints } from 'lucide-react'
import { FactsError, TRUST_GRADES, hub, parseFactQuery, type Fact } from '@/lib/hub'
import { FACTS_VIEWS, type FactsView } from '@/lib/profile-prefs'
import { deriveFactsDisclosure } from '@/lib/facts-graph-layout'
import { factsControlView, factsTouchView } from '../facts-control-view'
import { FactsCockpit, FactsDisclosureStrip } from '@/components/FactsCockpit'
import { AssertFact } from '@/components/FactsKnowledge'
import { contradictions } from '@/lib/kg'
import { activityView } from '../activity-view'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
type Failed = { failed: true; status: 400 | 500; error: string }

async function attempt<T>(f: () => Promise<T>): Promise<T | Failed> {
  try { return await f() } catch (e) {
    if (e instanceof FactsError) return { failed: true, status: e.status, error: e.message }
    throw e
  }
}
const failed = (x: object): x is Failed => 'failed' in x
const when = (t: string | null, open: string) => (t ? t.replace('T', ' ').replace('Z', ' UTC') : open)
// Spec 0030: the page's own parameter, which chooses the view; the rest is the facts query. Spec 0041: and the graph's
// first picked entity (focus), its path target (path_to) and whether the Assert drawer starts open (assert=1).
const OWN = ['view', 'focus', 'path_to', 'assert']
const ENTITY = /^[^\s]{1,256}$/

export default async function Facts({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  // A plain GET form (no script) submits its empty fields too; the page sends the browser to the same query without them,
  // so an empty field is left out of the query and the API itself stays strict (spec 0014).
  const all = Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x): [string, string] => [k, x]))
  const pairs = all.filter(([, x]) => x !== '')
  if (pairs.length < all.length) redirect(pairs.length ? `/facts?${new URLSearchParams(pairs)}` : '/facts')
  const value = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? '' }
  const asked = value('view')
  // Spec 0050: the living graph is the default view (a page with no script draws its static picture).
  const view: FactsView = (FACTS_VIEWS as readonly string[]).includes(asked) ? (asked as FactsView) : 'graph'
  const factQuery = pairs.filter(([k]) => !OWN.includes(k))
  const focus = ENTITY.test(value('focus')) ? value('focus') : null
  const pathTo = focus && ENTITY.test(value('path_to')) ? value('path_to') : null
  const h = hub()
  const stats = await attempt(() => h.facts.stats())
  const answer = await attempt(() => h.facts.query(parseFactQuery(factQuery)))
  // Spec 0052: the graph view reads its own answer, up to GRAPH_LIMIT facts (relationships first) and each entity's kind
  // and label; the API and the table keep LIMIT_MAX. A limit in the query bounds the graph too.
  const graphAnswer = view === 'graph' && !failed(answer) && answer.available
    ? await attempt(() => { const q = parseFactQuery(factQuery); return h.facts.queryGraph({ ...q, limit: factQuery.some(([k]) => k === 'limit') ? q.limit : null }) })
    : null
  const graph = graphAnswer && !failed(graphAnswer) && graphAnswer.available ? graphAnswer : null
  // Spec 0041: the ontology (loop-engine's when loop control is on, else the bundled copy) and whether this person may
  // assert a fact; with loop control off no cookie is read and nothing is called.
  const control = await factsControlView()
  // Spec 0050: the rows the graph's agent touch rings come from, read only when the graph can show them.
  const touch = view === 'graph' || view !== asked ? await factsTouchView() : { runs: null, tasks: null, events: [] }
  const disclosure = (a: { facts: Fact[]; truncated: boolean; limit: number }) => deriveFactsDisclosure(failed(stats) ? null : stats, a.facts, a)
  const facts = !failed(answer) && answer.available ? answer.facts : []
  // Spec 0054: the agents' activity on this graph: the touch rows above, the newest runs' steps, the runtime facts an
  // agent asserted or verified, and the contradictions among the facts drawn. Nothing more is read when it is empty.
  // Spec 0074 (XR-H45, XR-H47): and the agent boxes' terminal lines (an admin's, loop control on), for the live log.
  const drawn = graph?.facts ?? facts
  const activity = await activityView({ runs: touch.runs, tasks: touch.tasks, workEvents: touch.events, facts: drawn, details: touch.runs?.length ? 3 : 0, boxRead: { limit: 10, details: 3 },
    contradictions: contradictions(drawn, control.ontology).map((c) => ({ subject: c.subject, predicate: c.predicate, objects: c.objects, facts: c.facts })) })
  const filtered = factQuery.length > 0
  const cockpit = (list: Fact[], d: ReturnType<typeof disclosure>) => (
    <FactsCockpit facts={list} view={view} explicit={view === asked} query={Object.fromEntries(factQuery)} disclosure={d}
      graph={graph ? { facts: graph.facts, entities: graph.entities, disclosure: disclosure(graph) } : null}
      ontology={control.ontology} ontologySource={control.ontologySource} ontologyNote={control.note} initialFocus={focus} initialPathTo={pathTo}
      runs={touch.runs} tasks={touch.tasks} events={touch.events} activity={{ initial: activity.events, poll: activity.poll }} />
  )
  // Spec 0052: the head is one line (the title, the graph's size and Assert), the description and the filter fold away,
  // so the graph starts on the first screen.
  const shownAnswer = graph ?? (!failed(answer) && answer.available ? answer : null)
  return (
    <div className="facts-page">
      <div className="wb-page-head facts-head">
        <h1><Waypoints size={24} aria-hidden="true" /> Facts</h1>
        {!failed(stats) && stats.available && <p className="facts-sum">{stats.entities} entities, {stats.evidence} evidence rows, {stats.facts} facts ({stats.active_facts} active, {stats.superseded_facts} superseded){stats.runtime ? <>; <strong>{stats.runtime.facts}</strong> of them runtime facts ({stats.runtime.active_facts} active)</> : ''}.</p>}
        {control.canAssert && <AssertFact ontology={control.ontology} facts={facts} initialOpen={value('assert') === '1'} />}
      </div>
      {failed(stats) ? <p className="needs"><strong>The fact graph cannot be read.</strong> {stats.error}.</p>
        : !stats.available ? <p className="needs"><strong>Not connected.</strong> {stats.reason}.</p> : null}
      <div className="facts-meta-row">
        <details className="facts-fold facts-about">
          <summary>About this view</summary>
          <p className="needs">The agents&apos; fact graph: what was true at a time, as known at a time, with each fact&apos;s trust grade, the evidence it came from and its source, the notebook or the agents&apos; runtime. Show it as a living knowledge graph (pan, zoom, search; hover or pick an entity to spotlight its neighbours, see its attributes, its blast radius, its provenance and a path; see which agents touched it lately), as evidence-grade cells with each fact&apos;s proof trail, as a table, or read the ontology every runtime fact is checked against.{control.canAssert ? ' Admins assert a runtime fact here; nothing is ever changed or deleted.' : ' It shows and never changes anything.'}</p>
        </details>
        <details className="facts-fold facts-filter-box" open={filtered || undefined}>
          <summary>Filter query{filtered ? <span className="muted small"> · {factQuery.length} set</span> : null}</summary>
          <form method="get" action="/facts" className="facts-filter">
            {asked && view === asked && <input type="hidden" name="view" value={view} />}
            {/* FactsCockpit keeps this field to the view shown, so a filter keeps the view picked in the browser. */}
            <label>Subject <input name="subject" defaultValue={value('subject')} maxLength={256} /></label>
            <label>Predicate <input name="predicate" defaultValue={value('predicate')} maxLength={256} /></label>
            <label>Valid at <input name="valid_at" defaultValue={value('valid_at')} placeholder="2026-12-01T00:00:00Z" /></label>
            <label>Recorded at <input name="recorded_at" defaultValue={value('recorded_at')} placeholder="now" /></label>
            <label>Lowest grade <select name="min_trust" defaultValue={value('min_trust')}><option value="">any</option>{TRUST_GRADES.map((g) => (<option key={g} value={g}>{g}</option>))}</select></label>
            <label>Limit <input name="limit" type="number" min={1} max={200} defaultValue={value('limit')} placeholder="50" /></label>
            <button type="submit">Show</button>
          </form>
        </details>
        {shownAnswer && <p className="facts-count small">{shownAnswer.count} {shownAnswer.count === 1 ? 'fact' : 'facts'}{shownAnswer.filters.valid_at ? `, valid at ${when(shownAnswer.filters.valid_at, '')}` : ''}{shownAnswer.filters.recorded_at ? `, as recorded at ${when(shownAnswer.filters.recorded_at, '')}` : ''}.{shownAnswer.truncated && <strong> More facts match than the limit of {shownAnswer.limit}.</strong>}</p>}
      </div>
      {failed(answer) ? (answer.status === 400 ? <p className="needs"><strong>This filter is not allowed.</strong> {answer.error}.</p> : failed(stats) ? null : <p className="needs"><strong>The fact graph cannot be read.</strong> {answer.error}.</p>)
        : !answer.available ? (view === 'ontology' || (view === 'graph' && Boolean(process.env.LOOP_ENGINE_API_URL)) ? cockpit([], deriveFactsDisclosure(null, [])) : null)
        : answer.count || view === 'ontology' || (view === 'graph' && Boolean(process.env.LOOP_ENGINE_API_URL)) ? cockpit(answer.facts, disclosure(answer))
        : <><FactsDisclosureStrip d={disclosure(answer)} /><p>No fact matches these filters.</p></>}
    </div>
  )
}
