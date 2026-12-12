// Server reads for the Knowledge drawer's two pages (IA v3): /knowledge/library (hybrid search over the stored corpus) and
// /knowledge/memories (verified runtime facts and one run's distilled lessons). Each read is one `call` through
// loop-control.ts, as a signed-in person; with LOOP_ENGINE_API_URL unset (`off`), or nobody signed in, no call is made.
// Every answer is cut to the fields shown, with a length cap, and any text that looks like a credential is dropped.
// Nothing is ever filled in: an unreadable store is a `note`, never a made-up record.
import { SESSION_COOKIE } from './auth/guard'
import { RUN_ID, call, callDeps, configured, sessionFrom, type Deps } from './loop-control'
import { factsControl } from './facts-control'
import { LEFT_KEY, WB_REASONS, chars, isObj, looksLikeAKey } from './workbench-control'

export type KnowledgeState = 'off' | 'signed_out' | 'on' | 'error'

export const LIBRARY_QUERY_MAX = 300
export const LIBRARY_TOP_K = 8
export const SNIPPET_MAX = 360
export const MEMORY_FACTS_MAX = 60
export const VERIFIED_GRADES = ['measured_live', 'sourced'] as const
const CONTROL = /[\p{Cc}\p{Cs}]/u

export interface LibraryHit { source_ref: string; chunk_index: number; score: number; snippet: string }
export interface LibraryView {
  state: KnowledgeState
  /** The checked query that was searched, null when none was asked (nothing is searched on page load). */
  query: string | null
  hits: LibraryHit[] | null
  vectorSearchOk: boolean | null
  note: string | null
}
export interface MemoryFact { fact_id: string; subject: string; predicate: string; object: string; trust_grade: string; evidence_ref: string; recorded_at: string }
export interface MemoryLesson { lesson_id: string; kind: string; trigger: string; guidance: string }
export interface MemoriesView {
  state: KnowledgeState
  facts: MemoryFact[] | null
  /** Verified facts the store holds beyond the ones shown. */
  factsTotal: number | null
  runId: string | null
  lessons: MemoryLesson[] | null
  lessonsNote: string | null
  note: string | null
}

const clean = (v: unknown, max: number): string | null =>
  typeof v === 'string' && chars(v) <= max && !CONTROL.test(v) && !looksLikeAKey(v) && !LEFT_KEY.test(v) ? v : null

/** A search query as the page takes it: trimmed, 1..LIBRARY_QUERY_MAX characters, no control character; else null. */
export function checkLibraryQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const q = raw.trim()
  if (q === '' || chars(q) > LIBRARY_QUERY_MAX || CONTROL.test(q)) return null
  return q
}

/** The hits of a /workbench/rag/search answer, each cut to the shown fields; null when the answer is not that shape. */
export function libraryHitsOut(result: unknown): { hits: LibraryHit[]; vectorSearchOk: boolean } | null {
  if (!isObj(result) || !Array.isArray(result.hits) || result.hits.length > 50) return null
  const hits: LibraryHit[] = []
  for (const h of result.hits) {
    if (!isObj(h)) return null
    const ref = clean(h.source_ref, 300)
    const text = typeof h.content === 'string' ? h.content : null
    if (ref === null || text === null || typeof h.score !== 'number' || !Number.isFinite(h.score) || !Number.isSafeInteger(h.chunk_index)) return null
    const flat = text.replace(/\s+/g, ' ').trim()
    const cut = flat.length > SNIPPET_MAX ? `${flat.slice(0, SNIPPET_MAX - 1)}…` : flat
    if (CONTROL.test(cut) || looksLikeAKey(cut) || LEFT_KEY.test(cut)) continue // a hit that looks like a credential is left out
    hits.push({ source_ref: ref, chunk_index: h.chunk_index as number, score: h.score, snippet: cut })
  }
  return { hits, vectorSearchOk: result.vector_search_ok === true }
}

/** The verified (measured or sourced), still-active facts out of a runtime facts list, newest first, capped. */
export function memoryFactsOut(list: unknown, max = MEMORY_FACTS_MAX): MemoryFact[] {
  if (!isObj(list) || !Array.isArray(list.facts)) return []
  const out: MemoryFact[] = []
  for (const f of list.facts) {
    if (!isObj(f) || f.active !== true || !(VERIFIED_GRADES as readonly string[]).includes(f.trust_grade as string)) continue
    const o = { subject: clean(f.subject, 144), predicate: clean(f.predicate, 32), object: clean(f.object, 600), evidence_ref: clean(f.evidence_ref, 300), fact_id: clean(f.fact_id, 80), recorded_at: clean(f.recorded_at, 40) }
    if (Object.values(o).some((v) => v === null)) continue
    out.push({ ...(o as Record<keyof typeof o, string>), trust_grade: f.trust_grade as string })
    if (out.length >= max) break
  }
  return out
}

