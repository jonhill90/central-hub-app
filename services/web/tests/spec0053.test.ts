// Spec 0053: honest first screens. The shared illustrated empty state, one breadcrumb and one h1 with its icon per page,
// the wide main column, /loops' menu highlight, the bundled loop graphs drawn on /harness and /runs to any visitor, the
// empty /work board as one panel, the starter blueprints on /agents, the agent identity header, the systems racks, the
// notebook orbit and the guardrails' gauge, each proved here with no database and no loop-engine.
import { afterEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { loadCatalog } from '@/lib/catalog'
import { breadcrumb, buildNav, currentLink, widePage } from '@/lib/nav'
import { BUNDLED_ENTRIES, BUNDLED_GRAPHS, bundledTopology, graphsOrBundled } from '@/lib/bundled-graphs'
import { OPERATIONAL_GRAPHS } from '@/lib/operational-graphs'
import { graphTopology } from '@/lib/loop-control'
import raw from '@/lib/bundled-graphs.json'
import { STARTER_BLUEPRINTS, STARTER_STATUS } from '@/lib/starter-blueprints'
import type { Fact } from '@/lib/hub'
import type { WorkBoardView } from '@/lib/work-board-catalog'
import { EmptyStateVisual } from '@/components/EmptyStateVisual'
import { LoopGraphGallery } from '@/components/LoopGraphGallery'
import { SystemsAgentsMap } from '@/components/SystemsAgentsMap'
import { systemsMapModel } from '@/lib/systems-map'
import { WorkBoardClient } from '@/components/WorkBoardClient'
import { StarterBlueprints } from '@/components/StarterBlueprints'
import { roleOf } from '@/components/RolePictogram'
import { SpendGauge, spendShare } from '@/components/GuardrailVisuals'
import AgentPage from '@/app/agents/[agent]/page'
import AreaPage from '@/app/areas/[area]/page'
import Systems from '@/app/systems/page'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

describe('the shared illustrated empty state (spec 0053)', () => {
  it('draws a picture, a heading, one line and its action', () => {
    const h = html(createElement(EmptyStateVisual, { art: 'runs', title: 'No run yet', text: 'Start one.', action: { href: '/runs', label: 'Start a run' } }))
    expect(h).toContain('data-empty-state="runs"')
    expect(h).toMatch(/<svg viewBox="0 0 120 80" class="es-art" aria-hidden="true">/)
    expect(h).toContain('<h2 class="es-title">No run yet</h2>')
    expect(h).toContain('<p class="es-text muted">Start one.</p>')
    expect(h).toContain('<a class="btn primary sm" href="/runs">Start a run</a>')
  })
  it('replaces every bare dead-text empty state in the app', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(f) ? [p] : [] })
    const src = walk('src').map((f) => readFileSync(f, 'utf8')).join('\n')
    // Rendered text only (a comment may name what it replaced).
    for (const dead of ['>Nothing here.<', '>No run yet.<', '>None to show.<', 'No run matches{', '\'No workbench agents yet.\'']) expect(src, dead).not.toContain(dead)
  })
})

describe('one head, one breadcrumb, the wide column and /loops in the menu (spec 0053)', () => {
  const nav = buildNav(loadCatalog('catalog'))
  it('/loops highlights Loops and its breadcrumb is Central Hub / Loops (its own link since spec 0076)', () => {
    expect(currentLink(nav, '/loops')?.id).toBe('loops')
    expect(breadcrumb(nav, '/loops')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Loops' }])
    expect(currentLink(nav, '/runs/r-1')?.id).toBe('runs')
  })
  it('the graph, board and cockpit pages use main.wide; since spec 0076 every main column is fluid, none capped', () => {
    for (const p of ['/', '/facts', '/agents', '/agents/builder', '/runs', '/loops', '/runs/r-1', '/work', '/harness', '/systems', '/notebook']) expect(widePage(p), p).toBe(true)
    for (const p of ['/chat', '/profile', '/connect', '/dictionary', '/areas/x']) expect(widePage(p), p).toBe(false)
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css).toMatch(/main\.wide \{ max-width: none; \}/)
    expect(css).toMatch(/main h1:has\(> svg\) \{ display: flex; align-items: center;/)
    // Spec 0081: every main column is fluid wide (plus flush on /chat).
    expect(readFileSync('src/components/Shell.tsx', 'utf8')).toContain("<main className={isChatFlush ? 'wide tkr-flush' : 'wide'}>")
  })
  it('no page draws a breadcrumb of its own where the shell has one, and every top page has an h1 with its icon', () => {
    for (const f of ['src/app/systems/page.tsx', 'src/app/areas/[area]/page.tsx', 'src/app/rooms/[room]/page.tsx', 'src/app/agents/[agent]/page.tsx', 'src/app/notebook/page.tsx', 'src/app/notebook/search/page.tsx', 'src/app/runs/[runId]/page.tsx']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/<p><Link href="\/">Hub<\/Link>/)
    }
    for (const f of ['src/app/runs/page.tsx', 'src/app/harness/page.tsx', 'src/app/systems/page.tsx', 'src/app/notebook/page.tsx', 'src/app/profile/page.tsx', 'src/app/areas/[area]/page.tsx', 'src/app/rooms/[room]/page.tsx', 'src/components/CommandCenter.tsx']) {
      const s = readFileSync(f, 'utf8')
      expect(s, f).toContain('wb-page-head')
      expect(s, f).toMatch(/<h1><[A-Z][A-Za-z]+ size=\{24\} aria-hidden="true" \/>/)
    }
  })
})

