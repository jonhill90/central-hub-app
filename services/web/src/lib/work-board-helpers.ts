// Pure filtering, sorting, and board-transition helpers for /work (HubWorkManager).
// Dependency-free so both client components and Vitest unit suites can import directly.

export type WorkTaskStatus = 'open' | 'in_progress' | 'merged' | 'blocked_owner' | 'done'
export type WorkTaskPriority = 'P0' | 'P1' | 'P2' | 'P3'

export interface ManagedTask {
  id: string
  title: string
  status: WorkTaskStatus
  wave: string
  labels?: string[]
  priority: WorkTaskPriority
  assignee: string
  pr?: string | null
  doneWhen?: string
  notes?: string
  hasProof?: boolean
  /** The loop run this task is linked to (work board `run_id`), when it has one. */
  runId?: string | null
  source?: 'api' | 'backlog' | 'local'
  version?: number
  updatedAt?: string
}

export const WORK_PRIORITIES: readonly WorkTaskPriority[] = ['P0', 'P1', 'P2', 'P3']

export const WORK_STATUS_ORDER: readonly WorkTaskStatus[] = [
  'open',
  'in_progress',
  'merged',
  'blocked_owner',
  'done',
]

export const WORK_COLUMNS: ReadonlyArray<{
  id: WorkTaskStatus
  label: string
  dot: string
}> = [
  { id: 'open', label: 'Backlog / Open', dot: 'var(--muted)' },
  { id: 'in_progress', label: 'In Progress', dot: 'var(--info)' },
  { id: 'merged', label: 'Merged · Awaiting Proof', dot: 'var(--warn)' },
  { id: 'blocked_owner', label: 'Waiting on Owner', dot: 'var(--owner-accent)' },
  { id: 'done', label: 'Verified Done', dot: 'var(--accent)' },
]

export type WorkStatusFilter = 'all' | 'active' | WorkTaskStatus
export type WorkPriorityFilter = 'All' | WorkTaskPriority
export type WorkAssigneeFilter = string

export interface WorkFilterState {
  query: string
  waveFilter: string
  statusFilter: WorkStatusFilter
  priorityFilter: WorkPriorityFilter
  assigneeFilter: WorkAssigneeFilter
}

export const DEFAULT_WORK_FILTERS: WorkFilterState = {
  query: '',
  waveFilter: 'All',
  statusFilter: 'active',
  priorityFilter: 'All',
  assigneeFilter: 'All',
}

export type WorkSortField = 'title' | 'status' | 'priority' | 'assignee' | 'updated'
export type WorkSortDirection = 'asc' | 'desc'

export interface WorkSortState {
  field: WorkSortField
  direction: WorkSortDirection
}

export const DEFAULT_WORK_SORT: WorkSortState = {
  field: 'priority',
  direction: 'asc',
}

export function isUnassignedValue(assignee: string): boolean {
  const clean = assignee.trim().toLowerCase()
  return clean === '' || clean === 'unassigned'
}

export function hasActiveWorkFilters(f: WorkFilterState): boolean {
  return (
    f.query.trim().length > 0 ||
    f.waveFilter !== DEFAULT_WORK_FILTERS.waveFilter ||
    f.statusFilter !== DEFAULT_WORK_FILTERS.statusFilter ||
    f.priorityFilter !== DEFAULT_WORK_FILTERS.priorityFilter ||
    f.assigneeFilter !== DEFAULT_WORK_FILTERS.assigneeFilter
  )
}

export function matchesCommonFilters(
  task: ManagedTask,
  f: Pick<WorkFilterState, 'query' | 'waveFilter' | 'priorityFilter' | 'assigneeFilter'>,
): boolean {
  if (f.waveFilter !== 'All' && task.wave !== f.waveFilter) return false
  if (f.priorityFilter !== 'All' && task.priority !== f.priorityFilter) return false
  if (f.assigneeFilter !== 'All') {
    if (f.assigneeFilter === 'Unassigned') {
      if (!isUnassignedValue(task.assignee)) return false
    } else if (task.assignee.trim().toLowerCase() !== f.assigneeFilter.trim().toLowerCase()) {
      return false
    }
  }
  const q = f.query.trim().toLowerCase()
  if (q && !`${task.id} ${task.title} ${task.wave} ${task.assignee} ${task.priority}`.toLowerCase().includes(q)) {
    return false
  }
  return true
}

export function filterManagedTasks(tasks: readonly ManagedTask[], f: WorkFilterState): ManagedTask[] {
  return tasks.filter((t) => {
    if (!matchesCommonFilters(t, f)) return false
    if (f.statusFilter === 'active' && t.status === 'done') return false
    if (f.statusFilter !== 'all' && f.statusFilter !== 'active' && t.status !== f.statusFilter) return false
    return true
  })
}

/**
 * Computes the cards and total matching count for a Kanban column in Board view.
 * Even when statusFilter === 'active', the Done column still honors query, wave, priority, and assignee filters
 * so search/filter results in the Done column stay truthful.
 */
export function getBoardColumnTasks(
  tasks: readonly ManagedTask[],
  columnId: WorkTaskStatus,
  f: WorkFilterState,
  donePreviewLimit = 10,
): { items: ManagedTask[]; totalMatching: number } {
  if (f.statusFilter === 'active' && columnId === 'done') {
    const matchedDone = tasks.filter((t) => t.status === 'done' && matchesCommonFilters(t, f))
    return {
      items: matchedDone.slice(0, donePreviewLimit),
      totalMatching: matchedDone.length,
    }
  }
  const matched = filterManagedTasks(tasks, f).filter((t) => t.status === columnId)
  return {
    items: matched,
    totalMatching: matched.length,
  }
}

