// Pure state, API contract helpers, and localStorage persistence for /chat (TinkerChat).
// Keeps exact compatibility with /api/v1/workbench/chat (specs 0038, 0043, 0044) and
// /api/v1/workbench/chat/threads, while supporting offline multi-thread persistence per workspace.
import { provenanceText, type WbHarnessJob } from './acpx'
import { detectMessageSurface, isChatSurface, type ChatSurface } from './chat-surface-helpers'
import type { WbChatThreadMessage } from './chat-threads'
import { titleFromPrompt } from './chat-workspace'
import {
  MODEL_ID_RE,
  chatHistory,
  receipt,
  type ChatMessage,
  type WbChatError,
  type WbChatQueued,
  type WbChatResult,
} from './workbench-catalog'

export const CHAT_API_PATH = '/api/v1/workbench/chat'
export const CHAT_THREADS_API_PATH = '/api/v1/workbench/chat/threads'
export const LOCAL_THREADS_KEY_PREFIX = 'hub.chat.local.threads.v1:'
export const LOCAL_THREADS_MAX = 50
export const SERVER_THREAD_ID_RE = /^ct-[0-9a-f]{8,64}$/
export const PROJECT_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const ALL_PROJECTS_FILTER = 'all'
export const DEFAULT_CHAT_PROJECT = 'general'

export interface TinkerChatMsg {
  id: string
  who: 'user' | 'agent' | 'system'
  sender: string
  text: string
  ts: string
  status?: 'ok' | 'blocked' | 'error'
  code?: string
  receiptText?: string
  provenance?: string
  actor?: string
  senderAgentId?: string
  surface?: ChatSurface
  /** Synthetic UI-only greeting; never sent to /api/v1/workbench/chat as model history. */
  synthetic?: boolean
}

export interface LocalChatThread {
  id: string
  agentId: string
  title: string
  pinned: boolean
  archived: boolean
  createdAt: string
  updatedAt: string
  messages: TinkerChatMsg[]
  projectId?: string
  mode?: 'direct' | 'room'
  parentThreadId?: string | null
  participants?: string[]
}

export interface ChatRequestBody {
  agent_id: string
  messages: ChatMessage[]
  model_id?: string
  thread_id?: string
  project_id?: string
  mode?: 'direct' | 'room'
  parent_thread_id?: string
  participants?: string[]
  sender_agent_id?: string
  idempotency_key?: string
}

