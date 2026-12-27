// W32-S1 (SPEC-0095, D-0021): Multi-Screen Agent Wall & Inspectable Subagent / acpx Chat Feed.
// Read-only peek layer with strict secret scrubbing, bounded timeouts, and honest provenance.

import { readBearerToken } from './loop-control'
import { inferProviderLabel, isSafeEmbedUrl, type ScreenSourceKind } from './screen-wall-helpers'

export { inferProviderLabel, isSafeEmbedUrl, type ScreenSourceKind }
export type ScreenStatus = 'live' | 'idle' | 'offline' | 'unmeasured'
export type ScreenProvenance = 'measured_live' | 'offline' | 'unmeasured'
export type ScreenControlMode = 'view_only' | 'takeover_ready'

export interface ScreenTile {
  id: string
  agentId: string
  agentName: string
  role: string
  laneLabel: string
  sourceKind: ScreenSourceKind
  status: ScreenStatus
  provenance: ScreenProvenance
  controlMode: ScreenControlMode
  host: string
  target: string
  contextFillPct: number | null
  previewLines: string[]
  lastUpdated: string | null
  providerPack?: string
  trustZone?: string
  embedUrl?: string | null
  reason?: string
}

export interface ProvenanceSummary {
  measured_live: number
  offline: number
  unmeasured: number
}

export interface ScreenWallResponse {
  status: 'ok' | 'degraded' | 'idle' | 'offline'
  measured_at: string
  provenance_summary: ProvenanceSummary
  total: number
  tiles: ScreenTile[]
  reason?: string
}

export type SubagentSource = 'acpx' | 'agy' | 'rex' | 'loop_engine'
export type SubagentStatus = 'running' | 'idle' | 'offline' | 'unmeasured'

export interface SubagentMessage {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'system'
  author: string
  timestamp: string | null
  text: string
  toolName?: string
}

export interface SubagentStream {
  id: string
  parentAgentId: string
  parentAgentName: string
  subagentName: string
  source: SubagentSource
  status: SubagentStatus
  provenance: ScreenProvenance
  model: string
  updatedAt: string | null
  messageCount: number
  messages: SubagentMessage[]
  reason?: string
}

export interface SubagentChatFeedResponse {
  status: 'ok' | 'degraded' | 'offline'
  measured_at: string
  provenance_summary: ProvenanceSummary
  count: number
  streams: SubagentStream[]
  reason?: string
}

const TIMEOUT_MS = 8000

// Strict secret scrubber for terminal previews and subagent/acpx transcripts.
// Never lets bearer tokens, API keys, JWTs, private keys, or secret env values leak into UI responses.
export function scrubSecrets(input: string, extraSecrets?: readonly string[]): string {
  if (!input) return input
  let out = input

  if (extraSecrets) {
    for (const secret of extraSecrets) {
      if (secret) {
        out = out.split(secret).join('[REDACTED_TOKEN]')
      }
    }
  }

  // PEM private key blocks (single-line or multi-line)
  out = out.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    '[REDACTED_PRIVATE_KEY]',
  )

  // Bearer tokens
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]')

  // JWTs (3 dot-separated base64url segments starting with eyJ)
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')

  // Common API keys & access tokens
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|sk-or-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED_API_KEY]')
  out = out.replace(/\b(ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})\b/g, '[REDACTED_TOKEN]')
  out = out.replace(/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED_TOKEN]')
  out = out.replace(/\b(AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED_API_KEY]')
  out = out.replace(/\b(AKIA[0-9A-Z]{16})\b/g, '[REDACTED_AWS_KEY]')

  // Sensitive KEY=VALUE env assignments
  out = out.replace(
    /\b([A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|CLIENT_SECRET)[A-Z0-9_]*)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    '$1=[REDACTED]',
  )

  // JSON-formatted credential fields (e.g. "password": "...", "apiKey": "...")
  out = out.replace(
    /("(?:password|passwd|secret|token|api_key|apiKey|access_token|accessToken|private_key|privateKey|client_secret|clientSecret)"\s*:\s*")((?:\\.|[^"\\])*)(")/gi,
    '$1[REDACTED]$3',
  )

  return out
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])
const CLUSTER_SUFFIXES = ['.svc', '.svc.cluster.local']

function resolveLoopEngineUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.LOOP_ENGINE_API_URL?.trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password || parsed.search || parsed.hash) return null
    const host = parsed.hostname.toLowerCase()
    if (!host) return null
    const allowed =
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' &&
        (LOOPBACK_HOSTS.has(host) ||
          host === 'loop-engine' ||
          CLUSTER_SUFFIXES.some((suffix) => host.endsWith(suffix))))
    if (!allowed) return null
    return parsed.origin
  } catch {
    return null
  }
}

