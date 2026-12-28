import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CalibrationQuizView, type QuizViewProps } from '@/components/CalibrationQuiz'
import { TestDriveView } from '@/components/TestDrive'
import { send } from '@/components/OperatorProfilePanel'
import { ProfileClient } from '@/components/ProfileClient'
import {
  PRESETS, QUESTIONS, SCENARIOS, answeredCount, calibratedReply, deriveRules, loadAnswers, parseAnswers, parseProfileTab,
  RULE_IDS_KEY, loadOwnedRules, saveCalibration, saveMessage, settledStatus, storeAnswers, type Answers,
} from '@/lib/calibration'
import type { OperatorProfile, SoftRule } from '@/lib/operator-profile'
import { SIGNED_OFF } from '@/lib/viewer'

// SPEC-0131: the calibration quiz, its derived rules, the written previews and the save through /api/v1/profile/rules.
const FAST = PRESETS[0].answers
const view = (over: Partial<QuizViewProps> = {}): QuizViewProps => ({
  answers: {}, index: 0, busy: false, status: null, canUndo: false,
  onIndex: () => {}, onAnswer: () => {}, onPreset: () => {}, onUndo: () => {}, onSave: () => {}, ...over,
})
const draw = (over: Partial<QuizViewProps> = {}) => renderToStaticMarkup(createElement(CalibrationQuizView, view(over)))

type Props = { children?: ReactNode; onClick?: () => void; 'data-testid'?: string }
/** Every element the hook-free view returns, so a test can press the real buttons without a DOM. */
function elements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement<Props>(node)) return []
  return [node, ...elements(node.props.children)]
}
const text = (node: ReactNode): string => Array.isArray(node) ? node.map(text).join('')
  : isValidElement<Props>(node) ? text(node.props.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : ''
function press(over: Partial<QuizViewProps>, match: (el: ReactElement<Props>) => boolean) {
  const found = elements(CalibrationQuizView(view(over))).find((el) => el.type === 'button' && match(el))
  expect(found).toBeDefined()
  found!.props.onClick!()
}
const named = (label: string) => (el: ReactElement<Props>) => text(el.props.children) === label

const profile = (soft: SoftRule[]): OperatorProfile => ({
  slice: '# Operator profile\n', bytes: 19, limit: 2048, omitted: [], priorities: [], hard: [], soft, gates: [],
})

type Call = { url: string; method?: string; headers: Record<string, string>; body: Record<string, unknown> | null }
function stubApi(soft: SoftRule[], answer: (c: Call) => { status: number; body: unknown } | null = () => null) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const call: Call = { url, method: init.method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null }
    calls.push(call)
    // As the engine does, a save answers with the new rule's id.
    const a = answer(call) ?? { status: 200, body: { ok: true, result: call.method === 'GET' ? profile(soft) : { id: String(calls.length).padStart(32, '0') } } }
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': 'application/json' } })
  })
  return calls
}
function memory(owned: Record<string, string> = {}) {
  const m = new Map<string, string>([[RULE_IDS_KEY, JSON.stringify(owned)]])
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
}
afterEach(() => { vi.unstubAllGlobals() })

