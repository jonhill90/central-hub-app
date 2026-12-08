'use client'
// /facts' knowledge-graph parts (spec 0041): each fact's source badge (notebook or runtime), the ontology panel, the
// contradictions strip, the node inspector's blast radius and path finder, and the Assert Fact drawer, which appends one
// fact through /api/v1/workbench/facts (admins only, loop control on) and then reads the page again. Everything else is
// worked out from the facts the page read (kg.ts), in the browser and on the server alike.
import { useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Plus, Route, X, Zap } from 'lucide-react'
import type { Fact } from '@/lib/hub'
import { blastRadius, entitiesOf, type Contradiction, type Impacted, type PathAnswer } from '@/lib/kg'
import { CREDENTIAL_RE, ENTITY_KEY_RE, EVIDENCE_REF_MAX, OBJECT_MAX, evidenceFor, type Ontology } from '@/lib/ontology'
import { send, sentence } from './workbench-api'

export function SourceBadge({ f }: { f: Pick<Fact, 'source'> }) {
  const s = f.source ?? 'notebook'
  return <span className={`src-badge src-${s}`} title={s === 'runtime' ? 'A runtime fact: asserted by an agent or a delivered run, kept in loop.runtime_facts' : 'A notebook fact: synced from the agents’ notebook into the fact graph'}>{s}</span>
}

// --- the ontology ----------------------------------------------------------------------------------------------------------

const list = (v: string[] | '*') => (v === '*' ? 'any kind' : v.join(', '))

/** Spec 0045: whether loop-engine has projected this ontology into facts-db's PostgreSQL tables (loop.ontology_meta,
 *  loop.ontology_kinds, loop.ontology_predicates), with the projected file's sha256 and when it was synced. */
export function ProjectionBadge({ o, source }: { o: Ontology; source: 'live' | 'bundled' }) {
  const p = o.projection
  if (source !== 'live' || !p) return <p className="onto-proj"><span className="pill proj-badge off" title="loop-engine did not say whether this ontology is projected to PostgreSQL">Not projected to facts-db</span></p>
  if (!p.db_projected) return <p className="onto-proj"><span className="pill proj-badge off" title="loop.ontology_meta holds no row for this version yet: run loop-engine ontology-sync, or restart serve">Not projected to facts-db</span><span className="muted small">source sha256 <code>{p.source_sha256.slice(0, 12)}</code></span></p>
  return (
    <p className="onto-proj">
      <span className={`pill proj-badge${p.in_sync ? ' ok' : ' warn'}`} title={p.in_sync ? 'loop.ontology_meta, loop.ontology_kinds and loop.ontology_predicates match ontology.json' : 'The projected sha256 differs from ontology.json: run loop-engine ontology-sync'}>{p.in_sync ? 'Projected to facts-db' : 'Projection out of date'}</span>
      {p.db_sha256 && <code className="proj-sha" title={`sha256 ${p.db_sha256}`}>sha256 {p.db_sha256.slice(0, 12)}</code>}
      <span className="muted small">{p.kind_count} kinds, {p.predicate_count} predicates{p.synced_at ? ` · synced ${p.synced_at.slice(0, 16).replace('T', ' ')} UTC` : ''}</span>
    </p>
  )
}

