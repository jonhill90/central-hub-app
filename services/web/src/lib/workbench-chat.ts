// /api/v1/workbench/chat (spec 0038): one live chat turn with a workbench agent, sent to `loop-engine serve`'s
// POST /workbench/chat, which asks the policy gate first, reads the provider's key from its secret_ref, calls the
// provider and writes the usage ledger. The same order as every workbench change (workbench-control.ts):
//
// 1. off: with LOOP_ENGINE_API_URL unset it answers 503 `loop_control_not_configured` and makes no call;
// 2. from this site: the X-Central-Hub-Action: 1 header and a same-origin Origin, else 403 `forbidden_cross_origin`;
// 3. a valid session (401) of a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403: a turn spends money;
// 4. the body checked here (agent_id, 1 to 40 messages of 1 to 32,000 characters, 200,000 in all, the last the
//    user's, and an optional model_id), else 400 naming the field;
// 5. one request, allowed CHAT_TIMEOUT_MS since a model may think; the answer kept to the contract's fields.
//
// Spec 0043: a turn may name `thread_id`, and every answer (a reply or a refusal kept as a receipt) names the thread it
// was kept in and its two messages' ids. /api/v1/workbench/chat/threads lists, makes, reads and changes the threads
// (loop-engine's /workbench/chat/threads, chat_threads.py) by the same order, every one of them admins only, since a
// transcript is what an admin typed and was answered; reads need no same-origin header, changes do.
//
// Spec 0044: every reply names the context loop-engine injected (skills and facts, by the ontology's version), and a
// turn on an acpx_harness provider is a job an acpx worker runs: a reply within loop-engine's wait names the job and the
// worker; one still running is passed on as loop-engine's 202 (`queued`, `claimed` or `running` and the job's id), and
// its reply is kept in the thread when the worker completes, read back through /api/v1/workbench/harness/jobs/<id>
// (harness-workers.ts) and the thread.
//
// A refusal carries the app's fixed sentence for its reason and, when loop-engine said why, its `code` and `detail`
// (a fixed sentence, or a provider's error redacted of the key) and the provider and secret_ref to fix. No key is ever
// sent here, received or shown.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { contextOut } from './harness-workers'
import { ACPX_HARNESSES, ACTOR_HEADER, MODEL_ID, PROVIDER_KINDS, SLUG, WB_REASONS, changeActor, checkSecretRef, chars, isObj, looksLikeAKey, moneyText, refusal, type WbReason } from './workbench-control'

export const CHAT_PATH = '/workbench/chat'
export const CHAT_MAX_REQUEST = 1024 * 1024 // loop-engine's MAX_BODY: 200,000 characters of up to 4 bytes, and the JSON
export const CHAT_TIMEOUT_MS = 120_000 // loop-engine gives a provider 90 seconds
export const CHAT_MAX_MESSAGES = 40
export const CHAT_MAX_CONTENT = 32_000
export const CHAT_MAX_TOTAL = 200_000
const DETAIL_MAX = 300

/** loop-engine's refusal codes (workbench_chat.py, secret_resolver.py), each with the app's status and reason. */
export const CHAT_CODES: Record<string, { status: number; reason: WbReason }> = {
  bad_request: { status: 400, reason: 'bad_request' },
  no_model_configured: { status: 400, reason: 'bad_request' },
  agent_not_found: { status: 404, reason: 'not_found' },
  model_not_allowed: { status: 403, reason: 'policy_denied' },
  rpm_denied: { status: 403, reason: 'policy_denied' },
  tokens_denied: { status: 403, reason: 'policy_denied' },
  policy_invalid: { status: 403, reason: 'policy_denied' },
  // Spec 0040: an agent with a dollar cap is refused a model that has no price.
  cost_unpriced: { status: 403, reason: 'policy_denied' },
  rpm_exceeded: { status: 429, reason: 'budget_exceeded' },
  daily_tokens_exceeded: { status: 429, reason: 'budget_exceeded' },
  daily_cost_exceeded: { status: 429, reason: 'budget_exceeded' },
  budget_probe_error: { status: 503, reason: 'budget_unavailable' },
  model_not_available: { status: 422, reason: 'model_not_available' },
  provider_disabled: { status: 422, reason: 'model_not_available' },
  secret_not_mounted: { status: 503, reason: 'secret_unavailable' },
  secret_ref_missing: { status: 503, reason: 'secret_unavailable' },
  secret_ref_disallowed: { status: 503, reason: 'secret_unavailable' },
  secret_invalid: { status: 503, reason: 'secret_unavailable' },
  provider_error: { status: 502, reason: 'provider_error' },
  // Spec 0075: a provider c1 cannot reach (the VPS without the vps-egress proxy, say); nothing was dialled.
  egress_not_allowed: { status: 409, reason: 'model_not_available' },
  // Spec 0043: the thread a turn names.
  thread_not_found: { status: 404, reason: 'not_found' },
  thread_archived: { status: 409, reason: 'conflict' },
  thread_agent_mismatch: { status: 409, reason: 'conflict' },
  // Spec 0044: a harness job that failed (a receipt in the thread, like provider_error), and no online worker for it.
  harness_failed: { status: 502, reason: 'provider_error' },
  harness_unavailable: { status: 503, reason: 'model_not_available' },
}

