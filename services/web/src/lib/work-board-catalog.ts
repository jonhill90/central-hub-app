// The task board's shapes and pure helpers (spec 0039): what /api/v1/workbench/tasks/* answers, loop-engine's rules for
// a task restated (its work_store.py; this app never imports loop-engine, AGENTS.md rule 9), and the checks that keep an
// answer to the contract's fields. Nothing here reads or calls anything, so the /work client component, the route checks
// in work-board.ts and the read-only fallback in runs.ts all import it.

export const TASK_STATUSES = ['backlog', 'ready', 'in_progress', 'review', 'blocked', 'done', 'cancelled'] as const
export const CLOSED_STATUSES = ['done', 'cancelled'] as const
export const PRIORITIES = ['p0', 'p1', 'p2', 'p3'] as const
export const EVENT_KINDS = ['created', 'updated', 'claimed', 'released', 'handoff', 'status_changed', 'comment', 'run_linked'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]
export type Priority = (typeof PRIORITIES)[number]
export type EventKind = (typeof EVENT_KINDS)[number]

export const TASK_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/
export const ACTOR_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/
export const SPEC_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,63}$/
export const LABEL_RE = /^[a-z0-9][a-z0-9._:/-]{0,39}$/
export const TITLE_MAX = 200
export const DESCRIPTION_MAX = 16_000
export const BODY_MAX = 8_000
export const REASON_MAX = 500
export const CRITERION_MAX = 500
export const LABELS_MAX = 20
export const ACCEPTANCE_MAX = 30
export const LIST_DEFAULT = 200
export const LIST_MAX = 500
export const EVENTS_MAX = 200
/** A credential's look, as loop-engine's work_store.py has it: a key's prefix at the start or after a separator,
 *  `Bearer ` and a token, or a private key block. A long hex run is allowed: a task often quotes a commit SHA. */
export const CREDENTIAL_RE = /(?:^|[\s:/="'(])(?:sk-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s+[A-Za-z0-9._~+/=-]{8,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/i

export interface Criterion { text: string; done: boolean }
export interface WorkTask {
  id: string; title: string; description: string; status: TaskStatus; priority: Priority
  assignee_agent_id: string | null; created_by: string; claimed_by: string | null; claimed_at: string | null
  parent_task_id: string | null; run_id: string | null; repo: string; spec_ref: string
  labels: string[]; acceptance: Criterion[]; version: number; created_at: string; updated_at: string
}
export interface WorkEvent {
  seq: number; task_id: string; kind: EventKind; actor: string; from_agent: string | null; to_agent: string | null
  body: string; meta: Record<string, unknown>; created_at: string
}
export type StatusCounts = Record<TaskStatus, number>
export interface WorkTaskList { tasks: WorkTask[]; count: number; total: number; limit: number; counts_by_status: StatusCounts }
export interface WorkTaskDetail { task: WorkTask; events: WorkEvent[]; events_total: number }
export interface WorkTaskWrite { task: WorkTask; events: WorkEvent[] }
export interface BoardAgent { agent_id: string; display_name: string }

/** What /work read on the server: `off` with LOOP_ENGINE_API_URL unset (then `fallback` may hold a read-only copy of
 *  the board from facts-db), `signed_out`, or `on`; tasks null with its reason when the read failed. */
export interface WorkBoardView {
  state: 'off' | 'signed_out' | 'on'
  canWrite: boolean
  actor: string | null
  board: WorkTaskList | null
  agents: BoardAgent[] | null
  notes: { tasks?: string; agents?: string }
  /** Spec 0039: the board read straight from schema loop while loop control is off; read-only, no timeline. */
  fallback?: { board: WorkTaskList | null; note: string | null }
}

export const COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: 'backlog', label: 'Backlog' }, { status: 'ready', label: 'Ready' }, { status: 'in_progress', label: 'In Progress' },
  { status: 'review', label: 'Review' }, { status: 'blocked', label: 'Blocked' }, { status: 'done', label: 'Done' },
]
export const STATUS_LABELS: Record<TaskStatus, string> = {
  backlog: 'Backlog', ready: 'Ready', in_progress: 'In Progress', review: 'Review', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled',
}

