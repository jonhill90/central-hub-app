// Spec 0053: /agents' roster while loop-engine's workbench holds no agent: the planner, reviewer and builder the starter
// graphs name, drawn as ghost blueprint cards (a dashed outline, a role pictogram, the role badge and capability chips),
// each marked "Starter blueprint · not yet activated". Honest: nothing here is a live agent and nothing is written; the
// action is New Agent (an admin's) or loop-engine's explicit seed command. No hook.
import Link from 'next/link'
import type { ReactNode } from 'react'
import { SEED_COMMAND, STARTER_BLUEPRINTS, STARTER_STATUS } from '@/lib/starter-blueprints'
import { RolePictogram } from './RolePictogram'

export function StarterBlueprints({ why, action }: { why: ReactNode; action?: ReactNode }) {
  return (
    <section className="sb" aria-labelledby="sb-title" data-starter-blueprints={STARTER_BLUEPRINTS.length}>
      <div className="sb-head">
        <div>
          <h2 id="sb-title">Starter agents</h2>
          <p className="muted sb-why">{why}</p>
        </div>
        {action}
      </div>
      <ul className="sb-grid">
        {STARTER_BLUEPRINTS.map((b) => (
          <li key={b.id} className="sb-card" data-blueprint={b.id}>
            <div className="sb-top">
              <RolePictogram role={b.role} size={56} />
              <div className="sb-name">
                <strong>{b.name}</strong>
                <small className="muted">{b.handle}</small>
                <span className={`pill sb-role r-${b.role}`}>{b.role}</span>
              </div>
            </div>
            <p className="sb-sum">{b.summary}</p>
            <ul className="cap-chips" aria-label={`${b.name}'s capabilities`}>
              {b.skills.map((s) => <li key={`s-${s}`} className="chip">{s}</li>)}
              {b.tools.map((t) => <li key={`t-${t}`} className="chip tool">{t}</li>)}
            </ul>
            <small className="muted sb-graphs">Runs in {b.graphs.map((g, i) => <span key={g}>{i ? ', ' : ''}<Link href={`/runs?view=graph&graph=${encodeURIComponent(`${g}.json`)}`}>{g}</Link></span>)}</small>
            <span className="sb-status">{STARTER_STATUS}</span>
          </li>
        ))}
      </ul>
      <p className="muted small sb-foot">An admin activates them with New Agent, or all three at once, as drafts with no model and no key, with <code>{SEED_COMMAND}</code> (safe to run again).</p>
    </section>
  )
}
