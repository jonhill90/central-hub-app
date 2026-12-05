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
import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Grid3x3, Network, Shapes, Table2, X } from 'lucide-react'
import type { Fact, TrustGrade } from '@/lib/hub'
import { FACTS_VIEWS, loadPrefs, type FactsView } from '@/lib/profile-prefs'
import { ENTITY_KINDS, GRADES, asOfTicks, factsAsOf, factsOfGrade, layoutFactsGraph, neighbourhood, nodeFacts, proofTrail, type EntityKind, type FactsDisclosure } from '@/lib/facts-graph-layout'
import { contradictions, shortestPath } from '@/lib/kg'
import { BUNDLED_ONTOLOGY, type Ontology } from '@/lib/ontology'
import { BlastAndPath, ContradictionsStrip, OntologyPanel, SourceBadge } from './FactsKnowledge'

export const FACTS_VIEW_LABELS: Record<FactsView, string> = { graph: 'Knowledge graph', cells: 'Evidence cells', table: 'Table', ontology: 'Ontology' }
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

function GradeLegend() {
  return <ul className="kind-legend" aria-label="Trust grades">{GRADES.map((g) => <li key={g} className={`tg-${g}`}><span className="tg-swatch" aria-hidden="true" />{g}</li>)}</ul>
}

function FactLine({ f, self }: { f: Fact; self: string }) {
  return (
    <li className="insp-fact">
      <span className={`pill grade grade-${f.trust_grade}`}>{f.trust_grade}</span> <SourceBadge f={f} />{' '}
      {f.subject_id === self ? <><code>{f.predicate}</code> → {f.object_value}</> : <>{f.subject_id} <code>{f.predicate}</code> →</>}
      {f.superseded_at && <span className="chip">superseded</span>}
      <br /><small className="muted">{f.evidence.source_kind}: <code>{f.evidence.source_ref}</code>{f.evidence.content_sha256 ? ` · sha256 ${f.evidence.content_sha256.slice(0, 12)}` : ''}</small>
    </li>
  )
}

/** The entity kinds drawn, each a legend pill with its ring and glyph and how many nodes have it. */
function KindLegend({ nodes }: { nodes: { ek: EntityKind | null }[] }) {
  const here = ENTITY_KINDS.map((k) => ({ ...k, n: nodes.filter((x) => x.ek === k.id).length })).filter((k) => k.n)
  if (!here.length) return null
  return (
    <ul className="ek-legend" aria-label="Entity kinds">
      {here.map((k) => <li key={k.id} className={`ek-pill ek-${k.id}`}><span className="ek-ring" aria-hidden="true">{k.glyph}</span>{k.label} <strong>{k.n}</strong></li>)}
    </ul>
  )
}

