// IA v3 (PR #110): the Knowledge drawer and its schemaVersion 2 migration, the contextual <LiveLoopOverlay> in /chat and /work,
// the honest /knowledge/* pages, and the visual density gate (UX-01..UX-05) in scripts/realdata_playwright.mjs.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_NAV_GROUPS,
  DEFAULT_NAV_ITEMS,
  DEFAULT_WORKSPACE_DOC,
  LEGACY_V1_NAV_GROUPS,
  LEGACY_V1_NAV_ITEMS,
  findMostSpecificNavItem,
  migrateWorkspaceDoc,
  type HubNavItem,
} from '@/lib/hub-workspace-doc'
import { loadCatalog } from '@/lib/catalog'
import { buildNav } from '@/lib/nav'
import { BUNDLED_ENTRIES, BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import {
  cleanRunId, graphFileForRun, isLiveStatus, loopPillText, overlayView, readRunAnswer, type RunRead,
} from '@/lib/live-loop-overlay'
import {
  LIBRARY_QUERY_MAX, SNIPPET_MAX, checkLibraryQuery, lessonsOut, libraryHitsOut, loadLibraryView, loadMemoriesView, memoryFactsOut,
} from '@/lib/knowledge-control'
import { LiveLoopOverlay, LiveLoopPill } from '@/components/LiveLoopOverlay'
import { KnowledgeDegraded } from '@/components/KnowledgeParts'
import LibraryPage from '@/app/knowledge/library/page'
import MemoriesPage from '@/app/knowledge/memories/page'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')
const ids = (items: readonly HubNavItem[], group: string) => items.filter((i) => i.group === group).map((i) => i.id)

describe('IA v4 Knowledge drawer & five-drawer split (schemaVersion 4)', () => {
  it('holds Notebook, Fact Graph, Library & RAG, Run Memories, Signals Radar and Dictionary; core stays five links', () => {
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(5)
    expect(DEFAULT_NAV_GROUPS.map((g) => g.id)).toEqual(['operations', 'connect', 'knowledge', 'infra', 'developer', 'admin'])
    expect(DEFAULT_NAV_GROUPS.find((g) => g.id === 'knowledge')).toMatchObject({ id: 'knowledge', label: 'Knowledge', icon: 'book' })
    const know = DEFAULT_NAV_ITEMS.filter((i) => i.group === 'knowledge')
    expect(know.map((i) => [i.label, i.href])).toEqual([
      ['Notebook', '/notebook'],
      ['Fact Graph', '/facts'],
      ['Library & RAG', '/knowledge/library'],
      ['Run Memories', '/knowledge/memories'],
      ['Signals Radar', '/signals'],
      ['Dictionary', '/dictionary'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core').map((i) => i.label)).toEqual(['Home', 'Chat', 'Work', 'Agents', 'Studio'])
    expect(ids(DEFAULT_NAV_ITEMS, 'operations')).toEqual(['runs', 'approvals', 'loops'])
    expect(ids(DEFAULT_NAV_ITEMS, 'infra')).toEqual(['systems', 'sandboxes', 'connect-sys'])
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'systems')?.label).toBe('Fleet & Hosts')
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'sandboxes')?.label).toBe('Sandboxes & Boxes')
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'connect-sys')?.label).toBe('Service Integrations')
    expect(ids(DEFAULT_NAV_ITEMS, 'admin')).toEqual(['connect-id'])
    expect(ids(DEFAULT_NAV_ITEMS, 'developer')).toEqual(['architecture', 'developer-api'])
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'architecture')?.label).toBe('System Architecture')
    expect(DEFAULT_NAV_ITEMS.find((i) => i.id === 'connect-id')?.label).toBe('Identity & SSO')
    expect(DEFAULT_NAV_ITEMS.some((i) => i.group === 'build')).toBe(false)
    expect(new Set(DEFAULT_NAV_ITEMS.map((i) => i.id)).size).toBe(DEFAULT_NAV_ITEMS.length)
  })

  it('matches the nested routes most specifically', () => {
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/knowledge/library')?.id).toBe('library')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/knowledge/memories')?.id).toBe('memories')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/loops')?.group).toBe('operations')
  })

  const v1 = (over: Record<string, unknown> = {}) => ({
    schemaVersion: 1, theme: 'github', density: 'compact', navGroups: LEGACY_V1_NAV_GROUPS, navItems: LEGACY_V1_NAV_ITEMS, pages: DEFAULT_WORKSPACE_DOC.pages, ...over,
  })

  it('upgrades an untouched v1 doc to the v4 defaults and keeps theme, density and pages', () => {
    const out = migrateWorkspaceDoc(v1())!
    expect(out.schemaVersion).toBe(5)
    expect(out.navGroups).toEqual(DEFAULT_NAV_GROUPS)
    expect(out.navItems).toEqual(DEFAULT_NAV_ITEMS)
    expect(out.theme).toBe('github')
    expect(out.density).toBe('compact')
    expect(out.pages).toBe(DEFAULT_WORKSPACE_DOC.pages)
  })

  it('keeps custom pages, custom nav items, custom groups and edited default items through the v1->v4 upgrade', () => {
    const custom = { id: 'nav-ops-wall', label: 'Ops Wall', href: '/p/ops-wall', icon: 'layers', group: 'core', pageId: 'page-ops' } satisfies HubNavItem
    const renamedChat = { ...LEGACY_V1_NAV_ITEMS.find((i) => i.id === 'chat')!, label: 'Talk' }
    const hiddenSignals = { ...LEGACY_V1_NAV_ITEMS.find((i) => i.id === 'signals')!, hidden: true }
    const myGroup = { id: 'mine', label: 'Mine', icon: 'star', defaultOpen: true }
    const myItem = { id: 'nav-mine', label: 'Mine A', href: '/p/mine', icon: 'star', group: 'mine' } satisfies HubNavItem
    const pages = [...DEFAULT_WORKSPACE_DOC.pages, { id: 'page-ops', slug: 'ops-wall', name: 'Ops Wall', kind: 'custom' as const, blocks: [] }]
    const items = LEGACY_V1_NAV_ITEMS.map((i) => (i.id === 'chat' ? renamedChat : i.id === 'signals' ? hiddenSignals : i)).concat([custom, myItem])
    const out = migrateWorkspaceDoc(v1({ pages, navItems: items, navGroups: [...LEGACY_V1_NAV_GROUPS, myGroup] }))!
    expect(out.schemaVersion).toBe(5)
    expect(out.pages.map((p) => p.slug)).toContain('ops-wall')
    const byId = new Map(out.navItems.map((i) => [i.id, i]))
    expect(byId.get('nav-ops-wall')).toEqual(custom)
    expect(byId.get('nav-mine')).toEqual(myItem)
    expect(byId.get('chat')).toEqual(renamedChat)
    expect(byId.get('signals')).toEqual(hiddenSignals)
    // untouched defaults move to the v4 definition
    expect(byId.get('loops')).toMatchObject({ label: 'Workflows', group: 'operations' })
    expect(byId.get('facts')).toMatchObject({ label: 'Fact Graph', group: 'knowledge' })
    expect(byId.get('notebook')).toMatchObject({ href: '/notebook', group: 'knowledge' })
    expect(byId.get('connect-sys')).toMatchObject({ label: 'Service Integrations', group: 'infra' })
    expect(byId.get('connect-id')).toMatchObject({ label: 'Identity & SSO', group: 'admin' })
    expect(byId.has('knowledge')).toBe(false)
    expect(byId.get('library')?.href).toBe('/knowledge/library')
    expect(byId.get('memories')?.href).toBe('/knowledge/memories')
    expect(byId.get('approvals')?.href).toBe('/operations/approvals')
    expect(byId.get('connect-harnesses')?.href).toBe('/connect/harnesses')
    expect(byId.get('sandboxes')?.href).toBe('/systems/sandboxes')
    // the custom group stays and Operations + Knowledge are added; Build stays because the edited Signals item still lives in it
    const groupIds = out.navGroups.map((g) => g.id)
    expect(groupIds).toContain('mine')
    expect(groupIds[0]).toBe('operations')
    expect(groupIds).toContain('knowledge')
    expect(groupIds).toContain('build')
  })

  it('keeps the Build drawer while an edited item still lives in it, and never re-adds a default the user deleted', () => {
    const hiddenSignals = { ...LEGACY_V1_NAV_ITEMS.find((i) => i.id === 'signals')!, hidden: true }
    const items = LEGACY_V1_NAV_ITEMS.filter((i) => i.id !== 'dictionary').map((i) => (i.id === 'signals' ? hiddenSignals : i))
    const out = migrateWorkspaceDoc(v1({ navItems: items }))!
    expect(out.navGroups.map((g) => g.id)).toContain('build')
    expect(out.navItems.some((i) => i.id === 'dictionary')).toBe(false)
    expect(out.navItems.find((i) => i.id === 'signals')).toEqual(hiddenSignals)
  })

  it('passes a v4 doc through, and refuses anything that is not a v1..v4 doc with pages', () => {
    const doc = { ...DEFAULT_WORKSPACE_DOC, theme: 'light' as const }
    expect(migrateWorkspaceDoc(doc)).toBe(doc)
    expect(migrateWorkspaceDoc(null)).toBeNull()
    expect(migrateWorkspaceDoc('x')).toBeNull()
    expect(migrateWorkspaceDoc({ schemaVersion: 6, pages: DEFAULT_WORKSPACE_DOC.pages })).toBeNull()
    expect(migrateWorkspaceDoc({ schemaVersion: 1, pages: [] })).toBeNull()
  })

  it('upgrades a remote v1 payload that carries no nav at all to the v4 defaults', () => {
    const out = migrateWorkspaceDoc({ schemaVersion: 1, theme: 'paperclip', density: 'comfortable', pages: DEFAULT_WORKSPACE_DOC.pages })!
    expect(out.navItems).toEqual(DEFAULT_NAV_ITEMS)
    expect(out.navGroups).toEqual(DEFAULT_NAV_GROUPS)
  })

  it('the provider runs the migration for both the stored and the c1 doc, and writes the migrated doc back', () => {
    const provider = src('src/components/studio/HubWorkspaceProvider.tsx')
    expect(provider).toContain('migrateWorkspaceDoc(parsedRaw)')
    expect(provider).toContain('migrateWorkspaceDoc({ ...p, pages })')
    expect(provider).toContain('localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed))')
  })
})

