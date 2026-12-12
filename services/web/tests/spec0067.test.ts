// Spec 0067: the side menu in four sections, /work's Program Backlog (its bounded notebook reader, parser, filters and
// panel), the Agent Builder as a centered modal, the Box Builder on /systems, /systems' Connected Systems cards and the
// Pin's geometry and Send to /work. The backlog is a synthetic file written to a temporary notebook for each run, with
// a symlink out of the root and an oversized file beside it; nothing here names a real path, host or person.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadCatalog } from '@/lib/catalog'
import { breadcrumb, buildNav, currentLink } from '@/lib/nav'
import { filterLinks, flattenNav } from '@/lib/palette'
import { localHub, type FactStats, type ProxmoxSnapshot, type RunList, type SnapshotState } from '@/lib/hub'
import { readNotebookBacklog, resetIndex } from '@/lib/notebook'
import {
  BACKLOG_MAX_BYTES, BACKLOG_PAGE, BACKLOG_PATH, NO_FILTER, backlogSummary, bucketOf, filterBacklog, parseBacklog, waveOrder, type BacklogRead,
} from '@/lib/backlog'
import { VPS_APPS, buildSystemsOverview, overviewCounts, scrub, type SystemsInput } from '@/lib/systems-overview'
import { PIN_TASK_API, addPin, formatGeometry, parseGeometry, parsePins, pinTaskBody, pinsBrief, pinsJson, type Pin } from '@/lib/feedback-pins'
import { checkNewTask } from '@/lib/work-board'
import { LABEL_RE, TITLE_MAX } from '@/lib/work-board-catalog'
import type { WbConnector, WorkbenchView } from '@/lib/workbench-catalog'
import { WorkBacklog } from '@/components/WorkBacklog'
import { AgentsStudioClient } from '@/components/AgentsStudioClient'
import { PinFeedbackOverlay } from '@/components/PinFeedbackOverlay'
import Systems from '@/app/systems/page'
import Agents from '@/app/agents/page'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')
/** Private paths, hosts and names that must never appear; built in pieces so this file does not hold them either. */
const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', '\\.' + 'gemini', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+'].join('|'))

// --- 1. the side menu --------------------------------------------------------------------------------------------------------

describe('the side menu in four sections (spec 0067)', () => {
  const nav = buildNav(loadCatalog('catalog'))
  it('has Command, Fleet & Infra, Knowledge and Tools with sixteen links (spec 0076: Loops; IA v3: Library, Memories, Signals), /harness named Architecture', () => {
    expect(nav.sections.map((s) => s.label)).toEqual(['Command', 'Fleet & Infra', 'Knowledge', 'Tools'])
    const links = nav.sections.flatMap((s) => s.links)
    expect(links).toHaveLength(16)
    expect(links.map((l) => l.href)).toEqual(['/', '/work', '/runs', '/loops', '/chat', '/agents', '/systems', '/connect', '/notebook', '/knowledge/library', '/knowledge/memories', '/facts', '/signals', '/studio', '/harness', '/dictionary'])
    const harness = links.find((l) => l.href === '/harness')!
    expect(harness.label).toBe('Architecture')
    expect(harness.hint).toMatch(/harness/i)
  })
  it('keeps Profile out of the side menu, in the top bar\'s account menu, the breadcrumb and the palette', () => {
    expect(nav.sections.flatMap((s) => s.links).map((l) => l.href)).not.toContain('/profile')
    expect(nav.account).toEqual([{ id: 'profile', label: 'Profile', href: '/profile' }])
    expect(breadcrumb(nav, '/profile')).toEqual([{ label: 'Central Hub', href: '/' }, { label: 'Profile' }])
    expect(flattenNav(nav).map((l) => l.href)).toContain('/profile')
    expect(src('src/components/TopBarTools.tsx')).toContain('<Link href="/profile"')
    expect(src('src/components/Shell.tsx')).toContain('<Avatar viewer={viewer} />')
  })
  it('marks Runs on /runs, Loops on /loops (spec 0076), and finds Loops by "loops" and Architecture by "harness"', () => {
    for (const p of ['/runs', '/runs/run-1']) expect(currentLink(nav, p)?.id, p).toBe('runs')
    expect(currentLink(nav, '/loops')?.id).toBe('loops')
    const links = flattenNav(nav)
    expect(filterLinks(links, 'loops').map((l) => l.href)).toEqual(['/loops'])
    expect(filterLinks(links, 'harness').map((l) => l.href)).toEqual(['/harness'])
  })
  it('CI counts the six core links open in the side menu on SSR (spec 0081)', () => {
    expect(src('../../.github/workflows/ci.yml')).toContain('test "$n" -eq 6')
  })
})

