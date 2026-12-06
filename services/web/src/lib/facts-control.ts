// The knowledge graph from the web app (spec 0041): /api/v1/workbench/ontology reads loop-engine's ontology, and
// /api/v1/workbench/facts reads its runtime facts and appends one. Each request is one call through loop-control.ts's
// `call`, under the workbench's rules (workbench-control.ts), in the same order:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. an assertion is from this site: the X-Central-Hub-Action: 1 header and a same-origin Origin and Sec-Fetch-Site;
// 3. a valid `hub_session`: any admitted group may read; an assertion needs a group in LOOP_ENGINE_ADMIN_GROUPS;
// 4. the query and body, checked here as loop-engine checks their shapes, else 400 naming the field, never its value;
// 5. one request; its answer kept to the contract's fields, each checked, else 502 `loop_api_bad_response`. An ontology
//    refusal (400) keeps loop-engine's `errors`, each {field, code, message}.
//
// The actor is the app's, never the page's: `web:` and the signed-in person's user name (workbench-control.ts's
// changeActor), sent in the body, so loop-engine keeps it on the fact for good. A body naming `actor` is refused.
import { SESSION_COOKIE } from './auth/guard'
import { RUN_ID, Refused, call, callDeps, configured, controlState, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Method, type Reason } from './loop-control'
import { BUNDLED_ONTOLOGY, CREDENTIAL_RE, ENTITY_KEY_RE, EVIDENCE_REF_MAX, EVIDENCE_TEXT_MAX, FACT_ID_RE, OBJECT_MAX, SHA256_RE, isOntology, projectionOut, type Ontology } from './ontology'
import { WB_REASONS, changeActor, chars, isObj, refusal, type WbReason } from './workbench-control'

type Json = Record<string, unknown>
const refuse = (status: number, reason: WbReason, detail?: string): never => { throw new Refused(status, reason as Reason, detail) }
const bad = (detail: string): never => refuse(400, 'bad_request', detail)
const CONTROL = /[\p{Cc}\p{Cs}]/u

export const FACTS_LIST_MAX = 1000
export const ASSERT_MAX_REQUEST = 32 * 1024
export const ASSERT_FIELDS = ['subject', 'predicate', 'object', 'trust_grade', 'evidence_kind', 'evidence_ref', 'evidence_sha256', 'evidence_text', 'supersedes_fact_id', 'source_run_id'] as const

function text(v: unknown, what: string, high: number): string {
  if (typeof v !== 'string' || chars(v) < 1 || chars(v) > high || !v.trim()) bad(`${what} is 1 to ${high} characters, not only spaces`)
  if (CONTROL.test(v as string)) bad(`${what} has a control character or a lone surrogate`)
  if (CREDENTIAL_RE.test(v as string)) bad(`${what} looks like it holds a credential; name where it is kept instead`)
  return v as string
}

/** An assertion's body, checked against the ontology's shapes (loop-engine checks the ontology's rules again). */
export function checkAssertion(body: Json, o: Ontology = BUNDLED_ONTOLOGY): Json {
  const unknown = Object.keys(body).filter((k) => !(ASSERT_FIELDS as readonly string[]).includes(k))
  if (unknown.length) bad(`the body takes only ${ASSERT_FIELDS.join(', ')}; the actor is the signed-in person`)
  const subject = text(body.subject, 'subject', 144)
  if (!ENTITY_KEY_RE.test(subject) || !o.entity_kinds.some((k) => subject.startsWith(`${k.kind}:`))) bad(`subject is an entity key <kind>:<slug>, the kind one of ${o.entity_kinds.map((k) => k.kind).join(', ')}`)
  if (typeof body.predicate !== 'string' || !o.predicates.some((p) => p.predicate === body.predicate)) bad(`predicate is one of ${o.predicates.map((p) => p.predicate).join(', ')}`)
  const out: Json = { subject, predicate: body.predicate, object: text(body.object, 'object', OBJECT_MAX) }
  const grades = o.trust_grades.map((g) => g.grade)
  if (typeof body.trust_grade !== 'string' || !grades.includes(body.trust_grade)) bad(`trust_grade is one of ${grades.join(', ')}`)
  const kinds = o.evidence_kinds.map((e) => e.kind)
  if (typeof body.evidence_kind !== 'string' || !kinds.includes(body.evidence_kind)) bad(`evidence_kind is one of ${kinds.join(', ')}`)
  Object.assign(out, { trust_grade: body.trust_grade, evidence_kind: body.evidence_kind, evidence_ref: text(body.evidence_ref, 'evidence_ref', EVIDENCE_REF_MAX) })
  const sha = body.evidence_sha256 ?? null, evidence = body.evidence_text ?? null
  if ((sha === null) === (evidence === null)) bad('give evidence_sha256 or evidence_text, one of them')
  if (sha !== null) { if (typeof sha !== 'string' || !SHA256_RE.test(sha)) bad('evidence_sha256 is 64 lower-case hex digits'); out.evidence_sha256 = sha }
  if (evidence !== null) {
    if (typeof evidence !== 'string' || chars(evidence) < 1 || chars(evidence) > EVIDENCE_TEXT_MAX || evidence.includes('\0')) bad(`evidence_text is 1 to ${EVIDENCE_TEXT_MAX} characters with no NUL`)
    out.evidence_text = evidence
  }
  for (const [k, re, rule] of [['supersedes_fact_id', FACT_ID_RE, 'rf- and 8 to 64 lower-case hex digits'], ['source_run_id', RUN_ID, '1 to 128 letters, digits, \'.\', \'_\' or \'-\'']] as const) {
    const v = body[k] ?? null
    if (v === null) continue
    if (typeof v !== 'string' || !re.test(v)) bad(`${k} is null or ${rule}`)
    out[k] = v
  }
  return out
}

