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
// provider never carries a key: only `secret_ref` (openbao:<path>, env:<VARIABLE> or, spec 0045, vault:providers/<slug>)
// and a masked `key_hint`, and text that looks like a key is refused in both, here and in loop-engine. Spec 0039's task board (work-board.ts) answers with
// these reasons and sentences too.
//
// Spec 0040: a key is pinned to its endpoint here as in loop-engine (checkKeyEndpoint: an anthropic provider is
// api.anthropic.com and an openai one api.openai.com, unless LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS names the host; a
// provider with a secret_ref on a cluster Service is https), a probe may answer `auth_required`, and every change is
// sent with X-Central-Hub-Actor, `web:` and the signed-in person's user name, which loop-engine's change trail keeps.
//
// Spec 0042: connectors (checkConnector: the same key rules, an endpoint that is https or, with no secret_ref, http to
// loopback or a cluster Service, and an env: reference only to LOOP_ENGINE_CONNECTOR_* or HUB_CONNECTOR_*), installed
// skills and plugins (checkPlugin), the marketplace and an agent's box spec, each read back to the contract's fields.
//
// Spec 0044: an `acpx_harness` provider is a subscription harness run by an off-cluster acpx worker: its base_url is
// exactly acpx://<harness> (ACPX_HARNESSES), it has no key, so a secret_ref or key_hint is refused, its answer names the
// harness and its secret_status is `subscription_harness`, and its probe counts the workers online for that harness.
//
// Spec 0046: an agent names the saved connectors bound to it (`connector_ids`, at most 32 distinct connector ids, which
// loop-engine checks are saved), and POST .../connectors/<id>/execute runs one GitHub or Obsidian action with the
// connector's key (checkExecute, executeOut: the answer's data is passed on as loop-engine bounded and redacted it,
// and refused whole when anything in it still looks like a key).
//
// Spec 0059: every connector kind but a few has read actions now (Proxmox, Grafana, OPNsense, Keycloak, OpenBao key names,
// Kubernetes and Paperclip behind its switch); a write (comment_issue, append_note, create_pr, a Paperclip task) on an
// approval-gated connector is queued (202, status `queued`) for an admin to approve (approvals-control.ts), never run on
// the spot. Each connector row carries `c1_egress` (c1-egress.ts), and an endpoint may be http to a named VPS host only
// while the deployment routes it through the vps-egress proxy (LOOP_ENGINE_VPS_EGRESS_PROXY and _HOSTS).
//
// Spec 0075: so may an openai_compatible provider's base_url (OmniRoute on the VPS), on one of the proxy's ports
// (c1-egress.ts proxiedTarget), and each provider row carries loop-engine's `c1_egress` for it when it answers one.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, controlState, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Method, type Reason } from './loop-control'
import type { WbAgent, WbConnector, WbMarketplace, WbModel, WbProvider, WbUsage, WorkbenchView } from './workbench-catalog'
import { PINNED_CONNECTOR_ENDPOINTS, pinnedEndpoint } from './workbench-catalog'
import { c1EgressStatus, checkC1Egress, proxiedHosts, proxiedTarget } from './c1-egress'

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
  not_found: 'no such agent, provider, model, connector, plugin or task',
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
  // Spec 0084: the vault's human-only reveal (secret-vault.ts revealSecret).
  human_reveal_required: 'a secret is revealed only to a signed-in admin, from this site\'s own Vault page',
} as const
export type WbReason = keyof typeof WB_REASONS

/** Spec 0046: loop-engine's refusal codes for a box or a connector's action, each with the app's own sentence; a code
 *  not here is dropped and the reason's sentence stands. */
export const ACTION_CODES: Readonly<Record<string, string>> = {
  boxes_disabled: 'live boxes are off in loop-engine (serve --allow-live-boxes); a dry run builds the manifests and applies nothing',
  no_box_configured: 'the agent\'s box runtime is none: it runs in the engine, with no box',
  target_not_attached: 'the agent\'s box target is not the cluster this loop-engine launches boxes on',
  too_many_boxes: 'as many live boxes as loop-engine allows are active; stop one first',
  box_not_running: 'the box is not running: a command runs only in a running live box',
  box_ended: 'the box has already ended',
  command_refused: 'the command is not one a box runs: an allowlisted program, no shell, paths under /workspace or /tmp',
  invalid_body: 'the request is not one loop-engine takes',
  invalid_box_id: 'that is not a box id',
  invalid_query: 'the query is not one loop-engine takes',
  k8s_unreachable: 'the Kubernetes API cannot be reached',
  k8s_refused: 'the Kubernetes API refused the action',
  k8s_redirect: 'the Kubernetes API answered with a redirect, which is never followed',
  exec_timeout: 'the command ran past its time limit',
  invalid_params: 'a parameter is not one the action takes',
  unknown_action: 'the connector has no such action',
  action_not_supported: 'this kind of connector has no actions',
  connector_disabled: 'the connector is switched off',
  read_only_connector: 'the action writes, and the connector is read-only',
  approval_required: 'the action writes: it waits in the approval queue for an admin to approve it',
  // Spec 0059: the approval queue, the Paperclip switch and the vps-egress proxy.
  approval_not_pending: 'the approval was already decided: it is no longer pending',
  approval_failed: 'the approved action was tried once and failed; it is never run again',
  stale_approval: 'the approval payload digest no longer matches what you reviewed: reload and verify before approving',
  self_approval_forbidden: 'the requester of a queued action cannot approve their own request; another admin must approve it, or you may reject it',
  paperclip_disabled: 'the Paperclip adapter is off in loop-engine (LOOP_ENGINE_PAPERCLIP_ENABLED)',
  egress_not_allowed: 'the target is reached only through the vps-egress proxy, which is not configured or does not allow that host',
  ssrf_blocked: 'the connector\'s host resolves to an address that is not public',
  secret_ref_missing: 'the connector needs a key: save one on /connect',
  secret_not_mounted: 'the connector\'s key is not available to loop-engine',
  secret_ref_disallowed: 'the connector\'s key reference is not one loop-engine reads',
  secret_invalid: 'the connector\'s key is not usable',
  connector_ca_unreadable: 'loop-engine cannot read the connector CA it was given',
  redaction_failed: 'the answer could not be cleaned of the key, so it was not passed on',
  // Spec 0058: a box's interactive terminal (box_tty.py).
  tty_disabled: 'the box terminal is off in loop-engine (LOOP_ENGINE_BOX_TTY)',
  too_many_sessions: 'the box has as many terminal sessions open as loop-engine allows; close one first',
  no_such_session: 'no such terminal session: it was closed or it expired',
  session_closed: 'the terminal session has closed',
}
/** The `code` and its sentence, when loop-engine named one the app knows. */
export const knownCode = (b: Record<string, unknown>): Record<string, string> =>
  typeof b.code === 'string' && Object.hasOwn(ACTION_CODES, b.code) ? { code: b.code, error: ACTION_CODES[b.code] } : {}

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
export const PROVIDER_KINDS = ['anthropic', 'openai', 'openai_compatible', 'ollama', 'acpx_harness'] as const
/** Spec 0044: the harnesses an acpx worker may advertise, each an acpx_harness provider's base_url `acpx://<harness>`. */
// Worker dispatch also supports direct bridges. Provider URLs remain ACPX-only.
export const WORKER_HARNESSES = ['claude-acpx', 'codex-acpx', 'gemini-acpx', 'antigravity', 'hermes', 'openclaw', 'claude-code', 'codex'] as const
export const ACPX_HARNESSES = WORKER_HARNESSES
export const ACPX_URL = /^acpx:\/\/(claude-acpx|codex-acpx|gemini-acpx|antigravity|hermes|openclaw|claude-code|codex)$/
/** Spec 0047: a provider's lane, which /connect and /agents badge. */
export const LANES = ['api', 'open_weight_fast', 'subscription'] as const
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
/** A provider's: those, and spec 0044's `subscription_harness` (an acpx_harness provider, which has no key). */
export const PROVIDER_SECRET_STATUSES = [...SECRET_STATUSES, 'subscription_harness'] as const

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

