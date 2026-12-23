// /api/v1/workbench/signals* — strict Next.js workbench proxy to `loop-engine serve` (/workbench/signals*).
// Follows the exact security and validation order of approvals-control.ts and workbench-control.ts:
//
// 1. off: with LOOP_ENGINE_API_URL unset every path answers 503 `loop_control_not_configured` and makes no call;
// 2. a mutation (POST, PATCH, DELETE) is from this site: X-Central-Hub-Action: 1 and a same-origin Origin / Sec-Fetch-Site, else 403;
// 3. a valid session (401) in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins), else 403 (reads and mutations alike);
// 4. signalId, sourceId, query and JSON body strictly validated here, else 400 naming the field and never its value;
// 5. one request to loop-engine; its answer rebuilt to the contract's fields and checked for credentials, else 502.
//
// Every answer carries Cache-Control: no-store.
import { isIP } from 'node:net'
import { SESSION_COOKIE } from './auth/guard'
import {
  Refused,
  TIMEOUT_MS,
  call,
  callDeps,
  configured,
  controlState,
  cookieValue,
  isAdmin,
  sameOrigin,
  sessionFrom,
  type Answer,
  type Deps,
  type Method,
  type Reason,
} from './loop-control'
import { ACTOR_HEADER, LEFT_KEY, WB_REASONS, changeActor, chars, isObj, looksLikeAKey } from './workbench-control'
import {
  AUTHORS_MAX,
  AUTHOR_MAX,
  CATEGORY_RE,
  DEPENDS_ON_MAX,
  DONE_GATE_MAX,
  ENTITIES_MAX,
  ENTITY_LABEL_MAX,
  ENTITY_TEXT_MAX,
  ETAG_MAX,
  PUBLISHED_MAX,
  QUERY_FILTER_MAX,
  SIGNALS_FETCH_MAX,
  SIGNALS_LIST_MAX,
  SIGNALS_SOURCES_MAX,
  SIGNAL_ID_RE,
  SIGNAL_SOURCE_KINDS,
  SIGNAL_STATUSES,
  SIGNAL_STATUS_INPUTS,
  SOURCE_ID_RE,
  SOURCE_NAME_MAX,
  SUMMARY_MAX,
  TITLE_MAX,
  TOPICS_MAX,
  TOPIC_MAX,
  URL_MAX,
  normalizeSignalStatus,
  safeSignalHref,
  type SignalEntity,
  type SignalIngestResult,
  type SignalItem,
  type SignalSource,
  type SignalSourceCountRow,
  type SignalSourceKind,
  type SignalSourceSummary,
  type SignalSourcesListResult,
  type SignalStatus,
  type SignalTriageResult,
  type SignalsListResult,
  type SignalsView,
} from './signals'

export * from './signals'

type Json = Record<string, unknown>

export type SignalsOp =
  | 'signals.list'
  | 'signals.get'
  | 'signals.triage'
  | 'sources.list'
  | 'sources.create'
  | 'sources.update'
  | 'sources.delete'
  | 'signals.ingest'

const MAX_SIGNAL_BODY = 16 * 1024
const MAX_INGEST_BODY = 256 * 1024
const INGEST_TIMEOUT_MS = 30_000
const RESPONSE_BLOB_MAX = 512 * 1024
const TIME_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?(Z|[+-]\d\d:\d\d)$/
const CONTROL_CHARS = /[\p{Cc}\p{Cs}]/u
const CONTROL_BUT_LINES = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\p{Cs}]/u
const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa'] as const
const ALLOWED_QUERY_KEYS = new Set(['category', 'status', 'q', 'source_id', 'limit'])

export const SIGNALS_REASONS: Record<string, string> = {
  ...WB_REASONS,
  forbidden_admin_required: 'only an admin may read or manage the signals radar',
  not_found: 'no such signal or signal source',
  conflict: 'the signal source id is already taken or the source is disabled',
  invalid_graph: 'the feed payload could not be parsed',
  loop_api_unavailable: 'loop-engine signals radar is unavailable (no signal store configured)',
}

export const SIGNALS_CODES: Readonly<Record<string, string>> = {
  ssrf_blocked: 'the feed host resolves to a non-public address and was blocked',
  url_refused: 'the feed URL is not a valid public https feed URL',
  response_too_large: 'the upstream feed response exceeded the 2 MiB size ceiling',
  payload_too_large: 'the feed payload exceeded the 2 MiB size ceiling',
  malformed_feed: 'the upstream feed XML or JSON could not be parsed safely',
  fetch_failed: 'loop-engine could not fetch the upstream signal feed',
}

const bad = (detail: string): never => {
  throw new Refused(400, 'bad_request', detail)
}

const isIsoTime = (v: unknown): v is string => typeof v === 'string' && TIME_RE.test(v)
const isTimeOrNull = (v: unknown): v is string | null => v === null || isIsoTime(v)
const isSafeCount = (v: unknown, max = 1_000_000): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max
const isCleanText = (v: unknown, max: number, multiline = false): v is string =>
  typeof v === 'string' && chars(v) <= max && !(multiline ? CONTROL_BUT_LINES : CONTROL_CHARS).test(v)

function knownKeys(body: Json, allowed: readonly string[]) {
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k))
  if (unknown.length > 0) {
    const names = unknown
      .slice(0, 5)
      .map((k) => k.slice(0, 64).replace(/[^\x20-\x7e]/g, '?'))
      .join(', ')
    bad(`unknown field: ${names}`)
  }
}