type Json = Record<string, unknown>
const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }

// Spec 0043: loop-engine's ids (chat_threads.py); spec 0044's harness job and worker.
export const THREAD_ID = /^ct-[0-9a-f]{8,64}$/
const JOB_ID = /^hj-[0-9a-f]{8,64}$/
const WORKER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const MESSAGE_ID = /^cm-[0-9a-f]{8,64}$/
const USAGE_ID = /^[0-9]{1,19}$/
export const THREAD_TITLE_MAX = 120
const TASK_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const PROJECT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const THREAD_MODES = ['direct', 'room'] as const
export type ThreadMode = (typeof THREAD_MODES)[number]
export const PARTICIPANT_ID = /^[A-Za-z0-9@][A-Za-z0-9._:@-]{0,127}$/
export const PARTICIPANTS_MAX = 32
export const SENDER_AGENT_ID = /^[A-Za-z0-9@][A-Za-z0-9._:@-]{0,63}$/
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const threadId = (v: unknown): string => (typeof v === 'string' && THREAD_ID.test(v) ? v : bad('thread_id is ct- and 8 to 64 lower-case hex digits'))
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u
const KEY_LIKE = /(?:^|[\s:/=])(?:sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s)/i
const notKey = (v: string, field: string): string =>
  looksLikeAKey(v) || KEY_LIKE.test(v) ? bad(`${field} looks like it holds a key; it is not stored`) : v

export function checkProjectId(v: unknown): string {
  if (typeof v !== 'string' || !PROJECT_ID.test(v)) bad('project_id is 1 to 64 lower-case letters, digits, \'.\', \'_\' or \'-\'')
  return notKey(v as string, 'project_id')
}

export function checkThreadMode(v: unknown): ThreadMode {
  if (v !== 'direct' && v !== 'room') bad('mode is direct or room')
  return v as ThreadMode
}

export function checkParticipants(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > PARTICIPANTS_MAX) bad(`participants is a list of at most ${PARTICIPANTS_MAX} participant ids`)
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of v as unknown[]) {
    if (typeof item !== 'string' || !PARTICIPANT_ID.test(item)) return bad('each participant is 1 to 128 letters, digits, \'.\', \'_\', \':\', \'@\' or \'-\'')
    notKey(item, 'participants')
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

export function checkSenderAgentId(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !SENDER_AGENT_ID.test(v)) bad('sender_agent_id is null or 1 to 64 letters, digits, \'.\', \'_\', \':\', \'@\' or \'-\'')
  return notKey(v as string, 'sender_agent_id')
}

export function checkIdempotencyKey(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !IDEMPOTENCY_KEY.test(v)) bad('idempotency_key is null or 1 to 128 letters, digits, \'.\', \'_\', \':\' or \'-\'')
  return notKey(v as string, 'idempotency_key')
}

const CHAT_REQUEST_KEYS = [
  'agent_id', 'messages', 'model_id', 'thread_id',
  'project_id', 'mode', 'parent_thread_id', 'participants', 'sender_agent_id', 'idempotency_key',
]

