import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { graphTopology, type GraphTopology } from '@/lib/loop-control'
import type { RunSummary } from '@/lib/hub'
import { agentTree, clockOf, nightShift, runMark, TILE_MAX, verdictFan } from '@/lib/runs-visuals'
import { RunsCockpit } from '@/components/RunsCockpit'

// Spec 0051 B2: /runs' terminal agent tree, night-shift grid and verdict sorter fan, from real run rows only.
const LANE = graphTopology(JSON.parse(readFileSync('tests/fixtures/loop-graphs/supervised-lane-loop.json', 'utf8'))) as GraphTopology
const run = (run_id: string, graph_id: string, status: RunSummary['status'], extra: Partial<RunSummary> = {}): RunSummary => ({
  run_id, graph_id, status, final_node: null, total_tokens_in: 10, total_tokens_out: 2, created_at: '2026-12-02T08:00:00Z', updated_at: '2026-12-02T09:00:00Z', finished_at: null, receipt_sha256: null, ...extra,
})
const RCPT = { receipt_sha256: 'c'.repeat(64), finished_at: '2026-12-02T09:00:00Z' }
const RUNS = [
  run('lane-1', 'supervised-lane-loop/v1', 'RUNNING', { final_node: 'external_gate' }),
  run('audit-1', 'high-risk-security-audit-loop/v1', 'PAUSED_ASK'),
  run('pr-1', 'pr-review-loop/v1', 'DELIVERED', { final_node: 'deliver_pr', ...RCPT }),
  run('lost-1', 'pr-review-loop/v1', 'UNKNOWN'),
  run('bad-1', 'pr-review-loop/v1', 'FAILED'),
]
const cockpit = (props: Partial<Parameters<typeof RunsCockpit>[0]>) => renderToStaticMarkup(createElement(RunsCockpit, { runs: RUNS, view: 'table', explicit: true, query: {}, graphs: null, selected: null, topology: null, ...props }))

describe('spec 0051: the loop cockpit\'s X-research views (model)', () => {
  it('marks a judge pass only for a delivered run with a receipt, fail for failed or aborted, else pending', () => {
    expect(runMark(run('a', 'g', 'DELIVERED', RCPT))).toBe('pass')
    expect(runMark(run('a', 'g', 'DELIVERED'))).toBe('pending')
    expect(runMark(run('a', 'g', 'FAILED'))).toBe('fail')
    expect(runMark(run('a', 'g', 'ABORTED'))).toBe('fail')
    for (const s of ['RUNNING', 'PAUSED_ASK', 'UNKNOWN'] as const) expect(runMark(run('a', 'g', s))).toBe('pending')
    expect(runMark(null)).toBe('pending')
  })

  it('builds the agent tree from a topology: its workers and scripts, its panel\'s judges, placed by the newest run\'s final node', () => {
    const t = agentTree(RUNS, LANE)
    expect(t.source).toBe('topology')
    expect(t.coordinator.label).toBe('supervised-lane-loop/v1')
    expect(t.workers.map((w) => w.id)).toEqual(['health_gate', 'read_do_not_relearn', 'lane_worker', 'external_gate'])
    expect(t.workers.map((w) => w.state)).toEqual(['done', 'done', 'done', 'active'])
    expect(t.judges.map((j) => j.label)).toEqual(['diff_correctness', 'diff_scope', 'diff_claims'])
    expect(t.judges.every((j) => j.mark === 'pending')).toBe(true)
    expect(t.allPass).toBe(false)
    const done = agentTree([run('lane-2', 'supervised-lane-loop/v1', 'DELIVERED', { final_node: 'deliver_or_park', ...RCPT })], LANE)
    expect(done.passed).toBe(3)
    expect(done.allPass).toBe(true)
    expect(done.workers.every((w) => w.state === 'done')).toBe(true)
  })

  it('without a topology (or one with no runs) each graph is a worker and its newest run\'s receipt its judge', () => {
    const other = { ...LANE, id: 'nothing/v1', name: 'nothing.json' }
    for (const t of [agentTree(RUNS, null), agentTree(RUNS, other)]) {
      expect(t.source).toBe('runs')
      expect(t.workers.map((w) => w.id)).toEqual(['high-risk-security-audit-loop/v1', 'pr-review-loop/v1', 'supervised-lane-loop/v1'])
      expect(t.workers.find((w) => w.id === 'pr-review-loop/v1')!.detail).toBe('1/3 delivered')
      expect(t.judges.find((j) => j.id === 'receipt/pr-review-loop/v1')!.mark).toBe('pass')
      expect(t.allPass).toBe(false)
    }
    expect(agentTree([], null).allPass).toBe(false)
  })

  it('counts the escalation: owner-gated, blocked and unknown runs need a person', () => {
    expect(agentTree(RUNS, null).escalation).toEqual({ needs: 1, blocked: 1, unknown: 1, running: 1, delivered: 1, total: 5, attention: 3 })
  })

  it('lays out the night-shift grid: one tile a run, filled by how far it got, ticked when delivered, with an n of m counter and a UTC clock', () => {
    const s = nightShift(RUNS, Date.parse('2026-12-06T03:04:05Z'))
    expect(s.delivered).toBe(1)
    expect(s.total).toBe(5)
    expect(s.tiles.map((t) => [t.state, t.fill, t.tick])).toEqual([['running', 0.5, false], ['asking', 0.75, false], ['done', 1, true], ['unknown', 0.25, false], ['failed', 1, false]])
    expect(s.clock).toBe('03:04:05 UTC')
    expect(clockOf(null)).toBeNull()
    const many = Array.from({ length: 30 }, (_, i) => run(`r${i}`, 'g/v1', 'DELIVERED'))
    expect(nightShift(many).shown).toBe(TILE_MAX)
    expect(nightShift(many).total).toBe(30)
  })

  it('sorts runs into four verdict buckets whose shares add up to 100', () => {
    const v = verdictFan(RUNS)
    expect(v.buckets.map((b) => [b.label, b.count])).toEqual([['Clean / Delivered', 1], ['Needs Approval', 1], ['Retrying', 1], ['Failed / Contradicted', 2]])
    expect(v.buckets.reduce((s, b) => s + b.share, 0)).toBe(100)
    expect(verdictFan(RUNS.slice(0, 3)).buckets.map((b) => b.share)).toEqual([34, 33, 33, 0])
    expect(verdictFan([]).buckets.every((b) => b.share === 0 && b.count === 0)).toBe(true)
  })
})