export function checkSignalId(v: unknown): string {
  if (typeof v !== 'string' || !SIGNAL_ID_RE.test(v)) {
    return bad("signal_id is 2 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit")
  }
  return v
}

export function checkSourceId(v: unknown, field = 'source_id'): string {
  if (typeof v !== 'string' || !SOURCE_ID_RE.test(v)) {
    return bad(`${field} is 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit`)
  }
  return v
}

export function checkSignalCategory(v: unknown, field = 'category'): string {
  if (typeof v !== 'string' || !CATEGORY_RE.test(v)) {
    return bad(`${field} is 1 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit`)
  }
  return v
}

export function checkSignalStatusInput(v: unknown, field = 'status'): SignalStatus {
  if (typeof v !== 'string') return bad(`${field} is one of ${SIGNAL_STATUS_INPUTS.join(', ')}`)
  const normalized = normalizeSignalStatus(v)
  if (!normalized) return bad(`${field} is one of ${SIGNAL_STATUS_INPUTS.join(', ')}`)
  return normalized
}

export function checkSourceKind(v: unknown): SignalSourceKind {
  if (typeof v !== 'string' || !(SIGNAL_SOURCE_KINDS as readonly string[]).includes(v)) {
    return bad(`kind is one of ${SIGNAL_SOURCE_KINDS.join(', ')}`)
  }
  return v as SignalSourceKind
}