/** The request loop-engine takes, checked: its fields, never their values, in any refusal. */
export function checkChat(body: Json): Json {
  // A fixed sentence: a field's name is the caller's text, and could carry anything.
  if (Object.keys(body).some((k) => !CHAT_REQUEST_KEYS.includes(k))) {
    bad('the body takes only agent_id, messages, model_id, thread_id, project_id, mode, parent_thread_id, participants, sender_agent_id and idempotency_key')
  }
  if (typeof body.agent_id !== 'string' || !SLUG.test(body.agent_id)) bad('agent_id is 1 to 64 lower-case letters, digits, \'_\' or \'-\'')
  const out: Json = { agent_id: body.agent_id }
  if (body.model_id !== undefined && body.model_id !== null) {
    if (typeof body.model_id !== 'string' || !MODEL_ID.test(body.model_id)) bad('model_id is a model id: letters, digits and . _ : / @ + -')
    out.model_id = body.model_id
  }
  if (body.thread_id !== undefined && body.thread_id !== null) out.thread_id = threadId(body.thread_id)
  if (body.project_id !== undefined && body.project_id !== null) out.project_id = checkProjectId(body.project_id)
  if (body.mode !== undefined && body.mode !== null) out.mode = checkThreadMode(body.mode)
  if (body.parent_thread_id !== undefined && body.parent_thread_id !== null) {
    out.parent_thread_id = typeof body.parent_thread_id === 'string' && THREAD_ID.test(body.parent_thread_id)
      ? body.parent_thread_id
      : bad('parent_thread_id is null or ct- and 8 to 64 lower-case hex digits')
  }
  if (body.participants !== undefined && body.participants !== null) out.participants = checkParticipants(body.participants)
  if (body.sender_agent_id !== undefined && body.sender_agent_id !== null) out.sender_agent_id = checkSenderAgentId(body.sender_agent_id)
  if (body.idempotency_key !== undefined && body.idempotency_key !== null) out.idempotency_key = checkIdempotencyKey(body.idempotency_key)
  const messages = body.messages
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > CHAT_MAX_MESSAGES) return bad(`messages is a list of 1 to ${CHAT_MAX_MESSAGES} messages`)
  let total = 0
  out.messages = messages.map((m) => {
    if (!isObj(m) || Object.keys(m).sort().join() !== 'content,role') bad('each message is {"role", "content"} and nothing else')
    const { role, content } = m as Json
    if (role !== 'user' && role !== 'assistant') bad('a message\'s role is user or assistant')
    if (typeof content !== 'string' || chars(content) < 1 || chars(content) > CHAT_MAX_CONTENT || !content.trim()) bad(`a message's content is 1 to ${CHAT_MAX_CONTENT} characters, not only spaces`)
    if (CONTROL_BUT_LINES.test(content as string)) bad('a message\'s content has a control character or a lone surrogate')
    total += chars(content as string)
    return { role, content }
  })
  if (total > CHAT_MAX_TOTAL) bad(`the messages are at most ${CHAT_MAX_TOTAL} characters in all`)
  if ((messages[messages.length - 1] as Json).role !== 'user') bad('the last message is the user\'s')
  return out
}

const int = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 2 ** 31 - 1
const intOrNull = (v: unknown) => v === null || int(v)
const str = (v: unknown, max: number): v is string => typeof v === 'string' && chars(v) <= max

/** loop-engine's answer kept to the contract's fields, each checked; null when one is not what it should be. */
export function chatOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = typeof r.agent_id === 'string' && SLUG.test(r.agent_id) && str(r.agent_name, 128) && typeof r.provider_id === 'string' && SLUG.test(r.provider_id)
    && str(r.provider_name, 128) && (PROVIDER_KINDS as readonly unknown[]).includes(r.provider_kind) && typeof r.model_id === 'string' && MODEL_ID.test(r.model_id)
    && str(r.reply, CHAT_MAX_CONTENT) && (r.finish_reason === null || (typeof r.finish_reason === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(r.finish_reason)))
    && intOrNull(r.tokens_in) && intOrNull(r.tokens_out) && moneyText(r.cost_usd) && int(r.latency_ms) && typeof r.usage_recorded === 'boolean'
    && typeof r.truncated === 'boolean' && (r.reply_truncated === undefined || typeof r.reply_truncated === 'boolean')
  if (!ok) return null
  const keys = ['agent_id', 'agent_name', 'provider_id', 'provider_name', 'provider_kind', 'model_id', 'reply', 'finish_reason', 'tokens_in', 'tokens_out', 'cost_usd', 'latency_ms', 'usage_recorded', 'truncated']
  // Spec 0040: whether a count is loop-engine's estimate (the provider reported none); kept when it is sent.
  if (typeof r.tokens_estimated === 'boolean') keys.push('tokens_estimated')
  // Spec 0047: tokens a second of the reply (a number, or null when unmeasured); kept when it is sent, else refused whole.
  const extraSpeed: Json = {}
  if (r.tokens_per_sec !== undefined) {
    const tps = typeof r.tokens_per_sec === 'string' && /^\d{1,7}(\.\d{1,6})?$/.test(r.tokens_per_sec) ? Number(r.tokens_per_sec) : r.tokens_per_sec
    if (!(tps === null || (typeof tps === 'number' && Number.isFinite(tps) && tps >= 0 && tps <= 1e6))) return null
    extraSpeed.tokens_per_sec = tps
  }
  // Spec 0044: the injected context, and for a harness turn its job and worker; each kept when sent, and an answer
  // that sends one that is not what it should be is refused whole.
  const extra: Json = {}
  if (r.context !== undefined) { const c = contextOut(r.context); if (!c) return null; extra.context = c }
  const harnessTurn = r.harness !== undefined || r.harness_job_id !== undefined || r.worker_id !== undefined
  if (harnessTurn || r.provider_kind === 'acpx_harness') {
    if (r.provider_kind !== 'acpx_harness' || r.status !== 'completed' || !(ACPX_HARNESSES as readonly unknown[]).includes(r.harness)) return null
    if (typeof r.harness_job_id !== 'string' || !JOB_ID.test(r.harness_job_id) || typeof r.worker_id !== 'string' || !WORKER_ID.test(r.worker_id)) return null
    Object.assign(extra, { status: 'completed', harness: r.harness, harness_job_id: r.harness_job_id, worker_id: r.worker_id })
  }
  if (r.sender_agent_id !== undefined) {
    if (!(r.sender_agent_id === null || (typeof r.sender_agent_id === 'string' && SENDER_AGENT_ID.test(r.sender_agent_id) && !looksLikeAKey(r.sender_agent_id) && !KEY_LIKE.test(r.sender_agent_id)))) return null
    extra.sender_agent_id = r.sender_agent_id
  }
  if (r.idempotency_key !== undefined) {
    if (!(r.idempotency_key === null || (typeof r.idempotency_key === 'string' && IDEMPOTENCY_KEY.test(r.idempotency_key) && !looksLikeAKey(r.idempotency_key) && !KEY_LIKE.test(r.idempotency_key)))) return null
    extra.idempotency_key = r.idempotency_key
  }
  if (r.idempotent_replay !== undefined) {
    if (typeof r.idempotent_replay !== 'boolean') return null
    extra.idempotent_replay = r.idempotent_replay
  }
  return { ...Object.fromEntries(keys.map((k) => [k, r[k]])), reply_truncated: r.reply_truncated === true, ...extraSpeed, ...keptIn(r), ...extra }
}