/** The lessons of a /runs/<id>/lessons answer (empty for a run that has not ended), each cut to the shown fields. */
export function lessonsOut(result: unknown): { lessons: MemoryLesson[]; note: string | null } | null {
  if (!isObj(result) || !Array.isArray(result.lessons) || result.lessons.length > 100) return null
  const lessons: MemoryLesson[] = []
  for (const l of result.lessons) {
    if (!isObj(l)) return null
    const o = { lesson_id: clean(l.lesson_id, 80), kind: clean(l.kind, 64), trigger: clean(l.trigger, 400), guidance: clean(l.guidance, 800) }
    if (Object.values(o).some((v) => v === null)) continue
    lessons.push(o as unknown as MemoryLesson)
  }
  const note = result.lessons.length === 0 ? (clean(result.note, 300) ?? 'This run has no distilled lessons yet.') : null
  return { lessons, note }
}

type Cookie = () => string | undefined
const upstreamNote = (body: Record<string, unknown>): string => {
  const r = body.reason
  return typeof r === 'string' && r in WB_REASONS ? WB_REASONS[r as keyof typeof WB_REASONS] : WB_REASONS.loop_api_error
}

/** /knowledge/library: off and signed-out make no call; with a checked query, one hybrid search. */
export async function loadLibraryView(rawQuery: unknown, cookie: Cookie, deps: Deps = {}): Promise<LibraryView> {
  const env = deps.env ?? process.env
  const view: LibraryView = { state: 'off', query: null, hits: null, vectorSearchOk: null, note: null }
  if (!configured(env)) return view
  if (!sessionFrom(cookie(), env, deps.now)) return { ...view, state: 'signed_out' }
  const asked = typeof rawQuery === 'string' && rawQuery.trim() !== ''
  const query = checkLibraryQuery(rawQuery)
  if (asked && query === null) return { ...view, state: 'on', note: `A query is 1 to ${LIBRARY_QUERY_MAX} characters with no control character.` }
  if (query === null) return { ...view, state: 'on' }
  const a = await call('/workbench/rag/search', { query, top_k: LIBRARY_TOP_K }, callDeps(env, deps), 'POST')
  if (a.body.ok !== true) return { ...view, state: 'error', query, note: upstreamNote(a.body) }
  const out = libraryHitsOut(a.body.result)
  if (!out) return { ...view, state: 'error', query, note: WB_REASONS.loop_api_bad_response }
  return { ...view, state: 'on', query, hits: out.hits, vectorSearchOk: out.vectorSearchOk }
}

/** /knowledge/memories: verified runtime facts, and (for a given run id) that run's distilled lessons. */
export async function loadMemoriesView(rawRun: unknown, cookie: Cookie, deps: Deps = {}): Promise<MemoriesView> {
  const env = deps.env ?? process.env
  const view: MemoriesView = { state: 'off', facts: null, factsTotal: null, runId: null, lessons: null, lessonsNote: null, note: null }
  if (!configured(env)) return view
  const c = cookie()
  if (!sessionFrom(c, env, deps.now)) return { ...view, state: 'signed_out' }
  const req = new Request('http://app.invalid/api/v1/workbench/facts?limit=500', { headers: c ? { cookie: `${SESSION_COOKIE}=${c}` } : {} })
  const fa = await factsControl(req, 'facts.list', deps)
  let out: MemoriesView = { ...view, state: 'on' }
  if (fa.body.ok === true) {
    const facts = memoryFactsOut(fa.body.result)
    const total = isObj(fa.body.result) && typeof fa.body.result.total === 'number' ? fa.body.result.total : null
    out = { ...out, facts, factsTotal: total !== null && total > facts.length ? total - facts.length : 0 }
  } else {
    out = { ...out, state: 'error', note: typeof fa.body.error === 'string' ? fa.body.error : WB_REASONS.loop_api_error }
  }
  const run = typeof rawRun === 'string' && RUN_ID.test(rawRun) ? rawRun : null
  if (typeof rawRun === 'string' && rawRun !== '' && run === null) return { ...out, lessonsNote: 'A run id is letters, digits, dots, dashes and underscores.' }
  if (run === null) return out
  const la = await call(`/runs/${encodeURIComponent(run)}/lessons`, null, callDeps(env, deps), 'GET')
  if (la.body.ok !== true) return { ...out, runId: run, lessonsNote: upstreamNote(la.body) }
  const l = lessonsOut(la.body.result)
  return l ? { ...out, runId: run, lessons: l.lessons, lessonsNote: l.note } : { ...out, runId: run, lessonsNote: WB_REASONS.loop_api_bad_response }
}
