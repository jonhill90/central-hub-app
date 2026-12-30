// Rank #2 vertical slice (/work): Kanban DnD, inline quick-create, inline list edit/sort,
// Priority & Assignee filters, Done-column filter fix, and preserved Spec 0081 contracts.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_WORK_FILTERS,
  DEFAULT_WORK_SORT,
  WORK_COLUMNS,
  collectAssigneeEditOptions,
  collectAssigneeFilterOptions,
  filterManagedTasks,
  formatTaskUpdated,
  getAdjacentStatus,
  getAriaSort,
  getBoardColumnTasks,
  hasActiveWorkFilters,
  resolveAssigneeOptionValue,
  resolveTaskMoveTransition,
  sortManagedTasks,
  toggleSortState,
  type ManagedTask,
} from '@/lib/work-board-helpers'
import { HubWorkManager } from '@/components/studio/HubWorkManager'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const SAMPLE_TASKS: ManagedTask[] = [
  {
    id: 'task-01',
    title: 'Wire drag and drop',
    status: 'open',
    wave: 'Wave 14',
    priority: 'P1',
    assignee: 'builder',
    source: 'api',
    version: 3,
    updatedAt: '2026-12-10T14:30:00Z',
  },
  {
    id: 'task-02',
    title: 'Audit RBAC policies',
    status: 'in_progress',
    wave: 'Wave 14',
    priority: 'P0',
    assignee: 'reviewer',
    source: 'api',
    version: 2,
    updatedAt: '2026-12-10T16:00:00Z',
  },
  {
    id: 'task-03',
    title: 'Verify migration receipt',
    status: 'merged',
    wave: 'Wave 13',
    priority: 'P2',
    assignee: 'Unassigned',
    source: 'api',
    version: 5,
    updatedAt: '2026-12-09T09:15:00Z',
  },
  {
    id: 'task-04',
    title: 'Approve DNS cutover',
    status: 'blocked_owner',
    wave: 'Wave 14',
    priority: 'P0',
    assignee: 'Owner',
    source: 'backlog',
  },
  {
    id: 'task-05',
    title: 'Completed auth smoke test',
    status: 'done',
    wave: 'Wave 14',
    priority: 'P1',
    assignee: 'builder',
    source: 'api',
    version: 4,
    updatedAt: '2026-12-08T11:00:00Z',
  },
  {
    id: 'task-06',
    title: 'Completed backup restore check',
    status: 'done',
    wave: 'Wave 13',
    priority: 'P3',
    assignee: 'Unassigned',
    source: 'api',
    version: 7,
    updatedAt: '2026-12-07T08:00:00Z',
  },
]

