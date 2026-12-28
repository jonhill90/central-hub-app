'use client'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Filter,
  GripVertical,
  Kanban,
  Layers,
  List,
  ListChecks,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react'
import {
  ACTOR_RE,
  LABEL_RE,
  type BoardAgent,
  type Priority,
  type TaskStatus,
  type WorkTask,
  type WorkTaskList,
  type WorkTaskWrite,
} from '@/lib/work-board-catalog'
import {
  DEFAULT_WORK_FILTERS,
  DEFAULT_WORK_SORT,
  WORK_COLUMNS,
  WORK_PRIORITIES,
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
  type WorkAssigneeFilter,
  type WorkFilterState,
  type WorkPriorityFilter,
  type WorkSortField,
  type WorkSortState,
  type WorkStatusFilter,
  type WorkTaskPriority,
  type WorkTaskStatus,
} from '@/lib/work-board-helpers'
import { send, sentence } from '@/components/workbench-api'
import { LIVE_SYNC_MS, mergeFreshTasks, readHarnesses, readRuns, withTimeout, type HarnessRead, type RunsRead } from '@/lib/work-live-sync'
import { ParallelExecutionStrip, type PartialSync } from './ParallelExecutionStrip'
import { LiveLoopOverlay, LiveLoopPill } from '@/components/LiveLoopOverlay'

export type { ManagedTask }

const API = '/api/v1/workbench/tasks'
const STORAGE_KEY = 'central_hub_work_tasks_overrides_v1'
const DRAG_MIME = 'application/x-central-hub-task-id'

const COLUMNS = WORK_COLUMNS

export type CanonicalBoardStatus = 'open' | 'in_progress' | 'review' | 'blocked' | 'done' | 'cancelled'

type HubTask = ManagedTask & { canonicalStatus?: CanonicalBoardStatus }

export function toApiStatus(status: ManagedTask['status'] | CanonicalBoardStatus, forCreate = false): TaskStatus {
  if (status === 'in_progress') return 'in_progress'
  if (status === 'review' || status === 'merged') return 'review'
  if (status === 'blocked' || status === 'blocked_owner') return 'blocked'
  if (status === 'cancelled') return 'cancelled'
  if (status === 'done') return forCreate ? 'backlog' : 'done'
  return 'backlog'
}

export function fromApiStatus(status: TaskStatus): CanonicalBoardStatus {
  if (status === 'cancelled') return 'cancelled'
  if (status === 'done') return 'done'
  if (status === 'review') return 'review'
  if (status === 'blocked') return 'blocked'
  if (status === 'in_progress') return 'in_progress'
  return 'open'
}

function toBoardStatus(canonical: CanonicalBoardStatus): WorkTaskStatus {
  if (canonical === 'review') return 'merged'
  if (canonical === 'blocked') return 'blocked_owner'
  if (canonical === 'cancelled') return 'done'
  return canonical
}

function toApiPriority(p: ManagedTask['priority']): Priority {
  return p.toLowerCase() as Priority
}

function toApiActor(name: string): string | null {
  const clean = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 64)
  if (!clean || clean === 'unassigned') return null
  return ACTOR_RE.test(clean) ? clean : null
}

function toWaveLabel(wave: string): string[] {
  const trimmed = wave.trim()
  if (!trimmed || trimmed.toLowerCase() === 'board') return []
  const slug = trimmed
    .toLowerCase()
    .replace(/^wave\s*/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 35)
  const candidate = slug ? `wave:${slug}` : ''
  return candidate && LABEL_RE.test(candidate) ? [candidate] : []
}

const DEFAULT_AGENTS = ['builder', 'researcher', 'reviewer', 'operator', 'planner', 'owner']

const PRIORITY_LABELS: Record<WorkTaskPriority, string> = {
  P0: 'P0 · Critical',
  P1: 'P1 · High',
  P2: 'P2 · Normal',
  P3: 'P3 · Later',
}

type Notice = { kind: 'ok' | 'info' | 'error'; text: string } | null

function mapServerTask(t: WorkTask): HubTask {
  const wave = t.labels.find((l) => l.startsWith('wave:'))?.replace(/^wave:/, 'Wave ') || 'Board'
  const canonicalStatus = fromApiStatus(t.status)
  return {
    id: t.id,
    title: t.title,
    status: toBoardStatus(canonicalStatus),
    canonicalStatus,
    wave,
    labels: [...t.labels],
    priority: t.priority.toUpperCase() as ManagedTask['priority'],
    assignee: t.claimed_by || t.assignee_agent_id || 'Unassigned',
    doneWhen: t.acceptance.map((c) => c.text).join('; ') || undefined,
    notes: t.description || undefined,
    hasProof: t.status === 'done',
    source: 'api',
    runId: t.run_id,
    version: t.version,
    updatedAt: t.updated_at,
  }
}

function isOfflineResponse(status: number, reason: string | null): boolean {
  return (
    status === 0 ||
    (status === 503 && reason === 'loop_control_not_configured') ||
    reason === 'loop_api_unreachable'
  )
}

function SortIcon({ sort, field }: { sort: WorkSortState; field: WorkSortField }) {
  if (sort.field !== field) return <ArrowUpDown size={11} className="shrink-0 opacity-45" />
  return sort.direction === 'asc' ? (
    <ArrowUp size={11} className="shrink-0 text-[var(--accent)]" />
  ) : (
    <ArrowDown size={11} className="shrink-0 text-[var(--accent)]" />
  )
}

