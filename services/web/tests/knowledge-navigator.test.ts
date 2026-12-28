// @vitest-environment jsdom
// Spec 0134: the notebook taxonomy, the browse route and the Knowledge Navigator.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { NextRequest } from 'next/server'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/v1/notebook/browse/route'
import { KnowledgeNavigator, type KnowledgeNavigatorProps } from '@/components/KnowledgeNavigator'
import { browseNotes, browseParams, classifyNoteCategory } from '@/lib/knowledge-taxonomy'
import { resetIndex, type NoteMeta } from '@/lib/notebook'

const note = (p: string, title: string, tags: string[] = [], description = ''): NoteMeta => ({ path: p, title, tags, description })
const NOTES = [
  note('01-notes/01r-research/01rb-batches/b.md', 'Batch findings', ['evidence', 'agents']),
  note('01-notes/01h-handbook/h.md', 'Handbook for agents', ['guide', 'agents']),
  note('03-areas/a.md', 'Platform area', ['platform']),
  note('01-notes/01a-atomic/c.md', 'One concept', ['agents'], 'about retrieval'),
  note('04-resources/04r-repos/r.md', 'A repository', ['repo']),
  note('README.md', 'Read me first'),
]

describe('taxonomy classification', () => {
  it('puts each path in its category, and anything else in other', () => {
    expect(NOTES.map((n) => classifyNoteCategory(n.path))).toEqual(['research', 'handbooks', 'areas', 'atomic', 'repos', 'other'])
    expect(classifyNoteCategory('01-notes/01r-research/01re-evidence/e.md')).toBe('research')
    expect(classifyNoteCategory('01-notes/01r-research/01rp-protocol/p.md')).toBe('research')
    expect(classifyNoteCategory('05-archive/03-areas/old.md')).toBe('other')
  })
})

describe('browseNotes', () => {
  it('counts every category and the commonest tags', () => {
    const r = browseNotes(NOTES)
    expect(r).toMatchObject({ total: 6, matched: 6, hasMore: false })
    expect(r.counts).toEqual({ research: 1, handbooks: 1, areas: 1, atomic: 1, repos: 1, other: 1 })
    expect(r.topTags[0]).toEqual({ tag: 'agents', count: 3 })
    expect(r.items[0]).toMatchObject({ path: '01-notes/01a-atomic/c.md', category: 'atomic' })
  })
  it('filters by category, keeping the other categories’ counts', () => {
    const r = browseNotes(NOTES, { category: 'atomic' })
    expect(r.items.map((n) => n.title)).toEqual(['One concept'])
    expect(r).toMatchObject({ total: 6, matched: 1 })
    expect(r.counts.research).toBe(1)
    expect(r.topTags).toEqual([{ tag: 'agents', count: 1 }])
  })
  it('filters by words and by tag, and the counts follow', () => {
    expect(browseNotes(NOTES, { query: 'retrieval' }).items.map((n) => n.title)).toEqual(['One concept'])
    const r = browseNotes(NOTES, { tag: 'AGENTS', query: 'agents' })
    expect(r.matched).toBe(3)
    expect(r.items[0].title).toBe('Handbook for agents')
    expect(r.counts).toEqual({ research: 1, handbooks: 1, areas: 0, atomic: 1, repos: 0, other: 0 })
    expect(browseNotes(NOTES, { query: 'nothing-like-it' })).toMatchObject({ matched: 0, items: [], topTags: [] })
  })
  it('counts and matches a tag once, whatever its case', () => {
    const notes = [note('a.md', 'A', ['Agents', 'agents']), note('b.md', 'B', ['AGENTS'])]
    expect(browseNotes(notes).topTags).toEqual([{ tag: 'agents', count: 2 }])
    expect(browseNotes(notes, { tag: 'Agents' }).matched).toBe(2)
  })
  it('trims a padded tag and ignores a blank one', () => {
    const notes = [note('a.md', 'A', [' spaced ', 'spaced', '   ']), note('b.md', 'B', [''])]
    expect(browseNotes(notes).topTags).toEqual([{ tag: 'spaced', count: 1 }])
    expect(browseNotes(notes, { tag: 'spaced' }).matched).toBe(1)
    expect(browseNotes(notes, { tag: '  Spaced  ' }).matched).toBe(1)
  })
  it('cuts an overlong query to 300 characters and tag to 80', () => {
    const notes = [note('a.md', 'q'.repeat(300), ['t'.repeat(80)])]
    expect(browseNotes(notes, { query: 'q'.repeat(300) + ' absent' }).matched).toBe(1)
    expect(browseNotes(notes, { tag: 't'.repeat(200) }).matched).toBe(1)
  })
  it('never cuts a surrogate pair, so a bounded tag and query survive the URL', () => {
    const long = 'a'.repeat(79) + '😀'
    const notes = [note('a.md', 'A', [long + 'tail'])]
    const tag = browseNotes(notes).topTags[0].tag
    expect(tag).toBe(long)
    const back = new URLSearchParams(browseParams({ tag })).get('tag')!
    expect(browseNotes(notes, { tag: back }).matched).toBe(1)

    const q = 'a'.repeat(299) + '😀'
    const titled = [note('b.md', q)]
    const qBack = new URLSearchParams(browseParams({ query: q + 'tail' })).get('q')!
    expect(browseNotes(titled, { query: qBack }).matched).toBe(1)
  })
  it('pages, and clamps the limit and offset', () => {
    expect(browseNotes(NOTES, { limit: 4 })).toMatchObject({ matched: 6, hasMore: true })
    expect(browseNotes(NOTES, { limit: 4, offset: 4 }).items).toHaveLength(2)
    expect(browseNotes(NOTES, { limit: 4, offset: 4 }).hasMore).toBe(false)
    const many = Array.from({ length: 150 }, (_, i) => note(`x/${i}.md`, `n${i}`, [`t${i % 20}`]))
    expect(browseNotes(many).items).toHaveLength(40)
    expect(browseNotes(many, { limit: 1000 }).items).toHaveLength(100)
    expect(browseNotes(many, { limit: NaN, offset: -5 }).items).toHaveLength(40)
    expect(browseNotes(many).topTags).toHaveLength(15)
  })
})

