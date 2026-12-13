// /api/v1/workbench/secrets* (spec 0045): the write-only secret vault behind /connect's API Key / Token field. A key is
// typed once, sent here, passed to `loop-engine serve`'s POST /workbench/secrets (loop-engine's secret_vault.py, which
// keeps it in OpenBao, one Kubernetes Secret or a 0600 file) and never comes back: the answer is only where it is kept,
// `vault:<namespace>/<slug>`, `stored: true` and at most its last four characters. A provider or connector row then
// names that reference, as it names an openbao: or env: one, so PostgreSQL never holds a key. The order is the harness
// reads' (harness-workers.ts): admins only, even to read the vault's status.
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a change (POST, DELETE) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin, else 403;
// 3. a valid session (401) of a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
// 4. the namespace, slug and value checked here, else 400 naming the field and never the value;
// 5. one request; its answer rebuilt to the contract's fields, each checked, else 502 `loop_api_bad_response`.
//
// A refusal is always the app's fixed sentence or one naming a field: never loop-engine's text, which is not trusted to
// leave the value out. No request body is logged, and every answer is `Cache-Control: no-store`.
//
// Spec 0084: POST /api/v1/workbench/secrets/<namespace>/<slug>/reveal (revealSecret) is the one path that answers a
// value, and only to a person: the same steps, with step 2 also needing an Origin header (a request with none is
// refused, where a change allows it) and X-Central-Hub-Reveal: human. loop-engine then gets X-Central-Hub-Reveal: human
// and the admin's X-Central-Hub-Actor, and records the reveal on its change trail. hub-mcp has no tool that reaches
// either route, so no agent can reveal a value.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, redact, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { ACTOR_HEADER, SLUG, WB_REASONS, changeActor, isObj, refusal, type WbReason } from './workbench-control'
import { REVEAL_HEADER, SECRETS_STATUS_API, SECRET_MAX_BYTES, VAULT_BACKENDS, VAULT_NAMESPACES, VAULT_REF, hintFor, vaultRef, type VaultBackend, type VaultDeleted, type VaultNamespace, type VaultRevealed, type VaultStatus, type VaultStored, type VaultView } from './vault'

type Json = Record<string, unknown>
const REFS_MAX = 2000
const MAX_REQUEST = 64 * 1024
// Any control character (NUL, a newline, a tab, DEL, C1) or a lone surrogate: a key is one line of text.
const CONTROL = /[\p{Cc}\p{Cs}]/u
// What a value is trimmed of at both ends, as in secret_vault.py: ASCII spaces and tabs only.
const TRIM = /^[ \t]+|[ \t]+$/g

export * from './vault'

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }

export function checkNamespace(v: unknown): VaultNamespace {
  if (!(VAULT_NAMESPACES as readonly unknown[]).includes(v)) bad(`namespace is one of ${VAULT_NAMESPACES.join(', ')}`)
  return v as VaultNamespace
}
export function checkVaultSlug(v: unknown): string {
  if (typeof v !== 'string' || !SLUG.test(v)) bad('slug is 1 to 64 lower-case letters, digits, \'_\' or \'-\', starting with a letter or digit')
  return v as string
}
/** A secret's value, trimmed of ASCII spaces and tabs at both ends (loop-engine's secret_vault.py TRIM, so the hint
 *  both sides take is the same): 1 to SECRET_MAX_BYTES bytes of UTF-8 with no NUL, newline or other control character.
 *  The sentence never repeats it. */
export function checkSecretValue(v: unknown): string {
  if (typeof v !== 'string') bad('value is a non-empty string')
  const s = (v as string).replace(TRIM, '')
  if (!s) bad('value is a non-empty string')
  if (Buffer.byteLength(s, 'utf8') > SECRET_MAX_BYTES) bad(`value is at most ${SECRET_MAX_BYTES} bytes`)
  if (CONTROL.test(s)) bad('value is one line with no NUL, newline or other control character')
  return s
}

/** POST /api/v1/workbench/secrets's body: exactly namespace, slug and value, each checked. */
export function checkSecretWrite(body: Json): { namespace: VaultNamespace; slug: string; value: string } {
  const unknown = Object.keys(body).filter((k) => !['namespace', 'slug', 'value'].includes(k))
  if (unknown.length) bad(`unknown field: ${unknown.slice(0, 5).map((k) => k.slice(0, 64).replace(/[^\x20-\x7e]/g, '?')).join(', ')}`)
  return { namespace: checkNamespace(body.namespace), slug: checkVaultSlug(body.slug), value: checkSecretValue(body.value) }
}

