// /api/v1/workbench/box-templates* (spec 0050): loop-engine's agent-box templates, listed, added, changed, deleted and
// previewed through `loop-engine serve` (its /workbench/box-templates*, box_templates.py). A template holds no secret,
// yet the templates are an admin's, reads too, as spec 0049's skill sources are. In the fixed order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change or a preview (POST, PATCH, DELETE) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401) in a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 4. the template id and body checked here, else 400 naming the field and never its value;
// 5. one request; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// A refusal is the app's own sentence for loop-engine's status, never loop-engine's text. Every answer is no-store.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { ACTOR_HEADER, LEFT_KEY, SLUG, WB_REASONS, changeActor, isObj, looksLikeAKey } from './workbench-control'
import {
  CONNECTORS_MAX, EGRESS_POLICIES, PINNED_IMAGE_RE, TEMPLATE_BOUNDS, TEMPLATE_DESCRIPTION_MAX, TEMPLATE_ID_RE, TEMPLATE_NAME_RE,
  boundProblem, commandProblem, egressProblem, hostProblem,
  type BoxTemplate, type BoxTemplateList, type BoxTemplatePreview, type BoxTemplatesRead, type EgressPolicy, type TemplateBound,
} from './box-templates'

type Json = Record<string, unknown>
export type BoxTemplateOp = 'list' | 'create' | 'update' | 'delete' | 'preview'
const MAX_REQUEST = 32 * 1024
const LIST_MAX = 200
const YAML_MAX = 64 * 1024
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const CONTROL = /[\p{Cc}\p{Cs}]/u
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u
const BOUNDS = Object.keys(TEMPLATE_BOUNDS) as TemplateBound[]
const FIELDS = ['name', 'description', 'base_image', 'command', ...BOUNDS, 'egress_policy', 'allowed_hosts', 'connector_ids']

/** Every reason this route answers and its fixed sentence. */
export const BOX_TEMPLATE_REASONS: Record<string, string> = {
  ...WB_REASONS,
  forbidden_admin_required: 'only an admin may read or change the box templates',
  bad_request: 'the request is not allowed: a field is not one loop-engine takes, or its value is refused',
  not_found: 'no such box template or agent',
  conflict: 'a box template of that name exists',
  loop_api_unavailable: 'loop-engine cannot keep box templates now (no workbench store)',
}

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const time = (v: unknown) => typeof v === 'string' && TIME.test(v)
const plain = (s: string) => !CONTROL.test(s) && !looksLikeAKey(s) && !LEFT_KEY.test(s)
const prose = (s: string) => !CONTROL_BUT_LINES.test(s) && !LEFT_KEY.test(s) && !s.split(/\s+/).some((w) => w && looksLikeAKey(w))
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string')

export function checkTemplateId(v: unknown): string {
  if (typeof v !== 'string' || !TEMPLATE_ID_RE.test(v)) bad('a box template id is bt- and 16 lower-case hex digits')
  return v as string
}

const checks: Record<string, (v: unknown) => unknown> = {
  name: (v) => (typeof v === 'string' && TEMPLATE_NAME_RE.test(v) && plain(v) ? v : bad('name is 1 to 80 letters, digits, spaces, . _ or -, and holds no key')),
  description: (v) => (typeof v === 'string' && [...v].length <= TEMPLATE_DESCRIPTION_MAX && prose(v) ? v : bad(`description is text of at most ${TEMPLATE_DESCRIPTION_MAX} characters, with no key`)),
  base_image: (v) => (typeof v === 'string' && PINNED_IMAGE_RE.test(v) ? v : bad('base_image is pinned by digest: <registry/name>@sha256:<64 hex digits>')),
  command: (v) => {
    const why = commandProblem(v)
    if (why) bad(why.replace('The command', 'command'))
    if (!(v as string[]).every(plain)) bad('command holds no key')
    return v
  },
  egress_policy: (v) => ((EGRESS_POLICIES as readonly unknown[]).includes(v) ? v : bad(`egress_policy is one of ${EGRESS_POLICIES.join(', ')}`)),
  allowed_hosts: (v) => {
    if (!strings(v)) return bad('allowed_hosts is a list of host names')
    for (const h of v) { const why = hostProblem(h); if (why) bad(why) }
    return v
  },
  connector_ids: (v) => (strings(v) && v.length <= CONNECTORS_MAX && v.every((c) => SLUG.test(c)) && new Set(v).size === v.length ? v : bad(`connector_ids is a list of at most ${CONNECTORS_MAX} connector ids, each once`)),
}
for (const k of BOUNDS) checks[k] = (v) => { const why = boundProblem(k, v); return why ? bad(why) : v }

