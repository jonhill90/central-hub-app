// W32-S1 (SPEC-0095, D-0021): Multi-Screen Agent Wall & Inspectable Subagent / acpx Chat Feed.
// Read-only peek layer with strict secret scrubbing, bounded timeouts, and honest provenance.

import { readBearerToken } from './loop-control'
import {
  inferProviderLabel,
  inferScreenMode,
  isSafeEmbedUrl,
  isScreenMode,
  SCREEN_MODES,
  type ScreenMode,
  type ScreenSourceKind,
} from './screen-wall-helpers'

export {
  inferProviderLabel,
  inferScreenMode,
  isSafeEmbedUrl,
  isScreenMode,
  SCREEN_MODES,
  type ScreenMode,
  type ScreenSourceKind,
}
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
  mode?: ScreenMode
  session_active?: boolean
  status: ScreenStatus
  provenance: ScreenProvenance
  controlMode: ScreenControlMode
  host: string
  target: string
  contextFillPct: number | null
  previewLines: string[]
  lastUpdated: string | null
  providerPack?: string
  provider?: string
  trustZone?: string
  trust_zone?: string
  embedUrl?: string | null
  embed_url?: string | null
  reason?: string
  /** Round trip of this wall load's HTTP probe of the embed URL; absent when nothing was probed. */
  latencyMs?: number
}