export function checkSignalDependsOn(v: unknown, selfId?: string | null, field = 'depends_on'): string[] {
  if (!Array.isArray(v)) {
    return bad(`${field} is a list of at most ${DEPENDS_ON_MAX} signal IDs`)
  }
  if (v.length > DEPENDS_ON_MAX) {
    return bad(`${field} may hold at most ${DEPENDS_ON_MAX} signal IDs`)
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of v) {
    if (typeof item !== 'string' || !SIGNAL_ID_RE.test(item)) {
      return bad(`${field} entry is 2 to 64 lower-case letters, digits, '.', '_' or '-', starting with a letter or digit`)
    }
    if (looksLikeAKey(item) || LEFT_KEY.test(item)) {
      return bad(`${field} entry holds no credential`)
    }
    if (selfId && item === selfId) {
      return bad(`${field} cannot include the signal's own signal_id`)
    }
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

export function checkSignalDoneGate(v: unknown, field = 'done_gate'): string {
  if (typeof v !== 'string' || chars(v) > DONE_GATE_MAX * 2 || CONTROL_CHARS.test(v)) {
    return bad(`${field} is a string of at most ${DONE_GATE_MAX} characters with no control character`)
  }
  const cleaned = v.trim().replace(/\s+/g, ' ')
  if (chars(cleaned) > DONE_GATE_MAX) {
    return bad(`${field} is at most ${DONE_GATE_MAX} characters`)
  }
  if (cleaned && (looksLikeAKey(cleaned) || LEFT_KEY.test(cleaned))) {
    return bad(`${field} holds no credential`)
  }
  return cleaned
}

function isNonPublicHost(rawHost: string): boolean {
  const low = rawHost.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!low || low === 'localhost' || PRIVATE_HOST_SUFFIXES.some((sfx) => low.endsWith(sfx))) return true
  const ipKind = isIP(low)
  if (ipKind === 4) {
    const parts = low.split('.').map(Number)
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
    const [a, b, c] = parts
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true
    if (a === 100 && b >= 64 && b <= 127) return true
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
    if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return true
    if (a === 203 && b === 0 && c === 113) return true
    return false
  }
  if (ipKind === 6) {
    const norm = low.toLowerCase()
    if (norm === '::' || norm === '::1') return true
    if (norm.startsWith('fc') || norm.startsWith('fd')) return true
    if (norm.startsWith('fe8') || norm.startsWith('fe9') || norm.startsWith('fea') || norm.startsWith('feb')) return true
    if (norm.startsWith('ff') || norm.startsWith('::ffff:') || norm.startsWith('2001:db8')) return true
    return false
  }
  if (/^[0-9.]+$/.test(low)) return true
  return !low.includes('.')
}

/** Validate a public `https://` signal feed URL (restates loop-engine's `check_public_feed_url`). */
export function checkPublicFeedUrl(v: unknown, field = 'url'): string {
  if (typeof v !== 'string' || v.length < 1 || v.length > URL_MAX) {
    return bad(`${field} is an https URL of 1 to ${URL_MAX} characters`)
  }
  if (/[^\x21-\x7e]/.test(v) || v.includes('\\')) {
    return bad(`${field} holds only printable ASCII with no whitespace or backslash`)
  }
  if (looksLikeAKey(v) || LEFT_KEY.test(v)) {
    return bad(`${field} holds no credential`)
  }
  let parsed: URL
  try {
    parsed = new URL(v)
  } catch {
    return bad(`${field} cannot be parsed as a URL`)
  }
  if (parsed.protocol !== 'https:') return bad(`${field} must use https://`)
  const authority = v.replace(/^[a-z]+:\/\//i, '').split('/')[0] ?? ''
  if (!parsed.hostname || parsed.username || parsed.password || authority.includes('@')) {
    return bad(`${field} must name a public host with no credentials`)
  }
  if (parsed.hash || v.includes('\u0023')) {
    return bad(`${field} must not include a URL fragment`)
  }
  if (parsed.port !== '') {
    const p = Number(parsed.port)
    if (!Number.isInteger(p) || p < 1 || p > 65535) return bad(`${field} port must be between 1 and 65535`)
  }
  if (isNonPublicHost(parsed.hostname)) {
    return bad(`${field} must name a public internet host`)
  }
  return v
}

function checkSourceName(v: unknown): string {
  if (typeof v !== 'string') return bad(`name is a string of 1 to ${SOURCE_NAME_MAX} characters`)
  const trimmed = v.trim()
  if (!trimmed || chars(trimmed) > SOURCE_NAME_MAX || CONTROL_CHARS.test(v)) {
    return bad(`name is 1 to ${SOURCE_NAME_MAX} non-empty characters with no control character`)
  }
  if (looksLikeAKey(trimmed) || LEFT_KEY.test(trimmed)) return bad('name holds no credential')
  return trimmed
}

/** Validate GET /api/v1/workbench/signals query string: category, status, q, source_id, limit (at most once each). */
export function checkSignalsQuery(search: string): string {
  const q = new URLSearchParams(search)
  const keys = [...q.keys()]
  if (keys.some((k) => !ALLOWED_QUERY_KEYS.has(k)) || new Set(keys).size !== keys.length) {
    bad('the query takes category, status, q, source_id and limit, once each')
  }
  const out = new URLSearchParams()

  const category = q.get('category')
  if (category !== null && category !== '' && category !== 'all') {
    out.set('category', checkSignalCategory(category, 'category'))
  }

  const status = q.get('status')
  if (status !== null && status !== '' && status !== 'all') {
    out.set('status', checkSignalStatusInput(status, 'status'))
  }

  const sourceId = q.get('source_id')
  if (sourceId !== null && sourceId !== '' && sourceId !== 'all') {
    out.set('source_id', checkSourceId(sourceId, 'source_id'))
  }

  const queryText = q.get('q')
  if (queryText !== null) {
    if (chars(queryText) > QUERY_FILTER_MAX || CONTROL_CHARS.test(queryText)) {
      bad(`q is at most ${QUERY_FILTER_MAX} non-control characters`)
    }
    const trimmedQ = queryText.trim()
    if (trimmedQ) out.set('q', trimmedQ)
  }

  const limit = q.get('limit')
  if (limit !== null) {
    if (!/^\d{1,3}$/.test(limit) || +limit < 1 || +limit > SIGNALS_LIST_MAX) {
      bad(`limit is a whole number from 1 to ${SIGNALS_LIST_MAX}`)
    }
    out.set('limit', String(+limit))
  }

  const s = out.toString()
  return s ? `?${s}` : ''
}

/** Validate PATCH /api/v1/workbench/signals/<id> body. */
export function checkSignalTriageBody(body: Json, signalId?: string | null): Json {
  knownKeys(body, ['status', 'depends_on', 'done_gate', 'index_rag'])
  const hasMutable = 'status' in body || 'depends_on' in body || 'done_gate' in body
  if (!hasMutable) bad('the body requires at least one of status, depends_on, or done_gate')
  const out: Json = {}
  if ('status' in body) {
    out.status = checkSignalStatusInput(body.status, 'status')
  }
  if ('depends_on' in body) {
    out.depends_on = checkSignalDependsOn(body.depends_on, signalId, 'depends_on')
  }
  if ('done_gate' in body) {
    out.done_gate = checkSignalDoneGate(body.done_gate, 'done_gate')
  }
  if ('index_rag' in body) {
    if (typeof body.index_rag !== 'boolean') bad('index_rag is true or false')
    out.index_rag = body.index_rag
  }
  return out
}

/** Validate POST /api/v1/workbench/signals/sources body. */
export function checkCreateSourceBody(body: Json): Json {
  knownKeys(body, ['source_id', 'name', 'kind', 'url', 'category', 'enabled'])
  for (const reqKey of ['source_id', 'name', 'kind', 'url', 'category'] as const) {
    if (!(reqKey in body)) bad(`a signal source requires ${reqKey}`)
  }
  const out: Json = {
    source_id: checkSourceId(body.source_id, 'source_id'),
    name: checkSourceName(body.name),
    kind: checkSourceKind(body.kind),
    url: checkPublicFeedUrl(body.url, 'url'),
    category: checkSignalCategory(body.category, 'category'),
  }
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') bad('enabled is true or false')
    out.enabled = body.enabled
  }
  return out
}

/** Validate PATCH /api/v1/workbench/signals/sources/<id> body. */
export function checkUpdateSourceBody(body: Json): Json {
  knownKeys(body, ['name', 'url', 'category', 'enabled'])
  if (Object.keys(body).length === 0) bad('source update requires at least one field')
  const out: Json = {}
  if ('name' in body) out.name = checkSourceName(body.name)
  if ('url' in body) out.url = checkPublicFeedUrl(body.url, 'url')
  if ('category' in body) out.category = checkSignalCategory(body.category, 'category')
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') bad('enabled is true or false')
    out.enabled = body.enabled
  }
  return out
}

