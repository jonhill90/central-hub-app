import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import pg from 'pg'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import Hub from '@/app/page'
import { BOARD, agentPulse, askMetric, deriveRunBoard, deriveVerdicts, factMetric, providerPulse, pulseLine, runMetrics, spendPulse, verdictOf, waited, waitingAsks, type WorkbenchPulseView } from '@/lib/command-center'
import { RUN_STATUSES, type RunList, type RunSummary } from '@/lib/hub'
import { CommandCenter } from '@/components/CommandCenter'
import type { WbAgent, WbModel, WbProvider, WbUsage } from '@/lib/workbench-catalog'
import { DSN, mockLoop } from './runs-fixture'

// Spec 0029: the Command Center's numbers carry whether they are known, and its board is derived from run statuses.
const run = (run_id: string, status: RunSummary['status'], updated_at = '2026-12-02T08:00:00.000000Z'): RunSummary => ({
  run_id, graph_id: 'g/v1', status, final_node: null, total_tokens_in: 0, total_tokens_out: 0, created_at: updated_at, updated_at, finished_at: null, receipt_sha256: null,
})
const render = async () => renderToStaticMarkup(await Hub())
// Spec 0062: the Needs input tile, alert, known, and a linked-brushing source and target for the asks.
const ASK_TILE = /class="tile kpi alert" data-known="true" data-brush-for="asks" data-brush-key="asks" href="\/runs\?status=PAUSED_ASK"/

describe('deriveRunBoard and the verdict sorter (spec 0029)', () => {
  it('puts every status in one bucket, the shares adding up to 100', () => {
    const runs = RUN_STATUSES.map((s, i) => run(`r${i}`, s))
    const b = deriveRunBoard(runs)
    expect(b.total).toBe(7)
    // Spec 0056: a parked WAITING_CHILDREN run is still running, its children working.
    expect(b.counts).toEqual({ running: 2, needs: 1, delivered: 1, blocked: 2, unknown: 1 })
    expect(Object.values(b.share).reduce((x, y) => x + y, 0)).toBe(100)
    expect(BOARD.flatMap((x) => x.statuses).sort()).toEqual([...RUN_STATUSES].sort())
    const v = deriveVerdicts(runs)
    expect(v.counts).toEqual({ delivered: 1, inflight: 3, blocked: 2, unknown: 1 })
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
    // Spec 0053: the head is the shared page head, its h1 with its icon; the hero opens the first screen (spec 0066: the
    // Systems × Agents map).
    expect(html).toMatch(/<h1><svg[^>]*lucide-gauge[^>]*>.*<\/svg> Command Center<\/h1>/)
    expect(html).toContain('<section class="card sam" data-testid="home-systems-map"')
    expect(html).toContain('<p class="muted cc-pulse">1 running · 1 waiting on you · 1 delivered · workbench off</p>')
    expect(html).not.toContain('nothing is connected yet')
    expect(html).toMatch(ASK_TILE)
    expect(html).toContain('<code>r-paused</code>')
    expect(html).toContain('Default if no reply: stays paused (fail-closed).')
    expect(html).toContain('href="/runs/r-paused">Review &amp; answer</a>')
    expect(html).toContain('aria-label="Running 1, Needs input 1, Delivered 1, Blocked / Failed 2, Unknown 0"')
    for (const s of RUN_STATUSES) expect(html).toContain(`href="/runs?status=${s}"`)
    for (const href of ['/runs', '/facts', '/agents', '/harness', '/connect', '/systems', '/work', '/profile']) expect(html).toContain(`class="card jump-card" href="${href}"`)
    expect(html).toContain('<strong>Loops</strong><small class="muted">Loop cockpit')
    // The fact graph answers nothing the mock knows: Unavailable, not 0.
    expect(html).toMatch(/Verified Facts<\/div><div class="n">Unavailable<\/div>/)
  })

  it('says all clear with no ask waiting, and not connected when the runs cannot be read', async () => {
    vi.restoreAllMocks()
    vi.spyOn(pg.Client.prototype, 'connect').mockImplementation(async () => {})
    vi.spyOn(pg.Client.prototype, 'end').mockImplementation(async () => {})
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation((async () => ({ rows: [] })) as never)
    const calm = await render()
    expect(calm).toContain('All clear: no runs waiting on you.')
    // Spec 0053: an empty board is the illustrated empty state with the idle night-shift grid and a way to start.
    expect(calm).not.toContain('<p class="needs">No run yet.</p>')
    expect(calm).toContain('data-empty-state="runs"')
    expect(calm).toContain('No run yet: the night shift is idle')
    expect(calm).toContain('data-night-shift="idle"')
    expect(calm).toContain('href="/runs">Start a run</a>')
    delete process.env.HUB_ALLOW_OPEN_DATA
    const closed = await render()
    expect(closed).toMatch(/Needs input<\/div><div class="n">Unavailable<\/div><small class="muted">Not connected: the runs view is closed: sign-in is off<\/small>/)
    expect(closed).toMatch(/class="tile kpi absent" data-known="false" data-brush-for="asks" data-brush-key="asks" href="\/runs\?status=PAUSED_ASK"/)
    expect(closed).not.toContain('class="tile kpi alert"')
    expect(closed).toContain('asks appear here once the runs database is readable')
    expect(closed).not.toContain('All clear')
  })
})