export function normalizeScreenTile(tile: ScreenTile): ScreenTile {
  const mode = inferScreenMode(tile)
  const provider = tile.provider ?? inferProviderLabel(tile)
  const trustZone = tile.trustZone ?? tile.trust_zone ?? 'unassigned'
  const safeEmbed = isSafeEmbedUrl(tile.embedUrl ?? tile.embed_url ?? null)
  const sessionActive =
    typeof tile.session_active === 'boolean' ? tile.session_active : tile.status === 'live'
  return {
    ...tile,
    mode,
    session_active: sessionActive,
    provider,
    trustZone,
    trust_zone: trustZone,
    embedUrl: safeEmbed,
    embed_url: safeEmbed,
  }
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
    const lt =
      data.live_telemetry && typeof data.live_telemetry === 'object'
        ? (data.live_telemetry as Record<string, unknown>)
        : null
    const liveTelemetryFresh = lt !== null && lt.fresh === true && lt.status === 'live'
    if (!connected && !isMeasured && !liveTelemetryFresh) {
      return []
    }
    const configuredToken = readBearerToken(env)
    const extraSecrets = configuredToken ? [configuredToken] : undefined
    const now = new Date().toISOString()
    if (liveTelemetryFresh && !(connected && isMeasured)) {
      const workerId = scrubSecrets(String(lt.worker_id || 'agent-box'), extraSecrets)
      const ltSummary = scrubSecrets(String(lt.summary || 'agy CLI ready'), extraSecrets)
      const metaParts: string[] = []
      if (typeof lt.latency_ms === 'number' && Number.isFinite(lt.latency_ms)) {
        metaParts.push(`latency: ${Math.max(0, Math.round(lt.latency_ms))}ms`)
      }
      if (typeof lt.age_seconds === 'number' && Number.isFinite(lt.age_seconds)) {
        metaParts.push(`age: ${Math.max(0, Math.round(lt.age_seconds))}s`)
      }
      const agyTile: ScreenTile = {
        id: 'tile-agy-terminal',
        agentId: 'orchestrator',
        agentName: 'Antigravity Runner',
        role: 'Coordinator',
        laneLabel: workerId,
        sourceKind: 'terminal_pty',
        status: 'live',
        provenance: 'measured_live',
        controlMode: normalizeControlMode(data.control_mode),
        host: workerId,
        target: 'pty/agy-orchestrator',
        contextFillPct: null,
        previewLines: sanitizePreviewLines(
          metaParts.length > 0 ? [`status: live`, ltSummary, metaParts.join(' · ')] : [`status: live`, ltSummary],
          extraSecrets,
        ),
        lastUpdated: now,
      }
      return [agyTile]
    }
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

const SCREEN_PROVIDER_IDS = new Set(['ttyd-terminal', 'neko-browser', 'novnc-desktop', 'rex', 'app-preview'])

function sourceKindForProvider(packId: string, rawKind?: unknown): ScreenSourceKind {
  if (
    rawKind === 'terminal_pty' ||
    rawKind === 'browser' ||
    rawKind === 'desktop_vnc' ||
    rawKind === 'rex_pane' ||
    rawKind === 'acpx_stream' ||
    rawKind === 'app_preview'
  ) {
    return rawKind
  }
  const lower = packId.toLowerCase()
  if (lower.includes('neko') || lower.includes('playwright')) return 'browser'
  if (lower.includes('novnc') || lower.includes('vnc')) return 'desktop_vnc'
  if (lower.includes('rex')) return 'rex_pane'
  if (lower.includes('app-preview')) return 'app_preview'
  return 'terminal_pty'
}

function defaultTrustZoneForProvider(packId: string): string {
  const lower = packId.toLowerCase()
  if (lower === 'rex' || lower.includes('rex-')) return 'zone-2-control-plane'
  if (lower.includes('ttyd') || lower.includes('neko') || lower.includes('novnc')) return 'zone-1-agent-box'
  return 'unassigned'
}

function isActiveSessionRecord(record: Record<string, unknown>): boolean {
  if (record.session_active === false || record.active === false) return false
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
        telemetry.session_active !== false &&
        telemetry.active !== false &&
        (telemetry.active === true ||
          telemetry.session_active === true ||
          (telemetry.status === 'live' &&
            typeof telemetry.embed_url === 'string' &&
            telemetry.embed_url.trim().length > 0))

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

function sourceKindForBox(box: Record<string, unknown>): ScreenSourceKind {
  if (
    box.source_kind === 'terminal_pty' ||
    box.source_kind === 'browser' ||
    box.source_kind === 'desktop_vnc' ||
    box.source_kind === 'app_preview'
  ) {
    return box.source_kind
  }
  const hint = `${String(box.command_summary ?? '')} ${String(box.agent_id ?? '')} ${String(box.target ?? '')} ${String(box.box_watch ?? '')}`.toLowerCase()
  if (hint.includes('playwright') || hint.includes('neko') || hint.includes('browser')) return 'browser'
  if (hint.includes('novnc') || hint.includes('vnc') || hint.includes('desktop')) return 'desktop_vnc'
  if (hint.includes('app-preview') || hint.includes('preview')) return 'app_preview'
  return 'terminal_pty'
}

export const defaultAgentBoxesAdapter: ScreenSourceAdapter = {
  id: 'agent-boxes',
  async probe(baseUrl, fetcher, env) {
    if (!baseUrl) return []
    const res = await fetcher(`${baseUrl}/workbench/boxes?status=running`, {
      method: 'GET',
      headers: loopEngineHeaders(env),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (res.status === 404 || res.status === 503) return []
    if (!res.ok) {
      throw new Error(`upstream_${res.status}`)
    }
    const payload = (await res.json()) as unknown
    const rawBoxes =
      payload && typeof payload === 'object' && Array.isArray((payload as Record<string, unknown>).boxes)
        ? ((payload as Record<string, unknown>).boxes as unknown[])
        : null
    if (!rawBoxes) return []

    const configuredToken = readBearerToken(env)
    const extraSecrets = configuredToken ? [configuredToken] : undefined
    const now = new Date().toISOString()
    const tiles: ScreenTile[] = []

    for (const item of rawBoxes) {
      if (!item || typeof item !== 'object') continue
      const box = item as Record<string, unknown>
      if (box.dry_run === true) continue
      const statusStr = typeof box.status === 'string' ? box.status.toLowerCase() : ''
      if (statusStr !== 'running') continue
      const boxId = typeof box.box_id === 'string' ? scrubSecrets(box.box_id, extraSecrets) : ''
      if (!boxId) continue
      const agentId = typeof box.agent_id === 'string' ? scrubSecrets(box.agent_id, extraSecrets) : boxId
      const sourceKind = sourceKindForBox(box)
      const trustZone = scrubSecrets(
        typeof box.trust_zone === 'string' ? box.trust_zone : 'zone-1-agent-box',
        extraSecrets,
      )
      const watchTarget =
        typeof box.watch_path === 'string' && box.watch_path.trim().length > 0
          ? scrubSecrets(box.watch_path, extraSecrets)
          : `/workbench/boxes/${boxId}/watch`
      const embedCandidate =
        typeof box.embed_url === 'string'
          ? box.embed_url
          : typeof box.watch_url === 'string'
            ? box.watch_url
            : null
      const commandSummary =
        typeof box.command_summary === 'string' ? scrubSecrets(box.command_summary, extraSecrets) : ''
      const previewLines = [
        `box: ${boxId}`,
        `target: ${typeof box.target === 'string' ? scrubSecrets(box.target, extraSecrets) : 'k8s'}`,
        ...(commandSummary ? [`cmd: ${commandSummary}`] : []),
        `watch: ${watchTarget}`,
      ]
      tiles.push({
        id: `tile-box-${boxId}`,
        agentId,
        agentName: typeof box.display_name === 'string' ? scrubSecrets(box.display_name, extraSecrets) : `Agent Box (${agentId})`,
        role: 'Agent-Box Watch',
        laneLabel: boxId,
        sourceKind,
        mode: isScreenMode(box.mode) ? box.mode : inferScreenMode({ sourceKind, id: boxId, target: commandSummary }),
        session_active: true,
        status: 'live',
        provenance: 'measured_live',
        controlMode: normalizeControlMode(box.control_mode),
        host: typeof box.k8s_namespace === 'string' ? scrubSecrets(box.k8s_namespace, extraSecrets) : 'agent-box',
        target: watchTarget,
        contextFillPct: null,
        previewLines: sanitizePreviewLines(previewLines, extraSecrets),
        lastUpdated:
          typeof box.updated_at === 'string'
            ? scrubSecrets(box.updated_at, extraSecrets)
            : typeof box.started_at === 'string'
              ? scrubSecrets(box.started_at, extraSecrets)
              : now,
        providerPack: typeof box.provider_pack === 'string' ? scrubSecrets(box.provider_pack, extraSecrets) : 'agent-box-watch',
        provider: typeof box.provider === 'string' ? scrubSecrets(box.provider, extraSecrets) : 'agent-box',
        trustZone,
        trust_zone: trustZone,
        embedUrl: isSafeEmbedUrl(embedCandidate),
        embed_url: isSafeEmbedUrl(embedCandidate),
      })
    }

    return tiles
  },
}

export const MAX_CONFIGURED_SCREENS = 4
const EMBED_PROBE_TIMEOUT_MS = 3000
const MODE_SOURCE: Record<ScreenMode, ScreenSourceKind> = {
  terminal: 'terminal_pty',
  browser: 'browser',
  desktop: 'desktop_vnc',
  app: 'app_preview',
}

interface ScreenFeed {
  url: string
  label: string
  mode: string
  id?: string
  lane?: string
  provider?: string
  /** Server-only reachability target. Never copied onto a tile, which is what the browser receives. */
  probeUrl?: string
}

/**
 * HUB_LIVE_SCREENS_JSON is a JSON array of {embedUrl|url|embed_url, agentName|label|name, laneLabel|lane, mode, id,
 * provider, probeUrl|probe_url}, or CSV entries "url,label,mode" split by ';' or lines.
 */
function parseFeedList(raw: string): ScreenFeed[] {
  const first = (...values: unknown[]) => {
    for (const v of values) if (typeof v === 'string' && v.trim()) return v.trim()
    return ''
  }
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) return []
      return parsed
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .map((e) => ({
          url: first(e.embedUrl, e.url, e.embed_url),
          label: first(e.agentName, e.label, e.name),
          mode: first(e.mode),
          id: first(e.id),
          lane: first(e.laneLabel, e.lane),
          provider: first(e.provider),
          probeUrl: first(e.probeUrl, e.probe_url),
        }))
    } catch {
      return []
    }
  }
  return raw.split(/[;\n]/).map((entry) => {
    const [url = '', label = '', mode = ''] = entry.split(',').map((part) => part.trim())
    return { url, label, mode }
  })
}

/** Tile ids built by the adapters carry meaning (tile-box- opens a box terminal), so a feed may not claim one. */
function configuredTileId(raw: string | undefined, slot: number, taken: Set<string>): string {
  const ok = raw && /^[A-Za-z0-9._-]{1,64}$/.test(raw) && !/^tile-(box|env|agy)-/.test(raw) && scrubSecrets(raw) === raw
  const id = ok && !taken.has(raw) ? raw : `tile-env-${slot}`
  taken.add(id)
  return id
}

/**
 * A URL only this server fetches: https anywhere, or http to loopback, a single-label or *.svc[.cluster.local] service
 * name, or a private IPv4 (ClusterIP) address. No credentials, no link-local or cloud metadata address.
 */
export function isSafeProbeUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw.trim())
    if (parsed.username || parsed.password) return null
    const host = parsed.hostname.toLowerCase()
    if (!host || host.startsWith('169.254.') || host.startsWith('[fe80:') || host === 'metadata' || host === 'metadata.google.internal') {
      return null
    }
    if (parsed.protocol === 'https:') return parsed.toString()
    if (parsed.protocol !== 'http:') return null
    const internal =
      LOOPBACK_HOSTS.has(host) ||
      /^[a-z]([a-z0-9-]*[a-z0-9])?$/.test(host) ||
      CLUSTER_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
      /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host)
    return internal ? parsed.toString() : null
  } catch {
    return null
  }
}

