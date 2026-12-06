// /api/v1/workbench/skill-sources* (spec 0049): loop-engine's custom marketplace and skill source registry, listed,
// added, changed and deleted through `loop-engine serve` (its /workbench/skill-sources*, skill_sources.py). A source holds
// no secret, yet the registry is an admin's, reads too, as spec 0047's schedules are. In the fixed order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change (POST, PATCH, DELETE) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401) in a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 4. the source id and body checked here, else 400 naming the field and never its value;
// 5. one request; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// A refusal is the app's own sentence for loop-engine's status, never loop-engine's text. Every answer is no-store.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { ACTOR_HEADER, WB_REASONS, changeActor, isObj, looksLikeAKey } from './workbench-control'
import {
  SKILL_MARKDOWN_MAX, SKILL_SOURCE_KINDS, SOURCE_DESCRIPTION_MAX, SOURCE_ID_RE, SOURCE_NAME_MAX, SOURCE_REF_RE, SOURCE_URL_MAX,
  refProblem, repoUrlProblem, type SkillSource, type SkillSourceKind, type SkillSourceList, type SkillSourcesView,
} from './skill-sources'

type Json = Record<string, unknown>
export type SkillSourceOp = 'list' | 'create' | 'update' | 'delete'
const MAX_REQUEST = 96 * 1024 // a SKILL.md of up to 64 KiB, as JSON
const LIST_MAX = 200
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const CONTROL = /[\p{Cc}\p{Cs}]/u
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u
// A credential's shape anywhere in a text (a private key's armour too); `PRIVATE` is split so this file holds no header.
const LEFT_KEY = new RegExp(String.raw`\bsk-[A-Za-z0-9_-]{16,}|\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abprs]-[A-Za-z0-9-]{10,}|BEGIN (?:[A-Z0-9]+ )*${'PRIV'}ATE\s+KEY|\bbearer\s+[A-Za-z0-9._~+/-]{16,}`, 'i')
const FIELDS = ['name', 'kind', 'repo_url', 'ref', 'description', 'skill_markdown', 'enabled']
const CHANGEABLE = ['name', 'repo_url', 'ref', 'description', 'skill_markdown', 'enabled']

/** Every reason this route answers and its fixed sentence. */
export const SKILL_SOURCE_REASONS: Record<string, string> = {
  ...WB_REASONS,
  forbidden_admin_required: 'only an admin may read or change the skill sources',
  bad_request: 'the request is not allowed: a field is not one loop-engine takes, or its value is refused',
  not_found: 'no such skill source',
  loop_api_unavailable: 'loop-engine cannot keep skill sources now (no workbench store)',
}

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }
const time = (v: unknown) => typeof v === 'string' && TIME.test(v)
const text = (v: unknown, max: number): v is string => typeof v === 'string' && [...v].length <= max
/** One line with nothing in it shaped like a key. */
const plain = (s: string) => !CONTROL.test(s) && !looksLikeAKey(s) && !LEFT_KEY.test(s)
/** Lines allowed; no word shaped like a key and no credential anywhere. */
const prose = (s: string) => !CONTROL_BUT_LINES.test(s) && !LEFT_KEY.test(s) && !s.split(/\s+/).some((w) => w && looksLikeAKey(w))

export function checkSourceId(v: unknown): string {
  if (typeof v !== 'string' || !SOURCE_ID_RE.test(v)) bad('a skill source id is src- and 8 to 64 lower-case hex digits')
  return v as string
}

function name(v: unknown): string {
  if (typeof v !== 'string' || !v.trim() || [...v].length > SOURCE_NAME_MAX) bad(`name is 1 to ${SOURCE_NAME_MAX} characters, not only spaces`)
  if (!plain(v as string)) bad('name is one line, and nothing in it looks like a key')
  return v as string
}
function repoUrl(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string') return bad('repo_url is null or an https URL')
  const why = repoUrlProblem(v)
  if (why) bad(why.replace('The repository URL', 'repo_url'))
  if (!plain(v)) bad('repo_url holds no key: name where it is kept instead')
  return v
}
function ref(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !SOURCE_REF_RE.test(v) || refProblem(v)) bad('ref is null or a branch, tag or commit of at most 128 characters')
  // A 7- to 40-digit commit is a ref; any other long hex or token-shaped text is refused as a key.
  if (!/^[0-9a-f]{7,40}$/.test(v as string) && !plain(v as string)) bad('ref holds no key')
  return v as string
}
function description(v: unknown): string {
  if (typeof v !== 'string' || [...v].length > SOURCE_DESCRIPTION_MAX) bad(`description is text of at most ${SOURCE_DESCRIPTION_MAX} characters`)
  if (!prose(v as string)) bad('description holds no key or credential')
  return v as string
}
function markdown(v: unknown): string | null {
  if (v === null) return null
  if (typeof v !== 'string' || !v.trim() || [...v].length > SKILL_MARKDOWN_MAX) bad(`skill_markdown is null or 1 to ${SKILL_MARKDOWN_MAX} characters`)
  if (!prose(v as string)) bad('skill_markdown holds no key or credential: a skill names where one is kept, never it')
  return v as string
}
const flag = (v: unknown): boolean => (typeof v === 'boolean' ? v : bad('enabled is true or false'))