function GraphView({ facts, query, initialGrade = null, initialAsOf = null, ontology = BUNDLED_ONTOLOGY, initialSelected = null, initialPathTo = null, contra = new Set<string>() }: {
  facts: Fact[]; query: Record<string, string>; initialGrade?: TrustGrade | null; initialAsOf?: number | null
  ontology?: Ontology; initialSelected?: string | null; initialPathTo?: string | null; contra?: Set<string>
}) {
  const ticks = useMemo(() => asOfTicks(facts), [facts])
  const [grade, setGrade] = useState<TrustGrade | null>(initialGrade)
  const [asOf, setAsOf] = useState<number | null>(initialAsOf)
  const at = asOf === null || ticks.length < 2 ? null : ticks[Math.min(asOf, ticks.length - 1)]
  const known = useMemo(() => factsAsOf(facts, at), [facts, at])
  const shown = useMemo(() => factsOfGrade(known, grade), [known, grade])
  const g = useMemo(() => layoutFactsGraph(shown), [shown])
  const [sel, setSel] = useState<string | null>(initialSelected)
  const [pathTo, setPathTo] = useState(initialPathTo ?? '')
  const node = sel ? g.nodes.find((n) => n.id === sel) ?? null : null
  const path = useMemo(() => (node?.kind === 'entity' && pathTo ? shortestPath(shown, node.id, pathTo, 6, ontology) : null), [node, pathTo, shown, ontology])
  // Spec 0041: a found path is the spotlight; else the picked node's neighbours.
  const hood = path?.found ? { nodes: new Set(path.path.flatMap((s) => [s.from, s.to])), edges: new Set(path.path.map((s) => `e:${s.fact.fact_id}`)) } : node ? neighbourhood(g, node.id) : null
  const own = node ? nodeFacts(g, shown, node.id) : null
  const subjectOf = node ? (node.kind === 'entity' ? node.id : own?.incoming[0]?.subject_id ?? null) : null
  const oldThen = known.filter((f) => f.superseded_at !== null).length
  return (
    <section className="graph-view" aria-label="Knowledge graph">
      <div className="graph-bar fg-bar">
        <p className="muted small">{g.nodes.filter((n) => n.kind === 'entity').length} entities and {g.nodes.filter((n) => n.kind === 'literal').length} values, {g.drawnFacts} {g.drawnFacts === 1 ? 'fact' : 'facts'} as edges. Pick a node to light its neighbours.</p>
        <div className="sorter-buttons fg-grades" role="group" aria-label="Show one trust grade">
          <button type="button" aria-pressed={grade === null} onClick={() => setGrade(null)}>All <strong>{known.length}</strong></button>
          {GRADES.map((x) => (
            <button key={x} type="button" aria-pressed={grade === x} onClick={() => setGrade(grade === x ? null : x)}>
              <span className={`dot tg-${x}`} aria-hidden="true" />{x} <strong>{known.filter((f) => f.trust_grade === x).length}</strong>
            </button>
          ))}
        </div>
      </div>
      {ticks.length >= 2 && (
        <div className="fg-asof" role="group" aria-label="As-of timeline">
          <label htmlFor="fg-asof-range" className="fg-asof-label">As recorded at</label>
          <input id="fg-asof-range" type="range" min={0} max={ticks.length - 1} step={1} value={asOf ?? ticks.length - 1}
            aria-valuetext={at ? when(at, '') : 'latest'} onChange={(e) => { const i = Number(e.target.value); setAsOf(i >= ticks.length - 1 ? null : i) }} />
          <output htmlFor="fg-asof-range" className="fg-asof-at"><strong>{at ? when(at, '') : 'Latest'}</strong></output>
          <span className="muted small">{known.length} of {facts.length} facts recorded by then · {oldThen} superseded by then · {ticks.length} instants</span>
          <button type="button" className="btn sm" disabled={at === null} onClick={() => setAsOf(null)}>Latest</button>
          {at && <Link className="btn sm" href={`/facts?${new URLSearchParams({ ...query, recorded_at: at, view: 'graph' })}`}>Load as recorded then</Link>}
          <p className="muted small fg-asof-note">It steps back through the facts loaded here. A fact superseded before this answer was read is not among them; <em>Load as recorded then</em> asks the fact graph itself for that instant.</p>
        </div>
      )}
      <div className="fg-legends"><KindLegend nodes={g.nodes} /><GradeLegend /><span className="muted small fg-old-key"><span className="fg-old-swatch" aria-hidden="true" /> superseded</span></div>
      {g.drawnFacts < g.facts && <p className="needs"><strong>Not every fact is drawn.</strong> {g.drawnFacts} of {g.facts} facts and {g.nodes.length} of {g.totalNodes} nodes fit the graph&apos;s limit; the table and cells show them all.</p>}
      {!shown.length ? <p className="needs">No fact {grade ? `graded ${grade} ` : ''}was recorded by {at ? when(at, '') : 'now'}.</p> : (
        <div className={`fg-wrap${node ? ' has-insp' : ''}`}>
          <div className="graph-scroll">
            <svg className={`graph-svg facts-svg${hood ? ' spot' : ''}`} viewBox={`0 0 ${g.width} ${g.height}`} style={{ aspectRatio: `${g.width} / ${g.height}`, minWidth: Math.min(g.width, Math.max(640, Math.round(g.width * 0.7))), maxWidth: g.width, margin: '0 auto' }} role="group" aria-label={`Fact graph: ${g.nodes.length} nodes, ${g.edges.length} edges`} onClick={() => { setSel(null); setPathTo('') }}>
              <g className="fg-edges">
                {g.edges.map((e) => (
                  <path key={e.id} d={e.path} className={`fg-edge tg-${e.grade}${e.superseded ? ' fg-old' : ''}${hood && !hood.edges.has(e.id) ? ' dim' : ''}${hood?.edges.has(e.id) ? ' lit' : ''}${path?.found && hood?.edges.has(e.id) ? ' fg-path' : ''}`} />
                ))}
              </g>
              <g className="fg-tags">
                {g.edges.map((e) => {
                  const w = e.predicate.length * 6.4 + 14
                  return (
                    <g key={e.id} className={`fg-tag tg-${e.grade}${e.superseded ? ' fg-old' : ''}${hood && !hood.edges.has(e.id) ? ' dim' : ''}`} transform={`translate(${e.lx},${e.ly})`}>
                      <title>{`${e.predicate} (${e.grade}${e.superseded ? ', superseded' : ''})`}</title>
                      <rect x={-w / 2} y={-9} width={w} height={18} rx={9} className="fg-tag-bg" />
                      <text y={4} textAnchor="middle" className="fg-tag-text">{e.predicate}</text>
                    </g>
                  )
                })}
              </g>
              <g className="fg-nodes">
                {g.nodes.map((n) => {
                  const pick = () => setSel(sel === n.id ? null : n.id)
                  const k = n.ek ? ENTITY_KINDS.find((x) => x.id === n.ek)! : null
                  return (
                    <g key={n.id} className={`fg-node fg-${n.kind}${sel === n.id ? ' on' : ''}${hood && !hood.nodes.has(n.id) ? ' dim' : ''}${contra.has(n.id) ? ' fg-contra' : ''}${path?.found && hood?.nodes.has(n.id) ? ' fg-path' : ''}`} transform={`translate(${n.x},${n.y})`}
                      role="button" tabIndex={0} aria-pressed={sel === n.id} aria-label={`${n.kind === 'entity' ? `Entity (${k?.label ?? 'other'})` : 'Value'} ${n.label}, ${n.degree} ${n.degree === 1 ? 'fact' : 'facts'}`}
                      onClick={(ev) => { ev.stopPropagation(); pick(); setPathTo('') }} onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); setPathTo('') } }}>
                      {n.kind === 'entity' ? <>
                        <circle r={n.r} className={`fg-dot fg-ek-${n.ek}`} />
                        <text y={4} textAnchor="middle" className="fg-ek-glyph" aria-hidden="true">{k?.glyph}</text>
                        <text y={n.r + 15} textAnchor="middle" className="fg-label">{n.label}</text>
                      </> : <>
                        <rect x={-n.w / 2} y={-11} width={n.w} height={22} rx={5} className="fg-lit" />
                        <text y={4} textAnchor="middle" className="fg-lit-text">{n.label}</text>
                      </>}
                    </g>
                  )
                })}
              </g>
            </svg>
          </div>
          {node && own && (
            <aside className="card inspector" aria-label="Selected node">
              <div className="insp-head">
                <span className="muted small">{node.kind === 'entity' ? `Entity · ${ENTITY_KINDS.find((x) => x.id === node.ek)?.label ?? 'other'}` : 'Value'}</span>
                <button type="button" className="tool" aria-label="Clear the selection" onClick={() => { setSel(null); setPathTo('') }}><X size={16} aria-hidden="true" /></button>
              </div>
              <h3><code className="wrap">{node.kind === 'entity' ? node.id : node.label}</code></h3>
              <p className="small muted">{own.outgoing.length} outgoing · {own.incoming.length} incoming · {(hood?.nodes.size ?? 1) - 1} {(hood?.nodes.size ?? 1) - 1 === 1 ? 'neighbour' : 'neighbours'}{at ? ` · as recorded at ${when(at, '')}` : ''}</p>
              {node.kind === 'entity' && <BlastAndPath entity={node.id} facts={shown} ontology={ontology} pathTo={pathTo} setPathTo={setPathTo} path={path} />}
              {own.outgoing.length > 0 && <><h4>Outgoing</h4><ul className="insp-list">{own.outgoing.map((f) => <FactLine key={f.fact_id} f={f} self={node.id} />)}</ul></>}
              {own.incoming.length > 0 && <><h4>Incoming</h4><ul className="insp-list">{own.incoming.map((f) => <FactLine key={f.fact_id} f={f} self={node.id} />)}</ul></>}
              {subjectOf && <Link className="btn" href={`/facts?${new URLSearchParams({ subject: subjectOf, view: 'graph' })}`}>Filter by subject {subjectOf}</Link>}
            </aside>
          )}
        </div>
      )}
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