export type ParsedChatResponse =
  | { kind: 'reply'; result: WbChatResult }
  | { kind: 'queued'; queued: WbChatQueued }
  | { kind: 'error'; error: WbChatError }

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Formats an ISO timestamp (or returns a short label) for message metadata. */
export function formatMsgTime(isoOrNow?: string | Date): string {
  const d = isoOrNow instanceof Date ? isoOrNow : isoOrNow ? new Date(isoOrNow) : new Date()
  if (Number.isNaN(d.getTime())) return 'now'
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

/** Formats a thread's updated timestamp compactly for the sidebar rail. */
export function formatThreadTime(iso: string | null, now: Date = new Date()): string {
  if (!iso) return 'empty'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const sameDay = d.toISOString().slice(0, 10) === now.toISOString().slice(0, 10)
  return sameDay ? `${d.toISOString().slice(11, 16)} UTC` : d.toISOString().slice(0, 10)
}

/** True when a thread id belongs to loop-engine (`ct-<hex>`), false for local offline threads. */
export const isServerThreadId = (id: string | null | undefined): id is string =>
  typeof id === 'string' && SERVER_THREAD_ID_RE.test(id)

/** Converts UI chat messages into clean `{ role, content }[]` history for loop-engine.
 *  Skips synthetic welcome messages, system receipts, and prompts followed by a system receipt. */
export function toApiHistory(messages: readonly TinkerChatMsg[]): ChatMessage[] {
  const real = messages.filter((m) => !m.synthetic)
  const out: ChatMessage[] = []
  real.forEach((m, i) => {
    const content = m.text.trim()
    if (!content) return
    if (m.who === 'agent' && m.status !== 'error' && m.status !== 'blocked') {
      out.push({ role: 'assistant', content: m.text })
    } else if (m.who === 'user' && real[i + 1]?.who !== 'system') {
      out.push({ role: 'user', content: m.text })
    }
  })
  return out
}

/** Builds the exact POST /api/v1/workbench/chat request body validated by workbench-chat.ts checkChat(). */
export function buildChatRequestBody(params: {
  agentId: string
  history: readonly TinkerChatMsg[]
  nextText: string
  modelId?: string | null
  threadId?: string | null
  projectId?: string | null
  mode?: 'direct' | 'room' | null
  parentThreadId?: string | null
  participants?: readonly string[] | null
  senderAgentId?: string | null
  idempotencyKey?: string | null
}): ChatRequestBody {
  const messages = chatHistory(toApiHistory(params.history), params.nextText)
  const body: ChatRequestBody = {
    agent_id: params.agentId,
    messages,
  }
  const model = params.modelId?.trim()
  if (model && MODEL_ID_RE.test(model)) {
    body.model_id = model
  }
  if (isServerThreadId(params.threadId)) {
    body.thread_id = params.threadId
  } else {
    const project = params.projectId?.trim().toLowerCase()
    if (project && project !== ALL_PROJECTS_FILTER && PROJECT_SLUG_RE.test(project)) {
      body.project_id = project
    }
    if (params.mode === 'direct' || params.mode === 'room') {
      body.mode = params.mode
    }
    if (isServerThreadId(params.parentThreadId)) {
      body.parent_thread_id = params.parentThreadId
    }
  }
  if (Array.isArray(params.participants) && params.participants.length > 0) {
    body.participants = [...params.participants]
  }
  const sender = params.senderAgentId?.trim()
  if (sender && /^[A-Za-z0-9@][A-Za-z0-9._:@-]{0,63}$/.test(sender)) {
    body.sender_agent_id = sender
  }
  const idem = params.idempotencyKey?.trim()
  if (idem && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(idem)) {
    body.idempotency_key = idem
  }
  return body
}

/** Parses POST /api/v1/workbench/chat's 200 reply, 202 queued harness job, or error/refusal body. */
export function parseChatApiResponse(status: number, data: unknown): ParsedChatResponse {
  const obj = isObj(data) ? data : {}
  if (status === 202 && obj.ok === true && isObj(obj.result) && typeof obj.result.job_id === 'string') {
    return { kind: 'queued', queued: obj.result as unknown as WbChatQueued }
  }
  if (status >= 200 && status < 300 && obj.ok === true && isObj(obj.result) && typeof obj.result.reply === 'string') {
    return { kind: 'reply', result: obj.result as unknown as WbChatResult }
  }
  const pick = (k: string) => (typeof obj[k] === 'string' ? (obj[k] as string) : undefined)
  return {
    kind: 'error',
    error: {
      status,
      error: pick('error') ?? 'The chat turn failed',
      reason: pick('reason') ?? null,
      code: pick('code'),
      detail: pick('detail'),
      provider_id: pick('provider_id'),
      provider_name: pick('provider_name'),
      secret_ref: pick('secret_ref'),
      model_id: pick('model_id'),
      thread_id: pick('thread_id'),
      user_message_id: pick('user_message_id'),
      assistant_message_id: pick('assistant_message_id'),
      thread_created: obj.thread_created === true,
      history_recorded: obj.history_recorded === true,
      policy: isObj(obj.policy) ? (obj.policy as WbChatError['policy']) : undefined,
    },
  }
}

/** Human-readable single-message summary for a refused or failed chat turn. */
export function formatChatErrorMessage(err: WbChatError): string {
  const base = err.error ? `${err.error[0].toUpperCase()}${err.error.slice(1)}` : 'Chat turn failed'
  const parts = [base]
  if (err.detail && err.detail.toLowerCase() !== err.error.toLowerCase()) {
    parts.push(err.detail)
  }
  if (err.provider_name || err.provider_id) {
    const provider = err.provider_name ?? err.provider_id
    parts.push(err.secret_ref ? `Provider: ${provider} (${err.secret_ref})` : `Provider: ${provider}`)
  }
  return parts.join(' — ')
}

/** Maps a completed live WbChatResult into a renderable UI message with receipt and provenance. */
export function messageFromChatResult(res: WbChatResult, fallbackAgentName: string, ts: string): TinkerChatMsg {
  const receiptParts = [receipt(res)]
  if (res.reply_truncated) receiptParts.push('reply cut at 32,000 chars')
  const provenance = res.context
    ? provenanceText(res.context, res.harness)
    : res.harness
      ? `via ${res.harness}${res.worker_id ? ` on ${res.worker_id}` : ''}`
      : undefined
  return {
    id: res.assistant_message_id ?? `a-${Date.now()}`,
    who: 'agent',
    sender: res.agent_name || fallbackAgentName,
    text: res.reply,
    ts,
    status: 'ok',
    receiptText: receiptParts.join(' · '),
    provenance,
    senderAgentId: res.agent_id,
    surface: 'agent',
  }
}

/** Maps a persisted loop-engine thread message (GET /api/v1/workbench/chat/threads/:id) to a UI message. */
export function messageFromThreadRow(
  row: WbChatThreadMessage,
  agentName: string,
  resolveAgentName?: (agentId: string) => string | undefined,
): TinkerChatMsg {
  const who: TinkerChatMsg['who'] = row.role === 'user' ? 'user' : row.role === 'assistant' ? 'agent' : 'system'
  const senderAgentId =
    typeof row.sender_agent_id === 'string' && row.sender_agent_id.trim() ? row.sender_agent_id.trim() : undefined
  const resolvedSenderName = senderAgentId ? resolveAgentName?.(senderAgentId.replace(/^@/, '')) : undefined
  const sender =
    who === 'user'
      ? resolvedSenderName ?? (senderAgentId ? `@${senderAgentId.replace(/^@/, '')}` : 'You')
      : who === 'agent'
        ? resolvedSenderName ?? (senderAgentId ? `@${senderAgentId.replace(/^@/, '')}` : agentName)
        : row.status === 'error'
          ? 'Failed'
          : 'Refused'
  const code = typeof row.metadata.code === 'string' ? row.metadata.code : undefined
  const actor = typeof row.metadata.actor === 'string' ? row.metadata.actor : undefined
  const surface = detectMessageSurface(row) ?? undefined
  const receiptText =
    who === 'agent' && row.model_id
      ? receipt({
          model_id: row.model_id,
          tokens_in: row.tokens_in,
          tokens_out: row.tokens_out,
          latency_ms: typeof row.metadata.latency_ms === 'number' ? row.metadata.latency_ms : 0,
          cost_usd: row.cost_usd,
          usage_recorded: row.usage_id !== null,
          truncated: row.metadata.truncated === true,
          tokens_per_sec: typeof row.metadata.tokens_per_sec === 'number' ? row.metadata.tokens_per_sec : undefined,
        })
      : undefined
  const harness = typeof row.metadata.harness === 'string' ? row.metadata.harness : null
  const provenance = row.metadata.context
    ? provenanceText(row.metadata.context, harness)
    : harness
      ? `via ${harness}`
      : undefined
  return {
    id: row.message_id,
    who,
    sender,
    text: row.content,
    ts: formatMsgTime(row.created_at),
    status: row.status,
    code,
    receiptText,
    provenance,
    ...(actor ? { actor } : {}),
    ...(senderAgentId ? { senderAgentId } : {}),
    ...(surface ? { surface } : {}),
  }
}

/** Maps a completed harness job without a persisted server thread into a UI message. */
export function messageFromHarnessJob(job: WbHarnessJob, agentName: string, ts: string): TinkerChatMsg {
  if (job.status === 'completed' && job.result_text !== null) {
    return {
      id: `job-${job.job_id}`,
      who: 'agent',
      sender: agentName,
      text: job.result_text,
      ts,
      status: 'ok',
      provenance: provenanceText(job.context, job.harness),
      surface: 'agent',
    }
  }
  return {
    id: `job-${job.job_id}`,
    who: 'system',
    sender: 'Harness',
    text: job.error_text ?? `The ${job.harness} job ended ${job.status}.`,
    ts,
    status: 'error',
    code: 'harness_failed',
    surface: 'system',
  }
}

// --- Local multi-thread persistence (per workspace) ------------------------------------------------------------------------

export function localThreadsStorageKey(workspaceId?: string | null): string {
  const clean = (workspaceId ?? 'default')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return `${LOCAL_THREADS_KEY_PREFIX}${clean || 'default'}`
}

export function makeWelcomeMessage(agentName: string, text?: string): TinkerChatMsg {
  return {
    id: 'welcome',
    who: 'agent',
    sender: agentName,
    text:
      text ??
      'Ready. You are in **Focus** (full chat). Turn on **Live Stage** (VNC / Terminal watch) with one click anytime, then drag the divider to size your workspace.',
    ts: 'now',
    status: 'ok',
    synthetic: true,
  }
}

export function createLocalThread(
  agentId: string,
  agentName: string,
  now: Date = new Date(),
  idOverride?: string,
  opts?: {
    projectId?: string
    mode?: 'direct' | 'room'
    title?: string
    parentThreadId?: string | null
    participants?: readonly string[]
  },
): LocalChatThread {
  const iso = now.toISOString()
  const rand = Math.random().toString(16).slice(2, 8)
  const mode = opts?.mode === 'room' ? 'room' : 'direct'
  const rawProject = opts?.projectId?.trim().toLowerCase()
  const projectId =
    rawProject && rawProject !== ALL_PROJECTS_FILTER && PROJECT_SLUG_RE.test(rawProject)
      ? rawProject
      : DEFAULT_CHAT_PROJECT
  const defaultTitle = mode === 'room' ? `#${projectId}-room` : `Chat with ${agentName}`
  const participants =
    mode === 'room'
      ? Array.from(new Set([agentId, ...(opts?.participants ?? [])].filter(Boolean)))
      : [...(opts?.participants ?? [])]
  return {
    id: idOverride ?? `local-${now.getTime().toString(36)}-${rand}`,
    agentId,
    title: opts?.title?.trim() || defaultTitle,
    pinned: false,
    archived: false,
    createdAt: iso,
    updatedAt: iso,
    messages: [makeWelcomeMessage(agentName)],
    projectId,
    mode,
    parentThreadId: opts?.parentThreadId ?? null,
    participants,
  }
}

function isDefaultLocalTitle(title: string, agentName: string): boolean {
  const t = title.trim().toLowerCase()
  return !t || t === 'new conversation' || t === `chat with ${agentName}`.toLowerCase() || t.startsWith('chat with ')
}

export function countRealMessages(messages: readonly TinkerChatMsg[]): number {
  return messages.filter((m) => !m.synthetic).length
}

export function readLocalThreads(raw: string | null | undefined): LocalChatThread[] {
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  const out: LocalChatThread[] = []
  for (const item of parsed) {
    if (!isObj(item)) continue
    if (typeof item.id !== 'string' || !item.id.trim()) continue
    if (typeof item.agentId !== 'string' || !item.agentId.trim()) continue
    if (typeof item.title !== 'string') continue
    if (!Array.isArray(item.messages)) continue
    const msgs: TinkerChatMsg[] = []
    for (const m of item.messages) {
      if (!isObj(m)) continue
      if (typeof m.id !== 'string' || typeof m.sender !== 'string' || typeof m.text !== 'string' || typeof m.ts !== 'string') continue
      if (m.who !== 'user' && m.who !== 'agent' && m.who !== 'system') continue
      msgs.push({
        id: m.id,
        who: m.who,
        sender: m.sender,
        text: m.text,
        ts: m.ts,
        ...(m.status === 'ok' || m.status === 'blocked' || m.status === 'error' ? { status: m.status } : {}),
        ...(typeof m.code === 'string' ? { code: m.code } : {}),
        ...(typeof m.receiptText === 'string' ? { receiptText: m.receiptText } : {}),
        ...(typeof m.provenance === 'string' ? { provenance: m.provenance } : {}),
        ...(typeof m.actor === 'string' && m.actor.trim() ? { actor: m.actor.trim() } : {}),
        ...(typeof m.senderAgentId === 'string' && m.senderAgentId.trim() ? { senderAgentId: m.senderAgentId.trim() } : {}),
        ...(isChatSurface(m.surface) ? { surface: m.surface } : {}),
        ...(m.synthetic === true ? { synthetic: true } : {}),
      })
    }
    const createdAt = typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString()
    const updatedAt = typeof item.updatedAt === 'string' ? item.updatedAt : createdAt
    const projectId =
      typeof item.projectId === 'string' && PROJECT_SLUG_RE.test(item.projectId)
        ? item.projectId
        : DEFAULT_CHAT_PROJECT
    const mode: 'direct' | 'room' = item.mode === 'room' ? 'room' : 'direct'
    const parentThreadId = typeof item.parentThreadId === 'string' && item.parentThreadId.trim() ? item.parentThreadId.trim() : null
    const participants = Array.isArray(item.participants)
      ? item.participants.filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      : []
    out.push({
      id: item.id,
      agentId: item.agentId,
      title: item.title.trim() || 'Untitled thread',
      pinned: item.pinned === true,
      archived: item.archived === true,
      createdAt,
      updatedAt,
      messages: msgs,
      projectId,
      mode,
      parentThreadId,
      participants,
    })
    if (out.length >= LOCAL_THREADS_MAX) break
  }
  return out
}

export function appendLocalMessages(
  threads: readonly LocalChatThread[],
  threadId: string,
  added: readonly TinkerChatMsg[],
  agentName: string,
  now: Date = new Date(),
): LocalChatThread[] {
  const iso = now.toISOString()
  return threads.map((t) => {
    if (t.id !== threadId) return t
    const hadRealUser = t.messages.some((m) => !m.synthetic && m.who === 'user')
    const firstUser = !hadRealUser ? added.find((m) => !m.synthetic && m.who === 'user') : undefined
    const autoTitle =
      firstUser && t.mode !== 'room' && isDefaultLocalTitle(t.title, agentName)
        ? titleFromPrompt(firstUser.text)
        : null
    let nextParticipants = t.participants ?? []
    if (t.mode === 'room') {
      const merged = new Set<string>(nextParticipants.length > 0 ? nextParticipants : [t.agentId])
      for (const m of added) {
        if (m.senderAgentId) merged.add(m.senderAgentId)
        else if (m.actor) merged.add(m.actor)
      }
      nextParticipants = Array.from(merged)
    }
    return {
      ...t,
      title: autoTitle ?? t.title,
      updatedAt: iso,
      messages: [...t.messages, ...added],
      ...(t.mode === 'room' ? { participants: nextParticipants } : {}),
    }
  })
}

export function renameLocalThread(
  threads: readonly LocalChatThread[],
  threadId: string,
  nextTitle: string,
  now: Date = new Date(),
): LocalChatThread[] {
  const clean = nextTitle.trim().slice(0, 120)
  if (!clean) return [...threads]
  const iso = now.toISOString()
  return threads.map((t) => (t.id === threadId ? { ...t, title: clean, updatedAt: iso } : t))
}

export function togglePinLocalThread(threads: readonly LocalChatThread[], threadId: string): LocalChatThread[] {
  return threads.map((t) => (t.id === threadId ? { ...t, pinned: !t.pinned } : t))
}

export function toggleArchiveLocalThread(
  threads: readonly LocalChatThread[],
  threadId: string,
  now: Date = new Date(),
): LocalChatThread[] {
  const iso = now.toISOString()
  return threads.map((t) => (t.id === threadId ? { ...t, archived: !t.archived, updatedAt: iso } : t))
}

export function deleteLocalThread(threads: readonly LocalChatThread[], threadId: string): LocalChatThread[] {
  return threads.filter((t) => t.id !== threadId)
}

export function filterAndSortLocalThreads(
  threads: readonly LocalChatThread[],
  opts: { query: string; includeArchived: boolean },
): LocalChatThread[] {
  const words = opts.query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const filtered = threads.filter((t) => {
    if (!opts.includeArchived && t.archived) return false
    if (words.length === 0) return true
    const haystack = `${t.title} ${t.agentId} ${t.messages
      .filter((m) => !m.synthetic)
      .map((m) => m.text)
      .join(' ')}`.toLowerCase()
    return words.every((w) => haystack.includes(w))
  })
  return [...filtered].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    return b.updatedAt.localeCompare(a.updatedAt)
  })
}