describe('Work board Done-column & Priority/Assignee filtering', () => {
  it('respects search query, priority, wave, and assignee filters inside Done column even when statusFilter is active', () => {
    const byQuery = getBoardColumnTasks(SAMPLE_TASKS, 'done', {
      ...DEFAULT_WORK_FILTERS,
      statusFilter: 'active',
      query: 'auth smoke',
    })
    expect(byQuery.totalMatching).toBe(1)
    expect(byQuery.items.map((t) => t.id)).toEqual(['task-05'])

    const noMatchQuery = getBoardColumnTasks(SAMPLE_TASKS, 'done', {
      ...DEFAULT_WORK_FILTERS,
      statusFilter: 'active',
      query: 'nonexistent-token',
    })
    expect(noMatchQuery.totalMatching).toBe(0)
    expect(noMatchQuery.items).toEqual([])

    const byPriority = getBoardColumnTasks(SAMPLE_TASKS, 'done', {
      ...DEFAULT_WORK_FILTERS,
      statusFilter: 'active',
      priorityFilter: 'P3',
    })
    expect(byPriority.totalMatching).toBe(1)
    expect(byPriority.items.map((t) => t.id)).toEqual(['task-06'])

    const byAssignee = getBoardColumnTasks(SAMPLE_TASKS, 'done', {
      ...DEFAULT_WORK_FILTERS,
      statusFilter: 'active',
      assigneeFilter: 'Unassigned',
    })
    expect(byAssignee.totalMatching).toBe(1)
    expect(byAssignee.items.map((t) => t.id)).toEqual(['task-06'])

    const byWave = getBoardColumnTasks(SAMPLE_TASKS, 'done', {
      ...DEFAULT_WORK_FILTERS,
      statusFilter: 'active',
      waveFilter: 'Wave 14',
    })
    expect(byWave.totalMatching).toBe(1)
    expect(byWave.items.map((t) => t.id)).toEqual(['task-05'])
  })

  it('caps Done column preview in active mode while reporting full matching total', () => {
    const manyDone: ManagedTask[] = Array.from({ length: 14 }, (_, idx) => ({
      id: `done-${idx + 1}`,
      title: `Verified item ${idx + 1}`,
      status: 'done',
      wave: 'Wave 14',
      priority: 'P1',
      assignee: 'builder',
    }))
    const res = getBoardColumnTasks(manyDone, 'done', {
      ...DEFAULT_WORK_FILTERS,
      statusFilter: 'active',
      query: 'Verified',
    })
    expect(res.items).toHaveLength(10)
    expect(res.totalMatching).toBe(14)
  })

  it('filters active list tasks by priority, assignee (case-insensitive & Unassigned), and detects active filters', () => {
    expect(hasActiveWorkFilters(DEFAULT_WORK_FILTERS)).toBe(false)
    expect(hasActiveWorkFilters({ ...DEFAULT_WORK_FILTERS, priorityFilter: 'P0' })).toBe(true)
    expect(hasActiveWorkFilters({ ...DEFAULT_WORK_FILTERS, assigneeFilter: 'builder' })).toBe(true)
    expect(hasActiveWorkFilters({ ...DEFAULT_WORK_FILTERS, query: 'rbac' })).toBe(true)
    expect(hasActiveWorkFilters({ ...DEFAULT_WORK_FILTERS, statusFilter: 'all' })).toBe(true)

    const p0Active = filterManagedTasks(SAMPLE_TASKS, {
      ...DEFAULT_WORK_FILTERS,
      priorityFilter: 'P0',
    })
    expect(p0Active.map((t) => t.id)).toEqual(['task-02', 'task-04'])

    const ownerCaseInsensitive = filterManagedTasks(SAMPLE_TASKS, {
      ...DEFAULT_WORK_FILTERS,
      assigneeFilter: 'owner',
    })
    expect(ownerCaseInsensitive.map((t) => t.id)).toEqual(['task-04'])

    const unassignedAll = filterManagedTasks(SAMPLE_TASKS, {
      ...DEFAULT_WORK_FILTERS,
      statusFilter: 'all',
      assigneeFilter: 'Unassigned',
    })
    expect(unassignedAll.map((t) => t.id)).toEqual(['task-03', 'task-06'])
  })

  it('collects deduplicated assignee filter & edit options and resolves select values case-insensitively', () => {
    const filterOpts = collectAssigneeFilterOptions(SAMPLE_TASKS, [
      { agent_id: 'builder' },
      { agent_id: 'planner' },
    ])
    expect(filterOpts).toEqual(['builder', 'Owner', 'planner', 'reviewer'])

    const editOpts = collectAssigneeEditOptions(
      SAMPLE_TASKS,
      [{ agent_id: 'builder' }],
      ['builder', 'owner', 'reviewer'],
    )
    expect(editOpts[0]).toBe('Unassigned')
    expect(editOpts).toContain('owner')
    expect(editOpts.filter((x) => x.toLowerCase() === 'owner')).toHaveLength(1)
    expect(resolveAssigneeOptionValue('Owner', editOpts)).toBe('owner')
    expect(resolveAssigneeOptionValue('', editOpts)).toBe('Unassigned')
  })
})