// --- what comes back, kept to the contract's fields -------------------------------------------------------------------------

export function statusOut(r: unknown): VaultStatus | null {
  if (!isObj(r) || !(VAULT_BACKENDS as readonly unknown[]).includes(r.backend) || typeof r.writable !== 'boolean') return null
  if (!Array.isArray(r.refs) || r.refs.length > REFS_MAX || !r.refs.every((x) => typeof x === 'string' && VAULT_REF.test(x))) return null
  // A disabled vault is never writable, whatever it says.
  return { backend: r.backend as VaultBackend, writable: r.backend !== 'disabled' && r.writable, refs: [...new Set(r.refs as string[])].sort() }
}

/** A write's answer: the reference it was asked for, stored, and a hint of at most 4 characters, never more of the
 *  value (with the value at hand, the hint must be what hintFor gives, so nothing longer can slip through). */
export function storedOut(r: unknown, want: string, value?: string): VaultStored | null {
  if (!isObj(r) || r.secret_ref !== want || r.stored !== true) return null
  const hint = r.hint
  if (!(hint === null || (typeof hint === 'string' && [...hint].length >= 1 && [...hint].length <= 4 && !CONTROL.test(hint)))) return null
  if (value !== undefined && hint !== hintFor(value)) return null
  return { secret_ref: want, stored: true, hint: hint as string | null }
}

export function deletedOut(r: unknown, want: string): VaultDeleted | null {
  return isObj(r) && r.secret_ref === want && r.deleted === true ? { secret_ref: want, deleted: true } : null
}

// An ISO 8601 UTC time as loop-engine writes it (seconds, an optional fraction, Z or +00:00).
const REVEALED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|\+00:00)$/

/** Spec 0084: a reveal's answer, kept to the contract's four fields: the reference asked for, found, a value that is
 *  one a write would take, the hint hintFor gives for it, and when. Anything else is null (502). */
export function revealedOut(r: unknown, want: string): VaultRevealed | null {
  if (!isObj(r) || r.secret_ref !== want || r.found !== true || typeof r.value !== 'string') return null
  const value = r.value
  if (!value || value !== value.replace(TRIM, '') || Buffer.byteLength(value, 'utf8') > SECRET_MAX_BYTES || CONTROL.test(value)) return null
  if (r.hint !== hintFor(value)) return null
  if (typeof r.revealed_at !== 'string' || !REVEALED_AT.test(r.revealed_at)) return null
  return { secret_ref: want, value, hint: r.hint as string | null, revealed_at: r.revealed_at }
}


// --- the operations ---------------------------------------------------------------------------------------------------------

export type VaultOp = 'status' | 'store' | 'delete'

async function readBody(req: Request): Promise<Json> {
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') bad('the body must be application/json')
  const raw = await req.text()
  if (Buffer.byteLength(raw) > MAX_REQUEST) bad(`the body is at most ${MAX_REQUEST} bytes`)
  let body: unknown
  try { body = JSON.parse(raw) } catch { return bad('the body is not JSON') }
  if (!isObj(body)) bad('the body must be a JSON object')
  return body as Json
}

/** loop-engine's refusal as the app's fixed sentence only: its own text is never passed on. */
function refused(a: Answer): Answer {
  const reason = (typeof a.body.reason === 'string' && a.body.reason in WB_REASONS ? a.body.reason : 'loop_api_error') as WbReason
  const error = reason === 'loop_api_unavailable' ? 'the secret vault is off or unavailable in loop-engine' : WB_REASONS[reason]
  return { status: a.status, body: { error, reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}) } }
}

/** One vault request, in the fixed order; never throws for a refusal, and makes no call before step 5. `params` is the
 *  DELETE path's namespace and slug. */