// --- Projects -> Coordinators -> Multi-Agent Rooms & @mention helpers (spec 0083) -------------------------------------------

export function collectProjectIds(
  threads: ReadonlyArray<{ project_id?: string | null; projectId?: string | null }>,
  extraProjects: readonly string[] = [],
): string[] {
  const dynamic = new Set<string>()
  for (const t of threads) {
    const raw = (t.project_id ?? t.projectId ?? '').trim().toLowerCase()
    if (raw && raw !== DEFAULT_CHAT_PROJECT && raw !== ALL_PROJECTS_FILTER && PROJECT_SLUG_RE.test(raw)) {
      dynamic.add(raw)
    }
  }
  for (const p of extraProjects) {
    const clean = p.trim().toLowerCase()
    if (clean && clean !== DEFAULT_CHAT_PROJECT && clean !== ALL_PROJECTS_FILTER && PROJECT_SLUG_RE.test(clean)) {
      dynamic.add(clean)
    }
  }
  return [DEFAULT_CHAT_PROJECT, ...Array.from(dynamic).sort((a, b) => a.localeCompare(b))]
}

export function isCoordinatorAgent(agent: { id: string; name?: string; role?: string }): boolean {
  const id = agent.id.trim().toLowerCase()
  if (id === 'coordinator' || id.startsWith('coordinator-') || id.endsWith('-coordinator')) return true
  if (/\bcoordinator\b/i.test(agent.role ?? '')) return true
  if (/\bcoordinator\b/i.test(agent.name ?? '')) return true
  return false
}