/** Spec 0045: a key kept in loop-engine's secret vault, vault:providers/<slug> or vault:connectors/<slug>. */
export const VAULT_SECRET_REF = /^vault:(providers|connectors)\/[a-z0-9][a-z0-9_-]{0,63}$/
const REF_RULE = 'secret_ref is null, openbao:<path>, env:<VARIABLE> or vault:<providers|connectors>/<slug>'

export function checkSecretRef(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || v.length > 140) return bad(REF_RULE)
  if (looksLikeAKey(v)) bad('secret_ref names where a key is kept, never the key itself')
  if (v.startsWith('vault:')) return VAULT_SECRET_REF.test(v) ? v : bad(REF_RULE)
  const m = SECRET_REF.exec(v)
  if (!m) return bad(REF_RULE)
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
 *  http or https to loopback or a cluster Service, or, for an openai_compatible provider (or a kind not yet known;
 *  spec 0075), http or https to a host the vps-egress proxy allowlists on one of its ports; no user, password, query,
 *  fragment or address literal. loop-engine checks it again, with the kind, and the probe checks every address the
 *  name resolves to. */
export function checkBaseUrl(kind: string | null, v: unknown, env: Record<string, string | undefined> = process.env): string {
  const s = text(v, 'base_url', 1, 512)
  if (/[^\x21-\x7e]/.test(s) || s.includes('\\')) bad('base_url holds only printable ASCII, with no space or backslash')
  // Spec 0044: an acpx_harness provider's is acpx://<harness> exactly, and only its is (a change that names no kind may
  // send one; loop-engine checks it against the stored kind).
  if (kind === 'acpx_harness' || s.toLowerCase().startsWith('acpx:')) {
    if (kind !== null && kind !== 'acpx_harness') bad('only an acpx_harness provider\'s base_url is acpx://<harness>')
    if (!ACPX_URL.test(s)) bad(`an acpx_harness provider's base_url is acpx:// and one of ${ACPX_HARNESSES.join(', ')}`)
    return s
  }
  let u: URL
  try { u = new URL(s) } catch { return bad('base_url cannot be parsed') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') bad('base_url is an https URL with a host')
  const authority = s.replace(/^[a-z]+:\/\//i, '').split('/')[0]
  if (!u.hostname || u.username || u.password || authority.includes('@') || s.includes('?') || s.includes('#')) bad('base_url names no user, password, query or fragment')
  if (u.port === '0') bad('base_url\'s port is from 1 to 65535')
  const host = u.hostname.toLowerCase()
  const local = isLocalHost(host)
  if (local && kind !== null && !(LOCAL_KINDS as readonly string[]).includes(kind)) bad('only an ollama or openai_compatible provider may be on loopback or a cluster Service')
  // Spec 0075: OmniRoute on the VPS, reached only through the vps-egress proxy (a tailnet hop, so http with a key).
  if (!local && (kind === 'openai_compatible' || kind === null) && proxiedTarget(s, env)) return s
  if (u.protocol === 'http:' && !local) bad('base_url is https; http is only for a provider on loopback or a cluster Service, or an openai_compatible one on a host the vps-egress proxy allowlists')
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

/** Who a workbench change is recorded as (spec 0040, SPEC-0129). `web:<username>` only when the session carries a
 *  real preferred_username that already fits loop-engine's strict operator rule ([a-z0-9][a-z0-9._-]{0,63} once
 *  lowercased, not `owner`) — the same form hub-mcp's `mcp:<preferred_username>` maps to. Any fallback (display name,
 *  email, sub, or a username that does not fit) is recorded as `web:name:<cut>`; the ':' keeps it out of the shared
 *  namespace so it can never collide with an MCP principal. No session at all is `web:owner`, which no MCP actor maps to. */
export const OPERATOR_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/
export function changeActor(session: { username?: string; name?: string; sub?: string } | null): string {
  if (!session) return 'web:owner'
  const user = (session.username ?? '').toLowerCase()
  if (OPERATOR_NAME.test(user) && user !== 'owner') return `web:${user}`
  const raw = session.name?.trim() || session.sub || ''
  const cut = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64)
  return cut ? `web:name:${cut}` : 'web:owner'
}

const AGENT_FIELDS = ['agent_id', 'display_name', 'handle', 'role', 'status', 'owner', 'soul_md', 'rules', 'skills', 'tools', 'primary_model', 'fallback_model', 'rpm_limit', 'daily_tokens_limit', 'daily_cost_usd_limit', 'max_delegation_depth', 'box_runtime', 'box_target', 'box_gui_vnc', 'connector_ids'] as const
export const MAX_BOUND_CONNECTORS = 32

/** Spec 0046: the connectors bound to an agent, at most 32 connector ids, each once. */
export function checkConnectorIds(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > MAX_BOUND_CONNECTORS) bad(`connector_ids is a list of at most ${MAX_BOUND_CONNECTORS} connector ids`)
  const ids = (v as unknown[]).map((x) => slug(x, 'each of connector_ids'))
  if (new Set(ids).size !== ids.length) bad('connector_ids names each connector once')
  return ids
}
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
  connector_ids: checkConnectorIds,
}
// --- spec 0042: connectors and plugins, loop-engine's rules restated ------------------------------------------------------

