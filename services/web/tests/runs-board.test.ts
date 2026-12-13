// /runs' default view: RunsBoard, a GitHub Actions-style table with filter pills, a duration column and an honest empty state.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { RunSummary } from '@/lib/hub'
import { RUN_FILTERS, RunsBoard, runDuration, runMatches } from '@/components/RunsBoard'

const run = (run_id: string, status: RunSummary['status'], extra: Partial<RunSummary> = {}): RunSummary => ({
  run_id, graph_id: 'pr-review-loop/v1', status, final_node: null, total_tokens_in: 10, total_tokens_out: 2,
  created_at: '2026-12-02T08:00:00Z', updated_at: '2026-12-02T08:05:00Z', finished_at: null, receipt_sha256: null, ...extra,
})
const RUNS = [
  run('r-run', 'RUNNING', { final_node: 'review' }),
  run('r-wait', 'WAITING_CHILDREN'),
  run('r-ask', 'PAUSED_ASK'),
  run('r-ok', 'DELIVERED', { finished_at: '2026-12-02T09:02:05Z', receipt_sha256: 'b'.repeat(64), cost_usd: '0.42' } as Partial<RunSummary>),
  run('r-bad', 'FAILED', { finished_at: '2026-12-02T08:00:12Z' }),
  run('r-stop', 'ABORTED'),
]
const board = (props: Partial<Parameters<typeof RunsBoard>[0]> = {}) => renderToStaticMarkup(createElement(RunsBoard, { runs: RUNS, asOf: '2026-12-02T08:10:00Z', ...props }))

describe('RunsBoard filters', () => {
  it('has the five pills All / Running / Needs Input / Passed / Failed with the status each one holds', () => {
    expect(RUN_FILTERS.map((f) => f.label)).toEqual(['All', 'Running', 'Needs Input', 'Passed', 'Failed'])
    expect(RUNS.filter((r) => runMatches(r, 'running')).map((r) => r.run_id)).toEqual(['r-run', 'r-wait'])
    expect(RUNS.filter((r) => runMatches(r, 'needs')).map((r) => r.run_id)).toEqual(['r-ask'])
    expect(RUNS.filter((r) => runMatches(r, 'passed')).map((r) => r.run_id)).toEqual(['r-ok'])
    expect(RUNS.filter((r) => runMatches(r, 'failed')).map((r) => r.run_id)).toEqual(['r-bad', 'r-stop'])
    expect(RUNS.filter((r) => runMatches(r, 'all'))).toHaveLength(6)
  })
  it('renders each pill with its count, All pressed first, and one row per run', () => {
    const h = board()
    for (const [id, label, n] of [['all', 'All', 6], ['running', 'Running', 2], ['needs', 'Needs Input', 1], ['passed', 'Passed', 1], ['failed', 'Failed', 2]] as const) {
      expect(h).toMatch(new RegExp(`data-run-filter="${id}"[^>]*>${label} <span class="runs-pill-n">${n}</span>`))
    }
    expect(h).toMatch(/aria-pressed="true"[^>]*data-run-filter="all"/)
    expect(h.match(/data-run-id=/g)).toHaveLength(6)
    expect(h).toContain('href="/runs/r-ok"')
    expect(h).toContain('sha256 bbbbbbbbbbbb')
  })
  it('has the seven columns and no GET filter form', () => {
    const h = board()
    for (const col of ['Status', 'Workflow', 'Agent', 'Started', 'Duration', 'Tokens / Cost', 'Actions']) expect(h).toContain(`<th scope="col">${col}</th>`)
    expect(h).not.toContain('<form')
    expect(h).toContain('10 in · 2 out')
    expect(h).toContain('$0.42')
    expect(h).toContain('no cost reported')
  })
})

describe('RunsBoard duration', () => {
  it('formats seconds, minutes and hours, and is null when a time is missing or runs backwards', () => {
    expect(runDuration(RUNS[4], null)).toBe('12s')
    expect(runDuration(run('a', 'DELIVERED', { finished_at: '2026-12-02T08:03:05Z' }), null)).toBe('3m 05s')
    expect(runDuration(RUNS[3], null)).toBe('1h 02m')
    expect(runDuration(run('b', 'FAILED', { finished_at: '2026-12-02T07:00:00Z' }), null)).toBeNull()
    expect(runDuration(run('c', 'FAILED', { created_at: 'not a date', finished_at: '2026-12-02T07:00:00Z' }), null)).toBeNull()
  })
  it('a live run counts to the time the runs were read, a settled run without finished_at to its last update', () => {
    expect(runDuration(RUNS[0], '2026-12-02T08:10:00Z')).toBe('10m 00s')
    expect(runDuration(RUNS[5], '2026-12-02T08:10:00Z')).toBe('5m 00s')
  })
})

describe('RunsBoard empty state', () => {
  it('says nothing has run and where a run starts (Workflows, Chat)', () => {
    const h = board({ runs: [] })
    expect(h).toContain('data-testid="runs-empty"')
    expect(h).toContain('No runs yet — start a workflow from Workflows or Chat')
    expect(h).toContain('href="/loops"')
    expect(h).toContain('href="/chat"')
    expect(h).not.toContain('<table')
    expect(h).not.toContain('start one with Start a run above')
    expect(board({ runs: [], canStart: true })).toContain('start one with Start a run above')
  })
  it('a filtered-out list says no run matches the filter and links back to every run', () => {
    const h = board({ runs: [], filtered: true })
    expect(h).toContain('No run matches this filter.')
    expect(h).toContain('href="/runs"')
    expect(h).not.toContain('No runs yet')
  })
  it('imports no database, fetch or timer: it only shows the runs the page already read', () => {
    const code = readFileSync('src/components/RunsBoard.tsx', 'utf8')
    expect(code.startsWith("'use client'")).toBe(true)
    expect(code).not.toMatch(/fetch\(|setInterval|setTimeout|Math\.random|Date\.now\(\)/)
    expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})
