// Spec 0069: /facts' first-screen dock, a frosted-glass panel beside the 3D graph (below it on a phone) holding the
// three evidence views that used to sit behind the Evidence cells tab or the inspector:
//   Neighbour spotlight (XR-T02)  the spotlit node (hovered, picked, the newest agent event's, else the busiest hub) and
//                                 its 1-hop neighbours, each a chip that focuses it; the 3D stage halos the same nodes.
//   Evidence waffle (XR-T03)      100 squares, each 1% of the facts drawn, by trust grade (waffleShares).
//   Proof trail (XR-T04)          the spotlit node's evidence chain (ProofTrailPanel over dockFact).
// With no agent event it says so and shows the graph's own counts and hub; nothing is made up. No hook.
// Spec 0070 (XR-T03, live): the waffle lights the squares of the facts the events touched (waffleLive), so it changes as
// the activity stream replays or brings events; each grade's legend counts its touched facts.
import type { Fact } from '@/lib/hub'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { dockFact, waffleLive, waffleShares, type DockFocusSource, type DockGraph } from '@/lib/facts-xr-dock'
import { IdleNote, VerbPill } from './interactions/parts'
import { ProofTrailPanel } from './interactions/Evidence'

const GRADE_TEXT = { measured_live: 'measured live', sourced: 'sourced', inferred: 'inferred', not_tested: 'not tested' } as const
const SOURCE_TEXT: Record<DockFocusSource, string> = { hover: 'hovered', selected: 'picked', event: 'newest agent event', hub: 'busiest hub', none: '' }
const NEAR_MAX = 8

export function FactsXrDock({ graph, facts, focus, source, event, events, onFocus, still = false }: {
  /** The nodes drawn, their hubs and each one's 1-hop neighbours (dockGraph). */
  graph: DockGraph; facts: readonly Fact[]
  /** The spotlit node and why it is the one. */
  focus: string | null; source: DockFocusSource
  /** The newest agent event on the graph, and all the events (for the proof trail's verdict). */
  event: HubActivityEvent | null; events: readonly HubActivityEvent[]
  onFocus?: (id: string) => void; still?: boolean
}) {
  const names = new Map(graph.nodes.map((n) => [n.id, n.name]))
  const name = (id: string) => names.get(id) ?? id
  const w = waffleShares(facts)
  const lw = waffleLive(facts, w, events)
  const fact = dockFact(focus, facts, source === 'event' ? event : null)
  const nearList = [...((focus && graph.near.get(focus)) || [])].filter((id) => !id.startsWith('lit:'))
  const entities = graph.nodes.filter((n) => n.kind === 'entity').length
  return (
    <aside className="facts-xr-dock glass-panel" data-testid="facts-xr-dock" aria-label="Spotlight, evidence and proof" data-dock-focus={focus ?? ''} data-dock-source={source} data-dock-events={events.length}>
      <section className="xd-sec xd-spot" aria-label="Neighbour spotlight" data-testid="facts-xr-spotlight" data-near={nearList.length}>
        <h3 className="xd-h">Neighbour spotlight {source !== 'none' && <span className="xd-src">{SOURCE_TEXT[source]}</span>}</h3>
        {focus ? <>
          <p className="xd-focus"><strong title={focus}>{name(focus)}</strong> <span className="muted">{nearList.length} {nearList.length === 1 ? 'neighbour' : 'neighbours'}</span></p>
          {source === 'event' && event && <p className="xd-event small"><VerbPill verb={event.verb} /> <span className="muted">{event.agent}</span></p>}
          {nearList.length > 0 && (
            <ul className="xd-near" aria-label={`Neighbours of ${name(focus)}`}>
              {nearList.slice(0, NEAR_MAX).map((id) => <li key={id}><button type="button" className="chip" title={id} onClick={() => onFocus?.(id)}>{name(id)}</button></li>)}
              {nearList.length > NEAR_MAX && <li className="muted small">+{nearList.length - NEAR_MAX} more</li>}
            </ul>
          )}
        </> : <IdleNote>No node is drawn, so nothing is spotlit.</IdleNote>}
        {!events.length && <p className="xd-idle-line muted small" data-idle="true">No agent event yet: {entities} entities, {graph.hubs.length} {graph.hubs.length === 1 ? 'hub' : 'hubs'}; hover or pick a node.</p>}
      </section>
      <section className="xd-sec xd-waffle" aria-label="Evidence-grade waffle" data-testid="facts-xr-waffle" data-waffle-total={w.total} data-waffle-live={lw.total}>
        <h3 className="xd-h">Evidence grades <span className="xd-src">{w.total} {w.total === 1 ? 'fact' : 'facts'} · 1 square = 1%{lw.total ? ` · ${lw.total} touched live` : ''}</span></h3>
        <div className="xd-grid" role="img" aria-label={w.shares.map((s) => `${GRADE_TEXT[s.grade]} ${s.count}`).join(', ')}>
          {w.squares.map((g, i) => <span key={i} className={`xr-cell${g ? ` g-${g}` : ' empty'}${lw.cells[i] ? ' live' : ''}`} />)}
        </div>
        <ul className="xd-legend">
          {w.shares.map((s) => <li key={s.grade}><span className={`xr-cell g-${s.grade}`} aria-hidden="true" />{GRADE_TEXT[s.grade]} <strong>{s.count}</strong>{lw.byGrade[s.grade] > 0 && <small className="xd-live" data-live-grade={s.grade}> +{lw.byGrade[s.grade]} live</small>}</li>)}
        </ul>
      </section>
      <section className="xd-sec xd-proof" data-testid="facts-xr-proof">
        {fact ? <ProofTrailPanel fact={fact} events={events} still={still} /> : <IdleNote>No fact to trace yet: the spotlit node&apos;s evidence chain shows here.</IdleNote>}
      </section>
    </aside>
  )
}
