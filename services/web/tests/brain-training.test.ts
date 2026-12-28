// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrainTrainingStudio } from '@/components/BrainTrainingStudio'
import { modules } from '@/lib/brain-training-curriculum'
import {
  createInitialProgress, getDueCards, loadProgress, recordCardOutcome, recordModuleStep,
  resetProgress, saveProgress, summarizeTrackProgress,
} from '@/lib/brain-training-srs'

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const now = new Date('2026-12-28T16:00:00Z')
const cards = modules.flatMap(m => m.reviewCards)

it('has five distinct diagrams, stable identifiers and engineering vocabulary', () => {
  expect(modules).toHaveLength(5)
  expect(new Set(modules.map(m => m.diagramId)).size).toBe(5)
  const ids = [...modules, ...cards].map(m => m.id)
  expect(new Set(ids).size).toBe(ids.length)
  for (const id of ids) expect(id).toMatch(/^[a-z]+(-[a-z]+)*$/)
  for (const m of modules) {
    expect(m.takeIt).toHaveLength(2)
    expect([3,4,5]).toContain(m.estimatedMinutes)
    expect([2,3]).toContain(m.reviewCards.length)
    for (const q of [m.makeIt, ...m.takeIt]) {
      expect(q.choices[q.correct]).toBeTruthy()
      expect(q.why).toBeTruthy()
    }
    for (const c of m.reviewCards) expect(c.prompt && c.answer && c.anchorDiagramNote).toBeTruthy()
  }
  const excluded = ['mine'+'craft','red'+'stone','mo'+'ds','blo'+'cks','qu'+'ests','x'+'p','speed'+'run','level'+' up']
  expect(JSON.stringify(modules)).not.toMatch(new RegExp('\\b(' + excluded.join('|') + ')\\b','i'))
})

it('starts empty, schedules exact boundaries, caps promotion and resets on a miss', () => {
  let state = createInitialProgress()
  expect(summarizeTrackProgress(modules,state,now)).toEqual({ completed:0,total:15,percent:0,due:10 })
  const id = cards[0].id
  let time = now
  for (const days of [1,3,7,14,30,30]) {
    state = recordCardOutcome(state,id,true,time)
    time = new Date(time.getTime() + days * 86400000)
    expect(state.cards[id].nextReviewAt).toBe(time.toISOString())
    expect(getDueCards(cards,state,new Date(+time-1))).toHaveLength(9)
    expect(getDueCards(cards,state,time)).toHaveLength(10)
  }
  expect(state.cards[id].box).toBe(5)
  state = recordCardOutcome(state,id,false,time)
  expect(state.cards[id]).toMatchObject({ box:1,correctCount:6,missCount:1,lastReviewedAt:time.toISOString(),
    nextReviewAt:new Date(+time+86400000).toISOString() })
  state = recordModuleStep(state,modules[0].id,'make',time)
  expect(saveProgress(state)).toBe(true)
  expect(loadProgress()).toEqual(state)
  localStorage.setItem('hub_brain_training_v1',JSON.stringify({ ...state,cards:{ [id]:{ ...state.cards[id],box:6 } } }))
  expect(loadProgress()).toEqual(createInitialProgress())
  expect(resetProgress()).toBe(true)
})

it('opens a topic, keeps answers across modules and grades through both review views', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const el = document.createElement('div')
  const root = createRoot(el)
  function press(label: string) {
    const button = Array.from(el.querySelectorAll('button')).find(b => b.textContent?.includes(label))
    expect(button,label).toBeDefined()
    act(() => button!.click())
  }
  try {
    act(() => root.render(createElement(BrainTrainingStudio,{topic:'diamond'})))
    expect(el.querySelector('h2')?.textContent).toContain('Diamond')
    expect(el.querySelector('path[stroke-dasharray]')).toBeTruthy()
    act(() => { el.querySelectorAll('svg g')[1].dispatchEvent(new MouseEvent('click', { bubbles:true })) })
    expect(el.textContent).toContain('Worker A checks')
    press('Audit → Profile')
    expect(el.querySelector('path[stroke-dasharray]')).toBeNull()
    press('2. Take-It')
    press('Restore the dependency')
    press('Two Halves')
    press('Task Graphs')
    press('2. Take-It')
    expect(el.textContent).toContain('The fixture creates')
    expect(summarizeTrackProgress(modules,loadProgress(),now).completed).toBe(1)
    press('A fresh verifier')
    expect(summarizeTrackProgress(modules,loadProgress(),now).completed).toBe(2)
    press('3. Review')
    press('Show answer')
    press('Knew it')
    expect(el.textContent).toContain('Due now · 9')
    expect(loadProgress().cards['task-cut'].correctCount).toBe(1)
    press('Review Queue')
    press('Show answer')
    press('Missed it')
    expect(el.textContent).toContain('Due now · 8')
  } finally {
    act(() => root.unmount())
    resetProgress()
  }
})
