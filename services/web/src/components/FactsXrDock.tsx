// Spec 0069: /facts' first-screen dock, a frosted-glass panel beside the 3D graph (below it on a phone) holding the
// three evidence views that used to sit behind the Evidence cells tab or the inspector:
//   Neighbour spotlight (XR-T02)  the spotlit node (hovered, picked, the newest agent event's, else the busiest hub) and
//                                 its 1-hop neighbours, each a chip that focuses it; the 3D stage halos the same nodes.
//   Evidence waffle (XR-T03)      100 squares, each 1% of the facts drawn, by trust grade (waffleShares).
//   Proof trail (XR-T04)          the spotlit node's evidence chain (ProofTrailPanel over dockFact).
// With no agent event it says so and shows the graph's own counts and hub; nothing is made up. No hook.
// Spec 0070 (XR-T03, live): the waffle lights the squares of the facts the events touched (waffleLive), so it changes as
// the activity stream replays or brings events; each grade's legend counts its touched facts.
// Spec 0072 (XR-H02): the spotlight draws the spotlit node's local graph (LocalGraph), its links to the nodes the events
// touched lit and a node a recorded contradiction names ringed red.
// Spec 0073 (XR-T02..T04, XR-HI5, XR-H50): compact enough that all three panels, the proof trail's four rows included,
// are on a 1440x900 first screen (the dock rises beside the toolbar, app.css), and on a phone a strip of tiles under the
// stage. The waffle gets I5's headline and five number blocks, counting up; a Tangle → tree chip (TangleTreeChip) puts
// the Compiled Wiki's outline on the default view and opens it at /facts#wiki.
// Spec 0074 (XR-HI5, XR-H02): every beat stays visible on a 390x844 phone, compact: the headline, whole, as the waffle
// tile's heading, the five blocks one line each (a desktop's with their grade's cell swatch), the
// trail's legend with its counts, and the refusal or "returned unasked" under the step dots. Each block's title gives its
// grade's meaning; the waffle's cells fill in one after the other.
import type { Fact } from '@/lib/hub'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import type { TangleTree } from '@/lib/facts-wiki'
import { dockFact, waffleLive, waffleShares, type DockFocusSource, type DockGraph } from '@/lib/facts-xr-dock'
import { IdleNote, VerbPill } from './interactions/parts'
import { ProofTrailPanel } from './interactions/Evidence'
import { CountUp } from './CountUp'
import { trailCounts } from '@/lib/facts-beats'

const GRADE_TEXT = { measured_live: 'measured live', sourced: 'sourced', inferred: 'inferred', not_tested: 'not tested' } as const
/** Spec 0074 (XR-HI5): what earns each grade, as docs/reference names the four trust grades, and its cell. */
const GRADE_MEANS = { measured_live: 'seen on the live system (solid cell)', sourced: 'from a cited source (half cell)', inferred: 'reasoned, not observed (dashed cell)', not_tested: 'claimed, never checked (tinted cell)' } as const
const SOURCE_TEXT: Record<DockFocusSource, string> = { hover: 'hovered', selected: 'picked', event: 'newest agent event', hub: 'busiest hub', none: '' }
const NEAR_MAX = 8
/** Spec 0073: the neighbour chips the dock lists (the local graph draws up to NEAR_MAX). */
const NEAR_CHIPS = 2

/** Spec 0072 (XR-H02): the spotlit node's local graph: it in the middle, its neighbours round it, a link to each; a link
 *  to a node an agent's event touched is lit, and a node a contradiction names is ringed red. Spec 0079 (XR-H02): the
 *  neighbours sit on a dotted ring line, and the spotlit node, whose proof trail the dock shows, wears the yellow active
 *  marker. */
