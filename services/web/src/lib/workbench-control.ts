// The workbench from the web app (spec 0035): /api/v1/workbench/* reads and changes the agents, model providers and
// models that `loop-engine serve` keeps (its /workbench/*, loop-engine's workbench.py), and reads today's usage from its
// policy ledger. Each request is one call through loop-control.ts's `call`, so the setting, token, redaction, timeout
// and size limit are spec 0025's; this module never imports loop-engine (AGENTS.md rule 9): the routes and bodies are
// the contract, and loop-engine's rules are restated here, not shared. In order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change (POST, PUT, PATCH, DELETE) is from this site: the X-Central-Hub-Action: 1 header and a same-origin
//    Origin and Sec-Fetch-Site (spec 0025's `sameOrigin`), else 403 `forbidden_cross_origin`;
// 3. a valid `hub_session`, else 401 `sign_in_required`: any admitted group may read; a change needs a group in
//    LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403 `forbidden_admin_required`;
// 4. the id and body, checked here, else 400 `bad_request` naming the field, never its value;
// 5. one request; its answer kept to the fields the contract names, each checked, else 502 `loop_api_bad_response`.
//
// A refusal is a fixed reason and sentence (WB_REASONS): never loop-engine's text, its URL, the token or a path. A
// provider never carries a key: only `secret_ref` (openbao:<path> or env:<VARIABLE>) and a masked `key_hint`, and text
// that looks like a key is refused in both, here and in loop-engine. Spec 0039's task board (work-board.ts) answers with
// these reasons and sentences too.
//
// Spec 0040: a key is pinned to its endpoint here as in loop-engine (checkKeyEndpoint: an anthropic provider is
// api.anthropic.com and an openai one api.openai.com, unless LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS names the host; a
// provider with a secret_ref on a cluster Service is https), a probe may answer `auth_required`, and every change is
// sent with X-Central-Hub-Actor, `web:` and the signed-in person's user name, which loop-engine's change trail keeps.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, controlState, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Method, type Reason } from './loop-control'
import type { WbAgent, WbModel, WbProvider, WbUsage, WorkbenchView } from './workbench-catalog'

export const WB_MAX_REQUEST = 64 * 1024 // an agent's soul_md is up to 16,000 characters
export const LIST_MAX = 1000

/** Every reason the workbench answers and its fixed sentence. */
export const WB_REASONS = {
  loop_control_not_configured: 'the workbench is off: LOOP_ENGINE_API_URL is not set',
  forbidden_cross_origin: 'this action is taken only from the app\'s own pages',
  sign_in_required: 'sign in first',
  forbidden_admin_required: 'only an admin may change the workbench',
  bad_request: 'the request is not allowed',
  loop_control_misconfigured: 'loop control is misconfigured; the app\'s settings need a fix',
  loop_api_unreachable: 'loop-engine could not be reached',
  loop_api_timeout: 'loop-engine did not answer in time',
  loop_api_redirect_refused: 'loop-engine answered with a redirect, which is never followed',
  loop_api_bad_response: 'loop-engine\'s answer could not be read',
  loop_api_unauthorized: 'loop-engine refused the app\'s token',
  loop_api_forbidden: 'loop-engine refused the action',
  not_found: 'no such agent, provider, model or task',
  conflict: 'the id is taken, the row changed since it was read, or another agent holds the task',
  loop_api_unavailable: 'loop-engine or its workbench store is unavailable',
  loop_api_error: 'loop-engine could not do the action',
  // Spec 0038: what a chat turn may answer besides the above (workbench-chat.ts).
  policy_denied: 'the policy gate refused the call',
  budget_exceeded: 'the agent is over a ceiling of its policy',
  budget_unavailable: 'the usage ledger cannot be read, so the call is refused',
  model_not_available: 'the model or its provider is not available',
  secret_unavailable: 'the provider\'s key is not available to loop-engine',
  provider_error: 'the model provider did not answer as it should',
} as const
export type WbReason = keyof typeof WB_REASONS

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const refuse = (status: number, reason: WbReason, detail?: string): never => { throw new Refused(status, reason as Reason, detail) }
const bad = (detail: string): never => refuse(400, 'bad_request', detail)

// --- loop-engine's rules, restated (workbench.py) -------------------------------------------------------------------------