/** The shape a source must have once its fields are known: a git source names repo_url and no markdown; a custom skill
 *  names markdown and neither repo_url nor ref. */
function shape(kind: SkillSourceKind, s: { repo_url: string | null; ref: string | null; skill_markdown: string | null }) {
  if (kind === 'custom_skill') {
    if (s.skill_markdown === null) bad('a custom skill names skill_markdown')
    if (s.repo_url !== null || s.ref !== null) bad('a custom skill names no repo_url or ref')
  } else {
    if (s.repo_url === null) bad(`a ${kind} names repo_url`)
    if (s.skill_markdown !== null) bad(`a ${kind} names no skill_markdown`)
  }
}

/** POST's body: {name, kind, repo_url?, ref?, description?, skill_markdown?, enabled?}. */
export function checkCreate(body: Json): Json {
  if (Object.keys(body).some((k) => !FIELDS.includes(k))) bad(`a skill source takes only ${FIELDS.join(', ')}`)
  for (const k of ['name', 'kind']) if (!(k in body)) bad(`a new skill source names ${k}`)
  if (!(SKILL_SOURCE_KINDS as readonly unknown[]).includes(body.kind)) bad(`kind is one of ${SKILL_SOURCE_KINDS.join(', ')}`)
  const kind = body.kind as SkillSourceKind
  const out = {
    name: name(body.name), kind, repo_url: 'repo_url' in body ? repoUrl(body.repo_url) : null, ref: 'ref' in body ? ref(body.ref) : null,
    description: 'description' in body ? description(body.description) : '', skill_markdown: 'skill_markdown' in body ? markdown(body.skill_markdown) : null,
    enabled: 'enabled' in body ? flag(body.enabled) : true,
  }
  shape(kind, out)
  return out
}

/** PATCH's body: one or more of name, repo_url, ref, description, skill_markdown and enabled (a kind never changes). */
export function checkUpdate(body: Json): Json {
  const keys = Object.keys(body)
  if (!keys.length) bad(`name at least one of ${CHANGEABLE.join(', ')}`)
  if (keys.includes('kind')) bad('a skill source\'s kind is fixed: delete it and add another')
  if (keys.some((k) => !CHANGEABLE.includes(k))) bad(`a skill source's change takes only ${CHANGEABLE.join(', ')}`)
  const out: Json = {}
  if ('name' in body) out.name = name(body.name)
  if ('repo_url' in body) out.repo_url = repoUrl(body.repo_url)
  if ('ref' in body) out.ref = ref(body.ref)
  if ('description' in body) out.description = description(body.description)
  if ('skill_markdown' in body) out.skill_markdown = markdown(body.skill_markdown)
  if ('enabled' in body) out.enabled = flag(body.enabled)
  return out
}

// --- what comes back -------------------------------------------------------------------------------------------------------