// --- 2. the program backlog ------------------------------------------------------------------------------------------------

const item = (id: string, wave: string, status: string, extra: Record<string, unknown> = {}) => ({ id, title: `Item ${id}`, wave, status, repo: 'central-hub-app', owner_gated: false, gate_type: 'ui_realdata', depends_on: [], ...extra })
const BACKLOG = {
  schema_version: 1, objective: 'Ship the hub', updated_at: '2026-12-07T00:45:00Z',
  waves: [{ id: '0A', title: 'Ledger' }, { id: '1', title: 'Facts truth' }, { id: '10', title: 'Later' }, { id: '2', title: 'First screens' }],
  items: [
    item('A-1', '0A', 'done', { pr: 'example/repo#1', status_note: 'merged and verified' }),
    item('A-2', '1', 'merged'),
    item('B-1', '2', 'todo', { depends_on: ['A-1', 'A-2'] }),
    item('B-2', '2', 'review', { repo: 'central-hub' }),
    item('C-1', '10', 'blocked_owner', { owner_gated: true }),
    item('C-2', '10', 'todo', { owner_gated: true }),
    { id: 'D-1', title: 'Bare item' },
    { id: 'D-1', title: 'Duplicate id is dropped' },
    { title: 'No id is dropped' },
    'not an object',
  ],
}

let nb = '', outside = ''
const writeAt = (root: string, rel: string, text: string) => { const p = path.join(root, rel); mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, text) }
beforeAll(() => {
  nb = mkdtempSync(path.join(tmpdir(), 'spec0067-nb-'))
  outside = mkdtempSync(path.join(tmpdir(), 'spec0067-outside-'))
  writeAt(nb, BACKLOG_PATH, JSON.stringify(BACKLOG))
  writeAt(nb, 'data/big.json', `{"items":[],"pad":"${'x'.repeat(BACKLOG_MAX_BYTES)}"}`)
  writeAt(nb, 'data/note.md', '# not json\n')
  writeAt(outside, 'stolen.json', JSON.stringify({ items: [item('X-1', '1', 'todo')] }))
  symlinkSync(path.join(outside, 'stolen.json'), path.join(nb, 'data', 'escape.json'))
  symlinkSync(path.join(nb, BACKLOG_PATH), path.join(nb, 'data', 'inside.json'))
})
afterAll(() => { rmSync(nb, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) })
beforeEach(() => { process.env.HUB_NOTEBOOK_DIR = nb; process.env.HUB_ALLOW_OPEN_DATA = 'yes'; delete process.env.HUB_AUTH; resetIndex() })

describe('readNotebookBacklog: bounded, inside the notebook, never throwing (spec 0067)', () => {
  it('reads the backlog file at its fixed path', () => {
    const r = readNotebookBacklog()
    expect(r.ok).toBe(true)
    expect(r.ok && JSON.parse(r.text).items).toHaveLength(BACKLOG.items.length)
  })
  it('refuses any symlink (inside or outside), absolute paths, climbs, hidden segments and non-JSON files', () => {
    expect(readNotebookBacklog('data/escape.json')).toEqual({ ok: false, reason: 'the program backlog path may not traverse a symlink' })
    expect(readNotebookBacklog('data/inside.json')).toEqual({ ok: false, reason: 'the program backlog path may not traverse a symlink' })
    for (const p of ['/etc/passwd.json', '/' + BACKLOG_PATH, '../outside.json', 'data/../../x.json', '.git/x.json', 'node_modules/x.json', 'data/note.md', '', 'a\0b.json']) {
      const r = readNotebookBacklog(p)
      expect(r.ok, p).toBe(false)
    }
  })
  // Spec 0070 raised the limit from 512 KiB to 2 MiB (the live backlog is near 500 KiB).
  it('refuses a file over 2 MiB rather than cut it', () => {
    expect(BACKLOG_MAX_BYTES).toBe(2 * 1024 * 1024)
    expect(readNotebookBacklog('data/big.json')).toEqual({ ok: false, reason: 'the program backlog file is over 2 MiB' })
  })
  it('says why with no file, no notebook, a missing folder or the notebook closed, and never throws', () => {
    expect(readNotebookBacklog('data/missing.json')).toEqual({ ok: false, reason: 'the notebook has no program backlog file' })
    process.env.HUB_NOTEBOOK_DIR = path.join(nb, 'no-such-folder')
    expect(readNotebookBacklog().ok).toBe(false)
    delete process.env.HUB_NOTEBOOK_DIR
    expect(readNotebookBacklog()).toEqual({ ok: false, reason: 'the notebook is not connected: HUB_NOTEBOOK_DIR is not set' })
    process.env.HUB_NOTEBOOK_DIR = nb; delete process.env.HUB_ALLOW_OPEN_DATA
    expect(readNotebookBacklog()).toMatchObject({ ok: false, reason: expect.stringMatching(/closed/) })
  })
  it('reaches the page through the data client, parsed', async () => {
    const r = await localHub.notebook.backlog()
    expect(r.connected).toBe(true)
    expect(r.connected && r.items.map((i) => i.id)).toEqual(['A-1', 'A-2', 'B-1', 'B-2', 'C-1', 'C-2', 'D-1'])
    delete process.env.HUB_NOTEBOOK_DIR
    expect(await localHub.notebook.backlog()).toEqual({ connected: false, reason: 'the notebook is not connected: HUB_NOTEBOOK_DIR is not set' })
  })
})

