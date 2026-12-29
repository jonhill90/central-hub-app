import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CalibrationQuizView, type QuizViewProps } from '@/components/CalibrationQuiz'
import { TestDriveView, type TestDriveProps } from '@/components/TestDrive'
import { send } from '@/components/OperatorProfilePanel'
import { ProfileClient } from '@/components/ProfileClient'
import {
  PRESETS, QUESTIONS, SCENARIOS, answeredCount, calibratedReply, deriveRules, loadAnswers, parseAnswers, parseProfileTab,
  RULE_IDS_KEY, COMPARE_API, TEST_PROMPTS, loadOwnedRules, picksBytes, runCompare, savedRuleCount, saveCalibration, wordDelta, type CompareResult, saveMessage, settledStatus, storeAnswers, type Answers,
} from '@/lib/calibration'
import type { OperatorProfile, SoftRule } from '@/lib/operator-profile'
import { SIGNED_OFF } from '@/lib/viewer'

// SPEC-0131: the calibration quiz, its derived rules, the written previews and the save through /api/v1/profile/rules.
const FAST = PRESETS[0].answers
const view = (over: Partial<QuizViewProps> = {}): QuizViewProps => ({
  answers: {}, index: 0, busy: false, status: null, canUndo: false,
  onIndex: () => {}, onAnswer: () => {}, onPreset: () => {}, onUndo: () => {}, onSave: () => {}, onCompare: () => {}, ...over,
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

const Q = (id: string) => QUESTIONS.find((q) => q.id === id)!
const AT = (id: string) => QUESTIONS.findIndex((q) => q.id === id)

describe('the calibration wizard', () => {
  it('has eight engineering questions with visual previews and a distinct rule for A, B, Both and Depends', () => {
    expect(QUESTIONS.map((q) => q.id)).toEqual(['format', 'proof', 'autonomy', 'ideas', 'status', 'failure', 'decisions', 'density'])
    const all = QUESTIONS.flatMap((q) => Object.values(q.rules))
    expect(new Set(all).size).toBe(32)
    for (const rule of all) {
      expect(rule.length, rule).toBeLessThanOrEqual(120)
      expect(rule).toBe(rule.split(/\s+/).join(' '))
    }
    expect(JSON.stringify(QUESTIONS)).not.toMatch(/kitchen/i)
    for (let index = 0; index < QUESTIONS.length; index++) {
      const html = draw({ index })
      expect(html).toContain('data-testid="quiz-option-a"')
      expect(html).toContain('data-testid="quiz-option-b"')
      expect(html).toMatch(/class="cq-(flow|rows|table|text)"/)
    }
  })

  it('has no fake buttons: nothing interactive or button-like sits inside an option card', () => {
    for (let index = 0; index < QUESTIONS.length; index++) {
      const html = draw({ index })
      expect(html).not.toContain('cq-fake')
      for (const inner of html.match(/<button[^>]*data-testid="quiz-option-[ab]"[\s\S]*?<\/button>/g)!) {
        expect(inner.slice(1)).not.toMatch(/<(button|a|input|div)[\s>]/)
      }
    }
  })

  it('presses A, B, Both, Depends, Skip and Run Live Compare through', () => {
    const onAnswer = vi.fn()
    const onIndex = vi.fn()
    const onCompare = vi.fn()
    const over = { onAnswer, onIndex, onCompare, index: 2, answers: { proof: 'a' as const } }
    press(over, named('Previous'))
    press(over, named('Next'))
    expect(onIndex.mock.calls.splice(0)).toEqual([[1], [3]])
    for (const label of ['Both', 'Depends', 'Skip', 'Run Live Compare →']) press(over, named(label))
    for (const letter of ['a', 'b']) press(over, (el) => el.props['data-testid'] === `quiz-option-${letter}`)
    expect(onAnswer.mock.calls).toEqual([['autonomy', 'both'], ['autonomy', 'depends'], ['autonomy', 'skip'], ['autonomy', 'a'], ['autonomy', 'b']])
    expect(onIndex.mock.calls).toEqual([[3]]) // Skip moves on
    expect(onCompare).toHaveBeenCalledTimes(1)
  })

  it('counts answers, not skips, and shows both cards on for Both', () => {
    expect(answeredCount({ format: 'a', proof: 'depends', autonomy: 'skip' })).toBe(2)
    expect(draw({ answers: { format: 'a', proof: 'b', autonomy: 'both' } })).toContain('3 of 8 answered')
    expect(draw({ answers: { format: 'both' } }).match(/class="cq-card on"/g)).toHaveLength(2)
    expect(draw({ answers: { format: 'b' } }).match(/class="cq-card on"/g)).toHaveLength(1)
  })

  it('fills all eight from one preset press', () => {
    const onPreset = vi.fn()
    press({ onPreset }, named('Operator High-Signal (Recommended)'))
    expect(onPreset).toHaveBeenCalledWith(FAST)
    expect(PRESETS.map((p) => p.label)).toEqual(['Operator High-Signal (Recommended)', 'Balanced Engineering', 'Detailed Walkthrough'])
    for (const p of PRESETS) expect(draw({ answers: p.answers })).toContain('8 of 8 answered')
  })

  it('shows rule count, byte budget and which checks are code-enforced', () => {
    const rules = deriveRules(FAST)
    const html = draw({ answers: FAST, saved: { bytes: 300, limit: 2048, rules: 6, hard: 2 } })
    expect(html).toContain('<b>8</b> rules from your picks')
    expect(html).toContain(`<b>${picksBytes(rules)}</b> / 2048 bytes`)
    expect(picksBytes(rules)).toBeLessThan(2048)
    expect(html).toContain('Saved profile now: 6 rules, 300 bytes.')
    expect(html).toContain('Code-Enforced (Stop-Gate)')
    expect(html).toContain('Injected in /chat &amp; Harnesses')
    expect(html).toContain('2 saved hard boundaries')
    expect(html).toContain('No pick is code-enforced.')
  })

  it('derives the exact rules from the picks, leaving skipped and unanswered out', () => {
    expect(deriveRules({})).toEqual([])
    const rules = deriveRules({ format: 'a', proof: 'skip', failure: 'both' })
    expect(rules.map((r) => [r.id, r.directive])).toEqual([['format', Q('format').rules.a], ['failure', Q('failure').rules.both]])
    expect(AT('format')).toBe(0)
  })

  it('keeps the picks in the browser and drops anything that is not a known pick', () => {
    const m = new Map<string, string>()
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) } }
    expect(storeAnswers(FAST, store)).toBe(true)
    expect(loadAnswers(store)).toEqual(FAST)
    expect(parseAnswers('{"format":"z","nope":"a","proof":"b"}')).toEqual({ proof: 'b' })
    for (const bad of [null, 'x', '1', 'null']) expect(parseAnswers(bad)).toEqual({})
    expect(storeAnswers(FAST, { getItem: () => null, setItem: () => { throw new Error('quota') } })).toBe(false)
  })

  it('lets a new question replace the rule a retired question saved', () => {
    const store = memory({ ['a'.repeat(32)]: 'morning', ['b'.repeat(32)]: 'builds' })
    expect(loadOwnedRules(store)).toEqual({ ['a'.repeat(32)]: 'status' })
  })
})

