'use client'
// /work, the live coordination board (spec 0039): loop-engine's shared task queue as a Kanban board or a table, with a
// filter strip, a task inspector (its fields, acceptance checklist, claim, handoff, and the append-only history of what
// happened to it, with comments) and a new-task drawer. Read on the server and changed through
// /api/v1/workbench/tasks/*, which writes as the signed-in person. Only an admin with loop control on may change
// anything; anyone else reads the same board. With loop control off, a read-only copy of the board from the facts
// database is shown when there is one, else "Not connected". Spec 0040: a third view, the Task DAG (WorkDagSvg.tsx), draws
// the tasks by what each waits on, and the new-task drawer and the inspector take the tasks a task depends on.
// Spec 0047: a parent task with sub-tasks offers an admin Run Task DAG (RunTaskDag.tsx), on its card and in the inspector.
// Spec 0049: the new-task drawer and the inspector set a task's Parent Task / Epic (parent_task_id) and its Depends On
// list, the inspector adds a sub-task to an epic in one step, and Auto-refresh (5s) reads the board again while it is on.
import Link from 'next/link'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowRight, CircleDot, Columns3, Eye, GitBranch, Layers, Lock, MessageSquare, Network, Plus, RefreshCw, Rows3, Search, Send, UserRound, X } from 'lucide-react'
import {
  COLUMNS,
  ACCEPTANCE_MAX, BODY_MAX, CLOSED_STATUSES, DEPENDS_MAX, NO_FILTER, PRIORITIES, STATUS_LABELS, TASK_STATUSES, TITLE_MAX,
  columns, countsLine, eventLine, filterTasks, looksLikeCredential, parseDependsOn, progress,
  type BoardAgent, type BoardFilter, type Priority, type StatusCounts, type TaskStatus, type WorkBoardView, type WorkEvent, type WorkTask, type WorkTaskDetail, type WorkTaskList, type WorkTaskWrite,
} from '@/lib/work-board-catalog'
import { send, sentence } from './workbench-api'
import { WorkDagSvg } from './WorkDagSvg'
import { RunTaskDag } from './RunTaskDag'
import { EmptyStateVisual } from './EmptyStateVisual'
import { NightShiftPreview } from './NightShiftPreview'
import { AUTO_REFRESH_KEY, AUTO_REFRESH_MS, isDagParent, parentChoices, subTasks } from '@/lib/task-dag-run'

/** Spec 0047: Run Task DAG is offered (an admin with loop control on); `liveEnabled` is whether loop-engine runs live. */
export interface DagRun { liveEnabled: boolean }

type View = 'board' | 'table' | 'dag'

const API = '/api/v1/workbench/tasks'
const taskPath = (id: string, action = '') => `${API}/${encodeURIComponent(id)}${action ? `/${action}` : ''}`
const READ_ONLY = 'Read-only: changes need loop control on and an admin (lab-admins)'
const STALE = 'Changed since you read it — reloaded. Look again and retry.'
const when = (t: string | null) => (t ? t.replace('T', ' ').slice(0, 16) + ' UTC' : '—')

type Notice = { kind: 'ok' | 'error'; text: string } | null

export function PriorityBadge({ p }: { p: Priority }) {
  return <span className={`wk-pri ${p}`} title={`Priority ${p.toUpperCase()}`}>{p.toUpperCase()}</span>
}
function StatusChip({ s }: { s: TaskStatus }) {
  return <span className={`wk-st s-${s}`}>{STATUS_LABELS[s]}</span>
}
function Who({ t }: { t: WorkTask }) {
  return (
    <span className="wk-who" title={t.claimed_by ? `Claimed by ${t.claimed_by} since ${when(t.claimed_at)}` : t.assignee_agent_id ? `Assigned to ${t.assignee_agent_id}` : 'Unassigned'}>
      {t.claimed_by ? <Lock size={12} aria-label="claimed" /> : <UserRound size={12} aria-hidden="true" />}
      {t.claimed_by ?? t.assignee_agent_id ?? 'unassigned'}
    </span>
  )
}

