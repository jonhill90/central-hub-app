// SPEC-0131: the same request answered two ways. Both columns are written examples; no agent or model is called.
import { QUESTIONS, SCENARIOS, VERBOSE_REPLIES, calibratedReply, type Answers, type ScenarioId } from '@/lib/calibration'

export function TestDriveView({ answers, scenario, onScenario }: { answers: Answers; scenario: ScenarioId; onScenario: (id: ScenarioId) => void }) {
  const active = SCENARIOS.find((s) => s.id === scenario) ?? SCENARIOS[0]
  const missing = QUESTIONS.filter((q) => (active.uses as readonly string[]).includes(q.id) && (!answers[q.id] || answers[q.id] === 'skip'))
  return (
    <section className="card td" aria-labelledby="td-h" data-testid="test-drive">
      <h2 id="td-h">Same request, two styles</h2>
      <div className="op-tabs" role="group" aria-label="Scenario">
        {SCENARIOS.map((s) => <button key={s.id} type="button" className={`btn sm${s.id === active.id ? ' on' : ' ghost'}`} aria-pressed={s.id === active.id} onClick={() => onScenario(s.id)}>{s.label}</button>)}
      </div>
      <p className="td-ask"><span className="muted">You ask</span> {active.ask}</p>
      <div className="td-cols">
        <div>
          <h3>Standard Verbose AI</h3>
          <pre className="op-code" data-testid="test-drive-standard">{VERBOSE_REPLIES[active.id]}</pre>
        </div>
        <div>
          <h3>Your Calibrated Profile</h3>
          <pre className="op-code td-mine" data-testid="test-drive-calibrated">{calibratedReply(active.id, answers)}</pre>
        </div>
      </div>
      <p className="muted small">Written examples for comparing styles. No agent was run and none of this is live status.</p>
      {missing.length > 0 && <p className="muted small">Not chosen yet, so a neutral default is shown: {missing.map((q) => q.short).join(', ')}.</p>}
    </section>
  )
}