export const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const HANDLE = /^@[a-z0-9][a-z0-9_-]{0,63}$/
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/
const CAPABILITY = /^[a-z][a-z0-9_-]{0,31}$/
export const AGENT_STATUSES = ['running', 'idle', 'paused', 'draft'] as const
export const BOX_RUNTIMES = ['k8s-job', 'container', 'none'] as const
export const BOX_TARGETS = ['c1', 'talos', 'azure'] as const
export const PROVIDER_KINDS = ['anthropic', 'openai', 'openai_compatible', 'ollama'] as const
export const PROVIDER_STATUSES = ['connected', 'auth_required', 'not_connected', 'degraded', 'unknown'] as const
/** Spec 0040: the one host a kind's key is for, unless the deployment allows another by name (loop-engine's rule). */
export const PINNED_HOSTS: Readonly<Record<string, string>> = { anthropic: 'api.anthropic.com', openai: 'api.openai.com' }
export const ALLOWED_HOSTS_ENV = 'LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS'
export const ACTOR_HEADER = 'x-central-hub-actor'
const HOST_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/
const MAX_INT = 2 ** 31 - 1
const MAX_CONTEXT_WINDOW = 100_000_000
const SECRET_REF = /^(openbao|env):([A-Za-z0-9/_.-]{1,128})$/
const ENV_VARIABLE = /^[A-Z_][A-Z0-9_]{0,127}$/
const OPENBAO_SEGMENT = /^[A-Za-z0-9_.-]{1,64}$/
const KEY_PREFIX = /(?:^|[\s:/=])(?:sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s)/i
const LONG_HEX = /[0-9a-fA-F]{32,}/
const LONG_TOKEN = /[A-Za-z0-9+_=-]{40,}/
const COST = /^\d{1,4}(\.\d{1,6})?$/
const CONTROL = /[\p{Cc}\p{Cs}]/u
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u // Cc and Cs but \t, \n and \r
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const CLUSTER_SUFFIX = '.svc.cluster.local'
/** The kinds that may name loopback or a cluster Service (loop-engine's LOCAL_KINDS). */
export const LOCAL_KINDS = ['ollama', 'openai_compatible'] as const
/** Whether a provider's key can be found now (spec 0038, loop-engine's secret_resolver.py); never the key. */
export const SECRET_STATUSES = ['ready', 'not_required', 'not_mounted', 'missing_ref', 'disallowed'] as const

const chars = (s: string) => [...s].length // code points, as loop-engine counts

function text(v: unknown, what: string, low: number, high: number, opts: { multiline?: boolean; blank?: boolean } = {}): string {
  if (typeof v !== 'string' || chars(v) < low || chars(v) > high) bad(`${what} is a string of ${low} to ${high} characters`)
  const s = v as string
  if (low && !opts.blank && !s.trim()) bad(`${what} is not only spaces`)
  if ((opts.multiline ? CONTROL_BUT_LINES : CONTROL).test(s)) bad(`${what} has a control character or a lone surrogate`)
  return s
}
function choice<T extends string>(v: unknown, what: string, list: readonly T[]): T {
  if (!(list as readonly unknown[]).includes(v)) bad(`${what} is one of ${list.join(', ')}`)
  return v as T
}
function whole(v: unknown, what: string, low = 0, high = MAX_INT): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < low || v > high) bad(`${what} is a whole number from ${low} to ${high}`)
  return v as number
}
function flag(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') bad(`${what} is true or false`)
  return v as boolean
}
function strings(v: unknown, what: string, itemMax: number, countMax = 64): string[] {
  if (!Array.isArray(v) || v.length > countMax) bad(`${what} is a list of at most ${countMax} strings`)
  return (v as unknown[]).map((x) => text(x, `each of ${what}`, 1, itemMax))
}
function matched(v: unknown, what: string, re: RegExp, rule: string): string {
  if (typeof v !== 'string' || !re.test(v)) bad(`${what} is ${rule}`)
  return v as string
}
const slug = (v: unknown, what: string) => matched(v, what, SLUG, '1 to 64 lower-case letters, digits, \'_\' or \'-\', starting with a letter or digit')
const modelId = (v: unknown, what = 'model_id') => matched(v, what, MODEL_ID, '1 to 256 letters, digits and . _ : / @ + -, starting with a letter or digit')
const modelRef = (v: unknown, what: string) => (v === null ? null : modelId(v, what))