const FILTERS = ['subject', 'predicate', 'trust_grade', 'include_superseded', 'limit'] as const
/** The runtime facts list's query: each filter at most once, each checked; the query loop-engine is sent. */
export function checkFactsQuery(search: URLSearchParams, o: Ontology = BUNDLED_ONTOLOGY): string {
  const seen = new Map<string, string>()
  for (const [k, v] of search) {
    if (!(FILTERS as readonly string[]).includes(k)) bad(`the query takes ${FILTERS.join(', ')}`)
    if (seen.has(k)) bad(`${k} is given more than once`)
    seen.set(k, v)
  }
  for (const [k, v] of seen) {
    if ((k === 'subject' || k === 'predicate') && (chars(v) < 1 || chars(v) > 256 || CONTROL.test(v))) bad(`${k} is 1 to 256 characters with no control character`)
    if (k === 'trust_grade' && !o.trust_grades.some((g) => g.grade === v)) bad(`trust_grade is one of ${o.trust_grades.map((g) => g.grade).join(', ')}`)
    if (k === 'include_superseded' && v !== 'true' && v !== 'false') bad('include_superseded is true or false')
    if (k === 'limit' && (!/^[0-9]{1,4}$/.test(v) || Number(v) < 1 || Number(v) > FACTS_LIST_MAX)) bad(`limit is a whole number from 1 to ${FACTS_LIST_MAX}`)
  }
  const q = new URLSearchParams([...seen]).toString()
  return q ? `?${q}` : ''
}

// --- the answers, checked -------------------------------------------------------------------------------------------------

const GRADES = BUNDLED_ONTOLOGY.trust_grades.map((g) => g.grade)
const strN = (v: unknown, max: number) => typeof v === 'string' && chars(v) <= max
const optStr = (v: unknown, max: number) => v === null || strN(v, max)
const RUNTIME_FIELDS = ['fact_id', 'subject', 'predicate', 'object', 'trust_grade', 'evidence_kind', 'evidence_ref', 'evidence_sha256', 'valid_from', 'valid_to', 'supersedes_fact_id', 'source_run_id', 'actor', 'recorded_at', 'superseded_at', 'superseded_by', 'active', 'source'] as const

export function runtimeFactOut(r: unknown): Json | null {
  if (!isObj(r)) return null
  const ok = typeof r.fact_id === 'string' && FACT_ID_RE.test(r.fact_id) && strN(r.subject, 144) && strN(r.predicate, 32) && strN(r.object, OBJECT_MAX)
    && GRADES.includes(r.trust_grade as string) && strN(r.evidence_kind, 32) && strN(r.evidence_ref, EVIDENCE_REF_MAX)
    && typeof r.evidence_sha256 === 'string' && SHA256_RE.test(r.evidence_sha256) && strN(r.valid_from, 40) && optStr(r.valid_to, 40)
    && optStr(r.supersedes_fact_id, 80) && optStr(r.source_run_id, 128) && strN(r.actor, 128) && strN(r.recorded_at, 40)
    && optStr(r.superseded_at, 40) && optStr(r.superseded_by, 80) && typeof r.active === 'boolean' && r.source === 'runtime'
  return ok ? Object.fromEntries(RUNTIME_FIELDS.map((k) => [k, r[k]])) : null
}

function listOut(r: unknown): Json | null {
  if (!isObj(r) || !Array.isArray(r.facts) || r.facts.length > FACTS_LIST_MAX) return null
  const facts = r.facts.map(runtimeFactOut)
  const n = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
  if (!facts.every(Boolean) || !n(r.total) || !n(r.limit) || typeof r.truncated !== 'boolean') return null
  return { facts, count: facts.length, total: r.total, limit: r.limit, truncated: r.truncated }
}
const assertOut = (r: unknown): Json | null => { const f = isObj(r) ? runtimeFactOut(r.fact) : null; return f ? { fact: f } : null }
// Spec 0045: the projection (and its top-level mirrors) kept only when each field checks out; dropped otherwise.
const ONTOLOGY_KEYS = ['format', 'version', 'entity_key', 'entity_kinds', 'predicates', 'trust_grades', 'evidence_kinds', 'dependency_predicates', 'rules'] as const
const ontologyOut = (r: unknown): Json | null => {
  if (!isOntology(r)) return null
  const o = r as unknown as Json
  const out: Json = Object.fromEntries(ONTOLOGY_KEYS.map((k) => [k, o[k]]))
  const projection = projectionOut(o.projection)
  if (projection) Object.assign(out, { projection, db_projected: projection.db_projected, db_sha256: projection.db_sha256, synced_at: projection.synced_at })
  return out
}