describe('the bundled loop graphs (spec 0053)', () => {
  it('are all nineteen, each a valid drawing that passes the live answer\'s own check', () => {
    expect(BUNDLED_GRAPHS).toHaveLength(19)
    for (const g of raw.graphs) expect(graphTopology(g), g.name).toEqual(g)
    expect(BUNDLED_ENTRIES.every((g) => g.valid && g.id && g.node_count)).toBe(true)
    for (const name of Object.keys(OPERATIONAL_GRAPHS)) expect(bundledTopology(name), name).not.toBeNull()
    expect(bundledTopology('pr-review-loop.json')?.id).toBe('pr-review-loop/v1')
    // No connection or endpoint is ever copied, only a model alias.
    expect(JSON.stringify(BUNDLED_GRAPHS)).not.toMatch(/"connection"|"adapter"|https?:\/\//)
  })
  it('stand in only when loop-engine\'s list cannot be read', () => {
    expect(graphsOrBundled(null).source).toBe('bundled')
    expect(graphsOrBundled([]).source).toBe('bundled')
    const live = [{ name: 'x.json', valid: true, id: 'x/v1' }]
    expect(graphsOrBundled(live)).toEqual({ graphs: live, source: 'live' })
  })
  it('the gallery draws every graph as a thumbnail with its counts, never "None to show."', () => {
    const h = html(createElement(LoopGraphGallery, { graphs: [...BUNDLED_ENTRIES], source: 'bundled', note: 'Loop control is off.' }))
    expect(h.match(/class="gthumb"/g)).toHaveLength(19)
    expect(h).toContain('bundled with this build')
    expect(h).toMatch(/pr-review-loop\/v1<\/strong>/)
    expect(h).toMatch(/\d+ nodes · \d+ edges/)
    expect(h).toContain('href="/loops?graph=task-dag-execute.json"')  // spec 0076: the full drawing is on /loops
  })
})

describe('the home hero (spec 0053, spec 0066)', () => {
  it('draws the real counts and says "Unavailable" for a count it could not read (spec 0066: the Systems × Agents map took the orbital hologram\'s place)', () => {
    const model = systemsMapModel(BUNDLED_GRAPHS, { graphs: 16, source: 'bundled', tools: 29, facts: 858, notes: null })
    const h = html(createElement(SystemsAgentsMap, { model, events: [], now: Date.parse('2026-12-07T00:00:00Z') }))
    expect(h).toContain('<tspan class="sam-n">858</tspan> facts')
    expect(h).toContain('<tspan class="sam-n">16</tspan> loops')
    expect(h).toContain('<tspan class="sam-n">29</tspan> tools')
    expect(h).toMatch(/aria-label="Notebook: Unavailable notes/)
    expect(h).toContain('href="/facts"')
  })
})

const EMPTY_BOARD: WorkBoardView = { state: 'on', canWrite: true, actor: 'rex', notes: {}, agents: [], board: { tasks: [], count: 0, total: 0, limit: 200, counts_by_status: { backlog: 0, ready: 0, in_progress: 0, review: 0, blocked: 0, done: 0, cancelled: 0 } } }

describe('the empty /work board (spec 0053)', () => {
  it('is one illustrated panel with ghost lanes, the night-shift strip and New Task, not six "Nothing here." columns', () => {
    const h = html(createElement(WorkBoardClient, { view: EMPTY_BOARD }))
    expect(h).toContain('data-empty-state="board"')
    expect(h).toContain('No task yet')
    expect(h.match(/class="wk-ghost-lane/g)).toHaveLength(6)
    expect(h).toContain('data-night-shift="idle"')
    expect(h.match(/New Task<\/button>/g)?.length).toBeGreaterThanOrEqual(2)
    expect(h).not.toContain('Nothing here.')
    expect(h).not.toContain('class="wk-col')
  })
})

describe('the /agents starter blueprints (spec 0053)', () => {
  it('are planner, reviewer and builder, each a ghost card marked not yet activated, with its role and capabilities', () => {
    expect(STARTER_BLUEPRINTS.map((b) => b.id)).toEqual(['planner', 'reviewer', 'builder', 'researcher', 'synthesizer', 'operator'])
    const h = html(createElement(StarterBlueprints, { why: 'No workbench agent yet.' }))
    expect(h.match(new RegExp(STARTER_STATUS, 'g'))).toHaveLength(6)
    for (const b of STARTER_BLUEPRINTS) {
      expect(h).toContain(`data-blueprint="${b.id}"`)
      expect(h).toContain(`class="pill sb-role r-${b.role}">${b.role}</span>`)
      for (const s of b.skills) expect(h).toContain(`<li class="chip">${s}</li>`)
    }
    expect(h).toContain('<code>loop-engine seed-starter</code>')
    // Zero label clipping: no name or chip is cut with an ellipsis in the markup.
    expect(h).not.toContain('…')
  })
  it('a role is read from an agent\'s words', () => {
    expect([roleOf('planner'), roleOf('Code Reviewer'), roleOf('builder'), roleOf('researcher')]).toEqual(['planner', 'reviewer', 'builder', 'agent'])
  })
})

describe('/agents/<agent> identity header (spec 0053)', () => {
  afterEach(() => { delete process.env.HUB_ALLOW_OPEN_DATA })
  it('has one h1, the identity header\'s, with a role pictogram, capability tags and a status pill, and no page breadcrumb', async () => {
    const h = renderToStaticMarkup(await AgentPage({ params: Promise.resolve({ agent: 'builder' }), searchParams: Promise.resolve({}) }))
    expect(h.match(/<h1/g)).toHaveLength(1)
    expect(h).toMatch(/<h1 id="agent-id-name">Builder<\/h1>/)
    expect(h).toContain('class="role-pic r-builder"')
    expect(h).toContain('<ul class="cap-chips" aria-label="Capabilities">')
    expect(h).toContain('sheet · meant to be')
    expect(h).not.toContain('class="monogram"')
    expect(h).not.toContain('<a href="/">Hub</a>')
  })
})

describe('/areas and /systems empty branches (spec 0053)', () => {
  it('an area with no room says so with a picture instead of a blank grid', async () => {
    const c = loadCatalog('catalog')
    const empty = c.areas.find((a) => !c.rooms.some((r) => r.area === a.id))
    const area = empty ?? c.areas[0]
    const h = renderToStaticMarkup(await AreaPage({ params: Promise.resolve({ area: area.id }) }))
    expect(h).toContain('wb-page-head')
    if (empty) expect(h).toContain('No room in this area yet')
    else expect(h).toContain('class="grid"')
  })
  it('/systems with no snapshot is a dashed rack awaiting the live host probe', async () => {
    const before = process.env.HUB_FEED_DIR
    process.env.HUB_FEED_DIR = '/nonexistent-feed-dir'
    process.env.HUB_ALLOW_OPEN_DATA = 'yes'
    try {
      const h = renderToStaticMarkup(await Systems())
      expect(h).toContain('data-empty-state="rack"')
      expect(h).toContain('Awaiting live host probe')
      expect(h).toMatch(/<h1><svg[^>]*lucide-server/)
    } finally {
      if (before === undefined) delete process.env.HUB_FEED_DIR; else process.env.HUB_FEED_DIR = before
      delete process.env.HUB_ALLOW_OPEN_DATA
    }
  })
})

const fact = (subject: string, predicate: string, object: string): Fact => ({
  fact_id: `${subject}/${predicate}`, subject_id: subject, predicate, object_value: object, trust_grade: 'sourced', evidence_id: 'e',
  valid_from: '2026-01-01T00:00:00Z', valid_to: null, recorded_at: '2026-01-01T00:00:00Z', superseded_at: null, superseded_by: null,
  evidence: { evidence_id: 'e', source_kind: 'notebook', source_ref: 'x', sha256: null, retrieved_at: '2026-01-01T00:00:00Z' } as unknown as Fact['evidence'],
})

describe('the guardrails\' gauge (spec 0053; spec 0066 took out the /notebook orbit card for the vault graph)', () => {
  it('the gauge shows a share only when both the spend and a cap are known', () => {
    expect(spendShare('0.50', 2)).toBe(0.25)
    expect(spendShare('5', 2)).toBe(1)
    expect(spendShare(null, 2)).toBeNull()
    expect(spendShare('1', null)).toBeNull()
    expect(html(createElement(SpendGauge, { spent: null, cap: null, known: false }))).toContain('usage not read')
    expect(html(createElement(SpendGauge, { spent: '0.00', cap: null, known: true }))).toContain('no daily cap set')
    expect(html(createElement(SpendGauge, { spent: '1.00', cap: 4, known: true }))).toContain('25%')
  })
})