export function LocalGraph({ focus, near, name, touched, contra }: { focus: string; near: readonly string[]; name: (id: string) => string; touched: ReadonlySet<string>; contra: ReadonlySet<string> }) {
  const W = 240, H = 72, cx = W / 2, cy = H / 2
  const at = near.map((id, i) => { const a = -Math.PI / 2 + (i * Math.PI * 2) / near.length; return { id, x: cx + Math.cos(a) * 96, y: cy + Math.sin(a) * 27 } })
  const lit = at.filter((p) => touched.has(p.id) || touched.has(focus)).length
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="xd-local" role="img" aria-label={`${name(focus)} and ${near.length} neighbours; its proof trail is marked`} data-testid="facts-xr-local"
      data-local-links={at.length} data-local-lit={lit} data-local-contra={[focus, ...near].filter((id) => contra.has(id)).length} data-local-ring="true" data-local-active="true">
      {/* Spec 0079 (XR-H02): the dotted ring line the neighbours sit on. */}
      <ellipse cx={cx} cy={cy} rx={96} ry={27} className="xd-l-ring" data-testid="facts-xr-local-ring" />
      {at.map((p) => <line key={`l-${p.id}`} x1={cx} y1={cy} x2={p.x} y2={p.y} className={`xd-l-link${touched.has(p.id) || touched.has(focus) ? ' on' : ''}`} />)}
      {at.map((p) => <g key={p.id}><circle cx={p.x} cy={p.y} r={4.5} className={`xd-l-node${touched.has(p.id) ? ' on' : ''}${contra.has(p.id) ? ' contra' : ''}`} /><title>{name(p.id)}</title></g>)}
      {/* Spec 0079 (XR-H02): the yellow active marker round the node whose proof trail the dock shows. */}
      <circle cx={cx} cy={cy} r={10.5} className="xd-l-active" data-testid="facts-xr-local-active" />
      <circle cx={cx} cy={cy} r={7} className={`xd-l-focus${contra.has(focus) ? ' contra' : ''}`}><title>{name(focus)}</title></circle>
    </svg>
  )
}

/** Spec 0073 (XR-H50): the Compiled Wiki's tangle → tree on the default view, drawn small with no label (tangleTree's
 *  own layout, scaled), its counts, and the way into the wiki (/facts#wiki). */
export function TangleTreeChip({ tree, hubs, kinds, entities }: { tree: TangleTree; hubs: number; kinds: number; entities: number }) {
  const tn = new Map(tree.tree.map((n) => [n.id, n]))
  const at = new Map(tree.tangle.map((n) => [n.id, n]))
  return (
    <a className="xd-tree" href="#wiki" data-testid="facts-xr-tree" data-tangle-nodes={tree.tangle.length} data-tree-nodes={tree.tree.length} data-tree-touched={tree.tree.filter((n) => n.touched).length}
      aria-label={`Tangle to tree: ${entities} entities in ${hubs} hubs under ${kinds} kinds; open the Compiled Wiki`}>
      <svg viewBox="0 0 560 200" className="xd-tree-svg" aria-hidden="true">
        {tree.links.map(([a, b]) => <line key={`${a}>${b}`} x1={at.get(a)!.x} y1={at.get(a)!.y} x2={at.get(b)!.x} y2={at.get(b)!.y} className="fw-t-link" />)}
        {tree.tangle.map((n) => <circle key={n.id} cx={n.x} cy={n.y} r={9} className="fw-t-dot" />)}
        {tree.tree.filter((n) => n.parent).map((n) => { const p = tn.get(n.parent!)!; return <path key={`e-${n.id}`} d={`M${p.x},${p.y} C${(p.x + n.x) / 2},${p.y} ${(p.x + n.x) / 2},${n.y} ${n.x},${n.y}`} className={`fw-t-branch${n.touched ? ' on' : ''}`} /> })}
        {tree.tree.map((n) => <circle key={`n-${n.id}`} cx={n.x} cy={n.y} r={n.depth === 0 ? 14 : 10} className={`fw-t-node d${n.depth}${n.touched ? ' on' : ''}`} />)}
      </svg>
      <span className="xd-tree-t"><strong>Tangle → tree</strong> <span className="muted">{hubs} hubs · {kinds} kinds</span></span>
      <span className="xd-tree-go">Compiled Wiki →</span>
    </a>
  )
}

