// SPEC-0135: one prompt answered by a real model with and without the rules, through /api/v1/profile/compare. No hooks
// here: ProfileClient holds the run. The written examples at the foot are labelled as such and ask no model.
import {
  COMPARE_PROMPT_MAX, QUESTIONS, SCENARIOS, TEST_PROMPTS, VERBOSE_REPLIES, calibratedReply, wordDelta,
  type Answers, type CompareResult, type CompareSide, type ScenarioId,
} from '@/lib/calibration'

export type DirectiveSource = 'picks' | 'saved'
export type CompareState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'error'; error: string }
  | { kind: 'done'; result: CompareResult; sent: { prompt: string; directives: string[] } }

export interface TestDriveProps {
  answers: Answers
  prompt: string
  source: DirectiveSource
  picks: string[]
  savedRules: number
  state: CompareState
  scenario: ScenarioId
  onPrompt: (p: string) => void
  onSource: (s: DirectiveSource) => void
  onRun: () => void
  onScenario: (id: ScenarioId) => void
}

const WORD = { PASS: 'Stop-Gate PASS', REJECT: 'Stop-Gate REJECT', UNCHECKED: 'Stop-Gate not checked' } as const

function Side({ title, side, note, testId }: { title: string; side: CompareSide; note?: string; testId: string }) {
  const gate = side.stop_gate
  return (
    <div className="td-side" data-testid={testId}>
      <h3>{title}</h3>
      <p className="td-meta">
        <span className={`td-gate ${gate.verdict.toLowerCase()}`}>{WORD[gate.verdict]}</span>
        <span>{side.words} words{note ? ` (${note})` : ''}</span>
        <span>{side.latency_ms} ms</span>
      </p>
      <pre className="op-code td-reply" tabIndex={0}>{side.text}</pre>
      {gate.violations.length > 0 && (
        <ul className="td-violations">
          {gate.violations.map((v) => <li key={`${v.id}-${v.match}`}><mark>{v.match}</mark> {v.directive}</li>)}
        </ul>
      )}
      <p className="muted small">
        {gate.verdict === 'UNCHECKED' ? 'No built-in gate ran, so this is not a pass.' : `${gate.checked} ${gate.checked === 1 ? 'gate' : 'gates'} run.`}
        {gate.unchecked.length > 0 && ` ${gate.unchecked.length} custom ${gate.unchecked.length === 1 ? 'rule was' : 'rules were'} not run.`}
      </p>
    </div>
  )
}

export function TestDriveView({ answers, prompt, source, picks, savedRules, state, scenario, onPrompt, onSource, onRun, onScenario }: TestDriveProps) {
  const directives = source === 'picks' ? picks : [] // none: the engine compiles the saved profile itself
  const empty = source === 'picks' ? picks.length === 0 : savedRules === 0
  const running = state.kind === 'running'
  const active = SCENARIOS.find((s) => s.id === scenario) ?? SCENARIOS[0]
  const missing = QUESTIONS.filter((q) => (active.uses as readonly string[]).includes(q.id) && (!answers[q.id] || answers[q.id] === 'skip'))
  const stale = state.kind === 'done' && (state.sent.prompt !== prompt.trim() || state.sent.directives.join('\n') !== directives.join('\n'))
  return (
    <section className="card td" aria-labelledby="td-h" data-testid="test-drive">
      <h2 id="td-h">Live compare: the same prompt, with and without your rules</h2>

      <div className="td-controls">
        <div className="op-tabs" role="group" aria-label="Rules to test">
          {([['picks', `Current picks (${picks.length})`], ['saved', `Saved profile (${savedRules})`]] as const).map(([id, label]) => (
            <button key={id} type="button" className={`btn sm${source === id ? ' on' : ''}`} aria-pressed={source === id} onClick={() => onSource(id)}>{label}</button>
          ))}
        </div>
        <p className="muted small">{source === 'picks' ? 'Tests your unsaved picks, plus any hard boundaries already saved.' : 'Tests the rules saved to your profile.'}</p>
        <div className="op-tabs" role="group" aria-label="Test prompts">
          {TEST_PROMPTS.map((p) => (
            <button key={p.id} type="button" className={`btn sm${prompt === p.prompt ? ' on' : ' ghost'}`} aria-pressed={prompt === p.prompt} onClick={() => onPrompt(p.prompt)}>{p.label}</button>
          ))}
        </div>
        <textarea aria-label="Prompt to compare" rows={4} maxLength={COMPARE_PROMPT_MAX} value={prompt} placeholder="Pick a prompt above or type your own" onChange={(e) => onPrompt(e.target.value)} />
        <div className="td-run">
          <button type="button" className="btn primary" data-testid="run-compare" disabled={running || !prompt.trim() || empty} onClick={onRun}>
            {running ? 'Asking the model…' : 'Run Live Compare (Real Model)'}
          </button>
          {empty && <span className="muted small">{source === 'picks' ? 'Make at least one pick first.' : 'No saved rules to test.'}</span>}
        </div>
      </div>

      {state.kind === 'running' && <p className="muted" role="status">Two real replies are being written. This can take a moment.</p>}
      {state.kind === 'error' && (
        <div className="td-error" role="alert" data-testid="compare-error">
          <strong>No comparison. Nothing was generated.</strong>
          <span>{state.error}</span>
        </div>
      )}
      {state.kind === 'done' && (
        <div data-testid="compare-result">
          <p className="td-ask"><span className="muted">Asked</span> {state.result.prompt}</p>
          {stale && <p className="td-stale" role="status">The prompt or rules changed since this run. Run again to update.</p>}
          <div className="td-cols">
            <Side testId="compare-baseline" title="Baseline AI (No Profile)" side={state.result.baseline} />
            <div className="td-mine-col">
              <Side testId="compare-calibrated" title="With Your Calibrated Profile" side={state.result.calibrated} note={wordDelta(state.result.baseline.words, state.result.calibrated.words)} />
              <p className="td-model"><span className="cq-badge">{state.result.provider} · {state.result.model}</span><span className="muted small">agent {state.result.agent_id}</span></p>
              <details className="td-drawer">
                <summary>View exact injected contract ({state.result.injected_rules} rules, {state.result.injected_bytes} bytes)</summary>
                <pre className="op-code">{state.result.injected_slice}</pre>
              </details>
            </div>
          </div>
        </div>
      )}

      <details className="td-offline">
        <summary>Offline static example (no model called)</summary>
        <div className="op-tabs" role="group" aria-label="Example scenario">
          {SCENARIOS.map((s) => <button key={s.id} type="button" className={`btn sm${s.id === active.id ? ' on' : ' ghost'}`} aria-pressed={s.id === active.id} onClick={() => onScenario(s.id)}>{s.label}</button>)}
        </div>
        <p className="td-ask"><span className="muted">You ask</span> {active.ask}</p>
        <div className="td-cols">
          <div>
            <h3>Written verbose example</h3>
            <pre className="op-code" data-testid="test-drive-standard">{VERBOSE_REPLIES[active.id]}</pre>
          </div>
          <div>
            <h3>Written example of your picks</h3>
            <pre className="op-code" data-testid="test-drive-calibrated">{calibratedReply(active.id, answers)}</pre>
          </div>
        </div>
        <p className="muted small">Written by hand to compare styles. No model was asked and none of this is live status.</p>
        {missing.length > 0 && <p className="muted small">Not chosen yet: {missing.map((q) => q.short).join(', ')}.</p>}
      </details>
    </section>
  )
}
