import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import Facts from '@/app/facts/page'
import { makeGraph, tmp } from './facts-fixture'

const render = async (sp: Record<string, string | string[]> = {}) => renderToStaticMarkup(await Facts({ searchParams: Promise.resolve(sp) }))

describe('/facts page (spec 0014)', () => {
  beforeEach(() => { process.env.HUB_FACTS_DB = makeGraph(); process.env.HUB_ALLOW_OPEN_DATA = 'yes' })
  afterEach(() => { delete process.env.HUB_FACTS_DB; delete process.env.HUB_ALLOW_OPEN_DATA })

  it('shows grade pills, evidence and the filter form', async () => {
    const html = await render({ view: 'table' })
    for (const g of ['measured_live', 'sourced', 'inferred', 'not_tested']) expect(html).toContain(`class="pill grade grade-${g}"`)
    expect(html).toContain('run-a/receipt.json')
    expect(html).toContain('sha256 ' + 'a'.repeat(12) + ' ·')
    expect(html).not.toContain('a'.repeat(13))
    expect(html).toContain('2 entities, 2 evidence rows, 6 facts (5 active, 1 superseded)')
    const form = html.match(/<form[^>]*>/)?.[0] ?? ''
    expect(form).toContain('method="get"')
    expect(form).toContain('action="/facts"')
    for (const name of ['subject', 'predicate', 'valid_at', 'recorded_at', 'min_trust', 'limit']) expect(html).toContain(`name="${name}"`)
    expect(html).not.toContain('<script')
  })

  it('leaves empty form fields out of the query, and time-travels with valid_at', async () => {
    const digest = async (sp: Record<string, string>) => { try { await render(sp); return '' } catch (e) { return String((e as { digest?: unknown }).digest) } }
    expect(await digest({ subject: 'run:a', predicate: 'status', valid_at: '2026-11-05T00:00:00Z', recorded_at: '', min_trust: '', limit: '' }))
      .toContain(';/facts?subject=run%3Aa&predicate=status&valid_at=2026-11-05T00%3A00%3A00Z;')
    expect(await digest({ subject: '', predicate: '', valid_at: '', recorded_at: '', min_trust: '', limit: '' })).toContain(';/facts;')
    const html = await render({ subject: 'run:a', predicate: 'status', valid_at: '2026-11-05T00:00:00Z', view: 'table' })
    expect(html).toContain('old')
    expect(html).toContain('superseded 2026-11-10 00:00:00 UTC by f2')
    expect(html).toContain('1 fact, valid at 2026-11-05 00:00:00 UTC.')
  })

  it('shows the not-connected, refused, broken and empty states', async () => {
    expect(await render({ subject: 'nobody' })).toContain('No fact matches these filters.')
    expect(await render({ limit: '0' })).toContain('This filter is not allowed.')
    delete process.env.HUB_FACTS_DB
    const off = await render()
    expect(off).toContain('Not connected.')
    expect(off).not.toContain('<table')
    const dir = tmp(); process.env.HUB_FACTS_DB = dir
    const broken = await render()
    expect(broken).toContain('The fact graph cannot be read.')
    expect(broken).not.toContain(dir)
  })
})