/** Spec 0044: a harness turn still running when loop-engine's wait ended (its 202), kept to the contract's fields. */
export function queuedOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const id = (v: unknown, re: RegExp) => v === null || (typeof v === 'string' && re.test(v))
  const ok = ['queued', 'claimed', 'running'].includes(r.status as string) && typeof r.job_id === 'string' && JOB_ID.test(r.job_id)
    && (ACPX_HARNESSES as readonly unknown[]).includes(r.harness) && typeof r.agent_id === 'string' && SLUG.test(r.agent_id) && str(r.agent_name, 128)
    && typeof r.model_id === 'string' && MODEL_ID.test(r.model_id) && typeof r.provider_id === 'string' && SLUG.test(r.provider_id) && str(r.provider_name, 128)
    && r.provider_kind === 'acpx_harness' && id(r.thread_id, THREAD_ID) && id(r.user_message_id, MESSAGE_ID) && typeof r.thread_created === 'boolean'
    && typeof r.history_recorded === 'boolean'
  if (!ok) return null
  const out: Json = Object.fromEntries(['status', 'job_id', 'harness', 'agent_id', 'agent_name', 'model_id', 'provider_id', 'provider_name', 'provider_kind', 'thread_id', 'user_message_id', 'thread_created', 'history_recorded'].map((k) => [k, r[k]]))
  if (r.context !== undefined) { const c = contextOut(r.context); if (!c) return null; out.context = c }
  if (r.idempotency_key !== undefined) {
    if (!(r.idempotency_key === null || (typeof r.idempotency_key === 'string' && IDEMPOTENCY_KEY.test(r.idempotency_key) && !looksLikeAKey(r.idempotency_key) && !KEY_LIKE.test(r.idempotency_key)))) return null
    out.idempotency_key = r.idempotency_key
  }
  if (r.idempotent_replay !== undefined) {
    if (typeof r.idempotent_replay !== 'boolean') return null
    out.idempotent_replay = r.idempotent_replay
  }
  return out
}

/** Spec 0043: the thread a turn was kept in and its two messages' ids, each null when loop-engine did not keep it;
 *  `history_recorded` is true only when all three are named. */
function keptIn(r: Json): Json {
  const id = (v: unknown, re: RegExp) => (typeof v === 'string' && re.test(v) ? v : null)
  const out: Json = {
    thread_id: id(r.thread_id, THREAD_ID), user_message_id: id(r.user_message_id, MESSAGE_ID),
    assistant_message_id: id(r.assistant_message_id, MESSAGE_ID), thread_created: r.thread_created === true,
    usage_id: id(r.usage_id, USAGE_ID),
  }
  out.history_recorded = r.history_recorded === true && out.thread_id !== null && out.user_message_id !== null && out.assistant_message_id !== null
  return out
}

const POLICY_KEYS = ['requests_last_60s', 'rpm_limit', 'daily_tokens', 'daily_tokens_limit', 'daily_cost_usd', 'daily_cost_usd_limit'] as const