/** POST's body (and a preview's, which may also name agent_id): name and base_image, the rest optional. */
export function checkCreate(body: Json, preview = false): Json {
  const allowed = preview ? [...FIELDS, 'agent_id'] : FIELDS
  if (Object.keys(body).some((k) => !allowed.includes(k))) bad(`a box template takes only ${allowed.join(', ')}`)
  for (const k of ['name', 'base_image']) if (!(k in body)) bad(`a box template names ${k}`)
  const out: Json = {}
  for (const k of FIELDS) if (k in body) out[k] = checks[k](body[k])
  if (preview && 'agent_id' in body && body.agent_id !== null) out.agent_id = typeof body.agent_id === 'string' && SLUG.test(body.agent_id) ? body.agent_id : bad('agent_id is a workbench slug')
  const why = egressProblem((out.egress_policy ?? 'loop_engine_only') as EgressPolicy, (out.allowed_hosts ?? []) as string[])
  if (why) bad(why)
  return out
}

/** PATCH's body: one or more fields; the egress policy and its hosts are checked together by loop-engine. */
export function checkUpdate(body: Json): Json {
  const keys = Object.keys(body)
  if (!keys.length) bad(`name at least one of ${FIELDS.join(', ')}`)
  if (keys.some((k) => !FIELDS.includes(k))) bad(`a box template's change takes only ${FIELDS.join(', ')}`)
  const out: Json = {}
  for (const k of keys) out[k] = checks[k](body[k])
  return out
}

// --- what comes back -------------------------------------------------------------------------------------------------------

export function templateOut(r: unknown): BoxTemplate | null {
  if (!isObj(r)) return null
  const ok = typeof r.template_id === 'string' && TEMPLATE_ID_RE.test(r.template_id) && typeof r.name === 'string' && TEMPLATE_NAME_RE.test(r.name)
    && typeof r.description === 'string' && [...r.description].length <= TEMPLATE_DESCRIPTION_MAX
    && typeof r.base_image === 'string' && PINNED_IMAGE_RE.test(r.base_image) && commandProblem(r.command) === null
    && BOUNDS.every((k) => boundProblem(k, r[k]) === null) && (EGRESS_POLICIES as readonly unknown[]).includes(r.egress_policy)
    && strings(r.allowed_hosts) && r.allowed_hosts.every((h) => hostProblem(h) === null)
    && egressProblem(r.egress_policy as EgressPolicy, r.allowed_hosts) === null
    && strings(r.connector_ids) && r.connector_ids.every((c) => SLUG.test(c))
    && typeof r.created_by === 'string' && r.created_by.length <= 128 && time(r.created_at) && time(r.updated_at)
  if (!ok) return null
  const mask = (s: string) => s.replace(new RegExp(LEFT_KEY.source, 'gi'), '[redacted]')
  return {
    template_id: r.template_id as string, name: r.name as string, description: mask(r.description as string), base_image: r.base_image as string,
    command: [...(r.command as string[])], cpu_millicores: r.cpu_millicores as number, memory_mb: r.memory_mb as number,
    ephemeral_mb: r.ephemeral_mb as number, timeout_seconds: r.timeout_seconds as number, egress_policy: r.egress_policy as EgressPolicy,
    allowed_hosts: [...(r.allowed_hosts as string[])], connector_ids: [...(r.connector_ids as string[])],
    created_by: r.created_by as string, created_at: r.created_at as string, updated_at: r.updated_at as string,
  }
}

export function listOut(r: unknown): BoxTemplateList | null {
  if (!isObj(r) || !Array.isArray(r.box_templates) || r.box_templates.length > LIST_MAX) return null
  const templates = r.box_templates.map(templateOut)
  if (!templates.every(Boolean)) return null
  return { box_templates: templates as BoxTemplate[], count: templates.length }
}

function oneOut(r: unknown): Json | null {
  const t = isObj(r) ? templateOut(r.box_template) : null
  return t ? { box_template: t } : null
}

function deletedOut(r: unknown): Json | null {
  return isObj(r) && r.deleted === true && typeof r.template_id === 'string' && TEMPLATE_ID_RE.test(r.template_id) ? { deleted: true, template_id: r.template_id } : null
}