describe('the calibration quiz', () => {
  it('has ten questions, each with two previews and a distinct short rule for A, B, Both and Depends', () => {
    expect(QUESTIONS).toHaveLength(10)
    const all = QUESTIONS.flatMap((q) => Object.values(q.rules))
    expect(new Set(all).size).toBe(40)
    for (const rule of all) {
      expect(rule.length, rule).toBeLessThanOrEqual(120)
      expect(rule).toBe(rule.split(/\s+/).join(' '))
    }
    for (let index = 0; index < 10; index++) {
      const html = draw({ index })
      expect(html).toContain('data-testid="quiz-option-a"')
      expect(html).toContain('data-testid="quiz-option-b"')
      for (const label of ['>Both</button>', '>Depends</button>', '>Skip</button>', '>Previous</button>', '>Next</button>']) expect(html).toContain(label)
    }
  })

  it('presses A, B, Both, Depends and Skip through to the picks', () => {
    const onAnswer = vi.fn()
    const onIndex = vi.fn()
    const over = { onAnswer, onIndex, index: 2 }
    press(over, named('Previous'))
    press(over, named('Next'))
    expect(onIndex.mock.calls.splice(0)).toEqual([[1], [3]])
    press(over, named('Both'))
    press(over, named('Depends'))
    press(over, named('Skip'))
    for (const letter of ['a', 'b']) press(over, (el) => el.props['data-testid'] === `quiz-option-${letter}`)
    expect(onAnswer.mock.calls).toEqual([['learning', 'both'], ['learning', 'depends'], ['learning', 'skip'], ['learning', 'a'], ['learning', 'b']])
    expect(onIndex.mock.calls).toEqual([[3]]) // Skip moves on
  })

  it('counts answers, not skips, and shows both cards on for Both', () => {
    expect(answeredCount({ morning: 'a', finish: 'depends', learning: 'skip' })).toBe(2)
    expect(draw({ answers: { morning: 'a', finish: 'b', learning: 'both' } })).toContain('3 of 10 answered')
    expect(draw({ answers: { morning: 'both' } }).match(/class="cq-card on"/g)).toHaveLength(2)
    expect(draw({ answers: { morning: 'b' } }).match(/class="cq-card on"/g)).toHaveLength(1)
  })

  it('fills all ten from one preset press and shows each pick on its jump pill', () => {
    const onPreset = vi.fn()
    press({ onPreset }, named('Fast ADHD Operator (Recommended)'))
    expect(onPreset).toHaveBeenCalledWith(FAST)
    expect(PRESETS.map((p) => p.label)).toEqual(['Fast ADHD Operator (Recommended)', 'Deep Builder', 'Calm Minimal'])
    for (const p of PRESETS) {
      expect(answeredCount(p.answers)).toBe(10)
      const html = draw({ answers: p.answers })
      expect(html).toContain('10 of 10 answered')
      QUESTIONS.forEach((q, i) => expect(html).toContain(`aria-label="Question ${i + 1}: ${q.short}, ${p.answers[q.id].toUpperCase()}"`))
    }
  })

  it('derives the exact rules from the picks, leaving skipped and unanswered out', () => {
    expect(deriveRules({})).toEqual([])
    const rules = deriveRules({ morning: 'a', finish: 'skip', failure: 'both' })
    expect(rules.map((r) => [r.id, r.directive])).toEqual([['morning', QUESTIONS[0].rules.a], ['failure', QUESTIONS[6].rules.both]])
    const html = draw({ answers: { morning: 'a' } })
    expect(html).toContain('Your Calibrated Agent Style')
    expect(html).toContain(QUESTIONS[0].rules.a)
  })

  it('keeps the picks in the browser and drops anything that is not a known pick', () => {
    const m = new Map<string, string>()
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
    expect(storeAnswers(FAST, store)).toBe(true)
    expect(loadAnswers(store)).toEqual(FAST)
    expect(parseAnswers('{"morning":"z","nope":"a","finish":"b"}')).toEqual({ finish: 'b' })
    for (const bad of [null, 'x', '1', 'null']) expect(parseAnswers(bad)).toEqual({})
    expect(storeAnswers(FAST, { getItem: () => null, setItem: () => { throw new Error('quota') } })).toBe(false)
  })
})

describe('the test drive', () => {
  const td = (answers: Answers, scenario: (typeof SCENARIOS)[number]['id']) => renderToStaticMarkup(createElement(TestDriveView, { answers, scenario, onScenario: () => {} }))

  it('compares two labelled columns on three scenarios and says no agent ran', () => {
    for (const s of SCENARIOS) {
      const html = td(FAST, s.id)
      for (const t of ['Standard Verbose AI', 'Your Calibrated Profile', 'No agent was run']) expect(html).toContain(t)
      expect(html).not.toContain('Not chosen yet')
      expect(td({}, s.id)).toContain('Not chosen yet')
    }
  })

  it('changes the calibrated reply with the picks', () => {
    for (const s of SCENARIOS) {
      for (const id of s.uses) {
        const replies = (['a', 'b'] as const).map((c) => calibratedReply(s.id, { ...FAST, failure: 'b', [id]: c }))
        expect(replies[0], `${s.id}/${id}`).not.toBe(replies[1])
      }
    }
    expect(calibratedReply('broke', { failure: 'a' })).not.toContain('Cause:')
    expect(calibratedReply('ideas', { ideas: 'b' })).toContain('[Looks right]')
    expect(calibratedReply('ideas', { ideas: 'a' })).not.toContain('[Looks right]')
  })
})