function checkExplicitIngestItem(raw: unknown): Json {
  if (!isObj(raw)) return bad('each item in items must be a JSON object')
  knownKeys(raw, [
    'signal_id',
    'source_id',
    'title',
    'url',
    'published_at',
    'summary',
    'authors',
    'category',
    'topics',
    'entities',
    'relevance_score',
    'status',
    'depends_on',
    'done_gate',
  ])
  if (!('title' in raw) || !('url' in raw)) return bad('each item requires title and url')
  if (typeof raw.title !== 'string' || !raw.title.trim() || chars(raw.title) > TITLE_MAX * 2 || CONTROL_BUT_LINES.test(raw.title)) {
    return bad(`item title is 1 to ${TITLE_MAX} non-empty characters`)
  }
  if (looksLikeAKey(raw.title) || LEFT_KEY.test(raw.title)) return bad('item title holds no credential')
  const href = safeSignalHref(raw.url)
  if (!href || looksLikeAKey(href) || LEFT_KEY.test(href)) {
    return bad('item url must be a valid http or https URL with no credentials')
  }

  const out: Json = { title: raw.title.trim(), url: href }
  if (raw.signal_id !== undefined && raw.signal_id !== null) out.signal_id = checkSignalId(raw.signal_id)
  if (raw.source_id !== undefined && raw.source_id !== null) out.source_id = checkSourceId(raw.source_id, 'source_id')
  if (raw.category !== undefined && raw.category !== null) out.category = checkSignalCategory(raw.category, 'category')
  if (raw.status !== undefined && raw.status !== null) out.status = checkSignalStatusInput(raw.status, 'status')
  if (raw.published_at !== undefined) {
    if (raw.published_at !== null && (!isCleanText(raw.published_at, PUBLISHED_MAX * 2) || !raw.published_at.trim())) {
      return bad('item published_at is null or a date string')
    }
    out.published_at = raw.published_at
  }
  if (raw.summary !== undefined) {
    if (raw.summary !== null && !isCleanText(raw.summary, SUMMARY_MAX * 2, true)) {
      return bad(`item summary is at most ${SUMMARY_MAX} characters`)
    }
    if (typeof raw.summary === 'string' && (looksLikeAKey(raw.summary) || LEFT_KEY.test(raw.summary))) {
      return bad('item summary holds no credential')
    }
    out.summary = raw.summary ?? ''
  }
  if (raw.authors !== undefined) {
    if (
      !Array.isArray(raw.authors) ||
      raw.authors.length > AUTHORS_MAX ||
      !raw.authors.every((a: unknown) => isCleanText(a, AUTHOR_MAX))
    ) {
      return bad(`item authors is a list of at most ${AUTHORS_MAX} strings`)
    }
    out.authors = raw.authors
  }
  if (raw.topics !== undefined) {
    if (
      !Array.isArray(raw.topics) ||
      raw.topics.length > TOPICS_MAX ||
      !raw.topics.every((t: unknown) => isCleanText(t, TOPIC_MAX))
    ) {
      return bad(`item topics is a list of at most ${TOPICS_MAX} strings`)
    }
    out.topics = raw.topics
  }
  if (raw.entities !== undefined) {
    if (!Array.isArray(raw.entities) || raw.entities.length > ENTITIES_MAX) {
      return bad(`item entities is a list of at most ${ENTITIES_MAX} entries`)
    }
    out.entities = raw.entities.map((ent: unknown) => {
      if (typeof ent === 'string') {
        if (!isCleanText(ent, ENTITY_TEXT_MAX)) return bad('entity text is invalid')
        return ent
      }
      if (!isObj(ent) || !isCleanText(ent.text, ENTITY_TEXT_MAX)) return bad('each entity requires text')
      const cleanEnt: Json = { text: ent.text }
      if (ent.label !== undefined) {
        if (!isCleanText(ent.label, ENTITY_LABEL_MAX)) return bad('entity label is invalid')
        cleanEnt.label = ent.label
      }
      if (ent.score !== undefined) {
        if (typeof ent.score !== 'number' || !Number.isFinite(ent.score) || ent.score < 0 || ent.score > 1) {
          return bad('entity score is a number between 0 and 1')
        }
        cleanEnt.score = ent.score
      }
      return cleanEnt
    })
  }
  if (raw.relevance_score !== undefined) {
    if (
      raw.relevance_score !== null &&
      (typeof raw.relevance_score !== 'number' || !Number.isFinite(raw.relevance_score) || raw.relevance_score < 0 || raw.relevance_score > 1)
    ) {
      return bad('item relevance_score is null or a number between 0 and 1')
    }
    out.relevance_score = raw.relevance_score
  }
  if (raw.depends_on !== undefined && raw.depends_on !== null) {
    out.depends_on = checkSignalDependsOn(raw.depends_on, typeof out.signal_id === 'string' ? out.signal_id : null, 'depends_on')
  }
  if (raw.done_gate !== undefined && raw.done_gate !== null) {
    out.done_gate = checkSignalDoneGate(raw.done_gate, 'done_gate')
  }
  return out
}