// Spec 0049: and openbao, kubernetes, paperclip and tailscale (loop-engine's CONNECTOR_KINDS); spec 0078: cloudflare; plus web_feed.
export const CONNECTOR_KINDS = ['proxmox', 'grafana', 'opnsense', 'keycloak', 'obsidian', 'azure_tofu', 'mcp_server', 'git_forge', 'openbao', 'kubernetes', 'paperclip', 'tailscale', 'cloudflare', 'web_feed'] as const
export const ACCESS_MODES = ['read_only', 'approval_gated'] as const
export const CONNECTOR_STATUSES = ['not_tested', 'connected', 'auth_required', 'unreachable', 'error'] as const
export const PLUGIN_KINDS = ['skill', 'plugin', 'mcp_bundle'] as const
export const PLUGIN_ID = /^(skill|plugin|mcp_bundle):[a-z0-9][a-z0-9._-]{0,63}$/
const SOURCE_REPO = /^[A-Za-z0-9_.-]{1,64}\/[A-Za-z0-9_.-]{1,100}$/
const PINNED_REF = /^[A-Za-z0-9._/+-]{0,64}$/
const SHA256 = /^[0-9a-f]{64}$/
const PLUGIN_CATEGORY = /^[a-z][a-z0-9-]{0,39}$/
const CONNECTOR_ENV_PREFIXES = ['LOOP_ENGINE_CONNECTOR_', 'HUB_CONNECTOR_']
const DENIED_ENV_SUFFIXES = ['_DIR', '_PATH', '_FILE', '_URL', '_DSN']
const CONNECTOR_FIELDS = ['id', 'name', 'kind', 'endpoint_url', 'access_mode', 'secret_ref', 'key_hint', 'enabled', 'notes'] as const
const PLUGIN_FIELDS = ['id', 'kind', 'name', 'source_repo', 'pinned_ref', 'sha256', 'category', 'description', 'enabled'] as const

/** Spec 0045: a change names a vault reference of its own kind only, vault:providers/ for a provider and
 *  vault:connectors/ for a connector. */
function inNamespace(ref: string | null, namespace: 'providers' | 'connectors'): string | null {
  if (ref !== null && ref.startsWith('vault:') && !ref.startsWith(`vault:${namespace}/`)) bad(`a ${namespace.slice(0, -1)}'s vault secret_ref is vault:${namespace}/<slug>`)
  return ref
}

/** checkSecretRef, and an env: reference only to a LOOP_ENGINE_CONNECTOR_ or HUB_CONNECTOR_ variable. */
export function checkConnectorSecretRef(v: unknown): string | null {
  const ref = checkSecretRef(v)
  if (ref !== null && ref.startsWith('env:')) {
    const name = ref.slice(4)
    if (!CONNECTOR_ENV_PREFIXES.some((p) => name.startsWith(p)) || name === 'LOOP_ENGINE_CONNECTOR_SECRETS_DIR' || DENIED_ENV_SUFFIXES.some((x) => name.endsWith(x))) {
      bad('a connector\'s env: secret_ref names a LOOP_ENGINE_CONNECTOR_ or HUB_CONNECTOR_ variable')
    }
  }
  return ref
}

/** A connector's endpoint: https to a named host, or http or https to loopback or a cluster Service, and http only
 *  with no secret_ref; no user, password, query, fragment, address literal or anything that looks like a key.
 *  Spec 0080: a kind in PINNED_CONNECTOR_ENDPOINTS (cloudflare) is its one endpoint, https://api.cloudflare.com/client/v4,
 *  as loop-engine pins it (spec 0078), and is sent as that; anything else is refused here, before any call.
 *  loop-engine checks it again. */