describe('spec 0051: the loop cockpit\'s X-research views (rendered)', () => {
  it('tree: the terminal agent tree with its escalation bar, and no stamp while a judge has not passed', () => {
    const h = cockpit({ view: 'tree' })
    expect(h).toContain('aria-label="Terminal agent tree"')
    expect(h).toContain('<strong>loop-engine</strong>')
    expect(h).toContain('blind judge panel (1/3 pass)')
    expect(h).toContain('ESCALATION <strong>3/5</strong>')
    expect(h).toContain('class="xr-esc-seg x-needs"')
    expect(h).not.toContain('class="xr-stamp"')
    expect(h).toContain('No stamp yet: 2 of 3 judges have not passed.')
    // spec 0029's tree is still under it
    expect(h).toContain('<strong>3</strong> of 5 runs need a person')
  })

  it('tree: the topology\'s judges, and the verified stamp lands only when every judge passes', () => {
    const lane = [run('lane-2', 'supervised-lane-loop/v1', 'DELIVERED', { final_node: 'deliver_or_park', ...RCPT })]
    const h = cockpit({ view: 'tree', runs: lane, topology: LANE })
    for (const j of ['diff_correctness', 'diff_scope', 'diff_claims']) expect(h).toContain(`<span class="xr-name">${j}</span>`)
    expect(h).toContain('class="xr-stamp"')
    expect(h).toContain('VERIFIED ✓')
    expect(h).toContain('3/3 judges · rcpt cccccccc')
    const failed = cockpit({ view: 'tree', runs: [run('lane-3', 'supervised-lane-loop/v1', 'FAILED', { final_node: 'diff_scope' })], topology: LANE })
    expect(failed).not.toContain('class="xr-stamp"')
    expect(failed).toContain('class="xr-line xr-j-fail"')
  })

  it('grid: the night-shift grid over the cards, with threads, tiles, the delivered counter and the server\'s clock', () => {
    const h = cockpit({ view: 'grid', now: Date.parse('2026-12-06T03:04:05Z') })
    expect(h).toContain('aria-label="Night-shift grid"')
    expect(h).toContain('<strong class="xr-counter">1/5</strong>')
    expect(h).toContain('03:04:05 UTC')
    expect(h.match(/class="xr-thread /g)).toHaveLength(5)
    expect(h.match(/<g class="xr-tile /g)).toHaveLength(5)
    expect(h).toContain('class="xr-tile x-done"')
    expect(h.match(/<article class="night-card/g)).toHaveLength(5)
  })

  it('table: the verdict sorter\'s fan above the verdict buttons, with each bucket\'s live count', () => {
    const h = cockpit({})
    expect(h).toContain('aria-label="Verdict sorter"')
    for (const l of ['Clean / Delivered', 'Needs Approval', 'Retrying', 'Failed / Contradicted']) expect(h).toContain(`>${l}</text>`)
    expect(h).toMatch(/class="xr-bucket-n">2 <tspan class="xr-bucket-p">· 40%<\/tspan>/)
    expect(h.indexOf('aria-label="Verdict sorter"')).toBeLessThan(h.indexOf('aria-label="Sort by verdict"'))
    expect(h).toContain('<table class="sys-table">')
  })

  it('stops every X-research animation under reduced motion, uses theme tokens only, and never --accent', () => {
    const css = readFileSync('src/styles/x-runs.css', 'utf8')
    const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    for (const c of ['.xr-wire-dots', '.xr-check-fill', '.xr-stamp', '.xr-thread', '.xr-tile', '.xr-stream-dots']) {
      expect(reduced).toContain(c)
      expect(css).toContain(`html[data-motion="reduced"] ${c}`)
    }
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(css).not.toContain('var(--accent')
    for (const m of css.matchAll(/border-radius:\s*([^;]+);/g)) expect(['var(--radius)', 'calc(var(--radius) / 2)', '50%', '999px']).toContain(m[1].trim())
  })
})