/** Validate POST /api/v1/workbench/signals/ingest body. */
export function checkIngestBody(body: Json): Json {
  knownKeys(body, ['source_id', 'items', 'max_items', 'index_rag', 'category'])
  const hasSource = body.source_id !== undefined && body.source_id !== null
  const hasItems = 'items' in body && body.items !== undefined
  if (!hasSource && !hasItems) return bad('the body requires source_id or items')
  if (!hasItems && 'category' in body) return bad('category applies only when ingesting explicit items')

  const out: Json = {}
  if (hasSource) out.source_id = checkSourceId(body.source_id, 'source_id')
  if ('max_items' in body && body.max_items !== undefined) {
    if (typeof body.max_items !== 'number' || !Number.isInteger(body.max_items) || body.max_items < 1 || body.max_items > SIGNALS_FETCH_MAX) {
      return bad(`max_items is a whole number from 1 to ${SIGNALS_FETCH_MAX}`)
    }
    out.max_items = body.max_items
  }
  if ('index_rag' in body && body.index_rag !== undefined) {
    if (typeof body.index_rag !== 'boolean') return bad('index_rag is true or false')
    out.index_rag = body.index_rag
  }
  if ('category' in body && body.category !== undefined) {
    out.category = checkSignalCategory(body.category, 'category')
  }
  if (hasItems) {
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > SIGNALS_FETCH_MAX) {
      return bad(`items is a list of 1 to ${SIGNALS_FETCH_MAX} signal objects`)
    }
    out.items = body.items.map(checkExplicitIngestItem)
  }
  return out
}

// --- response sanitizers (rebuilt strictly to contract fields) ----------------------------------------------------------

function entityOut(r: unknown): SignalEntity | null {
  if (!isObj(r)) return null
  if (!isCleanText(r.text, ENTITY_TEXT_MAX) || !r.text.trim()) return null
  if (!isCleanText(r.label, ENTITY_LABEL_MAX) || !r.label.trim()) return null
  if (r.score !== undefined && r.score !== null) {
    if (typeof r.score !== 'number' || !Number.isFinite(r.score) || r.score < 0 || r.score > 1) return null
    return { text: r.text, label: r.label, score: r.score }
  }
  return { text: r.text, label: r.label }
}

export function signalOut(r: unknown): SignalItem | null {
  if (!isObj(r)) return null
  if (typeof r.signal_id !== 'string' || !SIGNAL_ID_RE.test(r.signal_id)) return null
  if (typeof r.source_id !== 'string' || !SOURCE_ID_RE.test(r.source_id)) return null
  if (!isCleanText(r.title, TITLE_MAX, true) || !r.title.trim()) return null
  if (typeof r.url !== 'string' || r.url.length < 1 || r.url.length > URL_MAX || CONTROL_CHARS.test(r.url)) return null
  if (!(r.published_at === null || isCleanText(r.published_at, PUBLISHED_MAX))) return null
  if (!isCleanText(r.summary, SUMMARY_MAX, true)) return null
  if (!Array.isArray(r.authors) || r.authors.length > AUTHORS_MAX || !r.authors.every((a) => isCleanText(a, AUTHOR_MAX))) return null
  if (typeof r.category !== 'string' || !CATEGORY_RE.test(r.category)) return null
  if (!Array.isArray(r.topics) || r.topics.length > TOPICS_MAX || !r.topics.every((t) => isCleanText(t, TOPIC_MAX))) return null
  if (!Array.isArray(r.entities) || r.entities.length > ENTITIES_MAX) return null
  const entities = r.entities.map(entityOut)
  if (!entities.every(Boolean)) return null
  if (
    r.relevance_score !== null &&
    (typeof r.relevance_score !== 'number' || !Number.isFinite(r.relevance_score) || r.relevance_score < 0 || r.relevance_score > 1)
  ) {
    return null
  }
  if (typeof r.status !== 'string' || !(SIGNAL_STATUSES as readonly string[]).includes(r.status)) return null
  if (!isIsoTime(r.created_at)) return null

  let dependsOn: string[] = []
  if (r.depends_on !== undefined) {
    if (
      !Array.isArray(r.depends_on) ||
      r.depends_on.length > DEPENDS_ON_MAX ||
      !r.depends_on.every(
        (d) => typeof d === 'string' && SIGNAL_ID_RE.test(d) && d !== r.signal_id && !looksLikeAKey(d) && !LEFT_KEY.test(d),
      )
    ) {
      return null
    }
    dependsOn = [...new Set(r.depends_on as string[])]
  }
  let doneGate = ''
  if (r.done_gate !== undefined) {
    if (!isCleanText(r.done_gate, DONE_GATE_MAX)) return null
    doneGate = r.done_gate
  }

  const row: SignalItem = {
    signal_id: r.signal_id,
    source_id: r.source_id,
    title: r.title,
    url: r.url,
    published_at: r.published_at as string | null,
    summary: r.summary,
    authors: [...(r.authors as string[])],
    category: r.category,
    topics: [...(r.topics as string[])],
    entities: entities as SignalEntity[],
    relevance_score: r.relevance_score as number | null,
    status: r.status as SignalStatus,
    depends_on: dependsOn,
    done_gate: doneGate,
    created_at: r.created_at,
  }
  const serialized = JSON.stringify(row)
  if (serialized.length > RESPONSE_BLOB_MAX || LEFT_KEY.test(serialized)) return null
  return row
}

