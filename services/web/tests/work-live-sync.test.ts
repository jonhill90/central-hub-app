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
import { HARNESS_URL, LIVE_SYNC_MS, RUNS_URL, mergeFreshTasks, parseHarnesses, parseRuns } from '@/lib/work-live-sync'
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
      const body = url === RUNS_URL ? { available: true, runs: [] }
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
