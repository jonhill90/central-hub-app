import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import pg from 'pg'
import Hub from '@/app/page'
import { BOARD, deriveRunBoard, deriveVerdicts, factMetric, runMetrics, verdictOf, waited, waitingAsks } from '@/lib/command-center'
import { RUN_STATUSES, type RunSummary } from '@/lib/hub'
import { DSN, mockLoop } from './runs-fixture'

// Spec 0029: the Command Center's numbers carry whether they are known, and its board is derived from run statuses.
const run = (run_id: string, status: RunSummary['status'], updated_at = '2026-12-02T08:00:00.000000Z'): RunSummary => ({
  run_id, graph_id: 'g/v1', status, final_node: null, total_tokens_in: 0, total_tokens_out: 0, created_at: updated_at, updated_at, finished_at: null, receipt_sha256: null,
})
const render = async () => renderToStaticMarkup(await Hub())

describe('deriveRunBoard and the verdict sorter (spec 0029)', () => {
  it('puts every status in one bucket, the shares adding up to 100', () => {
    const runs = RUN_STATUSES.map((s, i) => run(`r${i}`, s))
    const b = deriveRunBoard(runs)
    expect(b.total).toBe(6)
    expect(b.counts).toEqual({ running: 1, needs: 1, delivered: 1, blocked: 2, unknown: 1 })
    expect(Object.values(b.share).reduce((x, y) => x + y, 0)).toBe(100)
    expect(BOARD.flatMap((x) => x.statuses).sort()).toEqual([...RUN_STATUSES].sort())
    const v = deriveVerdicts(runs)
    expect(v.counts).toEqual({ delivered: 1, inflight: 2, blocked: 2, unknown: 1 })
    expect(Object.values(v.share).reduce((x, y) => x + y, 0)).toBe(100)
    expect(verdictOf('PAUSED_ASK')).toBe('inflight')
    expect(verdictOf('ABORTED')).toBe('blocked')
  })
  it('an empty board is all zeroes, and a status it does not know counts as unknown', () => {
    expect(deriveRunBoard([])).toEqual({ total: 0, counts: { running: 0, needs: 0, delivered: 0, blocked: 0, unknown: 0 }, share: { running: 0, needs: 0, delivered: 0, blocked: 0, unknown: 0 } })
    expect(deriveRunBoard([{ status: 'NEW' as RunSummary['status'] }]).counts.unknown).toBe(1)
    expect(deriveRunBoard([run('a', 'DELIVERED'), run('b', 'DELIVERED'), run('c', 'FAILED')]).share).toMatchObject({ delivered: 67, blocked: 33 })
  })
  it('lists the asks longest-waiting first and says how long they have waited', () => {
    const asks = waitingAsks([run('new', 'PAUSED_ASK', '2026-12-03T00:00:00Z'), run('done', 'DELIVERED'), run('old', 'PAUSED_ASK', '2026-12-01T00:00:00Z')])
    expect(asks.map((a) => a.run_id)).toEqual(['old', 'new'])
    const now = Date.parse('2026-12-04T03:05:00Z')
    expect(waited('2026-12-01T00:00:00Z', now)).toBe('3d 3h')
    expect(waited('2026-12-04T01:00:00Z', now)).toBe('2h 5m')
    expect(waited('2026-12-04T03:01:00Z', now)).toBe('4m')
    expect(waited('2026-12-04T03:04:59.5Z', now)).toBe('just now')
    expect(waited('not a time', now)).toBe('')
  })
  it('a closed, unconnected or failing source is unknown, never 0', () => {
    expect(runMetrics(null)).toEqual({ runs: { known: false, value: null, detail: 'the runs cannot be read' }, needs: { known: false, value: null, detail: 'the runs cannot be read' } })
    expect(runMetrics({ available: false, reason: 'sign_in_off', detail: 'closed' }).runs).toEqual({ known: false, value: null, detail: 'closed' })
    expect(factMetric(null).known).toBe(false)
    expect(factMetric({ available: false, reason: 'facts_db_unavailable' })).toEqual({ known: false, value: null, detail: 'facts_db_unavailable' })
    expect(factMetric({ available: true, entities: 4, evidence: 9, facts: 12, active_facts: 10, superseded_facts: 2, by_trust: { measured_live: 1, sourced: 2, inferred: 3, not_tested: 6 } })).toEqual({ known: true, value: 12, detail: '4 entities, 10 active' })
    const live = runMetrics({ available: true, filters: { status: null }, limit: 2, count: 2, truncated: true, runs: [run('a', 'PAUSED_ASK'), run('b', 'RUNNING')] })
    expect(live).toEqual({ runs: { known: true, value: 2, detail: '1 running, 0 delivered, of the newest 2' }, needs: { known: true, value: 1, detail: 'paused on a question' } })
  })
})

describe('the Command Center page (spec 0029)', () => {
  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.HUB_FACTS_DSN = DSN; mockLoop() })
  afterEach(() => { delete process.env.HUB_ALLOW_OPEN_DATA; delete process.env.HUB_FACTS_DSN; vi.restoreAllMocks() })

  it('shows the live numbers, the ask waiting with its fail-closed default, the board and the workspaces', async () => {
    const html = await render()
    expect(html).toContain('<h1>Command Center</h1>')
    expect(html).not.toContain('nothing is connected yet')
    expect(html).toMatch(/Runs<\/div><div class="n">5<\/div><small class="muted">1 running, 1 delivered<\/small>/)
    expect(html).toContain('class="tile kpi alert" href="/runs?status=PAUSED_ASK"')
    expect(html).toContain('<code>r-paused</code>')
    expect(html).toContain('Default if no reply: stays paused (fail-closed).')
    expect(html).toContain('href="/runs/r-paused">Review &amp; answer</a>')
    expect(html).toContain('aria-label="Running 1, Needs Jon 1, Delivered 1, Blocked / Failed 2, Unknown 0"')
    for (const s of RUN_STATUSES) expect(html).toContain(`href="/runs?status=${s}"`)
    for (const href of ['/runs', '/facts', '/agents', '/harness', '/connect', '/systems', '/work', '/profile']) expect(html).toContain(`class="card jump-card" href="${href}"`)
    // The fact graph answers nothing the mock knows: Unavailable, not 0.
    expect(html).toMatch(/Verified facts<\/div><div class="n">Unavailable<\/div>/)
    expect(html).toContain('id="areas"')
  })

  it('says all clear with no ask waiting, and not connected when the runs cannot be read', async () => {
    vi.restoreAllMocks()
    vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(async () => {})
    vi.spyOn(pg.Client.prototype, 'end').mockImplementation(async () => {})
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation((async () => ({ rows: [] })) as never)
    const calm = await render()
    expect(calm).toContain('All clear: no runs waiting on you.')
    expect(calm).toContain('No run yet.')
    delete process.env.HUB_ALLOW_OPEN_DATA
    const closed = await render()
    expect(closed).toMatch(/Runs<\/div><div class="n">Unavailable<\/div><small class="muted">Not connected: the runs view is closed: sign-in is off<\/small>/)
    expect(closed).toMatch(/Needs Jon<\/div><div class="n">Unavailable/)
    expect(closed).not.toContain('class="tile kpi alert"')
    expect(closed).toContain('asks appear here once the runs database is readable')
    expect(closed).not.toContain('All clear')
  })
})
