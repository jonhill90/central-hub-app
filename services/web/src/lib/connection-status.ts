// The one rule for the Home and top bar status: it is computed from what the data routes answered, never assumed.
// /api/v1/health only says the web process is up, so on its own it can never make the status `Live`.

export type ConnectionState = 'checking' | 'live' | 'degraded' | 'offline' | 'signed_out'
export type SourceOutcome = 'ok' | 'degraded' | 'down' | 'denied'

export interface ConnectionStatus {
  state: ConnectionState
  label: string
  detail: string
}

export const HEALTH_URL = '/api/v1/health'
export const DATA_SOURCE_URLS = [
  '/api/v1/ops/brief',
  '/api/v1/run-splits',
  '/api/v1/decisions/cards',
  '/api/v1/packs/probe-status',
] as const

const BAD_WORDS = /^(degraded|down|offline|error|unhealthy|unavailable|unreachable|critical|red)\b/i

/** What one response says about its source. A 200 whose own body reports trouble is `degraded`, not `ok`. */
export function sourceOutcome(httpStatus: number, body: unknown): SourceOutcome {
  if (httpStatus === 401 || httpStatus === 403) return 'denied'
  if (httpStatus < 200 || httpStatus >= 300 || !body || typeof body !== 'object') return 'down'
  const rec = body as Record<string, unknown>
  const brief = rec.brief && typeof rec.brief === 'object' ? (rec.brief as Record<string, unknown>) : null
  if (rec.available === false || rec.ok === false) return 'degraded'
  if ([rec.status, rec.health, brief?.health].some((v) => typeof v === 'string' && BAD_WORDS.test(v.trim()))) return 'degraded'
  return 'ok'
}

export const CHECKING: ConnectionStatus = { state: 'checking', label: 'Checking…', detail: 'Reading data sources' }

/** `webUp` is false when the health route itself could not be read. */
export function summarizeConnection(webUp: boolean, outcomes: readonly SourceOutcome[]): ConnectionStatus {
  if (!webUp) return { state: 'offline', label: 'Offline', detail: 'The app server is unreachable' }
  const total = outcomes.length
  const ok = outcomes.filter((o) => o === 'ok').length
  const detail = `${ok} of ${total} data sources healthy`
  if (total > 0 && ok === total) return { state: 'live', label: 'Live', detail }
  if (total > 0 && outcomes.every((o) => o === 'denied')) return { state: 'signed_out', label: 'Signed out', detail: 'Sign in to read data sources' }
  if (outcomes.some((o) => o === 'ok' || o === 'degraded')) return { state: 'degraded', label: 'Degraded', detail }
  return { state: 'offline', label: 'Offline', detail }
}

export async function readConnectionStatus(fetcher: typeof fetch = fetch, timeoutMs = 8000): Promise<ConnectionStatus> {
  const read = async (url: string): Promise<SourceOutcome> => {
    try {
      const r = await fetcher(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) })
      return sourceOutcome(r.status, await r.json().catch(() => null))
    } catch {
      return 'down'
    }
  }
  const [health, ...outcomes] = await Promise.all([HEALTH_URL, ...DATA_SOURCE_URLS].map(read))
  return summarizeConnection(health === 'ok', outcomes)
}