describe('GET /api/v1/notebook/browse', () => {
  const get = async (qs = '') => {
    const res = await GET(new NextRequest('http://hub.test/api/v1/notebook/browse' + qs))
    return { status: res.status, body: await res.json() }
  }
  beforeEach(() => {
    vi.stubEnv('HUB_NOTEBOOK_DIR', path.resolve('tests/fixtures/notebook'))
    vi.stubEnv('HUB_ALLOW_OPEN_DATA', 'yes')
    vi.stubEnv('HUB_AUTH', '')
    resetIndex()
  })
  afterEach(() => { vi.unstubAllEnvs(); resetIndex() })

  it('answers from the notebook index', async () => {
    const { status, body } = await get('?category=atomic&limit=1')
    expect(status).toBe(200)
    expect(body).toMatchObject({ total: 4, matched: 2, hasMore: true })
    expect(body.items).toHaveLength(1)
  })
  it('refuses an unknown category, and stays closed without sign-in', async () => {
    expect((await get('?category=nope')).status).toBe(400)
    vi.stubEnv('HUB_ALLOW_OPEN_DATA', '')
    const closed = await get()
    expect(closed.status).toBe(503)
    expect(closed.body.items).toBeUndefined()
  })
})

describe('KnowledgeNavigator', () => {
  let host: HTMLDivElement
  let root: Root
  let calls: string[]

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    calls = []
    vi.stubGlobal('fetch', async (input: unknown) => {
      calls.push(String(input))
      const p = new URL(String(input), 'http://hub.test').searchParams
      const body = browseNotes(NOTES, { category: p.get('category') ?? '', query: p.get('q') ?? '', tag: p.get('tag') ?? '', offset: Number(p.get('offset') ?? 0), limit: 4 })
      return new Response(JSON.stringify(body), { status: 200 })
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const render = (props: KnowledgeNavigatorProps) => act(async () => root.render(createElement(KnowledgeNavigator, props)))
  const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click())
  const count = () => host.querySelector('[data-testid="navigator-count"]')!.textContent
  const hrefs = () => Array.from(host.querySelectorAll('[data-testid="navigator-notes"] a')).map((a) => a.getAttribute('href'))

  it('renders the given notes without a request, with the three action links', async () => {
    await render({ connected: true, initial: browseNotes([NOTES[5], note('03-areas/a b#1.md', 'C# & more')]) })
    expect(calls).toEqual([])
    expect(count()).toContain('Showing 2 of 2 matching notes')
    const ask = (t: string, p: string) => '/chat?q=' + encodeURIComponent(`Summarize and connect key insights from: ${t} (${p})`)
    expect(hrefs()).toEqual([
      '/notebook/03-areas/a%20b%231.md', '/learn?topic=C%23%20%26%20more', ask('C# & more', '03-areas/a b#1.md'),
      '/notebook/README.md', '/learn?topic=Read%20me%20first', ask('Read me first', 'README.md'),
    ])
  })
  it('filters on a category, then a tag, then clears', async () => {
    await render({ connected: true, initial: browseNotes(NOTES) })
    await click('[data-category="atomic"]')
    expect(calls.at(-1)).toContain('category=atomic')
    expect(count()).toContain('Showing 1 of 1 matching notes')
    await click('[data-tag="agents"]')
    expect(calls.at(-1)).toContain('tag=agents')
    await click('[data-testid="navigator-clear"]')
    expect(count()).toContain('Showing 4 of 6 matching notes')
  })
  it('loads more after the notes already shown', async () => {
    await render({ connected: true, initial: browseNotes(NOTES, { limit: 4 }) })
    await click('[data-testid="navigator-more"]')
    expect(calls).toEqual(['/api/v1/notebook/browse?' + browseParams({ category: 'all', offset: 4 })])
    expect(count()).toContain('Showing 6 of 6 matching notes')
    expect(host.querySelector('[data-testid="navigator-more"]')).toBeNull()
  })
  it('searches after a pause in typing', async () => {
    await render({ connected: true, initial: browseNotes(NOTES) })
    const input = host.querySelector<HTMLInputElement>('#kn-q')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'retrieval')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(calls).toEqual([])
    await act(async () => { await new Promise((r) => setTimeout(r, 300)) })
    expect(calls).toHaveLength(1)
    expect(count()).toContain('Showing 1 of 1 matching notes')
  })
  it('aborts a superseded request, ignores its late answer, and aborts on leaving', async () => {
    const pending: { signal: AbortSignal; answer: (category: string) => Promise<void> }[] = []
    // This fetch ignores the signal, so only the sequence guard can drop a late answer.
    vi.stubGlobal('fetch', (_: unknown, init: RequestInit) => new Promise<Response>((resolve) => {
      pending.push({
        signal: init.signal!,
        answer: (category) => act(async () => resolve(new Response(JSON.stringify(browseNotes(NOTES, { category })), { status: 200 }))),
      })
    }))
    await render({ connected: true, initial: browseNotes(NOTES) })
    await click('[data-category="atomic"]')
    await click('[data-category="areas"]')
    expect(pending.map((p) => p.signal.aborted)).toEqual([true, false])
    await pending[1].answer('areas')
    await pending[0].answer('atomic')
    expect(host.querySelector('[data-testid="navigator-notes"]')!.textContent).toContain('Platform area')
    expect(host.querySelector('[data-testid="navigator-notes"]')!.textContent).not.toContain('One concept')
    await click('[data-category="repos"]')
    await act(async () => root.unmount())
    expect(pending[2].signal.aborted).toBe(true)
  })
  it('says why when no notebook is connected, and shows no note or count', async () => {
    await render({ connected: false, reason: 'the notebook is not connected: HUB_NOTEBOOK_DIR is not set' })
    expect(host.querySelector('[data-testid="navigator-disconnected"]')!.textContent).toContain('HUB_NOTEBOOK_DIR')
    expect(host.querySelector('li, [data-category]')).toBeNull()
    expect(calls).toEqual([])
  })
  it('shows the same state when the notebook goes away, and no stale notes after a failed filter', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'boom' }), { status: 500 }))
    await render({ connected: true, initial: browseNotes(NOTES) })
    await click('[data-category="atomic"]')
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('boom')
    expect(host.querySelector('li')).toBeNull()
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'the notebook is not connected' }), { status: 503 }))
    await click('[data-category="areas"]')
    expect(host.querySelector('[data-testid="navigator-disconnected"]')).not.toBeNull()
  })
})