export interface GroupedProjectThreads<T> {
  coordinator: T[]
  rooms: T[]
  direct: T[]
}

export function groupThreadsBySection<T>(
  threads: readonly T[],
  getMeta: (t: T) => { agentId: string; mode?: 'direct' | 'room' | null; projectId?: string | null },
  opts: { activeProject: string; coordinatorIds: ReadonlySet<string> },
): GroupedProjectThreads<T> {
  const coordinator: T[] = []
  const rooms: T[] = []
  const direct: T[] = []
  const projectFilter = opts.activeProject.trim().toLowerCase() || ALL_PROJECTS_FILTER
  for (const t of threads) {
    const meta = getMeta(t)
    const pid = (meta.projectId ?? '').trim().toLowerCase() || DEFAULT_CHAT_PROJECT
    if (projectFilter !== ALL_PROJECTS_FILTER && pid !== projectFilter) continue
    if (meta.mode === 'room') {
      rooms.push(t)
    } else if (opts.coordinatorIds.has(meta.agentId)) {
      coordinator.push(t)
    } else {
      direct.push(t)
    }
  }
  return { coordinator, rooms, direct }
}

export function normalizeRoomTopicTitle(rawTitle: string, projectId: string): string {
  const trimmed = rawTitle.trim()
  if (!trimmed) {
    const slug = projectId && projectId !== ALL_PROJECTS_FILTER ? projectId : DEFAULT_CHAT_PROJECT
    return `#${slug}-topic`
  }
  return trimmed.startsWith('#') ? trimmed.slice(0, 120) : `#${trimmed}`.slice(0, 120)
}