function costLimit(v: unknown): unknown {
  if (v === null) return null
  const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : null
  if (s === null || !COST.test(s)) bad('daily_cost_usd_limit is null or an amount from 0 to 9999.999999 with at most 6 decimal places')
  return v
}

/** Whether text looks like a credential rather than a reference to one or a masked hint of it. */
export function looksLikeAKey(s: string): boolean {
  return KEY_PREFIX.test(s) || LONG_HEX.test(s) || LONG_TOKEN.test(s)
}

export function checkSecretRef(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || v.length > 140) return bad('secret_ref is null, openbao:<path> or env:<VARIABLE>')
  if (looksLikeAKey(v)) bad('secret_ref names where a key is kept, never the key itself')
  const m = SECRET_REF.exec(v)
  if (!m) return bad('secret_ref is null, openbao:<path> or env:<VARIABLE>')
  if (m[1] === 'env' && !ENV_VARIABLE.test(m[2])) bad('an env: secret_ref names an environment variable: upper-case letters, digits and \'_\'')
  if (m[1] === 'openbao' && !m[2].split('/').every((s) => OPENBAO_SEGMENT.test(s) && s !== '.' && s !== '..')) bad('an openbao: secret_ref is a path of non-empty segments, with no \'.\' or \'..\' segment')
  return v
}

export function checkKeyHint(v: unknown): string | null {
  if (v === null) return null
  const s = text(v, 'key_hint', 1, 16, { blank: true })
  if (looksLikeAKey(s)) bad('key_hint is a masked hint, never the key itself')
  if ((s.match(/[\p{L}\p{N}]/gu) ?? []).length > 6) bad('key_hint is masked: at most 6 letters or digits shown')
  return s
}

const isLocalHost = (host: string) => LOCAL_HOSTS.has(host) || host.endsWith(CLUSTER_SUFFIX)

/** https to a named host, or, for an ollama or (spec 0038) openai_compatible provider (or a kind not yet known),
 *  http or https to loopback or a cluster Service; no user, password, query, fragment or address literal.
 *  loop-engine checks it again, with the kind, and the probe checks every address the name resolves to. */