export function OntologyPanel({ o, source, note }: { o: Ontology; source: 'live' | 'bundled'; note?: string | null }) {
  return (
    <section className="onto" aria-label="Ontology">
      <div className="onto-head card">
        <div>
          <h2>Ontology <span className="chip">v{o.version}</span> <span className={`src-badge ${source === 'live' ? 'src-runtime' : 'src-notebook'}`}>{source === 'live' ? 'live from loop-engine' : 'bundled copy'}</span></h2>
          <p className="muted small">{o.format} · entity key <code>{o.entity_key}</code> · {o.entity_kinds.length} entity kinds, {o.predicates.length} predicates, {o.trust_grades.length} trust grades, {o.evidence_kinds.length} evidence kinds. Every runtime fact is checked against it before it is kept.</p>
          <ProjectionBadge o={o} source={source} />
          {source === 'bundled' && <p className="muted small">The app&apos;s copy of loop-engine&apos;s <code>schemas/ontology.json</code>, the same file byte for byte{note ? `; loop-engine was not read: ${note}` : ''}.</p>}
        </div>
      </div>
      <h3>Entity kinds</h3>
      <div className="onto-grid">
        {o.entity_kinds.map((k) => (
          <article key={k.kind} className="onto-card">
            <code className="onto-kind">{k.kind}:</code>
            <p className="small">{k.description}</p>
            <p className="muted small">{k.examples.map((x) => <code key={x}>{x}</code>)}</p>
          </article>
        ))}
      </div>
      <h3>Predicates</h3>
      <div className="onto-table-wrap">
        <table className="sys-table onto-preds">
          <thead><tr><th>Predicate</th><th>Subject kinds</th><th>Object</th><th>Meaning</th></tr></thead>
          <tbody>
            {o.predicates.map((p) => (
              <tr key={p.predicate}>
                <td><code>{p.predicate}</code>{p.single_valued && <><br /><span className="pill sv-badge" title="One active value per subject; two are a contradiction">single-valued</span></>}{o.dependency_predicates.includes(p.predicate) && <><br /><span className="pill dep-badge" title="A failure travels back along it (blast radius)">dependency</span></>}</td>
                <td className="small">{list(p.domain)}</td>
                <td className="small">{[p.range.entity_kinds === '*' ? 'any entity' : p.range.entity_kinds.length ? `entity: ${p.range.entity_kinds.join(', ')}` : '', p.range.scalar ? 'a value' : ''].filter(Boolean).join(' or ')}</td>
                <td className="small">{p.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="onto-two">
        <div>
          <h3>Trust grades and their evidence</h3>
          <ul className="onto-grades">
            {o.trust_grades.map((g) => (
              <li key={g.grade} className="onto-card">
                <span className={`pill grade grade-${g.grade}`}>{g.grade}</span> <span className="muted small">rank {g.rank}</span>
                <p className="small">{g.description}</p>
                <p className="small"><span className="muted">carried by</span> {g.evidence_kinds.map((e) => <code key={e}>{e}</code>)}</p>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3>Evidence kinds</h3>
          <dl className="kv small onto-ev">{o.evidence_kinds.flatMap((e) => [<dt key={`t${e.kind}`}><code>{e.kind}</code></dt>, <dd key={`d${e.kind}`}>{e.description}</dd>])}</dl>
          <h3>Rules</h3>
          <ol className="onto-rules small">{o.rules.map((r) => <li key={r.id}><strong>{r.id}</strong> {r.rule}</li>)}</ol>
        </div>
      </div>
    </section>
  )
}

// --- contradictions --------------------------------------------------------------------------------------------------------

export function ContradictionsStrip({ items, onFocus }: { items: Contradiction[]; onFocus: (entity: string) => void }) {
  const [open, setOpen] = useState(items.length <= 3)
  if (!items.length) return null
  return (
    <section className="contra" aria-label={`Contradictions (${items.length})`} role="status">
      <div className="contra-head">
        <AlertTriangle size={16} aria-hidden="true" />
        <strong>Contradictions ({items.length})</strong>
        {/* Spec 0074 (XR-H47): both facts of a contradiction stay active, with their evidence, until a person supersedes one. */}
        <span className="contra-review" data-testid="contra-review" title="Both facts stay active, with their evidence, until a person supersedes one">REVIEW REQUIRED · both sources kept</span>
        <span className="small">Active facts disagree on a single-valued predicate. Supersede the wrong one, or check the evidence.</span>
        {items.length > 3 && <button type="button" className="btn sm" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show all'}</button>}
      </div>
      {open && (
        <ul className="contra-list">
          {items.map((c) => (
            <li key={`${c.subject} ${c.predicate}`}>
              <code className="wrap">{c.subject}</code> <code>{c.predicate}</code>
              <span className="contra-vals">{c.facts.map((f) => <span key={f.fact_id} className="contra-val">= <strong>{f.object_value}</strong> <SourceBadge f={f} /></span>)}</span>
              <button type="button" className="btn sm" onClick={() => onFocus(c.subject)}>Focus</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

// --- the inspector's blast radius and path finder ---------------------------------------------------------------------

export function BlastAndPath({ entity, facts, ontology, pathTo, setPathTo, path }: {
  entity: string; facts: Fact[]; ontology: Ontology; pathTo: string; setPathTo: (v: string) => void; path: PathAnswer | null
}) {
  const impacted: Impacted[] = useMemo(() => blastRadius(facts, entity, 4, ontology), [facts, entity, ontology])
  const targets = useMemo(() => entitiesOf(facts, ontology).filter((e) => e !== entity), [facts, ontology, entity])
  return (
    <div className="kg-insp">
      <h4><Zap size={14} aria-hidden="true" /> Blast radius <span className="muted">({impacted.length} impacted downstream)</span></h4>
      {impacted.length ? (
        <ul className="kg-pills" aria-label="Impacted downstream">
          {impacted.map((i) => <li key={i.entity} className="kg-pill" title={`${i.entity} ${i.via.predicate} ${i.via.object} (hop ${i.hops})`}><span className="kg-hop">{i.hops}</span>{i.entity}</li>)}
        </ul>
      ) : <p className="muted small">Nothing depends on it in the facts shown.</p>}
      <h4><Route size={14} aria-hidden="true" /> Find path to…</h4>
      <select className="kg-select" value={pathTo} aria-label="Find the shortest path to" onChange={(e) => setPathTo(e.target.value)}>
        <option value="">Pick an entity…</option>
        {targets.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
      {pathTo && path && (path.found ? (
        <ol className="kg-path small" aria-label={`Shortest path, ${path.hops} hops`}>
          {path.path.map((s, i) => (
            <li key={i}><code>{s.from}</code> <span className="muted">{s.direction === 'forward' ? '→' : '←'}</span> <code>{s.fact.predicate}</code> <span className="muted">{s.direction === 'forward' ? '→' : '←'}</span> <code>{s.to}</code> <SourceBadge f={s.fact} /></li>
          ))}
        </ol>
      ) : <p className="muted small">No path within 6 hops of active facts.</p>)}
    </div>
  )
}

// --- the Assert Fact drawer -------------------------------------------------------------------------------------------------

interface Draft { kind: string; slug: string; predicate: string; object: string; trust_grade: string; evidence_kind: string; evidence_ref: string; evidence_text: string; supersedes: string }

export function AssertFact({ ontology, facts, initialOpen = false }: { ontology: Ontology; facts: Fact[]; initialOpen?: boolean }) {
  const router = useRouter()
  const [open, setOpen] = useState(initialOpen)
  const first = ontology.entity_kinds[0]?.kind ?? 'svc'
  const blank: Draft = { kind: first, slug: '', predicate: 'status', object: '', trust_grade: 'sourced', evidence_kind: 'operator_assertion', evidence_ref: '', evidence_text: '', supersedes: '' }
  const [d, setD] = useState<Draft>(blank)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ kind: 'error' | 'ok'; text: string; errors?: string[] } | null>(null)
  const subject = `${d.kind}:${d.slug}`
  const pred = ontology.predicates.find((p) => p.predicate === d.predicate)
  const allowed = evidenceFor(d.trust_grade, ontology)
  const replaceable = facts.filter((f) => f.source === 'runtime' && f.superseded_at === null && f.subject_id === subject && f.predicate === d.predicate)
  const credential = [d.slug, d.object, d.evidence_ref].some((v) => CREDENTIAL_RE.test(v))
  const ready = ENTITY_KEY_RE.test(subject) && d.object.trim() && d.evidence_ref.trim() && d.evidence_text.trim() && allowed.includes(d.evidence_kind) && !credential
  const set = (k: keyof Draft, v: string) => setD((x) => ({ ...x, [k]: v, ...(k === 'trust_grade' && !evidenceFor(v, ontology).includes(x.evidence_kind) ? { evidence_kind: evidenceFor(v, ontology)[0] ?? '' } : {}) }))
  async function submit() {
    setBusy(true); setNote(null)
    const r = await send<{ fact: { fact_id: string } }>('POST', '/api/v1/workbench/facts', {
      subject, predicate: d.predicate, object: d.object, trust_grade: d.trust_grade, evidence_kind: d.evidence_kind,
      evidence_ref: d.evidence_ref, evidence_text: d.evidence_text, ...(d.supersedes ? { supersedes_fact_id: d.supersedes } : {}),
    })
    setBusy(false)
    if (r.ok) { setNote({ kind: 'ok', text: `Asserted ${r.result.fact.fact_id}.` }); setD(blank); router.refresh(); return }
    setNote({ kind: 'error', text: sentence(r.error) })
  }
  return (
    <>
      <button type="button" className="btn primary sm" onClick={() => { setOpen(true); setNote(null) }}><Plus size={14} aria-hidden="true" />Assert Fact</button>
      {open && (
        <>
          <div className="wb-scrim" onClick={() => setOpen(false)} />
          <aside className="wb-slide kg-drawer" role="dialog" aria-modal="true" aria-labelledby="kg-assert-title">
            <header className="wb-sh">
              <div><h2 id="kg-assert-title">Assert a fact</h2><small className="muted">Checked against ontology v{ontology.version}, appended to loop.runtime_facts, never changed after.</small></div>
              <button type="button" className="tool" aria-label="Close" onClick={() => setOpen(false)}><X size={16} aria-hidden="true" /></button>
            </header>
            <div className="wb-sb">
              <div className="kg-row">
                <label className="wb-fld kg-kind"><span>Kind</span><select value={d.kind} onChange={(e) => set('kind', e.target.value)}>{ontology.entity_kinds.map((k) => <option key={k.kind} value={k.kind}>{k.kind}:</option>)}</select></label>
                <label className="wb-fld"><span>Subject slug</span><input value={d.slug} placeholder={ontology.entity_kinds.find((k) => k.kind === d.kind)?.examples[0]?.split(':')[1] ?? 'name'} maxLength={128} onChange={(e) => set('slug', e.target.value.trim())} /></label>
              </div>
              <p className="wb-hint">Subject <code>{subject || '…'}</code>{d.slug && !ENTITY_KEY_RE.test(subject) ? ' is not a valid entity key' : ''}</p>
              <label className="wb-fld"><span>Predicate</span><select value={d.predicate} onChange={(e) => set('predicate', e.target.value)}>
                {ontology.predicates.map((p) => <option key={p.predicate} value={p.predicate}>{p.predicate}{p.single_valued ? ' (single-valued)' : ''}</option>)}
              </select></label>
              {pred && <p className="wb-hint">{pred.description}. Object: {[pred.range.entity_kinds === '*' ? 'any entity key' : pred.range.entity_kinds.length ? `an entity key (${pred.range.entity_kinds.join(', ')})` : '', pred.range.scalar ? 'a value' : ''].filter(Boolean).join(' or ')}.</p>}
              <label className="wb-fld"><span>Object</span><input value={d.object} maxLength={OBJECT_MAX} placeholder={pred?.range.scalar ? 'ready' : 'host:c1-node'} onChange={(e) => set('object', e.target.value)} /></label>
              <div className="kg-row">
                <label className="wb-fld"><span>Trust grade</span><select value={d.trust_grade} onChange={(e) => set('trust_grade', e.target.value)}>{ontology.trust_grades.map((g) => <option key={g.grade} value={g.grade}>{g.grade}</option>)}</select></label>
                <label className="wb-fld"><span>Evidence kind</span><select value={d.evidence_kind} onChange={(e) => set('evidence_kind', e.target.value)}>{allowed.map((k) => <option key={k} value={k}>{k}</option>)}</select></label>
              </div>
              <label className="wb-fld"><span>Evidence reference</span><input value={d.evidence_ref} maxLength={EVIDENCE_REF_MAX} placeholder="probe:kubectl get nodes" onChange={(e) => set('evidence_ref', e.target.value)} /></label>
              <label className="wb-fld"><span>Evidence (hashed with sha256; the text is not kept)</span><textarea rows={3} value={d.evidence_text} maxLength={16000} onChange={(e) => set('evidence_text', e.target.value)} /></label>
              <label className="wb-fld"><span>Supersedes</span><select value={d.supersedes} onChange={(e) => set('supersedes', e.target.value)}>
                <option value="">Nothing: a new fact</option>
                {replaceable.map((f) => <option key={f.fact_id} value={f.fact_id}>{f.fact_id}: {f.predicate} = {f.object_value}</option>)}
              </select></label>
              {credential && <p className="wb-note error">That text looks like a credential; name where it is kept instead.</p>}
              {note && <p className={`wb-note ${note.kind}`}>{note.text}</p>}
              <div className="wb-sf">
                <span className="wb-hint">Written as you, through loop-engine.</span>
                <button type="button" className="btn sm" onClick={() => setOpen(false)}>Cancel</button>
                <button type="button" className="btn primary sm" disabled={!ready || busy} onClick={submit}>{busy ? 'Asserting…' : 'Assert'}</button>
              </div>
            </div>
          </aside>
        </>
      )}
    </>
  )
}
