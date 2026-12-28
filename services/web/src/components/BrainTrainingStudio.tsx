'use client'

import { useEffect, useState } from 'react'
import { modules, matchesTopic, type Decision } from '@/lib/brain-training-curriculum'
import {
  createInitialProgress, getDueCards, loadProgress, recordCardOutcome, recordModuleStep, resetProgress,
  saveProgress, summarizeTrackProgress, type Phase, type Progress,
} from '@/lib/brain-training-srs'
import { BrainTrainingDiagrams } from './BrainTrainingDiagrams'

const phases = [
  ['make', '1. Make-It', 'Visual & Build'],
  ['take', '2. Take-It', 'Quick Drills'],
  ['review', '3. Review', 'Spaced Recall'],
  ['queue', 'Review Queue', 'All modules'],
] as const
const deck = modules.flatMap(lesson => lesson.reviewCards.map(card => ({ ...card, lesson })))

export function BrainTrainingStudio({ topic = '' }: { topic?: string }) {
  const matches = topic.trim() ? modules.filter(m => matchesTopic(m, topic)) : []
  const [active, choose] = useState(matches[0] ?? modules[0])
  const [phase, switchTo] = useState<Phase | 'queue'>('make')
  const [state, setState] = useState<Progress>()
  const [now, setNow] = useState(() => new Date())
  const [revealed, reveal] = useState('')
  const [warning, warn] = useState(false)
  useEffect(() => {
    setState(loadProgress())
    const tick = () => setNow(new Date())
    const timer = setInterval(tick, 15000)
    window.addEventListener('focus', tick)
    return () => { clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [])
  if (!state) return <p>Loading Brain Training…</p>

  const progress = state
  const summary = summarizeTrackProgress(modules, state, now)
  const queue = phase === 'queue'
  const reviewing = queue || phase === 'review'
  const pool = deck.filter(c => queue || c.lesson === active)
  const [card] = getDueCards(pool, state, now)
  const lesson = queue && card ? card.lesson : active
  const { id } = lesson
  const solved = state.answers[id] === lesson.makeIt.correct
  const scheduled = pool.map(c => state.cards[c.id]?.nextReviewAt).filter(Boolean).sort()

  function update(next: Progress, time: Date) {
    setState(next)
    setNow(time)
    warn(!saveProgress(next))
  }

  function question(q: Decision, key: string) {
    const picked = progress.answers[key]
    return <fieldset key={key}>
      <legend>{q.prompt}</legend>
      <div className="bt-row">{q.choices.map((choice, index) =>
        <button key={choice} aria-pressed={picked === index} disabled={picked === q.correct}
          onClick={() => {
            const time = new Date()
            const answers = { ...progress.answers, [key]: index }
            const next = { ...progress, answers }
            const done = phase === 'make' ? index === q.correct :
              lesson.takeIt.every((d,i) => answers[id + i] === d.correct)
            update(done ? recordModuleStep(next, id, phase === 'make' ? 'make' : 'take', time) : next, time)
          }}>{choice}</button>)}</div>
      <div role="status">{picked !== undefined && <p>
        <strong>{picked === q.correct ? 'Correct. ' : 'Try again. '}</strong>{q.why}
      </p>}</div>
    </fieldset>
  }

  function grade(knew: boolean) {
    const time = new Date()
    const next = recordCardOutcome(progress, card.id, knew, time)
    update(lesson.reviewCards.every(c => next.cards[c.id]) ? recordModuleStep(next, id, 'review', time) : next, time)
    reveal('')
  }

  return <div className="bt">
    <header className="wb-page-head">
      <h1>Brain Training</h1>
      <p>Track 1 · Graph Engineering &amp; Multi-Agent Architecture</p>
      <div className="bt-row">
        <strong>{summary.percent}%</strong><progress value={summary.completed} max={summary.total} aria-label="Track completion"/>
        <span>{summary.completed} of {summary.total} phases</span>
        <button onClick={() => { switchTo('queue'); reveal('') }}>Due now · {summary.due}</button>
      </div>
    </header>
    {warning && <p role="alert">Could not update browser storage. Changes may be lost on reload.</p>}
    {topic.trim() && <p>{matches.length} topic matches for “{topic}”</p>}
    <div className="bt-layout">
      <nav aria-label="Modules">{modules.map((m,i) =>
        <button key={m.id} aria-current={m === lesson} onClick={() => {
          choose(m); switchTo('make'); reveal('')
        }}>
          <small>0{i+1} · {m.estimatedMinutes} min · {Object.keys(state.steps[m.id] ?? {}).length}/3
            {matches.includes(m) && <b> · Topic match</b>}</small>
          {m.title}
        </button>)}</nav>
      <section className="hub-card">
        <div className="bt-phases">{phases.map(([key,label,hint]) =>
          <button key={key} aria-pressed={phase === key} onClick={() => {
            choose(lesson); switchTo(key); reveal(''); setNow(new Date())
          }}>{label}<small>{hint}{key !== 'queue' && state.steps[id]?.[key] && ' ✓'}</small></button>)}</div>
        {(!queue || card) && <>
          <h2>{lesson.title}</h2>
          <p>{lesson.tagline} Select a node for detail.</p>
          <BrainTrainingDiagrams key={id} lesson={lesson} solved={solved}/>
        </>}
        {phase === 'make' && question(lesson.makeIt, id)}
        {phase === 'take' && lesson.takeIt.map((q,i) => question(q, id + i))}
        {reviewing && <div aria-live="polite">
          {card ? <>
            <h3>{card.prompt}</h3><p>{card.anchorDiagramNote}</p>
            {revealed === card.id ? <>
              <p>{card.answer}</p>
              <div className="bt-row"><button onClick={() => grade(false)}>Missed it</button>
                <button onClick={() => grade(true)}>Knew it</button></div>
            </> : <button onClick={() => reveal(card.id)}>Show answer</button>}
          </> : <h3>No cards due now</h3>}
          {scheduled.length > 0 && <details open={!card}>
            <summary>Next review · {new Date(scheduled[0]).toLocaleString()}</summary>
            {pool.map(c => state.cards[c.id] && <p key={c.id}>{c.prompt} · Box {state.cards[c.id].box} ·
              {' '}{new Date(state.cards[c.id].nextReviewAt).toLocaleString()}</p>)}
          </details>}
        </div>}
      </section>
    </div>
    <footer className="bt-row">
      {['graphs','loops','facts','notebook'].map(path => <a key={path} href={'/'+path}>{path}</a>)}
      <span>Progress stays in this browser.</span>
      <button onClick={() => {
        if (window.confirm('Clear all Brain Training answers and review dates?')) {
          if (resetProgress()) {
            warn(false)
            setState(createInitialProgress())
            reveal('')
          } else {
            warn(true)
          }
        }
      }}>Reset progress</button>
    </footer>
  </div>
}