export function sourceOut(r: unknown): SignalSource | null {
  if (!isObj(r)) return null
  if (typeof r.source_id !== 'string' || !SOURCE_ID_RE.test(r.source_id)) return null
  if (!isCleanText(r.name, SOURCE_NAME_MAX) || !r.name.trim()) return null
  if (typeof r.kind !== 'string' || !(SIGNAL_SOURCE_KINDS as readonly string[]).includes(r.kind)) return null
  if (typeof r.url !== 'string' || r.url.length < 1 || r.url.length > URL_MAX || CONTROL_CHARS.test(r.url)) return null
  if (typeof r.category !== 'string' || !CATEGORY_RE.test(r.category)) return null
  if (typeof r.enabled !== 'boolean') return null
  if (!(r.etag === null || r.etag === undefined || isCleanText(r.etag, ETAG_MAX))) return null
  if (!(r.last_fetched_at === null || r.last_fetched_at === undefined || isTimeOrNull(r.last_fetched_at))) return null

  const row: SignalSource = {
    source_id: r.source_id,
    name: r.name,
    kind: r.kind as SignalSourceKind,
    url: r.url,
    category: r.category,
    enabled: r.enabled,
    etag: (r.etag ?? null) as string | null,
    last_fetched_at: (r.last_fetched_at ?? null) as string | null,
  }
  if (LEFT_KEY.test(JSON.stringify(row))) return null
  return row
}

function sourceSummaryOut(r: unknown): SignalSourceSummary | undefined | null {
  if (r === undefined) return undefined
  if (!isObj(r)) return null
  if (!isSafeCount(r.total_sources, SIGNALS_SOURCES_MAX) || !isSafeCount(r.enabled_sources, SIGNALS_SOURCES_MAX)) return null
  if (!isSafeCount(r.fetched_sources, SIGNALS_SOURCES_MAX)) return null
  if (!Array.isArray(r.categories) || r.categories.length > SIGNALS_SOURCES_MAX) return null
  if (!r.categories.every((c) => typeof c === 'string' && CATEGORY_RE.test(c))) return null
  if (!Array.isArray(r.by_source) || r.by_source.length > SIGNALS_SOURCES_MAX) return null
  const bySource: SignalSourceCountRow[] = []
  for (const s of r.by_source) {
    if (!isObj(s)) return null
    const ok =
      typeof s.source_id === 'string' &&
      SOURCE_ID_RE.test(s.source_id) &&
      isCleanText(s.name, SOURCE_NAME_MAX) &&
      typeof s.kind === 'string' &&
      (SIGNAL_SOURCE_KINDS as readonly string[]).includes(s.kind) &&
      typeof s.category === 'string' &&
      CATEGORY_RE.test(s.category) &&
      typeof s.enabled === 'boolean' &&
      isTimeOrNull(s.last_fetched_at ?? null) &&
      isSafeCount(s.signal_count)
    if (!ok) return null
    bySource.push({
      source_id: s.source_id as string,
      name: s.name as string,
      kind: s.kind as SignalSourceKind,
      category: s.category as string,
      enabled: s.enabled as boolean,
      last_fetched_at: (s.last_fetched_at ?? null) as string | null,
      signal_count: s.signal_count as number,
    })
  }
  return {
    total_sources: r.total_sources,
    enabled_sources: r.enabled_sources,
    fetched_sources: r.fetched_sources,
    categories: [...(r.categories as string[])],
    by_source: bySource,
  }
}

export function signalsListOut(r: unknown): SignalsListResult | null {
  if (!isObj(r) || !Array.isArray(r.signals) || r.signals.length > SIGNALS_LIST_MAX) return null
  if (!isSafeCount(r.total) || !isSafeCount(r.limit, SIGNALS_LIST_MAX) || r.limit < 1) return null
  const signals = r.signals.map(signalOut)
  if (!signals.every(Boolean)) return null

  if (!isObj(r.filters)) return null
  const flt = r.filters
  const catOk = flt.category === null || (typeof flt.category === 'string' && CATEGORY_RE.test(flt.category))
  const stOk = flt.status === null || (typeof flt.status === 'string' && (SIGNAL_STATUSES as readonly string[]).includes(flt.status))
  const qOk = flt.q === null || isCleanText(flt.q, QUERY_FILTER_MAX)
  const srcOk = flt.source_id === null || (typeof flt.source_id === 'string' && SOURCE_ID_RE.test(flt.source_id))
  if (!catOk || !stOk || !qOk || !srcOk) return null

  if (!isObj(r.counts_by_status)) return null
  const cbs = r.counts_by_status
  for (const st of SIGNAL_STATUSES) {
    if (!isSafeCount(cbs[st])) return null
  }

  const summary = sourceSummaryOut(r.source_summary)
  if (summary === null) return null

  return {
    signals: signals as SignalItem[],
    count: signals.length,
    total: r.total,
    limit: r.limit,
    filters: {
      category: flt.category as string | null,
      status: flt.status as SignalStatus | null,
      q: flt.q as string | null,
      source_id: flt.source_id as string | null,
    },
    counts_by_status: {
      new: cbs.new as number,
      saved: cbs.saved as number,
      dismissed: cbs.dismissed as number,
      promoted: cbs.promoted as number,
    },
    ...(summary ? { source_summary: summary } : {}),
  }
}

export function oneSignalOut(r: unknown): { signal: SignalItem } | null {
  if (!isObj(r)) return null
  const signal = signalOut(r.signal)
  return signal ? { signal } : null
}

export function triageSignalOut(r: unknown): SignalTriageResult | null {
  if (!isObj(r) || typeof r.rag_indexed !== 'boolean') return null
  const signal = signalOut(r.signal)
  return signal ? { signal, rag_indexed: r.rag_indexed } : null
}

