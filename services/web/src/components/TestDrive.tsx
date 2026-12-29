// SPEC-0135: one prompt answered by a real model with and without your rules, through /api/v1/profile/compare.
// No fake offline examples and no strawman quiz picks.
import {
  COMPARE_PROMPT_MAX, TEST_PROMPTS, parsePlainRules, wordDelta,
  type CompareResult, type CompareSide,
} from '@/lib/calibration'

export type DirectiveSource = 'saved' | 'draft'
export type CompareState =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'error'; error: string }
  | { kind: 'done'; result: CompareResult; sent: { prompt: string; directives: string[] } }

export interface TestDriveProps {
  prompt: string
  source: DirectiveSource
  draftText: string
  savedRules: number
  state: CompareState
  onPrompt: (p: string) => void
  onSource: (s: DirectiveSource) => void
  onDraftText: (t: string) => void
  onRun: () => void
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

export function TestDriveView({ prompt, source, draftText, savedRules, state, onPrompt, onSource, onDraftText, onRun }: TestDriveProps) {
  const parsedDraft = parsePlainRules(draftText)
  const hasOversizedDraft = source === 'draft' && parsedDraft.tooLong.length > 0
  const directives = source === 'draft' ? parsedDraft.valid : [] // empty: engine compiles the saved profile itself
  const empty = source === 'draft' ? parsedDraft.valid.length === 0 : savedRules === 0
  const running = state.kind === 'running'
  const stale = state.kind === 'done' && (state.sent.prompt !== prompt.trim() || state.sent.directives.join('\n') !== directives.join('\n'))

  return (
    <section className="card td" aria-labelledby="td-h" data-testid="test-drive">
      <h2 id="td-h">Live compare: the same prompt, with and without your rules</h2>

      <div className="td-controls">
        <div className="op-tabs" role="group" aria-label="Rules to test">
          {([['saved', `Saved profile (${savedRules})`], ['draft', `Draft rules (${parsedDraft.valid.length})`]] as const).map(([id, label]) => (
            <button key={id} type="button" className={`btn sm${source === id ? ' on' : ''}`} aria-pressed={source === id} onClick={() => onSource(id)}>{label}</button>
          ))}
        </div>
        <p className="muted small">
          {source === 'saved'
            ? 'Calls a real configured model twice: once raw, once with your saved profile slice.'
            : 'Try plain-English rules before saving them (one rule per line; saved hard boundaries still apply).'}
        </p>

        {source === 'draft' && (
          <>
            <textarea
              aria-label="Draft rules to test"
              rows={3}
              value={draftText}
              placeholder={'- Lead with a compact table\n- Keep answers under 6 lines'}
              onChange={(e) => onDraftText(e.target.value)}
            />
            {hasOversizedDraft && (
              <p className="op-error small" role="alert">
                {parsedDraft.tooLong.length} draft {parsedDraft.tooLong.length === 1 ? 'rule exceeds' : 'rules exceed'} 280 characters. Shorten before running Live Compare.
              </p>
            )}
          </>
        )}

        <div className="op-tabs" role="group" aria-label="Test prompts">
          {TEST_PROMPTS.map((p) => (
            <button key={p.id} type="button" className={`btn sm${prompt === p.prompt ? ' on' : ' ghost'}`} aria-pressed={prompt === p.prompt} onClick={() => onPrompt(p.prompt)}>{p.label}</button>
          ))}
        </div>
        <textarea aria-label="Prompt to compare" rows={4} maxLength={COMPARE_PROMPT_MAX} value={prompt} placeholder="Pick a prompt above or type your own" onChange={(e) => onPrompt(e.target.value)} />
        <div className="td-run">
          <button type="button" className="btn primary" data-testid="run-compare" disabled={running || !prompt.trim() || empty || hasOversizedDraft} onClick={onRun}>
            {running ? 'Asking the model…' : 'Run Live Compare (Real Model)'}
          </button>
          {empty && !hasOversizedDraft && <span className="muted small">{source === 'draft' ? 'Enter at least one draft rule above.' : 'Add at least one rule in Rules & Sync first.'}</span>}
        </div>
      </div>

      {state.kind === 'running' && <p className="muted" role="status">Two real replies are being written. This can take a moment.</p>}
      {state.kind === 'error' && (
        <div className="td-error" role="alert" data-testid="compare-error">
          <strong>Comparison did not complete.</strong>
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
              <Side testId="compare-calibrated" title="With Your Profile" side={state.result.calibrated} note={wordDelta(state.result.baseline.words, state.result.calibrated.words)} />
              <p className="td-model"><span className="cq-badge">{state.result.provider} · {state.result.model}</span><span className="muted small">agent {state.result.agent_id}</span></p>
              <details className="td-drawer">
                <summary>View exact injected contract ({state.result.injected_rules} rules, {state.result.injected_bytes} bytes)</summary>
                <pre className="op-code">{state.result.injected_slice}</pre>
              </details>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