export function previewOut(r: unknown): BoxTemplatePreview | null {
  if (!isObj(r)) return null
  const list = Array.isArray(r.checklist) ? r.checklist : null
  const ok = typeof r.agent_id === 'string' && SLUG.test(r.agent_id) && typeof r.image === 'string' && PINNED_IMAGE_RE.test(r.image)
    && typeof r.image_pinned === 'boolean' && commandProblem(r.command) === null && (EGRESS_POLICIES as readonly unknown[]).includes(r.egress_policy)
    && typeof r.loop_namespace === 'string' && SLUG.test(r.loop_namespace) && typeof r.manifest_yaml === 'string' && r.manifest_yaml.length <= YAML_MAX
    && !LEFT_KEY.test(r.manifest_yaml) && list !== null && list.length <= 32
    && list.every((c) => isObj(c) && typeof c.id === 'string' && /^[a-z_]{1,64}$/.test(c.id) && typeof c.label === 'string' && c.label.length <= 120 && typeof c.ok === 'boolean')
    && Number.isInteger(r.checks_passed) && Number.isInteger(r.checks_total)
  if (!ok) return null
  return {
    agent_id: r.agent_id as string, image: r.image as string, image_pinned: r.image_pinned as boolean, command: [...(r.command as string[])],
    egress_policy: r.egress_policy as EgressPolicy, loop_namespace: r.loop_namespace as string, manifest_yaml: r.manifest_yaml as string,
    checklist: (list as Json[]).map((c) => ({ id: c.id as string, label: c.label as string, ok: c.ok as boolean })),
    checks_passed: r.checks_passed as number, checks_total: r.checks_total as number,
  }
}

// --- the operations -------------------------------------------------------------------------------------------------------

async function readBody(req: Request): Promise<Json> {
  const raw = await req.text()
  if (raw.trim() === '') return {}
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > MAX_REQUEST) bad(`the body is at most ${MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

function refusal(e: unknown): Answer {
  if (!(e instanceof Refused) || !(e.reason in BOX_TEMPLATE_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? BOX_TEMPLATE_REASONS[e.reason], reason: e.reason } }
}

/** loop-engine's refusal: the app's fixed sentence for its status, never loop-engine's text. */
function refused(a: Answer): Answer {
  const reason = typeof a.body.reason === 'string' && a.body.reason in BOX_TEMPLATE_REASONS ? a.body.reason : 'loop_api_error'
  return { status: a.status, body: { error: BOX_TEMPLATE_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
}

const METHODS: Record<BoxTemplateOp, 'GET' | 'POST' | 'PATCH' | 'DELETE'> = { list: 'GET', create: 'POST', update: 'PATCH', delete: 'DELETE', preview: 'POST' }
const RESULTS: Record<BoxTemplateOp, (r: unknown) => unknown> = { list: listOut, create: oneOut, update: oneOut, delete: deletedOut, preview: previewOut }

/** One box templates request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function boxTemplateRequest(req: Request, op: BoxTemplateOp, templateId: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const method = METHODS[op]
  const write = method !== 'GET'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason)
    if (new URL(req.url).search) bad('the box template paths take no query')
    const id = op === 'update' || op === 'delete' ? checkTemplateId(templateId) : null
    const path = '/workbench/box-templates' + (op === 'preview' ? '/preview' : id ? `/${id}` : '')
    let body: Json | null = null
    if (op === 'create' || op === 'preview') body = checkCreate(await readBody(req), op === 'preview')
    if (op === 'update') body = checkUpdate(await readBody(req))
    if (op === 'delete' && Object.keys(await readBody(req)).length) bad('a delete takes no body')
    const a = await call(path, body, callDeps(env, deps), method, write ? { [ACTOR_HEADER]: changeActor(session) } : {})
    if (a.body.ok !== true) return refused(a)
    const result = RESULTS[op](a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondBoxTemplates(req: Request, op: BoxTemplateOp, templateId: string | null = null): Promise<Response> {
  const a = await boxTemplateRequest(req, op, templateId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** /agents' first read, by the route's rules: off or signed out (no call, no templates), a viewer (no call: the templates
 *  are an admin's), or one GET for an admin. Never throws. */
export async function listBoxTemplates(cookie: () => string | undefined = () => undefined, canWrite = false, deps: Deps = {}): Promise<BoxTemplatesRead> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { templates: [], error: BOX_TEMPLATE_REASONS.loop_control_not_configured ?? 'loop control is off' }
  if (!sessionFrom(cookie(), env, deps.now)) return { templates: [], error: BOX_TEMPLATE_REASONS.sign_in_required ?? 'sign in first' }
  if (!canWrite) return { templates: [], error: BOX_TEMPLATE_REASONS.forbidden_admin_required }
  try {
    const a = await call('/workbench/box-templates', null, callDeps(env, deps), 'GET')
    if (a.body.ok !== true) return { templates: [], error: refused(a).body.error as string }
    const list = listOut(a.body.result)
    return list ? { templates: list.box_templates } : { templates: [], error: WB_REASONS.loop_api_bad_response }
  } catch (e) {
    return { templates: [], error: (refusal(e).body.error as string) ?? WB_REASONS.loop_api_error }
  }
}