const RESULT: CompareResult = {
  ok: true, model: 'model-x', provider: 'provider-y', agent_id: 'agent-z', prompt: 'Where are we?',
  injected_slice: '# Operator profile\n- Be brief.', injected_bytes: 31, injected_rules: 1,
  baseline: { text: 'A long baseline reply.', latency_ms: 900, words: 100, stop_gate: { verdict: 'REJECT', checked: 1, unchecked: [], violations: [{ id: 'v1', gate: 'g', directive: 'No promises', match: 'I promise' }] } },
  calibrated: { text: 'Short reply.', latency_ms: 400, words: 40, stop_gate: { verdict: 'PASS', checked: 1, unchecked: ['c1'], violations: [] } },
}

describe('the live compare', () => {
  const props = (over: Partial<TestDriveProps> = {}): TestDriveProps => ({
    answers: FAST, prompt: 'Where are we?', source: 'picks', picks: ['Be brief.'], savedRules: 0, state: { kind: 'idle' }, scenario: 'status',
    onPrompt: () => {}, onSource: () => {}, onRun: () => {}, onScenario: () => {}, ...over,
  })
  const td = (over: Partial<TestDriveProps> = {}) => renderToStaticMarkup(createElement(TestDriveView, props(over)))
  const done = (result = RESULT) => ({ kind: 'done' as const, result, sent: { prompt: 'Where are we?', directives: ['Be brief.'] } })
  const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }))

  it('posts the prompt and rules with the action header', async () => {
    const seen: [string, RequestInit][] = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { seen.push([url, init]); return new Response(JSON.stringify(RESULT)) })
    expect(await runCompare('Where are we?', ['Be brief.'])).toEqual({ ok: true, result: RESULT })
    expect(seen[0][0]).toBe(COMPARE_API)
    expect(seen[0][1].method).toBe('POST')
    expect(seen[0][1].headers).toEqual({ 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' })
    expect(JSON.parse(String(seen[0][1].body))).toEqual({ prompt: 'Where are we?', directives: ['Be brief.'] })
  })

  it('reports the server’s own words for a failure and never makes a reply', async () => {
    for (const [status, error] of [[401, 'sign in first'], [422, 'No live direct LLM provider configured for compare'], [503, 'chat is off']] as const) {
      answer(status, { error })
      expect(await runCompare('x', [])).toEqual({ ok: false, error: `${status}: ${error}` })
    }
    answer(200, { ok: true })
    expect(await runCompare('x', [])).toMatchObject({ ok: false })
    const malformed = JSON.parse(JSON.stringify(RESULT))
    malformed.baseline.stop_gate.violations = [null]
    answer(200, malformed)
    expect(await runCompare('x', [])).toMatchObject({ ok: false })
    vi.stubGlobal('fetch', async () => { throw new Error('offline') })
    expect(await runCompare('x', [])).toEqual({ ok: false, error: 'the app could not be reached' })
    const html = td({ state: { kind: 'error', error: '503: chat is off' } })
    expect(html).toContain('role="alert"')
    expect(html).toContain('503: chat is off')
    expect(html).not.toContain('data-testid="compare-result"')
  })

  it('draws both replies with counts, delta, model, Stop-Gate badges and the injected contract', () => {
    const html = td({ state: done() })
    for (const t of ['Baseline AI (No Profile)', 'With Your Calibrated Profile', 'A long baseline reply.', 'Short reply.',
      'Stop-Gate REJECT', 'Stop-Gate PASS', '<mark>I promise</mark>', '100 words', '40 words (60% shorter)', '900 ms', '400 ms',
      'provider-y · model-x', 'View exact injected contract (1 rules, 31 bytes)', '- Be brief.', '1 custom rule was not run.']) expect(html).toContain(t)
    expect(html).not.toContain('changed since this run')
    expect(td({ state: done(), picks: ['Another rule.'] })).toContain('changed since this run')
    const unchecked = { ...RESULT, calibrated: { ...RESULT.calibrated, stop_gate: { verdict: 'UNCHECKED' as const, checked: 0, unchecked: [], violations: [] } } }
    expect(td({ state: done(unchecked) })).toContain('this is not a pass')
    expect(wordDelta(10, 15)).toBe('50% longer')
    expect(wordDelta(10, 10)).toBe('same length')
    expect(wordDelta(0, 10)).toBe('no baseline words to compare')
  })

  it('offers four prompts and a free input, and cannot run without a prompt or rules', () => {
    expect(TEST_PROMPTS).toHaveLength(4)
    const html = td()
    for (const p of TEST_PROMPTS) expect(html).toContain(`>${p.label}</button>`)
    expect(html).toContain('aria-label="Prompt to compare"')
    const run = (h: string) => h.match(/<button[^>]*data-testid="run-compare"[^>]*>/)![0]
    expect(run(html)).not.toContain('disabled')
    for (const over of [{ prompt: ' ' }, { picks: [] }, { source: 'saved' as const }, { state: { kind: 'running' as const } }]) {
      expect(run(td(over))).toContain('disabled')
    }
    expect(run(td({ source: 'saved', savedRules: 3 }))).not.toContain('disabled')
    expect(savedRuleCount({ ...profile([{ id: 'a', directive: 'x', priority: 0 }]), priorities: [{ slot: 1, id: null, directive: null }] })).toBe(1)
  })

  it('keeps the offline example collapsed, labelled and driven by the picks', () => {
    for (const s of SCENARIOS) {
      const html = td({ scenario: s.id })
      expect(html).toContain('<details class="td-offline"><summary>Offline static example (no model called)</summary>')
      for (const id of s.uses) {
        const replies = (['a', 'b'] as const).map((c) => calibratedReply(s.id, { ...FAST, [id]: c }))
        expect(replies[0], `${s.id}/${id}`).not.toBe(replies[1])
      }
    }
    expect(td({ answers: {} })).toContain('Not chosen yet')
  })
})