function summarizeProvenance(items: { provenance: ScreenProvenance }[]): ProvenanceSummary {
  const summary: ProvenanceSummary = { measured_live: 0, offline: 0, unmeasured: 0 }
  for (const item of items) {
    summary[item.provenance] += 1
  }
  return summary
}

function sanitizePreviewLines(lines: unknown, extraSecrets?: readonly string[]): string[] {
  if (!Array.isArray(lines)) return []
  return lines
    .filter((line): line is string => typeof line === 'string')
    .slice(-12)
    .map((line) => scrubSecrets(line, extraSecrets).slice(0, 240))
}

function normalizeControlMode(raw: unknown): ScreenControlMode {
  return raw === 'takeover_ready' ? 'takeover_ready' : 'view_only'
}

function loopEngineHeaders(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  const token = readBearerToken(env)
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

export interface ScreenSourceAdapter {
  id: string
  probe: (
    baseUrl: string | null,
    fetcher: typeof fetch,
    env: Record<string, string | undefined>,
  ) => Promise<ScreenTile[]>
}

const defaultAgyStatusAdapter: ScreenSourceAdapter = {
  id: 'agy-status',
  async probe(baseUrl, fetcher, env) {
    if (!baseUrl) {
      return []
    }
    const res = await fetcher(`${baseUrl}/api/v1/harnesses/agy/status`, {
      method: 'GET',
      headers: loopEngineHeaders(env),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      throw new Error(`upstream_${res.status}`)
    }
    const data = (await res.json()) as Record<string, unknown>
    const connected = data.status === 'connected' || data.status === 'cli_available'
    const isMeasured = data.measured === true
    if (!connected && !isMeasured) {
      return []
    }
    const configuredToken = readBearerToken(env)
    const extraSecrets = configuredToken ? [configuredToken] : undefined
    const now = new Date().toISOString()
    const summary =
      data.usage && typeof data.usage === 'object' && typeof (data.usage as Record<string, unknown>).summary === 'string'
        ? scrubSecrets(String((data.usage as Record<string, unknown>).summary), extraSecrets)
        : 'Harness status reported.'
    const tileStatus: ScreenStatus =
      connected && isMeasured ? 'live' : connected ? 'unmeasured' : 'offline'
    const tileProvenance: ScreenProvenance =
      connected && isMeasured ? 'measured_live' : connected ? 'unmeasured' : 'offline'
    const reason =
      typeof data.reason === 'string'
        ? scrubSecrets(data.reason, extraSecrets)
        : connected && isMeasured
          ? undefined
          : 'not_connected'
    const agyTile: ScreenTile = {
      id: 'tile-agy-terminal',
      agentId: 'orchestrator',
      agentName: 'Antigravity Runner',
      role: 'Coordinator',
      laneLabel: typeof data.worker_id === 'string' ? scrubSecrets(data.worker_id, extraSecrets) : 'agy-main',
      sourceKind: 'terminal_pty',
      status: tileStatus,
      provenance: tileProvenance,
      controlMode: normalizeControlMode(data.control_mode),
      host: 'loop-engine',
      target: 'pty/agy-orchestrator',
      contextFillPct: null,
      previewLines: sanitizePreviewLines(
        [
          `status: ${typeof data.status === 'string' ? scrubSecrets(data.status, extraSecrets) : 'unknown'}`,
          summary,
        ],
        extraSecrets,
      ),
      lastUpdated: now,
      ...(reason ? { reason } : {}),
    }
    return [agyTile]
  },
}

const SCREEN_PROVIDER_IDS = new Set(['ttyd-terminal', 'neko-browser', 'novnc-desktop', 'rex'])

function sourceKindForProvider(packId: string, rawKind?: unknown): ScreenSourceKind {
  if (
    rawKind === 'terminal_pty' ||
    rawKind === 'browser' ||
    rawKind === 'desktop_vnc' ||
    rawKind === 'rex_pane' ||
    rawKind === 'acpx_stream'
  ) {
    return rawKind
  }
  const lower = packId.toLowerCase()
  if (lower.includes('neko')) return 'browser'
  if (lower.includes('novnc') || lower.includes('vnc')) return 'desktop_vnc'
  if (lower.includes('rex')) return 'rex_pane'
  return 'terminal_pty'
}

function defaultTrustZoneForProvider(packId: string): string {
  const lower = packId.toLowerCase()
  if (lower === 'rex' || lower.includes('rex-')) return 'zone-2-control-plane'
  if (lower.includes('ttyd') || lower.includes('neko') || lower.includes('novnc')) return 'zone-1-agent-box'
  return 'unassigned'
}

function isActiveSessionRecord(record: Record<string, unknown>): boolean {
  if (record.active === true || record.session_active === true) return true
  const s = typeof record.status === 'string' ? record.status.toLowerCase() : ''
  return s === 'live' || s === 'active' || s === 'running'
}

export const defaultScreenPacksAdapter: ScreenSourceAdapter = {
  id: 'screen-packs',
  async probe(baseUrl, fetcher, env) {
    if (!baseUrl) return []
    const res = await fetcher(`${baseUrl}/api/v1/packs/widgets`, {
      method: 'GET',
      headers: loopEngineHeaders(env),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (res.status === 404) return []
    if (!res.ok) {
      throw new Error(`upstream_${res.status}`)
    }
    const payload = (await res.json()) as unknown
    const rawPacks = Array.isArray(payload)
      ? payload
      : payload && typeof payload === 'object'
        ? Array.isArray((payload as Record<string, unknown>).packs)
          ? ((payload as Record<string, unknown>).packs as unknown[])
          : Array.isArray((payload as Record<string, unknown>).items)
            ? ((payload as Record<string, unknown>).items as unknown[])
            : null
        : null
    if (!rawPacks) return []

    const configuredToken = readBearerToken(env)
    const extraSecrets = configuredToken ? [configuredToken] : undefined
    const now = new Date().toISOString()
    const tiles: ScreenTile[] = []

    for (const item of rawPacks) {
      if (!item || typeof item !== 'object') continue
      const pack = item as Record<string, unknown>
      const packId =
        typeof pack.id === 'string'
          ? pack.id
          : typeof pack.pack_id === 'string'
            ? pack.pack_id
            : ''
      if (!packId) continue
      const coreSlot =
        typeof pack.core_slot === 'string'
          ? pack.core_slot
          : typeof pack.slot === 'string'
            ? pack.slot
            : ''
      if (coreSlot !== 'screen-provider' && !SCREEN_PROVIDER_IDS.has(packId)) continue

      const telemetry =
        pack.telemetry && typeof pack.telemetry === 'object'
          ? (pack.telemetry as Record<string, unknown>)
          : null
      const telemetryHasSession =
        telemetry !== null &&
        (telemetry.active === true ||
          telemetry.session_active === true ||
          (typeof telemetry.embed_url === 'string' && telemetry.embed_url.trim().length > 0))

      const sessionsRaw = Array.isArray(pack.sessions) ? pack.sessions : null
      const activeSessions: Array<Record<string, unknown>> = sessionsRaw
        ? sessionsRaw.filter(
            (s): s is Record<string, unknown> =>
              Boolean(s && typeof s === 'object' && isActiveSessionRecord(s as Record<string, unknown>)),
          )
        : telemetryHasSession && telemetry
          ? [
              {
                ...telemetry,
                title: typeof pack.name === 'string' ? pack.name : packId,
                preview_lines:
                  typeof telemetry.summary === 'string'
                    ? [telemetry.summary]
                    : [`provider: ${packId}`, `status: ${String(telemetry.status ?? 'live')}`],
              },
            ]
          : isActiveSessionRecord(pack)
            ? [pack]
            : []

      if (activeSessions.length === 0) continue

      const trustZone = scrubSecrets(
        typeof pack.trust_zone === 'string'
          ? pack.trust_zone
          : typeof pack.trustZone === 'string'
            ? pack.trustZone
            : defaultTrustZoneForProvider(packId),
        extraSecrets,
      )
      const providerPack = scrubSecrets(packId, extraSecrets)

      for (let idx = 0; idx < activeSessions.length; idx++) {
        const s = activeSessions[idx]
        const sessionId =
          typeof s.session_id === 'string'
            ? scrubSecrets(s.session_id, extraSecrets)
            : typeof s.id === 'string'
              ? scrubSecrets(s.id, extraSecrets)
              : `${providerPack}-${idx + 1}`
        const isMeasured =
          s.measured === true ||
          (typeof s.checked_at === 'string' && s.checked_at.length > 0) ||
          (typeof s.measured_at === 'string' && s.measured_at.length > 0) ||
          (s.measured === undefined && (pack.measured === true || telemetryHasSession))
        const embedCandidate =
          typeof s.embed_url === 'string'
            ? s.embed_url
            : typeof s.embedUrl === 'string'
              ? s.embedUrl
              : typeof pack.embed_url === 'string'
                ? pack.embed_url
                : null
        const previewSource = Array.isArray(s.preview_lines)
          ? s.preview_lines
          : Array.isArray(pack.preview_lines)
            ? pack.preview_lines
            : [`provider: ${providerPack}`, `zone: ${trustZone}`]

        tiles.push({
          id: `tile-${providerPack}-${sessionId}`,
          agentId: typeof s.agent_id === 'string' ? scrubSecrets(s.agent_id, extraSecrets) : providerPack,
          agentName:
            typeof s.agent_name === 'string'
              ? scrubSecrets(s.agent_name, extraSecrets)
              : typeof s.title === 'string'
                ? scrubSecrets(s.title, extraSecrets)
                : typeof pack.title === 'string'
                  ? scrubSecrets(pack.title, extraSecrets)
                  : providerPack,
          role: typeof s.role === 'string' ? scrubSecrets(s.role, extraSecrets) : 'Screen Provider',
          laneLabel:
            typeof s.lane_label === 'string'
              ? scrubSecrets(s.lane_label, extraSecrets)
              : typeof s.label === 'string'
                ? scrubSecrets(s.label, extraSecrets)
                : sessionId,
          sourceKind: sourceKindForProvider(providerPack, s.source_kind ?? pack.source_kind),
          status: isMeasured ? 'live' : 'unmeasured',
          provenance: isMeasured ? 'measured_live' : 'unmeasured',
          controlMode: normalizeControlMode(s.control_mode ?? pack.control_mode),
          host: typeof s.host === 'string' ? scrubSecrets(s.host, extraSecrets) : 'loop-engine',
          target: typeof s.target === 'string' ? scrubSecrets(s.target, extraSecrets) : `${providerPack}/${sessionId}`,
          contextFillPct: null,
          previewLines: sanitizePreviewLines(previewSource, extraSecrets),
          lastUpdated: typeof s.updated_at === 'string' ? scrubSecrets(s.updated_at, extraSecrets) : now,
          providerPack,
          trustZone,
          embedUrl: isSafeEmbedUrl(embedCandidate),
        })
      }
    }

    return tiles
  },
}

export async function probeScreenWall(options?: {
  env?: Record<string, string | undefined>
  fetcher?: typeof fetch
  adapters?: ScreenSourceAdapter[]
  source?: string | null
  agent?: string | null
}): Promise<ScreenWallResponse> {
  const env = options?.env ?? process.env
  const baseUrl = resolveLoopEngineUrl(env)
  const fetcher = options?.fetcher ?? fetch
  const adapters = options?.adapters ?? [defaultAgyStatusAdapter, defaultScreenPacksAdapter]
  const measured_at = new Date().toISOString()

  if (!baseUrl && !options?.adapters) {
    return {
      status: 'offline',
      measured_at,
      provenance_summary: { measured_live: 0, offline: 0, unmeasured: 0 },
      total: 0,
      tiles: [],
      reason: 'loop_control_not_configured',
    }
  }

  const settled = await Promise.allSettled(adapters.map((a) => a.probe(baseUrl, fetcher, env)))
  let tiles: ScreenTile[] = []
  let hadFailure = false
  let failureReason: string | undefined

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      tiles.push(...result.value)
    } else {
      hadFailure = true
      const msg = result.reason instanceof Error ? result.reason.message : ''
      const name = result.reason instanceof Error ? result.reason.name : ''
      if (!failureReason && /^upstream_\d{3}$/.test(msg)) {
        failureReason = msg
      } else if (!failureReason && (name === 'TimeoutError' || name === 'AbortError')) {
        failureReason = 'loop_api_timeout'
      }
    }
  }

  if (options?.source && options.source !== 'all') {
    tiles = tiles.filter((t) => t.sourceKind === options.source)
  }
  if (options?.agent) {
    const q = options.agent.trim().toLowerCase()
    tiles = tiles.filter((t) => t.agentId.toLowerCase() === q || t.agentName.toLowerCase().includes(q))
  }

  const provenance_summary = summarizeProvenance(tiles)
  const status: ScreenWallResponse['status'] =
    provenance_summary.measured_live > 0
      ? hadFailure || provenance_summary.offline > 0
        ? 'degraded'
        : 'ok'
      : tiles.length > 0
        ? 'degraded'
        : hadFailure
          ? 'offline'
          : 'idle'

  return {
    status,
    measured_at,
    provenance_summary,
    total: tiles.length,
    tiles,
    ...(baseUrl
      ? hadFailure
        ? { reason: failureReason ?? 'loop_api_unreachable' }
        : tiles.length === 0
          ? { reason: 'no_workers' }
          : {}
      : { reason: 'loop_control_not_configured' }),
  }
}

export function sanitizeSubagentMessage(
  raw: unknown,
  index: number,
  extraSecrets?: readonly string[],
): SubagentMessage {
  const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const role =
    m.role === 'user' || m.role === 'assistant' || m.role === 'tool' || m.role === 'system'
      ? m.role
      : 'assistant'
  const rawText = typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : ''
  return {
    id: typeof m.id === 'string' ? scrubSecrets(m.id, extraSecrets) : `msg-${index}`,
    role,
    author: typeof m.author === 'string' ? scrubSecrets(m.author, extraSecrets) : role,
    timestamp: typeof m.timestamp === 'string' ? scrubSecrets(m.timestamp, extraSecrets) : null,
    text: scrubSecrets(rawText, extraSecrets),
    ...(typeof m.toolName === 'string' ? { toolName: scrubSecrets(m.toolName, extraSecrets) } : {}),
  }
}

export async function probeSubagentChatFeed(options?: {
  env?: Record<string, string | undefined>
  fetcher?: typeof fetch
  agent?: string | null
}): Promise<SubagentChatFeedResponse> {
  const env = options?.env ?? process.env
  const baseUrl = resolveLoopEngineUrl(env)
  const fetcher = options?.fetcher ?? fetch
  const measured_at = new Date().toISOString()

  if (!baseUrl) {
    return {
      status: 'offline',
      measured_at,
      provenance_summary: { measured_live: 0, offline: 0, unmeasured: 0 },
      count: 0,
      streams: [],
      reason: 'loop_control_not_configured',
    }
  }

  try {
    const res = await fetcher(`${baseUrl}/api/v1/harnesses/agy/conversations`, {
      method: 'GET',
      headers: loopEngineHeaders(env),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      return {
        status: 'offline',
        measured_at,
        provenance_summary: { measured_live: 0, offline: 0, unmeasured: 0 },
        count: 0,
        streams: [],
        reason: `upstream_${res.status}`,
      }
    }
    const data = (await res.json()) as Record<string, unknown>
    const rawConversations = Array.isArray(data.conversations) ? data.conversations : []
    const measured = data.measured === true
    const configuredToken = readBearerToken(env)
    const extraSecrets = configuredToken ? [configuredToken] : undefined
    let streams: SubagentStream[] = rawConversations
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string'))
      .map((item) => {
        const rawMessages = Array.isArray(item.messages) ? item.messages : []
        const messages = rawMessages.map((msg, idx) => sanitizeSubagentMessage(msg, idx, extraSecrets))
        const rawStatus = typeof item.status === 'string' ? item.status : 'idle'
        const status: SubagentStatus = !measured
          ? 'unmeasured'
          : rawStatus === 'running' || rawStatus === 'active'
            ? 'running'
            : rawStatus === 'offline'
              ? 'offline'
              : 'idle'
        return {
          id: scrubSecrets(String(item.id), extraSecrets),
          parentAgentId: typeof item.parent_agent_id === 'string' ? scrubSecrets(item.parent_agent_id, extraSecrets) : 'orchestrator',
          parentAgentName: typeof item.parent_agent_name === 'string' ? scrubSecrets(item.parent_agent_name, extraSecrets) : 'Orchestrator',
          subagentName: typeof item.title === 'string' ? scrubSecrets(item.title, extraSecrets) : scrubSecrets(String(item.id), extraSecrets),
          source: item.source === 'acpx' || item.source === 'rex' || item.source === 'loop_engine' ? item.source : 'agy',
          status,
          provenance: !measured ? 'unmeasured' : status === 'offline' ? 'offline' : 'measured_live',
          model: typeof item.model === 'string' ? scrubSecrets(item.model, extraSecrets) : 'unspecified',
          updatedAt: typeof item.updated_at === 'string' ? scrubSecrets(item.updated_at, extraSecrets) : null,
          messageCount: typeof item.message_count === 'number' && Number.isFinite(item.message_count)
            ? item.message_count
            : messages.length,
          messages,
        }
      })

    if (options?.agent) {
      const q = options.agent.trim().toLowerCase()
      streams = streams.filter(
        (s) => s.parentAgentId.toLowerCase() === q || s.subagentName.toLowerCase().includes(q),
      )
    }

    const provenance_summary = summarizeProvenance(streams)
    return {
      status: provenance_summary.measured_live > 0 ? 'ok' : 'degraded',
      measured_at,
      provenance_summary,
      count: streams.length,
      streams,
    }
  } catch {
    return {
      status: 'offline',
      measured_at,
      provenance_summary: { measured_live: 0, offline: 0, unmeasured: 0 },
      count: 0,
      streams: [],
      reason: 'loop_api_unreachable',
    }
  }
}
