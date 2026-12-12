// /chat's threads on the page (spec 0043): the shapes /api/v1/workbench/chat/threads answers, and the pure steps the page
// takes with them: which kept messages go back to the model as history, and what a reply prefills in the Create Task
// and Assert Fact drawers. Nothing here reads or sends anything; the page does, through workbench-api.ts.
import { CREDENTIAL_RE, ENTITY_KEY_RE, OBJECT_MAX, type Ontology, evidenceFor } from './ontology'
import { DESCRIPTION_MAX, TITLE_MAX } from './work-board-catalog'
import type { ChatMessage, WbChatContext } from './workbench-catalog'

export type WbThreadMode = 'direct' | 'room'

export interface WbChatThread {
  thread_id: string; agent_id: string; title: string; task_id: string | null; run_id: string | null; archived: boolean
  message_count: number; last_message_at: string | null; created_at: string; updated_at: string
  project_id?: string; mode?: WbThreadMode; parent_thread_id?: string | null; participants?: string[]
}
export interface WbChatThreadMessage {
  message_id: string; thread_id: string; seq: number; role: 'user' | 'assistant' | 'system'; status: 'ok' | 'blocked' | 'error'
  content: string; provider_id: string | null; model_id: string | null; usage_id: string | null; tokens_in: number; tokens_out: number
  cost_usd: string | null; created_at: string
  sender_agent_id?: string | null; idempotency_key?: string | null
  /** Plain values by key; spec 0044's `context` is the one object, and `harness`, `harness_job_id` and `worker_id` name a harness turn. */
  metadata: { [key: string]: string | number | boolean | WbChatContext | undefined; context?: WbChatContext }
}
export interface WbChatThreadList {
  threads: WbChatThread[]
  count: number
  total: number
  filters: { agent_id: string | null; include_archived: boolean; project_id?: string | null; mode?: WbThreadMode | null }
}
export interface WbChatThreadDetail { thread: WbChatThread; messages: WbChatThreadMessage[]; messages_total: number; truncated: boolean }

export const THREADS_API = '/api/v1/workbench/chat/threads'
export const threadPath = (id: string) => `${THREADS_API}/${encodeURIComponent(id)}`
export const threadsQuery = (agentId: string, archived: boolean) =>
  `${THREADS_API}?${new URLSearchParams({ agent_id: agentId, ...(archived ? { include_archived: 'true' } : {}) })}`

export function projectThreadsQuery(opts: {
  agentId?: string | null
  projectId?: string | null
  mode?: WbThreadMode | null
  includeArchived?: boolean
} = {}): string {
  const params = new URLSearchParams()
  if (opts.agentId) params.set('agent_id', opts.agentId)
  if (opts.projectId && opts.projectId !== 'all') params.set('project_id', opts.projectId)
  if (opts.mode) params.set('mode', opts.mode)
  if (opts.includeArchived) params.set('include_archived', 'true')
  const qs = params.toString()
  return qs ? `${THREADS_API}?${qs}` : THREADS_API
}

/** The kept messages that go back to the model as the conversation: each answered prompt and its reply. A prompt whose
 *  turn was refused or failed (a system receipt follows it) and the receipt itself are left out, so the model sees
 *  user and assistant in turn, never a refusal as if it had said it. */
export function threadHistory(messages: readonly Pick<WbChatThreadMessage, 'role' | 'status' | 'content'>[]): ChatMessage[] {
  const out: ChatMessage[] = []
  messages.forEach((m, i) => {
    if (m.role === 'assistant' && m.status === 'ok') out.push({ role: 'assistant', content: m.content })
    else if (m.role === 'user' && !(messages[i + 1]?.role === 'system')) out.push({ role: 'user', content: m.content })
  })
  return out
}