// --- the answer checks -------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const chars = (s: string) => [...s].length
const str = (v: unknown, max: number): v is string => typeof v === 'string' && chars(v) <= max
const time = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/.test(v)
const match = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v)
const orNull = (v: unknown, re: RegExp) => v === null || match(v, re)
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const TASK_KEYS = ['id', 'title', 'description', 'status', 'priority', 'assignee_agent_id', 'created_by', 'claimed_by', 'claimed_at', 'parent_task_id', 'run_id', 'repo', 'spec_ref', 'labels', 'acceptance', 'version', 'created_at', 'updated_at'] as const
const EVENT_KEYS = ['seq', 'task_id', 'kind', 'actor', 'from_agent', 'to_agent', 'body', 'meta', 'created_at'] as const

/** A task as loop-engine stores it, kept to the contract's fields; null when any is not what the contract says. */
export function taskOut(r: unknown): WorkTask | null {
  if (!isObj(r)) return null
  const ok = match(r.id, TASK_ID_RE) && str(r.title, TITLE_MAX) && chars(r.title as string) >= 1 && str(r.description, DESCRIPTION_MAX)
    && (TASK_STATUSES as readonly unknown[]).includes(r.status) && (PRIORITIES as readonly unknown[]).includes(r.priority)
    && orNull(r.assignee_agent_id, ACTOR_RE) && match(r.created_by, ACTOR_RE) && orNull(r.claimed_by, ACTOR_RE)
    && (r.claimed_at === null || time(r.claimed_at)) && (r.claimed_by === null) === (r.claimed_at === null)
    && orNull(r.parent_task_id, TASK_ID_RE) && orNull(r.run_id, RUN_ID_RE)
    && (r.repo === '' || match(r.repo, REPO_RE)) && (r.spec_ref === '' || match(r.spec_ref, SPEC_REF_RE))
    && Array.isArray(r.labels) && r.labels.length <= LABELS_MAX && r.labels.every((l) => match(l, LABEL_RE))
    && Array.isArray(r.acceptance) && r.acceptance.length <= ACCEPTANCE_MAX
    && r.acceptance.every((c) => isObj(c) && str(c.text, CRITERION_MAX) && typeof c.done === 'boolean')
    && Number.isInteger(r.version) && (r.version as number) >= 1 && time(r.created_at) && time(r.updated_at)
  if (!ok) return null
  const out = Object.fromEntries(TASK_KEYS.map((k) => [k, r[k]])) as unknown as WorkTask
  return { ...out, labels: [...out.labels], acceptance: out.acceptance.map((c) => ({ text: c.text, done: c.done })) }
}

/** An event as loop-engine appended it; its meta is kept only as an object of plain values. */
export function eventOut(r: unknown): WorkEvent | null {
  if (!isObj(r)) return null
  const plain = (v: unknown): boolean => v === null || ['string', 'number', 'boolean'].includes(typeof v) || (Array.isArray(v) && v.length <= 50 && v.every(plain))
  const ok = count(r.seq) && (r.seq as number) >= 1 && match(r.task_id, TASK_ID_RE) && (EVENT_KINDS as readonly unknown[]).includes(r.kind)
    && match(r.actor, ACTOR_RE) && orNull(r.from_agent, ACTOR_RE) && orNull(r.to_agent, ACTOR_RE) && str(r.body, BODY_MAX)
    && isObj(r.meta) && Object.keys(r.meta).length <= 20 && Object.values(r.meta).every(plain) && time(r.created_at)
  return ok ? Object.fromEntries(EVENT_KEYS.map((k) => [k, r[k]])) as unknown as WorkEvent : null
}

export function countsOut(r: unknown): StatusCounts | null {
  if (!isObj(r) || !TASK_STATUSES.every((s) => count(r[s]))) return null
  return Object.fromEntries(TASK_STATUSES.map((s) => [s, r[s]])) as StatusCounts
}

export function taskListOut(r: unknown): WorkTaskList | null {
  if (!isObj(r) || !Array.isArray(r.tasks) || r.tasks.length > LIST_MAX || !count(r.total) || !count(r.limit)) return null
  const tasks = r.tasks.map(taskOut)
  const counts = countsOut(r.counts_by_status)
  if (!tasks.every(Boolean) || !counts) return null
  return { tasks: tasks as WorkTask[], count: tasks.length, total: r.total as number, limit: r.limit as number, counts_by_status: counts }
}