describe('saving the calibrated profile', () => {
  const rule = (id: string, directive: string): SoftRule => ({ id: id.repeat(32), directive, priority: 0 })

  it('posts each derived rule to /api/v1/profile/rules as a preference', async () => {
    const calls = stubApi([])
    const report = await saveCalibration({ morning: 'a', finish: 'b', learning: 'skip' }, send, memory())
    expect(saveMessage(report)).toEqual({ kind: 'ok', text: 'Saved to your profile: 2 added, 0 replaced, 0 already saved.' })
    expect(calls.map((c) => [c.url, c.method])).toEqual([['/api/v1/profile/rules', 'GET'], ['/api/v1/profile/rules', 'POST'], ['/api/v1/profile/rules', 'POST']])
    expect(calls[1].body).toEqual({ action: 'save', gate: 'preference', directive: QUESTIONS[0].rules.a, priority: 0 })
    expect(calls[1].headers['x-central-hub-action']).toBe('1')
  })

  it('does not double a saved rule, replaces a changed pick and leaves hand-written rules alone', async () => {
    const soft = [rule('a', QUESTIONS[0].rules.a), rule('b', QUESTIONS[1].rules.a), rule('c', 'My own words'), rule('d', QUESTIONS[2].rules.a), rule('e', QUESTIONS[1].rules.both)]
    const calls = stubApi(soft)
    const store = memory({ ['a'.repeat(32)]: 'morning', ['b'.repeat(32)]: 'finish', ['e'.repeat(32)]: 'finish' })
    const report = await saveCalibration({ morning: 'a', finish: 'b' }, send, store)
    expect(report).toMatchObject({ added: 0, replaced: 1, unchanged: 1, removed: 1, failures: [] })
    expect(calls.slice(1).map((c) => [c.method, c.url, c.body?.id, c.body?.directive])).toEqual([
      ['POST', '/api/v1/profile/rules', 'b'.repeat(32), QUESTIONS[1].rules.b],
      ['DELETE', `/api/v1/profile/rules?id=${'e'.repeat(32)}`, undefined, undefined],
    ])
  })

  it('never replaces or removes a hand-written rule, even one with the quiz’s own words', async () => {
    const soft = [rule('a', QUESTIONS[0].rules.a), rule('b', QUESTIONS[1].rules.a)]
    const calls = stubApi(soft)
    const store = memory()
    const report = await saveCalibration({ morning: 'b', finish: 'a' }, send, store)
    expect(report).toMatchObject({ added: 1, replaced: 0, unchanged: 1, removed: 0 })
    expect(calls.slice(1).map((c) => [c.method, c.body?.id, c.body?.directive])).toEqual([['POST', undefined, QUESTIONS[0].rules.b]])
    expect(loadOwnedRules(store)).toEqual({ ['2'.padStart(32, '0')]: 'morning' }) // only the new rule; matching text is not claimed
  })

  it('records the ids it makes and replaces only those on the next save', async () => {
    const soft = [rule('a', QUESTIONS[0].rules.a)] // hand-written
    let made = 'b'.repeat(32)
    const calls = stubApi(soft, (c) => (c.method === 'POST' ? { status: 200, body: { ok: true, result: { id: made } } } : null))
    const store = memory()
    await saveCalibration({ morning: 'b' }, send, store)
    expect(loadOwnedRules(store)).toEqual({ [made]: 'morning' })

    soft.push(rule('b', QUESTIONS[0].rules.b))
    made = 'c'.repeat(32)
    calls.length = 0
    expect(await saveCalibration({ morning: 'both' }, send, store)).toMatchObject({ replaced: 1, removed: 0 })
    expect(calls.slice(1).map((c) => [c.method, c.body?.id])).toEqual([['POST', 'b'.repeat(32)]])
    expect(loadOwnedRules(store)).toEqual({ [made]: 'morning' })
  })

  it('says so when the browser cannot record which rules the quiz made', async () => {
    stubApi([], (c) => (c.method === 'POST' ? { status: 200, body: { ok: true, result: { id: 'b'.repeat(32) } } } : null))
    const store = { getItem: () => null, setItem: () => { throw new Error('quota') } }
    expect(saveMessage(await saveCalibration({ morning: 'a' }, send, store)).text).toContain('could not record which rules')
  })

  it('says Not saved, not Only partly saved, when every write fails', async () => {
    stubApi([], (c) => (c.method === 'POST' ? { status: 409, body: { error: 'no room' } } : null))
    const said = saveMessage(await saveCalibration({ morning: 'a', finish: 'a' }, send, memory()))
    expect(said).toEqual({ kind: 'error', text: 'Not saved to your profile. Failed: Morning view (no room); Finish updates (no room).' })
  })

  it('says Not saved when the only write fails beside an unchanged rule', async () => {
    stubApi([rule('a', QUESTIONS[0].rules.a)], (c) => (c.method === 'POST' ? { status: 409, body: { error: 'no room' } } : null))
    const report = await saveCalibration({ morning: 'a', finish: 'a' }, send, memory())
    expect(report).toMatchObject({ added: 0, replaced: 0, unchanged: 1 })
    expect(saveMessage(report).text).toMatch(/^Not saved/)
  })

  it('never reports success for picks changed while the save ran', () => {
    const ok = { kind: 'ok' as const, text: 'Saved to your profile: 1 added.' }
    expect(settledStatus(ok, 3, 3)).toBe(ok)
    const stale = settledStatus(ok, 3, 4)
    expect(stale.kind).toBe('error')
    expect(stale.text).toMatch(/^Your picks changed while saving/)
  })

  it('disables every control that changes the picks while saving', () => {
    const buttons = (busy: boolean) => elements(CalibrationQuizView(view({ answers: FAST, canUndo: true, busy })))
      .filter((el): el is ReactElement<Props & { disabled?: boolean; 'aria-pressed'?: boolean }> => el.type === 'button')
      .filter((el) => 'aria-pressed' in (el.props as object) || text(el.props.children) === 'Undo preset')
    const controls = buttons(true)
    // option cards are drawn by a helper, so they are in this list too: 3 presets, undo, 2 cards, 3 extras
    expect(controls).toHaveLength(9)
    for (const el of controls) expect(el.props.disabled).toBe(true)
    for (const el of buttons(false)) expect(el.props.disabled).toBeFalsy()
  })

  it('never says Saved when the API refuses or cannot be read', async () => {
    let calls = stubApi([], () => ({ status: 401, body: { error: 'sign in first' } }))
    expect(saveMessage(await saveCalibration(FAST, send))).toEqual({ kind: 'error', text: 'Not saved to your profile: sign in first.' })
    expect(calls).toHaveLength(1)

    calls = stubApi([], (c) => (c.body?.directive === QUESTIONS[1].rules.a ? { status: 409, body: { error: 'the slice would pass 2048 bytes' } } : null))
    const partly = saveMessage(await saveCalibration({ morning: 'a', finish: 'a' }, send, memory()))
    expect(partly.kind).toBe('error')
    expect(partly.text).toBe('Only partly saved: 1 added, 0 replaced, 0 already saved. Failed: Finish updates (the slice would pass 2048 bytes).')
    expect(partly.text).not.toMatch(/^Saved/)

    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    expect(saveMessage(await saveCalibration(FAST, send)).text).toBe('Not saved to your profile: the app could not be reached.')
  })

  it('shows the message inline as an alert when it failed', () => {
    expect(draw({ answers: FAST, status: { kind: 'error', text: 'Not saved to your profile: x.' } })).toContain('role="alert">Not saved')
    expect(draw()).toMatch(/disabled="">Save My Calibrated Profile/)
  })
})

describe('the /profile tabs', () => {
  it('reads ?tab= and falls back to the quiz', () => {
    expect(parseProfileTab('rules')).toBe('rules')
    for (const v of [undefined, null, '', 'nope']) expect(parseProfileTab(v)).toBe('quiz')
  })

  it('draws four tabs with only the chosen panel shown', () => {
    const page = (initialTab?: 'display') => renderToStaticMarkup(createElement(ProfileClient, { viewer: SIGNED_OFF, initialTab }))
    const html = page()
    for (const label of ['Calibration Quiz', 'Test-Drive Agents', 'Rules &amp; Harness Sync', 'Display &amp; Account']) expect(html).toContain(`<span>${label}</span>`)
    const hidden = (h: string) => [...h.matchAll(/id="profile-panel-([a-z-]+)"[^>]*?hidden=""/g)].map((m) => m[1])
    expect(hidden(html)).toEqual(['test-drive', 'rules', 'display'])
    expect(hidden(page('display'))).toEqual(['quiz', 'test-drive', 'rules'])
  })
})