export function checkEndpointUrl(v: unknown, secretRef: string | null, env: Record<string, string | undefined> = process.env, kind: string | null = null): string {
  const s = text(v, 'endpoint_url', 1, 512)
  if (/[^\x21-\x7e]/.test(s) || s.includes('\\')) bad('endpoint_url holds only printable ASCII, with no space or backslash')
  if (looksLikeAKey(s)) bad('endpoint_url holds no key: name where it is kept in secret_ref')
  let u: URL
  try { u = new URL(s) } catch { return bad('endpoint_url cannot be parsed') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') bad('endpoint_url is an https URL with a host')
  const authority = s.replace(/^[a-z]+:\/\//i, '').split('/')[0]
  if (!u.hostname || u.username || u.password || authority.includes('@') || s.includes('?') || s.includes('#')) bad('endpoint_url names no user, password, query or fragment')
  if (u.port === '0') bad('endpoint_url\'s port is from 1 to 65535')
  const pinned = pinnedEndpoint(kind, s)
  if (pinned === null) return bad(`a ${kind} connector's endpoint_url is ${PINNED_CONNECTOR_ENDPOINTS[kind as string]}: its key goes nowhere else`)
  if (pinned !== undefined) return pinned
  const host = u.hostname.toLowerCase()
  const local = isLocalHost(host)
  const literal = /^[0-9.]+$/.test(host) || host.startsWith('[')
  // Spec 0059: a named VPS host the deployment routes through the vps-egress proxy (a tailnet hop, so http with a key).
  const proxied = !literal && !local && proxiedHosts(env).has(host)
  if (u.protocol === 'http:' && !local && !proxied) bad('endpoint_url is https; http is only for a keyless connector on loopback or a cluster Service')
  if (u.protocol === 'http:' && secretRef !== null && !proxied) bad('a connector with a secret_ref is https: a key never goes in plaintext')
  if (!local && literal) bad('endpoint_url names a host, not an address')
  return s
}

function freeText(v: unknown, what: string, high: number): string {
  const s = text(v, what, 0, high, { multiline: true })
  if (KEY_PREFIX.test(s)) bad(`${what} holds no key`)
  return s
}

/** A new connector (POST) or a change to one (PATCH, its id from the path), each field checked. */
export function checkConnector(body: Json, pathId: string | null): Json {
  known(body, pathId === null ? CONNECTOR_FIELDS : [...CONNECTOR_FIELDS, 'version'])
  const out: Json = {}
  if ('id' in body) out.id = slug(body.id, 'id')
  if ('name' in body) out.name = text(body.name, 'name', 1, 120)
  if ('kind' in body) out.kind = choice(body.kind, 'kind', CONNECTOR_KINDS)
  if ('access_mode' in body) out.access_mode = choice(body.access_mode, 'access_mode', ACCESS_MODES)
  if ('secret_ref' in body) out.secret_ref = inNamespace(checkConnectorSecretRef(body.secret_ref), 'connectors')
  if ('key_hint' in body) out.key_hint = checkKeyHint(body.key_hint)
  if ('enabled' in body) out.enabled = flag(body.enabled, 'enabled')
  if ('notes' in body) out.notes = freeText(body.notes, 'notes', 1000)
  if ('endpoint_url' in body) out.endpoint_url = checkEndpointUrl(body.endpoint_url, (out.secret_ref as string | null | undefined) ?? null, process.env, (out.kind as string | undefined) ?? null)
  if (pathId === null) {
    for (const k of ['id', 'name', 'kind', 'endpoint_url']) if (!(k in out)) bad(`a new connector names ${k}`)
  } else {
    if ('id' in out && out.id !== pathId) bad('id is the path\'s; it cannot be changed')
    delete out.id
    if ('version' in body) out.version = whole(body.version, 'version', 1)
  }
  return out
}

const pluginId = (v: unknown) => { if (typeof v !== 'string' || v.length > 80 || !PLUGIN_ID.test(v)) bad('id is <kind>:<name>: skill, plugin or mcp_bundle, then 1 to 64 lower-case letters, digits, \'.\', \'_\' or \'-\''); return v as string }

/** An installed skill or plugin (POST) or a change to it (PATCH): its kind is its id's prefix and never changes. */
export function checkPlugin(body: Json, pathId: string | null): Json {
  known(body, pathId === null ? PLUGIN_FIELDS : [...PLUGIN_FIELDS, 'version'])
  const out: Json = {}
  if ('id' in body) out.id = pluginId(body.id)
  if ('kind' in body) out.kind = choice(body.kind, 'kind', PLUGIN_KINDS)
  if ('name' in body) out.name = text(body.name, 'name', 1, 120)
  if ('source_repo' in body) out.source_repo = body.source_repo === '' ? '' : matched(body.source_repo, 'source_repo', SOURCE_REPO, 'empty or <owner>/<repository>')
  if ('pinned_ref' in body) out.pinned_ref = matched(body.pinned_ref, 'pinned_ref', PINNED_REF, 'a commit or tag: up to 64 letters, digits and . _ / + -')
  if ('sha256' in body) out.sha256 = body.sha256 === '' ? '' : matched(body.sha256, 'sha256', SHA256, 'empty or 64 lower-case hex digits')
  if ('category' in body) out.category = matched(body.category, 'category', PLUGIN_CATEGORY, '1 to 40 lower-case letters, digits or \'-\'')
  if ('description' in body) out.description = freeText(body.description, 'description', 500)
  if ('enabled' in body) out.enabled = flag(body.enabled, 'enabled')
  if (pathId === null) {
    for (const k of ['id', 'name']) if (!(k in out)) bad(`a new plugin names ${k}`)
    if ('kind' in out && out.kind !== String(out.id).split(':')[0]) bad('kind is the id\'s prefix')
  } else {
    if ('kind' in out) bad('kind is the id\'s; it cannot be changed')
    if ('id' in out && out.id !== pathId) bad('id is the path\'s; it cannot be changed')
    delete out.id
    if ('version' in body) out.version = whole(body.version, 'version', 1)
  }
  return out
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

export function checkProvider(body: Json, pathId: string | null, env: Record<string, string | undefined> = process.env): Json {
  known(body, [...PROVIDER_FIELDS, 'lane'])
  const out: Json = {}
  if ('provider_id' in body) out.provider_id = slug(body.provider_id, 'provider_id')
  if ('display_name' in body) out.display_name = text(body.display_name, 'display_name', 1, 128)
  if ('kind' in body) out.kind = choice(body.kind, 'kind', PROVIDER_KINDS)
  if ('base_url' in body) out.base_url = checkBaseUrl((out.kind as string | undefined) ?? null, body.base_url, env)
  if ('secret_ref' in body) out.secret_ref = inNamespace(checkSecretRef(body.secret_ref), 'providers')
  if ('key_hint' in body) out.key_hint = checkKeyHint(body.key_hint)
  if ('enabled' in body) out.enabled = flag(body.enabled, 'enabled')
  // Spec 0047: the provider's lane; a subscription is an acpx harness's alone, and a harness is never another lane.
  if ('lane' in body) {
    out.lane = choice(body.lane, 'lane', LANES)
    if (out.kind !== undefined && (out.lane === 'subscription') !== (out.kind === 'acpx_harness')) bad('lane subscription is an acpx_harness provider\'s, and only its')
  }
  if (typeof out.kind === 'string' && typeof out.base_url === 'string') checkKeyEndpoint(out.kind, out.base_url, (out.secret_ref as string | null | undefined) ?? null)
  // Spec 0044: a subscription harness has no key, so nothing names one.
  if ((out.kind === 'acpx_harness' || (typeof out.base_url === 'string' && ACPX_URL.test(out.base_url))) && ((out.secret_ref ?? null) !== null || (out.key_hint ?? null) !== null)) {
    bad('an acpx_harness provider has no key: secret_ref and key_hint are null')
  }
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
// Spec 0047: tokens a second, a number or (loop-engine's Decimal) a numeric string, 0 to 1,000,000; absent or null.
const SPEED = /^\d{1,7}(\.\d{1,6})?$/
const rate = (v: unknown): number | null | undefined => v === undefined ? undefined : v === null ? null
  : typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e6 ? v : typeof v === 'string' && SPEED.test(v) && Number(v) <= 1e6 ? Number(v) : undefined
const speedOk = (r: Json, k: string) => r[k] === undefined || rate(r[k]) !== undefined
const speed = (r: Json, k: string): Json => (r[k] === undefined ? {} : { [k]: rate(r[k]) })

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
    // Spec 0046; absent from a loop-engine before it.
    && (r.connector_ids === undefined || (Array.isArray(r.connector_ids) && r.connector_ids.length <= MAX_BOUND_CONNECTORS && r.connector_ids.every((x) => SLUG.test(String(x)))))
  return ok ? pick(r, [...AGENT_FIELDS.filter((k) => k !== 'connector_ids' || r.connector_ids !== undefined), 'version', 'created_at', 'updated_at']) : null
}

export function providerOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  // The request rules again: a reference that is not one, or a hint that shows too much, is never passed on.
  const passes = (check: (v: unknown) => unknown, v: unknown) => { try { check(v); return true } catch { return false } }
  const acpx = r.kind === 'acpx_harness'
  const ok = SLUG.test(String(r.provider_id)) && str(r.display_name, 128) && (PROVIDER_KINDS as readonly unknown[]).includes(r.kind)
    && str(r.base_url, 512) && passes(checkSecretRef, r.secret_ref) && passes(checkKeyHint, r.key_hint)
    && typeof r.enabled === 'boolean' && (PROVIDER_STATUSES as readonly unknown[]).includes(r.status) && intOrNull(r.latency_ms)
    && (r.last_checked_at === null || time(r.last_checked_at)) && typeof r.has_secret_ref === 'boolean' && time(r.created_at) && time(r.updated_at)
    && (r.secret_status === undefined || (PROVIDER_SECRET_STATUSES as readonly unknown[]).includes(r.secret_status))
    // Spec 0044: a subscription harness is acpx://<harness>, names no key and its harness; no other provider names one.
    && (!acpx || (ACPX_URL.test(String(r.base_url)) && r.secret_ref === null && r.key_hint === null && (r.harness === undefined || r.harness === String(r.base_url).slice(7))))
    && (acpx || r.harness === undefined || r.harness === null) && (acpx || r.secret_status !== 'subscription_harness')
    // Spec 0047: the lane (a subscription is a harness's alone) and the last live call's speed.
    && (r.lane === undefined || ((LANES as readonly unknown[]).includes(r.lane) && (r.lane === 'subscription') === acpx))
    && speedOk(r, 'tokens_per_sec') && (r.measured_at === undefined || r.measured_at === null || time(r.measured_at))
  if (!ok) return null
  // Spec 0075: loop-engine's c1 egress verdict, checked; a bad one refuses the row (the page computes one for an older loop-engine).
  const egress = r.c1_egress === undefined ? undefined : checkC1Egress(r.c1_egress)
  if (egress === null) return null
  // secret_status is spec 0038's, harness spec 0044's and the lane and speed spec 0047's: each kept when loop-engine sends it.
  return { ...pick(r, [...PROVIDER_FIELDS, 'status', 'latency_ms', 'last_checked_at', 'has_secret_ref', 'created_at', 'updated_at', ...(['secret_status', 'harness', 'lane', 'measured_at'] as const).filter((k) => r[k] !== undefined)]), ...speed(r, 'tokens_per_sec'), ...(egress ? { c1_egress: egress } : {}) }
}

export function modelOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = typeof r.model_id === 'string' && MODEL_ID.test(r.model_id) && SLUG.test(String(r.provider_id)) && str(r.display_name, 128)
    && intOrNull(r.context_window, 1) && Array.isArray(r.capabilities) && r.capabilities.length <= 32
    && r.capabilities.every((c) => typeof c === 'string' && CAPABILITY.test(c)) && typeof r.enabled === 'boolean' && time(r.updated_at)
    && PRICE_FIELDS.every((k) => r[k] === undefined || money(r[k]))
    && (r.latency_ms === undefined || intOrNull(r.latency_ms)) && speedOk(r, 'tokens_per_sec') && (r.measured_at === undefined || r.measured_at === null || time(r.measured_at))
  if (!ok) return null
  // The prices are spec 0038's and the last live call's latency and speed spec 0047's: kept when loop-engine sends them.
  return { ...pick(r, [...MODEL_FIELDS, 'updated_at', ...PRICE_FIELDS.filter((k) => r[k] !== undefined), ...(['latency_ms', 'measured_at'] as const).filter((k) => r[k] !== undefined)]), ...speed(r, 'tokens_per_sec') }
}

function probeOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = SLUG.test(String(r.provider_id)) && (PROVIDER_STATUSES as readonly unknown[]).includes(r.status) && intOrNull(r.latency_ms)
    && (r.http_status === null || (int(r.http_status, 100) && (r.http_status as number) <= 599))
    && (r.reason === null || (typeof r.reason === 'string' && /^[a-z_]{1,40}$/.test(r.reason))) && time(r.checked_at)
    // Spec 0044: an acpx_harness probe names its harness and how many workers advertising it are online.
    && (r.harness === undefined || (ACPX_HARNESSES as readonly unknown[]).includes(r.harness)) && (r.workers_online === undefined || int(r.workers_online))
  return ok ? pick(r, ['provider_id', 'status', 'latency_ms', 'http_status', 'reason', 'checked_at', ...(['harness', 'workers_online'] as const).filter((k) => r[k] !== undefined)]) : null
}

