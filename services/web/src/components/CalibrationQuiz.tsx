// SPEC-0131/0135: the calibration tab. No hooks here: ProfileClient holds the picks, so this draws what it is given.
import {
  PRESETS, QUESTIONS, answeredCount, deriveRules, picksBytes,
  type Answers, type Choice, type Option, type Preview,
} from '@/lib/calibration'

const EXTRA: readonly [Choice, string][] = [['both', 'Both'], ['depends', 'Depends'], ['skip', 'Skip']]
const MARK: Record<Choice, string> = { a: 'A', b: 'B', both: 'A+B', depends: '?', skip: 'skip' }

/** What the engine last answered about the saved profile. */
export interface SavedStats { bytes: number; limit: number; rules: number; hard: number }

export interface QuizViewProps {
  answers: Answers
  index: number
  busy: boolean
  status: { kind: 'ok' | 'error'; text: string } | null
  canUndo: boolean
  saved?: SavedStats | null
  onIndex: (i: number) => void
  onAnswer: (id: string, c: Choice) => void
  onPreset: (answers: Answers) => void
  onUndo: () => void
  onSave: () => void
  onCompare: () => void
}

// Spans only: a preview sits inside the option's button, so it can hold no block or interactive element.
function draw(p: Preview, key: number) {
  if (p.kind === 'flow') {
    return <span key={key} className="cq-flow">{p.steps.map((s, i) => <span key={s}>{i > 0 && <i aria-hidden="true">→</i>}<span className="cq-node">{s}</span></span>)}</span>
  }
  if (p.kind === 'status') {
    return <span key={key} className="cq-rows">{p.rows.map(([tone, tag, what]) => <span key={`${tag}-${what}`} className="cq-row"><span className={`cq-tag ${tone}`}>{tag}</span><span>{what}</span></span>)}</span>
  }
  if (p.kind === 'table') {
    return (
      <span key={key} className="cq-table">
        <span className="cq-tr cq-th">{p.head.map((h) => <span key={h}>{h}</span>)}</span>
        {p.rows.map((r) => <span key={r[0]} className="cq-tr">{r.map((c, i) => <span key={i}>{c}</span>)}</span>)}
        {p.more && <span className="cq-more">{p.more}</span>}
      </span>
    )
  }
  return <span key={key} className="cq-text">{p.lines.map((l) => <span key={l}>{l}</span>)}</span>
}

function card(letter: 'a' | 'b', option: Option, on: boolean, busy: boolean, pick: () => void) {
  return (
    <button type="button" className={`cq-card${on ? ' on' : ''}`} aria-pressed={on} data-testid={`quiz-option-${letter}`} disabled={busy} onClick={pick}>
      <span className="cq-card-title"><b>{letter.toUpperCase()}</b>{option.title}</span>
      <span className="cq-preview">{option.previews.map(draw)}</span>
    </button>
  )
}