describe('List view sorting & formatting helpers', () => {
  it('toggles sort direction and reports accessible aria-sort values', () => {
    expect(getAriaSort(DEFAULT_WORK_SORT, 'priority')).toBe('ascending')
    expect(getAriaSort(DEFAULT_WORK_SORT, 'title')).toBe('none')

    const flipped = toggleSortState(DEFAULT_WORK_SORT, 'priority')
    expect(flipped).toEqual({ field: 'priority', direction: 'desc' })
    expect(getAriaSort(flipped, 'priority')).toBe('descending')

    const toUpdated = toggleSortState(flipped, 'updated')
    expect(toUpdated).toEqual({ field: 'updated', direction: 'desc' })
    expect(getAriaSort(toUpdated, 'updated')).toBe('descending')

    const toTitle = toggleSortState(toUpdated, 'title')
    expect(toTitle).toEqual({ field: 'title', direction: 'asc' })
  })

  it('sorts by title, status, priority, assignee, and updated without mutating input', () => {
    const snapshot = SAMPLE_TASKS.map((t) => t.id)

    const byTitleAsc = sortManagedTasks(SAMPLE_TASKS, { field: 'title', direction: 'asc' })
    expect(byTitleAsc.map((t) => t.id)).toEqual(['task-04', 'task-02', 'task-05', 'task-06', 'task-03', 'task-01'])

    const byPriorityAsc = sortManagedTasks(SAMPLE_TASKS, { field: 'priority', direction: 'asc' })
    expect(byPriorityAsc.map((t) => t.priority)).toEqual(['P0', 'P0', 'P1', 'P1', 'P2', 'P3'])

    const byStatusDesc = sortManagedTasks(SAMPLE_TASKS, { field: 'status', direction: 'desc' })
    expect(byStatusDesc[0].status).toBe('done')
    expect(byStatusDesc[byStatusDesc.length - 1].status).toBe('open')

    const byAssigneeAsc = sortManagedTasks(SAMPLE_TASKS, { field: 'assignee', direction: 'asc' })
    expect(byAssigneeAsc.slice(-2).map((t) => t.assignee)).toEqual(['Unassigned', 'Unassigned'])

    const byUpdatedDesc = sortManagedTasks(SAMPLE_TASKS, { field: 'updated', direction: 'desc' })
    expect(byUpdatedDesc.map((t) => t.id)).toEqual(['task-02', 'task-01', 'task-03', 'task-05', 'task-06', 'task-04'])

    const byUpdatedAsc = sortManagedTasks(SAMPLE_TASKS, { field: 'updated', direction: 'asc' })
    expect(byUpdatedAsc.map((t) => t.id)).toEqual(['task-06', 'task-05', 'task-03', 'task-01', 'task-02', 'task-04'])

    expect(SAMPLE_TASKS.map((t) => t.id)).toEqual(snapshot)
    expect(formatTaskUpdated('2026-12-10T14:30:45Z')).toBe('2026-12-10 14:30')
    expect(formatTaskUpdated(undefined)).toBe('—')
    expect(formatTaskUpdated('not-a-date')).toBe('—')
  })
})

describe('Drag/drop & quick-move transition guards', () => {
  it('blocks missing task, same-column drops, and in-flight concurrent drops', () => {
    const task = SAMPLE_TASKS[0]
    expect(resolveTaskMoveTransition(undefined, 'in_progress', new Set())).toEqual({
      allowed: false,
      reason: 'missing_task',
    })
    expect(resolveTaskMoveTransition(task, 'open', new Set())).toEqual({
      allowed: false,
      reason: 'same_status',
    })
    expect(resolveTaskMoveTransition(task, 'in_progress', new Set(['task-01']))).toEqual({
      allowed: false,
      reason: 'in_flight',
    })
    expect(resolveTaskMoveTransition(task, 'in_progress', new Set(['task-02']))).toEqual({
      allowed: true,
      taskId: 'task-01',
      fromStatus: 'open',
      toStatus: 'in_progress',
    })
  })

  it('computes adjacent columns for keyboard step buttons', () => {
    expect(getAdjacentStatus('open', -1)).toBeNull()
    expect(getAdjacentStatus('open', 1)).toBe('in_progress')
    expect(getAdjacentStatus('merged', -1)).toBe('in_progress')
    expect(getAdjacentStatus('merged', 1)).toBe('blocked_owner')
    expect(getAdjacentStatus('done', 1)).toBeNull()
  })
})

