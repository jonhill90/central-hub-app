'use client'
// Spec 0062 (XR-H50): /facts' Compiled wiki, the Tangle → Tree view of the facts the living graph shows (facts-wiki.ts
// makes the outline). Kind → hub → entity, each entity's current facts as sentences with when they held and when the
// graph learnt them, and its superseded ones struck through as "was". The first hub of each kind starts open.
// Spec 0072 (XR-H50, XR-HI5): wired to the agents' events (`events`): an entity an event touched is lit with the newest
// verb (and marked when a contradiction names it), and its hub opens; every sentence carries its evidence-grade badge
// and every entity a row of evidence-grade cells; above the outline, TangleToTree shows the tangle of hubs and members
// becoming the tree, each hub gliding from its place in the tangle to its place in the outline (still with motion
// reduced). With no event nothing is lit and the first hub of each kind starts open, as before.
import type { EntityMeta, Fact } from '@/lib/hub'
import { useMemo } from 'react'
import { compileWiki, gradeCells, tangleTree, wikiTouches, type CompiledWiki, type WikiEntry, type WikiSentence, type WikiTouch } from '@/lib/facts-wiki'
import { ENTITY_KINDS } from '@/lib/facts-graph-layout'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { VerbPill } from './interactions/parts'

const day = (t: string | null) => (t ? t.slice(0, 10) : '')
const GLYPH = Object.fromEntries(ENTITY_KINDS.map((k) => [k.id, k.glyph]))

function Sentence({ s, was = false, onFocus }: { s: WikiSentence; was?: boolean; onFocus?: (id: string) => void }) {
  const obj = s.objectId && onFocus ? <button type="button" className="fw-link" onClick={() => onFocus(s.objectId!)}>{s.object}</button> : <span className={s.objectId ? 'fw-ent' : 'fw-val'}>{s.object.length > 220 ? s.object.slice(0, 219) + '…' : s.object}</span>
  return (
    <li className={`fw-s${was ? ' fw-was' : ''}`} data-fact={s.factId}>
      {was && <span className="fw-was-tag">was</span>}
      {was ? <s><span className="fw-p">{s.predicate.replaceAll('_', ' ')}</span> {obj}</s> : <><span className="fw-p">{s.predicate.replaceAll('_', ' ')}</span> {obj}</>}
      <small className="muted fw-when">
        {' '}· held from <time dateTime={s.validFrom}>{day(s.validFrom)}</time>{s.validTo ? <> to <time dateTime={s.validTo}>{day(s.validTo)}</time></> : null}
        {' '}· recorded <time dateTime={s.recordedAt}>{day(s.recordedAt)}</time>
        {s.supersededAt ? <> · superseded <time dateTime={s.supersededAt}>{day(s.supersededAt)}</time></> : null}
      </small>
      {' '}<span className={`fw-grade tg-${s.grade}`} data-grade={s.grade}>{s.grade.replace('_', ' ')}</span>
    </li>
  )
}

function Article({ e, onFocus, touch }: { e: WikiEntry; onFocus?: (id: string) => void; touch?: WikiTouch }) {
  const cells = gradeCells(e)
  return (
    <article className={`fw-entry${touch ? ' fw-touched' : ''}`} id={`fw-${e.id}`} data-touched={touch ? 'true' : undefined} data-contradicted={touch?.contradicted ? 'true' : undefined}>
      <h5><span className="ek-ring" aria-hidden="true">{GLYPH[e.kind]}</span> {e.label} <small className="muted">{e.id !== e.label ? <code>{e.id}</code> : null} {e.degree} {e.degree === 1 ? 'link' : 'links'}{e.incoming ? ` · ${e.incoming} in` : ''}</small>
        {touch && <span className="fw-live"><VerbPill verb={touch.verb as Parameters<typeof VerbPill>[0]['verb']} /> <span className="muted small">{touch.agent}</span>{touch.contradicted && <span className="fw-contra">contradicted</span>}</span>}</h5>
      {cells.length > 0 && <span className="fw-cells" role="img" aria-label={`evidence grades: ${cells.map((c) => c.grade).join(', ')}`} data-cells={cells.length}>{cells.map((c, i) => <i key={i} className={`xr-cell g-${c.grade}${c.was ? ' was' : ''}`} />)}</span>}
      {e.current.length + e.was.length === 0 ? <p className="muted small">Named by other facts only.</p> : (
        <ul className="fw-sentences">
          {e.current.map((s) => <Sentence key={s.factId} s={s} onFocus={onFocus} />)}
          {e.was.map((s) => <Sentence key={s.factId} s={s} was onFocus={onFocus} />)}
        </ul>
      )}
    </article>
  )
}

/** XR-H50's tangle → tree: the hubs and members as a tangle with their real links, the outline they become, and each
 *  hub gliding from one to the other. */