export function CalibrationQuizView({ answers, index, busy, status, canUndo, saved, onIndex, onAnswer, onPreset, onUndo, onSave, onCompare }: QuizViewProps) {
  const q = QUESTIONS[index] ?? QUESTIONS[0]
  const picked = answers[q.id]
  const rules = deriveRules(answers)
  const bytes = picksBytes(rules)
  const limit = saved?.limit ?? 2048
  const last = QUESTIONS.length - 1
  const pick = (c: Choice) => () => {
    onAnswer(q.id, c)
    if (c === 'skip' && index < last) onIndex(index + 1)
  }
  return (
    <div className="cq" data-testid="calibration-quiz">
      <div className="cq-presets" role="group" aria-label="Quick presets">
        <span className="muted">Quick presets</span>
        {PRESETS.map((p) => {
          const on = QUESTIONS.every((x) => answers[x.id] === p.answers[x.id])
          return <button key={p.id} type="button" className={`btn sm cq-preset${on ? ' on' : ''}`} aria-pressed={on} disabled={busy} onClick={() => onPreset(p.answers)}>{p.label}</button>
        })}
        {canUndo && <button type="button" className="btn sm ghost" disabled={busy} onClick={onUndo}>Undo preset</button>}
      </div>

      <div className="cq-cols">
        <section className="card cq-question" aria-labelledby="cq-title">
          <p className="muted cq-count" data-testid="quiz-progress">{answeredCount(answers)} of {QUESTIONS.length} answered</p>
          <nav className="cq-pills" aria-label="Jump to question">
            {QUESTIONS.map((x, i) => {
              const c = answers[x.id]
              return (
                <button key={x.id} type="button" className={`cq-pill${i === index ? ' on' : ''}${c && c !== 'skip' ? ' done' : ''}`}
                  aria-current={i === index ? 'step' : undefined} aria-label={`Question ${i + 1}: ${x.short}, ${c ? MARK[c] : 'not answered'}`} title={x.short} onClick={() => onIndex(i)}>
                  {i + 1}{c && <small>{MARK[c]}</small>}
                </button>
              )
            })}
          </nav>
          <h2 id="cq-title">{index + 1}. {q.title}</h2>
          <div className="cq-cards">
            {card('a', q.a, picked === 'a' || picked === 'both', busy, pick('a'))}
            {card('b', q.b, picked === 'b' || picked === 'both', busy, pick('b'))}
          </div>
          <div className="cq-actions">
            {EXTRA.map(([c, label]) => <button key={c} type="button" className={`btn sm cq-extra${picked === c ? ' on' : ''}`} aria-pressed={picked === c} disabled={busy} onClick={pick(c)}>{label}</button>)}
            <span className="cq-nav">
              <button type="button" className="btn sm" disabled={index === 0} onClick={() => onIndex(index - 1)}>Previous</button>
              <button type="button" className="btn sm" disabled={index === last} onClick={() => onIndex(index + 1)}>Next</button>
            </span>
          </div>
        </section>

        <section className="card cq-style" aria-labelledby="cq-style-h" data-testid="quiz-style-summary">
          <h2 id="cq-style-h">Your agent contract</h2>
          <div className="cq-stats" data-testid="contract-stats">
            <p><b>{rules.length}</b> {rules.length === 1 ? 'rule' : 'rules'} from your picks</p>
            <div className="op-bytes">
              <progress aria-label="Size of your picks" max={limit} value={Math.min(bytes, limit)} />
              <span><b>{bytes}</b> / {limit} bytes</span>
            </div>
            {saved && <p className="muted small">Saved profile now: {saved.rules} rules, {saved.bytes} bytes.</p>}
            <p className="cq-legend"><span className="cq-badge">Injected in /chat &amp; Harnesses</span><span className="muted small">Once saved. Harnesses need a sync.</span></p>
            <p className="cq-legend"><span className="cq-badge enforced">Code-Enforced (Stop-Gate)</span><span className="muted small">{saved ? `${saved.hard} saved hard ${saved.hard === 1 ? 'boundary' : 'boundaries'}` : 'Saved hard boundaries'}, set under Rules. No pick is code-enforced.</span></p>
          </div>
          <div className="cq-save">
            <button type="button" className="btn primary" disabled={rules.length === 0} onClick={onCompare}>Run Live Compare →</button>
            <button type="button" className="btn" disabled={busy || rules.length === 0} onClick={onSave}>{busy ? 'Saving…' : 'Save My Calibrated Profile'}</button>
            {status && <p className={`run-control-note ${status.kind}`} role={status.kind === 'error' ? 'alert' : 'status'}>{status.text}</p>}
            <p className="muted small">Compare works before you save. Picks stay in this browser until saved, and never widen what an agent is allowed to do.</p>
          </div>
          {rules.length === 0 ? <p className="muted small">Pick an option or a preset and your rules appear here.</p> : (
            <ul>
              {rules.map((r) => <li key={r.id}><span className="muted">{r.short}</span>{r.directive}</li>)}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