export function sourceOut(r: unknown): SkillSource | null {
  if (!isObj(r)) return null
  const kind = r.kind as SkillSourceKind
  const ok = typeof r.source_id === 'string' && SOURCE_ID_RE.test(r.source_id) && text(r.name, SOURCE_NAME_MAX) && (SKILL_SOURCE_KINDS as readonly unknown[]).includes(r.kind)
    && (r.repo_url === null || (text(r.repo_url, SOURCE_URL_MAX) && !repoUrlProblem(r.repo_url as string)))
    && (r.ref === null || (typeof r.ref === 'string' && SOURCE_REF_RE.test(r.ref))) && text(r.description, SOURCE_DESCRIPTION_MAX)
    && (r.skill_markdown === null || text(r.skill_markdown, SKILL_MARKDOWN_MAX)) && typeof r.enabled === 'boolean'
    && text(r.created_by, 128) && time(r.created_at) && time(r.updated_at)
    && (kind === 'custom_skill' ? r.skill_markdown !== null && r.repo_url === null && r.ref === null : r.repo_url !== null && r.skill_markdown === null)
  if (!ok) return null
  // Text that still looks like a key is masked (loop-engine refuses one on the way in).
  const mask = (s: string) => s.replace(new RegExp(LEFT_KEY.source, 'gi'), '[redacted]')
  return {
    source_id: r.source_id as string, name: mask(r.name as string), kind, repo_url: r.repo_url as string | null, ref: r.ref as string | null,
    description: mask(r.description as string), skill_markdown: r.skill_markdown === null ? null : mask(r.skill_markdown as string),
    enabled: r.enabled as boolean, created_by: r.created_by as string, created_at: r.created_at as string, updated_at: r.updated_at as string,
  }
}

export function listOut(r: unknown): SkillSourceList | null {
  if (!isObj(r) || !Array.isArray(r.skill_sources) || r.skill_sources.length > LIST_MAX) return null
  const sources = r.skill_sources.map(sourceOut)
  if (!sources.every(Boolean)) return null
  return { skill_sources: sources as SkillSource[], count: sources.length }
}

function oneOut(r: unknown): Json | null {
  const source = isObj(r) ? sourceOut(r.skill_source) : null
  return source ? { skill_source: source } : null
}

function deletedOut(r: unknown): Json | null {
  return isObj(r) && r.deleted === true && typeof r.source_id === 'string' && SOURCE_ID_RE.test(r.source_id) ? { deleted: true, source_id: r.source_id } : null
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
  if (!(e instanceof Refused) || !(e.reason in SKILL_SOURCE_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? SKILL_SOURCE_REASONS[e.reason], reason: e.reason } }
}

/** loop-engine's refusal: the app's fixed sentence for its status, never loop-engine's text. */
function refused(a: Answer): Answer {
  const reason = typeof a.body.reason === 'string' && a.body.reason in SKILL_SOURCE_REASONS ? a.body.reason : 'loop_api_error'
  return { status: a.status, body: { error: SKILL_SOURCE_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
}

const METHODS: Record<SkillSourceOp, 'GET' | 'POST' | 'PATCH' | 'DELETE'> = { list: 'GET', create: 'POST', update: 'PATCH', delete: 'DELETE' }
const RESULTS: Record<SkillSourceOp, (r: unknown) => Json | SkillSourceList | null> = { list: listOut, create: oneOut, update: oneOut, delete: deletedOut }

/** One skill sources request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function skillSourceRequest(req: Request, op: SkillSourceOp, sourceId: string | null = null, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const method = METHODS[op]
  const write = method !== 'GET'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason)
    if (new URL(req.url).search) bad('the skill source paths take no query')
    const id = op === 'list' || op === 'create' ? null : checkSourceId(sourceId)
    const path = '/workbench/skill-sources' + (id ? `/${id}` : '')
    let body: Json | null = null
    if (op === 'create') body = checkCreate(await readBody(req))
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

export async function respondSkillSources(req: Request, op: SkillSourceOp, sourceId: string | null = null): Promise<Response> {
  const a = await skillSourceRequest(req, op, sourceId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** The panel's first read, by the route's rules: off (no cookie read, no call), a valid session, one GET for an admin. */
export async function loadSkillSources(cookie: () => string | undefined, canWrite: boolean, deps: Deps = {}): Promise<SkillSourcesView> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { state: 'off', list: null, note: null, canWrite: false }
  const c = cookie()
  if (!sessionFrom(c, env, deps.now)) return { state: 'signed_out', list: null, note: null, canWrite: false }
  if (!canWrite) return { state: 'admin_only', list: null, note: null, canWrite: false } // no call: the registry is an admin's
  try {
    const a = await call('/workbench/skill-sources', null, callDeps(env, deps), 'GET')
    if (a.body.ok !== true) return { state: 'error', list: null, note: refused(a).body.error as string, canWrite }
    const list = listOut(a.body.result)
    return list ? { state: 'on', list, note: null, canWrite } : { state: 'error', list: null, note: WB_REASONS.loop_api_bad_response, canWrite }
  } catch (e) {
    return { state: 'error', list: null, note: (refusal(e).body.error as string) ?? WB_REASONS.loop_api_error, canWrite }
  }
}
