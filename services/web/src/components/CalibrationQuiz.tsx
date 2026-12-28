// SPEC-0131: the calibration quiz tab. No hooks here: ProfileClient holds the picks, so this draws what it is given.
import {
  PRESETS, QUESTIONS, answeredCount, deriveRules,
  type Answers, type Choice, type Option,
} from '@/lib/calibration'

const EXTRA: readonly [Choice, string][] = [['both', 'Both'], ['depends', 'Depends'], ['skip', 'Skip']]
const MARK: Record<Choice, string> = { a: 'A', b: 'B', both: 'A+B', depends: '?', skip: 'skip' }

export interface QuizViewProps {
  answers: Answers
  index: number
  busy: boolean
  status: { kind: 'ok' | 'error'; text: string } | null
  canUndo: boolean
  onIndex: (i: number) => void
  onAnswer: (id: string, c: Choice) => void
  onPreset: (answers: Answers) => void
  onUndo: () => void
  onSave: () => void
}

function card(letter: 'a' | 'b', option: Option, on: boolean, busy: boolean, pick: () => void) {
  return (
    <button type="button" className={`cq-card${on ? ' on' : ''}`} aria-pressed={on} data-testid={`quiz-option-${letter}`} disabled={busy} onClick={pick}>
      <span className="cq-card-title"><b>{letter.toUpperCase()}</b>{option.title}</span>
      <span className="cq-preview">
        {option.lines.map((line, i) => <span key={i}>{line}</span>)}
        {option.actions && <span className="cq-fake">{option.actions.map((a) => <span key={a}>{a}</span>)}</span>}
      </span>
    </button>
  )
}

export function CalibrationQuizView({ answers, index, busy, status, canUndo, onIndex, onAnswer, onPreset, onUndo, onSave }: QuizViewProps) {
  const q = QUESTIONS[index] ?? QUESTIONS[0]
  const picked = answers[q.id]
  const rules = deriveRules(answers)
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
            <span className="cq-gap" />
            <button type="button" className="btn sm" disabled={index === 0} onClick={() => onIndex(index - 1)}>Previous</button>
            <button type="button" className="btn sm" disabled={index === last} onClick={() => onIndex(index + 1)}>Next</button>
          </div>
        </section>

        <section className="card cq-style" aria-labelledby="cq-style-h" data-testid="quiz-style-summary">
          <h2 id="cq-style-h">Your Calibrated Agent Style</h2>
          <div className="cq-save">
            <button type="button" className="btn primary" disabled={busy || rules.length === 0} onClick={onSave}>{busy ? 'Saving…' : 'Save My Calibrated Profile'}</button>
            {status && <p className={`run-control-note ${status.kind}`} role={status.kind === 'error' ? 'alert' : 'status'}>{status.text}</p>}
            <p className="muted small">Picks stay in this browser. Saving adds these as preferences your agents read. They change how things are shown, never what an agent may do.</p>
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
