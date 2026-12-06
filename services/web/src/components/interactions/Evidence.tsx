// Spec 0054: the fact graph's evidence, read at a glance.
//   EvidenceWaffle (1440) one square per fact, filled by how well it is backed: solid measured_live, half sourced,
//                         dashed inferred, tinted not_tested; a superseded fact faded, a fact an agent touched ringed.
//   ProofTrailPanel (1439) one fact's chain source -> evidence -> fact -> verification, lit step by step, ending
//                         certified, rejected or waiting.
// Both draw only the facts and events passed in. No hook.
import type { Fact } from '@/lib/hub'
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

export function ProofTrailPanel({ fact, events = [], still = false }: { fact: Fact | null; events?: readonly HubActivityEvent[]; still?: boolean }) {
  if (!fact) return <IdleNote>Pick a fact to see its proof trail: source, evidence, the fact, and who verified it.</IdleNote>
  const { steps, verdict } = proofTrailSteps(fact, events)
  return (
    <section className="xr-card xr-proof" aria-label={`Proof trail of ${fact.fact_id}`} data-proof-verdict={verdict}>
      <div className="xr-head"><h3>Proof trail <code className="muted small">{fact.fact_id}</code></h3><span className={`xr-verb ${verdict === 'certified' ? 'xr-v-verifying' : verdict === 'rejected' ? 'xr-v-contradicting' : 'xr-v-standing-by'}`}>{verdict === 'certified' ? '✓ certified' : verdict === 'rejected' ? '✗ rejected' : 'unverified'}</span></div>
      <ol className={`xr-trail${still ? '' : ' play'}`}>
        {steps.map((s, i) => (
          <li key={s.key} className={s.state} style={{ ['--i' as string]: i }} data-step={s.key}>
            <span className="xr-step-dot" aria-hidden="true">{s.state === 'ok' ? '✓' : s.state === 'bad' ? '✗' : i + 1}</span>
            <span><strong>{s.label}</strong> <span className="xr-mono">{s.value}</span>{s.detail && <small>{s.detail}</small>}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}
