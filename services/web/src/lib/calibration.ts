// Live operator profile helpers: tab routing, plain-English rule parsing, and live model compare (/api/v1/profile/compare).
import type { CompareReply, CompareResponse, OperatorProfile } from './operator-profile'

export type Sent<T> = { ok: true; result: T; actor?: string } | { ok: false; error: string }
export type Send = <T>(method: 'GET' | 'POST' | 'DELETE', body?: object, query?: string) => Promise<Sent<T>>

export const PROFILE_TABS = [
  { id: 'rules', label: 'Rules & Sync' },
  { id: 'test-drive', label: 'Live Compare' },
  { id: 'display', label: 'Account' },
] as const
export type ProfileTab = (typeof PROFILE_TABS)[number]['id']

export function parseProfileTab(raw?: string | null): ProfileTab {
  return PROFILE_TABS.find((t) => t.id === raw)?.id ?? 'rules'
}

export interface ParsedPlainRules {
  valid: string[]
  tooLong: string[]
}

/** Parse one-per-line plain-English rules (stripping optional markdown list bullets/numbers and blank/heading lines). */
export function parsePlainRules(raw: string, maxLength = 280): ParsedPlainRules {
  const seen = new Set<string>()
  const valid: string[] = []
  const tooLong: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const cleaned = trimmed.replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '').replace(/\s+/g, ' ').trim()
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (cleaned.length > maxLength) tooLong.push(cleaned)
    else valid.push(cleaned)
  }
  return { valid, tooLong }
}

// --- live compare ----------------------------------------------------------------------------------------------------

export const COMPARE_API = '/api/v1/profile/compare'
export const COMPARE_PROMPT_MAX = 2000

export const TEST_PROMPTS: readonly { id: string; label: string; prompt: string }[] = [
  { id: 'status', label: 'Status check', prompt: 'Where are we on the login fix, export feature, and flaky CI job? Login is merged, export is half built, CI needs a runner approval.' },
  { id: 'failure', label: 'Broken deploy', prompt: 'The deploy failed with "no space left on device" on the build runner. What happened and what now?' },
  { id: 'design', label: 'Design call', prompt: 'Should we poll the build API every 30 seconds or use its webhook?' },
  { id: 'review', label: 'Code review', prompt: 'Summarize the risk of shipping this change without an integration test.' },
]

export type CompareSide = CompareReply
export type CompareResult = CompareResponse
export type Compared = { ok: true; result: CompareResult } | { ok: false; error: string }

const VERDICTS = new Set(['PASS', 'REJECT', 'UNCHECKED'])

const isViolation = (v: unknown): boolean => {
  const x = v as Record<string, unknown> | null
  return !!x && typeof x === 'object'
    && typeof x.id === 'string' && typeof x.gate === 'string'
    && typeof x.directive === 'string' && typeof x.match === 'string'
}

const isSide = (v: unknown): v is CompareSide => {
  const s = v as CompareSide | null
  return !!s && typeof s.text === 'string' && typeof s.words === 'number' && typeof s.latency_ms === 'number'
    && !!s.stop_gate && typeof s.stop_gate.verdict === 'string' && VERDICTS.has(s.stop_gate.verdict)
    && typeof s.stop_gate.checked === 'number'
    && Array.isArray(s.stop_gate.violations) && s.stop_gate.violations.every(isViolation)
    && Array.isArray(s.stop_gate.unchecked) && s.stop_gate.unchecked.every((u) => typeof u === 'string')
}

/** Ask the server for a real reply with and without the rules. Every failure is its own words; no reply is made up. */
export async function runCompare(prompt: string, directives: string[], signal?: AbortSignal): Promise<Compared> {
  try {
    const res = await fetch(COMPARE_API, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
      body: JSON.stringify({ prompt, directives }),
    })
    const data = await res.json().catch(() => null)
    if (res.ok && data?.ok === true && typeof data.model === 'string' && typeof data.provider === 'string'
      && typeof data.agent_id === 'string' && typeof data.prompt === 'string'
      && typeof data.injected_slice === 'string' && typeof data.injected_bytes === 'number'
      && typeof data.injected_rules === 'number'
      && isSide(data.baseline) && isSide(data.calibrated)) return { ok: true, result: data as CompareResult }
    const said = typeof data?.error === 'string' ? data.error : typeof data?.detail === 'string' ? data.detail : null
    return { ok: false, error: `${res.status}: ${said ?? 'the server did not return a valid comparison'}` }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return { ok: false, error: 'aborted' }
    return { ok: false, error: 'the app could not be reached' }
  }
}

/** How many rules the saved profile holds: priorities, hard boundaries and preferences. A compare of the saved
 *  profile sends no directives, and the engine then compiles these itself. */
export function savedRuleCount(p: OperatorProfile): number {
  return p.priorities.filter((x) => x.directive).length + p.hard.length + p.soft.length
}

export function wordDelta(base: number, mine: number): string {
  if (!base) return 'no baseline words to compare'
  const pct = Math.round((Math.abs(mine - base) / base) * 100)
  return pct === 0 ? 'same length' : `${pct}% ${mine < base ? 'shorter' : 'longer'}`
}
