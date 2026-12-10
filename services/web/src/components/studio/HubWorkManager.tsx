'use client'
import { useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  Circle,
  Clock,
  Filter,
  Kanban,
  Layers,
  List,
  ListChecks,
  Plus,
  Search,
  Sparkles,
  UserCheck,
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
import { send, sentence } from '@/components/workbench-api'

export interface ManagedTask {
  id: string
  title: string
  status: 'open' | 'in_progress' | 'merged' | 'blocked_owner' | 'done'
  wave: string
  labels?: string[]
  priority: 'P0' | 'P1' | 'P2' | 'P3'
  assignee: string
  pr?: string | null
  doneWhen?: string
  notes?: string
  hasProof?: boolean
  source?: 'api' | 'backlog' | 'local'
  version?: number
}

const API = '/api/v1/workbench/tasks'
const STORAGE_KEY = 'central_hub_work_tasks_overrides_v1'

const COLUMNS: Array<{
  id: ManagedTask['status']
  label: string
  dot: string
}> = [
  { id: 'open', label: 'Backlog / Open', dot: 'var(--muted)' },
  { id: 'in_progress', label: 'In Progress', dot: 'var(--info)' },
  { id: 'merged', label: 'Merged · Awaiting Proof', dot: 'var(--warn)' },
  { id: 'blocked_owner', label: 'Waiting on Owner', dot: 'var(--owner-accent)' },
  { id: 'done', label: 'Verified Done', dot: 'var(--accent)' },
]

const DEFAULT_AGENTS = ['builder', 'researcher', 'reviewer', 'operator', 'planner', 'owner']

type Notice = { kind: 'ok' | 'info' | 'error'; text: string } | null

function toApiStatus(status: ManagedTask['status'], forCreate = false): TaskStatus {
  if (status === 'in_progress') return 'in_progress'
  if (status === 'merged') return 'review'
  if (status === 'blocked_owner') return 'blocked'
  if (status === 'done') return forCreate ? 'backlog' : 'done'
  return 'backlog'
}

function fromApiStatus(status: TaskStatus): ManagedTask['status'] {
  if (status === 'done' || status === 'cancelled') return 'done'
  if (status === 'review') return 'merged'
  if (status === 'blocked') return 'blocked_owner'
  if (status === 'in_progress') return 'in_progress'
  return 'open'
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

function mapServerTask(t: WorkTask): ManagedTask {
  const wave = t.labels.find((l) => l.startsWith('wave:'))?.replace(/^wave:/, 'Wave ') || 'Board'
  return {
    id: t.id,
    title: t.title,
    status: fromApiStatus(t.status),
    wave,
    labels: [...t.labels],
    priority: t.priority.toUpperCase() as ManagedTask['priority'],
    assignee: t.claimed_by || t.assignee_agent_id || 'Unassigned',
    doneWhen: t.acceptance.map((c) => c.text).join('; ') || undefined,
    notes: t.description || undefined,
    hasProof: t.status === 'done',
    source: 'api',
    version: t.version,
  }
}

function isOfflineResponse(status: number, reason: string | null): boolean {
  return (
    status === 0 ||
    (status === 503 && reason === 'loop_control_not_configured') ||
    reason === 'loop_api_unreachable'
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
  const [query, setQuery] = useState('')
  const [waveFilter, setWaveFilter] = useState('All')
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | ManagedTask['status']>('active')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [inspectorDraft, setInspectorDraft] = useState<{
    id: string
    title: string
    wave: string
    notes: string
  } | null>(null)
  const [creating, setCreating] = useState(false)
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

  const agentOptions = useMemo(() => {
    const names = new Set<string>(agents.map((a) => a.agent_id))
    for (const d of DEFAULT_AGENTS) names.add(d)
    for (const t of tasks) if (t.assignee) names.add(t.assignee)
    return Array.from(names)
  }, [agents, tasks])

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

  const saveOverlay = (nextTasks: ManagedTask[], patchId?: string, patch?: Partial<ManagedTask>, added?: ManagedTask) => {
    setTasks(nextTasks)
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

  const reloadApiTasks = async (): Promise<boolean> => {
    const res = await send<WorkTaskList>('GET', `${API}?limit=200`)
    if (!res.ok) return false
    const fresh = res.result.tasks.map(mapServerTask)
    const freshIds = new Set(fresh.map((t) => t.id))
    setTasks((prev) => [...fresh, ...prev.filter((t) => t.source !== 'api' && !freshIds.has(t.id))])
    return true
  }

  const updateTask = async (id: string, patch: Partial<ManagedTask>) => {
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

    const optimistic = tasks.map((t) => (t.id === id ? { ...previousSnapshot, ...normalizedPatch } : t))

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

      setTasks(optimistic)
      setBusy(true)
      const res = await send<WorkTaskWrite>('PATCH', `${API}/${encodeURIComponent(id)}`, apiBody)
      setBusy(false)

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
        saveOverlay(optimistic, id, normalizedPatch)
        setNotice({ kind: 'info', text: 'loop-engine is offline — saved locally in browser preview only.' })
        return
      }
      restoreSnapshot()
      setNotice({ kind: 'error', text: sentence(res.error) })
      return
    }

    // Backlog or local preview items: persist locally and explain sync state clearly
    saveOverlay(optimistic, id, normalizedPatch)
    if (current.source === 'backlog') {
      setNotice({ kind: 'info', text: `Updated ${id} locally (program backlog snapshot; use + New Task to persist on loop-engine).` })
    } else {
      setNotice({ kind: 'info', text: 'loop-engine offline — updated local browser task.' })
    }
  }

  const createTask = async () => {
    const title = draft.title.trim()
    if (!title || busy) return

    const apiPayload: Record<string, unknown> = {
      title,
      status: toApiStatus(draft.status, true),
      priority: toApiPriority(draft.priority),
      assignee_agent_id: toApiActor(draft.assignee),
      labels: toWaveLabel(draft.wave),
      ...(draft.doneWhen.trim() ? { acceptance: [{ text: draft.doneWhen.trim().slice(0, 500), done: false }] } : {}),
    }

    setBusy(true)
    const res = await send<WorkTaskWrite>('POST', API, apiPayload)
    setBusy(false)

    if (res.ok) {
      const created = mapServerTask(res.result.task)
      setTasks((prev) => [created, ...prev])
      setDraft({ title: '', wave: draft.wave, priority: 'P1', assignee: draft.assignee, status: 'open', doneWhen: '' })
      setCreating(false)
      setSelectedId(created.id)
      setNotice({ kind: 'ok', text: `Created task ${created.id} in loop-engine.` })
      return
    }

    if (isOfflineResponse(res.status, res.reason)) {
      const item: ManagedTask = {
        id: `local-${Date.now().toString(36)}`,
        title,
        status: draft.status,
        wave: draft.wave,
        priority: draft.priority,
        assignee: draft.assignee,
        doneWhen: draft.doneWhen.trim() || 'Verified with external check receipt',
        hasProof: false,
        source: 'local',
      }
      saveOverlay([item, ...tasks], undefined, undefined, item)
      setDraft({ title: '', wave: draft.wave, priority: 'P1', assignee: draft.assignee, status: 'open', doneWhen: '' })
      setCreating(false)
      setSelectedId(item.id)
      setNotice({ kind: 'info', text: 'loop-engine is offline — task saved locally in browser preview only.' })
      return
    }

    setNotice({ kind: 'error', text: sentence(res.error) })
  }

  const waves = useMemo(() => {
    const set = new Set(tasks.map((t) => t.wave))
    return ['All', ...Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))]
  }, [tasks])

  const counts = useMemo(() => {
    const done = tasks.filter((t) => t.status === 'done').length
    const active = tasks.filter((t) => t.status === 'open' || t.status === 'in_progress' || t.status === 'merged').length
    const owner = tasks.filter((t) => t.status === 'blocked_owner').length
    return { total: tasks.length, done, active, owner, pct: tasks.length ? Math.round((done / tasks.length) * 100) : 0 }
  }, [tasks])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return tasks.filter((t) => {
      if (waveFilter !== 'All' && t.wave !== waveFilter) return false
      if (statusFilter === 'active' && t.status === 'done') return false
      if (statusFilter !== 'all' && statusFilter !== 'active' && t.status !== statusFilter) return false
      if (q && !`${t.id} ${t.title} ${t.wave} ${t.assignee}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [tasks, query, waveFilter, statusFilter])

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

      {/* Filter Bar */}
      <div className="hub-card flex flex-col gap-2.5 px-3 py-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4">
        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-1 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex w-full items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1 sm:w-auto">
            <Search size={13} className="shrink-0 text-[var(--muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search tasks, IDs, assignees…"
              className="w-full min-w-0 border-0 bg-transparent text-xs text-[var(--text)] outline-none placeholder:text-[var(--muted)] sm:w-48"
            />
          </div>

          <div className="flex w-full max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:w-auto sm:pb-0">
            <Filter size={12} className="shrink-0 text-[var(--muted)]" />
            {(
              [
                { id: 'active', label: `Active & Blocked (${counts.active + counts.owner})` },
                { id: 'all', label: `All (${counts.total})` },
                { id: 'blocked_owner', label: `Waiting on Owner (${counts.owner})` },
                { id: 'done', label: `Done (${counts.done})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setStatusFilter(opt.id)}
                className={`hub-pill-btn shrink-0 whitespace-nowrap px-3 py-1.5 text-xs ${statusFilter === opt.id ? 'active' : ''}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <select
          aria-label="Filter by Wave"
          value={waveFilter}
          onChange={(e) => setWaveFilter(e.target.value)}
          className="hub-studio-select w-full sm:w-auto"
        >
          {waves.map((w) => (
            <option key={w} value={w}>
              {w === 'All' ? 'All Waves' : w}
            </option>
          ))}
        </select>
      </div>

      {/* BOARD VIEW */}
      {view === 'board' && (
        <div
          className="flex w-full snap-x snap-mandatory gap-3 overflow-x-auto pb-2 md:grid md:[grid-template-columns:repeat(5,minmax(220px,1fr))] md:items-start md:pb-0"
        >
          {COLUMNS.map((col) => {
            const colItems = (statusFilter === 'active' && col.id === 'done'
              ? tasks.filter((t) => t.status === 'done' && (waveFilter === 'All' || t.wave === waveFilter)).slice(0, 10)
              : filtered.filter((t) => t.status === col.id)
            )
            const totalInCol = tasks.filter((t) => t.status === col.id && (waveFilter === 'All' || t.wave === waveFilter)).length

            return (
              <div
                key={col.id}
                className="hub-card flex w-[85vw] max-w-[340px] shrink-0 snap-start flex-col overflow-hidden md:w-auto md:max-w-none"
              >
                <div className="hub-card-head">
                  <span className="hub-card-title text-xs">
                    <span className="h-2 w-2 rounded-full" style={{ background: col.dot }} />
                    {col.label}
                  </span>
                  <span className="hub-count-badge">{totalInCol}</span>
                </div>
                <div className="flex max-h-[62vh] flex-col gap-2 overflow-y-auto p-2.5">
                  {colItems.map((t) => (
                    <div
                      key={t.id}
                      onClick={() => setSelectedId(t.id)}
                      className={`cursor-pointer rounded-lg border p-3 transition-colors ${
                        selectedId === t.id
                          ? 'border-[var(--accent)] bg-[var(--raised)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--surface)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[10.5px] font-mono text-[var(--muted)]">
                        <span className="truncate">{t.id}</span>
                        <span className="rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px]">{t.priority}</span>
                      </div>
                      <div className="mt-1.5 text-xs font-medium leading-snug text-[var(--text)]">{t.title}</div>
                      <div className="mt-2.5 flex items-center justify-between gap-1 text-[10.5px] text-[var(--muted)]">
                        <span className="truncate rounded bg-[var(--raised)] px-1.5 py-0.5">{t.wave}</span>
                        <span className="truncate">{t.assignee}</span>
                      </div>
                    </div>
                  ))}
                  {colItems.length === 0 && (
                    <div className="py-6 text-center text-[11px] text-[var(--muted)] opacity-70">No items</div>
                  )}
                  {col.id === 'done' && totalInCol > colItems.length && (
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter('done')
                        setView('list')
                      }}
                      className="hub-chip-btn justify-center text-[11px]"
                    >
                      View all {totalInCol} verified items →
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
                  <th className="px-4 py-2.5 font-medium">Task</th>
                  <th className="px-4 py-2.5 font-medium">Wave</th>
                  <th className="px-4 py-2.5 font-medium">Status</th>
                  <th className="px-4 py-2.5 font-medium">Assignee</th>
                  <th className="px-4 py-2.5 font-medium">Priority</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filtered.slice(0, 120).map((t) => (
                  <tr
                    key={t.id}
                    onClick={() => setSelectedId(t.id)}
                    className="cursor-pointer transition-colors hover:bg-[var(--surface-subtle)]"
                  >
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-[var(--muted)]">{t.id}</td>
                    <td className="px-4 py-2.5 font-medium text-[var(--text)]">{t.title}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-[var(--muted)]">{t.wave}</td>
                    <td className="whitespace-nowrap px-4 py-2.5">
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px]">
                        {t.status === 'done' ? (
                          <CheckCircle2 size={11} className="text-[var(--accent)]" />
                        ) : t.status === 'blocked_owner' ? (
                          <UserCheck size={11} className="text-[var(--owner-accent)]" />
                        ) : t.status === 'merged' ? (
                          <Clock size={11} className="text-[var(--warn)]" />
                        ) : (
                          <Circle size={11} className="text-[var(--info)]" />
                        )}
                        {t.status.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-[var(--muted)]">{t.assignee}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 font-mono text-[11px] text-[var(--muted)]">{t.priority}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ROADMAP / WAVES VIEW */}
      {view === 'roadmap' && (
        <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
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
                  disabled={busy}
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
                    disabled={busy}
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
                    disabled={busy}
                    value={selected.priority}
                    onChange={(e) => void updateTask(selected.id, { priority: e.target.value as ManagedTask['priority'] })}
                  >
                    <option value="P0">P0 · Critical</option>
                    <option value="P1">P1 · High</option>
                    <option value="P2">P2 · Normal</option>
                    <option value="P3">P3 · Later</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-[11px] font-medium text-[var(--muted)]">Assignee / Agent</label>
                  <select
                    className="hub-studio-select w-full"
                    disabled={busy}
                    value={selected.assignee}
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
                    disabled={busy}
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
                  disabled={busy}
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
                  <option value="P0">P0 · Critical</option>
                  <option value="P1">P1 · High</option>
                  <option value="P2">P2 · Normal</option>
                  <option value="P3">P3 · Later</option>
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
                <button type="button" disabled={busy || !draft.title.trim()} onClick={() => void createTask()} className="hub-btn-primary">
                  {busy ? 'Saving…' : 'Create Task'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