export async function vaultRequest(req: Request, op: VaultOp, params: { namespace?: string; slug?: string } = {}, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  const write = op !== 'status'
  let value: string | undefined
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason, 'only an admin may use the secret vault')
    if (new URL(req.url).search) bad('the secret paths take no query')
    const deps2 = callDeps(env, deps)
    const actor = { [ACTOR_HEADER]: changeActor(session) }
    if (op === 'status') {
      const a = await call('/workbench/secrets/status', null, deps2, 'GET')
      if (a.body.ok !== true) return refused(a)
      const status = statusOut(a.body.result)
      if (!status) throw new Refused(502, 'loop_api_bad_response')
      return { status: 200, body: { ok: true, status: 200, result: status } }
    }
    if (op === 'delete') {
      const namespace = checkNamespace(params.namespace)
      const slug = checkVaultSlug(params.slug)
      const a = await call(`/workbench/secrets/${namespace}/${slug}`, null, deps2, 'DELETE', actor)
      if (a.body.ok !== true) return refused(a)
      const result = deletedOut(a.body.result, vaultRef(namespace, slug))
      if (!result) throw new Refused(502, 'loop_api_bad_response')
      return { status: 200, body: { ok: true, status: 200, result } }
    }
    const w = checkSecretWrite(await readBody(req))
    value = w.value
    const a = await call('/workbench/secrets', { namespace: w.namespace, slug: w.slug, value: w.value }, deps2, 'POST', actor)
    if (a.body.ok !== true) return refused(a)
    const result = storedOut(a.body.result, vaultRef(w.namespace, w.slug), w.value)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: 201, body: { ok: true, status: 201, result } }
  } catch (e) {
    const a = refusal(e)
    // Belt and braces: whatever went wrong, the value is never in what is answered.
    return value ? { status: a.status, body: redact(a.body, [value]) as Json } : a
  }
}

/** Spec 0084: one human-only reveal, in the fixed order, making no call before every check has passed:
 *  1. off: LOOP_ENGINE_API_URL unset is 503;
 *  2. from this site's own page: a same-origin Origin (required here), X-Central-Hub-Action: 1 and
 *     X-Central-Hub-Reveal: human, else 403;
 *  3. a valid session (401) of a group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403;
 *  4. no query, and the namespace and slug checked, else 400;
 *  5. one POST to loop-engine with X-Central-Hub-Reveal: human and the admin's X-Central-Hub-Actor; its answer kept to
 *     revealedOut's fields, else 502. Nothing here logs; a refusal never carries the value. */
export async function revealSecret(req: Request, namespace: unknown, slug: unknown, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  let value: string | undefined
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (req.headers.get('origin') === null || !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    if (req.headers.get(REVEAL_HEADER) !== 'human') throw new Refused(403, 'human_reveal_required' as Reason)
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason, 'only an admin may reveal a secret')
    if (new URL(req.url).search) bad('the secret paths take no query')
    const ns = checkNamespace(namespace)
    const s = checkVaultSlug(slug)
    const revealToken = (env.LOOP_ENGINE_VAULT_REVEAL_TOKEN ?? '').trim()
    const headers: Record<string, string> = {
      [ACTOR_HEADER]: changeActor(session),
      [REVEAL_HEADER]: 'human',
      ...(revealToken ? { 'x-central-hub-reveal-token': revealToken } : {}),
    }
    const a = await call(`/workbench/secrets/${ns}/${s}/reveal`, null, callDeps(env, deps), 'POST', headers)
    if (a.body.ok !== true) {
      if (a.status === 404) return { status: 404, body: { error: 'nothing is stored under that reference', reason: 'not_found', status: 404 } }
      return refused(a)
    }
    // Kept only so a refusal below can be scrubbed of it.
    if (isObj(a.body.result) && typeof a.body.result.value === 'string') value = a.body.result.value
    const result = revealedOut(a.body.result, vaultRef(ns, s))
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: 200, body: { ok: true, status: 200, result } }
  } catch (e) {
    const a = refusal(e)
    return value ? { status: a.status, body: redact(a.body, [value]) as Json } : a
  }
}

export async function respondReveal(req: Request, namespace: string, slug: string): Promise<Response> {
  const a = await revealSecret(req, namespace, slug)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

export async function respondVault(req: Request, op: VaultOp, params: { namespace?: string; slug?: string } = {}): Promise<Response> {
  const a = await vaultRequest(req, op, params)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

// --- /connect's first read --------------------------------------------------------------------------------------------------

/** What /connect knows of the vault on first paint: with LOOP_ENGINE_API_URL unset no cookie is read; a signed-out
 *  person or a viewer gets no call. */
export async function loadVault(cookie: () => string | undefined, deps: Deps = {}): Promise<VaultView> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { state: 'off', status: null, note: null }
  const c = cookie()
  const session = sessionFrom(c, env, deps.now)
  if (!session) return { state: 'signed_out', status: null, note: null }
  if (!isAdmin(session, env)) return { state: 'viewer', status: null, note: null }
  const req = new Request(`http://app.invalid${SECRETS_STATUS_API}`, { headers: c ? { cookie: `${SESSION_COOKIE}=${c}` } : {} })
  const a = await vaultRequest(req, 'status', {}, deps)
  if (a.body.ok === true) return { state: 'on', status: a.body.result as unknown as VaultStatus, note: null }
  return { state: 'on', status: null, note: typeof a.body.error === 'string' ? a.body.error : WB_REASONS.loop_api_error }
}
