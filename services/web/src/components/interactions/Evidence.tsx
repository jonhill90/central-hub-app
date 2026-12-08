// Spec 0054: the fact graph's evidence, read at a glance.
//   EvidenceWaffle (1440) one square per fact, filled by how well it is backed: solid measured_live, half sourced,
//                         dashed inferred, tinted not_tested; a superseded fact faded, a fact an agent touched ringed.
//   ProofTrailPanel (1439) one fact's chain source -> evidence -> fact -> verification, lit step by step, ending
//                         certified, rejected or waiting. Spec 0073 (XR-H02): with the fixed legend and the
//                         checker's refusal caption.
// Spec 0074 (XR-H02): the legend counts each state over the facts drawn (`counts`), the "returned unasked" marker sits
// before the step's value so no ellipsis cuts it, and a phone's tile gets its own one-line cue (the refusal or the
// unasked marker) under the step dots.
// Both draw only the facts and events passed in. No hook.
import type { Fact } from '@/lib/hub'
import type { TrailCounts } from '@/lib/facts-beats'
import { GRADE_ORDER, evidenceWaffle, proofTrailSteps, type HubActivityEvent } from '@/lib/hub-activity-stream'
import { IdleNote } from './parts'

const GRADE_TEXT = { measured_live: 'measured live (solid)', sourced: 'sourced (half)', inferred: 'inferred (dashed)', not_tested: 'not tested (tint)' } as const

export function EvidenceWaffle({ facts, events = [], cols = 40, max = 1000, still = false, onPick }: {
  facts: readonly Fact[]; events?: readonly HubActivityEvent[]; cols?: number; max?: number; still?: boolean
  /** When given, each cell is a button that picks its fact. */
  onPick?: (factId: string) => void
}) {
  const w = evidenceWaffle(facts, events, max)
  if (!w.total) return <IdleNote>No fact to grade yet: each fact becomes one square here, filled by how well its evidence backs it.</IdleNote>
  const touched = w.cells.filter((c) => c.touched).length
  return (
    <section className="xr-evidence" aria-label="Evidence-grade waffle" data-waffle-total={w.total}>
      <div className={`xr-waffle${still ? '' : ' fill'}`} style={{ ['--xr-cols' as string]: Math.min(cols, Math.max(10, w.shown)) }} role="list" aria-label={GRADE_ORDER.map((g) => `${g} ${w.counts[g]}`).join(', ')}>
        {w.cells.map((c, i) => onPick
          ? <button key={c.id} type="button" role="listitem" className={`xr-cell g-${c.grade}${c.superseded ? ' old' : ''}${c.touched ? ' touched' : ''}`} style={{ ['--i' as string]: Math.min(i, 250) }} title={c.title} aria-label={c.title} onClick={() => onPick(c.id)} />
          : <span key={c.id} role="listitem" className={`xr-cell g-${c.grade}${c.superseded ? ' old' : ''}${c.touched ? ' touched' : ''}`} style={{ ['--i' as string]: Math.min(i, 250) }} title={c.title} />)}
      </div>
      <ul className="xr-waffle-legend">
        {GRADE_ORDER.map((g) => <li key={g}><span className={`xr-cell g-${g}`} aria-hidden="true" />{GRADE_TEXT[g]} <strong>{w.counts[g].toLocaleString('en-US')}</strong></li>)}
        <li><span className="xr-cell touched" aria-hidden="true" />touched by an agent <strong>{touched}</strong></li>
        {w.shown < w.total && <li>{w.shown.toLocaleString('en-US')} of {w.total.toLocaleString('en-US')} drawn</li>}
      </ul>
    </section>
  )
}

/** Spec 0073 (XR-H02): the beat sheet's fixed legend, every state a trail can end in; the one this trail is in is on. */
export const TRAIL_LEGEND = [
  { id: 'asserted', text: 'asserted', of: null },
  { id: 'certified', text: 'certified', of: 'certified' },
  { id: 'rejected', text: 'rejected', of: 'rejected' },
  { id: 'unasked', text: 'unasked', of: 'unverified' },
] as const

/** Spec 0073 (XR-H02): `compact` (the /facts dock) keeps each step to one line, its detail in the row's title. Every trail
 *  draws the fixed legend; a rejected one says the checker refused its line, and an unverified one marks its last step
 *  "returned unasked": no checker was asked of it yet. */
export function ProofTrailPanel({ fact, events = [], still = false, compact = false, counts = null }: { fact: Fact | null; events?: readonly HubActivityEvent[]; still?: boolean; compact?: boolean
  /** Spec 0074 (XR-H02): each legend state's count over the facts drawn; null draws the legend without counts. */
  counts?: TrailCounts | null }) {
  if (!fact) return <IdleNote>Pick a fact to see its proof trail: source, evidence, the fact, and who verified it.</IdleNote>
  const { steps, verdict } = proofTrailSteps(fact, events)
  const refused = verdict === 'rejected' ? steps.find((s) => s.key === 'fact')?.value ?? null : null
  return (
    <section className={`xr-card xr-proof${compact ? ' compact' : ''}`} aria-label={`Proof trail of ${fact.fact_id}`} data-proof-verdict={verdict} data-proof-rows={steps.length}>
      <div className="xr-head"><h3>Proof trail <code className="muted small">{fact.fact_id}</code></h3><span className={`xr-verb ${verdict === 'certified' ? 'xr-v-verifying' : verdict === 'rejected' ? 'xr-v-contradicting' : 'xr-v-standing-by'}`}>{verdict === 'certified' ? '✓ certified' : verdict === 'rejected' ? '✗ rejected' : 'unverified'}</span></div>
      <ol className={`xr-trail${still ? '' : ' play'}`}>
        {steps.map((s, i) => (
          <li key={s.key} className={s.state} style={{ ['--i' as string]: i }} data-step={s.key} title={compact && s.detail ? `${s.label}: ${s.value} · ${s.detail}` : undefined}>
            <span className="xr-step-dot" aria-hidden="true">{s.state === 'ok' ? '✓' : s.state === 'bad' ? '✗' : i + 1}</span>
            <span><strong>{s.label}</strong> {s.key === 'verification' && verdict === 'unverified' && <><span className="xr-unasked" data-unasked="true"> returned unasked</span> </>}<span className="xr-mono">{s.value}</span>{s.detail && !compact && <small>{s.detail}</small>}</span>
          </li>
        ))}
      </ol>
      {refused && <p className="xr-refused" data-testid="proof-refused">The checker refuses the line: <span className="xr-mono">{refused}</span></p>}
      {compact && verdict === 'unverified' && <p className="xr-unasked-cue" data-unasked="true">returned unasked</p>}
      <ul className="xr-trail-legend" aria-label="Proof trail states" data-proof-legend={TRAIL_LEGEND.length} data-proof-legend-counts={counts ? 'true' : undefined}>
        {TRAIL_LEGEND.map((l) => <li key={l.id} className={`tl-${l.id}${l.of === null || l.of === verdict ? ' on' : ''}`}><i aria-hidden="true" />{l.text}{counts && <b data-legend-count={counts[l.id]}>{counts[l.id].toLocaleString('en-US')}</b>}</li>)}
      </ul>
    </section>
  )
}
