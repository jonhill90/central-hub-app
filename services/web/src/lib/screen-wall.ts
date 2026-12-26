// W32-S1 (SPEC-0095, D-0021): Multi-Screen Agent Wall & Inspectable Subagent / acpx Chat Feed.
// Read-only peek layer with strict secret scrubbing, bounded timeouts, and honest provenance.

export type ScreenSourceKind = 'terminal_pty' | 'browser' | 'desktop_vnc' | 'rex_pane' | 'acpx_stream'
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
  reason?: string
}

export interface ProvenanceSummary {
  measured_live: number
  offline: number
  unmeasured: number
}

export interface ScreenWallResponse {
  status: 'ok' | 'degraded' | 'offline'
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

const TIMEOUT_MS = 2500

// Strict secret scrubber for terminal previews and subagent/acpx transcripts.
// Never lets bearer tokens, API keys, JWTs, private keys, or secret env values leak into UI responses.
export function scrubSecrets(input: string): string {
  if (!input) return input
  let out = input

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

function resolveLoopEngineUrl(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.LOOP_ENGINE_API_URL?.trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    if (parsed.username || parsed.password) return null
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

function sanitizePreviewLines(lines: unknown): string[] {
  if (!Array.isArray(lines)) return []
  return lines
    .filter((line): line is string => typeof line === 'string')
    .slice(-12)
    .map((line) => scrubSecrets(line).slice(0, 240))
}

function normalizeControlMode(raw: unknown): ScreenControlMode {
  return raw === 'takeover_ready' ? 'takeover_ready' : 'view_only'
}

export interface ScreenSourceAdapter {
  id: string
  probe: (baseUrl: string | null, fetcher: typeof fetch) => Promise<ScreenTile[]>
}

const DEFAULT_OFFLINE_TILES: readonly Omit<ScreenTile, 'lastUpdated'>[] = [
  {
    id: 'tile-agy-terminal',
    agentId: 'orchestrator',
    agentName: 'Orchestrator',
    role: 'Coordinator',
    laneLabel: 'agy-main',
    sourceKind: 'terminal_pty',
    status: 'offline',
    provenance: 'offline',
    controlMode: 'view_only',
    host: 'local-runner.example.test',
    target: 'pty/agy-orchestrator',
    contextFillPct: null,
    previewLines: ['No live loop-engine endpoint configured.'],
    reason: 'loop_control_not_configured',
  },
  {
    id: 'tile-acpx-stream',
    agentId: 'builder',
    agentName: 'Builder Lane',
    role: 'Implementation',
    laneLabel: 'acpx-worker',
    sourceKind: 'acpx_stream',
    status: 'unmeasured',
    provenance: 'unmeasured',
    controlMode: 'view_only',
    host: 'local-runner.example.test',
    target: 'acpx/stream',
    contextFillPct: null,
    previewLines: ['Awaiting live acpx stream connection.'],
    reason: 'adapter_unmeasured',
  },
  {
    id: 'tile-browser-peek',
    agentId: 'verifier',
    agentName: 'Browser Verifier',
    role: 'QA',
    laneLabel: 'browser-check',
    sourceKind: 'browser',
    status: 'unmeasured',
    provenance: 'unmeasured',
    controlMode: 'view_only',
    host: 'local-runner.example.test',
    target: 'browser/readonly-peek',
    contextFillPct: null,
    previewLines: ['Browser preview feed not attached.'],
    reason: 'adapter_unmeasured',
  },
  {
    id: 'tile-rex-pane',
    agentId: 'reviewer',
    agentName: 'Rex Console',
    role: 'Multiplexer',
    laneLabel: 'rex-pane-1',
    sourceKind: 'rex_pane',
    status: 'unmeasured',
    provenance: 'unmeasured',
    controlMode: 'view_only',
    host: 'local-runner.example.test',
    target: 'rex/pane-1',
    contextFillPct: null,
    previewLines: ['Rex pane bridge not attached.'],
    reason: 'adapter_unmeasured',
  },
]

const defaultAgyStatusAdapter: ScreenSourceAdapter = {
  id: 'agy-status',
  async probe(baseUrl, fetcher) {
    if (!baseUrl) {
      return DEFAULT_OFFLINE_TILES.map((t) => ({ ...t, lastUpdated: null }))
    }
    const res = await fetcher(`${baseUrl}/api/v1/harnesses/agy/status`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) {
      return DEFAULT_OFFLINE_TILES.map((t) => ({
        ...t,
        status: 'offline',
        provenance: 'offline',
        lastUpdated: null,
        reason: `upstream_${res.status}`,
      }))
    }
    const data = (await res.json()) as Record<string, unknown>
    const connected = data.status === 'connected' || data.status === 'cli_available'
    const isMeasured = data.measured === true
    const now = new Date().toISOString()
    const summary =
      data.usage && typeof data.usage === 'object' && typeof (data.usage as Record<string, unknown>).summary === 'string'
        ? scrubSecrets(String((data.usage as Record<string, unknown>).summary))
        : 'Harness status reported.'
    const tileStatus: ScreenStatus =
      connected && isMeasured ? 'live' : connected ? 'unmeasured' : 'offline'
    const tileProvenance: ScreenProvenance =
      connected && isMeasured ? 'measured_live' : connected ? 'unmeasured' : 'offline'
    const reason =
      typeof data.reason === 'string' ? scrubSecrets(data.reason) : connected && isMeasured ? undefined : 'not_connected'
    const agyTile: ScreenTile = {
      id: 'tile-agy-terminal',
      agentId: 'orchestrator',
      agentName: 'Antigravity Runner',
      role: 'Coordinator',
      laneLabel: 'agy-main',
      sourceKind: 'terminal_pty',
      status: tileStatus,
      provenance: tileProvenance,
      controlMode: normalizeControlMode(data.control_mode),
      host: 'loop-engine.example.test',
      target: 'pty/agy-orchestrator',
      contextFillPct: null,
      previewLines: sanitizePreviewLines([
        `status: ${typeof data.status === 'string' ? scrubSecrets(data.status) : 'unknown'}`,
        summary,
      ]),
      lastUpdated: now,
      ...(reason ? { reason } : {}),
    }
    return [agyTile, ...DEFAULT_OFFLINE_TILES.slice(1).map((t) => ({ ...t, lastUpdated: now }))]
  },
}

export async function probeScreenWall(options?: {
  env?: Record<string, string | undefined>
  fetcher?: typeof fetch
  adapters?: ScreenSourceAdapter[]
  source?: string | null
  agent?: string | null
}): Promise<ScreenWallResponse> {
  const baseUrl = resolveLoopEngineUrl(options?.env)
  const fetcher = options?.fetcher ?? fetch
  const adapters = options?.adapters ?? [defaultAgyStatusAdapter]
  const measured_at = new Date().toISOString()

  const settled = await Promise.allSettled(adapters.map((a) => a.probe(baseUrl, fetcher)))
  let tiles: ScreenTile[] = []
  let hadFailure = false

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      tiles.push(...result.value)
    } else {
      hadFailure = true
    }
  }

  if (tiles.length === 0) {
    tiles = DEFAULT_OFFLINE_TILES.map((t) => ({
      ...t,
      status: 'offline',
      provenance: 'offline',
      lastUpdated: null,
      reason: 'loop_api_unreachable',
    }))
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
      : baseUrl
        ? 'offline'
        : 'offline'

  return {
    status,
    measured_at,
    provenance_summary,
    total: tiles.length,
    tiles,
    ...(baseUrl ? (hadFailure ? { reason: 'loop_api_unreachable' } : {}) : { reason: 'loop_control_not_configured' }),
  }
}

export function sanitizeSubagentMessage(raw: unknown, index: number): SubagentMessage {
  const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const role =
    m.role === 'user' || m.role === 'assistant' || m.role === 'tool' || m.role === 'system'
      ? m.role
      : 'assistant'
  const rawText = typeof m.text === 'string' ? m.text : typeof m.content === 'string' ? m.content : ''
  return {
    id: typeof m.id === 'string' ? scrubSecrets(m.id) : `msg-${index}`,
    role,
    author: typeof m.author === 'string' ? scrubSecrets(m.author) : role,
    timestamp: typeof m.timestamp === 'string' ? scrubSecrets(m.timestamp) : null,
    text: scrubSecrets(rawText),
    ...(typeof m.toolName === 'string' ? { toolName: scrubSecrets(m.toolName) } : {}),
  }
}

export async function probeSubagentChatFeed(options?: {
  env?: Record<string, string | undefined>
  fetcher?: typeof fetch
  agent?: string | null
}): Promise<SubagentChatFeedResponse> {
  const baseUrl = resolveLoopEngineUrl(options?.env)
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
      headers: { Accept: 'application/json' },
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
    let streams: SubagentStream[] = rawConversations
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof (item as Record<string, unknown>).id === 'string'))
      .map((item) => {
        const rawMessages = Array.isArray(item.messages) ? item.messages : []
        const messages = rawMessages.map((msg, idx) => sanitizeSubagentMessage(msg, idx))
        const rawStatus = typeof item.status === 'string' ? item.status : 'idle'
        const status: SubagentStatus = !measured
          ? 'unmeasured'
          : rawStatus === 'running' || rawStatus === 'active'
            ? 'running'
            : rawStatus === 'offline'
              ? 'offline'
              : 'idle'
        return {
          id: scrubSecrets(String(item.id)),
          parentAgentId: typeof item.parent_agent_id === 'string' ? scrubSecrets(item.parent_agent_id) : 'orchestrator',
          parentAgentName: typeof item.parent_agent_name === 'string' ? scrubSecrets(item.parent_agent_name) : 'Orchestrator',
          subagentName: typeof item.title === 'string' ? scrubSecrets(item.title) : scrubSecrets(String(item.id)),
          source: item.source === 'acpx' || item.source === 'rex' || item.source === 'loop_engine' ? item.source : 'agy',
          status,
          provenance: !measured ? 'unmeasured' : status === 'offline' ? 'offline' : 'measured_live',
          model: typeof item.model === 'string' ? scrubSecrets(item.model) : 'unspecified',
          updatedAt: typeof item.updated_at === 'string' ? scrubSecrets(item.updated_at) : null,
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