export function FactsXrDock({ graph, facts, focus, source, event, events, onFocus, still = false, tree = null }: {
  /** The nodes drawn, their hubs and each one's 1-hop neighbours (dockGraph). */
  graph: DockGraph; facts: readonly Fact[]
  /** The spotlit node and why it is the one. */
  focus: string | null; source: DockFocusSource
  /** The newest agent event on the graph, and all the events (for the proof trail's verdict). */
  event: HubActivityEvent | null; events: readonly HubActivityEvent[]
  onFocus?: (id: string) => void; still?: boolean
  /** Spec 0073 (XR-H50): the Compiled Wiki's tangle → tree and counts, for its chip; null leaves the chip out. */
  tree?: { tree: TangleTree; hubs: number; kinds: number; entities: number } | null
}) {
  const names = new Map(graph.nodes.map((n) => [n.id, n.name]))
  const name = (id: string) => names.get(id) ?? id
  const w = waffleShares(facts)
  const lw = waffleLive(facts, w, events)
  const fact = dockFact(focus, facts, source === 'event' ? event : null)
  const nearList = [...((focus && graph.near.get(focus)) || [])].filter((id) => !id.startsWith('lit:'))
  const entities = graph.nodes.filter((n) => n.kind === 'entity').length
  // Spec 0072: the nodes the events touched, and those a contradiction names, for the local graph.
  const touched = new Set(events.flatMap((e) => [e.nodeId, e.target]).filter((x): x is string => !!x))
  const contra = new Set(events.filter((e) => e.kind === 'fact_contradicted' && e.nodeId).map((e) => e.nodeId!))
  const counts = trailCounts(facts, events)
  return (
    <aside className="facts-xr-dock glass-panel" data-testid="facts-xr-dock" aria-label="Spotlight, evidence and proof" data-dock-focus={focus ?? ''} data-dock-source={source} data-dock-events={events.length}>
      <section className="xd-sec xd-spot" aria-label="Neighbour spotlight" data-testid="facts-xr-spotlight" data-near={nearList.length}>
        <h3 className="xd-h">Neighbour spotlight {source !== 'none' && <span className="xd-src">{SOURCE_TEXT[source]}</span>}</h3>
        {focus ? <>
          <p className="xd-focus"><strong title={focus}>{name(focus)}</strong> <span className="muted">{nearList.length} {nearList.length === 1 ? 'neighbour' : 'neighbours'}</span>
            {source === 'event' && event && <span className="xd-event small"> <VerbPill verb={event.verb} /> <span className="muted">{event.agent}</span></span>}</p>
          {nearList.length > 0 && <LocalGraph focus={focus} near={nearList.slice(0, NEAR_MAX)} name={name} touched={touched} contra={contra} />}
          {nearList.length > 0 && (
            <ul className="xd-near" aria-label={`Neighbours of ${name(focus)}`}>
              {nearList.slice(0, NEAR_CHIPS).map((id) => <li key={id}><button type="button" className="chip" title={id} onClick={() => onFocus?.(id)}>{name(id)}</button></li>)}
              {nearList.length > NEAR_CHIPS && <li className="muted small">+{nearList.length - NEAR_CHIPS} more</li>}
            </ul>
          )}
        </> : <IdleNote>No node is drawn, so nothing is spotlit.</IdleNote>}
        {!events.length && <p className="xd-idle-line muted small" data-idle="true">No agent event yet: {entities} entities, {graph.hubs.length} {graph.hubs.length === 1 ? 'hub' : 'hubs'}; hover or pick a node.</p>}
      </section>
      <section className="xd-sec xd-waffle" aria-label="Evidence-grade waffle" data-testid="facts-xr-waffle" data-waffle-total={w.total} data-waffle-live={lw.total}>
        {/* Spec 0073 (XR-HI5): I5's headline, then its number blocks (the four grades and the facts touched live), each
            counting up to its real count, over the 1%-a-square waffle. */}
        <h3 className="xd-h"><span className="xd-h-word">Evidence grades </span><span className="xd-src xd-headline" data-testid="facts-xr-headline" title="Method: each fact counted by the trust grade recorded with its evidence"><strong><CountUp value={w.total} /></strong> {w.total === 1 ? 'fact' : 'facts'} graded · 1 square = 1%</span></h3>
        <ul className="xd-blocks" data-blocks={w.shares.length + 1}>
          {w.shares.map((s) => <li key={s.grade} className={`g-${s.grade}`} data-block={s.grade} title={`${GRADE_TEXT[s.grade]}: ${GRADE_MEANS[s.grade]}`}><strong><CountUp value={s.count} /></strong><small>{GRADE_TEXT[s.grade]}{lw.byGrade[s.grade] > 0 && <span className="xd-live" data-live-grade={s.grade}> +{lw.byGrade[s.grade]} live</span>}</small></li>)}
          <li className={`live${lw.total ? ' on' : ''}`} data-block="live"><strong><CountUp value={lw.total} /></strong><small>touched live</small></li>
        </ul>
        <div className={`xd-grid${still ? '' : ' fill'}`} role="img" aria-label={w.shares.map((s) => `${GRADE_TEXT[s.grade]} ${s.count}`).join(', ')}>
          {w.squares.map((g, i) => <span key={i} className={`xr-cell${g ? ` g-${g}` : ' empty'}${lw.cells[i] ? ' live' : ''}`} style={{ ['--i' as string]: i }} />)}
        </div>
      </section>
      <section className="xd-sec xd-proof" data-testid="facts-xr-proof">
        {fact ? <ProofTrailPanel fact={fact} events={events} still={still} compact counts={counts} /> : <IdleNote>No fact to trace yet: the spotlit node&apos;s evidence chain shows here.</IdleNote>}
      </section>
      {tree && <TangleTreeChip {...tree} />}
    </aside>
  )
}
