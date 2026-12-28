import type { Lesson } from './brain-training-curriculum'

export type Phase = 'make' | 'take' | 'review'
type Box = 1 | 2 | 3 | 4 | 5
type Card = { box: Box; nextReviewAt: string; correctCount: number; missCount: number; lastReviewedAt: string }
export interface Progress {
  version: 1
  cards: Record<string, Card>
  steps: Record<string, Partial<Record<Phase, string>>>
  answers: Record<string, number>
}
const days = [1, 3, 7, 14, 30]
const key = 'hub_brain_training_v1'
export function createInitialProgress(): Progress {
  return { version: 1, cards: {}, steps: {}, answers: {} }
}

export function recordCardOutcome(state: Progress, cardId: string, knewIt: boolean, now: Date): Progress {
  const old = state.cards[cardId]
  const box = (knewIt ? Math.min(5, (old?.box ?? 0) + 1) : 1) as Box
  const card = {
    box, lastReviewedAt: now.toISOString(),
    nextReviewAt: new Date(now.getTime() + days[box - 1] * 86400000).toISOString(),
    correctCount: (old?.correctCount ?? 0) + Number(knewIt),
    missCount: (old?.missCount ?? 0) + Number(!knewIt),
  }
  return { ...state, cards: { ...state.cards, [cardId]: card } }
}

export function recordModuleStep(state: Progress, moduleId: string, phase: Phase, now: Date): Progress {
  const steps = { ...state.steps[moduleId], [phase]: now.toISOString() }
  return { ...state, steps: { ...state.steps, [moduleId]: steps } }
}

export function getDueCards<T extends { id: string }>(cards: T[], state: Progress, now: Date) {
  return cards.filter(({ id }) => !state.cards[id] || Date.parse(state.cards[id].nextReviewAt) <= now.getTime())
}

export function summarizeTrackProgress(modules: Lesson[], state: Progress, now: Date) {
  const completed = modules.reduce((n, m) => n + Object.keys(state.steps[m.id] ?? {}).length, 0)
  const total = modules.length * 3
  const due = getDueCards(modules.flatMap(m => m.reviewCards), state, now)
  return { completed, total, percent: total ? Math.round(100 * completed / total) : 0, due: due.length }
}

function dictionary(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function iso(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
}
function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}
function valid(data: unknown): data is Progress {
  return dictionary(data) && data.version === 1 && dictionary(data.cards) && dictionary(data.steps) &&
    dictionary(data.answers) && Object.values(data.answers).every(v => count(v) && v <= 2) &&
    Object.values(data.steps).every(s => dictionary(s) && Object.entries(s).every(([k,v]) =>
      ['make','take','review'].includes(k) && iso(v))) &&
    Object.values(data.cards).every(c => dictionary(c) && count(c.box) && c.box >= 1 && c.box <= 5 &&
      count(c.correctCount) && count(c.missCount) && iso(c.lastReviewedAt) && iso(c.nextReviewAt))
}
export function loadProgress(): Progress {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (valid(data)) return data
  } catch { /* Storage may be unavailable. */ }
  return createInitialProgress()
}
export function saveProgress(state: Progress) {
  try {
    if (!valid(state)) return false
    localStorage.setItem(key, JSON.stringify(state))
    return true
  } catch { return false }
}
export function resetProgress() {
  try { localStorage.removeItem(key); return true } catch { return false }
}