// Spec 0037: the Command Center's workbench pulse and quick actions; spec 0049 took out its Lab Map.
const T = '2026-12-05T09:00:00.000000Z'
const wbAgent = (id: string, status: WbAgent['status'], box: WbAgent['box_runtime']): WbAgent => ({
  agent_id: id, display_name: id, handle: `@${id}`, role: '', status, owner: 'lab', soul_md: '', rules: [], skills: [], tools: [], primary_model: null, fallback_model: null,
  rpm_limit: 60, daily_tokens_limit: 1000, daily_cost_usd_limit: null, max_delegation_depth: 1, box_runtime: box, box_target: 'c1', box_gui_vnc: false, version: 1, created_at: T, updated_at: T,
})
const wbProvider = (id: string, status: WbProvider['status']): WbProvider => ({
  provider_id: id, display_name: id, kind: 'anthropic', base_url: 'https://api.example.com', secret_ref: null, key_hint: null, enabled: true, status, latency_ms: null, last_checked_at: null, has_secret_ref: false, created_at: T, updated_at: T,
})
const wbModel = (id: string, enabled: boolean): WbModel => ({ model_id: id, provider_id: 'p', display_name: id, context_window: null, capabilities: [], enabled, updated_at: T })
const wbUsage = (calls: number, cost: string | null, unpriced = 0): WbUsage => ({
  day_start: '2026-12-05T00:00:00Z', as_of: T, calls, tokens_in: calls * 1000, tokens_out: calls * 200, tokens_total: calls * 1200, priced_calls: calls - unpriced, unpriced_calls: unpriced, cost_usd: cost, principals: 1, by_principal: [],
})
const ON: WorkbenchPulseView = {
  state: 'on', notes: {},
  agents: [wbAgent('builder', 'running', 'k8s-job'), wbAgent('reviewer', 'idle', 'container'), wbAgent('scout', 'draft', 'none')],
  providers: [wbProvider('anthropic', 'connected'), wbProvider('openai', 'connected'), wbProvider('ollama', 'not_connected')],
  models: [wbModel('a', true), wbModel('b', true), wbModel('c', true), wbModel('d', true), wbModel('e', true), wbModel('f', false)],
  usage: wbUsage(2, '0.4210'),
}
const OFF: WorkbenchPulseView = { state: 'off', notes: {}, agents: null, providers: null, models: null, usage: null }
const LIST: RunList = { available: true, filters: { status: null }, limit: 50, count: 2, truncated: false, runs: [run('a', 'PAUSED_ASK'), run('b', 'RUNNING')] }
const center = (view: WorkbenchPulseView, list: RunList | null = LIST, asked: RunList | null = list) => renderToStaticMarkup(createElement(CommandCenter, {
  sheets: 4, list, asked, stats: { available: true, entities: 9, evidence: 20, facts: 18, active_facts: 15, superseded_facts: 3, by_trust: { measured_live: 6, sourced: 5, inferred: 4, not_tested: 3 } }, view, now: Date.parse(T),
}))