describe('parseBacklog, its summary and filters (spec 0067)', () => {
  const read = parseBacklog(JSON.stringify(BACKLOG)) as Extract<BacklogRead, { connected: true }>
  it('keeps each item\'s shown fields, drops a duplicate, an id-less row and a non-object, and degrades missing fields', () => {
    expect(read.connected).toBe(true)
    expect(read.items).toHaveLength(7)
    expect(read.items[0]).toMatchObject({ id: 'A-1', wave: '0A', status: 'done', bucket: 'done', pr: 'example/repo#1', note: 'merged and verified', repo: 'central-hub-app' })
    expect(read.items[2].dependsOn).toEqual(['A-1', 'A-2'])
    expect(read.items[6]).toEqual({ id: 'D-1', title: 'Bare item', wave: '', status: 'unknown', bucket: 'open', repo: '', owner: '', ownerGated: false, gate: '', group: '', dependsOn: [], pr: '', doneWhen: '', note: '' })
    expect(read.updatedAt).toBe('2026-12-07T00:45:00Z')
    expect(read.objective).toBe('Ship the hub')
  })
  it('buckets closed, owner-gated and open work, owner gates included', () => {
    // Spec 0070: merged is its own bucket (awaiting proof), never done.
    expect(['done', 'merged', 'verified'].map((s) => bucketOf(s))).toEqual(['done', 'merged', 'done'])
    expect(bucketOf('blocked_owner')).toBe('owner')
    expect(bucketOf('todo', true)).toBe('owner')
    expect(bucketOf('done', true)).toBe('done')
    expect(bucketOf('review')).toBe('open')
  })
  it('orders waves naturally and counts each one, a wave with no item left out', () => {
    expect(['10', '2', '0B', '1', '0A'].sort(waveOrder)).toEqual(['0A', '0B', '1', '2', '10'])
    expect(read.waves).toEqual([
      { id: '0A', title: 'Ledger', total: 1, done: 1 }, { id: '1', title: 'Facts truth', total: 1, done: 0 },
      { id: '2', title: 'First screens', total: 2, done: 0 }, { id: '10', title: 'Later', total: 2, done: 0 },
    ])
  })
  it('sums total, done, open, waiting on owner and the completion share', () => {
    // Spec 0070: verified done and merged apart; the share counts verified done only.
    expect(backlogSummary(read.items)).toEqual({ total: 7, done: 1, merged: 1, open: 3, owner: 2, active: 6, percent: 14 })
    expect(backlogSummary([])).toEqual({ total: 0, done: 0, merged: 0, open: 0, owner: 0, active: 0, percent: 0 })
  })
  it('filters by status bucket, wave, repo and every search word', () => {
    expect(filterBacklog(read.items, NO_FILTER)).toHaveLength(7)
    expect(filterBacklog(read.items, { ...NO_FILTER, bucket: 'owner' }).map((i) => i.id)).toEqual(['C-1', 'C-2'])
    expect(filterBacklog(read.items, { ...NO_FILTER, wave: '2', repo: 'central-hub' }).map((i) => i.id)).toEqual(['B-2'])
    expect(filterBacklog(read.items, { ...NO_FILTER, q: 'merged VERIFIED' }).map((i) => i.id)).toEqual(['A-1'])
    expect(filterBacklog(read.items, { ...NO_FILTER, q: 'nothing-like-this' })).toEqual([])
  })
  it('says why for bad JSON, a non-object or no items list', () => {
    expect(parseBacklog('{')).toEqual({ connected: false, reason: 'the program backlog file is not valid JSON' })
    expect(parseBacklog('[]')).toEqual({ connected: false, reason: 'the program backlog file is not an object' })
    expect(parseBacklog('{"meta":{}}')).toEqual({ connected: false, reason: 'the program backlog file has no items list' })
    expect(parseBacklog('{"items":[]}')).toMatchObject({ connected: true, items: [], waves: [] })
  })
})