export function taskDetailOut(r: unknown): WorkTaskDetail | null {
  if (!isObj(r) || !Array.isArray(r.events) || r.events.length > EVENTS_MAX || !count(r.events_total)) return null
  const task = taskOut(r.task)
  const events = r.events.map(eventOut)
  return task && events.every(Boolean) ? { task, events: events as WorkEvent[], events_total: r.events_total as number } : null
}

export function taskWriteOut(r: unknown): WorkTaskWrite | null {
  if (!isObj(r) || !Array.isArray(r.events) || r.events.length > 10) return null
  const task = taskOut(r.task)
  const events = r.events.map(eventOut)
  return task && events.every(Boolean) ? { task, events: events as WorkEvent[] } : null
}

// --- the page's helpers ------------------------------------------------------------------------------------------------

/** The header's live counts: "3 ready · 2 in progress · 1 in review · 1 blocked". */
export function countsLine(c: StatusCounts): string {
  return `${c.ready} ready · ${c.in_progress} in progress · ${c.review} in review · ${c.blocked} blocked`
}

/** How many acceptance criteria are done, as "2/4"; null when there are none. */
export function progress(t: Pick<WorkTask, 'acceptance'>): string | null {
  return t.acceptance.length ? `${t.acceptance.filter((c) => c.done).length}/${t.acceptance.length}` : null
}

export interface BoardFilter { q: string; priority: Priority | 'all'; assignee: string; repo: string }
export const NO_FILTER: BoardFilter = { q: '', priority: 'all', assignee: '', repo: '' }
/** The filter strip: every word of the search in the task's title, id, repo, spec or labels; the priority; the
 *  assignee ('' any, '-' unassigned); the repo ('' any). */
export function filterTasks(tasks: WorkTask[], f: BoardFilter): WorkTask[] {
  const words = f.q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return tasks.filter((t) => {
    const hay = `${t.title} ${t.id} ${t.repo} ${t.spec_ref} ${t.labels.join(' ')} ${t.assignee_agent_id ?? ''}`.toLowerCase()
    return words.every((w) => hay.includes(w))
      && (f.priority === 'all' || t.priority === f.priority)
      && (f.assignee === '' || (f.assignee === '-' ? t.assignee_agent_id === null : t.assignee_agent_id === f.assignee))
      && (f.repo === '' || t.repo === f.repo)
  })
}

/** The board's columns, each with its tasks in the list's order; cancelled tasks are counted under Done, not shown. */
export function columns(tasks: WorkTask[]): { status: TaskStatus; label: string; tasks: WorkTask[] }[] {
  return COLUMNS.map((c) => ({ ...c, tasks: tasks.filter((t) => t.status === c.status) }))
}

/** One line of the timeline, in words: "rex handed off to neon", "status ready → in progress". */
export function eventLine(e: WorkEvent): string {
  const s = (v: unknown) => (typeof v === 'string' && v in STATUS_LABELS ? STATUS_LABELS[v as TaskStatus] : String(v ?? '—'))
  switch (e.kind) {
    case 'created': return `${e.actor} created the task${e.to_agent ? ` for ${e.to_agent}` : ''}`
    case 'claimed': return e.meta.forced ? `${e.actor} took the claim from ${e.from_agent ?? 'nobody'}` : `${e.actor} claimed it`
    case 'released': return `${e.actor} released ${e.from_agent ?? 'the'} claim`
    case 'handoff': return `${e.from_agent ?? e.actor} → ${e.to_agent ?? '?'}`
    case 'status_changed': return `${e.actor}: ${s(e.meta.from)} → ${s(e.meta.to)}`
    case 'run_linked': return `${e.actor} linked run ${String(e.meta.run_id ?? '')}`
    case 'comment': return `${e.actor} commented`
    default: return `${e.actor} changed ${Array.isArray(e.meta.fields) ? (e.meta.fields as unknown[]).join(', ') : 'the task'}`
  }
}

/** Whether a piece of text would be refused for looking like a credential. */
export const looksLikeCredential = (s: string) => CREDENTIAL_RE.test(s)