export function TaskCard({ t, onInspect, subs = 0, dagRun = null }: { t: WorkTask; onInspect: (id: string) => void; subs?: number; dagRun?: DagRun | null }) {
  const done = progress(t)
  return (
    <article className={`wk-card${t.claimed_by ? ' held' : ''}`} data-task={t.id}>
      <div className="wk-card-top">
        <PriorityBadge p={t.priority} />
        {t.repo && <span className="wk-ref">{t.repo}</span>}
        {t.spec_ref && <span className="wk-ref">{t.spec_ref}</span>}
      </div>
      <button type="button" className="wk-title" onClick={() => onInspect(t.id)}>{t.title}</button>
      <div className="wk-card-foot">
        <Who t={t} />
        {done && <span className="wk-acc" title="Acceptance criteria done">{done}</span>}
        {t.run_id && <Link className="wk-run" href={`/runs/${encodeURIComponent(t.run_id)}`} title={`Loop run ${t.run_id}`}><GitBranch size={12} aria-hidden="true" />{t.run_id}</Link>}
        <button type="button" className="btn sm wk-inspect" onClick={() => onInspect(t.id)} aria-label={`Inspect ${t.title}`}><Eye size={13} aria-hidden="true" />Inspect</button>
      </div>
      {subs > 0 && (
        <div className="wk-card-dag">
          <span className="wk-ref" title="Sub-tasks: the tasks whose parent this is">{subs} sub-task{subs === 1 ? '' : 's'}</span>
          {dagRun && <RunTaskDag parentId={t.id} subTaskCount={subs} liveEnabled={dagRun.liveEnabled} />}
        </div>
      )}
    </article>
  )
}