// --- the operations --------------------------------------------------------------------------------------------------------

export type FactsOp = 'facts.ontology' | 'facts.list' | 'facts.assert'
interface FactsSpec { method: Method; path: string; query?: (s: URLSearchParams) => string; body?: (b: Json) => Json; result: (r: unknown) => Json | null }
export const FACTS_OPS: Record<FactsOp, FactsSpec> = {
  'facts.ontology': { method: 'GET', path: '/workbench/ontology', result: ontologyOut },
  'facts.list': { method: 'GET', path: '/workbench/facts', query: (s) => checkFactsQuery(s), result: listOut },
  'facts.assert': { method: 'POST', path: '/workbench/facts', body: (b) => checkAssertion(b), result: assertOut },
}

async function readBody(req: Request): Promise<Json> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const raw = await req.text()
  if (raw.trim() === '') return {}
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > ASSERT_MAX_REQUEST) bad(`the body is at most ${ASSERT_MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

function answer(a: Answer, spec: FactsSpec): Answer {
  if (a.body.ok !== true) {
    const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
    // An ontology refusal says which field broke which rule, never a value; a conflict says the fact is already superseded.
    const errors = reason === 'bad_request' && Array.isArray(a.body.errors) ? { errors: a.body.errors } : {}
    const error = (reason === 'bad_request' || reason === 'conflict') && typeof a.body.error === 'string' ? a.body.error : WB_REASONS[reason]
    return { status: a.status, body: { error, reason, ...errors, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
  }
  const result = spec.result(a.body.result)
  if (!result) refuse(502, 'loop_api_bad_response')
  return { status: a.status, body: { ok: true, status: a.status, result } }
}

/** One knowledge graph request, in the fixed order; never throws for a refusal, and makes no call before step 5. */
export async function factsControl(req: Request, op: FactsOp, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const spec = FACTS_OPS[op]
  const write = spec.method !== 'GET'
  try {
    if (!configured(env)) refuse(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) refuse(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) refuse(401, 'sign_in_required')
    if (write && !isAdmin(session, env)) refuse(403, 'forbidden_admin_required')
    const search = new URL(req.url).searchParams
    const query = spec.query ? spec.query(search) : ([...search].length ? bad('this path takes no query') : '')
    const body = spec.body ? { ...spec.body(await readBody(req)), actor: changeActor(session) } : null
    return answer(await call(spec.path + query, body, callDeps(env, deps), spec.method), spec)
  } catch (e) {
    return refusal(e)
  }
}

export async function respondFacts(req: Request, op: FactsOp): Promise<Response> {
  const a = await factsControl(req, op)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

// --- the page's first read -------------------------------------------------------------------------------------------------

export interface FactsControlView {
  /** off: loop control is off; signed_out: no session; on: read as the signed-in person. */
  state: 'off' | 'signed_out' | 'on'
  /** Whether the person may assert a fact: loop control on (its token readable) and an admin. */
  canAssert: boolean
  /** The ontology shown: loop-engine's own when it answered, else the bundled copy. */
  ontology: Ontology
  ontologySource: 'live' | 'bundled'
  note: string | null
}

/** What /facts reads on the server for its ontology and its Assert button: off (no cookie read, no call), signed out
 *  (no call), else loop-engine's ontology, falling back to the bundled copy with the reason. */
export async function loadFactsControl(cookie: () => string | undefined, deps: Deps = {}): Promise<FactsControlView> {
  const env = deps.env ?? process.env
  const view: FactsControlView = { state: 'off', canAssert: false, ontology: BUNDLED_ONTOLOGY, ontologySource: 'bundled', note: null }
  if (!configured(env)) return view
  const c = cookie()
  const session = sessionFrom(c, env, deps.now)
  if (!session) return { ...view, state: 'signed_out' }
  const req = new Request('http://app.invalid/api/v1/workbench/ontology', { headers: c ? { cookie: `${SESSION_COOKIE}=${c}` } : {} })
  const a = await factsControl(req, 'facts.ontology', deps)
  const live = a.body.ok === true ? a.body.result as unknown as Ontology : null
  return {
    state: 'on', canAssert: controlState(env, deps.readFile) === 'on' && isAdmin(session, env),
    ontology: live ?? BUNDLED_ONTOLOGY, ontologySource: live ? 'live' : 'bundled',
    note: live ? null : typeof a.body.error === 'string' ? a.body.error : WB_REASONS.loop_api_error,
  }
}
