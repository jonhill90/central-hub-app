import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import pg from 'pg'
import Runs from '@/app/runs/page'
import Run from '@/app/runs/[runId]/page'
import { DSN, mockLoop } from './runs-fixture'

const render = async (sp: Record<string, string | string[]> = {}) => renderToStaticMarkup(await Runs({ searchParams: Promise.resolve(sp) }))
const renderRun = async (runId: string) => renderToStaticMarkup(await Run({ params: Promise.resolve({ runId }) }))
const digest = async (f: () => Promise<unknown>) => { try { await f(); return '' } catch (e) { return String((e as { digest?: unknown }).digest) } }

describe('/runs pages (spec 0022)', () => {
  beforeEach(() => { process.env.HUB_ALLOW_OPEN_DATA = 'yes'; process.env.HUB_FACTS_DSN = DSN; mockLoop() })
  afterEach(() => { delete process.env.HUB_ALLOW_OPEN_DATA; delete process.env.HUB_FACTS_DSN; vi.restoreAllMocks() })

  it('lists runs with a status pill each, token counts, receipts, links and the filter form', async () => {
    const html = await render()
    for (const s of ['DELIVERED', 'RUNNING', 'PAUSED_ASK', 'ABORTED', 'FAILED']) expect(html).toContain(`class="pill run run-${s}">${s}</span>`)
    expect(html).toContain('href="/runs/r-delivered"')
    expect(html).toContain('2000 in')
    expect(html).toContain('sha256 ' + 'a'.repeat(12))
    expect(html).not.toContain('a'.repeat(13) + '<')
    // The default view is the RunsBoard table: pills with counts, the seven columns, no GET filter form / banner / deck.
    expect(html).toContain('data-testid="runs-board"')
    expect(html).toMatch(/data-run-filter="all"[^>]*>All <span class="runs-pill-n">5<\/span>/)
    for (const col of ['Status', 'Workflow', 'Agent', 'Started', 'Duration', 'Tokens / Cost', 'Actions']) expect(html).toContain(`<th scope="col">${col}</th>`)
    expect(html).not.toContain('<form method="get"')
    expect(html).not.toContain('name="limit"')
    expect(html).not.toContain('data-testid="runs-loops-banner"')
    expect(html).not.toContain('<script')
  })

  it('filters by status, leaving empty form fields out of the query', async () => {
    expect(await digest(() => render({ status: 'FAILED', limit: '' }))).toContain(';/runs?status=FAILED;')
    expect(await digest(() => render({ status: '', limit: '' }))).toContain(';/runs;')
    const html = await render({ status: 'FAILED' })
    expect(html).toMatch(/data-run-filter="all"[^>]*>All <span class="runs-pill-n">1<\/span>/)
    expect(html).toContain('data-run-status="FAILED"')
    expect(html).not.toContain('r-delivered')
    expect(await render({ limit: '2' })).toContain('More runs match than the limit of 2.')
  })

  it('opens one run: its steps, verdicts, token counts, receipts and events', async () => {
    const html = await renderRun('r-delivered')
    expect(html).toContain('<code class="wrap">r-delivered</code>')
    expect(html).toContain('class="pill run run-DELIVERED"')
    expect(html).toContain('2000 in, 340 out')
    expect(html).toContain('sha256 ' + 'a'.repeat(64))
    expect(html).toContain('<td>PASS</td>')
    expect(html).toContain('title="' + '2'.repeat(64) + '"')
    for (const kind of ['created', 'steer', 'finished']) expect(html).toContain(`<td>${kind}</td>`)
    expect(await renderRun('r-paused')).toContain('No step has settled yet.')
    expect(await digest(() => renderRun('no-such-run'))).toContain('404')
    expect(await renderRun('-bad')).toContain('This is not a run id.')
  })

  it('shows the not-connected, unmigrated, refused, broken and empty states', async () => {
    expect(await render({ limit: '0' })).toContain('This filter is not allowed.')
    // Migrated, but no run yet.
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation((async () => ({ rows: [] })) as never)
    const empty = await render()
    // Spec 0053: the cockpit always renders (its view switcher stays), with one illustrated empty state, never
    // "0 runs." and "No run matches yet." both; the loop definitions stay listed for any visitor.
    expect(empty).not.toContain('0 runs.')
    expect(empty).not.toContain('No run matches yet.')
    expect(empty).toContain('<nav class="view-switch" aria-label="Views">')
    expect(empty).toContain('data-testid="runs-empty"')
    expect(empty).toContain('No runs yet — start a workflow from Workflows or Chat')
    expect(empty).toContain('href="/loops"')
    expect(empty).toContain('href="/chat"')
    expect(empty).not.toContain('<table')
    vi.restoreAllMocks()
    mockLoop(Object.assign(new Error('x'), { code: '3F000' }))
    for (const html of [await render(), await renderRun('r-delivered')]) {
      expect(html).toContain('Not connected.')
      expect(html).toContain('schema loop does not exist (3F000)')
      expect(html).not.toContain('<table')
    }
    vi.restoreAllMocks()
    mockLoop(Object.assign(new Error('at dbhost-q7'), { code: 'ECONNREFUSED' }))
    const broken = await render()
    expect(broken).toContain('The runs cannot be read.')
    expect(broken).not.toContain('dbhost-q7')
    delete process.env.HUB_FACTS_DSN
    expect(await render()).toContain('HUB_FACTS_DSN is not set')
    delete process.env.HUB_ALLOW_OPEN_DATA
    expect(await render()).toContain('sign-in is off')
  })
})