describe('the workbench pulse (spec 0037)', () => {
  it('counts live agents, connected providers, enabled models and today\'s spend when the workbench is on', () => {
    expect(agentPulse(ON, 4)).toEqual({ known: true, value: 3, detail: '1 running · 2 boxes configured' })
    expect(providerPulse(ON)).toEqual({ known: true, value: 2, detail: 'of 3 saved connected · 5 of 6 models enabled' })
    expect(spendPulse(ON)).toEqual({ known: true, value: 2, detail: '2 calls · 2,400 tokens', shown: '$0.42' })
    expect(pulseLine(LIST, ON)).toBe('1 running · 1 waiting on you · 0 delivered · workbench live')
  })
  it('never fakes a zero: no calls, no reported cost, loop control off, signed out or a failed read each say so', () => {
    expect(spendPulse({ ...ON, usage: wbUsage(0, null) })).toMatchObject({ known: true, value: 0, shown: 'No calls today' })
    expect(spendPulse({ ...ON, usage: wbUsage(3, null, 3) })).toMatchObject({ known: true, shown: 'Not reported', detail: '3 calls · 3,600 tokens · 3 unpriced' })
    expect(providerPulse(OFF)).toEqual({ known: false, value: null, detail: 'loop control is off' })
    expect(spendPulse({ ...OFF, state: 'signed_out' })).toEqual({ known: false, value: null, detail: 'sign in to read the workbench' })
    expect(providerPulse({ ...ON, providers: null, notes: { providers: 'loop-engine could not be reached' } }).detail).toBe('loop-engine could not be reached')
    expect(providerPulse({ ...ON, models: null }).detail).toBe('of 3 saved connected · models unavailable')
    // The agents fall back to the catalog's sheets, saying where the number is from; with neither, unknown.
    expect(agentPulse(OFF, 4)).toEqual({ known: true, value: 4, detail: 'agent sheets in the catalog (loop control is off)' })
    expect(agentPulse(OFF, null).known).toBe(false)
    expect(pulseLine(null, OFF)).toBe('runs not connected · workbench off')
  })
  it('renders five tiles, each with its known bit, the quick actions and no Lab Map', () => {
    const h = center(ON)
    expect(h.match(/class="tile kpi[^"]*" data-known="true"/g)).toHaveLength(5)
    expect(h).toMatch(/Agents<\/div><div class="n">3<\/div><small class="muted">1 running · 2 boxes configured<\/small>/)
    expect(h).toMatch(/Providers &amp; Models<\/div><div class="n">2<\/div>/)
    expect(h).toMatch(/Verified Facts<\/div><div class="n">18<\/div><small class="muted">9 entities, 15 active<\/small>/)
    expect(h).toMatch(/Spend Today<\/div><div class="n">\$0\.42<\/div>/)
    expect(h).toMatch(ASK_TILE)
    // Spec 0073 (ROUTE-HOME): Start a run leads the quick actions; the others keep their words for a desktop.
    expect(h).toMatch(/<nav class="cc-actions" aria-label="Quick actions"><a class="btn primary sm cc-start-run" data-testid="home-start-run" href="\/runs#start">.*Start a run<\/a><a class="btn sm" aria-label="New Agent" href="\/agents\?new=1">.*New Agent<\/span><\/a><a class="btn sm" aria-label="Connect Provider" href="\/connect\?connect=1">.*Connect Provider<\/span><\/a><a class="btn sm" aria-label="Loops" href="\/runs">.*Loops<\/span><\/a><\/nav>/)
    // Spec 0049: the static Lab Map (whose rooms said "not connected" whatever was live) is gone from the home page.
    expect(h).not.toContain('Lab Map')
    expect(h).not.toContain('lab-map')
    expect(h).not.toContain('href="/areas/')
    expect(h.indexOf('id="cc-asks"')).toBeLessThan(h.indexOf('<h2>Workspaces</h2>'))
  })
  it('with the workbench off, three tiles say Not connected and why, and none shows a number it did not read', () => {
    const h = center(OFF, null)
    expect(h).toMatch(/Providers &amp; Models<\/div><div class="n">Unavailable<\/div><small class="muted">Not connected: loop control is off<\/small>/)
    expect(h).toMatch(/Spend Today<\/div><div class="n">Unavailable<\/div><small class="muted">Not connected: loop control is off<\/small>/)
    expect(h).toMatch(/Needs input<\/div><div class="n">Unavailable/)
    expect(h).toMatch(/Agents<\/div><div class="n">4<\/div><small class="muted">agent sheets in the catalog/)
    expect(h.match(/data-known="false"/g)).toHaveLength(3)
    expect(h).not.toContain('$0')
  })
  it('reads the asks on their own, so a paused run older than the newest runs still counts, and a cut answer says so', () => {
    // The newest runs hold no ask, but the PAUSED_ASK read finds one: the tile, the pulse and the list all show it.
    const newest: RunList = { ...LIST, truncated: true, runs: [run('b', 'RUNNING')] }
    const old: RunList = { available: true, filters: { status: 'PAUSED_ASK' }, limit: 50, count: 1, truncated: false, runs: [run('old-ask', 'PAUSED_ASK', '2026-11-01T00:00:00Z')] }
    const h = center(ON, newest, old)
    expect(h).toMatch(ASK_TILE)
    expect(h).toContain('<code>old-ask</code>')
    expect(h).not.toContain('All clear')
    expect(pulseLine(newest, ON, old)).toBe('1 running of the newest 50 · 1 waiting on you · 0 delivered of the newest 50 · workbench live')
    expect(askMetric(old)).toEqual({ known: true, value: 1, detail: 'paused on a question' })
    const cut: RunList = { ...old, truncated: true }
    expect(askMetric(cut)).toEqual({ known: true, value: 1, detail: 'paused on a question; more than 50 wait' })
    expect(pulseLine(newest, ON, cut)).toContain('1+ waiting on you')
    expect(center(ON, newest, cut)).toContain('50 shown of more, the most recently paused; <a href="/runs?status=PAUSED_ASK&amp;limit=200">see up to 200 on Loops</a>')
    expect(askMetric(null).known).toBe(false)
    expect(askMetric({ available: false, reason: 'sign_in_off', detail: 'closed' })).toEqual({ known: false, value: null, detail: 'closed' })
    expect(readFileSync('src/app/page.tsx', 'utf8')).toContain("api.runs.list({ status: 'PAUSED_ASK', limit: 50 })")
  })
  it('the old pages lost their plain "Hub" link, which the top bar\'s breadcrumb already gives, and /runs is headed Runs, the menu\'s label (spec 0068)', () => {
    for (const f of ['runs', 'facts', 'profile', 'harness']) expect(readFileSync(`src/app/${f}/page.tsx`, 'utf8'), f).not.toContain('<Link href="/">Hub</Link></p>')
    expect(readFileSync('src/app/runs/page.tsx', 'utf8')).toContain('<Activity size={24} aria-hidden="true" /> Runs</h1>')
  })
})