describe('/work\'s Program Backlog panel (spec 0067)', () => {
  // Spec 0070: the KPIs count verified done and merged apart, the table opens on the active view (6 of 7 here: all but
  // the one verified done) with its view pills, and the panel moved above the live board.
  it('draws the KPI bar, the wave pills, the filters and the table, above the live board', () => {
    const h = html(createElement(WorkBacklog, { read: parseBacklog(JSON.stringify(BACKLOG)) }))
    expect(h).toContain('data-testid="work-backlog"')
    expect(h).toContain('Program Backlog')
    for (const [k, v] of [['Total items', 7], ['Verified done', 1], ['Merged (awaiting proof)', 1], ['Open', 3], ['Waiting on owner', 2], ['Verified complete', '14%']]) expect(h).toContain(`<dt>${k}</dt><dd>${v}</dd>`)
    expect(h.match(/class="bl-wave"/g)).toHaveLength(4)
    for (const l of ['All', 'Active / Open', 'Waiting on owner', 'Verified done']) expect(h).toContain(`>${l} <small>`)
    expect(h).toContain('aria-label="Search the backlog"')
    expect(h.match(/<tr class="b-/g)).toHaveLength(6)
    const page = src('src/app/work/page.tsx')
    // Spec 0081: /work unifies live workBoardView() tasks and hub().notebook.backlog() inside HubWorkManager.
    expect(page).toContain('workBoardView()')
    expect(page).toContain('hub().notebook.backlog()')
    expect(page).toContain('<HubWorkManager')
  })
  it('draws at most one page of rows, with Show more', () => {
    const many = { items: Array.from({ length: BACKLOG_PAGE + 7 }, (_, i) => item(`N-${i}`, '1', 'todo')) }
    const h = html(createElement(WorkBacklog, { read: parseBacklog(JSON.stringify(many)) }))
    expect(h.match(/<tr class="b-/g)).toHaveLength(BACKLOG_PAGE)
    expect(h).toContain('Show more (7 left)')
  })
  it('says honestly when no backlog file is mounted', () => {
    const h = html(createElement(WorkBacklog, { read: { connected: false, reason: 'the notebook has no program backlog file' } }))
    expect(h).toContain('data-testid="work-backlog"')
    expect(h).toContain('<strong>No program backlog.</strong> the notebook has no program backlog file.')
    expect(h).not.toContain('bl-kpis')
  })
})

// --- 3. the Agent Builder modal, 4. the Box Builder on /systems ------------------------------------------------------------

const WB: WorkbenchView = { state: 'on', canWrite: true, agents: [], providers: [], models: [], usage: null, connectors: [], notes: {} } as unknown as WorkbenchView

describe('the Agent Builder as a centered modal (spec 0067)', () => {
  it('opens as a modal dialog over a backdrop, not a right-hand drawer', () => {
    const h = html(createElement(AgentsStudioClient, { view: WB, sheets: [], sheetsNote: null, initialNew: true }))
    expect(h).toContain('<div class="wb-scrim"></div><div class="wb-center" data-testid="agent-builder-modal"><section class="wb-dialog" role="dialog" aria-modal="true" aria-labelledby="wb-new-title">')
    expect(h).toContain('aria-label="Close"')
    expect(h).not.toContain('wb-slide')
  })
  it('is centered, at most 780px wide and 88vh tall, its body scrolling inside it', () => {
    const css = src('src/styles/app.css')
    expect(css).toMatch(/\.wb-center \{[^}]*position: fixed; inset: 0;[^}]*align-items: center; justify-content: center;/)
    expect(css).toMatch(/\.wb-dialog \{[^}]*width: min\(780px, 100%\); max-height: 88vh; overflow: hidden;/)
    expect(css).toMatch(/\.wb-dialog > \.wb-sb \{[^}]*overflow-y: auto;/)
    const c = src('src/components/AgentsStudioClient.tsx')
    expect(c).toContain("if (e.key === 'Escape') onClose()")
    expect(c).toContain('onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}')
  })
})

describe('the Box Builder on /systems, out of /agents (spec 0067)', () => {
  it('/agents has no Box Builder view and links to /systems; an old ?view=boxes link is sent there', async () => {
    const h = html(createElement(AgentsStudioClient, { view: WB, sheets: [], sheetsNote: null }))
    expect(h).not.toContain('aria-label="Box Builder and templates"')
    expect(h).toContain('data-testid="agents-boxes-link"')
    expect(h).toContain('Manage container boxes &amp; templates on Systems →')
    await expect(Agents({ searchParams: Promise.resolve({ view: 'boxes' }) })).rejects.toMatchObject({ digest: expect.stringContaining('/systems#systems-box-builder') })
    // Spec 0076: /harness' link to the Box Builder is the control-plane map's Agent boxes card.
    expect(src('src/lib/control-plane.ts')).toContain("href: '/systems#systems-box-builder'")
  })
  it('/systems shows the Connected Systems cards, the Proxmox racks and the Box Builder, read-only with loop control off', async () => {
    delete process.env.LOOP_ENGINE_API_URL
    process.env.HUB_FEED_DIR = path.join(nb, 'no-feed')
    try {
      const h = html(await Systems())
      expect(h).toContain('data-testid="systems-overview"')
      expect(h.match(/data-system="/g)).toHaveLength(8)
      expect(h).toContain('data-testid="systems-box-builder"')
      expect(h).toContain('id="systems-box-builder"')
      expect(h).toContain('aria-label="Box Builder and templates"')
      expect(h.indexOf('systems-overview')).toBeLessThan(h.indexOf('id="proxmox"'))
      expect(h.indexOf('id="proxmox"')).toBeLessThan(h.indexOf('systems-box-builder'))
      expect(h).not.toMatch(LEAK)
    } finally { delete process.env.HUB_FEED_DIR }
  })
})

// --- 5. the Connected Systems cards ---------------------------------------------------------------------------------------

const conn = (over: Partial<WbConnector>): WbConnector => ({
  id: 'c', name: 'c', kind: 'git_forge', endpoint_url: 'https://192.0.2.7:8443/api', access_mode: 'read_only', secret_ref: null, key_hint: null, enabled: true, notes: '',
  status: 'connected', last_latency_ms: 12, last_checked_at: '2026-12-07T01:00:00Z', has_secret_ref: false, version: 1, updated_at: '2026-12-07T01:00:00Z', secret_status: 'not_required', ...over,
})
const OFF: SystemsInput = {
  inCluster: false, loopConfigured: false,
  workbench: { state: 'off', agents: null, connectors: null, notes: {} },
  runs: { available: false, reason: 'loop_schema_unavailable', detail: 'the runs cannot be read' } as unknown as RunList,
  proxmox: { connected: false, reason: 'no Proxmox snapshot has been delivered to the app yet' },
  facts: { available: false, reason: 'the fact graph is not connected' },
  vault: { state: 'off', status: null, note: null }, paperclip: { state: 'off', status: null, note: null },
}
const SNAP: SnapshotState<{ snapshot: ProxmoxSnapshot }> = { connected: true, snapshot: { generatedAt: '2026-12-07T01:00:00Z', ageSeconds: 120, stale: false, partial: false, resources: [
  { type: 'node', id: 'node/pve', name: 'pve', node: 'pve', status: 'online', cpu: 0.1, maxcpu: 8, mem: 1, maxmem: 2, disk: 1, maxdisk: 2, uptime: 10 },
  { type: 'qemu', id: 'qemu/100', name: 'vm-a', node: 'pve', status: 'running', cpu: 0.1, maxcpu: 2, mem: 1, maxmem: 2, disk: 1, maxdisk: 2, uptime: 10 },
  { type: 'lxc', id: 'lxc/101', name: 'ct-b', node: 'pve', status: 'stopped', cpu: null, maxcpu: 1, mem: null, maxmem: 1, disk: null, maxdisk: 1, uptime: null },
] } }
const LIVE: SystemsInput = {
  inCluster: true, loopConfigured: true,
  workbench: { state: 'on', agents: [], notes: {}, connectors: [
    conn({ id: 'gh', name: 'GitHub', kind: 'git_forge' }), conn({ id: 'hub-mcp', name: 'hub-mcp', kind: 'mcp_server', status: 'not_tested', last_checked_at: null }),
    conn({ id: 'pc', name: 'Paperclip on the VPS', kind: 'paperclip', status: 'unreachable' }), conn({ id: 'or', name: 'OmniRoute gateway', kind: 'mcp_server', status: 'connected' }),
  ] },
  runs: { available: true, filters: { status: null }, limit: 50, count: 3, truncated: false, runs: [{ status: 'RUNNING' }, { status: 'WAITING_CHILDREN' }, { status: 'DELIVERED' }] } as unknown as RunList,
  proxmox: SNAP,
  facts: { available: true, entities: 1204, evidence: 10, facts: 3000, active_facts: 2876, superseded_facts: 124, by_trust: {} } as unknown as FactStats,
  vault: { state: 'on', status: { backend: 'openbao', writable: true, refs: ['vault:providers/a', 'vault:connectors/b'] }, note: null },
  paperclip: { state: 'on', status: { enabled: false, proxy: { configured: true, hosts: 1 }, c1_egress: { status: 'reachable', reason: '' }, actions: [], connectors: [] }, note: null },
}

describe('/systems\' Connected Systems cards (spec 0067)', () => {
  it('has the eight systems in order', () => {
    expect(buildSystemsOverview(OFF).map((c) => c.label)).toEqual(['c1 Cluster', 'Proxmox', 'facts-db', 'hub-mcp', 'loop-engine', 'OpenBao', 'GitHub', 'App VPS'])
    expect(VPS_APPS.map((a) => a.label)).toEqual(['Paperclip', 'OmniRoute', 'OpenClaw', 'Hermes'])
  })
  it('with nothing set up, every card is off or not read, with its reason and no made-up number', () => {
    const cards = buildSystemsOverview(OFF)
    const by = Object.fromEntries(cards.map((c) => [c.id, c]))
    expect(cards.every((c) => c.state === 'off')).toBe(true)
    expect(by.proxmox).toMatchObject({ badge: 'Not configured', detail: 'no Proxmox snapshot has been delivered to the app yet.', facts: [] })
    expect(by['facts-db']).toMatchObject({ badge: 'Unavailable', facts: [] })
    expect(by['loop-engine']).toMatchObject({ badge: 'Control off', detail: 'LOOP_ENGINE_API_URL is not set.', facts: [] })
    expect(by.openbao.badge).toBe('Control off')
    expect(by.github.badge).toBe('Not read')
    expect(by.vps.facts.map((f) => f.value)).toEqual(['not read', 'not read', 'not read', 'not read'])
    expect(by.c1).toMatchObject({ badge: 'Not in a cluster', facts: [{ label: 'Runtime', value: 'local process' }, { label: 'loop-engine', value: 'not configured' }] })
    expect(overviewCounts(cards)).toEqual({ live: 0, configured: 0, degraded: 0, off: 8 })
  })
  it('live, each card says what this request read', () => {
    const by = Object.fromEntries(buildSystemsOverview(LIVE).map((c) => [c.id, c]))
    expect(by.c1).toMatchObject({ state: 'live', badge: 'In cluster' })
    expect(by.proxmox).toMatchObject({ state: 'live', badge: 'Live feed', facts: [{ label: 'Nodes', value: '1' }, { label: 'Guests running', value: '1 / 2' }] })
    expect(by['facts-db']).toMatchObject({ state: 'live', facts: [{ label: 'Entities', value: '1,204' }, { label: 'Active facts', value: '2,876' }] })
    expect(by['hub-mcp']).toMatchObject({ state: 'configured', badge: 'Configured · not tested', facts: [{ label: 'Tools', value: '37 (23 read-only)' }] })
    expect(by['loop-engine']).toMatchObject({ state: 'live', badge: 'Reachable', facts: [{ label: 'Active runs', value: '2' }, { label: 'Runs', value: '3' }] })
    expect(by.openbao).toMatchObject({ state: 'live', badge: 'OpenBao live', facts: [{ label: 'Writable', value: 'yes' }, { label: 'Secrets', value: '2' }] })
    expect(by.github).toMatchObject({ state: 'live', badge: 'Connected' })
    expect(by.vps).toMatchObject({ state: 'live', badge: '2 of 4 linked', detail: 'Paperclip adapter off; vps-egress proxy configured.' })
    expect(by.vps.facts).toEqual([{ label: 'Paperclip', value: 'Configured' }, { label: 'OmniRoute', value: 'Connected' }, { label: 'OpenClaw', value: 'Not linked' }, { label: 'Hermes', value: 'Not linked' }])
  })
  it('marks a stale feed, a local vault, a failing connector and an unreachable loop-engine honestly', () => {
    const by = Object.fromEntries(buildSystemsOverview({
      ...LIVE,
      proxmox: { connected: true, snapshot: { ...(SNAP as { snapshot: ProxmoxSnapshot }).snapshot, stale: true, ageSeconds: 9000 } },
      vault: { state: 'on', status: { backend: 'k8s-secret', writable: false, refs: [] }, note: null },
      workbench: { ...LIVE.workbench, agents: null, notes: { agents: 'loop-engine at http://198.51.100.3:8090 did not answer' }, connectors: [conn({ kind: 'git_forge', status: 'auth_required' })] },
    }).map((c) => [c.id, c]))
    expect(by.proxmox).toMatchObject({ state: 'degraded', badge: 'Stale feed', detail: 'Snapshot 2.5 h old.' })
    expect(by.openbao).toMatchObject({ state: 'configured', badge: 'Local · k8s-secret' })
    expect(by.github).toMatchObject({ state: 'degraded', badge: 'Auth required' })
    expect(by['loop-engine']).toMatchObject({ state: 'degraded', badge: 'Unreachable', detail: 'loop-engine at [address] did not answer.' })
    expect(by.c1.state).toBe('degraded')
  })
  it('never shows an address, bare hostname, secret, connector name or endpoint, or private path', () => {
    expect(scrub('see https://host.example:8443/x and 192.0.2.20:22 or 2001:db8::1:2 now')).toBe('see [address] and [address] or [address] now')
    expect(scrub('loopback ::1 or fe80::1 failed at /etc/passwd and /secret')).toBe('loopback [address] or [address] failed at [path] and [path]')
    expect(scrub('host.internal:8090 failed with token=abc12345 and Bearer secret99 on db.example.org')).toBe('[address] failed with [redacted] and [redacted] on [host]')
    expect(scrub('read at 2026-12-07T01:00:00Z')).toBe('read at 2026-12-07T01:00:00Z')
    const unknownVault = buildSystemsOverview({ ...LIVE, vault: { state: 'on', status: { backend: 'secret-host.internal' as unknown as 'openbao', writable: false, refs: [] }, note: null } }).find((c) => c.id === 'openbao')!
    expect(unknownVault.badge).toBe('Local · local')
    expect(unknownVault.detail).not.toContain('secret-host')
    const all = JSON.stringify(buildSystemsOverview({ ...LIVE, proxmox: { connected: false, reason: 'feed at 203.0.113.9 missing' } }))
    expect(all).not.toMatch(LEAK)
    expect(all).not.toMatch(/192\.0\.2|203\.0\.113|https?:\/\/|Paperclip on the VPS|OmniRoute gateway/)
  })
})

// --- 6. the Pin's geometry and Send to /work --------------------------------------------------------------------------------

const GEOM = { w: 412, h: 88, x: 240, y: 312, fontSize: '14px', color: 'rgb(226, 232, 236)', background: 'rgb(26, 34, 39)', testid: 'work-backlog' }
const base = { route: '/work', selector: '[data-testid="work-backlog"]', label: '/work · [work-backlog]', fx: 0.25, fy: 0.5, px: 300, py: 400 }

describe('the Pin\'s geometry and Send to /work (spec 0067)', () => {
  const pins = addPin([], { ...base, note: 'make the KPI bar sticky', severity: 'Fix', geom: GEOM }, new Date('2026-12-07T02:00:00Z'))
  it('formats the box, place, font size, colours and test id on one line', () => {
    expect(formatGeometry(GEOM)).toBe('412×88 at (240, 312) · 14px · rgb(226, 232, 236) on rgb(26, 34, 39) · [work-backlog]')
    expect(formatGeometry({ ...GEOM, background: '', testid: null })).toBe('412×88 at (240, 312) · 14px · rgb(226, 232, 236)')
    expect(formatGeometry(undefined)).toBe('')
  })
  it('keeps the geometry through storage, checked: whole pixels, no negative size, garbage dropped', () => {
    expect(parsePins(JSON.stringify(pins))[0].geom).toEqual(GEOM)
    expect(parseGeometry({ w: 10.6, h: -3, x: 1.4, y: 2, fontSize: 'x'.repeat(90), color: 'red\nblue', background: 1, testid: '' })).toEqual({ w: 11, h: 0, x: 1, y: 2, fontSize: 'x'.repeat(60), color: 'red blue', background: '', testid: null })
    for (const g of [null, 'x', [], { w: 'a', h: 1, x: 1, y: 1 }, { w: 1, h: 1, x: Infinity, y: 1 }]) expect(parseGeometry(g)).toBeUndefined()
    const old = parsePins(JSON.stringify([{ ...pins[0], geom: undefined }]))[0]
    expect('geom' in old).toBe(false)
  })
  it('adds the geometry to the Markdown brief and the JSON', () => {
    expect(pinsBrief(pins)).toContain('   Geometry: 412×88 at (240, 312) · 14px · rgb(226, 232, 236) on rgb(26, 34, 39) · [work-backlog]')
    expect(JSON.parse(pinsJson(pins)).pins[0].geom).toEqual(GEOM)
  })
  it('builds a /work task the task route accepts: title, Markdown description with route, selector, geometry and note', () => {
    const body = pinTaskBody(pins[0])
    expect(body).toMatchObject({ title: 'Fix: make the KPI bar sticky (/work)', priority: 'p1', status: 'ready', labels: ['feedback', 'pin:fix'] })
    for (const line of ['Visual feedback pin 1 on `/work`.', '- **Note:** make the KPI bar sticky', '- **Selector:** `[data-testid="work-backlog"]`', '- **Geometry:** 412×88 at (240, 312)', '- **Click:** 25% across, 50% down the element']) {
      expect(body.description).toContain(line)
    }
    expect(() => checkNewTask(body as unknown as Record<string, unknown>)).not.toThrow()
    for (const l of body.labels) expect(LABEL_RE.test(l)).toBe(true)
    const long = pinTaskBody({ ...pins[0], note: 'x'.repeat(280), severity: 'Idea' } as Pin)
    expect(long.title.length).toBeLessThanOrEqual(TITLE_MAX)
    expect(long.priority).toBe('p3')
    expect(() => checkNewTask(long as unknown as Record<string, unknown>)).not.toThrow()
    const hostile = pinTaskBody({ ...pins[0], note: 'click [here](https://evil.example) <script>x</script> `code`', label: '<b>box</b>' } as Pin)
    expect(hostile.description).toContain('\\[here\\](https://evil.example) \\<script\\>x\\</script\\> \\`code\\`')
    expect(hostile.description).toContain('\\<b\\>box\\</b\\>')
  })
  it('posts only to the app\'s own task route, on a click, and is off with a reason when this viewer may not create a task', () => {
    expect(PIN_TASK_API).toBe('/api/v1/workbench/tasks')
    expect(src('src/app/api/v1/workbench/tasks/route.ts')).toContain('export async function POST')
    const c = src('src/components/PinFeedbackOverlay.tsx')
    expect(c).toContain("send<{ task: { id: string } }>('POST', PIN_TASK_API, pinTaskBody(p))")
    expect(c).toContain('disabled={!canSendTasks ||')
    expect(c).toContain('Send to /work needs loop control on and an admin signed in')
    expect(c).toContain('Copy Markdown')
    expect(c).toContain('Copy JSON')
    expect(src('src/app/layout.tsx')).toContain('canSendTasks={canSendTasks}')
    expect(html(createElement(PinFeedbackOverlay, { canSendTasks: false }))).toContain('data-testid="pin-toggle"')
  })
})

// --- 7. rules -----------------------------------------------------------------------------------------------------------------

describe('spec 0067\'s rules', () => {
  it('adds no package and names no hex colour, private host, path or person in its files', () => {
    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'pg', 'react', 'react-dom', 'yaml'])
    const files = ['src/lib/backlog.ts', 'src/lib/systems-overview.ts', 'src/lib/nav.ts', 'src/lib/feedback-pins.ts', 'src/components/WorkBacklog.tsx', 'src/components/PinFeedbackOverlay.tsx',
      'src/app/systems/page.tsx', 'src/app/work/page.tsx', 'tests/spec0067.test.ts']
    for (const f of files) {
      if (f.startsWith('src/')) expect(src(f), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src(f), f).not.toMatch(LEAK)
    }
  })
})
