import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TestDriveView, type TestDriveProps } from '@/components/TestDrive'
import {
  PROFILE_TABS, TEST_PROMPTS, parsePlainRules, parseProfileTab, runCompare, savedRuleCount, wordDelta,
  type CompareResult,
} from '@/lib/calibration'
import type { OperatorProfile } from '@/lib/operator-profile'

const PROFILE: OperatorProfile = {
  slice: '# Operator profile\n', bytes: 19, limit: 2048, omitted: [],
  priorities: [1, 2, 3, 4, 5].map((slot) => ({ slot, id: slot === 1 ? 'a'.repeat(32) : null, directive: slot === 1 ? 'Ship live fixes' : null })),
  hard: [{ id: 'b'.repeat(32), directive: 'No promises', priority: 0, gate: 'no_promises', injected: true }],
  soft: [{ id: 'c'.repeat(32), directive: 'Lead with a table', priority: 0 }],
  gates: [{ id: 'no_promises', label: 'No promises', directive: 'x' }],
}

const COMPARE_RESULT: CompareResult = {
  ok: true,
  model: 'deepseek-chat',
  provider: 'local-llm',
  agent_id: 'writer',
  prompt: 'Where are we?',
  injected_slice: '# Operator profile\n\n## Preferences\n- Lead with a table\n',
  injected_bytes: 55,
  injected_rules: 1,
  baseline: {
    text: 'Here is a long update on everything.',
    latency_ms: 420,
    words: 7,
    stop_gate: { verdict: 'PASS', checked: 1, unchecked: [], violations: [] },
  },
  calibrated: {
    text: '| Ask | Status |\n|---|---|\n| Profile | Ready |',
    latency_ms: 390,
    words: 5,
    stop_gate: { verdict: 'PASS', checked: 1, unchecked: [], violations: [] },
  },
}

const drive = (over: Partial<TestDriveProps> = {}): TestDriveProps => ({
  prompt: TEST_PROMPTS[0].prompt,
  source: 'saved',
  draftText: '',
  savedRules: 3,
  state: { kind: 'idle' },
  onPrompt: () => {},
  onSource: () => {},
  onDraftText: () => {},
  onRun: () => {},
  ...over,
})

describe('profile tab routing and plain-English rule parsing', () => {
  it('defaults to rules tab and maps retired quiz links back to rules', () => {
    expect(PROFILE_TABS.map((t) => t.id)).toEqual(['rules', 'test-drive', 'display'])
    expect(parseProfileTab(undefined)).toBe('rules')
    expect(parseProfileTab('quiz')).toBe('rules')
    expect(parseProfileTab('unknown')).toBe('rules')
    expect(parseProfileTab('test-drive')).toBe('test-drive')
    expect(parseProfileTab('display')).toBe('display')
  })

  it('parses plain-English one-per-line rules, strips bullets/numbers, deduplicates, and flags overly long lines', () => {
    const raw = [
      '# My working style',
      '',
      '- Lead with a compact table',
      '* lead with a compact table',
      '1. Never mark a user-facing ask DONE until verified live',
      '2) Keep replies concise',
      `• ${'x'.repeat(285)}`,
    ].join('\n')
    const parsed = parsePlainRules(raw)
    expect(parsed.valid).toEqual([
      'Lead with a compact table',
      'Never mark a user-facing ask DONE until verified live',
      'Keep replies concise',
    ])
    expect(parsed.tooLong).toHaveLength(1)
  })

  it('counts saved rules and formats word delta', () => {
    expect(savedRuleCount(PROFILE)).toBe(3)
    expect(wordDelta(10, 7)).toBe('30% shorter')
    expect(wordDelta(10, 12)).toBe('20% longer')
    expect(wordDelta(10, 10)).toBe('same length')
    expect(wordDelta(0, 5)).toBe('no baseline words to compare')
  })
})

describe('live compare view and API client', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('renders live compare without offline fake examples or strawman quiz picks', () => {
    const markup = renderToStaticMarkup(createElement(TestDriveView, drive()))
    expect(markup).toContain('Saved profile (3)')
    expect(markup).toContain('Draft rules (0)')
    expect(markup).toContain('Run Live Compare (Real Model)')
    expect(markup).not.toContain('Offline static example')
    expect(markup).not.toContain('Written verbose example')
  })

  it('renders draft rules textarea when draft source is active and shows real compare output', () => {
    const draftMarkup = renderToStaticMarkup(createElement(TestDriveView, drive({
      source: 'draft',
      draftText: '- Lead with a table',
      state: { kind: 'done', result: COMPARE_RESULT, sent: { prompt: TEST_PROMPTS[0].prompt, directives: ['Lead with a table'] } },
    })))
    expect(draftMarkup).toContain('Draft rules (1)')
    expect(draftMarkup).toContain('aria-label="Draft rules to test"')
    expect(draftMarkup).toContain('Baseline AI (No Profile)')
    expect(draftMarkup).toContain('With Your Profile')
    expect(draftMarkup).toContain('local-llm · deepseek-chat')

    const oversizedMarkup = renderToStaticMarkup(createElement(TestDriveView, drive({
      source: 'draft',
      draftText: `- Keep it brief\n- ${'x'.repeat(285)}`,
    })))
    expect(oversizedMarkup).toContain('1 draft rule exceeds 280 characters')
    expect(oversizedMarkup).toContain('disabled=""')
  })

  it('posts prompt and directives to /api/v1/profile/compare and handles failures honestly', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(COMPARE_RESULT, { status: 200 })))
    const ok = await runCompare('Where are we?', [])
    expect(ok).toEqual({ ok: true, result: COMPARE_RESULT })

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ok: false, error: 'No live model configured' }, { status: 422 })))
    const fail = await runCompare('Where are we?', ['Lead with a table'])
    expect(fail).toEqual({ ok: false, error: '422: No live model configured' })
  })
})