describe('HubWorkManager v2 SSR rendering, contracts, and hygiene', () => {
  it('renders DnD cards, quick-move controls, per-column quick-create buttons, and Priority/Assignee filters', () => {
    const markup = html(
      createElement(HubWorkManager, {
        initialTasks: SAMPLE_TASKS,
        liveApi: true,
        canWrite: true,
        agents: [{ agent_id: 'builder', display_name: 'Builder' }],
      }),
    )

    expect(markup).toContain('data-testid="work-sync-mode">Live loop-engine</span>')
    expect(markup).toContain('aria-label="Filter by Priority"')
    expect(markup).toContain('aria-label="Filter by Assignee"')
    expect(markup).toContain('aria-label="Filter by Wave"')
    expect(markup).toContain('draggable="true"')
    expect(markup).toContain('data-column-status="in_progress"')
    expect(markup).toContain('aria-label="Move Wire drag and drop to column"')
    expect(markup).toContain('work-card-step-btn')
    expect(markup).toContain('work-board-col-head')
    expect(markup).toContain('work-board-col-label')
    for (const col of WORK_COLUMNS) {
      expect(markup).toContain(`data-testid="work-col-add-${col.id}"`)
    }
  })

  it('preserves Spec 0081 optimistic locking, in-flight guards, list inline edit/sort, and CSS non-wrap rules', () => {
    const code = src('src/components/studio/HubWorkManager.tsx')
    expect(code).toContain("import { send, sentence } from '@/components/workbench-api'")
    expect(code).toContain("send<WorkTaskWrite>('POST', API, apiPayload)")
    expect(code).toContain("send<WorkTaskWrite>('PATCH', `${API}/${encodeURIComponent(id)}`, apiBody)")
    expect(code).toContain('expected_version: current.version')
    expect(code).toContain('const previousSnapshot: ManagedTask')
    expect(code).toContain('restoreSnapshot()')
    expect(code).toContain('res.status === 409')
    expect(code).toContain('inFlightTasksRef')
    expect(code).toContain('inFlightCreateRef')
    expect(code).toContain('onDragStart')
    expect(code).toContain('onDragOver')
    expect(code).toContain('onDragLeave')
    expect(code).toContain('onDrop')
    expect(code).toContain('work-board-col-drop-active')
    expect(code).toContain('aria-sort={getAriaSort(sort, \'title\')}')
    expect(code).toContain('aria-sort={getAriaSort(sort, \'updated\')}')
    expect(code).toContain('work-list-select')
    expect(code).toContain('e.stopPropagation()')

    const css = src('src/styles/tinker-v2.css')
    expect(css).toContain('.work-board-col-head')
    expect(css).toContain('flex-wrap: nowrap;')
    expect(css).toContain('.work-board-col-drop-active')
    expect(css).toContain('.work-col-quick-create')
    expect(css).toContain('.work-sort-btn')
  })

  it('has zero hex literals in touched src files, zero private leaks, and preserves exact 9 runtime deps', () => {
    const LEAK = new RegExp(
      ['/' + 'Users/', 'agent-' + 'notebook', '~/\\.hermes', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join(
        '|',
      ),
    )
    const files = [
      'src/lib/work-board-helpers.ts',
      'src/components/studio/HubWorkManager.tsx',
      'src/app/work/page.tsx',
      'src/styles/tinker-v2.css',
    ]
    for (const f of files) {
      const content = src(f)
      expect(LEAK.test(content), f).toBe(false)
      expect(content, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@xterm/addon-fit',
      '@xterm/xterm',
      'lucide-react',
      'marked',
      'next',
      'openid-client',
      'pg',
      'react',
      'react-dom',
      'react-grid-layout',
      'yaml',
    ])
  })
})