const passes = (check: (v: unknown) => unknown, v: unknown) => { try { check(v); return true } catch { return false } }

export function connectorOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  // The request rules again: an endpoint, reference or hint loop-engine would refuse is never passed on.
  const ref = passes(checkConnectorSecretRef, r.secret_ref) ? (r.secret_ref as string | null) : undefined
  const ok = SLUG.test(String(r.id)) && str(r.name, 120) && (CONNECTOR_KINDS as readonly unknown[]).includes(r.kind)
    && ref !== undefined && passes((u) => checkEndpointUrl(u, ref), r.endpoint_url)
    && (ACCESS_MODES as readonly unknown[]).includes(r.access_mode) && passes(checkKeyHint, r.key_hint)
    && typeof r.enabled === 'boolean' && str(r.notes, 1000) && (CONNECTOR_STATUSES as readonly unknown[]).includes(r.status) && intOrNull(r.last_latency_ms)
    && (r.last_checked_at === null || time(r.last_checked_at)) && typeof r.has_secret_ref === 'boolean' && int(r.version, 1) && time(r.updated_at)
    && (SECRET_STATUSES as readonly unknown[]).includes(r.secret_status)
  if (!ok) return null
  // Spec 0059: loop-engine's c1 egress verdict, or this app's own when an older loop-engine does not answer one.
  const egress = r.c1_egress === undefined ? c1EgressStatus(r.kind as string, r.endpoint_url as string) : checkC1Egress(r.c1_egress)
  if (!egress) return null
  return { ...pick(r, [...CONNECTOR_FIELDS, 'status', 'last_latency_ms', 'last_checked_at', 'has_secret_ref', 'version', 'updated_at', 'secret_status']), c1_egress: egress }
}

function connectorProbeOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = SLUG.test(String(r.id)) && (CONNECTOR_STATUSES as readonly unknown[]).includes(r.status) && intOrNull(r.latency_ms)
    && (r.http_status === null || (int(r.http_status, 100) && (r.http_status as number) <= 599))
    && (r.reason === null || (typeof r.reason === 'string' && /^[a-z_]{1,40}$/.test(r.reason))) && time(r.checked_at)
  return ok ? pick(r, ['id', 'status', 'latency_ms', 'http_status', 'reason', 'checked_at']) : null
}

// --- spec 0046: a connector's actions -----------------------------------------------------------------------------------

/** What loop-engine's connector_exec.py runs, by kind: each action's parameters, and whether it writes (never run). */
type ActionSpec = { params: readonly string[]; writes: boolean }
const R = (...params: string[]): ActionSpec => ({ params, writes: false })
const W = (...params: string[]): ActionSpec => ({ params, writes: true })
/** What loop-engine's connector_exec.py runs, by kind: each action's parameters, and whether it writes (spec 0059: a write
 *  is queued for an admin's approval, never run on the spot). */
export const CONNECTOR_ACTIONS: Readonly<Record<string, Readonly<Record<string, ActionSpec>>>> = {
  git_forge: {
    repo_info: R('owner', 'repo'), list_prs: R('owner', 'repo', 'state', 'limit'), list_issues: R('owner', 'repo', 'state', 'limit'),
    read_file: R('owner', 'repo', 'path', 'ref'), comment_issue: W('owner', 'repo', 'number', 'body'),
    create_pr: W('owner', 'repo', 'head', 'base', 'title', 'body', 'draft'),
  },
  obsidian: { list_folder: R('path'), read_note: R('path'), search_notes: R('query', 'limit'), append_note: W('path', 'text') },
  // Spec 0059: the lab systems' read-only inspect actions.
  proxmox: { list_nodes: R(), list_vms: R('limit'), node_status: R('node') },
  grafana: { health: R(), list_dashboards: R('query', 'limit'), list_alerts: R('limit') },
  opnsense: { firmware_status: R(), interface_stats: R(), gateway_status: R() },
  keycloak: { realm_info: R('realm'), list_clients: R('realm', 'limit'), list_groups: R('realm', 'limit') },
  openbao: { sys_health: R(), list_mounts: R(), list_kv_keys: R('mount', 'prefix') }, // key names only, never a value
  kubernetes: { list_namespaces: R('limit'), list_pods: R('namespace', 'limit'), list_deployments: R('namespace', 'limit') },
  paperclip: {
    paperclip_health: R(), paperclip_list_agents: R('company', 'limit'), paperclip_list_routines: R('company', 'limit'),
    paperclip_list_tasks: R('company', 'status', 'limit'), paperclip_get_task: R('task_id'),
    paperclip_create_task: W('company', 'title', 'description'), paperclip_update_status: W('task_id', 'status'),
  },
}
export const EXECUTE_OUTCOMES = ['ok', 'auth_required', 'not_found', 'rate_limited', 'upstream_error', 'unreachable', 'unsupported', 'queued'] as const
/** Spec 0059: the params that are whole numbers and the one that is true or false; every other is a string. */
const INT_PARAMS = new Set(['limit', 'number'])
const LONG_PARAMS = new Set(['body', 'text', 'description'])
const EXECUTE_DATA_MAX = 128 * 1024
/** The shapes loop-engine's redaction removes (its validator's SECRET_PATTERNS): one left over means it failed. */
export const LEFT_KEY = /\bsk-[A-Za-z0-9_-]{16,}|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bglpat-[A-Za-z0-9_-]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|BEGIN (?:[A-Z0-9]+ )*PRIVATE\s+KEY|\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}|\bbearer\s+[A-Za-z0-9._~+/-]{16,}/i

/** One param: a string of at most 512 characters with no control character, or a whole number (limit, number). */
function execParam(k: string, v: unknown): unknown {
  if (k === 'draft') return flag(v, k)
  if (INT_PARAMS.has(k) || typeof v === 'number') return whole(v, k, 0, MAX_INT)
  const s = text(v, k, k === 'path' || k === 'prefix' ? 0 : 1, LONG_PARAMS.has(k) ? 4000 : 512)
  if (k === 'path' && (s.startsWith('/') || s.includes('\\') || s.split('/').some((x, i, all) => x === '..' || x === '.' || (x === '' && i < all.length - 1)))) bad('path is relative, with no empty, \'.\' or \'..\' segment')
  return s
}

/** POST .../execute's body: {action, params?}, the action one its kind has (loop-engine checks it against the kind). */
export function checkExecute(body: Json): Json {
  known(body, ['action', 'params'])
  const action = matched(body.action, 'action', /^[a-z][a-z_]{1,31}$/, 'an action name: lower-case letters and \'_\'')
  if (!Object.values(CONNECTOR_ACTIONS).some((a) => action in a)) bad(`action is one of ${[...new Set(Object.values(CONNECTOR_ACTIONS).flatMap((a) => Object.keys(a)))].join(', ')}`)
  const params = body.params === undefined ? {} : body.params
  if (!isObj(params)) return bad('params is a JSON object')
  const allowed = new Set(Object.values(CONNECTOR_ACTIONS).flatMap((a) => (a[action]?.params ?? []) as string[]))
  known(params, [...allowed])
  return { action, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, execParam(k, v)])) }
}