/** A reply's first line with words, its Markdown marks taken off, cut at `max` characters and said so. */
export function firstLine(text: string, max: number): string {
  const line = text.split('\n').map((l) => l.replace(/^\s*(?:[#>*+-]+|\d+[.)])\s*/, '').replace(/[*_`]+/g, '').trim()).find(Boolean) ?? ''
  const chars = [...line]
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : line
}

export interface TaskDraft { title: string; description: string; assignee_agent_id: string; priority: 'p0' | 'p1' | 'p2' | 'p3' }

/** What a reply prefills in Create Task: its first line as the title, the reply as the description with where it came
 *  from, and the agent as the assignee. */
export function taskDraftFrom(reply: string, agentId: string, thread: Pick<WbChatThread, 'thread_id' | 'title'> | null, messageId: string | null): TaskDraft {
  const source = thread ? `\n\n— From /chat: "${thread.title}" (${thread.thread_id}${messageId ? `, ${messageId}` : ''}).` : ''
  const room = DESCRIPTION_MAX - [...source].length
  const body = [...reply].length > room ? `${[...reply].slice(0, room - 1).join('')}…` : reply
  return { title: firstLine(reply, 120) || 'Follow up from chat', description: body + source, assignee_agent_id: agentId, priority: 'p1' }
}

/** The task's body as POST /api/v1/workbench/tasks takes it; null when the title or description is out of bounds. */
export function taskBody(d: TaskDraft): Record<string, unknown> | null {
  const title = d.title.trim()
  if (!title || [...title].length > TITLE_MAX || [...d.description].length > DESCRIPTION_MAX) return null
  return { title, description: d.description, priority: d.priority, assignee_agent_id: d.assignee_agent_id || null, labels: ['from-chat'] }
}

export interface FactDraft { kind: string; slug: string; predicate: string; object: string; trust_grade: string; evidence_kind: string; evidence_ref: string; evidence_text: string }

/** What a reply prefills in Assert Fact: the agent as the subject, its status as a value from the reply's first line,
 *  graded `inferred` from `inferred` evidence (an agent's reply is its reasoning, not a measurement), the evidence named
 *  by the chat message and the reply as the evidence text, which loop-engine hashes and does not keep. */
export function factDraftFrom(reply: string, agentId: string, threadId: string | null, messageId: string | null, o: Ontology): FactDraft {
  const kind = o.entity_kinds.some((k) => k.kind === 'agent') ? 'agent' : o.entity_kinds[0]?.kind ?? 'agent'
  const predicate = o.predicates.some((p) => p.predicate === 'status') ? 'status' : o.predicates[0]?.predicate ?? 'status'
  const grade = o.trust_grades.some((g) => g.grade === 'inferred') ? 'inferred' : o.trust_grades[0]?.grade ?? 'inferred'
  const evidence = evidenceFor(grade, o)
  return {
    kind, slug: agentId, predicate, object: firstLine(reply, Math.min(OBJECT_MAX, 160)), trust_grade: grade,
    evidence_kind: evidence.includes('inferred') ? 'inferred' : evidence[0] ?? 'inferred',
    evidence_ref: threadId ? `chat:${threadId}${messageId ? `/${messageId}` : ''}` : 'chat:reply', evidence_text: reply.slice(0, 16_000),
  }
}

/** Whether a fact draft can be sent: a valid subject, an object and evidence, the evidence kind the grade allows, and
 *  nothing that looks like a credential. */
export function factReady(d: FactDraft, o: Ontology): boolean {
  return ENTITY_KEY_RE.test(`${d.kind}:${d.slug}`) && Boolean(d.object.trim()) && Boolean(d.evidence_ref.trim()) && Boolean(d.evidence_text.trim())
    && evidenceFor(d.trust_grade, o).includes(d.evidence_kind) && ![d.slug, d.object, d.evidence_ref].some((v) => CREDENTIAL_RE.test(v))
}

/** A thread's time as the sidebar shows it: the time today, else the date. */
export function threadWhen(iso: string | null, now: Date = new Date()): string {
  if (!iso) return 'no messages'
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return ''
  const sameDay = t.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)
  return sameDay ? t.toISOString().slice(11, 16) + ' UTC' : t.toISOString().slice(0, 10)
}