export function checkBaseUrl(kind: string | null, v: unknown): string {
  const s = text(v, 'base_url', 1, 512)
  if (/[^\x21-\x7e]/.test(s) || s.includes('\\')) bad('base_url holds only printable ASCII, with no space or backslash')
  let u: URL
  try { u = new URL(s) } catch { return bad('base_url cannot be parsed') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') bad('base_url is an https URL with a host')
  const authority = s.replace(/^[a-z]+:\/\//i, '').split('/')[0]
  if (!u.hostname || u.username || u.password || authority.includes('@') || s.includes('?') || s.includes('#')) bad('base_url names no user, password, query or fragment')
  if (u.port === '0') bad('base_url\'s port is from 1 to 65535')
  const host = u.hostname.toLowerCase()
  const local = isLocalHost(host)
  if (local && kind !== null && !(LOCAL_KINDS as readonly string[]).includes(kind)) bad('only an ollama or openai_compatible provider may be on loopback or a cluster Service')
  if (u.protocol === 'http:' && !local) bad('base_url is https; http is only for a provider on loopback or a cluster Service')
  if (!local && (/^[0-9.]+$/.test(host) || host.startsWith('['))) bad('base_url names a host, not an address')
  return s
}

/** The deployment's extra provider hosts: lower-case host names only, anything else left out. */
export function allowedProviderHosts(env: Record<string, string | undefined> = process.env): Set<string> {
  return new Set((env[ALLOWED_HOSTS_ENV] ?? '').split(',').map((h) => h.trim().toLowerCase().replace(/\.$/, '')).filter((h) => h && HOST_NAME.test(h)))
}

/** Spec 0040, loop-engine's check_key_endpoint restated: 400 naming the rule when a key would leave its endpoint. */
export function checkKeyEndpoint(kind: string, baseUrl: string, secretRef: string | null, env: Record<string, string | undefined> = process.env): void {
  let u: URL
  try { u = new URL(baseUrl) } catch { return bad('base_url cannot be parsed') }
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  const pinned = PINNED_HOSTS[kind]
  if (pinned && host !== pinned && !allowedProviderHosts(env).has(host)) bad(`an ${kind} provider's base_url is https://${pinned}, or a host the deployment names in ${ALLOWED_HOSTS_ENV}`)
  if (secretRef !== null && host.endsWith(CLUSTER_SUFFIX) && u.protocol !== 'https:') bad('a provider with a secret_ref on a cluster Service is https: a key never goes in plaintext')
}

/** Who a workbench change is recorded as (spec 0040): `web:` and the session's user name made to fit loop-engine's
 *  rule (letters, digits, '.', '_', '-'), else `web:owner`. */
export function changeActor(session: { name?: string; sub?: string } | null): string {
  const raw = session ? (session.name?.trim() || session.sub || '') : ''
  const cut = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64)
  return `web:${cut || 'owner'}`
}

const AGENT_FIELDS = ['agent_id', 'display_name', 'handle', 'role', 'status', 'owner', 'soul_md', 'rules', 'skills', 'tools', 'primary_model', 'fallback_model', 'rpm_limit', 'daily_tokens_limit', 'daily_cost_usd_limit', 'max_delegation_depth', 'box_runtime', 'box_target', 'box_gui_vnc'] as const
const AGENT_CHECKS: Record<(typeof AGENT_FIELDS)[number], (v: unknown) => unknown> = {
  agent_id: (v) => slug(v, 'agent_id'),
  display_name: (v) => text(v, 'display_name', 1, 128),
  handle: (v) => matched(v, 'handle', HANDLE, '\'@\' then 1 to 64 lower-case letters, digits, \'_\' or \'-\''),
  role: (v) => text(v, 'role', 0, 500),
  status: (v) => choice(v, 'status', AGENT_STATUSES),
  owner: (v) => text(v, 'owner', 1, 128),
  soul_md: (v) => text(v, 'soul_md', 0, 16_000, { multiline: true }),
  rules: (v) => strings(v, 'rules', 500),
  skills: (v) => strings(v, 'skills', 128),
  tools: (v) => strings(v, 'tools', 128),
  primary_model: (v) => modelRef(v, 'primary_model'),
  fallback_model: (v) => modelRef(v, 'fallback_model'),
  rpm_limit: (v) => whole(v, 'rpm_limit'),
  daily_tokens_limit: (v) => whole(v, 'daily_tokens_limit'),
  daily_cost_usd_limit: costLimit,
  max_delegation_depth: (v) => whole(v, 'max_delegation_depth', 0, 5),
  box_runtime: (v) => choice(v, 'box_runtime', BOX_RUNTIMES),
  box_target: (v) => choice(v, 'box_target', BOX_TARGETS),
  box_gui_vnc: (v) => flag(v, 'box_gui_vnc'),
}
const PROVIDER_FIELDS = ['provider_id', 'display_name', 'kind', 'base_url', 'secret_ref', 'key_hint', 'enabled'] as const
const MODEL_FIELDS = ['model_id', 'provider_id', 'display_name', 'context_window', 'capabilities', 'enabled'] as const
const PRICE_FIELDS = ['input_cost_per_mtok', 'output_cost_per_mtok'] as const

function known(body: Json, allowed: readonly string[]) {
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k))
  // Field names only, cut short, never a value.
  if (unknown.length) bad(`unknown field: ${unknown.slice(0, 5).map((k) => k.slice(0, 64).replace(/[^\x20-\x7e]/g, '?')).join(', ')}`)
}

/** A new agent (POST) or a change to one (PUT, its id from the path): the fields loop-engine takes, each checked. */
export function checkAgent(body: Json, pathId: string | null): Json {
  known(body, pathId === null ? AGENT_FIELDS : [...AGENT_FIELDS, 'version'])
  const out: Json = {}
  for (const [k, v] of Object.entries(body)) if (k in AGENT_CHECKS) out[k] = AGENT_CHECKS[k as keyof typeof AGENT_CHECKS](v)
  if (pathId === null) {
    for (const k of ['agent_id', 'display_name']) if (!(k in out)) bad(`a new agent names ${k}`)
  } else {
    if ('agent_id' in out && out.agent_id !== pathId) bad('agent_id is the path\'s; it cannot be changed')
    delete out.agent_id
    if ('version' in body) out.version = whole(body.version, 'version', 1)
  }
  return out
}

