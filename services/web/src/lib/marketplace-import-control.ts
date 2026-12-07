// POST /api/v1/workbench/marketplace/import (spec 0059): inspect, then install, a plugin or skill from a registered skill
// source, through `loop-engine serve` (its POST /workbench/marketplace/import), which alone fetches. Admins only, from
// this site, as every workbench change: off (503, no call), same-origin (403), a session (401) of an admin (403), the
// body checked here (400 naming the field), one request, its answer rebuilt to the contract's fields (else 502). A
// refusal is the app's own sentence (IMPORT_CODES for loop-engine's code). Never cached.
import { SESSION_COOKIE } from './auth/guard'
import { Refused, call, callDeps, configured, cookieValue, isAdmin, sameOrigin, sessionFrom, type Answer, type Deps, type Reason } from './loop-control'
import { ACTOR_HEADER, LEFT_KEY, PLUGIN_ID, PLUGIN_KINDS, WB_REASONS, changeActor, isObj, pluginOut } from './workbench-control'
import { SOURCE_ID_RE } from './skill-sources'
import { IMPORT_CODES, MANIFEST_KINDS, type ImportItem, type ImportResult } from './marketplace-import'

type Json = Record<string, unknown>
const MAX_REQUEST = 4 * 1024
const ITEMS_MAX = 200
const CATEGORY = /^[a-z][a-z0-9-]{0,39}$/
const CAPABILITY = /^[a-z][a-z0-9_-]{0,39}$/

export const IMPORT_REASONS: Record<string, string> = {
  ...WB_REASONS,
  forbidden_admin_required: 'only an admin may import into the marketplace',
  not_found: 'no such skill source',
  conflict: 'that plugin or skill is installed already',
}

const bad = (detail: string): never => { throw new Refused(400, 'bad_request', detail) }

/** The body: {source_id, path?, item?, install?, sha256?}. */
export function checkImport(body: Json): Json {
  const allowed = ['source_id', 'path', 'item', 'install', 'sha256']
  if (Object.keys(body).some((k) => !allowed.includes(k))) bad(`an import takes only ${allowed.join(', ')}`)
  if (typeof body.source_id !== 'string' || !SOURCE_ID_RE.test(body.source_id)) bad('source_id is src- and 8 to 64 lower-case hex digits')
  const out: Json = { source_id: body.source_id }
  if ('path' in body) {
    const p = body.path
    if (typeof p !== 'string' || !p || p.length > 256 || !/^[A-Za-z0-9._/+-]+$/.test(p) || p.startsWith('/') || p.split('/').some((s) => s === '' || s === '.' || s === '..')) {
      bad('path is a relative path of at most 256 characters, with no empty, \'.\' or \'..\' segment')
    }
    out.path = p
  }
  if ('item' in body) {
    if (typeof body.item !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(body.item)) bad('item is 1 to 64 letters, digits, \'.\', \'_\' or \'-\'')
    out.item = body.item
  }
  if ('install' in body) {
    if (typeof body.install !== 'boolean') bad('install is true or false')
    out.install = body.install
  }
  if ('sha256' in body) {
    if (typeof body.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(body.sha256)) bad('sha256 is 64 lower-case hex digits')
    out.sha256 = body.sha256
  }
  return out
}

function itemOut(r: unknown): ImportItem | null {
  if (!isObj(r)) return null
  const ok = typeof r.id === 'string' && r.id.length <= 80 && PLUGIN_ID.test(r.id) && (PLUGIN_KINDS as readonly unknown[]).includes(r.kind)
    && typeof r.name === 'string' && [...r.name].length <= 120 && (r.version === null || (typeof r.version === 'string' && r.version.length <= 64))
    && typeof r.description === 'string' && [...r.description].length <= 500 && typeof r.category === 'string' && CATEGORY.test(r.category)
    && Array.isArray(r.capabilities) && r.capabilities.length <= 32 && r.capabilities.every((c) => typeof c === 'string' && CAPABILITY.test(c))
  if (!ok) return null
  return { id: r.id as string, kind: r.kind as ImportItem['kind'], name: r.name as string, version: r.version as string | null, description: r.description as string, category: r.category as string, capabilities: r.capabilities as string[] }
}

export function importOut(r: unknown): ImportResult | null {
  if (!isObj(r) || typeof r.source_id !== 'string' || !SOURCE_ID_RE.test(r.source_id)) return null
  const ok = (r.repo_url === null || (typeof r.repo_url === 'string' && r.repo_url.length <= 512 && r.repo_url.startsWith('https://')))
    && (r.ref === null || (typeof r.ref === 'string' && /^[A-Za-z0-9._/+-]{1,128}$/.test(r.ref)))
    && (r.path === null || (typeof r.path === 'string' && r.path.length <= 256))
    && typeof r.manifest_sha256 === 'string' && /^[0-9a-f]{64}$/.test(r.manifest_sha256)
    && (MANIFEST_KINDS as readonly unknown[]).includes(r.manifest_kind) && Array.isArray(r.items) && r.items.length <= ITEMS_MAX
  if (!ok) return null
  const items = (r.items as unknown[]).map(itemOut)
  if (!items.every(Boolean)) return null
  const installed = r.installed === null || r.installed === undefined ? null : pluginOut(r.installed)
  if (r.installed !== null && r.installed !== undefined && !installed) return null
  if (LEFT_KEY.test(JSON.stringify(items))) return null
  return {
    source_id: r.source_id, repo_url: r.repo_url as string | null, ref: r.ref as string | null, path: r.path as string | null,
    manifest_sha256: r.manifest_sha256 as string, manifest_kind: r.manifest_kind as ImportResult['manifest_kind'], items: items as ImportItem[], installed,
  }
}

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
  if (!(e instanceof Refused) || !(e.reason in IMPORT_REASONS)) return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  return { status: e.status, body: { error: e.detail ?? IMPORT_REASONS[e.reason], reason: e.reason } }
}

/** One import request, in the fixed order; never throws for a refusal, and makes no call before its last step. */
export async function importRequest(req: Request, deps: Deps = {}): Promise<Answer> {
  const env = deps.env ?? process.env
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (!sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason)
    if (new URL(req.url).search) bad('an import takes no query')
    const body = checkImport(await readBody(req))
    const a = await call('/workbench/marketplace/import', body, callDeps(env, deps), 'POST', { [ACTOR_HEADER]: changeActor(session) })
    if (a.body.ok !== true) {
      const reason = typeof a.body.reason === 'string' && a.body.reason in IMPORT_REASONS ? a.body.reason : 'loop_api_error'
      const code = typeof a.body.code === 'string' && Object.hasOwn(IMPORT_CODES, a.body.code) ? { code: a.body.code, error: IMPORT_CODES[a.body.code] } : {}
      return { status: a.status, body: { error: IMPORT_REASONS[reason], reason, ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}), ...code } }
    }
    const result = importOut(a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondImport(req: Request): Promise<Response> {
  const a = await importRequest(req)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}
