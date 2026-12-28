// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { HubWorkManager } from '@/components/studio/HubWorkManager'
import { LoopGovernancePanel } from '@/components/LoopGovernancePanel'
import { ParallelExecutionStrip, type ParallelStripProps } from '@/components/studio/ParallelExecutionStrip'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { DEFAULT_WORKSPACE_DOC, migrateWorkspaceDoc } from '@/lib/hub-workspace-doc'
import { loopRules } from '@/lib/loop-governance'
import { ACTIVE_RUNS_URLS, HARNESS_URL, LIVE_SYNC_MS, RUNS_URL, SYNC_TIMEOUT_MS, mergeFreshTasks, parseHarnesses, parseRuns, readRuns } from '@/lib/work-live-sync'
import type { ManagedTask } from '@/lib/work-board-helpers'

// SPEC-0132: the live parallel Kanban and the loop governance rows.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const task = (over: Partial<ManagedTask> = {}): ManagedTask => ({
  id: 'task-1', title: 'One', status: 'open', wave: 'Board', priority: 'P1', assignee: 'builder', source: 'api', version: 2, updatedAt: 'a', ...over,
})

describe('the merge of a fresh board', () => {
  it('keeps unchanged objects, never goes back a version and keeps backlog tasks', () => {
    const kept = task()
    const newer = task({ id: 'task-2', version: 5 })
    const backlog = task({ id: 'CUT-1', source: 'backlog', version: undefined })
    const out = mergeFreshTasks([kept, newer, backlog, task({ id: 'gone' })], [task(), task({ id: 'task-2', version: 4 })])
    expect(out).toHaveLength(3)
    expect(out[0]).toBe(kept)
    expect(out[1]).toBe(newer)
    expect(out[2]).toBe(backlog)
    expect(mergeFreshTasks([kept], [task({ version: 3, status: 'done' })])[0].status).toBe('done')
  })
})

describe('the strip is honest', () => {
  const base: ParallelStripProps = {
    liveSync: true, onToggle: () => {}, onRefresh: () => {}, syncing: false, lastSynced: null, errors: [], boardLive: true,
    harnesses: { state: 'ready', online: [] }, runs: { state: 'ready', active: [], recent: [] },
  }
  const draw = (over: Partial<ParallelStripProps> = {}) => renderToStaticMarkup(createElement(ParallelExecutionStrip, { ...base, ...over }))

  it('tells zero from unreadable', () => {
    expect(draw()).toContain('0 runs active.')
    expect(draw()).toContain('No worker harness is online.')
    const off = draw({ runs: parseRuns({ available: false, detail: 'sign-in is off' }), harnesses: parseHarnesses({ measured: false, reason: 'loop_api_unreachable' }) })
    expect(off).toContain('Runs unavailable: sign-in is off.')
    expect(off).toContain('Harness status unavailable: loop_api_unreachable.')
    expect(off).not.toContain('0 runs active')
  })

  it('links active runs and names online workers only', () => {
    const h = draw({
      runs: parseRuns({ available: true, runs: [{ run_id: 'r-1', graph_id: 'g/v1', status: 'RUNNING' }] }),
      harnesses: parseHarnesses({ measured: true, harnesses: [{ id: 'a', label: 'Alpha', workers_online: 2 }, { id: 'b', label: 'Beta', workers_online: 0 }] }),
    })
    expect(h).toContain('href="/runs/r-1"')
    expect(h).toContain('Alpha: 2 online')
    expect(h).not.toContain('Beta')
  })
})

describe('HubWorkManager live sync', () => {
  let host: HTMLDivElement
  let root: Root
  let calls: string[]
  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement
  const taskReads = () => calls.filter((u) => u.startsWith('/api/v1/workbench/tasks')).length

  beforeEach(() => {
    vi.useFakeTimers()
    calls = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url)
      const body = url.startsWith('/api/v1/runs') ? { available: true, runs: [] }
        : url === HARNESS_URL ? { measured: true, harnesses: [] }
          : { ok: true, result: { tasks: [] } }
      return new Response(JSON.stringify(body), { status: 200 })
    }))
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const mount = async (liveApi: boolean) => {
    await act(async () => { root.render(createElement(HubWorkManager, { initialTasks: [], liveApi, canWrite: liveApi })) })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  }
  const wait = () => act(async () => { await vi.advanceTimersByTimeAsync(LIVE_SYNC_MS) })

  it('is on by default when live, polls every 10 s, and stops when turned off', async () => {
    await mount(true)
    expect((q('work-live-sync') as HTMLInputElement).checked).toBe(true)
    expect(calls).toEqual(expect.arrayContaining([RUNS_URL, HARNESS_URL]))
    expect(taskReads()).toBe(1)
    expect(q('work-last-synced').textContent).toContain('Last synced')
    await wait()
    expect(taskReads()).toBe(2)
    await act(async () => { q('work-live-sync').click() })
    await wait()
    expect(taskReads()).toBe(2)
    await act(async () => { q('work-refresh').click() })
    expect(taskReads()).toBe(3)
  })

  it('does not poll a board that is not live', async () => {
    await mount(false)
    await wait()
    expect(calls.filter((u) => u.startsWith('/api/v1/'))).not.toEqual(expect.arrayContaining([RUNS_URL]))
    expect((q('work-live-sync') as HTMLInputElement).checked).toBe(false)
    expect(q('work-last-synced').textContent).toBe('Task board is not live')
  })
})