/** A probe target inside the cluster or on this machine, which the front door may proxy to. */
function isInternalProbeUrl(url: string): boolean {
  const host = new URL(url).hostname.toLowerCase()
  return (
    LOOPBACK_HOSTS.has(host) ||
    /^[a-z]([a-z0-9-]*[a-z0-9])?$/.test(host) ||
    CLUSTER_SUFFIXES.some((suffix) => host.endsWith(suffix)) ||
    /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host)
  )
}

/** The same-origin address a browser frames for a proxied feed; null for modes the proxy does not serve. */
function proxiedEmbedUrl(id: string, mode: ScreenMode): string | null {
  if (mode === 'terminal') return `/live-screens/${id}/`
  if (mode === 'app') return null
  return `/live-screens/${id}/vnc.html?autoconnect=true&resize=scale&path=live-screens/${id}/websockify`
}

/**
 * The operator's own screen feeds: HUB_LIVE_SCREENS_JSON first, then HUB_SCREEN_1..4_URL/_LABEL/_MODE, at most four.
 * Empty by default. An unsafe URL keeps its tile, offline and without the URL, so the mistake can be seen.
 * probeUrls maps a tile's id to its server-only probe target, so feeds that share an embed URL are probed apart.
 */
function configuredScreens(env: Record<string, string | undefined>): { tiles: ScreenTile[]; probeUrls: Map<string, string> } {
  const probeUrls = new Map<string, string>()
  const takenIds = new Set<string>()
  const feeds = parseFeedList(env.HUB_LIVE_SCREENS_JSON?.trim() ?? '')
  for (let n = 1; n <= MAX_CONFIGURED_SCREENS; n++) {
    feeds.push({
      url: env[`HUB_SCREEN_${n}_URL`]?.trim() ?? '',
      label: env[`HUB_SCREEN_${n}_LABEL`]?.trim() ?? '',
      mode: env[`HUB_SCREEN_${n}_MODE`]?.trim() ?? '',
    })
  }
  const tiles = feeds
    .filter((feed) => feed.url || feed.probeUrl)
    .slice(0, MAX_CONFIGURED_SCREENS)
    .map((feed, index) => {
      const slot = index + 1
      const rawMode = feed.mode.toLowerCase()
      const mode: ScreenMode = isScreenMode(rawMode) ? rawMode : 'desktop'
      const embed = isSafeEmbedUrl(feed.url)
      const probe = isSafeProbeUrl(feed.probeUrl)
      const badProbe = Boolean(feed.probeUrl) && !probe
      const provider = feed.provider ? scrubSecrets(feed.provider).slice(0, 40) : ''
      const label = scrubSecrets(feed.label || `Screen ${slot}`).slice(0, 80)
      const id = configuredTileId(feed.id, slot, takenIds)
      // With an internal probeUrl and its own id, the browser frames the hub's proxy. A display URL that is present
      // must still be safe, so that a mistake in it stays visible.
      const proxied =
        probe && isInternalProbeUrl(probe) && id === feed.id && /^[a-z0-9-]{1,32}$/.test(id) && (!feed.url || embed)
          ? proxiedEmbedUrl(id, mode)
          : null
      const safe = badProbe ? null : (proxied ?? embed)
      if (safe && probe) probeUrls.set(id, probe)
      return normalizeScreenTile({
        id,
        agentId: `screen-${slot}`,
        agentName: label,
        role: 'Configured screen',
        laneLabel: feed.lane ? scrubSecrets(feed.lane).slice(0, 80) : `screen-${slot}`,
        sourceKind: MODE_SOURCE[mode],
        mode,
        session_active: Boolean(safe),
        status: safe ? 'unmeasured' : 'offline',
        provenance: safe ? 'unmeasured' : 'offline',
        controlMode: 'view_only',
        host: 'configured',
        target: `screen/${slot}`,
        contextFillPct: null,
        previewLines: safe
          ? []
          : [
              badProbe
                ? 'Probe URL rejected: use https, or http to loopback or a cluster address, with no user name or password.'
                : 'URL rejected: use https, or http on loopback, with no user name or password.',
            ],
        lastUpdated: null,
        providerPack: provider || 'configured',
        ...(provider ? { provider } : {}),
        trustZone: 'unassigned',
        embedUrl: safe,
        ...(safe ? {} : { reason: badProbe ? 'unsafe_probe_url' : 'unsafe_embed_url' }),
      })
    })
  return { tiles, probeUrls }
}

