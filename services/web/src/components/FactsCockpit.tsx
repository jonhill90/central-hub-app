'use client'
// /facts' three views of the same facts (spec 0030): the knowledge graph (each predicate a tag on its edge, a picked
// node's neighbours lit and the rest dimmed), the evidence-grade cells (one square per fact, its proof trail on a pick)
// and the table. Which view shows: ?view= when the address has one, else this browser's default from /profile, else the
// table, which is also what a page with no script shows. Spec 0037: the graph's nodes are ringed by their entity kind,
// pills in its toolbar keep one trust grade, and an as-of slider steps back through the instants the facts were recorded
// or superseded at, all in the browser over the facts already read. The strip above them says how the facts are graded, how fresh
// they are, how many are superseded and whether the answer was cut. Nothing here changes a fact.
// Spec 0041: a fourth view, the ontology; each fact's source badge (notebook or runtime); a contradictions strip over the
// facts shown, each with a Focus that opens it on the graph; and, for a picked entity, its blast radius and a path finder
// that lights the shortest chain of facts on the graph (FactsKnowledge.tsx, kg.ts).
// Spec 0050: the graph view is the Living Knowledge Graph (LivingKnowledgeGraph.tsx), the page's default, and its
// label says so; the table stays one click away.
// Spec 0052: the graph view draws its own read (up to GRAPH_LIMIT facts with each entity's kind and label), the table and
// cells keep the bounded answer; the strip is one line that opens, beside the view switch, so the graph starts high.
// Spec 0054: the agents' live activity (useHubActivityStream over what the page read) drives the graph's verb tags,
// orbs, link pulses and contradiction arcs; the cells view opens on the evidence-grade waffle of every fact the graph
// read, and a picked cell's proof trail ends certified, rejected or waiting.
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Grid3x3, Network, Shapes, Table2 } from 'lucide-react'
import type { EntityMeta, Fact, RunSummary, TrustGrade } from '@/lib/hub'
import type { WorkEvent, WorkTask } from '@/lib/work-board-catalog'
import { FACTS_VIEWS, loadPrefs, type FactsView } from '@/lib/profile-prefs'
import { GRADES, proofTrail, type FactsDisclosure } from '@/lib/facts-graph-layout'
import { contradictions } from '@/lib/kg'
import { BUNDLED_ONTOLOGY, type Ontology } from '@/lib/ontology'
import { ContradictionsStrip, OntologyPanel, SourceBadge } from './FactsKnowledge'
import { LivingKnowledgeGraph } from './LivingKnowledgeGraph'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { useHubActivityStream, useReducedMotion } from './useHubActivityStream'
import { EvidenceWaffle, ProofTrailPanel } from './interactions/Evidence'

export const FACTS_VIEW_LABELS: Record<FactsView, string> = { graph: 'Living graph', cells: 'Evidence cells', table: 'Table', ontology: 'Ontology' }
const VIEW_ICONS = { graph: Network, cells: Grid3x3, table: Table2, ontology: Shapes }
const when = (t: string | null, open: string) => (t ? t.replace('T', ' ').replace('Z', ' UTC') : open)