export function sourcesListOut(r: unknown): SignalSourcesListResult | null {
  if (!isObj(r) || !Array.isArray(r.sources) || r.sources.length > SIGNALS_SOURCES_MAX) return null
  if (!isSafeCount(r.enabled_count, SIGNALS_SOURCES_MAX)) return null
  const sources = r.sources.map(sourceOut)
  if (!sources.every(Boolean)) return null
  return {
    sources: sources as SignalSource[],
    count: sources.length,
    enabled_count: r.enabled_count,
  }
}

export function oneSourceOut(r: unknown): { source: SignalSource } | null {
  if (!isObj(r)) return null
  const source = sourceOut(r.source)
  return source ? { source } : null
}

export function deletedSourceOut(r: unknown): { deleted: true; source_id: string } | null {
  if (!isObj(r) || r.deleted !== true || typeof r.source_id !== 'string' || !SOURCE_ID_RE.test(r.source_id)) return null
  return { deleted: true, source_id: r.source_id }
}

export function ingestOut(r: unknown): SignalIngestResult | null {
  if (!isObj(r)) return null
  if (r.mode !== 'source' && r.mode !== 'items') return null
  if (
    !isSafeCount(r.ingested, SIGNALS_FETCH_MAX) ||
    !isSafeCount(r.duplicates, SIGNALS_FETCH_MAX) ||
    !isSafeCount(r.total_processed, SIGNALS_FETCH_MAX) ||
    !isSafeCount(r.rag_indexed, SIGNALS_FETCH_MAX) ||
    typeof r.triage_enabled !== 'boolean' ||
    !Array.isArray(r.signals) ||
    r.signals.length > SIGNALS_FETCH_MAX
  ) {
    return null
  }
  const signals = r.signals.map(signalOut)
  if (!signals.every(Boolean)) return null

  const base: SignalIngestResult = {
    mode: r.mode,
    ingested: r.ingested,
    duplicates: r.duplicates,
    total_processed: r.total_processed,
    rag_indexed: r.rag_indexed,
    triage_enabled: r.triage_enabled,
    signals: signals as SignalItem[],
  }
  if (r.mode === 'source') {
    if (
      typeof r.source_id !== 'string' ||
      !SOURCE_ID_RE.test(r.source_id) ||
      typeof r.not_modified !== 'boolean' ||
      !isSafeCount(r.fetched, SIGNALS_FETCH_MAX)
    ) {
      return null
    }
    base.source_id = r.source_id
    base.not_modified = r.not_modified
    base.fetched = r.fetched
  }
  return base
}

// --- request reading, refusal formatting, and route dispatch -----------------------------------------------------------

async function readJsonBody(req: Request, maxBytes = MAX_SIGNAL_BODY): Promise<Json> {
  const raw = await req.text()
  if (raw.trim() === '') return {}
  const type = (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') bad('the body must be application/json')
  if (Buffer.byteLength(raw) > maxBytes) bad(`the body is at most ${maxBytes} bytes`)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return bad('the body is not JSON')
  }
  if (!isObj(parsed)) return bad('the body must be a JSON object')
  return parsed
}

function knownSignalCode(b: Record<string, unknown>): Record<string, string> {
  return typeof b.code === 'string' && Object.hasOwn(SIGNALS_CODES, b.code)
    ? { code: b.code, error: SIGNALS_CODES[b.code] }
    : {}
}

function refusal(e: unknown): Answer {
  if (!(e instanceof Refused) || !(e.reason in SIGNALS_REASONS)) {
    return { status: 502, body: { error: WB_REASONS.loop_api_error, reason: 'loop_api_error' } }
  }
  return {
    status: e.status,
    body: { error: e.detail ?? SIGNALS_REASONS[e.reason], reason: e.reason },
  }
}

function refusedUpstream(a: Answer): Answer {
  const reason = typeof a.body.reason === 'string' && a.body.reason in SIGNALS_REASONS ? a.body.reason : 'loop_api_error'
  return {
    status: a.status,
    body: {
      error: SIGNALS_REASONS[reason],
      reason,
      ...(typeof a.body.status === 'number' ? { status: a.body.status } : {}),
      ...knownSignalCode(a.body),
    },
  }
}

interface SignalOpSpec {
  method: Method
  allowsQuery?: boolean
  maxBody?: number
  timeoutMs?: number
  buildPath: (id: string | null, search: string) => string
  checkBody?: (body: Json, id: string | null) => Json
  parseResult: (r: unknown) => unknown
}