export function readConfiguredScreens(env: Record<string, string | undefined> = process.env): ScreenTile[] {
  return configuredScreens(env).tiles
}

/**
 * One GET from this server of probeUrl when the feed has one, else of the embed URL. Only 2xx and 3xx (not followed)
 * are live; any other status, an error or 3 s without an answer is offline. It does not prove that the page inside is
 * drawing frames.
 */
export async function probeEmbedReachability(
  tile: ScreenTile,
  fetcher: typeof fetch = fetch,
  probeUrl?: string,
): Promise<ScreenTile> {
  const embed = isSafeEmbedUrl(tile.embedUrl ?? tile.embed_url)
  if (!embed || tile.session_active === false) return tile
  const url = isSafeProbeUrl(probeUrl) ?? embed
  const started = Date.now()
  let reason = 'embed_unreachable'
  try {
    const res = await fetcher(url, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(EMBED_PROBE_TIMEOUT_MS),
    })
    // A stream never ends, so drop the body once the status is known.
    await res.body?.cancel().catch(() => {})
    if (res.status >= 200 && res.status < 400) {
      const { reason: _cleared, ...rest } = tile
      return {
        ...rest,
        status: 'live',
        provenance: 'measured_live',
        session_active: true,
        latencyMs: Math.max(0, Date.now() - started),
        lastUpdated: new Date().toISOString(),
      }
    }
    reason = `embed_http_${res.status}`
  } catch {
    /* reason stays embed_unreachable */
  }
  return { ...tile, status: 'offline', provenance: 'offline', reason }
}