export function executeOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = SLUG.test(String(r.connector_id)) && (CONNECTOR_KINDS as readonly unknown[]).includes(r.kind) && typeof r.action === 'string' && /^[a-z][a-z_]{1,31}$/.test(r.action)
    && (EXECUTE_OUTCOMES as readonly unknown[]).includes(r.status) && (r.http_status === null || (int(r.http_status, 100) && (r.http_status as number) <= 599))
    && intOrNull(r.latency_ms) && (r.reason === null || (typeof r.reason === 'string' && /^[a-z0-9_]{1,40}$/.test(r.reason)))
    && typeof r.truncated === 'boolean' && (r.data === null || typeof r.data === 'object')
  if (!ok) return null
  const data = JSON.stringify(r.data)
  // The data is the upstream's, bounded and redacted by loop-engine; anything still shaped like a key refuses it whole.
  if (data.length > EXECUTE_DATA_MAX || LEFT_KEY.test(data)) return null
  return pick(r, ['connector_id', 'kind', 'action', 'status', 'http_status', 'latency_ms', 'reason', 'data', 'truncated'])
}

const pluginShape = (r: Json) => typeof r.id === 'string' && r.id.length <= 80 && PLUGIN_ID.test(r.id) && (PLUGIN_KINDS as readonly unknown[]).includes(r.kind)
  && r.id.split(':')[0] === r.kind && str(r.name, 120) && (r.source_repo === '' || (typeof r.source_repo === 'string' && SOURCE_REPO.test(r.source_repo)))
  && typeof r.pinned_ref === 'string' && PINNED_REF.test(r.pinned_ref) && (r.sha256 === '' || (typeof r.sha256 === 'string' && SHA256.test(r.sha256)))
  && typeof r.category === 'string' && PLUGIN_CATEGORY.test(r.category) && str(r.description, 500)

export function pluginOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = pluginShape(r) && typeof r.enabled === 'boolean' && str(r.installed_by, 128) && int(r.version, 1) && time(r.updated_at)
  return ok ? pick(r, [...PLUGIN_FIELDS, 'installed_by', 'version', 'updated_at']) : null
}

const MARKET_ITEM = ['id', 'kind', 'name', 'slug', 'category', 'description', 'source_repo', 'pinned_ref', 'sha256', 'listed', 'installed', 'enabled', 'installed_version', 'installed_ref', 'pin_matches'] as const
function marketItemOut(r: unknown): Json | null {
  if (!isObj(r) || !pluginShape(r)) return null
  const ok = str(r.slug, 64) && typeof r.listed === 'boolean' && typeof r.installed === 'boolean' && typeof r.enabled === 'boolean'
    && intOrNull(r.installed_version, 1) && (r.installed_ref === null || (typeof r.installed_ref === 'string' && PINNED_REF.test(r.installed_ref)))
    && (r.pin_matches === null || typeof r.pin_matches === 'boolean')
  return ok ? pick(r, MARKET_ITEM) : null
}

export function marketplaceOut(r: unknown): Json | null {
  if (!isObj(r) || !Array.isArray(r.items) || r.items.length > LIST_MAX || !Array.isArray(r.categories) || r.categories.length > 40) return null
  if (!str(r.format, 64) || !(r.source_repo === '' || (typeof r.source_repo === 'string' && SOURCE_REPO.test(r.source_repo)))) return null
  if (typeof r.pinned_ref !== 'string' || !PINNED_REF.test(r.pinned_ref) || typeof r.pinned_commit !== 'string' || !/^[0-9a-f]{40}$/.test(r.pinned_commit)) return null
  if (!['count', 'skills', 'installed', 'enabled'].every((k) => count(r[k]))) return null
  const categories: Json[] = []
  for (const c of r.categories) {
    if (!isObj(c) || typeof c.id !== 'string' || !PLUGIN_CATEGORY.test(c.id) || !str(c.label, 40) || !str(c.summary, 200)) return null
    categories.push(pick(c, ['id', 'label', 'summary']))
  }
  const items = r.items.map(marketItemOut)
  if (!items.every(Boolean)) return null
  return { ...pick(r, ['format', 'source_repo', 'pinned_ref', 'pinned_commit', 'count', 'skills', 'installed', 'enabled']), categories, items }
}

const BOX_STATUSES = ['manifest_ready_manual_apply', 'target_cluster_not_attached', 'tofu_provider_not_attached', 'no_box_configured'] as const
const CHECK_ID = /^[a-z][a-z0-9_]{0,40}$/

/** An agent's box spec: the manifests pass through as loop-engine built them (JSON objects, at most 64 KiB in all); every
 *  other field is checked, and the YAML and env are refused if anything in them looks like a key. */