const SIGNAL_OPS: Record<SignalsOp, SignalOpSpec> = {
  'signals.list': {
    method: 'GET',
    allowsQuery: true,
    buildPath: (_id, search) => `/workbench/signals${checkSignalsQuery(search)}`,
    parseResult: signalsListOut,
  },
  'signals.get': {
    method: 'GET',
    buildPath: (id) => `/workbench/signals/${encodeURIComponent(checkSignalId(id))}`,
    parseResult: oneSignalOut,
  },
  'signals.triage': {
    method: 'PATCH',
    buildPath: (id) => `/workbench/signals/${encodeURIComponent(checkSignalId(id))}`,
    checkBody: checkSignalTriageBody,
    parseResult: triageSignalOut,
  },
  'sources.list': {
    method: 'GET',
    buildPath: () => '/workbench/signals/sources',
    parseResult: sourcesListOut,
  },
  'sources.create': {
    method: 'POST',
    buildPath: () => '/workbench/signals/sources',
    checkBody: checkCreateSourceBody,
    parseResult: oneSourceOut,
  },
  'sources.update': {
    method: 'PATCH',
    buildPath: (id) => `/workbench/signals/sources/${encodeURIComponent(checkSourceId(id, 'source_id'))}`,
    checkBody: checkUpdateSourceBody,
    parseResult: oneSourceOut,
  },
  'sources.delete': {
    method: 'DELETE',
    buildPath: (id) => `/workbench/signals/sources/${encodeURIComponent(checkSourceId(id, 'source_id'))}`,
    parseResult: deletedSourceOut,
  },
  'signals.ingest': {
    method: 'POST',
    maxBody: MAX_INGEST_BODY,
    timeoutMs: INGEST_TIMEOUT_MS,
    buildPath: () => '/workbench/signals/ingest',
    checkBody: checkIngestBody,
    parseResult: ingestOut,
  },
}

/** Execute one signals workbench proxy operation in strict security/validation order. */
export async function signalsRequest(
  req: Request,
  op: SignalsOp,
  targetId: string | null = null,
  deps: Deps = {},
): Promise<Answer> {
  const env = deps.env ?? process.env
  const spec = SIGNAL_OPS[op]
  const write = spec.method !== 'GET'
  try {
    if (!configured(env)) throw new Refused(503, 'loop_control_not_configured')
    if (write && !sameOrigin(req.headers, req.url, env)) throw new Refused(403, 'forbidden_cross_origin')
    const session = sessionFrom(cookieValue(req.headers, SESSION_COOKIE), env, deps.now)
    if (!session) throw new Refused(401, 'sign_in_required')
    if (!isAdmin(session, env)) throw new Refused(403, 'forbidden_admin_required' as Reason)

    const search = new URL(req.url).search
    if (search && !spec.allowsQuery) bad('this signals route takes no query parameters')

    const path = spec.buildPath(targetId, search)
    const body = spec.checkBody ? spec.checkBody(await readJsonBody(req, spec.maxBody ?? MAX_SIGNAL_BODY), targetId) : null
    const upstreamDeps = {
      ...callDeps(env, deps),
      timeoutMs: deps.timeoutMs ?? spec.timeoutMs ?? TIMEOUT_MS,
    }
    const extra: Record<string, string> = write ? { [ACTOR_HEADER]: changeActor(session) } : {}
    const a = await call(path, body, upstreamDeps, spec.method, extra, RESPONSE_BLOB_MAX)
    if (a.body.ok !== true) return refusedUpstream(a)
    const result = spec.parseResult(a.body.result)
    if (!result) throw new Refused(502, 'loop_api_bad_response')
    return { status: a.status, body: { ok: true, status: a.status, result } }
  } catch (e) {
    return refusal(e)
  }
}

export async function respondSignals(req: Request, op: SignalsOp, targetId: string | null = null): Promise<Response> {
  const a = await signalsRequest(req, op, targetId)
  return Response.json(a.body, { status: a.status, headers: { 'cache-control': 'no-store' } })
}

/** Server-side initial read for `/signals`, following approvals-control.ts's exact off / signed_out / admin_only / on / error model. */
export async function loadSignalsView(cookie: () => string | undefined, deps: Deps = {}): Promise<SignalsView> {
  const env = deps.env ?? process.env
  if (!configured(env)) return { state: 'off', list: null, sources: null, note: null, canWrite: false }
  const c = cookie()
  const session = sessionFrom(c, env, deps.now)
  if (!session) return { state: 'signed_out', list: null, sources: null, note: null, canWrite: false }
  if (!isAdmin(session, env)) return { state: 'admin_only', list: null, sources: null, note: null, canWrite: false }

  const canWrite = controlState(env, deps.readFile) === 'on'
  const cDeps = callDeps(env, deps)
  try {
    const sigAns = await call('/workbench/signals?limit=50', null, cDeps, 'GET', {}, RESPONSE_BLOB_MAX)
    if (sigAns.body.ok !== true) {
      return {
        state: 'error',
        list: null,
        sources: null,
        note: refusedUpstream(sigAns).body.error as string,
        canWrite: false,
      }
    }
    const list = signalsListOut(sigAns.body.result)
    if (!list) {
      return { state: 'error', list: null, sources: null, note: WB_REASONS.loop_api_bad_response, canWrite: false }
    }

    const srcAns = await call('/workbench/signals/sources', null, cDeps, 'GET', {}, RESPONSE_BLOB_MAX)
    const sources = srcAns.body.ok === true ? sourcesListOut(srcAns.body.result) : null
    if (srcAns.body.ok !== true || !sources) {
      return {
        state: 'on',
        list,
        sources: null,
        note:
          srcAns.body.ok !== true
            ? (refusedUpstream(srcAns).body.error as string)
            : WB_REASONS.loop_api_bad_response,
        canWrite,
      }
    }

    return { state: 'on', list, sources, note: null, canWrite }
  } catch (e) {
    return {
      state: 'error',
      list: null,
      sources: null,
      note: (refusal(e).body.error as string) ?? WB_REASONS.loop_api_error,
      canWrite: false,
    }
  }
}