export function checkProvider(body: Json, pathId: string | null): Json {
  known(body, PROVIDER_FIELDS)
  const out: Json = {}
  if ('provider_id' in body) out.provider_id = slug(body.provider_id, 'provider_id')
  if ('display_name' in body) out.display_name = text(body.display_name, 'display_name', 1, 128)
  if ('kind' in body) out.kind = choice(body.kind, 'kind', PROVIDER_KINDS)
  if ('base_url' in body) out.base_url = checkBaseUrl((out.kind as string | undefined) ?? null, body.base_url)
  if ('secret_ref' in body) out.secret_ref = checkSecretRef(body.secret_ref)
  if ('key_hint' in body) out.key_hint = checkKeyHint(body.key_hint)
  if ('enabled' in body) out.enabled = flag(body.enabled, 'enabled')
  if (typeof out.kind === 'string' && typeof out.base_url === 'string') checkKeyEndpoint(out.kind, out.base_url, (out.secret_ref as string | null | undefined) ?? null)
  if (pathId === null) {
    for (const k of ['provider_id', 'display_name', 'kind', 'base_url']) if (!(k in out)) bad(`a new provider names ${k}`)
  } else {
    if ('provider_id' in out && out.provider_id !== pathId) bad('provider_id is the path\'s; it cannot be changed')
    delete out.provider_id
  }
  return out
}

/** A model's price in US dollars a million tokens (spec 0038): null (unpriced) or an amount, as a cost limit is. */
function price(v: unknown, what: string): unknown {
  if (v === null) return null
  const s = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : null
  if (s === null || !COST.test(s)) bad(`${what} is null or an amount from 0 to 9999.999999 with at most 6 decimal places`)
  return v
}

export function checkModel(body: Json): Json {
  known(body, [...MODEL_FIELDS, ...PRICE_FIELDS])
  for (const k of ['model_id', 'provider_id', 'display_name']) if (!(k in body)) bad(`a new model names ${k}`)
  const out: Json = { model_id: modelId(body.model_id), provider_id: slug(body.provider_id, 'provider_id'), display_name: text(body.display_name, 'display_name', 1, 128) }
  if ('context_window' in body) out.context_window = body.context_window === null ? null : whole(body.context_window, 'context_window', 1, MAX_CONTEXT_WINDOW)
  if ('capabilities' in body) out.capabilities = strings(body.capabilities, 'capabilities', 32, 32).map((c) => matched(c, 'each capability', CAPABILITY, '1 to 32 lower-case letters, digits, \'_\' or \'-\''))
  if ('enabled' in body) out.enabled = flag(body.enabled, 'enabled')
  for (const k of PRICE_FIELDS) if (k in body) out[k] = price(body[k], k)
  return out
}

// --- what comes back, kept to the contract's fields ---------------------------------------------------------------------

const str = (v: unknown, max = 16_000): v is string => typeof v === 'string' && chars(v) <= max
const strOrNull = (v: unknown, max = 256): boolean => v === null || str(v, max)
const int = (v: unknown, low = 0): v is number => Number.isInteger(v) && (v as number) >= low && (v as number) <= MAX_INT
const intOrNull = (v: unknown, low = 0) => v === null || int(v, low)
const strList = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length <= 64 && v.every((x) => str(x, max))
const time = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/.test(v)
const money = (v: unknown) => v === null || (typeof v === 'string' && /^\d{1,15}\.\d{6}$/.test(v))
const pick = (r: Json, keys: readonly string[]) => Object.fromEntries(keys.map((k) => [k, r[k]]))

export { isObj, refusal, chars, money as moneyText }

