import { describe, expect, it } from 'vitest'
import { decide, fired, ready, DAY_FIRES, type State, type Task } from '../src/lib/loop'

const T = (label: string, o: Partial<Task> = {}): Task => ({ label, state: 'ready', pickup: 'p', doneWhen: true, jonAction: false, waitsOn: [], planOrder: null, doingSince: '', ...o })
const t0 = new Date('2026-11-29T12:00:00Z')
const at = (m: number) => new Date(t0.getTime() + m * 60000)
const empty: State = { rings: {}, fires: {} }

describe('the pickup loop', () => {
  it('ready follows the board rule: done-when, no owner action, waits-on done, plan-order first', () => {
    const tasks = [T('TASK-2', { planOrder: 2 }), T('TASK-1', { planOrder: 1, waitsOn: ['TASK-9'] }), T('TASK-3', { jonAction: true }), T('TASK-4', { doneWhen: false }), T('TASK-9', { state: 'done' }), T('TASK-5', { pickup: 'q' })]
    expect(ready(tasks, 'p').map((t) => t.label)).toEqual(['TASK-1', 'TASK-2'])
  })
  it('wakes the project for its first ready task, once, and waits for its gap', () => {
    const tasks = [T('TASK-1')]
    const a = decide(tasks, ['p'], empty, t0)
    expect(a.wakes).toEqual([{ project: 'p', step: 'claim', label: 'TASK-1', restart: false }])
    const s1 = fired(a.state, a.wakes[0], t0)
    expect(decide(tasks, ['p'], s1, at(29)).wakes).toEqual([])
    expect(decide(tasks, ['p'], s1, at(30)).wakes.length).toBe(1)
  })
  it('a doing task is woken for its work step; nothing ready or doing wakes nothing and answers the ring', () => {
    const d = decide([T('TASK-1', { state: 'doing' })], ['p'], empty, t0)
    expect(d.wakes[0]).toMatchObject({ step: 'work', label: 'TASK-1' })
    const s = fired(d.state, d.wakes[0], t0)
    const none = decide([T('TASK-1', { state: 'done' })], ['p'], s, at(5))
    expect(none.wakes).toEqual([])
    expect(none.state.rings.p).toBeUndefined()
  })
  it('after 3 unanswered wakes it reports once, stays quiet for 60 minutes, then restarts with fresh tries', () => {
    const tasks = [T('TASK-1')]
    let s = empty
    let clock = 0
    for (const gap of [0, 30, 60]) { clock += gap; const d = decide(tasks, ['p'], s, at(clock)); expect(d.wakes.length).toBe(1); s = fired(d.state, d.wakes[0], at(clock)) }
    expect(decide(tasks, ['p'], s, at(clock + 119)).wakes).toEqual([])
    const rep = decide(tasks, ['p'], s, at(clock + 120))
    expect(rep.wakes).toEqual([])
    expect(rep.unanswered).toEqual(['p'])
    s = rep.state
    expect(decide(tasks, ['p'], s, at(clock + 120 + 59)).wakes).toEqual([])
    const r = decide(tasks, ['p'], s, at(clock + 120 + 60))
    expect(r.wakes).toEqual([{ project: 'p', step: 'claim', label: 'TASK-1', restart: true }])
    s = fired(r.state, r.wakes[0], at(clock + 180))
    expect(s.rings.p.fires.length).toBe(1)
    expect(s.rings.p.shown).toBeNull()
  })
  it('never wakes a project more than DAY_FIRES times in 24 hours, however long nothing answers', () => {
    const tasks = [T('TASK-1')]
    let s = empty
    let count = 0
    for (let m = 0; m < 24 * 60; m += 2) {
      const d = decide(tasks, ['p'], s, at(m))
      s = d.state
      for (const w of d.wakes) { s = fired(s, w, at(m)); count++ }
    }
    expect(count).toBe(DAY_FIRES)
  })
})
