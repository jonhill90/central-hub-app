'use client'
// Spec 0062 (XR-H50): /facts' Compiled wiki, the Tangle → Tree view of the facts the living graph shows (facts-wiki.ts
// makes the outline). Kind → hub → entity, each entity's current facts as sentences with when they held and when the
// graph learnt them, and its superseded ones struck through as "was". The first hub of each kind starts open.
import type { EntityMeta, Fact } from '@/lib/hub'
import { useMemo } from 'react'
import { compileWiki, type WikiEntry, type WikiSentence } from '@/lib/facts-wiki'
import { ENTITY_KINDS } from '@/lib/facts-graph-layout'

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
        {' '}· <span className={`tg-${s.grade}`}>{s.grade}</span>
      </small>
    </li>
  )
}

function Article({ e, onFocus }: { e: WikiEntry; onFocus?: (id: string) => void }) {
  return (
    <article className="fw-entry" id={`fw-${e.id}`}>
      <h5><span className="ek-ring" aria-hidden="true">{GLYPH[e.kind]}</span> {e.label} <small className="muted">{e.id !== e.label ? <code>{e.id}</code> : null} {e.degree} {e.degree === 1 ? 'link' : 'links'}{e.incoming ? ` · ${e.incoming} in` : ''}</small></h5>
      {e.current.length + e.was.length === 0 ? <p className="muted small">Named by other facts only.</p> : (
        <ul className="fw-sentences">
          {e.current.map((s) => <Sentence key={s.factId} s={s} onFocus={onFocus} />)}
          {e.was.map((s) => <Sentence key={s.factId} s={s} was onFocus={onFocus} />)}
        </ul>
      )}
    </article>
  )
}

export function FactsWiki({ facts, meta = {}, onFocus }: { facts: readonly Fact[]; meta?: Readonly<Record<string, EntityMeta>>; onFocus?: (id: string) => void }) {
  const w = useMemo(() => compileWiki(facts, meta), [facts, meta])
  return (
    <section className="fw" aria-label="Compiled wiki" data-wiki-entities={w.entities} data-wiki-hubs={w.sections.reduce((s, x) => s + x.hubs.length, 0)}>
      <p className="muted small fw-sum">The tangle as a tree: {w.entities} entities under {w.sections.reduce((s, x) => s + x.hubs.length, 0)} hubs in {w.sections.length} {w.sections.length === 1 ? 'kind' : 'kinds'}, from {w.facts} facts ({w.current} current, {w.superseded} superseded). Each entity sits under the busiest entity it links to.</p>
      {w.sections.map((sec) => (
        <section key={sec.kind} className="fw-kind" aria-label={`${sec.label}: ${sec.entities} entities`}>
          <h3 className="fw-kind-h"><span className={`ek-pill ek-${sec.kind}`}><span className="ek-ring" aria-hidden="true">{GLYPH[sec.kind]}</span>{sec.label}</span> <small className="muted">{sec.hubs.length} {sec.hubs.length === 1 ? 'hub' : 'hubs'} · {sec.entities} entities</small></h3>
          {sec.hubs.map((h, i) => (
            <details key={h.hub.id} className="fw-hub" open={(i === 0 && h.members.length > 0) || undefined}>
              <summary><strong>{h.hub.label}</strong> <span className="muted small">{h.members.length ? `${h.members.length} under it · ` : ''}{h.hub.current.length} current{h.hub.was.length ? ` · ${h.hub.was.length} was` : ''}</span></summary>
              <Article e={h.hub} onFocus={onFocus} />
              {h.members.length > 0 && <div className="fw-members">{h.members.map((m) => <Article key={m.id} e={m} onFocus={onFocus} />)}</div>}
            </details>
          ))}
        </section>
      ))}
    </section>
  )
}