export function WorkBoardClient({ view, initialView = 'board', initialTask, initialDetail = null, dagRun = null }: {
  view: WorkBoardView; initialView?: View; initialTask?: string; initialDetail?: WorkTaskDetail | null; dagRun?: DagRun | null
}) {
  const live = view.state === 'on' && view.board !== null
  const copy = !live && view.fallback?.board ? view.fallback.board : null
  const first: WorkTaskList | null = live ? view.board : copy
  const [tasks, setTasks] = useState<WorkTask[]>(first?.tasks ?? [])
  const [counts, setCounts] = useState<StatusCounts | null>(first?.counts_by_status ?? null)
  const [total, setTotal] = useState(first?.total ?? 0)
  const [mode, setMode] = useState<View>(initialView)
  const [filter, setFilter] = useState<BoardFilter>(NO_FILTER)
  const [open, setOpen] = useState<string | null>(initialTask && first?.tasks.some((t) => t.id === initialTask) ? initialTask : null)
  const [detail, setDetail] = useState<WorkTaskDetail | null>(initialDetail && initialDetail.task.id === open ? initialDetail : null)
  // Spec 0049: a new task's drawer, opened blank (true) or as a sub-task of a parent (its id).
  const [creating, setCreating] = useState<boolean | string>(false)
  const [notice, setNotice] = useState<Notice>(null)
  const [auto, setAuto] = useState(false)
  const [readAt, setReadAt] = useState<string | null>(null)
  const agents = view.agents ?? []
  const shown = useMemo(() => filterTasks(tasks, filter), [tasks, filter])
  const repos = useMemo(() => [...new Set(tasks.map((t) => t.repo).filter(Boolean))].sort(), [tasks])
  const cancelled = counts?.cancelled ?? 0
  // Spec 0047: Run Task DAG only on the live board, for an admin.
  const runDag = live && view.canWrite ? dagRun : null
  const subsOf = (t: WorkTask) => (isDagParent(t, tasks) ? subTasks(tasks, t.id).length : 0)

  async function reload(id: string | null = open) {
    const list = await send<WorkTaskList>('GET', `${API}?limit=200`)
    if (list.ok) { setTasks(list.result.tasks); setCounts(list.result.counts_by_status); setTotal(list.result.total); setReadAt(new Date().toISOString()) }
    if (id) {
      const d = await send<WorkTaskDetail>('GET', taskPath(id))
      setDetail(d.ok ? d.result : null)
    }
  }
  async function inspect(id: string) {
    setOpen(id); setDetail(null); setNotice(null)
    if (live) { const d = await send<WorkTaskDetail>('GET', taskPath(id)); if (d.ok) setDetail(d.result) }
  }
  /** One change; its answer replaces the task, then the board and the history are read again. */
  async function act(method: 'POST' | 'PATCH', path: string, body: object, done: string): Promise<boolean> {
    const r = await send<WorkTaskWrite>(method, path, body)
    if (r.ok) {
      setNotice({ kind: 'ok', text: done })
      await reload(r.result.task.id)
      return true
    }
    if (r.status === 409) { setNotice({ kind: 'error', text: STALE }); await reload(); return false }
    setNotice({ kind: 'error', text: sentence(r.error) })
    return false
  }

  useEffect(() => {
    if (open && live && detail === null) void send<WorkTaskDetail>('GET', taskPath(open)).then((d) => d.ok && setDetail(d.result))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, for a task named in the address

  // Spec 0049: the auto-refresh choice is the browser's, kept across visits; it is off until chosen.
  useEffect(() => { try { setAuto(localStorage.getItem(AUTO_REFRESH_KEY) === 'on') } catch { /* private window */ } }, [])
  const flipAuto = () => {
    const next = !auto
    setAuto(next)
    try { localStorage.setItem(AUTO_REFRESH_KEY, next ? 'on' : 'off') } catch { /* private window */ }
  }
  // While it is on, the live board (and the open task's history) is read every 5 seconds, skipped while the tab is hidden.
  useEffect(() => {
    if (!auto || !live) return
    const tick = setInterval(() => { if (!document.hidden) void reload() }, AUTO_REFRESH_MS)
    return () => clearInterval(tick)
  }, [auto, live, open]) // eslint-disable-line react-hooks/exhaustive-deps -- reload reads the latest open task

  const task = tasks.find((t) => t.id === open) ?? detail?.task ?? null
  const state = view.state === 'off' ? (copy ? 'copy' : 'off') : view.state === 'signed_out' ? 'signed_out' : live ? 'live' : 'error'

  return (
    <div className="wk">
      <div className="wk-head">
        <div className="wk-counts" data-known={counts ? 'true' : 'false'}>
          <strong>{counts ? countsLine(counts) : 'No board to count'}</strong>
          {counts && <small className="muted">{total} task{total === 1 ? '' : 's'} on the board{cancelled ? ` · ${cancelled} cancelled` : ''}</small>}
        </div>
        <div className="wk-toggle" role="group" aria-label="View">
          <button type="button" className="wb-chip" aria-pressed={mode === 'board'} onClick={() => setMode('board')}><Columns3 size={13} aria-hidden="true" />Kanban Board</button>
          <button type="button" className="wb-chip" aria-pressed={mode === 'table'} onClick={() => setMode('table')}><Rows3 size={13} aria-hidden="true" />Table / Queue</button>
          <button type="button" className="wb-chip" aria-pressed={mode === 'dag'} onClick={() => setMode('dag')}><Network size={13} aria-hidden="true" />Task DAG</button>
        </div>
        <button type="button" className="wb-chip wk-auto" aria-pressed={auto} disabled={!live} onClick={flipAuto}
          title={live ? 'Read the board again every 5 seconds while this tab is showing' : 'Auto-refresh reads the live board, which is not connected'}>
          <RefreshCw size={13} aria-hidden="true" className={auto && live ? 'spin-slow' : undefined} />Auto-refresh (5s)
        </button>
        {auto && live && readAt && <small className="muted wk-read-at">Updated {readAt.slice(11, 19)} UTC</small>}
        <button type="button" className="btn primary sm" disabled={!view.canWrite} title={view.canWrite ? 'Add a task to the board' : READ_ONLY} onClick={() => setCreating(true)}>
          <Plus size={15} aria-hidden="true" />New Task
        </button>
      </div>

      {state === 'off' && <p className="wb-note info"><strong>Not connected.</strong> The task board is kept by loop-engine, and loop control is off (LOOP_ENGINE_API_URL is not set){view.fallback?.note ? `; the facts database has no copy either: ${view.fallback.note}` : ''}.</p>}
      {state === 'copy' && <p className="wb-note info"><strong>Read-only copy.</strong> Loop control is off, so this board is read straight from the facts database: no change, claim or history here.</p>}
      {state === 'signed_out' && <p className="wb-note info"><strong>Sign in</strong> to read the task board.</p>}
      {state === 'error' && <p className="wb-note error">The task board cannot be read: {view.notes.tasks}.</p>}
      {view.state === 'on' && !view.canWrite && live && <p className="wb-hint">{READ_ONLY}.</p>}
      {view.notes.agents && <p className="wb-hint">The agents for the pickers cannot be read: {view.notes.agents}.</p>}
      {notice && !open && <p className={`wb-note ${notice.kind}`} role="status">{notice.text}</p>}

      {/* Spec 0053: an empty board is one illustrated panel (ghost lanes, the night-shift strip and New Task), not six
          columns of "Nothing here."; the full Kanban columns come back with the first task. */}
      {tasks.length === 0 ? (
        <EmptyStateVisual art="board" title={live ? 'No task yet' : 'No task to show'}
          text={live ? 'The board is empty. Add the first task, or let a loop file its plan here; claims, handoffs and their history follow.'
            : 'Nothing could be read for this board yet; once loop-engine keeps tasks, they appear here in their lanes.'}
          extra={live ? <button type="button" className="btn primary sm" disabled={!view.canWrite} title={view.canWrite ? 'Add a task to the board' : READ_ONLY} onClick={() => setCreating(true)}><Plus size={15} aria-hidden="true" />New Task</button> : null}>
          <div className="wk-ghost" aria-hidden="true">
            {COLUMNS.map((c, i) => (
              <div key={c.status} className={`wk-ghost-lane s-${c.status}`}>
                <span className="wk-ghost-h">{c.label}</span>
                {Array.from({ length: i % 3 === 0 ? 2 : 1 }, (_, j) => <span key={j} className="wk-ghost-card" />)}
              </div>
            ))}
          </div>
          <NightShiftPreview caption="When agents claim tasks overnight, their jobs fill this strip." />
        </EmptyStateVisual>
      ) : first && (
        <>
          <div className="wk-filters">
            <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={filter.q} onChange={(e) => setFilter({ ...filter, q: e.target.value })} placeholder="Search tasks…" aria-label="Search tasks" /></label>
            <div className="wb-chips" role="group" aria-label="Priority">
              {(['all', ...PRIORITIES] as const).map((p) => (
                <button key={p} type="button" className="wb-chip" aria-pressed={filter.priority === p} onClick={() => setFilter({ ...filter, priority: p })}>{p === 'all' ? 'All' : p.toUpperCase()}</button>
              ))}
            </div>
            <select value={filter.assignee} onChange={(e) => setFilter({ ...filter, assignee: e.target.value })} aria-label="Assignee">
              <option value="">Any assignee</option>
              <option value="-">Unassigned</option>
              {[...new Set([...agents.map((a) => a.agent_id), ...tasks.map((t) => t.assignee_agent_id).filter((x): x is string => Boolean(x))])].sort().map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <select value={filter.repo} onChange={(e) => setFilter({ ...filter, repo: e.target.value })} aria-label="Repo">
              <option value="">Any repo</option>
              {repos.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>

          {mode === 'dag' ? <WorkDagSvg tasks={shown} onInspect={inspect} /> : mode === 'board' ? (
            <div className="wk-board">
              {columns(shown).map((c) => (
                <section key={c.status} className={`wk-col s-${c.status}`} aria-label={c.label}>
                  <h2><span>{c.label}</span><span className="wb-count">{counts ? counts[c.status] : c.tasks.length}</span>{c.status === 'done' && cancelled > 0 && <small className="muted">+{cancelled} cancelled</small>}</h2>
                  {c.tasks.map((t) => <TaskCard key={t.id} t={t} onInspect={inspect} subs={subsOf(t)} dagRun={runDag} />)}
                  {c.tasks.length === 0 && <p className="wb-empty-s wk-lane-empty">{shown.length < tasks.length ? 'None match the filter' : 'Empty lane'}</p>}
                </section>
              ))}
            </div>
          ) : (
            <div className="wk-table-wrap">
              <table className="sys-table wk-table">
                <thead><tr><th>Priority</th><th>Task</th><th>Status</th><th>Assignee / claim</th><th>Acceptance</th><th>Run</th><th>Updated</th><th /></tr></thead>
                <tbody>
                  {shown.map((t) => (
                    <tr key={t.id}>
                      <td><PriorityBadge p={t.priority} /></td>
                      <td><b>{t.title}</b><br /><small className="muted">{t.id}{t.repo ? ` · ${t.repo}` : ''}{t.spec_ref ? ` · ${t.spec_ref}` : ''}</small></td>
                      <td><StatusChip s={t.status} /></td>
                      <td><Who t={t} /></td>
                      <td>{progress(t) ?? '—'}</td>
                      <td>{t.run_id ? <Link href={`/runs/${encodeURIComponent(t.run_id)}`}>{t.run_id}</Link> : '—'}</td>
                      <td><small>{when(t.updated_at)}</small></td>
                      <td><button type="button" className="btn sm" onClick={() => inspect(t.id)} aria-label={`Inspect ${t.title}`}>Inspect</button>{runDag && subsOf(t) > 0 && <RunTaskDag parentId={t.id} subTaskCount={subsOf(t)} liveEnabled={runDag.liveEnabled} />}</td>
                    </tr>
                  ))}
                  {shown.length === 0 && <tr><td colSpan={8}>No task matches.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {task && (
        <Inspector key={`${task.id}:${task.version}`} task={task} tasks={tasks} detail={detail?.task.id === task.id ? detail : null} live={live} canWrite={view.canWrite}
          dagRun={runDag} actor={view.actor} agents={agents} notice={notice} onClose={() => { setOpen(null); setDetail(null); setNotice(null) }} act={act}
          onSubTask={(id) => { setOpen(null); setDetail(null); setNotice(null); setCreating(id) }} />
      )}
      {creating !== false && <NewTask agents={agents} tasks={tasks} parent={typeof creating === 'string' ? creating : null} onClose={() => setCreating(false)} act={async (body) => { const ok = await act('POST', API, body, 'Task created.'); if (ok) setCreating(false); return ok }} />}
    </div>
  )
}

function Field({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className={`wb-fld${wide ? ' wide' : ''}`}><span>{label}</span>{children}</label>
}

type Act = (method: 'POST' | 'PATCH', path: string, body: object, done: string) => Promise<boolean>

/** Spec 0049: a task's Parent Task / Epic: none (a top-level task) or one open task that is not itself nor below it. */
function ParentPicker({ value, onChange, tasks, self, disabled }: { value: string; onChange: (v: string) => void; tasks: WorkTask[]; self: string | null; disabled?: boolean }) {
  const choices = parentChoices(tasks, self)
  const known = !value || choices.some((t) => t.id === value)
  return (
    <Field label="Parent Task / Epic" wide>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-describedby="wk-parent-hint">
        <option value="">None: a top-level task or epic</option>
        {!known && <option value={value}>{value} (not on this board)</option>}
        {choices.map((t) => <option key={t.id} value={t.id}>{subTasks(tasks, t.id).length ? '◆ Epic · ' : ''}{t.title} ({t.id})</option>)}
      </select>
      <small id="wk-parent-hint" className="muted">A task with sub-tasks is an epic: Run Task DAG runs its sub-tasks wave by wave.</small>
    </Field>
  )
}

/** Spec 0040: the tasks a task waits on, typed as ids (comma-separated) or added from a picker of the board's others.
 *  Spec 0049: a multi-selector, Depends On, whose chosen tasks are chips; the ids may still be typed. */
function DependsOn({ value, onChange, tasks, self, disabled }: { value: string; onChange: (v: string) => void; tasks: WorkTask[]; self: string | null; disabled?: boolean }) {
  const ids = parseDependsOn(value)
  const title = new Map(tasks.map((t) => [t.id, t]))
  const choices = tasks.filter((t) => t.id !== self && !ids.includes(t.id) && t.status !== 'cancelled')
  return (
    <div className="wk-deps" role="group" aria-label="Depends On">
      <p className="wk-deps-h"><b>Depends On</b> <small className="muted">{ids.length} of at most {DEPENDS_MAX}: the tasks that must be done first</small></p>
      <div className="wk-deps-row">
        <select aria-label="Add a dependency" value="" disabled={disabled || ids.length >= DEPENDS_MAX} onChange={(e) => { if (e.target.value) onChange([...ids, e.target.value].join(', ')) }}>
          <option value="">Add a task it depends on…</option>
          {choices.map((t) => <option key={t.id} value={t.id}>{t.title} ({t.id})</option>)}
        </select>
        {ids.map((d) => {
          const t = title.get(d)
          return (
            <span key={d} className={`wk-dep${t ? ` s-${t.status}` : ' unknown'}`} title={t ? `${t.title}: ${STATUS_LABELS[t.status]}` : 'not on this board (loop-engine refuses an id with no task)'}>
              {t?.status === 'done' ? '✓ ' : ''}{d}
              {!disabled && <button type="button" aria-label={`Remove ${d}`} onClick={() => onChange(ids.filter((x) => x !== d).join(', '))}><X size={11} aria-hidden="true" /></button>}
            </span>
          )
        })}
      </div>
      <Field label="Or type task ids, comma-separated" wide>
        <input value={value} disabled={disabled} placeholder="schema-migration, api-routes" onChange={(e) => onChange(e.target.value)} />
      </Field>
      {ids.length > DEPENDS_MAX && <p className="wb-note error">At most {DEPENDS_MAX} dependencies.</p>}
    </div>
  )
}

function Inspector({ task, tasks, detail, live, canWrite, dagRun = null, actor, agents, notice, onClose, act, onSubTask }: {
  task: WorkTask; tasks: WorkTask[]; detail: WorkTaskDetail | null; live: boolean; canWrite: boolean; dagRun?: DagRun | null; actor: string | null; agents: BoardAgent[]
  notice: Notice; onClose: () => void; act: Act; onSubTask?: (parentId: string) => void
}) {
  const ro = !canWrite || !live
  const [draft, setDraft] = useState({ title: task.title, description: task.description, status: task.status, priority: task.priority, repo: task.repo, spec_ref: task.spec_ref, run_id: task.run_id ?? '', depends_on: task.depends_on.join(', '), parent_task_id: task.parent_task_id ?? '' })
  const [to, setTo] = useState('')
  const [toStatus, setToStatus] = useState<TaskStatus | ''>('review')
  const [note, setNote] = useState('')
  const [comment, setComment] = useState('')
  const [force, setForce] = useState('')
  const closed = (CLOSED_STATUSES as readonly string[]).includes(task.status)
  const mine = task.claimed_by !== null && task.claimed_by === actor
  const held = task.claimed_by !== null && !mine
  const v = task.version
  const deps = parseDependsOn(draft.depends_on)
  const nullable = (k: string) => k === 'run_id' || k === 'parent_task_id'
  const changes = Object.fromEntries(Object.entries(draft).filter(([k, val]) => (nullable(k) ? (val || null) !== task[k as 'run_id' | 'parent_task_id'] : k === 'depends_on' ? deps.join(',') !== task.depends_on.join(',') : val !== task[k as keyof WorkTask]))
    .map(([k, val]) => [k, nullable(k) ? (val || null) : k === 'depends_on' ? deps : val]))
  const subs = subTasks(tasks, task.id)
  const dirty = Object.keys(changes).length > 0
  const credential = [draft.title, draft.description, note, comment, force].some(looksLikeCredential)

  const toggle = (i: number) => act('PATCH', taskPath(task.id), { expected_version: v, acceptance: task.acceptance.map((c, j) => (j === i ? { ...c, done: !c.done } : c)) }, 'Checklist saved.')

  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <aside className="wb-slide wk-slide wk-wide" role="dialog" aria-modal="true" aria-labelledby="wk-insp-title">
        <header className="wb-sh">
          <PriorityBadge p={task.priority} />
          <div><h2 id="wk-insp-title">{task.title}</h2><small className="muted">{task.id} · v{task.version} · by {task.created_by} · {when(task.created_at)}</small></div>
          <button type="button" className="btn sm" onClick={onClose} aria-label="Close the inspector"><X size={15} aria-hidden="true" /></button>
        </header>
        <div className="wb-sb">
          {notice && <p className={`wb-note ${notice.kind}`} role="status">{notice.text}</p>}
          <div className="wk-claim">
            <StatusChip s={task.status} />
            <Who t={task} />
            {task.run_id && <Link className="wk-run" href={`/runs/${encodeURIComponent(task.run_id)}`}><GitBranch size={12} aria-hidden="true" />{task.run_id}</Link>}
            <span className="wk-claim-acts">
              {mine ? (
                <button type="button" className="btn sm" disabled={ro} onClick={() => act('POST', taskPath(task.id, 'release'), { expected_version: v }, 'Released.')}>Release</button>
              ) : (
                <button type="button" className="btn primary sm" disabled={ro || closed || (held && !force.trim())} title={held ? `Held by ${task.claimed_by}: give a reason to take it over` : `Claim as ${actor ?? 'you'}`}
                  onClick={() => act('POST', taskPath(task.id, 'claim'), held ? { expected_version: v, force: true, force_reason: force.trim() } : { expected_version: v }, 'Claimed.')}>
                  <Lock size={13} aria-hidden="true" />{held ? 'Take over' : `Claim as ${actor ?? 'you'}`}
                </button>
              )}
            </span>
          </div>
          {dagRun && isDagParent(task, tasks) && (
            <div className="wk-dag-run">
              <span className="muted">{subs.length} sub-tasks: run them as a DAG, wave by wave</span>
              <RunTaskDag parentId={task.id} subTaskCount={subs.length} liveEnabled={dagRun.liveEnabled} withParallel />
            </div>
          )}
          <div className="wk-epic">
            <span className="muted"><Layers size={13} aria-hidden="true" />{subs.length ? `Epic: ${subs.length} sub-task${subs.length === 1 ? '' : 's'}${task.parent_task_id ? ` · under ${task.parent_task_id}` : ''}` : task.parent_task_id ? `Sub-task of ${task.parent_task_id}` : 'A top-level task'}</span>
            {onSubTask && <button type="button" className="btn sm" disabled={ro || closed} title={ro ? READ_ONLY : 'A new task with this one as its parent'} onClick={() => onSubTask(task.id)}><Plus size={13} aria-hidden="true" />Add sub-task</button>}
          </div>
          {held && !ro && <Field label={`Reason to take it from ${task.claimed_by} (kept in the history)`} wide><input value={force} maxLength={500} onChange={(e) => setForce(e.target.value)} /></Field>}

          <div className="wk-insp">
          <div className="wk-insp-col">
          <h3>Task</h3>
          <div className="wk-form">
            <Field label="Title" wide><input value={draft.title} maxLength={TITLE_MAX} disabled={ro} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></Field>
            <Field label="Description" wide><textarea value={draft.description} rows={3} disabled={ro} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></Field>
            <Field label="Status"><select value={draft.status} disabled={ro} onChange={(e) => setDraft({ ...draft, status: e.target.value as TaskStatus })}>{TASK_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}</select></Field>
            <Field label="Priority"><select value={draft.priority} disabled={ro} onChange={(e) => setDraft({ ...draft, priority: e.target.value as Priority })}>{PRIORITIES.map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}</select></Field>
            <Field label="Repo"><input value={draft.repo} disabled={ro} onChange={(e) => setDraft({ ...draft, repo: e.target.value })} /></Field>
            <Field label="Spec"><input value={draft.spec_ref} disabled={ro} onChange={(e) => setDraft({ ...draft, spec_ref: e.target.value })} /></Field>
            <Field label="Linked loop run" wide><input value={draft.run_id} disabled={ro} placeholder="run id" onChange={(e) => setDraft({ ...draft, run_id: e.target.value })} /></Field>
            <ParentPicker value={draft.parent_task_id} onChange={(v) => setDraft({ ...draft, parent_task_id: v })} tasks={tasks} self={task.id} disabled={ro} />
          </div>
          <DependsOn value={draft.depends_on} onChange={(v) => setDraft({ ...draft, depends_on: v })} tasks={tasks} self={task.id} disabled={ro} />
          {task.depends_on.length > 0 && (
            <p className={`wk-dag-state ${task.dag_ready ? 'ready' : task.blocked_by.length ? 'blocked' : ''}`}>
              {task.blocked_by.length && task.status !== 'done' ? `Blocked by ${task.blocked_by.length}: ${task.blocked_by.join(', ')}` : task.dag_ready ? 'Ready: every task it waits on is done.' : 'Every task it waits on is done.'}
            </p>
          )}
          {credential && <p className="wb-note error">That text looks like a credential; name where it is kept instead.</p>}
          <div className="wk-row-end"><button type="button" className="btn primary sm" disabled={ro || !dirty || credential || deps.length > DEPENDS_MAX} onClick={() => act('PATCH', taskPath(task.id), { ...changes, expected_version: v }, 'Saved.')}>Save changes</button></div>

          <h3>Acceptance <small className="muted">{progress(task) ?? 'none yet'}</small></h3>
          {task.acceptance.length ? (
            <ul className="wk-acc-list">
              {task.acceptance.map((c, i) => (
                <li key={i}><label><input type="checkbox" checked={c.done} disabled={ro} onChange={() => toggle(i)} /> <span className={c.done ? 'done' : ''}>{c.text}</span></label></li>
              ))}
            </ul>
          ) : <p className="wb-hint">No acceptance criteria.</p>}
          </div>

          <div className="wk-insp-col">
          <h3>Handoff</h3>
          <div className="wk-form">
            <Field label="To agent"><select value={to} disabled={ro || closed || held} onChange={(e) => setTo(e.target.value)}>
              <option value="">Pick an agent…</option>
              {agents.filter((a) => a.agent_id !== actor).map((a) => <option key={a.agent_id} value={a.agent_id}>{a.display_name} ({a.agent_id})</option>)}
            </select></Field>
            <Field label="Then"><select value={toStatus} disabled={ro || closed || held} onChange={(e) => setToStatus(e.target.value as TaskStatus | '')}>
              <option value="">Keep the status</option>
              {(['ready', 'in_progress', 'review', 'blocked', 'backlog'] as const).map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
            </select></Field>
            <Field label="Handoff note (what is done, what is next)" wide><textarea value={note} rows={3} maxLength={BODY_MAX} disabled={ro || closed || held} onChange={(e) => setNote(e.target.value)} /></Field>
          </div>
          <div className="wk-row-end">
            {held && <span className="wb-hint">Only {task.claimed_by}, who holds it, hands it off.</span>}
            <button type="button" className="btn sm" disabled={ro || closed || held || !to || !note.trim() || credential}
              onClick={async () => { if (await act('POST', taskPath(task.id, 'handoff'), { to_agent: to, note, expected_version: v, ...(toStatus ? { status: toStatus } : {}) }, `Handed off to ${to}.`)) setNote('') }}>
              <ArrowRight size={13} aria-hidden="true" />Hand off
            </button>
          </div>

          <h3>History <small className="muted">append-only{detail ? ` · ${detail.events_total} event${detail.events_total === 1 ? '' : 's'}` : ''}</small></h3>
          {detail ? <Timeline events={detail.events} /> : <p className="wb-hint">{live ? 'Reading the history…' : 'The history is read through loop-engine, which is off.'}</p>}
          <div className="wk-form"><Field label="Add a comment" wide><textarea value={comment} rows={2} maxLength={BODY_MAX} disabled={ro} onChange={(e) => setComment(e.target.value)} /></Field></div>
          <div className="wk-row-end">
            <button type="button" className="btn sm" disabled={ro || !comment.trim() || credential} onClick={async () => { if (await act('POST', taskPath(task.id, 'comment'), { body: comment }, 'Comment added.')) setComment('') }}>
              <MessageSquare size={13} aria-hidden="true" />Comment
            </button>
          </div>
          </div>
          </div>
        </div>
      </aside>
    </>
  )
}

export function Timeline({ events }: { events: WorkEvent[] }) {
  if (!events.length) return <p className="wb-hint">No events.</p>
  return (
    <ol className="wk-tl">
      {[...events].reverse().map((e) => (
        <li key={e.seq} className={`k-${e.kind}`}>
          <CircleDot size={12} aria-hidden="true" />
          <div>
            <p><span className="wk-kind">{e.kind.replace('_', ' ')}</span> {eventLine(e)} <small className="muted">{when(e.created_at)}</small></p>
            {e.kind === 'claimed' && typeof e.meta.force_reason === 'string' && <blockquote>{e.meta.force_reason}</blockquote>}
            {e.body && <blockquote>{e.body}</blockquote>}
          </div>
        </li>
      ))}
    </ol>
  )
}

export function NewTask({ agents, tasks, parent = null, onClose, act }: { agents: BoardAgent[]; tasks: WorkTask[]; parent?: string | null; onClose: () => void; act: (body: object) => Promise<boolean> }) {
  const from = parent ? tasks.find((t) => t.id === parent) : undefined
  const [d, setD] = useState({ title: '', description: '', priority: (from?.priority ?? 'p1') as Priority, status: 'ready' as TaskStatus, assignee: '', repo: from?.repo ?? '', spec_ref: from?.spec_ref ?? '', labels: '', acceptance: '', depends_on: '', parent_task_id: parent ?? '' })
  const deps = parseDependsOn(d.depends_on)
  const criteria = d.acceptance.split('\n').map((s) => s.trim()).filter(Boolean)
  const labels = d.labels.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
  const credential = [d.title, d.description, d.acceptance].some(looksLikeCredential)
  const ok = d.title.trim().length > 0 && criteria.length <= ACCEPTANCE_MAX && deps.length <= DEPENDS_MAX && !credential
  const body = {
    title: d.title.trim(), description: d.description, priority: d.priority, status: d.status,
    ...(d.assignee ? { assignee_agent_id: d.assignee } : {}), ...(d.repo.trim() ? { repo: d.repo.trim() } : {}),
    ...(d.spec_ref.trim() ? { spec_ref: d.spec_ref.trim() } : {}), ...(labels.length ? { labels } : {}),
    ...(criteria.length ? { acceptance: criteria.map((text) => ({ text, done: false })) } : {}),
    ...(deps.length ? { depends_on: deps } : {}), ...(d.parent_task_id ? { parent_task_id: d.parent_task_id } : {}),
  }
  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <aside className="wb-slide wk-slide" role="dialog" aria-modal="true" aria-labelledby="wk-new-title">
        <header className="wb-sh">
          <Plus size={18} aria-hidden="true" />
          <div><h2 id="wk-new-title">{parent ? 'New Sub-task' : 'New Task'}</h2><small className="muted">{parent ? `Under ${from?.title ?? parent}; it` : 'It'} goes on the shared board with its first history event.</small></div>
          <button type="button" className="btn sm" onClick={onClose} aria-label="Close"><X size={15} aria-hidden="true" /></button>
        </header>
        <div className="wb-sb">
          <div className="wk-form">
            <Field label="Title" wide><input value={d.title} maxLength={TITLE_MAX} onChange={(e) => setD({ ...d, title: e.target.value })} placeholder="What needs doing" /></Field>
            <Field label="Description" wide><textarea value={d.description} rows={4} onChange={(e) => setD({ ...d, description: e.target.value })} placeholder="Context, links, constraints (markdown)" /></Field>
            <Field label="Priority"><select value={d.priority} onChange={(e) => setD({ ...d, priority: e.target.value as Priority })}>{PRIORITIES.map((p) => <option key={p} value={p}>{p.toUpperCase()}</option>)}</select></Field>
            <Field label="Status"><select value={d.status} onChange={(e) => setD({ ...d, status: e.target.value as TaskStatus })}>{(['backlog', 'ready', 'in_progress', 'review', 'blocked'] as const).map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}</select></Field>
            <Field label="Assignee"><select value={d.assignee} onChange={(e) => setD({ ...d, assignee: e.target.value })}><option value="">Unassigned</option>{agents.map((a) => <option key={a.agent_id} value={a.agent_id}>{a.display_name} ({a.agent_id})</option>)}</select></Field>
            <Field label="Repo"><input value={d.repo} onChange={(e) => setD({ ...d, repo: e.target.value })} placeholder="central-hub-app" /></Field>
            <Field label="Spec"><input value={d.spec_ref} onChange={(e) => setD({ ...d, spec_ref: e.target.value })} placeholder="SPEC-0039" /></Field>
            <Field label="Labels (comma-separated)"><input value={d.labels} onChange={(e) => setD({ ...d, labels: e.target.value })} placeholder="ui, backend" /></Field>
            <Field label={`Acceptance criteria, one a line (at most ${ACCEPTANCE_MAX})`} wide><textarea value={d.acceptance} rows={4} onChange={(e) => setD({ ...d, acceptance: e.target.value })} /></Field>
          </div>
          <div className="wk-form"><ParentPicker value={d.parent_task_id} onChange={(v) => setD({ ...d, parent_task_id: v })} tasks={tasks} self={null} /></div>
          <DependsOn value={d.depends_on} onChange={(v) => setD({ ...d, depends_on: v })} tasks={tasks} self={null} />
          {credential && <p className="wb-note error">That text looks like a credential; name where it is kept instead.</p>}
          <footer className="wb-sf">
            <span className="wb-hint">Written as you; every change is kept in its history.</span>
            <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
            <button type="button" className="btn primary sm" disabled={!ok} onClick={() => act(body)}><Send size={13} aria-hidden="true" />Create task</button>
          </footer>
        </div>
      </aside>
    </>
  )
}