export function FactsTable({ rows }: { rows: Fact[] }) {
  return (
    <table className="sys-table">
      <thead><tr><th>Grade</th><th>Fact</th><th>Valid</th><th>Recorded</th><th>Evidence</th></tr></thead>
      <tbody>
        {rows.map((f) => (
          <tr key={f.fact_id}>
            <td><span className={`pill grade grade-${f.trust_grade}`}>{f.trust_grade}</span><br /><SourceBadge f={f} /></td>
            <td>{f.subject_id}<br /><small>{f.predicate} = {f.object_value}</small></td>
            <td>{when(f.valid_from, '')}<br /><small>to {when(f.valid_to, 'now')}</small></td>
            <td>{when(f.recorded_at, '')}<br /><small>{f.superseded_at ? `superseded ${when(f.superseded_at, '')}${f.superseded_by ? ` by ${f.superseded_by}` : ''}` : 'current'}</small></td>
            <td>{f.evidence.source_kind}: <code>{f.evidence.source_ref}</code><br />
              <small>{f.evidence.content_sha256 ? `sha256 ${f.evidence.content_sha256.slice(0, 12)} · ` : ''}observed {when(f.evidence.observed_at, '')}{f.evidence.notes ? ` · ${f.evidence.notes}` : ''}</small></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** Grades, freshness, active against superseded, and the cut: the agent-estate disclosure strip. */
/** Spec 0052: the strip folded to one line (its grades, how many are shown, how fresh), opening to the whole strip. */
export function FactsDisclosureLine({ d }: { d: FactsDisclosure }) {
  return (
    <details className="fd-line">
      <summary>
        <span className="fd-grades">{d.grades.filter((g) => g.count).map((g) => <span key={g.grade}><span className={`dot tg-${g.grade}`} aria-hidden="true" />{g.grade} {g.pct}%</span>)}</span>
        <span className="muted small">{d.shown} shown{d.truncated ? ` · more match than ${d.limit}` : ''}{d.newestObserved ? ` · newest evidence ${when(d.newestObserved, '').slice(0, 10)}` : ''} · {d.superseded} superseded</span>
      </summary>
      <FactsDisclosureStrip d={d} />
    </details>
  )
}

export function FactsDisclosureStrip({ d }: { d: FactsDisclosure }) {
  return (
    <section className="disclosure" aria-label="Coverage and freshness">
      <div className="disc-block disc-grades">
        <span className="disc-label">Trust grades <span className="muted">({d.gradesFrom === 'graph' ? 'whole graph' : 'facts shown'})</span></span>
        <div className="dist" role="img" aria-label={d.grades.map((g) => `${g.grade} ${g.count}`).join(', ')}>
          {d.grades.filter((g) => g.count).map((g) => <span key={g.grade} className={`seg tg-${g.grade}`} style={{ flexGrow: g.count }} title={`${g.grade}: ${g.count}`} />)}
        </div>
        <ul className="legend">{d.grades.map((g) => <li key={g.grade}><span className={`dot tg-${g.grade}`} aria-hidden="true" />{g.grade} <strong>{g.count}</strong> <span className="muted">{g.pct}%</span></li>)}</ul>
      </div>
      <div className="disc-block">
        <span className="disc-label">Freshness <span className="muted">(facts shown)</span></span>
        <dl className="kv small">
          <dt>Newest evidence</dt><dd>{d.newestObserved ? when(d.newestObserved, '') : <span className="muted">No timestamp</span>}</dd>
          <dt>Newest recorded</dt><dd>{d.newestRecorded ? when(d.newestRecorded, '') : <span className="muted">No timestamp</span>}</dd>
        </dl>
      </div>
      <div className="disc-block">
        <span className="disc-label">Active / superseded <span className="muted">({d.gradesFrom === 'graph' ? 'whole graph' : 'facts shown'})</span></span>
        <p className="disc-n"><strong>{d.active}</strong> active · <strong>{d.superseded}</strong> superseded <span className="muted">({d.activePct}% active)</span></p>
        <p className="small">{d.shown} shown{d.truncated ? <strong className="disc-cut"> · more match than the limit of {d.limit}</strong> : <span className="muted"> · the whole answer</span>}</p>
      </div>
    </section>
  )
}

function ProofTrail({ f }: { f: Fact }) {
  const steps = proofTrail(f)
  return (
    <section className="card proof" aria-label={`Proof trail of ${f.fact_id}`}>
      <h3>Proof trail <code className="muted small">{f.fact_id}</code></h3>
      <ol className="proof-steps">
        {steps.map((s, i) => (
          <li key={s.key} className={`proof-step p-${s.key}${s.key === 'grade' ? ` tg-${f.trust_grade}` : ''}`}>
            <span className="proof-label">{s.label}</span>
            {s.key === 'grade' ? <span className={`pill grade grade-${f.trust_grade}`}>{s.value}</span> : <strong className="proof-value">{s.value}</strong>}
            {s.detail && <small className="muted">{s.detail}</small>}
            {i < steps.length - 1 && <ArrowRight size={16} className="proof-arrow" aria-hidden="true" />}
          </li>
        ))}
      </ol>
    </section>
  )
}

function CellsView({ facts, all = facts, events = [] }: { facts: Fact[]; all?: Fact[]; events?: readonly HubActivityEvent[] }) {
  const [only, setOnly] = useState<(typeof GRADES)[number] | null>(null)
  const [pick, setPick] = useState<string | null>(facts[0]?.fact_id ?? null)
  const still = useReducedMotion()
  const chosen = facts.find((f) => f.fact_id === pick) ?? all.find((f) => f.fact_id === pick) ?? null
  return (
    <section className="cells-view" aria-label="Evidence-grade cells">
      <EvidenceWaffle facts={all} events={events} still={still} onPick={setPick} />
      <div className="sorter-buttons" role="group" aria-label="Show one grade">
        <button type="button" aria-pressed={only === null} onClick={() => setOnly(null)}>All <strong>{facts.length}</strong></button>
        {GRADES.map((g) => (
          <button key={g} type="button" aria-pressed={only === g} onClick={() => setOnly(only === g ? null : g)}>
            <span className={`dot tg-${g}`} aria-hidden="true" />{g} <strong>{facts.filter((f) => f.trust_grade === g).length}</strong>
          </button>
        ))}
      </div>
      <div className="cell-groups">
        {GRADES.filter((g) => !only || only === g).map((g) => {
          const mine = facts.filter((f) => f.trust_grade === g)
          return (
            <div key={g} className="cell-group">
              <h3 className="small"><span className={`pill grade grade-${g}`}>{g}</span> <span className="muted">{mine.length} {mine.length === 1 ? 'fact' : 'facts'}</span></h3>
              {mine.length ? (
                <div className="cells" role="list">
                  {mine.map((f) => (
                    <button key={f.fact_id} type="button" role="listitem" className={`cell tg-${g}${f.superseded_at ? ' old' : ''}${pick === f.fact_id ? ' on' : ''}`} aria-pressed={pick === f.fact_id}
                      title={`${f.subject_id} ${f.predicate} = ${f.object_value}${f.superseded_at ? ' (superseded)' : ''} · ${f.source ?? 'notebook'}`} aria-label={`${f.subject_id} ${f.predicate} = ${f.object_value}, ${g}${f.superseded_at ? ', superseded' : ''}`}
                      onClick={() => setPick(f.fact_id)} />
                  ))}
                </div>
              ) : <p className="muted small">None shown.</p>}
            </div>
          )
        })}
      </div>
      <p className="muted small"><span className="cell-key old" aria-hidden="true" /> a corner dot marks a superseded fact.</p>
      {chosen ? <><ProofTrailPanel fact={chosen} events={events} still={still} /><ProofTrail f={chosen} /></> : <p className="needs">Pick a cell for its proof trail.</p>}
    </section>
  )
}

/** The filter form's view field, set to the view just picked, so submitting a filter keeps it. */
export function keepView(v: FactsView, doc: Pick<Document, 'querySelector' | 'createElement'> = document) {
  const form = doc.querySelector<HTMLFormElement>('form.facts-filter')
  if (!form) return
  let field = form.querySelector<HTMLInputElement>('input[name="view"]')
  if (!field) { field = doc.createElement('input'); field.type = 'hidden'; field.name = 'view'; form.prepend(field) }
  field.value = v
}

export function FactsCockpit({ facts, view, explicit, query, disclosure, initialGrade, initialAsOf, ontology = BUNDLED_ONTOLOGY, ontologySource = 'bundled', ontologyNote = null, initialFocus = null, initialPathTo = null, runs = null, tasks = null, events = null, graph = null, activity = null }: {
  facts: Fact[]; view: FactsView; explicit: boolean; query: Record<string, string>; disclosure: FactsDisclosure
  /** Spec 0052: the graph view's own read, when the page made one: its facts, each entity's kind and label, and its strip. */
  graph?: { facts: Fact[]; entities: Readonly<Record<string, EntityMeta>>; disclosure: FactsDisclosure } | null
  /** The graph's first trust-grade filter and as-of instant (an index into the facts' instants), else all and latest. */
  initialGrade?: TrustGrade | null; initialAsOf?: number | null
  /** Spec 0041: the ontology shown and checked against, where it came from, and the graph's first picked entity and path target. */
  ontology?: Ontology; ontologySource?: 'live' | 'bundled'; ontologyNote?: string | null; initialFocus?: string | null; initialPathTo?: string | null
  /** Spec 0050: the recent runs and /work rows the living graph's agent touch rings come from. */
  runs?: RunSummary[] | null; tasks?: WorkTask[] | null; events?: WorkEvent[] | null
  /** Spec 0054: the agents' activity the page read, and whether the runs routes may be asked again. */
  activity?: { initial: HubActivityEvent[]; poll: boolean } | null
}) {
  const [shown, setShown] = useState<FactsView>(view)
  const stream = useHubActivityStream({ initial: activity?.initial ?? [], poll: activity?.poll ?? false })
  const [focus, setFocus] = useState<{ id: string | null; n: number }>({ id: initialFocus, n: 0 })
  const onGraph = shown === 'graph' && graph !== null
  const list = onGraph ? graph.facts : facts
  const strip = onGraph ? graph.disclosure : disclosure
  const contra = useMemo(() => contradictions(list, ontology), [list, ontology])
  const contraSubjects = useMemo(() => new Set(contra.map((c) => c.subject)), [contra])
  useEffect(() => {
    if (explicit) return setShown(view)
    const d = loadPrefs().defaultFactsView
    setShown((FACTS_VIEWS as readonly string[]).includes(d) ? d : view)
  }, [view, explicit])
  const href = (v: FactsView) => `/facts?${new URLSearchParams({ ...query, view: v })}`
  return (
    <>
      <ContradictionsStrip items={contra} onFocus={(id) => { setFocus((f) => ({ id, n: f.n + 1 })); setShown('graph'); keepView('graph'); window.history.replaceState(null, '', href('graph')) }} />
      <div className="facts-views-row">
        {/* The graph picked here when the server read for another view loads the page again, so it gets the graph's own read. */}
        <nav className="view-switch" aria-label="Views">
          {FACTS_VIEWS.map((v) => {
            const Icon = VIEW_ICONS[v]
            return <Link key={v} href={href(v)} aria-current={v === shown ? 'page' : undefined} onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !(v === 'graph' && graph === null && view !== 'graph')) { e.preventDefault(); setShown(v); keepView(v); window.history.replaceState(null, '', href(v)) } }}><Icon size={16} aria-hidden="true" />{FACTS_VIEW_LABELS[v]}</Link>
          })}
        </nav>
        {list.length > 0 && <FactsDisclosureLine d={strip} />}
      </div>
      {shown === 'ontology' ? <OntologyPanel o={ontology} source={ontologySource} note={ontologyNote} />
        : !list.length ? <p>No fact matches these filters.</p>
        : shown === 'graph' ? <LivingKnowledgeGraph key={focus.n} facts={list} entityMeta={onGraph ? graph.entities : undefined} query={query} initialGrade={initialGrade} initialAsOf={initialAsOf} ontology={ontology} initialSelected={focus.id} initialPathTo={focus.n === 0 ? initialPathTo : null} contra={contraSubjects} runs={runs} tasks={tasks} events={events} activity={stream.events} streamStatus={stream.status} />
        : shown === 'cells' ? <CellsView facts={facts} all={graph?.facts ?? facts} events={stream.events} /> : <FactsTable rows={facts} />}
    </>
  )
}