export function agentOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = SLUG.test(String(r.agent_id)) && str(r.display_name, 128) && HANDLE.test(String(r.handle)) && str(r.role, 500)
    && (AGENT_STATUSES as readonly unknown[]).includes(r.status) && str(r.owner, 128) && str(r.soul_md) && strList(r.rules, 500)
    && strList(r.skills, 128) && strList(r.tools, 128) && strOrNull(r.primary_model) && strOrNull(r.fallback_model)
    && int(r.rpm_limit) && int(r.daily_tokens_limit) && money(r.daily_cost_usd_limit) && int(r.max_delegation_depth)
    && (r.max_delegation_depth as number) <= 5 && (BOX_RUNTIMES as readonly unknown[]).includes(r.box_runtime)
    && (BOX_TARGETS as readonly unknown[]).includes(r.box_target) && typeof r.box_gui_vnc === 'boolean' && int(r.version, 1)
    && time(r.created_at) && time(r.updated_at)
  return ok ? pick(r, [...AGENT_FIELDS, 'version', 'created_at', 'updated_at']) : null
}

export function providerOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  // The request rules again: a reference that is not one, or a hint that shows too much, is never passed on.
  const passes = (check: (v: unknown) => unknown, v: unknown) => { try { check(v); return true } catch { return false } }
  const ok = SLUG.test(String(r.provider_id)) && str(r.display_name, 128) && (PROVIDER_KINDS as readonly unknown[]).includes(r.kind)
    && str(r.base_url, 512) && passes(checkSecretRef, r.secret_ref) && passes(checkKeyHint, r.key_hint)
    && typeof r.enabled === 'boolean' && (PROVIDER_STATUSES as readonly unknown[]).includes(r.status) && intOrNull(r.latency_ms)
    && (r.last_checked_at === null || time(r.last_checked_at)) && typeof r.has_secret_ref === 'boolean' && time(r.created_at) && time(r.updated_at)
    && (r.secret_status === undefined || (SECRET_STATUSES as readonly unknown[]).includes(r.secret_status))
  // secret_status is spec 0038's: kept when loop-engine sends it.
  return ok ? pick(r, [...PROVIDER_FIELDS, 'status', 'latency_ms', 'last_checked_at', 'has_secret_ref', 'created_at', 'updated_at', ...(r.secret_status === undefined ? [] : ['secret_status'])]) : null
}

export function modelOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = typeof r.model_id === 'string' && MODEL_ID.test(r.model_id) && SLUG.test(String(r.provider_id)) && str(r.display_name, 128)
    && intOrNull(r.context_window, 1) && Array.isArray(r.capabilities) && r.capabilities.length <= 32
    && r.capabilities.every((c) => typeof c === 'string' && CAPABILITY.test(c)) && typeof r.enabled === 'boolean' && time(r.updated_at)
    && PRICE_FIELDS.every((k) => r[k] === undefined || money(r[k]))
  // The prices are spec 0038's: kept when loop-engine sends them.
  return ok ? pick(r, [...MODEL_FIELDS, 'updated_at', ...PRICE_FIELDS.filter((k) => r[k] !== undefined)]) : null
}

function probeOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = SLUG.test(String(r.provider_id)) && (PROVIDER_STATUSES as readonly unknown[]).includes(r.status) && intOrNull(r.latency_ms)
    && (r.http_status === null || (int(r.http_status, 100) && (r.http_status as number) <= 599))
    && (r.reason === null || (typeof r.reason === 'string' && /^[a-z_]{1,40}$/.test(r.reason))) && time(r.checked_at)
  return ok ? pick(r, ['provider_id', 'status', 'latency_ms', 'http_status', 'reason', 'checked_at']) : null
}

const USAGE_COUNTS = ['calls', 'tokens_in', 'tokens_out', 'tokens_total', 'priced_calls', 'unpriced_calls'] as const
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
function usageOut(r: unknown): Json | null {
  if (!isObj(r) || !time(r.day_start) || !time(r.as_of) || !money(r.cost_usd) || !count(r.principals) || !Array.isArray(r.by_principal) || r.by_principal.length > 100) return null
  if (!USAGE_COUNTS.every((k) => count(r[k]))) return null
  const by: Json[] = []
  for (const p of r.by_principal) {
    if (!isObj(p) || !str(p.principal, 128) || !money(p.cost_usd) || !USAGE_COUNTS.every((k) => count(p[k]))) return null
    by.push(pick(p, ['principal', ...USAGE_COUNTS, 'cost_usd']))
  }
  return { ...pick(r, ['day_start', 'as_of', ...USAGE_COUNTS, 'cost_usd', 'principals']), by_principal: by }
}

