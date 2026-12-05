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
// A refusal carries the app's fixed sentence for its reason and, when loop-engine said why, its `code` and `detail`
// (a fixed sentence, or a provider's error redacted of the key) and the provider and secret_ref to fix. No key is ever
// sent here, received or shown.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { MODEL_ID, PROVIDER_KINDS, SLUG, WB_REASONS, checkSecretRef, chars, isObj, looksLikeAKey, moneyText, refusal, type WbReason } from './workbench-control'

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
}

type Json = Record<string, unknown>
const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u

/** The request loop-engine takes, checked: its fields, never their values, in any refusal. */
export function checkChat(body: Json): Json {
  // A fixed sentence: a field's name is the caller's text, and could carry anything.
  if (Object.keys(body).some((k) => !['agent_id', 'messages', 'model_id'].includes(k))) bad('the body takes only agent_id, messages and model_id')
  if (typeof body.agent_id !== 'string' || !SLUG.test(body.agent_id)) bad('agent_id is 1 to 64 lower-case letters, digits, \'_\' or \'-\'')
  const out: Json = { agent_id: body.agent_id }
  if (body.model_id !== undefined && body.model_id !== null) {
    if (typeof body.model_id !== 'string' || !MODEL_ID.test(body.model_id)) bad('model_id is a model id: letters, digits and . _ : / @ + -')
    out.model_id = body.model_id
  }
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
  return { ...Object.fromEntries(keys.map((k) => [k, r[k]])), reply_truncated: r.reply_truncated === true }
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
    const a = await call(CHAT_PATH, body, { ...callDeps(env, deps), timeoutMs: deps.timeoutMs ?? CHAT_TIMEOUT_MS }, 'POST')
    if (a.body.ok !== true) {
      const shaped = chatRefusal(a)
      if (shaped) return shaped
      const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
      return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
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