export function collectAssigneeFilterOptions(
  tasks: readonly ManagedTask[],
  agents: ReadonlyArray<{ agent_id: string }> = [],
): string[] {
  const byLower = new Map<string, string>()
  for (const a of agents) {
    const trimmed = a.agent_id.trim()
    if (!trimmed || isUnassignedValue(trimmed)) continue
    const key = trimmed.toLowerCase()
    if (!byLower.has(key)) byLower.set(key, trimmed)
  }
  for (const t of tasks) {
    const trimmed = t.assignee.trim()
    if (!trimmed || isUnassignedValue(trimmed)) continue
    const key = trimmed.toLowerCase()
    if (!byLower.has(key)) byLower.set(key, trimmed)
  }
  return Array.from(byLower.values()).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

export function collectAssigneeEditOptions(
  tasks: readonly ManagedTask[],
  agents: ReadonlyArray<{ agent_id: string }> = [],
  defaultAgents: readonly string[] = [],
): string[] {
  const seen = new Set<string>()
  const result: string[] = ['Unassigned']
  seen.add('unassigned')

  const push = (raw: string) => {
    const trimmed = raw.trim()
    if (!trimmed) return
    const key = trimmed.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    result.push(trimmed)
  }

  for (const a of agents) push(a.agent_id)
  for (const d of defaultAgents) push(d)
  for (const t of tasks) push(t.assignee)
  return result
}

export function resolveAssigneeOptionValue(assignee: string, options: readonly string[]): string {
  if (isUnassignedValue(assignee)) return 'Unassigned'
  const lower = assignee.trim().toLowerCase()
  const match = options.find((opt) => opt.toLowerCase() === lower)
  return match ?? assignee
}

export function toggleSortState(current: WorkSortState, field: WorkSortField): WorkSortState {
  if (current.field === field) {
    return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
  }
  return { field, direction: field === 'updated' ? 'desc' : 'asc' }
}

export function getAriaSort(current: WorkSortState, field: WorkSortField): 'ascending' | 'descending' | 'none' {
  if (current.field !== field) return 'none'
  return current.direction === 'asc' ? 'ascending' : 'descending'
}

export function sortManagedTasks(tasks: readonly ManagedTask[], sort: WorkSortState): ManagedTask[] {
  const factor = sort.direction === 'asc' ? 1 : -1
  return [...tasks].sort((a, b) => {
    let cmp = 0
    switch (sort.field) {
      case 'title':
        cmp = a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }) * factor
        break
      case 'status':
        cmp = (WORK_STATUS_ORDER.indexOf(a.status) - WORK_STATUS_ORDER.indexOf(b.status)) * factor
        break
      case 'priority':
        cmp = (WORK_PRIORITIES.indexOf(a.priority) - WORK_PRIORITIES.indexOf(b.priority)) * factor
        break
      case 'assignee': {
        const aUn = isUnassignedValue(a.assignee)
        const bUn = isUnassignedValue(b.assignee)
        if (aUn !== bUn) return aUn ? 1 : -1
        cmp = a.assignee.localeCompare(b.assignee, undefined, { sensitivity: 'base' }) * factor
        break
      }
      case 'updated': {
        const aTime = a.updatedAt ? Date.parse(a.updatedAt) : Number.NaN
        const bTime = b.updatedAt ? Date.parse(b.updatedAt) : Number.NaN
        const aValid = !Number.isNaN(aTime)
        const bValid = !Number.isNaN(bTime)
        if (aValid !== bValid) return aValid ? -1 : 1
        if (aValid && bValid) cmp = (aTime - bTime) * factor
        break
      }
    }
    if (cmp !== 0) return cmp
    return a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' })
  })
}

export type MoveTransitionResult =
  | { allowed: true; taskId: string; fromStatus: WorkTaskStatus; toStatus: WorkTaskStatus }
  | { allowed: false; reason: 'missing_task' | 'same_status' | 'in_flight' }

export function resolveTaskMoveTransition(
  task: ManagedTask | undefined,
  targetStatus: WorkTaskStatus,
  inFlightIds: ReadonlySet<string>,
): MoveTransitionResult {
  if (!task) return { allowed: false, reason: 'missing_task' }
  if (inFlightIds.has(task.id)) return { allowed: false, reason: 'in_flight' }
  if (task.status === targetStatus) return { allowed: false, reason: 'same_status' }
  return { allowed: true, taskId: task.id, fromStatus: task.status, toStatus: targetStatus }
}

export function getAdjacentStatus(status: WorkTaskStatus, delta: -1 | 1): WorkTaskStatus | null {
  const idx = WORK_STATUS_ORDER.indexOf(status)
  if (idx < 0) return null
  const next = idx + delta
  if (next < 0 || next >= WORK_STATUS_ORDER.length) return null
  return WORK_STATUS_ORDER[next]
}

export function formatTaskUpdated(iso?: string): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (Number.isNaN(ts)) return '—'
  return new Date(ts).toISOString().slice(0, 16).replace('T', ' ')
}