export function boxSpecOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const rd = r.readiness
  const ok = SLUG.test(String(r.agent_id)) && (BOX_RUNTIMES as readonly unknown[]).includes(r.runtime) && (BOX_TARGETS as readonly unknown[]).includes(r.target)
    && (BOX_STATUSES as readonly unknown[]).includes(r.target_status) && isObj(rd) && rd.status === r.target_status && str(rd.label, 80) && str(rd.detail, 400)
    && (rd.apply === 'manual' || rd.apply === 'none') && SLUG.test(String(r.namespace)) && str(r.image, 300) && typeof r.image_pinned === 'boolean'
    && typeof r.gui_vnc === 'boolean' && (r.vnc === null || (isObj(r.vnc) && r.vnc.exposed === false && r.vnc.bind === 'loopback'))
    && (r.manifest_yaml === null || str(r.manifest_yaml, 32_000)) && (r.manifests === null || (isObj(r.manifests) && Object.keys(r.manifests).sort().join(' ') === 'job network_policy' && Object.values(r.manifests).every(isObj)))
    && (r.manifests === null) === (r.manifest_yaml === null) && Array.isArray(r.checklist) && r.checklist.length <= 32
    && r.checklist.every((c) => isObj(c) && typeof c.id === 'string' && CHECK_ID.test(c.id) && str(c.label, 80) && typeof c.ok === 'boolean')
    && count(r.checks_passed) && count(r.checks_total) && (r.checks_passed as number) <= (r.checks_total as number)
  if (!ok) return null
  const manifestText = r.manifests === null ? '' : JSON.stringify(r.manifests)
  if (manifestText.length > 64 * 1024 || looksLikeAKey(String(r.manifest_yaml ?? '')) || /secretKeyRef|valueFrom/.test(manifestText)) return null
  return {
    ...pick(r, ['agent_id', 'runtime', 'target', 'target_status', 'namespace', 'image', 'image_pinned', 'gui_vnc', 'manifest_yaml', 'manifests', 'checks_passed', 'checks_total']),
    readiness: pick(rd as Json, ['status', 'label', 'detail', 'apply']),
    vnc: r.vnc === null ? null : pick(r.vnc as Json, ['vncProfile', 'bind', 'port', 'exposed', 'access', 'sidecar']),
    checklist: (r.checklist as Json[]).map((c) => pick(c, ['id', 'label', 'ok'])),
  }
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
  | 'connectors.list' | 'connectors.create' | 'connectors.update' | 'connectors.delete' | 'connectors.test'
  | 'plugins.list' | 'plugins.create' | 'plugins.update' | 'plugins.delete' | 'marketplace' | 'agents.boxspec' | 'connectors.execute'

interface OpSpec {
  method: Method
  id?: (v: unknown) => string
  path: (id: string) => string
  body?: (b: Json, id: string | null, env: Record<string, string | undefined>) => Json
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
  'providers.create': { method: 'POST', path: () => '/workbench/providers', body: (b, _id, env) => checkProvider(b, null, env), result: oneOut('provider', providerOut) },
  'providers.update': { method: 'PUT', id: providerId, path: at('/workbench/providers'), body: (b, id, env) => checkProvider(b, id, env), result: oneOut('provider', providerOut) },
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
  'connectors.list': { method: 'GET', path: () => '/workbench/connectors', result: listOut('connectors', connectorOut) },
  'connectors.create': { method: 'POST', path: () => '/workbench/connectors', body: (b) => checkConnector(b, null), result: oneOut('connector', connectorOut) },
  'connectors.update': { method: 'PATCH', id: (v) => slug(v, 'id'), path: at('/workbench/connectors'), body: (b, id) => checkConnector(b, id), result: oneOut('connector', connectorOut) },
  'connectors.delete': { method: 'DELETE', id: (v) => slug(v, 'id'), path: at('/workbench/connectors'), result: deletedOut('id', SLUG) },
  'connectors.test': {
    method: 'POST', id: (v) => slug(v, 'id'), path: (id) => `${at('/workbench/connectors')(id)}/test`,
    body: (b) => { if (Object.keys(b).length) bad('the body is {} and nothing else'); return {} },
    result: connectorProbeOut,
  },
  'plugins.list': { method: 'GET', path: () => '/workbench/plugins', result: listOut('plugins', pluginOut) },
  'plugins.create': { method: 'POST', path: () => '/workbench/plugins', body: (b) => checkPlugin(b, null), result: oneOut('plugin', pluginOut) },
  'plugins.update': { method: 'PATCH', id: pluginId, path: at('/workbench/plugins'), body: (b, id) => checkPlugin(b, id), result: oneOut('plugin', pluginOut) },
  'plugins.delete': { method: 'DELETE', id: pluginId, path: at('/workbench/plugins'), result: deletedOut('id', PLUGIN_ID) },
  'marketplace': { method: 'GET', path: () => '/workbench/marketplace', result: marketplaceOut },
  'agents.boxspec': { method: 'GET', id: agentId, path: (id) => `${at('/workbench/agents')(id)}/box-spec`, result: boxSpecOut },
  // Spec 0046: a POST, so admins only and from this site.
  'connectors.execute': { method: 'POST', id: (v) => slug(v, 'id'), path: (id) => `${at('/workbench/connectors')(id)}/execute`, body: (b) => checkExecute(b), result: executeOut },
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
    const body = spec.body ? spec.body(await readBody(req), spec.id ? key : null, env) : null
    return answer(await call(spec.path(key), body, callDeps(env, deps), spec.method, write ? { [ACTOR_HEADER]: changeActor(session) } : {}), spec)
  } catch (e) {
    return refusal(e)
  }
}

/** loop-engine's answer as the app passes it on: its refusal as the app's fixed sentence, a success rebuilt and checked. */
function answer(a: Answer, spec: OpSpec): Answer {
  if (a.body.ok !== true) {
    const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
    return { status: a.status, body: { error: WB_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}), ...knownCode(a.body) } }
  }
  const result = spec.result(a.body.result)
  if (!result) refuse(502, 'loop_api_bad_response')
  return { status: a.status, body: { ok: true, status: a.status, result } }
}

// --- the pages' first read (spec 0036) ----------------------------------------------------------------------------------

export type ReadOp = 'agents.list' | 'providers.list' | 'models.list' | 'usage' | 'connectors.list' | 'marketplace'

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
 *  sentence when it failed. `canWrite` is spec 0025's: loop control on (its token readable) and the person an admin.
 *  Spec 0042: `extras` adds the connectors and the marketplace, which only /connect reads. */
export async function loadWorkbench(cookie: () => string | undefined, deps: Deps = {}, extras: readonly ('connectors' | 'marketplace')[] = []): Promise<WorkbenchView> {
  const env = deps.env ?? process.env
  const view: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, notes: {} }
  if (!configured(env)) return view
  const c = cookie()
  const session = sessionFrom(c, env, deps.now)
  if (!session) return { ...view, state: 'signed_out' }
  const ops: ReadOp[] = ['agents.list', 'providers.list', 'models.list', 'usage', ...extras.map((e) => (e === 'connectors' ? 'connectors.list' : 'marketplace') as ReadOp)]
  const [agents, providers, models, usage, ...more] = await Promise.all(ops.map((op) => readWorkbench(op, c, deps)))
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
    ...Object.fromEntries(extras.map((e, i) => [e, e === 'connectors' ? pick<WbConnector[]>(more[i], 'connectors', 'connectors') : pick<WbMarketplace>(more[i], 'marketplace')])),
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