function listOut(key: string, each: (r: unknown) => Json | null) {
  return (r: unknown): Json | null => {
    if (!isObj(r) || !Array.isArray(r[key]) || (r[key] as unknown[]).length > LIST_MAX) return null
    const items = (r[key] as unknown[]).map(each)
    return items.every(Boolean) ? { [key]: items, count: items.length } : null
  }
}
const oneOut = (key: string, each: (r: unknown) => Json | null) => (r: unknown): Json | null => {
  const item = isObj(r) ? each(r[key]) : null
  return item ? { [key]: item } : null
}
const deletedOut = (key: string, re: RegExp) => (r: unknown): Json | null =>
  isObj(r) && r.deleted === true && typeof r[key] === 'string' && re.test(r[key] as string) ? { deleted: true, [key]: r[key] } : null

// --- the operations -----------------------------------------------------------------------------------------------------

export type Op =
  | 'agents.list' | 'agents.create' | 'agents.get' | 'agents.update' | 'agents.delete'
  | 'providers.list' | 'providers.create' | 'providers.update' | 'providers.delete' | 'providers.test'
  | 'models.list' | 'models.create' | 'models.patch' | 'models.delete' | 'usage'

interface OpSpec {
  method: Method
  id?: (v: unknown) => string
  path: (id: string) => string
  body?: (b: Json, id: string | null) => Json
  result: (r: unknown) => Json | null
}
const agentId = (v: unknown) => slug(v, 'agent_id')
const providerId = (v: unknown) => slug(v, 'provider_id')
const at = (base: string) => (id: string) => `${base}/${encodeURIComponent(id)}`

export const OPS: Record<Op, OpSpec> = {
  'agents.list': { method: 'GET', path: () => '/workbench/agents', result: listOut('agents', agentOut) },
  'agents.create': { method: 'POST', path: () => '/workbench/agents', body: (b) => checkAgent(b, null), result: oneOut('agent', agentOut) },
  'agents.get': { method: 'GET', id: agentId, path: at('/workbench/agents'), result: oneOut('agent', agentOut) },
  'agents.update': { method: 'PUT', id: agentId, path: at('/workbench/agents'), body: (b, id) => checkAgent(b, id), result: oneOut('agent', agentOut) },
  'agents.delete': { method: 'DELETE', id: agentId, path: at('/workbench/agents'), result: deletedOut('agent_id', SLUG) },
  'providers.list': { method: 'GET', path: () => '/workbench/providers', result: listOut('providers', providerOut) },
  'providers.create': { method: 'POST', path: () => '/workbench/providers', body: (b) => checkProvider(b, null), result: oneOut('provider', providerOut) },
  'providers.update': { method: 'PUT', id: providerId, path: at('/workbench/providers'), body: (b, id) => checkProvider(b, id), result: oneOut('provider', providerOut) },
  'providers.delete': { method: 'DELETE', id: providerId, path: at('/workbench/providers'), result: deletedOut('provider_id', SLUG) },
  'providers.test': {
    method: 'POST', id: providerId, path: (id) => `${at('/workbench/providers')(id)}/test`,
    body: (b) => { if (Object.keys(b).length) bad('the body is {} and nothing else'); return {} },
    result: probeOut,
  },
  'models.list': { method: 'GET', path: () => '/workbench/models', result: listOut('models', modelOut) },
  'models.create': { method: 'POST', path: () => '/workbench/models', body: (b) => checkModel(b), result: oneOut('model', modelOut) },
  'models.patch': {
    method: 'PATCH', id: (v) => modelId(v), path: at('/workbench/models'),
    body: (b) => { known(b, ['enabled']); if (!('enabled' in b)) bad('the body is {"enabled": true | false}'); return { enabled: flag(b.enabled, 'enabled') } },
    result: oneOut('model', modelOut),
  },
  'models.delete': { method: 'DELETE', id: (v) => modelId(v), path: at('/workbench/models'), result: deletedOut('model_id', MODEL_ID) },
  'usage': { method: 'GET', path: () => '/workbench/usage', result: usageOut },
}