export function extractMentionedAgentId(text: string, rosterIds: readonly string[]): string | null {
  if (!text || rosterIds.length === 0) return null
  const sortedIds = [...rosterIds].sort((a, b) => b.length - a.length)
  const mentionMatches = text.matchAll(/(?:^|\s)@([a-z0-9][a-z0-9_-]{0,63})\b/gi)
  for (const match of mentionMatches) {
    const candidate = (match[1] ?? '').toLowerCase()
    const exact = sortedIds.find((id) => id.toLowerCase() === candidate)
    if (exact) return exact
  }
  return null
}

export function insertAgentMention(currentInput: string, agentId: string): string {
  const cleanId = agentId.replace(/^@+/, '').trim()
  if (!cleanId) return currentInput
  const token = `@${cleanId}`
  if (new RegExp(`(?:^|\\s)@${cleanId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(currentInput)) {
    return currentInput
  }
  const base = currentInput.trimEnd()
  return base ? `${base} ${token} ` : `${token} `
}

export function mintTurnIdempotencyKey(threadKey: string, seqHint: number, nowMs: number = Date.now()): string {
  const prefix = threadKey.startsWith('ct-') ? 'ct' : 'draft'
  const stamp = String(Math.abs(Math.floor(nowMs)) % 1_000_000).padStart(6, '0')
  const nonce = String(Math.floor(Math.random() * 9000) + 1000)
  return `turn-${prefix}-${Math.max(0, Math.floor(seqHint))}-${stamp}-${nonce}`
}