const URL_TEXT = /[A-Za-z][A-Za-z0-9+.-]*:\/\/\S+/g
const FILE_PATH = /(?<![\w./])(?:~|\.{1,2})?\/[^\s"'<>]+|\b[A-Za-z]:\\[^\s"'<>]+/g
const ADDRESS = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b|\[?\b(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}\b\]?/g

/** A refusal's detail as the page may show it: one line, short, no URL, address or file path, and any word that looks
 *  like a key masked again (loop-engine masks them too). */
function cleanDetail(v: unknown): string | null {
  if (typeof v !== 'string' || !v.trim()) return null
  const plain = v.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').replace(URL_TEXT, '[url]').replace(ADDRESS, '[address]').replace(FILE_PATH, '[path]')
  const line = plain.split(/\s+/).map((w) => (looksLikeAKey(w) ? '[redacted]' : w)).join(' ').trim()
  return line.length > DETAIL_MAX ? line.slice(0, DETAIL_MAX - 1) + '…' : line
}

/** loop-engine's chat refusal as the app answers it: the app's status and fixed sentence for the code, the code, the
 *  detail and what to fix; any field that is not what it should be is left out, never passed on. */
function chatRefusal(a: Answer): Answer | null {
  const r = a.body.refusal
  if (!isObj(r) || typeof r.code !== 'string' || !(r.code in CHAT_CODES)) return null
  const { status, reason } = CHAT_CODES[r.code]
  const body: Json = { error: WB_REASONS[reason], reason, status: typeof a.body.status === 'number' ? a.body.status : status, code: r.code }
  const detail = cleanDetail(r.detail)
  if (detail) body.detail = detail
  if (typeof r.provider_id === 'string' && SLUG.test(r.provider_id)) body.provider_id = r.provider_id
  if (str(r.provider_name, 128) && !CONTROL_BUT_LINES.test(r.provider_name)) body.provider_name = r.provider_name
  if (typeof r.secret_ref === 'string') { try { body.secret_ref = checkSecretRef(r.secret_ref) } catch { /* not a reference: left out */ } }
  if (typeof r.model_id === 'string' && MODEL_ID.test(r.model_id)) body.model_id = r.model_id
  const kept = keptIn(r)
  body.history_recorded = kept.history_recorded
  if (kept.history_recorded) Object.assign(body, { thread_id: kept.thread_id, user_message_id: kept.user_message_id, assistant_message_id: kept.assistant_message_id, thread_created: kept.thread_created })
  if (isObj(r.policy)) {
    const p = r.policy
    const policy = Object.fromEntries(POLICY_KEYS.filter((k) => int(p[k]) || p[k] === null || (typeof p[k] === 'string' && /^\d{1,15}(\.\d{1,6})?$/.test(p[k] as string))).map((k) => [k, p[k]]))
    if (Object.keys(policy).length) body.policy = policy
  }
  return { status, body }
}

async function readChatBody(req: Request): Promise<Json> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const raw = await req.text()
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > CHAT_MAX_REQUEST) bad(`the body is at most ${CHAT_MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

/** One chat turn, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function workbenchChat(req: Request, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (!sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason, 'only an admin may chat with a workbench agent')
    if (new URL(req.url).search) bad('the chat path takes no query')
    const body = checkChat(await readChatBody(req))
    const a = await call(CHAT_PATH, body, { ...callDeps(env, deps), timeoutMs: deps.timeoutMs ?? CHAT_TIMEOUT_MS }, 'POST', { [ACTOR_HEADER]: changeActor(session) })
    if (a.body.ok !== true) {
      const shaped = chatRefusal(a)
      if (shaped) return shaped
      const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
      return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
    }
    // Spec 0044: a harness job still running is loop-engine's 202, passed on as one.
    if (a.status === 202) {
      const queued = queuedOut(a.body.result)
      if (!queued) throw new Refused(502, 'loop_api_bad_response')
      return { status: 202, body: { ok: true, status: 202, result: queued } }
    }
    const result = chatOut(a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: 200, body: { ok: true, status: 200, result } }
  } catch (e) {
    return refusal(e)
  }
}

/** The route's answer: the JSON body, never cached. */
export async function respondChat(req: Request): Promise<Response> {
  const a = await workbenchChat(req)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

// --- the threads (spec 0043) ---------------------------------------------------------------------------------------------

export type ThreadOp = 'threads.list' | 'threads.create' | 'threads.get' | 'threads.update'
const THREAD_LIST_MAX = 200
const MESSAGES_MAX = 1000
export const THREAD_ROLES = ['user', 'assistant', 'system'] as const
export const THREAD_STATUSES = ['ok', 'blocked', 'error'] as const
const META_KEYS = ['provider_name', 'provider_kind', 'finish_reason', 'latency_ms', 'tokens_per_sec', 'tokens_estimated', 'reply_truncated', 'truncated', 'code', 'http_status', 'provider_id', 'model_id', 'redacted', 'harness', 'harness_job_id', 'worker_id', 'actor', 'surface'] as const
// Spec 0044 & 0078: the harness and actor/surface keys' own rules, so no other text passes under their names.
const META_RULES: Partial<Record<(typeof META_KEYS)[number], RegExp>> = {
  harness: /^(claude-acpx|codex-acpx|gemini-acpx|antigravity|hermes|openclaw|claude-code|codex)$/,
  harness_job_id: /^hj-[0-9a-f]{8,64}$/,
  worker_id: /^[a-z0-9][a-z0-9._-]{0,63}$/,
  actor: /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/,
  surface: /^[a-z][a-z0-9_-]{0,31}$/,
}
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const time = (v: unknown) => typeof v === 'string' && TIME.test(v)

/** A thread's title as loop-engine takes it: 1 to 120 characters on one line, not only spaces, nothing like a key. */
export function checkTitle(v: unknown): string {
  if (typeof v !== 'string' || chars(v) < 1 || chars(v) > THREAD_TITLE_MAX || !v.trim()) bad(`title is 1 to ${THREAD_TITLE_MAX} characters, not only spaces`)
  if (/[\p{Cc}\p{Cs}]/u.test(v as string)) bad('title is one line with no control character')
  if (looksLikeAKey(v as string) || KEY_LIKE.test(v as string)) bad('title looks like it holds a key; it is not stored')
  return v as string
}
const link = (v: unknown, what: string, re: RegExp, rule: string): string | null => (v === null ? null : typeof v === 'string' && re.test(v) ? v : bad(`${what} is null or ${rule}`))
const taskLink = (v: unknown) => link(v, 'task_id', TASK_ID, 'a task id: 1 to 80 lower-case letters, digits, \'.\', \'_\' or \'-\'')
const runLink = (v: unknown) => link(v, 'run_id', RUN_ID, 'a run id: 1 to 128 letters, digits, \'.\', \'_\' or \'-\'')
const parentThreadLink = (v: unknown) => link(v, 'parent_thread_id', THREAD_ID, 'ct- and 8 to 64 lower-case hex digits')

const THREAD_CREATE_KEYS = ['agent_id', 'title', 'task_id', 'run_id', 'project_id', 'mode', 'parent_thread_id', 'participants']
const THREAD_PATCH_KEYS = ['title', 'archived', 'task_id', 'run_id', 'project_id', 'mode', 'parent_thread_id', 'participants']

/** POST's body: an agent, and optionally a title, task, run, project, mode, parent thread and participants. */
export function checkThreadCreate(body: Json): Json {
  if (Object.keys(body).some((k) => !THREAD_CREATE_KEYS.includes(k))) {
    bad('a thread takes only agent_id, title, task_id, run_id, project_id, mode, parent_thread_id and participants')
  }
  if (typeof body.agent_id !== 'string' || !SLUG.test(body.agent_id)) bad('agent_id is 1 to 64 lower-case letters, digits, \'_\' or \'-\'')
  const out: Json = { agent_id: body.agent_id }
  if (body.title !== undefined && body.title !== null) out.title = checkTitle(body.title)
  if (body.task_id !== undefined) out.task_id = taskLink(body.task_id)
  if (body.run_id !== undefined) out.run_id = runLink(body.run_id)
  if (body.project_id !== undefined && body.project_id !== null) out.project_id = checkProjectId(body.project_id)
  if (body.mode !== undefined && body.mode !== null) out.mode = checkThreadMode(body.mode)
  if (body.parent_thread_id !== undefined) out.parent_thread_id = parentThreadLink(body.parent_thread_id)
  if (body.participants !== undefined && body.participants !== null) out.participants = checkParticipants(body.participants)
  return out
}

/** PATCH's body: at least one of title, archived, task, run, project, mode, parent thread or participants. */
export function checkThreadPatch(body: Json): Json {
  const keys = Object.keys(body)
  if (!keys.length) bad('the body names at least one of title, archived, task_id, run_id, project_id, mode, parent_thread_id and participants')
  if (keys.some((k) => !THREAD_PATCH_KEYS.includes(k))) {
    bad('a thread\'s change takes only title, archived, task_id, run_id, project_id, mode, parent_thread_id and participants')
  }
  const out: Json = {}
  if ('title' in body) out.title = checkTitle(body.title)
  if ('archived' in body) { if (typeof body.archived !== 'boolean') bad('archived is true or false'); out.archived = body.archived }
  if ('task_id' in body) out.task_id = taskLink(body.task_id)
  if ('run_id' in body) out.run_id = runLink(body.run_id)
  if ('project_id' in body) out.project_id = checkProjectId(body.project_id)
  if ('mode' in body) out.mode = checkThreadMode(body.mode)
  if ('parent_thread_id' in body) out.parent_thread_id = parentThreadLink(body.parent_thread_id)
  if ('participants' in body) out.participants = checkParticipants(body.participants)
  return out
}

/** The list's query: agent_id, include_archived, project_id, mode and limit, each at most once and checked. */
export function checkThreadQuery(search: URLSearchParams): string {
  const out = new URLSearchParams()
  for (const [k, v] of search) {
    if (!['agent_id', 'include_archived', 'project_id', 'mode', 'limit'].includes(k)) {
      bad('the query takes agent_id, include_archived, project_id, mode and limit')
    }
    if (out.has(k)) bad(`${k} is given more than once`)
    if (k === 'agent_id' && !SLUG.test(v)) bad('agent_id is 1 to 64 lower-case letters, digits, \'_\' or \'-\'')
    if (k === 'include_archived' && v !== 'true' && v !== 'false') bad('include_archived is true or false')
    if (k === 'project_id') checkProjectId(v)
    if (k === 'mode') checkThreadMode(v)
    if (k === 'limit' && (!/^[0-9]{1,3}$/.test(v) || Number(v) < 1 || Number(v) > THREAD_LIST_MAX)) bad(`limit is a whole number from 1 to ${THREAD_LIST_MAX}`)
    out.set(k, v)
  }
  const q = out.toString()
  return q ? `?${q}` : ''
}

/** A thread as loop-engine answers it, each field checked; null when one is not what it should be. */
export function threadOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = typeof r.thread_id === 'string' && THREAD_ID.test(r.thread_id) && typeof r.agent_id === 'string' && SLUG.test(r.agent_id)
    && typeof r.title === 'string' && chars(r.title) >= 1 && chars(r.title) <= THREAD_TITLE_MAX && !CONTROL_BUT_LINES.test(r.title) && !/[\n\r\t]/.test(r.title)
    && (r.task_id === null || (typeof r.task_id === 'string' && TASK_ID.test(r.task_id))) && (r.run_id === null || (typeof r.run_id === 'string' && RUN_ID.test(r.run_id)))
    && typeof r.archived === 'boolean' && int(r.message_count) && (r.last_message_at === null || time(r.last_message_at)) && time(r.created_at) && time(r.updated_at)
  if (!ok) return null
  const out: Json = Object.fromEntries(['thread_id', 'agent_id', 'title', 'task_id', 'run_id', 'archived', 'message_count', 'last_message_at', 'created_at', 'updated_at'].map((k) => [k, r[k]]))
  if (r.project_id !== undefined) {
    if (typeof r.project_id !== 'string' || !PROJECT_ID.test(r.project_id) || looksLikeAKey(r.project_id) || KEY_LIKE.test(r.project_id)) return null
    out.project_id = r.project_id
  }
  if (r.mode !== undefined) {
    if (r.mode !== 'direct' && r.mode !== 'room') return null
    out.mode = r.mode
  }
  if (r.parent_thread_id !== undefined) {
    if (!(r.parent_thread_id === null || (typeof r.parent_thread_id === 'string' && THREAD_ID.test(r.parent_thread_id)))) return null
    out.parent_thread_id = r.parent_thread_id
  }
  if (r.participants !== undefined) {
    if (!Array.isArray(r.participants) || r.participants.length > PARTICIPANTS_MAX) return null
    if (!r.participants.every((p): p is string => typeof p === 'string' && PARTICIPANT_ID.test(p) && !looksLikeAKey(p) && !KEY_LIKE.test(p))) return null
    out.participants = [...r.participants]
  }
  return out
}

/** One message, each field checked; its metadata kept to the keys and plain values loop-engine writes. */
export function messageOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = typeof r.message_id === 'string' && MESSAGE_ID.test(r.message_id) && typeof r.thread_id === 'string' && THREAD_ID.test(r.thread_id)
    && int(r.seq) && (r.seq as number) >= 1 && (THREAD_ROLES as readonly unknown[]).includes(r.role) && (THREAD_STATUSES as readonly unknown[]).includes(r.status)
    && typeof r.content === 'string' && chars(r.content) <= CHAT_MAX_CONTENT && (r.status === 'ok' || r.role === 'system')
    && (r.provider_id === null || (typeof r.provider_id === 'string' && SLUG.test(r.provider_id))) && (r.model_id === null || (typeof r.model_id === 'string' && MODEL_ID.test(r.model_id)))
    && (r.usage_id === null || (typeof r.usage_id === 'string' && USAGE_ID.test(r.usage_id))) && int(r.tokens_in) && int(r.tokens_out) && moneyText(r.cost_usd)
    && isObj(r.metadata) && time(r.created_at)
  if (!ok) return null
  const extra: Json = {}
  if (r.sender_agent_id !== undefined) {
    if (!(r.sender_agent_id === null || (typeof r.sender_agent_id === 'string' && SENDER_AGENT_ID.test(r.sender_agent_id) && !looksLikeAKey(r.sender_agent_id) && !KEY_LIKE.test(r.sender_agent_id)))) return null
    extra.sender_agent_id = r.sender_agent_id
  }
  if (r.idempotency_key !== undefined) {
    if (!(r.idempotency_key === null || (typeof r.idempotency_key === 'string' && IDEMPOTENCY_KEY.test(r.idempotency_key) && !looksLikeAKey(r.idempotency_key) && !KEY_LIKE.test(r.idempotency_key)))) return null
    extra.idempotency_key = r.idempotency_key
  }
  const meta = r.metadata as Json
  const metadata: Json = Object.fromEntries(META_KEYS.filter((k) => ['string', 'number', 'boolean'].includes(typeof meta[k]) && (typeof meta[k] !== 'string' || chars(meta[k] as string) <= 128)
    && (!META_RULES[k] || (typeof meta[k] === 'string' && META_RULES[k]!.test(meta[k] as string)))).map((k) => [k, meta[k]]))
  // Spec 0044: the context the reply was made with, rebuilt; left out when it is not that shape.
  const context = meta.context === undefined ? null : contextOut(meta.context)
  if (context) metadata.context = context
  const content = r.role === 'system' ? cleanDetail(r.content) ?? '' : r.content
  return { ...Object.fromEntries(['message_id', 'thread_id', 'seq', 'role', 'status', 'provider_id', 'model_id', 'usage_id', 'tokens_in', 'tokens_out', 'cost_usd', 'created_at'].map((k) => [k, r[k]])), content, metadata, ...extra }
}

function threadListOut(r: unknown): Json | null {
  if (!isObj(r) || !Array.isArray(r.threads) || r.threads.length > THREAD_LIST_MAX || !int(r.total)) return null
  const threads = r.threads.map(threadOut)
  if (!threads.every(Boolean)) return null
  const f = isObj(r.filters) ? r.filters : {}
  const filters: Json = {
    agent_id: typeof f.agent_id === 'string' && SLUG.test(f.agent_id) ? f.agent_id : null,
    include_archived: f.include_archived === true,
  }
  if (f.project_id !== undefined) filters.project_id = typeof f.project_id === 'string' && PROJECT_ID.test(f.project_id) ? f.project_id : null
  if (f.mode !== undefined) filters.mode = f.mode === 'direct' || f.mode === 'room' ? f.mode : null
  return { threads, count: threads.length, total: r.total, filters }
}

function threadDetailOut(r: unknown): Json | null {
  if (!isObj(r) || !Array.isArray(r.messages) || r.messages.length > MESSAGES_MAX || !int(r.messages_total)) return null
  const thread = threadOut(r.thread)
  const messages = r.messages.map(messageOut)
  if (!thread || !messages.every(Boolean) || messages.some((m) => (m as Json).thread_id !== thread.thread_id)) return null
  return { thread, messages, messages_total: r.messages_total, truncated: r.truncated === true }
}

const oneThread = (r: unknown): Json | null => { const t = isObj(r) ? threadOut(r.thread) : null; return t ? { thread: t } : null }
const THREADS = '/workbench/chat/threads'
const THREAD_OPS: Record<ThreadOp, { method: 'GET' | 'POST' | 'PATCH'; id: boolean; body?: (b: Json) => Json; result: (r: unknown) => Json | null }> = {
  'threads.list': { method: 'GET', id: false, result: threadListOut },
  'threads.create': { method: 'POST', id: false, body: checkThreadCreate, result: oneThread },
  'threads.get': { method: 'GET', id: true, result: threadDetailOut },
  'threads.update': { method: 'PATCH', id: true, body: checkThreadPatch, result: oneThread },
}

async function readThreadBody(req: Request): Promise<Json> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const raw = await req.text()
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > 16 * 1024) bad('the body is at most 16384 bytes')
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

/** One thread request, in the fixed order: off (503, no call), a change from this site (403), a session (401) of an
 *  admin (403), the id, query and body checked (400), then one call, its answer rebuilt to the contract's fields. */
export async function chatThreads(req: Request, op: ThreadOp, id: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const spec = THREAD_OPS[op]
  const write = spec.method !== 'GET'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason, 'only an admin may read or change chat threads')
    const search = new URL(req.url).searchParams
    const query = op === 'threads.list' ? checkThreadQuery(search) : ([...search].length ? bad('only the thread list takes a query') : '')
    const path = spec.id ? `${THREADS}/${encodeURIComponent(threadId(id))}` : THREADS
    const body = spec.body ? spec.body(await readThreadBody(req)) : null
    const a = await call(path + query, body, callDeps(env, deps), spec.method, write ? { [ACTOR_HEADER]: changeActor(session) } : {})
    if (a.body.ok !== true) {
      const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
      return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
    }
    const result = spec.result(a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondChatThreads(req: Request, op: ThreadOp, id: string | null = null): Promise<Response> {
  const a = await chatThreads(req, op, id)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}