async function readBody(req: Request): Promise<Json> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const raw = await req.text()
  if (raw.trim() === '') return {}
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > WB_MAX_REQUEST) bad(`the body is at most ${WB_MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

function refusal(e: unknown): Answer {
  if (!(e instanceof Refused) || !(e.reason in WB_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? WB_REASONS[e.reason as WbReason], reason: e.reason } }
}

/** One workbench request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function workbench(req: Request, op: Op, id: string | null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const spec = OPS[op]
  const write = spec.method !== 'GET'
  try {
    if (!configured(env)) refuse(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) refuse(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) refuse(401, 'sign_in_required')
    if (write && !isAdmin(session, env)) refuse(403, 'forbidden_admin_required')
    if (new URL(req.url).search) bad('the workbench paths take no query')
    const key = spec.id ? spec.id(id) : ''
    const body = spec.body ? spec.body(await readBody(req), spec.id ? key : null) : null
    return answer(await call(spec.path(key), body, callDeps(env, deps), spec.method, write ? { [ACTOR_HEADER]: changeActor(session) } : {}), spec)
  } catch (e) {
    return refusal(e)
  }
}

/** loop-engine's answer as the app passes it on: its refusal as the app's fixed sentence, a success rebuilt and checked. */
function answer(a: Answer, spec: OpSpec): Answer {
  if (a.body.ok !== true) {
    const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
    return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
  }
  const result = spec.result(a.body.result)
  if (!result) refuse(502, 'loop_api_bad_response')
  return { status: a.status, body: { ok: true, status: a.status, result } }
}

// --- the pages' first read (spec 0036) ----------------------------------------------------------------------------------

export type ReadOp = 'agents.list' | 'providers.list' | 'models.list' | 'usage'

/** One of the four list reads for a page, by the route's rules: off (503, no call), a valid session (401), one GET. */
export async function readWorkbench(op: ReadOp, cookie: string | undefined, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) refuse(503, 'loop_control_not_configured')
    if (!sessionFrom(cookie, env, deps.now)) refuse(401, 'sign_in_required')
    return answer(await call(OPS[op].path(''), null, callDeps(env, deps), 'GET'), OPS[op])
  } catch (e) {
    return refusal(e)
  }
}

/** What /agents and /connect show on first paint: with LOOP_ENGINE_API_URL unset, `off`, no cookie read and no call;
 *  with no valid session, `signed_out` and no call; else the four reads at once, each list null with its reason's
 *  sentence when it failed. `canWrite` is spec 0025's: loop control on (its token readable) and the person an admin. */
export async function loadWorkbench(cookie: () => string | undefined, deps: Deps = {}): Promise<WorkbenchView> {
  const env = deps.env ?? process.env
  const view: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, notes: {} }
  if (!configured(env)) return view
  const c = cookie()
  const session = sessionFrom(c, env, deps.now)
  if (!session) return { ...view, state: 'signed_out' }
  const [agents, providers, models, usage] = await Promise.all((['agents.list', 'providers.list', 'models.list', 'usage'] as const).map((op) => readWorkbench(op, c, deps)))
  const pick = <T,>(a: Answer, key: keyof WorkbenchView['notes'], list?: string): T | null => {
    if (a.body.ok === true) return (list ? (a.body.result as Json)[list] : a.body.result) as T
    view.notes[key] = typeof a.body.error === 'string' ? a.body.error : WB_REASONS.loop_api_error
    return null
  }
  return {
    ...view, state: 'on',
    canWrite: controlState(env, deps.readFile) === 'on' && isAdmin(session, env),
    agents: pick<WbAgent[]>(agents, 'agents', 'agents'), providers: pick<WbProvider[]>(providers, 'providers', 'providers'),
    models: pick<WbModel[]>(models, 'models', 'models'), usage: pick<WbUsage>(usage, 'usage'),
  }
}

/** Every path under /api/v1/workbench, which the sign-in proxy lets through while loop control is off, so it answers 503. */
export function isWorkbenchPath(pathname: string): boolean {
  return pathname === '/api/v1/workbench' || pathname.startsWith('/api/v1/workbench/')
}

/** A route handler's answer: the JSON body, never cached. */
export async function respondWorkbench(req: Request, op: Op, id: string | null = null): Promise<Response> {
  const a = await workbench(req, op, id)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}