describe('saving the calibrated profile', () => {
  const rule = (id: string, directive: string): SoftRule => ({ id: id.repeat(32), directive, priority: 0 })

  it('posts each derived rule to /api/v1/profile/rules as a preference', async () => {
    const calls = stubApi([])
    const report = await saveCalibration({ format: 'a', proof: 'b', autonomy: 'skip' }, send, memory())
    expect(saveMessage(report)).toEqual({ kind: 'ok', text: 'Saved to your profile: 2 added, 0 replaced, 0 already saved.' })
    expect(calls.map((c) => [c.url, c.method])).toEqual([['/api/v1/profile/rules', 'GET'], ['/api/v1/profile/rules', 'POST'], ['/api/v1/profile/rules', 'POST']])
    expect(calls[1].body).toEqual({ action: 'save', gate: 'preference', directive: Q('format').rules.a, priority: 0 })
    expect(calls[1].headers['x-central-hub-action']).toBe('1')
  })

  it('does not double a saved rule, replaces a changed pick and leaves hand-written rules alone', async () => {
    const soft = [rule('a', Q('format').rules.a), rule('b', Q('proof').rules.a), rule('c', 'My own words'), rule('d', Q('autonomy').rules.a), rule('e', Q('proof').rules.both)]
    const calls = stubApi(soft)
    const store = memory({ ['a'.repeat(32)]: 'format', ['b'.repeat(32)]: 'proof', ['e'.repeat(32)]: 'proof' })
    const report = await saveCalibration({ format: 'a', proof: 'b' }, send, store)
    expect(report).toMatchObject({ added: 0, replaced: 1, unchanged: 1, removed: 1, failures: [] })
    expect(calls.slice(1).map((c) => [c.method, c.url, c.body?.id, c.body?.directive])).toEqual([
      ['POST', '/api/v1/profile/rules', 'b'.repeat(32), Q('proof').rules.b],
      ['DELETE', `/api/v1/profile/rules?id=${'e'.repeat(32)}`, undefined, undefined],
    ])
  })

  it('never replaces or removes a hand-written rule, even one with the quiz’s own words', async () => {
    const soft = [rule('a', Q('format').rules.a), rule('b', Q('proof').rules.a)]
    const calls = stubApi(soft)
    const store = memory()
    const report = await saveCalibration({ format: 'b', proof: 'a' }, send, store)
    expect(report).toMatchObject({ added: 1, replaced: 0, unchanged: 1, removed: 0 })
    expect(calls.slice(1).map((c) => [c.method, c.body?.id, c.body?.directive])).toEqual([['POST', undefined, Q('format').rules.b]])
    expect(loadOwnedRules(store)).toEqual({ ['2'.padStart(32, '0')]: 'format' }) // only the new rule; matching text is not claimed
  })

  it('records the ids it makes and replaces only those on the next save', async () => {
    const soft = [rule('a', Q('format').rules.a)] // hand-written
    let made = 'b'.repeat(32)
    const calls = stubApi(soft, (c) => (c.method === 'POST' ? { status: 200, body: { ok: true, result: { id: made } } } : null))
    const store = memory()
    await saveCalibration({ format: 'b' }, send, store)
    expect(loadOwnedRules(store)).toEqual({ [made]: 'format' })

    soft.push(rule('b', Q('format').rules.b))
    made = 'c'.repeat(32)
    calls.length = 0
    expect(await saveCalibration({ format: 'both' }, send, store)).toMatchObject({ replaced: 1, removed: 0 })
    expect(calls.slice(1).map((c) => [c.method, c.body?.id])).toEqual([['POST', 'b'.repeat(32)]])
    expect(loadOwnedRules(store)).toEqual({ [made]: 'format' })
  })

  it('says so when the browser cannot record which rules the quiz made', async () => {
    stubApi([], (c) => (c.method === 'POST' ? { status: 200, body: { ok: true, result: { id: 'b'.repeat(32) } } } : null))
    const store = { getItem: () => null, setItem: () => { throw new Error('quota') } }
    expect(saveMessage(await saveCalibration({ format: 'a' }, send, store)).text).toContain('could not record which rules')
  })

  it('says Not saved, not Only partly saved, when every write fails', async () => {
    stubApi([], (c) => (c.method === 'POST' ? { status: 409, body: { error: 'no room' } } : null))
    const said = saveMessage(await saveCalibration({ format: 'a', proof: 'a' }, send, memory()))
    expect(said).toEqual({ kind: 'error', text: 'Not saved to your profile. Failed: Lead format (no room); Proof tags (no room).' })
  })

  it('says Not saved when the only write fails beside an unchanged rule', async () => {
    stubApi([rule('a', Q('format').rules.a)], (c) => (c.method === 'POST' ? { status: 409, body: { error: 'no room' } } : null))
    const report = await saveCalibration({ format: 'a', proof: 'a' }, send, memory())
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

    calls = stubApi([], (c) => (c.body?.directive === Q('proof').rules.a ? { status: 409, body: { error: 'the slice would pass 2048 bytes' } } : null))
    const partly = saveMessage(await saveCalibration({ format: 'a', proof: 'a' }, send, memory()))
    expect(partly.kind).toBe('error')
    expect(partly.text).toBe('Only partly saved: 1 added, 0 replaced, 0 already saved. Failed: Proof tags (the slice would pass 2048 bytes).')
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
    for (const label of ['Calibration', 'Test Drive', 'Rules &amp; Harness Sync', 'Display &amp; Account']) expect(html).toContain(`<span>${label}</span>`)
    const hidden = (h: string) => [...h.matchAll(/id="profile-panel-([a-z-]+)"[^>]*?hidden=""/g)].map((m) => m[1])
    expect(hidden(html)).toEqual(['test-drive', 'rules', 'display'])
    expect(hidden(page('display'))).toEqual(['quiz', 'test-drive', 'rules'])
  })
})