// --- <LiveLoopOverlay> --------------------------------------------------------------------------------------------------

const G = BUNDLED_GRAPHS[0]
const mkRun = (over: Record<string, unknown> = {}) => ({
  run_id: 'r-1', graph_id: G.id, status: 'RUNNING', final_node: null, current_node: G.entry, total_tokens_in: 1, total_tokens_out: 1,
  created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:01:00Z', finished_at: null, receipt_sha256: null, ...over,
})
const mkStep = (node: string, over: Record<string, unknown> = {}) => ({
  step_index: 0, node_id: node, round_num: 1, status: 'ok', verdict: null, tokens_in: 1, tokens_out: 1, receipt_sha256: 'a'.repeat(64), created_at: '2026-12-01T10:00:30Z', ...over,
})
const ready = (run = mkRun(), steps: unknown[] = []): Extract<RunRead, { kind: 'ready' }> =>
  readRunAnswer(true, 200, { available: true, run, steps, steps_total: steps.length, events: [], events_total: 0 }) as Extract<RunRead, { kind: 'ready' }>

describe('live-loop-overlay helpers', () => {
  it('accepts only a valid run id', () => {
    expect(cleanRunId('r-1')).toBe('r-1')
    for (const bad of [null, undefined, '', '../x', 'a b', 'x'.repeat(200), 7]) expect(cleanRunId(bad)).toBeNull()
  })

  it('reads an answer honestly: ready, store off, not found, unreadable', () => {
    expect(ready().kind).toBe('ready')
    expect(readRunAnswer(true, 200, { available: false, reason: 'sign_in_off', detail: 'x' })).toMatchObject({ kind: 'unavailable', note: expect.stringContaining('not connected') })
    expect(readRunAnswer(false, 404, { error: 'no run has this runId' })).toEqual({ kind: 'unavailable', note: 'This run was not found.' })
    expect(readRunAnswer(false, 500, null).kind).toBe('unavailable')
    expect(readRunAnswer(true, 200, 'nope').kind).toBe('unavailable')
    expect(readRunAnswer(true, 200, { available: true, run: { run_id: 1 } }).kind).toBe('unavailable')
  })

  it('finds a run\'s graph file by its id, never an invalid one', () => {
    expect(graphFileForRun(G.id, BUNDLED_ENTRIES)).toBe(G.name)
    expect(graphFileForRun('nope/v1', BUNDLED_ENTRIES)).toBeNull()
    expect(graphFileForRun(G.id, [{ name: G.name, valid: false, id: G.id }])).toBeNull()
  })

  it('marks settled steps with their verdicts and highlights the step a live run is at', () => {
    const second = G.nodes.find((n) => n.id !== G.entry)!.id
    const read = ready(mkRun({ current_node: second }), [mkStep(G.entry, { verdict: 'PASS' }), mkStep('ghost_node', { step_index: 1 })])
    const v = overlayView(read, G)
    expect(v.live).toBe(true)
    expect(v.highlight).toBe(second)
    expect(v.marks[G.entry]).toMatchObject({ tone: 'pass', text: 'PASS' })
    // a step the graph does not have is not counted as settled
    expect(v.verdicts.map((x) => x.node)).toEqual([G.entry])
    expect(v.settled).toBe(1)
    expect(v.total).toBe(G.nodes.length)
    expect(v.headline).toContain(second)
  })

  it('a finished run is not live; a failed step is a fail mark; no topology gives a headline and no count', () => {
    const done = overlayView(ready(mkRun({ status: 'DELIVERED', current_node: undefined, final_node: G.entry }), [mkStep(G.entry, { status: 'error' })]), null)
    expect(done.live).toBe(false)
    expect(done.tone).toBe('ok')
    expect(done.marks[G.entry].tone).toBe('fail')
    expect(done.total).toBe(0)
    expect(isLiveStatus('PAUSED_ASK')).toBe(true)
    expect(isLiveStatus('FAILED')).toBe(false)
    expect(loopPillText({ status: 'RUNNING', current_node: 'build' })).toBe('RUNNING · build')
    expect(loopPillText({ status: 'DELIVERED' })).toBe('DELIVERED')
  })

  it('renders a truthful empty state with links to /loops and /runs when no run is attached, and invents nothing', () => {
    for (const none of [null, undefined, '', '../etc']) {
      const out = html(createElement(LiveLoopOverlay, { runId: none }))
      expect(out).toContain('data-phase="empty"')
      expect(out).toContain('No run is attached yet.')
      expect(out).toContain('href="/loops"')
      expect(out).toContain('href="/runs"')
      expect(out).not.toContain('<svg')
      for (const stub of ['Plan', 'Execute', 'Verify', 'Deliver']) expect(out).not.toContain(`>${stub}<`)
    }
    expect(html(createElement(LiveLoopPill, { runId: null }))).toBe('')
    expect(html(createElement(LiveLoopPill, { runId: 'r-1' }))).toContain('data-testid="live-loop-pill"')
  })

  it('is wired into /chat\'s Loop tab and /work\'s card and inspector, with the 4-badge stub gone', () => {
    const chat = src('src/components/TinkerChat.tsx')
    expect(chat).toContain('<LiveLoopOverlay runId={activeServerThread?.run_id ?? null}')
    expect(chat).not.toContain("['Plan', 'Execute', 'Verify', 'Deliver']")
    expect(chat).not.toContain('19 bundled graphs')
    const work = src('src/components/studio/HubWorkManager.tsx')
    expect(work).toContain('<LiveLoopPill runId={t.runId} />')
    expect(work).toContain('<LiveLoopOverlay runId={selected.runId ?? null}')
    expect(work).toContain('runId: t.run_id')
  })

  it('uses theme tokens only: no hex colour in the overlay, the helpers or the knowledge pages', () => {
    for (const f of [
      'src/components/LiveLoopOverlay.tsx', 'src/lib/live-loop-overlay.ts', 'src/lib/knowledge-control.ts', 'src/components/KnowledgeParts.tsx',
      'src/app/knowledge/library/page.tsx', 'src/app/knowledge/memories/page.tsx',
    ]) expect(src(f), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})

// --- /knowledge/library and /knowledge/memories -------------------------------------------------------------------------

const noCall = (async () => { throw new Error('no call may be made') }) as unknown as typeof fetch
const OFF = { env: {} as Record<string, string | undefined>, fetchFn: noCall }

describe('knowledge reads', () => {
  it('make no call and show no record while loop control is off', async () => {
    expect(await loadLibraryView('anything', () => 'cookie', OFF)).toEqual({ state: 'off', query: null, hits: null, vectorSearchOk: null, note: null })
    const m = await loadMemoriesView('r-1', () => 'cookie', OFF)
    expect(m).toMatchObject({ state: 'off', facts: null, lessons: null, factsTotal: null })
  })

  it('make no call when signed out', async () => {
    const env = { LOOP_ENGINE_API_URL: 'http://loop-engine.invalid' }
    expect((await loadLibraryView('q', () => undefined, { env, fetchFn: noCall })).state).toBe('signed_out')
    expect((await loadMemoriesView(undefined, () => undefined, { env, fetchFn: noCall })).state).toBe('signed_out')
  })

  it('checks a query: trimmed, bounded, no control character', () => {
    expect(checkLibraryQuery('  hello world ')).toBe('hello world')
    for (const bad of ['', '   ', 'x'.repeat(LIBRARY_QUERY_MAX + 1), 'a\u0000b', 5, null]) expect(checkLibraryQuery(bad)).toBeNull()
  })

  it('cuts hits to the shown fields, shortens snippets and leaves out a hit that looks like a credential', () => {
    const hit = (over: Record<string, unknown> = {}) => ({ chunk_id: 1, doc_id: 1, chunk_index: 2, source_ref: 'docs/a.md', content_sha256: 'x', content: 'alpha  beta\n gamma', score: 0.5, fts_score: 0.1, vector_score: null, ...over })
    const out = libraryHitsOut({ hits: [hit(), hit({ content: 'word '.repeat(SNIPPET_MAX) }), hit({ content: 'token sk-abcdefghijklmnopqrstuvwx' })], vector_search_ok: true })!
    expect(out.vectorSearchOk).toBe(true)
    expect(out.hits).toHaveLength(2)
    expect(out.hits[0]).toEqual({ source_ref: 'docs/a.md', chunk_index: 2, score: 0.5, snippet: 'alpha beta gamma' })
    expect(out.hits[1].snippet.length).toBe(SNIPPET_MAX)
    expect(Object.keys(out.hits[0])).not.toContain('content_sha256')
    expect(libraryHitsOut({ hits: 'x' })).toBeNull()
    expect(libraryHitsOut({ hits: [hit({ score: 'high' })] })).toBeNull()
  })

  it('keeps only active, verified (measured or sourced) facts', () => {
    const f = (over: Record<string, unknown>) => ({ fact_id: 'f1', subject: 's', predicate: 'p', object: 'o', trust_grade: 'sourced', evidence_ref: 'e', recorded_at: '2026-12-01T10:00:00Z', active: true, ...over })
    const out = memoryFactsOut({ facts: [f({}), f({ fact_id: 'f2', trust_grade: 'inferred' }), f({ fact_id: 'f3', active: false }), f({ fact_id: 'f4', trust_grade: 'measured_live' }), f({ fact_id: 'f5', object: 7 })] })
    expect(out.map((x) => x.fact_id)).toEqual(['f1', 'f4'])
    expect(memoryFactsOut(null)).toEqual([])
    expect(memoryFactsOut({ facts: [f({}), f({ fact_id: 'f9' })] }, 1)).toHaveLength(1)
  })

  it('reads lessons, and says so when a run has none', () => {
    const l = { lesson_id: 'l1', kind: 'retry', trigger: 'a judge failed', guidance: 'run the check first', provenance: { run_id: 'r-1' } }
    expect(lessonsOut({ lessons: [l] })).toEqual({ lessons: [{ lesson_id: 'l1', kind: 'retry', trigger: 'a judge failed', guidance: 'run the check first' }], note: null })
    expect(lessonsOut({ lessons: [], note: 'the run has not ended' })).toEqual({ lessons: [], note: 'the run has not ended' })
    expect(lessonsOut({ lessons: [] })?.note).toContain('no distilled lessons')
    expect(lessonsOut({})).toBeNull()
  })

  it('/knowledge/library renders the not-connected state with a /connect link and no record while off', async () => {
    const out = html(await LibraryPage({ searchParams: Promise.resolve({ q: 'anything' }) }))
    expect(out).toContain('Library &amp; Context')
    expect(out).toContain('data-testid="knowledge-degraded"')
    expect(out).toContain('Not connected')
    expect(out).toContain('href="/connect"')
    expect(out).not.toContain('<li')
    expect(out).not.toContain('<form')
  })

  it('/knowledge/memories renders the not-connected state with a /connect link and no record while off', async () => {
    const out = html(await MemoriesPage({ searchParams: Promise.resolve({ run: 'r-1' }) }))
    expect(out).toContain('Memories &amp; Distilled Lessons')
    expect(out).toContain('data-testid="knowledge-degraded"')
    expect(out).toContain('href="/connect"')
    expect(out).not.toContain('<li')
    expect(html(createElement(KnowledgeDegraded, { state: 'signed_out' }))).toContain('Signed out.')
  })

  it('the palette nav lists the nested routes', () => {
    const nav = buildNav(loadCatalog('catalog'))
    const hrefs = nav.sections.flatMap((s) => s.links.map((i) => i.href))
    expect(hrefs).toContain('/knowledge/library')
    expect(hrefs).toContain('/knowledge/memories')
  })
})

// --- the visual density gate, as scripts/realdata_playwright.mjs defines it --------------------------------------------------

function loadGate() {
  const mjs = src(path.join('..', '..', 'scripts', 'realdata_playwright.mjs'))
  const body = mjs.slice(mjs.indexOf('// ux-gate:begin'), mjs.indexOf('// ux-gate:end'))
  expect(body.length).toBeGreaterThan(500)
  // eslint-disable-next-line no-new-func
  return new Function(`${body}\nreturn { UX_LIMITS, uxWords, uxProse, uxFirstScreen, uxOverflow, uxKpis, uxAbsence, uxGate }`)() as {
    UX_LIMITS: Record<string, number>
    uxWords: (t: string) => number
    uxProse: (b: { words: number; sample?: string; markdown?: boolean }[]) => { id: string; ok: boolean; violations: unknown[] }
    uxFirstScreen: (h1: boolean | null, named?: Record<string, boolean | null>) => { id: string; ok: boolean; violations: unknown[] }
    uxOverflow: (n: number) => { id: string; ok: boolean; violations: unknown[] }
    uxKpis: (t: { top: number; subtitle_words: number }[]) => { id: string; ok: boolean; violations: { what: string }[] }
    uxAbsence: (degraded: boolean, records: number) => { id: string; ok: boolean; violations: unknown[] }
    uxGate: (raw: Record<string, unknown>) => { ok: boolean; checks: Record<string, { ok: boolean; violations: unknown[] }> }
  }
}

describe('visual density gate UX-01..UX-05', () => {
  const g = loadGate()

  it('has the documented limits', () => {
    expect(g.UX_LIMITS).toMatchObject({ prose_words: 45, kpi_per_row: 4, kpi_subtitle_words: 16 })
    expect(g.uxWords('  one two\nthree ')).toBe(3)
    expect(g.uxWords('')).toBe(0)
  })

  it('UX-01: 45 words pass, 46 fail, markdown and chat prose is exempt', () => {
    expect(g.uxProse([{ words: 45 }]).ok).toBe(true)
    const r = g.uxProse([{ words: 46, sample: 'a wall' }, { words: 400, markdown: true }])
    expect(r.ok).toBe(false)
    expect(r.violations).toEqual([{ words: 46, sample: 'a wall' }])
    expect(g.uxProse([]).ok).toBe(true)
  })

  it('UX-02: the h1 and each named element are on the first screen; a missing one is named', () => {
    expect(g.uxFirstScreen(true, { 'live-loop-overlay': true }).ok).toBe(true)
    const r = g.uxFirstScreen(null, { a: false, b: null })
    expect(r.violations).toEqual([{ what: 'h1', reason: 'missing' }, { what: 'a', reason: 'below the first screen' }, { what: 'b', reason: 'missing' }])
    expect(g.uxFirstScreen(false).ok).toBe(false)
  })

  it('UX-03: zero sideways overflow', () => {
    expect(g.uxOverflow(0).ok).toBe(true)
    expect(g.uxOverflow(1).violations).toEqual([{ overflow_x: 1 }])
  })

  it('UX-04: at most 4 KPI tiles on a row and 16 words in a subtitle', () => {
    const row = (n: number, top = 100, words = 3) => Array.from({ length: n }, (_, i) => ({ top: top + (i % 2), subtitle_words: words }))
    expect(g.uxKpis(row(4)).ok).toBe(true)
    expect(g.uxKpis([...row(4, 100), ...row(4, 300)]).ok).toBe(true)
    expect(g.uxKpis(row(5)).violations).toEqual([{ what: 'row', tiles: 5, top: 100 }])
    expect(g.uxKpis(row(2, 100, 16)).ok).toBe(true)
    expect(g.uxKpis(row(1, 100, 17)).violations[0].what).toBe('subtitle')
    expect(g.uxKpis([]).ok).toBe(true)
  })

  it('UX-05: a page that says it is not connected lists no record', () => {
    expect(g.uxAbsence(true, 0).ok).toBe(true)
    expect(g.uxAbsence(false, 12).ok).toBe(true)
    expect(g.uxAbsence(true, 3).violations).toEqual([{ records: 3 }])
  })

  it('uxGate runs all five over the raw read and the harness records it per route without a new dependency', () => {
    const calm = { prose: [{ words: 10 }], h1_first_screen: true, named_first_screen: {}, overflow_x: 0, kpis: [{ top: 1, subtitle_words: 2 }], degraded: false, records: 5 }
    const ok = g.uxGate(calm)
    expect(ok.ok).toBe(true)
    expect(Object.keys(ok.checks)).toEqual(['UX-01', 'UX-02', 'UX-03', 'UX-04', 'UX-05'])
    const bad = g.uxGate({ ...calm, overflow_x: 8, degraded: true })
    expect(bad.ok).toBe(false)
    expect(bad.checks['UX-03'].ok).toBe(false)
    expect(bad.checks['UX-05'].ok).toBe(false)
    expect(bad.checks['UX-01'].ok).toBe(true)
    const mjs = src(path.join('..', '..', 'scripts', 'realdata_playwright.mjs'))
    expect(mjs).toContain('r.ux = uxGate(await page.evaluate(readUx')
    expect(mjs).not.toMatch(/^import .* from '(?!node:)/m)
  })

  it('the KPI tile carries the attributes the gate reads', () => {
    const b = src('src/components/studio/HubBlockRenderer.tsx')
    expect(b).toContain('data-kpi="tile"')
    expect(b).toContain('data-kpi-subtitle=""')
  })
})