describe('loop governance', () => {
  it('lists only topologies with a retry loop, with their declared limits', () => {
    const rules = loopRules(BUNDLED_GRAPHS)
    expect(rules.length).toBeGreaterThan(0)
    expect(rules.map((r) => r.name)).not.toContain('graph-evolve.json')
    const h = renderToStaticMarkup(createElement(LoopGovernancePanel, { graphs: [...BUNDLED_GRAPHS], source: 'bundled' }))
    expect(h).toContain('at most 1 round')
    expect(h).toContain('These are limits, not runs')
  })
})

describe('a saved sidebar', () => {
  const stored = (label: string) => ({
    ...DEFAULT_WORKSPACE_DOC,
    navItems: DEFAULT_WORKSPACE_DOC.navItems.map((i) => (i.id === 'loops' ? { ...i, label } : i)),
  })
  const label = (l: string) => migrateWorkspaceDoc(stored(l))!.navItems.find((i) => i.id === 'loops')!.label

  it('takes the Loops label unless the user renamed it', () => {
    expect(label('Workflows')).toBe('Loops')
    expect(label('My cycles')).toBe('My cycles')
  })
})

describe('a stalled or partial sync', () => {
  let host: HTMLDivElement
  let root: Root
  let mounted: boolean
  let stall: (url: string) => boolean
  let fail: (url: string) => boolean
  let signals: { url: string; signal: AbortSignal }[]
  const q = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLElement
  const label = () => q('work-last-synced').textContent
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const refresh = () => act(async () => { q('work-refresh').click(); await vi.advanceTimersByTimeAsync(0) })
  const taskSignals = () => signals.filter((s) => s.url.startsWith('/api/v1/workbench/tasks'))

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    signals = []
    stall = () => false
    fail = () => false
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      signals.push({ url, signal: init.signal! })
      // A stalled request settles only when its signal aborts, as fetch does.
      if (stall(url)) return new Promise((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
      if (fail(url)) return Promise.resolve(new Response('{"error":"down"}', { status: 500 }))
      const body = url.startsWith('/api/v1/runs') ? { available: true, runs: [] }
        : url === HARNESS_URL ? { measured: true, harnesses: [] }
          : { ok: true, result: { tasks: [] } }
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }))
    }))
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    mounted = false
  })
  afterEach(() => {
    if (mounted) act(() => root.unmount())
    host.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })
  const mount = async () => {
    mounted = true
    await act(async () => { root.render(createElement(HubWorkManager, { initialTasks: [], liveApi: true, canWrite: true })) })
    await advance(0)
  }

  it.each(['/api/v1/workbench/tasks', '/api/v1/runs', '/api/v1/harnesses'])('times out a stalled %s read and syncs again', async (prefix) => {
    stall = (url) => url.startsWith(prefix)
    await mount()
    expect(label()).toBe('Not synced yet')
    await advance(SYNC_TIMEOUT_MS)
    expect(signals.filter((s) => s.url.startsWith(prefix)).every((s) => s.signal.aborted)).toBe(true)
    expect(label()).toContain('Partial sync')
    stall = () => false
    await refresh()
    expect(label()).toBe('Last synced 00:00:08 UTC')
  })

  it('lets a manual refresh replace a sync in flight', async () => {
    stall = () => true
    await mount()
    const first = taskSignals()[0].signal
    stall = () => false
    await refresh()
    expect(first.aborted).toBe(true)
    expect(label()).toBe('Last synced 00:00:00 UTC')
    expect(q('work-refresh').getAttribute('aria-busy')).toBe('false')
    await advance(LIVE_SYNC_MS)
    expect(taskSignals()).toHaveLength(3)
  })

  it('aborts every read in flight on unmount', async () => {
    stall = () => true
    await mount()
    expect(signals).toHaveLength(3 + ACTIVE_RUNS_URLS.length)
    expect(signals.some((s) => s.signal.aborted)).toBe(false)
    act(() => root.unmount())
    mounted = false
    expect(signals.every((s) => s.signal.aborted)).toBe(true)
  })

  it('does not move "Last synced" on a partial sync, and says what failed', async () => {
    await mount()
    expect(label()).toBe('Last synced 00:00:00 UTC')
    fail = (url) => url === HARNESS_URL
    await advance(LIVE_SYNC_MS)
    expect(label()).toBe('Partial sync · 00:00:10 UTC (harnesses unavailable)')
    fail = () => true
    await advance(LIVE_SYNC_MS)
    expect(label()).toBe('Sync failed · 00:00:20 UTC (tasks, runs, harnesses unavailable)')
    fail = () => false
    await advance(LIVE_SYNC_MS)
    expect(label()).toBe('Last synced 00:00:30 UTC')
  })
})

describe('the active-run count', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const run = (run_id: string, status: string) => ({ run_id, graph_id: 'g/v1', status })
  const answer = (by: (url: string) => object) => vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(by(url)), { status: 200 })))

  it('finds an active run that is older than the latest 20', async () => {
    answer((url) => ({
      available: true,
      truncated: url === RUNS_URL,
      runs: url === RUNS_URL ? [run('new', 'DELIVERED')] : url.includes('status=RUNNING') ? [run('old', 'RUNNING')] : [],
    }))
    const read = await readRuns()
    expect(read).toEqual({ state: 'ready', active: [{ runId: 'old', graphId: 'g/v1', status: 'RUNNING' }], recent: [{ runId: 'new', graphId: 'g/v1', status: 'DELIVERED' }], truncated: false })
  })

  it('says when more are active than it lists, and is unavailable if one active read fails', async () => {
    answer((url) => ({ available: true, truncated: url.includes('status=RUNNING'), runs: [] }))
    expect(await readRuns()).toMatchObject({ truncated: true })
    answer((url) => (url.includes('status=PAUSED_ASK') ? { available: false, detail: 'no database' } : { available: true, runs: [] }))
    expect(await readRuns()).toEqual({ state: 'unavailable', reason: 'no database' })
  })
})