function CellsView({ facts }: { facts: Fact[] }) {
  const [only, setOnly] = useState<(typeof GRADES)[number] | null>(null)
  const [pick, setPick] = useState<string | null>(facts[0]?.fact_id ?? null)
  const chosen = facts.find((f) => f.fact_id === pick) ?? null
  return (
    <section className="cells-view" aria-label="Evidence-grade cells">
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
      {chosen ? <ProofTrail f={chosen} /> : <p className="needs">Pick a cell for its proof trail.</p>}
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

export function FactsCockpit({ facts, view, explicit, query, disclosure, initialGrade, initialAsOf, ontology = BUNDLED_ONTOLOGY, ontologySource = 'bundled', ontologyNote = null, initialFocus = null, initialPathTo = null }: {
  facts: Fact[]; view: FactsView; explicit: boolean; query: Record<string, string>; disclosure: FactsDisclosure
  /** The graph's first trust-grade filter and as-of instant (an index into the facts' instants), else all and latest. */
  initialGrade?: TrustGrade | null; initialAsOf?: number | null
  /** Spec 0041: the ontology shown and checked against, where it came from, and the graph's first picked entity and path target. */
  ontology?: Ontology; ontologySource?: 'live' | 'bundled'; ontologyNote?: string | null; initialFocus?: string | null; initialPathTo?: string | null
}) {
  const [shown, setShown] = useState<FactsView>(view)
  const [focus, setFocus] = useState<{ id: string | null; n: number }>({ id: initialFocus, n: 0 })
  const contra = useMemo(() => contradictions(facts, ontology), [facts, ontology])
  const contraSubjects = useMemo(() => new Set(contra.map((c) => c.subject)), [contra])
  useEffect(() => {
    if (explicit) return setShown(view)
    const d = loadPrefs().defaultFactsView
    setShown((FACTS_VIEWS as readonly string[]).includes(d) ? d : view)
  }, [view, explicit])
  const href = (v: FactsView) => `/facts?${new URLSearchParams({ ...query, view: v })}`
  return (
    <>
      {facts.length > 0 && <FactsDisclosureStrip d={disclosure} />}
      <ContradictionsStrip items={contra} onFocus={(id) => { setFocus((f) => ({ id, n: f.n + 1 })); setShown('graph'); keepView('graph'); window.history.replaceState(null, '', href('graph')) }} />
      <nav className="view-switch" aria-label="Views">
        {FACTS_VIEWS.map((v) => {
          const Icon = VIEW_ICONS[v]
          return <Link key={v} href={href(v)} aria-current={v === shown ? 'page' : undefined} onClick={(e) => { if (!e.metaKey && !e.ctrlKey) { e.preventDefault(); setShown(v); keepView(v); window.history.replaceState(null, '', href(v)) } }}><Icon size={16} aria-hidden="true" />{FACTS_VIEW_LABELS[v]}</Link>
        })}
      </nav>
      {shown === 'ontology' ? <OntologyPanel o={ontology} source={ontologySource} note={ontologyNote} />
        : !facts.length ? <p>No fact matches these filters.</p>
        : shown === 'graph' ? <GraphView key={focus.n} facts={facts} query={query} initialGrade={initialGrade} initialAsOf={initialAsOf} ontology={ontology} initialSelected={focus.id} initialPathTo={focus.n === 0 ? initialPathTo : null} contra={contraSubjects} />
        : shown === 'cells' ? <CellsView facts={facts} /> : <FactsTable rows={facts} />}
    </>
  )
}