export function TangleToTree({ w, facts, touched, still = false }: { w: CompiledWiki; facts: readonly Fact[]; touched: ReadonlySet<string>; still?: boolean }) {
  const t = useMemo(() => tangleTree(w, facts, touched), [w, facts, touched])
  const at = new Map(t.tangle.map((n) => [n.id, n]))
  const tn = new Map(t.tree.map((n) => [n.id, n]))
  const W = 560, H = 200
  return (
    <figure className="fw-tangle" data-testid="wiki-tangle-tree" data-tangle-nodes={t.tangle.length} data-tangle-links={t.links.length} data-tree-nodes={t.tree.length}
      data-tree-touched={t.tree.filter((n) => n.touched).length}>
      <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg fw-tangle-svg" role="img" aria-label={`The tangle of ${t.tangle.length} entities and ${t.links.length} links as a tree of ${t.tree.length} nodes`}>
        <text x={8} y={12} className="fw-t-cap">tangle</text>
        <text x={W - 8} y={12} textAnchor="end" className="fw-t-cap">tree</text>
        {t.links.map(([a, b]) => <line key={`${a}>${b}`} x1={at.get(a)!.x} y1={at.get(a)!.y} x2={at.get(b)!.x} y2={at.get(b)!.y} className="fw-t-link" />)}
        {t.tangle.map((n) => <circle key={n.id} cx={n.x} cy={n.y} r={touched.has(n.id) ? 4 : 2.6} className={`fw-t-dot${touched.has(n.id) ? ' on' : ''}`} />)}
        {t.tree.filter((n) => n.parent).map((n) => { const p = tn.get(n.parent!)!; return <path key={`e-${n.id}`} d={`M${p.x},${p.y} C${(p.x + n.x) / 2},${p.y} ${(p.x + n.x) / 2},${n.y} ${n.x},${n.y}`} className={`fw-t-branch${n.touched ? ' on' : ''}`} /> })}
        {t.tree.map((n) => (
          <g key={`n-${n.id}`} data-tree-node={n.depth} data-touched={n.touched ? 'true' : undefined}>
            <circle cx={n.x} cy={n.y} r={n.depth === 0 ? 5 : n.depth === 1 ? 4 : 3.2} className={`fw-t-node d${n.depth}${n.touched ? ' on' : ''}`} />
            {n.depth > 0 && <text x={n.x + 7} y={n.y + 3.5} className="fw-t-label">{n.label.length > 22 ? `${n.label.slice(0, 21)}…` : n.label} <tspan className="muted">{n.count}</tspan></text>}
          </g>
        ))}
        {!still && t.moves.map((m, i) => <circle key={`m-${m.id}`} r={2.4} cx={0} cy={0} className={`fw-t-move hub-orb-glide${touched.has(m.id) ? ' on' : ''}`}
          style={{ offsetPath: `path('M${m.from.x.toFixed(1)},${m.from.y.toFixed(1)} C${((m.from.x + m.to.x) / 2).toFixed(1)},${m.from.y.toFixed(1)} ${((m.from.x + m.to.x) / 2).toFixed(1)},${m.to.y.toFixed(1)} ${m.to.x.toFixed(1)},${m.to.y.toFixed(1)}')`, animationDuration: `${3.2 + (i % 5) * 0.3}s` }} />)}
      </svg>
    </figure>
  )
}

export function FactsWiki({ facts, meta = {}, onFocus, events = [], still = false }: { facts: readonly Fact[]; meta?: Readonly<Record<string, EntityMeta>>; onFocus?: (id: string) => void
  /** Spec 0072: the agents' events on the graph, which light and open the entities they touched. */
  events?: readonly HubActivityEvent[]; still?: boolean }) {
  const w = useMemo(() => compileWiki(facts, meta), [facts, meta])
  const touches = useMemo(() => wikiTouches(events, facts), [events, facts])
  const touched = useMemo(() => new Set(touches.keys()), [touches])
  const hubs = w.sections.reduce((s, x) => s + x.hubs.length, 0)
  const badges = facts.length
  const lit = w.sections.reduce((n, sec) => n + sec.hubs.reduce((m, h) => m + [h.hub, ...h.members].filter((e) => touched.has(e.id)).length, 0), 0)
  return (
    <section className="fw" aria-label="Compiled wiki" data-wiki-entities={w.entities} data-wiki-hubs={hubs} data-wiki-badges={badges} data-wiki-touched={lit} data-wiki-events={events.length}>
      <p className="muted small fw-sum">The tangle as a tree: {w.entities} entities under {hubs} hubs in {w.sections.length} {w.sections.length === 1 ? 'kind' : 'kinds'}, from {w.facts} facts ({w.current} current, {w.superseded} superseded). Each entity sits under the busiest entity it links to.{lit ? ` ${lit} ${lit === 1 ? 'entity' : 'entities'} touched by the agents' events are lit and open.` : ' No agent event touched it yet.'}</p>
      <TangleToTree w={w} facts={facts} touched={touched} still={still} />
      {w.sections.map((sec) => (
        <section key={sec.kind} className="fw-kind" aria-label={`${sec.label}: ${sec.entities} entities`}>
          <h3 className="fw-kind-h"><span className={`ek-pill ek-${sec.kind}`}><span className="ek-ring" aria-hidden="true">{GLYPH[sec.kind]}</span>{sec.label}</span> <small className="muted">{sec.hubs.length} {sec.hubs.length === 1 ? 'hub' : 'hubs'} · {sec.entities} entities</small></h3>
          {sec.hubs.map((h, i) => {
            const hot = [h.hub, ...h.members].some((e) => touched.has(e.id))
            return (
              <details key={h.hub.id} className={`fw-hub${hot ? ' fw-hot' : ''}`} open={(i === 0 && h.members.length > 0) || hot || undefined} data-touched={hot ? 'true' : undefined}>
                <summary><strong>{h.hub.label}</strong> <span className="muted small">{h.members.length ? `${h.members.length} under it · ` : ''}{h.hub.current.length} current{h.hub.was.length ? ` · ${h.hub.was.length} was` : ''}</span>{hot && <span className="fw-live-dot" aria-label="touched by an agent" />}</summary>
                <Article e={h.hub} onFocus={onFocus} touch={touches.get(h.hub.id)} />
                {h.members.length > 0 && <div className="fw-members">{h.members.map((m) => <Article key={m.id} e={m} onFocus={onFocus} touch={touches.get(m.id)} />)}</div>}
              </details>
            )
          })}
        </section>
      ))}
    </section>
  )
}