export function HubWorkManager({
  initialTasks,
  liveApi = false,
  canWrite = false,
  agents = [],
}: {
  initialTasks: ManagedTask[]
  liveApi?: boolean
  canWrite?: boolean
  agents?: BoardAgent[]
}) {
  const [view, setView] = useState<'board' | 'list' | 'roadmap'>('board')
  const [tasks, setTasks] = useState<ManagedTask[]>(initialTasks)
  const [query, setQuery] = useState(DEFAULT_WORK_FILTERS.query)
  const [waveFilter, setWaveFilter] = useState(DEFAULT_WORK_FILTERS.waveFilter)
  const [statusFilter, setStatusFilter] = useState<WorkStatusFilter>(DEFAULT_WORK_FILTERS.statusFilter)
  const [priorityFilter, setPriorityFilter] = useState<WorkPriorityFilter>(DEFAULT_WORK_FILTERS.priorityFilter)
  const [assigneeFilter, setAssigneeFilter] = useState<WorkAssigneeFilter>(DEFAULT_WORK_FILTERS.assigneeFilter)
  const [sort, setSort] = useState<WorkSortState>(DEFAULT_WORK_SORT)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [inspectorDraft, setInspectorDraft] = useState<{
    id: string
    title: string
    wave: string
    notes: string
  } | null>(null)
  const [creating, setCreating] = useState(false)
  const [creatingInFlight, setCreatingInFlight] = useState(false)
  const [quickCreateCol, setQuickCreateCol] = useState<WorkTaskStatus | null>(null)
  const [quickCreateTitle, setQuickCreateTitle] = useState('')
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null)
  const [dragOverCol, setDragOverCol] = useState<WorkTaskStatus | null>(null)
  const [inFlightTaskIds, setInFlightTaskIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  const [draft, setDraft] = useState({
    title: '',
    wave: 'Wave 13',
    priority: 'P1' as ManagedTask['priority'],
    assignee: agents[0]?.agent_id || 'builder',
    status: 'open' as ManagedTask['status'],
    doneWhen: '',
  })

  const [liveSync, setLiveSync] = useState(liveApi)
  const [syncing, setSyncing] = useState(false)
  const [lastSynced, setLastSynced] = useState<string | null>(null)
  const [syncErrors, setSyncErrors] = useState<string[]>([])
  const [partialSync, setPartialSync] = useState<PartialSync | null>(null)
  const [harnessRead, setHarnessRead] = useState<HarnessRead>({ state: 'pending' })
  const [runsRead, setRunsRead] = useState<RunsRead>({ state: 'pending' })
  // The sync in flight, so a manual refresh or an unmount can abort it.
  const syncRef = useRef<AbortController | null>(null)
  // Counts local changes; a task read that one overtook is dropped.
  const mutationEpochRef = useRef(0)

  // Synchronous guards prevent double-drop / double-submit races before React commits state.
  const inFlightTasksRef = useRef<Set<string>>(new Set())
  const inFlightCreateRef = useRef(false)

  const syncBusyFlag = () => {
    setBusy(inFlightTasksRef.current.size > 0 || inFlightCreateRef.current)
  }

  const markTaskInFlight = (id: string) => {
    mutationEpochRef.current += 1
    inFlightTasksRef.current.add(id)
    setInFlightTaskIds(Array.from(inFlightTasksRef.current))
    syncBusyFlag()
  }

  const unmarkTaskInFlight = (id: string) => {
    inFlightTasksRef.current.delete(id)
    setInFlightTaskIds(Array.from(inFlightTasksRef.current))
    syncBusyFlag()
  }

  const inFlightSet = useMemo(() => new Set(inFlightTaskIds), [inFlightTaskIds])

  const agentOptions = useMemo(
    () => collectAssigneeEditOptions(tasks, agents, DEFAULT_AGENTS),
    [agents, tasks],
  )

  const assigneeFilterOptions = useMemo(
    () => collectAssigneeFilterOptions(tasks, agents),
    [agents, tasks],
  )

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (!raw) return
      const parsed = JSON.parse(raw) as { custom?: ManagedTask[]; patches?: Record<string, Partial<ManagedTask>> }
      const patches = parsed.patches || {}
      const custom = parsed.custom || []
      const merged = initialTasks.map((t) => (t.source !== 'api' && patches[t.id] ? { ...t, ...patches[t.id] } : t))
      const existingIds = new Set(merged.map((t) => t.id))
      for (const c of custom) {
        if (!existingIds.has(c.id)) merged.unshift(c)
      }
      setTasks(merged)
    } catch {
      /* ignore */
    }
  }, [initialTasks])

  const persistLocalOverlay = (patchId?: string, patch?: Partial<ManagedTask>, added?: ManagedTask) => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      const prev = raw ? (JSON.parse(raw) as { custom?: ManagedTask[]; patches?: Record<string, Partial<ManagedTask>> }) : {}
      const custom = [...(prev.custom || [])]
      const patches = { ...(prev.patches || {}) }
      if (added) custom.unshift(added)
      if (patchId && patch) {
        const cIdx = custom.findIndex((c) => c.id === patchId)
        if (cIdx >= 0) custom[cIdx] = { ...custom[cIdx], ...patch }
        else patches[patchId] = { ...(patches[patchId] || {}), ...patch }
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ custom, patches }))
    } catch {
      /* ignore */
    }
  }

  const saveOverlay = (nextTasks: ManagedTask[], patchId?: string, patch?: Partial<ManagedTask>, added?: ManagedTask) => {
    setTasks(nextTasks)
    persistLocalOverlay(patchId, patch, added)
  }

  const reloadApiTasks = async (): Promise<boolean> => {
    const res = await send<WorkTaskList>('GET', `${API}?limit=200`)
    if (!res.ok) return false
    const fresh = res.result.tasks.map(mapServerTask)
    const freshIds = new Set(fresh.map((t) => t.id))
    setTasks((prev) => [...fresh, ...prev.filter((t) => t.source !== 'api' && !freshIds.has(t.id))])
    return true
  }

  const syncNow = useCallback(async (manual = false) => {
    // A poll waits its turn; a manual refresh replaces whatever is in flight.
    if (syncRef.current && !manual) return
    syncRef.current?.abort()
    const ctrl = new AbortController()
    syncRef.current = ctrl
    setSyncing(true)
    try {
      const epoch = mutationEpochRef.current
      const [taskRes, runs, harnesses] = await Promise.all([
        liveApi ? withTimeout(ctrl.signal, (signal) => send<WorkTaskList>('GET', `${API}?limit=200`, undefined, signal)) : Promise.resolve(null),
        readRuns(ctrl.signal),
        readHarnesses(ctrl.signal),
      ])
      // Replaced or unmounted: this answer is nobody's.
      if (ctrl.signal.aborted) return
      const errors: string[] = []
      const failed: string[] = []
      if (taskRes && !taskRes.ok) { failed.push('tasks'); errors.push(`tasks: ${taskRes.error}`) }
      const overtaken = epoch !== mutationEpochRef.current || inFlightTasksRef.current.size > 0 || inFlightCreateRef.current
      if (taskRes?.ok && !overtaken) {
        const fresh = taskRes.result.tasks.map(mapServerTask)
        setTasks((prev) => mergeFreshTasks(prev, fresh))
      }
      setRunsRead(runs)
      setHarnessRead(harnesses)
      if (runs.state === 'unavailable') { failed.push('runs'); errors.push(`runs: ${runs.reason}`) }
      if (harnesses.state === 'unavailable') { failed.push('harnesses'); errors.push(`harnesses: ${harnesses.reason}`) }
      setSyncErrors(errors)
      // "Last synced" moves only when all three were read and the board was applied.
      const at = new Date().toISOString()
      if (liveApi && failed.length) setPartialSync({ at, failed })
      else if (taskRes?.ok && !overtaken) { setPartialSync(null); setLastSynced(at) }
    } finally {
      if (syncRef.current === ctrl) {
        syncRef.current = null
        setSyncing(false)
      }
    }
  }, [liveApi])

  useEffect(() => () => {
    syncRef.current?.abort()
    syncRef.current = null
  }, [])

  useEffect(() => {
    if (!liveSync) return
    void syncNow()
    const timer = setInterval(() => void syncNow(), LIVE_SYNC_MS)
    return () => clearInterval(timer)
  }, [liveSync, syncNow])

  const updateTask = async (id: string, patch: Partial<ManagedTask>) => {
    if (inFlightTasksRef.current.has(id)) return
    const current = tasks.find((t) => t.id === id)
    if (!current) return

    const previousSnapshot: ManagedTask = {
      ...current,
      labels: current.labels ? [...current.labels] : undefined,
    }

    const restoreSnapshot = () => {
      setTasks((prev) => prev.map((t) => (t.id === id ? previousSnapshot : t)))
      setInspectorDraft((prev) =>
        prev && prev.id === id
          ? {
              id: previousSnapshot.id,
              title: previousSnapshot.title,
              wave: previousSnapshot.wave,
              notes: previousSnapshot.notes || '',
            }
          : prev,
      )
    }

    if (patch.title !== undefined && !patch.title.trim()) {
      restoreSnapshot()
      setNotice({ kind: 'error', text: 'Task title cannot be empty.' })
      return
    }

    const normalizedPatch: Partial<ManagedTask> = {
      ...patch,
      ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
      ...(patch.wave !== undefined ? { wave: patch.wave.trim() || 'Board' } : {}),
    }

    const optimisticPatch: Partial<ManagedTask> = {
      ...normalizedPatch,
      updatedAt: new Date().toISOString(),
    }

    if (current.source === 'api' && typeof current.version === 'number') {
      const apiBody: Record<string, unknown> = { expected_version: current.version }
      if (normalizedPatch.title !== undefined) apiBody.title = normalizedPatch.title
      if (normalizedPatch.status !== undefined) apiBody.status = toApiStatus(normalizedPatch.status)
      if (normalizedPatch.priority !== undefined) apiBody.priority = toApiPriority(normalizedPatch.priority)
      if (normalizedPatch.assignee !== undefined) apiBody.assignee_agent_id = toApiActor(normalizedPatch.assignee)
      if (normalizedPatch.notes !== undefined) apiBody.description = normalizedPatch.notes
      if (normalizedPatch.wave !== undefined) {
        const trimmedWave = normalizedPatch.wave.trim()
        const waveLabels = toWaveLabel(trimmedWave)
        if (trimmedWave && trimmedWave.toLowerCase() !== 'board' && waveLabels.length === 0) {
          restoreSnapshot()
          setNotice({ kind: 'error', text: 'Wave must contain letters or numbers (or use Board to clear).' })
          return
        }
        const nonWaveLabels = (previousSnapshot.labels ?? []).filter((l) => !l.startsWith('wave:'))
        apiBody.labels = [...nonWaveLabels, ...waveLabels]
      }

      if (Object.keys(apiBody).length <= 1) {
        restoreSnapshot()
        return
      }

      markTaskInFlight(id)
      setTasks((prev) => prev.map((t) => (t.id === id ? { ...previousSnapshot, ...optimisticPatch } : t)))
      try {
        const res = await send<WorkTaskWrite>('PATCH', `${API}/${encodeURIComponent(id)}`, apiBody)

        if (res.ok) {
          const updated = mapServerTask(res.result.task)
          setTasks((prev) => prev.map((t) => (t.id === id ? updated : t)))
          setNotice({ kind: 'ok', text: `Saved ${id} to loop-engine (v${res.result.task.version}).` })
          return
        }
        if (res.status === 409) {
          restoreSnapshot()
          const reloaded = await reloadApiTasks()
          if (reloaded) {
            setNotice({ kind: 'error', text: `${id} changed on loop-engine — reloaded latest state.` })
          } else {
            setNotice({ kind: 'error', text: `Could not reload latest task state after conflict (${id}).` })
          }
          return
        }
        if (isOfflineResponse(res.status, res.reason)) {
          persistLocalOverlay(id, optimisticPatch)
          setNotice({ kind: 'info', text: 'loop-engine is offline — saved locally in browser preview only.' })
          return
        }
        restoreSnapshot()
        setNotice({ kind: 'error', text: sentence(res.error) })
      } catch {
        restoreSnapshot()
        setNotice({ kind: 'error', text: `Failed to save ${id} — rolled back local change.` })
      } finally {
        unmarkTaskInFlight(id)
      }
      return
    }

    // Backlog or local preview items: persist locally and explain sync state clearly
    const optimistic = tasks.map((t) => (t.id === id ? { ...previousSnapshot, ...optimisticPatch } : t))
    saveOverlay(optimistic, id, optimisticPatch)
    if (current.source === 'backlog') {
      setNotice({ kind: 'info', text: `Updated ${id} locally (program backlog snapshot; use + New Task to persist on loop-engine).` })
    } else {
      setNotice({ kind: 'info', text: 'loop-engine offline — updated local browser task.' })
    }
  }

  const createTaskWithInput = async (input: {
    title: string
    status: ManagedTask['status']
    priority: ManagedTask['priority']
    assignee: string
    wave: string
    doneWhen?: string
    selectAfterCreate?: boolean
  }): Promise<boolean> => {
    const title = input.title.trim()
    if (!title || inFlightCreateRef.current) return false

    const apiPayload: Record<string, unknown> = {
      title,
      status: toApiStatus(input.status, true),
      priority: toApiPriority(input.priority),
      assignee_agent_id: toApiActor(input.assignee),
      labels: toWaveLabel(input.wave),
      ...(input.doneWhen?.trim() ? { acceptance: [{ text: input.doneWhen.trim().slice(0, 500), done: false }] } : {}),
    }

    mutationEpochRef.current += 1
    inFlightCreateRef.current = true
    setCreatingInFlight(true)
    syncBusyFlag()
    try {
      const res = await send<WorkTaskWrite>('POST', API, apiPayload)

      if (res.ok) {
        let created = mapServerTask(res.result.task)
        let followUpKind: 'ok' | 'error' = 'ok'
        let followUpNotice = `Created task ${created.id} in loop-engine.`
        if (input.status === 'done' && created.status !== 'done') {
          try {
            const closeRes = await send<WorkTaskWrite>('PATCH', `${API}/${encodeURIComponent(created.id)}`, {
              expected_version: res.result.task.version,
              status: 'done',
            })
            if (closeRes.ok) {
              created = mapServerTask(closeRes.result.task)
              followUpNotice = `Created task ${created.id} in Done (v${closeRes.result.task.version}).`
            } else if (closeRes.status === 409) {
              const reloaded = await reloadApiTasks()
              if (!reloaded) setTasks((prev) => [created, ...prev])
              if (input.selectAfterCreate) setSelectedId(created.id)
              setNotice({
                kind: 'error',
                text: reloaded
                  ? `Created task ${created.id}, but marking Done conflicted on loop-engine — reloaded latest state.`
                  : `Created task ${created.id}, but marking Done conflicted and reload failed.`,
              })
              return false
            } else {
              followUpKind = 'error'
              followUpNotice = `Created task ${created.id} in Backlog (could not auto-mark Done: ${sentence(closeRes.error)}).`
            }
          } catch {
            followUpKind = 'error'
            followUpNotice = `Created task ${created.id} in Backlog (network error while marking Done).`
          }
        }
        setTasks((prev) => [created, ...prev])
        if (input.selectAfterCreate) setSelectedId(created.id)
        setNotice({ kind: followUpKind, text: followUpNotice })
        return followUpKind === 'ok'
      }

      if (isOfflineResponse(res.status, res.reason)) {
        const item: ManagedTask = {
          id: `local-${Date.now().toString(36)}`,
          title,
          status: input.status,
          wave: input.wave,
          priority: input.priority,
          assignee: input.assignee,
          doneWhen: input.doneWhen?.trim() || 'Verified with external check receipt',
          hasProof: input.status === 'done',
          source: 'local',
          updatedAt: new Date().toISOString(),
        }
        setTasks((prev) => [item, ...prev])
        persistLocalOverlay(undefined, undefined, item)
        if (input.selectAfterCreate) setSelectedId(item.id)
        setNotice({ kind: 'info', text: 'loop-engine is offline — task saved locally in browser preview only.' })
        return true
      }

      setNotice({ kind: 'error', text: sentence(res.error) })
      return false
    } catch {
      setNotice({ kind: 'error', text: 'Failed to create task — check loop-engine connectivity.' })
      return false
    } finally {
      inFlightCreateRef.current = false
      setCreatingInFlight(false)
      syncBusyFlag()
    }
  }

  const createTask = async () => {
    const ok = await createTaskWithInput({
      title: draft.title,
      status: draft.status,
      priority: draft.priority,
      assignee: draft.assignee,
      wave: draft.wave,
      doneWhen: draft.doneWhen,
      selectAfterCreate: true,
    })
    if (ok) {
      setDraft({ title: '', wave: draft.wave, priority: 'P1', assignee: draft.assignee, status: 'open', doneWhen: '' })
      setCreating(false)
    }
  }

  const openQuickCreate = (colId: WorkTaskStatus) => {
    setQuickCreateCol(colId)
    setQuickCreateTitle('')
  }

  const cancelQuickCreate = () => {
    setQuickCreateCol(null)
    setQuickCreateTitle('')
  }

  const submitQuickCreate = async (colId: WorkTaskStatus) => {
    const ok = await createTaskWithInput({
      title: quickCreateTitle,
      status: colId,
      priority: priorityFilter !== 'All' ? priorityFilter : 'P1',
      assignee: assigneeFilter !== 'All' ? assigneeFilter : draft.assignee,
      wave: waveFilter !== 'All' ? waveFilter : draft.wave,
      selectAfterCreate: false,
    })
    if (ok) {
      setQuickCreateTitle('')
      setQuickCreateCol(null)
    }
  }

  const moveTaskToColumn = async (taskId: string, targetStatus: WorkTaskStatus) => {
    const task = tasks.find((t) => t.id === taskId)
    const transition = resolveTaskMoveTransition(task, targetStatus, inFlightTasksRef.current)
    if (!transition.allowed) return
    await updateTask(transition.taskId, { status: transition.toStatus })
  }

  const clearFilters = () => {
    setQuery(DEFAULT_WORK_FILTERS.query)
    setWaveFilter(DEFAULT_WORK_FILTERS.waveFilter)
    setStatusFilter(DEFAULT_WORK_FILTERS.statusFilter)
    setPriorityFilter(DEFAULT_WORK_FILTERS.priorityFilter)
    setAssigneeFilter(DEFAULT_WORK_FILTERS.assigneeFilter)
  }

  const filterState: WorkFilterState = useMemo(
    () => ({ query, waveFilter, statusFilter, priorityFilter, assigneeFilter }),
    [query, waveFilter, statusFilter, priorityFilter, assigneeFilter],
  )

  const filtersActive = hasActiveWorkFilters(filterState)

  const waves = useMemo(() => {
    const set = new Set(tasks.map((t) => t.wave))
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))]
  }, [tasks])

  const counts = useMemo(() => {
    const cancelled = tasks.filter((t) => (t as HubTask).canonicalStatus === 'cancelled').length
    const done = tasks.filter((t) => t.status === 'done' && (t as HubTask).canonicalStatus !== 'cancelled').length
    const active = tasks.filter((t) => t.status === 'open' || t.status === 'in_progress' || t.status === 'merged').length
    const owner = tasks.filter((t) => t.status === 'blocked_owner').length
    return {
      total: tasks.length,
      done,
      cancelled,
      active,
      owner,
      pct: tasks.length ? Math.round((done / tasks.length) * 100) : 0,
    }
  }, [tasks])

  const filtered = useMemo(() => filterManagedTasks(tasks, filterState), [tasks, filterState])

  const sortedFiltered = useMemo(() => sortManagedTasks(filtered, sort), [filtered, sort])

  const roadmapStats = useMemo(() => {
    const map = new Map<string, { wave: string; total: number; done: number; owner: number; open: number }>()
    for (const t of tasks) {
      const cur = map.get(t.wave) || { wave: t.wave, total: 0, done: 0, owner: 0, open: 0 }
      cur.total += 1
      if (t.status === 'done') cur.done += 1
      else if (t.status === 'blocked_owner') cur.owner += 1
      else cur.open += 1
      map.set(t.wave, cur)
    }
    return Array.from(map.values()).sort((a, b) => a.wave.localeCompare(b.wave, undefined, { numeric: true }))
  }, [tasks])

  const selected = selectedId ? tasks.find((t) => t.id === selectedId) || null : null
  const selectedInFlight = selected ? inFlightSet.has(selected.id) : false

  useEffect(() => {
    if (!selected) {
      setInspectorDraft(null)
      return
    }
    setInspectorDraft({
      id: selected.id,
      title: selected.title,
      wave: selected.wave,
      notes: selected.notes || '',
    })
  }, [selected])

  const activeDraft =
    selected && inspectorDraft && inspectorDraft.id === selected.id
      ? inspectorDraft
      : selected
        ? { id: selected.id, title: selected.title, wave: selected.wave, notes: selected.notes || '' }
        : null

  return (
    <section aria-label="Tasks & Project Management" className="flex flex-col gap-4">
      {/* Header */}
      <header
        style={{
          display: 'flex',
          width: '100%',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px',
          borderBottom: '1px solid var(--border)',
          paddingBottom: '14px',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <ListChecks size={19} className="text-[var(--accent)]" />
            <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.02em', color: 'var(--text)' }}>
              Tasks &amp; Projects
            </h1>
            <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
              {counts.done}/{counts.total} verified ({counts.pct}%)
            </span>
            <span
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]"
              data-testid="work-sync-mode"
            >
              {liveApi ? (canWrite ? 'Live loop-engine' : 'Live (read-only)') : 'Local preview fallback'}
            </span>
          </div>
          <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--muted)' }}>
            Shared task queue, Kanban board, and Wave roadmap across workbench agents and the owner.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5">
            {(
              [
                { id: 'board', label: 'Board', Icon: Kanban },
                { id: 'list', label: 'List', Icon: List },
                { id: 'roadmap', label: 'Waves', Icon: Layers },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setView(id)}
                className={`hub-chip-btn border-0 ${view === id ? 'active' : ''}`}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>

          <button type="button" onClick={() => setCreating(true)} className="hub-btn-primary">
            <Plus size={14} /> New Task
          </button>
        </div>
      </header>

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs"
          style={{
            borderColor:
              notice.kind === 'error'
                ? 'var(--danger)'
                : notice.kind === 'ok'
                  ? 'var(--accent)'
                  : 'var(--info)',
            background:
              notice.kind === 'error'
                ? 'var(--danger-bg)'
                : notice.kind === 'ok'
                  ? 'var(--accent-soft)'
                  : 'var(--info-bg)',
            color: 'var(--text)',
          }}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="hub-icon-btn" aria-label="Dismiss notice">
            <X size={13} />
          </button>
        </div>
      )}

      <ParallelExecutionStrip
        liveSync={liveSync}
        onToggle={setLiveSync}
        onRefresh={() => void syncNow(true)}
        syncing={syncing}
        lastSynced={lastSynced}
        partialSync={partialSync}
        errors={syncErrors}
        harnesses={harnessRead}
        runs={runsRead}
        boardLive={liveApi}
      />

      {/* Filter Bar */}
      <div className="hub-card work-filter-bar">
        <div className="work-filter-left">
          <div className="flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1">
            <Search size={13} className="shrink-0 text-[var(--muted)]" />
            <input
              aria-label="Search tasks"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tasks, IDs, assignees…"
              className="w-full min-w-0 border-0 bg-transparent text-xs text-[var(--text)] outline-none placeholder:text-[var(--muted)] sm:w-48"
            />
          </div>

          <div className="work-filter-pills">
            <Filter size={12} className="shrink-0 text-[var(--muted)]" />
            {(
              [
                { id: 'active', label: `Active & Blocked (${counts.active + counts.owner})` },
                { id: 'all', label: `All (${counts.total})` },
                { id: 'blocked_owner', label: `Needs Decision (${counts.owner})` },
                { id: 'done', label: `Done (${counts.done})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`hub-pill-btn shrink-0 whitespace-nowrap ${statusFilter === opt.id ? 'active' : ''}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="work-filter-controls">
          <select
            aria-label="Filter by Priority"
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as WorkPriorityFilter)}
            className="hub-studio-select"
          >
            <option value="All">All Priorities</option>
            {WORK_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABELS[p]}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Assignee"
            value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
            className="hub-studio-select"
          >
            <option value="All">All Assignees</option>
            <option value="Unassigned">Unassigned</option>
            {assigneeFilterOptions.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by Wave"
            value={waveFilter}
            onChange={(e) => setWaveFilter(e.target.value)}
            className="hub-studio-select"
          >
            {waves.map((w) => (
              <option key={w} value={w}>
                {w === 'All' ? 'All Waves' : w}
              </option>
            ))}
          </select>

          {filtersActive && (
            <button
              type="button"
              onClick={clearFilters}
              data-testid="work-clear-filters"
              className="hub-chip-btn shrink-0 whitespace-nowrap"
            >
              <X size={12} /> Clear filters
            </button>
          )}
        </div>
      </div>

      {/* BOARD VIEW */}
      {view === 'board' && (
        <div className="work-board-grid">
          {COLUMNS.map((col) => {
            const nonCancelledTasks =
              col.id === 'done'
                ? tasks.filter((t) => (t as HubTask).canonicalStatus !== 'cancelled')
                : tasks
            const { items: colItems, totalMatching } = getBoardColumnTasks(nonCancelledTasks, col.id, filterState, 10)
            const canonicalColStatus =
              col.id === 'merged' ? 'review' : col.id === 'blocked_owner' ? 'blocked' : col.id
            const displayColLabel = col.label
            const isDropTarget = dragOverCol === col.id && draggedTaskId !== null
            const prevColId = getAdjacentStatus(col.id, -1)
            const nextColId = getAdjacentStatus(col.id, 1)
            const prevCol = prevColId ? COLUMNS.find((c) => c.id === prevColId) : null
            const nextCol = nextColId ? COLUMNS.find((c) => c.id === nextColId) : null

            return (
              <div
                key={col.id}
                data-column-status={col.id}
                data-canonical-status={canonicalColStatus}
                onDragOver={(e) => {
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'move'
                  if (dragOverCol !== col.id) setDragOverCol(col.id)
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setDragOverCol((prev) => (prev === col.id ? null : prev))
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  const taskId =
                    e.dataTransfer.getData(DRAG_MIME) ||
                    e.dataTransfer.getData('text/plain') ||
                    draggedTaskId
                  setDragOverCol(null)
                  setDraggedTaskId(null)
                  if (!taskId) return
                  void moveTaskToColumn(taskId, col.id)
                }}
                className={`hub-card work-board-col flex flex-col overflow-hidden ${isDropTarget ? 'work-board-col-drop-active' : ''}`}
              >
                <div className="hub-card-head work-board-col-head">
                  <span className="hub-card-title text-xs">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: col.dot }} />
                    <span className="work-board-col-label" title={displayColLabel}>
                      {displayColLabel}
                    </span>
                  </span>
                  <span className="hub-count-badge">{totalMatching}</span>
                </div>

                <div className="flex max-h-[62vh] flex-col gap-2 overflow-y-auto p-2.5">
                  {colItems.map((t) => {
                    const isInFlight = inFlightSet.has(t.id)
                    const isDragging = draggedTaskId === t.id

                    return (
                      <div
                        key={t.id}
                        data-task-id={t.id}
                        draggable={!isInFlight}
                        aria-busy={isInFlight || undefined}
                        onDragStart={(e) => {
                          if (isInFlight) {
                            e.preventDefault()
                            return
                          }
                          e.dataTransfer.setData(DRAG_MIME, t.id)
                          e.dataTransfer.setData('text/plain', t.id)
                          e.dataTransfer.effectAllowed = 'move'
                          setDraggedTaskId(t.id)
                        }}
                        onDragEnd={() => {
                          setDraggedTaskId(null)
                          setDragOverCol(null)
                        }}
                        onClick={() => setSelectedId(t.id)}
                        className={`work-board-card cursor-pointer rounded-lg border p-3 transition-colors ${
                          selectedId === t.id
                            ? 'border-[var(--accent)] bg-[var(--raised)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--surface)]'
                        } ${isDragging ? 'work-board-card-dragging' : ''} ${isInFlight ? 'work-board-card-saving' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-1.5 text-[10.5px] font-mono text-[var(--muted)]">
                          <span className="flex min-w-0 items-center gap-1">
                            <GripVertical size={11} className="shrink-0 opacity-50" aria-hidden="true" />
                            <span className="truncate">{t.id}</span>
                          </span>
                          <span className="shrink-0 rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px]">
                            {t.priority}
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedId(t.id)
                          }}
                          className="mt-1.5 block w-full border-0 bg-transparent p-0 text-left text-xs font-medium leading-snug text-[var(--text)]"
                        >
                          {t.title}
                        </button>

                        <div className="mt-2.5 flex items-center justify-between gap-1 text-[10.5px] text-[var(--muted)]">
                          <span className="truncate rounded bg-[var(--raised)] px-1.5 py-0.5">{t.wave}</span>
                          <span className="flex min-w-0 items-center gap-1">
                            {((t as HubTask).canonicalStatus === 'cancelled' ||
                              (t as HubTask).canonicalStatus === 'review' ||
                              (t as HubTask).canonicalStatus === 'blocked') && (
                              <span
                                data-canonical-status={(t as HubTask).canonicalStatus}
                                className="rounded border border-[var(--border-subtle)] bg-[var(--surface)] px-1.5 py-0.5 font-mono text-[9.5px] text-[var(--text)]"
                              >
                                {(t as HubTask).canonicalStatus}
                              </span>
                            )}
                            <span className="truncate">{t.assignee}</span>
                          </span>
                        </div>

                        {t.runId && (
                          <div className="mt-2">
                            <LiveLoopPill runId={t.runId} />
                          </div>
                        )}

                        <div
                          className="work-card-quick-move"
                          onClick={(e) => e.stopPropagation()}
                          onDragStart={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            className="work-card-step-btn"
                            disabled={!prevCol || isInFlight}
                            aria-label={prevCol ? `Move ${t.title} to ${prevCol.label}` : 'At first column'}
                            title={prevCol ? `Move to ${prevCol.label}` : undefined}
                            onClick={() => prevCol && void moveTaskToColumn(t.id, prevCol.id)}
                          >
                            <ChevronLeft size={12} />
                          </button>

                          <select
                            aria-label={`Move ${t.title} to column`}
                            className="work-card-move-select"
                            disabled={isInFlight}
                            value={t.status}
                            onChange={(e) => void moveTaskToColumn(t.id, e.target.value as WorkTaskStatus)}
                          >
                            {COLUMNS.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            className="work-card-step-btn"
                            disabled={!nextCol || isInFlight}
                            aria-label={nextCol ? `Move ${t.title} to ${nextCol.label}` : 'At last column'}
                            title={nextCol ? `Move to ${nextCol.label}` : undefined}
                            onClick={() => nextCol && void moveTaskToColumn(t.id, nextCol.id)}
                          >
                            <ChevronRight size={12} />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                  {colItems.length === 0 && (
                    <div className="py-6 text-center text-[11px] text-[var(--muted)] opacity-70">No items</div>
                  )}
                  {col.id === 'done' && totalMatching > colItems.length && (
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter('done')
                        setView('list')
                      }}
                      className="hub-chip-btn justify-center text-[11px]"
                    >
                      View all {totalMatching} verified items →
                    </button>
                  )}
                </div>

                {/* Inline Per-Column Quick-Create */}
                <div className="work-col-quick-create">
                  {quickCreateCol === col.id ? (
                    <div className="flex flex-col gap-1.5">
                      <input
                        autoFocus
                        type="text"
                        className="hub-studio-input w-full text-xs"
                        disabled={creatingInFlight}
                        value={quickCreateTitle}
                        onChange={(e) => setQuickCreateTitle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault()
                            void submitQuickCreate(col.id)
                          } else if (e.key === 'Escape') {
                            e.preventDefault()
                            cancelQuickCreate()
                          }
                        }}
                        placeholder={`Add to ${col.label}…`}
                        aria-label={`New task title for ${col.label}`}
                      />
                      <div className="flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={cancelQuickCreate}
                          className="hub-chip-btn text-[11px]"
                          aria-label="Cancel quick create"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={creatingInFlight || !quickCreateTitle.trim()}
                          onClick={() => void submitQuickCreate(col.id)}
                          className="hub-btn-primary text-[11px]"
                        >
                          {creatingInFlight ? 'Adding…' : 'Add'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      data-testid={`work-col-add-${col.id}`}
                      onClick={() => openQuickCreate(col.id)}
                      className="work-col-add-btn"
                      aria-label={`Add task to ${col.label}`}
                    >
                      <Plus size={12} /> Add
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* LIST VIEW */}
      {view === 'list' && (
        <div className="hub-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10.5px] uppercase tracking-wider text-[var(--muted)]">
                  <th className="px-4 py-2.5 font-medium">ID</th>
                  <th className="px-4 py-2.5 font-medium" aria-sort={getAriaSort(sort, 'title')}>
                    <button
                      type="button"
                      onClick={() => setSort((prev) => toggleSortState(prev, 'title'))}
                      className="work-sort-btn"
                    >
                      <span>Title</span>
                      <SortIcon sort={sort} field="title" />
                    </button>
                  </th>
                  <th className="px-4 py-2.5 font-medium">Wave</th>
                  <th className="px-4 py-2.5 font-medium" aria-sort={getAriaSort(sort, 'status')}>
                    <button
                      type="button"
                      onClick={() => setSort((prev) => toggleSortState(prev, 'status'))}
                      className="work-sort-btn"
                    >
                      <span>Status</span>
                      <SortIcon sort={sort} field="status" />
                    </button>
                  </th>
                  <th className="px-4 py-2.5 font-medium" aria-sort={getAriaSort(sort, 'priority')}>
                    <button
                      type="button"
                      onClick={() => setSort((prev) => toggleSortState(prev, 'priority'))}
                      className="work-sort-btn"
                    >
                      <span>Priority</span>
                      <SortIcon sort={sort} field="priority" />
                    </button>
                  </th>
                  <th className="px-4 py-2.5 font-medium" aria-sort={getAriaSort(sort, 'assignee')}>
                    <button
                      type="button"
                      onClick={() => setSort((prev) => toggleSortState(prev, 'assignee'))}
                      className="work-sort-btn"
                    >
                      <span>Assignee</span>
                      <SortIcon sort={sort} field="assignee" />
                    </button>
                  </th>
                  <th className="px-4 py-2.5 font-medium" aria-sort={getAriaSort(sort, 'updated')}>
                    <button
                      type="button"
                      onClick={() => setSort((prev) => toggleSortState(prev, 'updated'))}
                      className="work-sort-btn"
                    >
                      <span>Updated</span>
                      <SortIcon sort={sort} field="updated" />
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {sortedFiltered.slice(0, 120).map((t) => {
                  const isInFlight = inFlightSet.has(t.id)
                  const assigneeSelectVal = resolveAssigneeOptionValue(t.assignee, agentOptions)

                  return (
                    <tr
                      key={t.id}
                      onClick={() => setSelectedId(t.id)}
                      className={`cursor-pointer transition-colors hover:bg-[var(--surface-subtle)] ${isInFlight ? 'opacity-70' : ''}`}
                    >
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-[var(--muted)]">{t.id}</td>
                      <td className="px-4 py-2.5 font-medium text-[var(--text)]">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            setSelectedId(t.id)
                          }}
                          className="border-0 bg-transparent p-0 text-left font-medium text-[var(--text)] hover:text-[var(--accent)]"
                        >
                          {t.title}
                        </button>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-[var(--muted)]">{t.wave}</td>
                      <td className="whitespace-nowrap px-4 py-2" onClick={(e) => e.stopPropagation()}>
                        <select
                          aria-label={`Status for ${t.title}`}
                          className="hub-studio-select work-list-select"
                          disabled={isInFlight}
                          value={t.status}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => void updateTask(t.id, { status: e.target.value as WorkTaskStatus })}
                        >
                          {COLUMNS.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2" onClick={(e) => e.stopPropagation()}>
                        <select
                          aria-label={`Priority for ${t.title}`}
                          className="hub-studio-select work-list-select"
                          disabled={isInFlight}
                          value={t.priority}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => void updateTask(t.id, { priority: e.target.value as WorkTaskPriority })}
                        >
                          {WORK_PRIORITIES.map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2" onClick={(e) => e.stopPropagation()}>
                        <select
                          aria-label={`Assignee for ${t.title}`}
                          className="hub-studio-select work-list-select"
                          disabled={isInFlight}
                          value={assigneeSelectVal}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => void updateTask(t.id, { assignee: e.target.value })}
                        >
                          {agentOptions.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-[var(--muted)]">
                        {formatTaskUpdated(t.updatedAt)}
                      </td>
                    </tr>
                  )
                })}
                {sortedFiltered.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-xs text-[var(--muted)]">
                      No tasks match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ROADMAP / WAVES VIEW */}
      {view === 'roadmap' && (
        <div className="work-roadmap-grid">
          {roadmapStats.map((w) => {
            const pct = w.total ? Math.round((w.done / w.total) * 100) : 0
            return (
              <div
                key={w.wave}
                onClick={() => {
                  setWaveFilter(w.wave)
                  setStatusFilter('all')
                  setView('list')
                }}
                className="hub-card cursor-pointer p-4 transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--raised)]"
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold text-[var(--text)]">{w.wave}</span>
                  <span className="font-mono text-xs text-[var(--accent)]">{pct}%</span>
                </div>
                <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                  <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${pct}%` }} />
                </div>
                <div className="mt-2.5 flex items-center justify-between text-[11px] text-[var(--muted)]">
                  <span>{w.done}/{w.total} done</span>
                  <span>
                    {w.open > 0 ? `${w.open} open · ` : ''}
                    {w.owner > 0 ? `${w.owner} owner gate` : 'all autonomous clear'}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* SLIDE-OVER TASK INSPECTOR */}
      {selected && (
        <div
          className="fixed inset-0 z-80 flex justify-end bg-black/55"
          onClick={() => setSelectedId(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col border-l border-[var(--border)] bg-[var(--bg-subtle)] p-5 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <span className="font-mono text-xs text-[var(--accent)]">{selected.id}</span>
              <button type="button" onClick={() => setSelectedId(null)} className="hub-icon-btn">
                <X size={16} />
              </button>
            </div>

            <div className="mt-4 flex flex-1 flex-col gap-4 overflow-y-auto">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">Title</label>
                <input
                  className="hub-studio-input w-full text-sm font-medium"
                  disabled={selectedInFlight || busy}
                  value={activeDraft?.title ?? selected.title}
                  onChange={(e) =>
                    setInspectorDraft((prev) =>
                      prev && prev.id === selected.id
                        ? { ...prev, title: e.target.value }
                        : { id: selected.id, title: e.target.value, wave: selected.wave, notes: selected.notes || '' },
                    )
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                  onBlur={(e) => {
                    const next = e.target.value
                    if (next.trim() === selected.title) {
                      if (next !== selected.title) {
                        setInspectorDraft((prev) => (prev && prev.id === selected.id ? { ...prev, title: selected.title } : prev))
                      }
                      return
                    }
                    void updateTask(selected.id, { title: next })
                  }}
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">Status</label>
                  <select
                    className="hub-studio-select w-full"
                    disabled={selectedInFlight || busy}
                    value={selected.status}
                    onChange={(e) => void updateTask(selected.id, { status: e.target.value as ManagedTask['status'] })}
                  >
                    {COLUMNS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">Priority</label>
                  <select
                    className="hub-studio-select w-full"
                    disabled={selectedInFlight || busy}
                    value={selected.priority}
                    onChange={(e) => void updateTask(selected.id, { priority: e.target.value as ManagedTask['priority'] })}
                  >
                    {WORK_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {PRIORITY_LABELS[p]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">Assignee / Agent</label>
                  <select
                    className="hub-studio-select w-full"
                    disabled={selectedInFlight || busy}
                    value={resolveAssigneeOptionValue(selected.assignee, agentOptions)}
                    onChange={(e) => void updateTask(selected.id, { assignee: e.target.value })}
                  >
                    {agentOptions.map((a) => (
                      <option key={a} value={a}>
                        {a}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">Wave / Milestone</label>
                  <input
                    className="hub-studio-input w-full"
                    disabled={selectedInFlight || busy}
                    value={activeDraft?.wave ?? selected.wave}
                    onChange={(e) =>
                      setInspectorDraft((prev) =>
                        prev && prev.id === selected.id
                          ? { ...prev, wave: e.target.value }
                          : { id: selected.id, title: selected.title, wave: e.target.value, notes: selected.notes || '' },
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.currentTarget.blur()
                    }}
                    onBlur={(e) => {
                      const next = e.target.value
                      const normalized = next.trim() || 'Board'
                      if (normalized === selected.wave) {
                        if (next !== selected.wave) {
                          setInspectorDraft((prev) => (prev && prev.id === selected.id ? { ...prev, wave: selected.wave } : prev))
                        }
                        return
                      }
                      void updateTask(selected.id, { wave: next })
                    }}
                  />
                </div>
              </div>

              {selected.doneWhen && (
                <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
                  <div className="text-[11px] font-semibold text-[var(--text)]">Done Gate Criteria</div>
                  <p className="mb-0 mt-1 text-xs leading-relaxed text-[var(--muted)]">{selected.doneWhen}</p>
                </div>
              )}

              <div>
                <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">Notes / Handoff</label>
                <textarea
                  rows={4}
                  className="hub-studio-input w-full resize-y"
                  disabled={selectedInFlight || busy}
                  value={activeDraft?.notes ?? (selected.notes || '')}
                  onChange={(e) =>
                    setInspectorDraft((prev) =>
                      prev && prev.id === selected.id
                        ? { ...prev, notes: e.target.value }
                        : { id: selected.id, title: selected.title, wave: selected.wave, notes: e.target.value },
                    )
                  }
                  onBlur={(e) => {
                    const next = e.target.value
                    if (next === (selected.notes || '')) return
                    void updateTask(selected.id, { notes: next })
                  }}
                  placeholder="Add context, links, or agent handoff notes…"
                />
              </div>

              <div data-testid="task-live-loop">
                <span className="text-xs font-medium text-[var(--muted)]">Live loop</span>
                <div className="mt-1.5">
                  <LiveLoopOverlay runId={selected.runId ?? null} idPrefix="work-llo" />
                </div>
              </div>

              {selected.pr && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 font-mono text-xs text-[var(--muted)]">
                  Linked PR / Ref: <strong className="text-[var(--text)]">{selected.pr}</strong>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* NEW TASK MODAL */}
      {creating && (
        <div className="fixed inset-0 z-80 flex items-center justify-center bg-black/60 p-4" onClick={() => setCreating(false)}>
          <div onClick={(e) => e.stopPropagation()} className="hub-card w-full max-w-md p-5 shadow-2xl">
            <div className="flex items-center justify-between border-b border-[var(--border)] pb-3">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--text)]">
                <Sparkles size={15} className="text-[var(--accent)]" /> New Task
              </span>
              <button type="button" onClick={() => setCreating(false)} className="hub-icon-btn">
                <X size={15} />
              </button>
            </div>
            <div className="mt-4 flex flex-col gap-3">
              <input
                autoFocus
                className="hub-studio-input w-full"
                placeholder="Task title…"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                onKeyDown={(e) => e.key === 'Enter' && void createTask()}
              />
              <div className="grid grid-cols-2 gap-2.5">
                <select
                  className="hub-studio-select"
                  value={draft.assignee}
                  onChange={(e) => setDraft({ ...draft, assignee: e.target.value })}
                >
                  {agentOptions.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
                <select
                  className="hub-studio-select"
                  value={draft.priority}
                  onChange={(e) => setDraft({ ...draft, priority: e.target.value as ManagedTask['priority'] })}
                >
                  {WORK_PRIORITIES.map((p) => (
                    <option key={p} value={p}>
                      {PRIORITY_LABELS[p]}
                    </option>
                  ))}
                </select>
              </div>
              <input
                className="hub-studio-input w-full"
                placeholder="Wave (e.g. Wave 13)"
                value={draft.wave}
                onChange={(e) => setDraft({ ...draft, wave: e.target.value })}
              />
              <textarea
                rows={3}
                className="hub-studio-input w-full"
                placeholder="Done criteria / external proof…"
                value={draft.doneWhen}
                onChange={(e) => setDraft({ ...draft, doneWhen: e.target.value })}
              />
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setCreating(false)} className="hub-chip-btn">
                  Cancel
                </button>
                <button type="button" disabled={creatingInFlight || !draft.title.trim()} onClick={() => void createTask()} className="hub-btn-primary">
                  {creatingInFlight ? 'Saving…' : 'Create Task'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