export async function probeScreenWall(options?: {
  env?: Record<string, string | undefined>
  fetcher?: typeof fetch
  adapters?: ScreenSourceAdapter[]
  source?: string | null
  mode?: string | null
  agent?: string | null
}): Promise<ScreenWallResponse> {
  const env = options?.env ?? process.env
  const baseUrl = resolveLoopEngineUrl(env)
  const fetcher = options?.fetcher ?? fetch
  const adapters = options?.adapters ?? [defaultAgyStatusAdapter, defaultScreenPacksAdapter, defaultAgentBoxesAdapter]
  const measured_at = new Date().toISOString()

  const { tiles: configured, probeUrls } = configuredScreens(env)

  if (!baseUrl && !options?.adapters && configured.length === 0) {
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
      tiles.push(...result.value.map(normalizeScreenTile))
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

  // A feed that loop-engine already reports keeps loop-engine's tile.
  const reported = new Set(tiles.map((t) => t.embedUrl).filter(Boolean))
  tiles.push(...configured.filter((t) => !t.embedUrl || !reported.has(t.embedUrl)))

  if (options?.source && options.source !== 'all') {
    tiles = tiles.filter((t) => t.sourceKind === options.source)
  }
  if (options?.mode && options.mode !== 'all' && isScreenMode(options.mode)) {
    tiles = tiles.filter((t) => (t.mode ?? inferScreenMode(t)) === options.mode)
  }
  if (options?.agent) {
    const q = options.agent.trim().toLowerCase()
    tiles = tiles.filter((t) => t.agentId.toLowerCase() === q || t.agentName.toLowerCase().includes(q))
  }

  // Only configured tiles take a probe target: an upstream tile may carry the same id.
  const own = new Set(configured)
  tiles = await Promise.all(
    tiles.map((t) => probeEmbedReachability(t, fetcher, own.has(t) ? probeUrls.get(t.id) : undefined)),
  )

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
      : configured.length === 0
        ? { reason: 'loop_control_not_configured' }
        : {}),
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
