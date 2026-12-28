'use client'
import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Clock,
  Layers,
  ListChecks,
  Play,
  Radio,
  RefreshCw,
  Table2,
  Terminal,
  Trash2,
} from 'lucide-react'
import {
  PACK_WIDGET_KINDS,
  clampColSpan,
  normalizePackWidgetKind,
  type HubBlock,
  type PackWidgetKind,
} from '@/lib/hub-workspace-doc'
import type { PackWidgetGroup, PackWidgetsResponse } from '@/lib/studio-presets'
import { Modal } from '@/components/ui/Modal'

interface CachedPacksState {
  source: PackWidgetsResponse['source']
  packs: PackWidgetGroup[]
}

let cachedPacks: CachedPacksState | null = null
let inflightPacks: Promise<CachedPacksState> | null = null

export function resetPackWidgetsCacheForTests() {
  cachedPacks = null
  inflightPacks = null
}

function loadPacksShared(forceFresh = false): Promise<CachedPacksState> {
  if (forceFresh) {
    cachedPacks = null
  } else if (cachedPacks) {
    return Promise.resolve(cachedPacks)
  }
  if (!inflightPacks || forceFresh) {
    const req = fetch(forceFresh ? '/api/v1/packs/widgets?refresh=1' : '/api/v1/packs/widgets', {
      cache: 'no-store',
    })
      .then(async (r) => {
        if (!r.ok) return null
        return (await r.json()) as PackWidgetsResponse
      })
      .then((res) => {
        if (res && Array.isArray(res.packs)) {
          const state: CachedPacksState = {
            source: res.source ?? 'pack-manifests',
            packs: res.packs,
          }
          cachedPacks = state
          return state
        }
        return { source: 'unavailable' as const, packs: [] }
      })
      .catch(() => ({ source: 'unavailable' as const, packs: [] }))
      .finally(() => {
        if (inflightPacks === req) inflightPacks = null
      })
    inflightPacks = req
  }
  return inflightPacks
}

export function usePackWidgetsCatalog(initialPacks?: readonly PackWidgetGroup[]) {
  const [state, setState] = useState<CachedPacksState>(() =>
    initialPacks
      ? { source: 'pack-manifests', packs: [...initialPacks] }
      : cachedPacks ?? { source: 'unavailable', packs: [] },
  )
  const [loading, setLoading] = useState(!initialPacks && !cachedPacks)
  const [refreshing, setRefreshing] = useState(false)

  useEffect(() => {
    if (initialPacks) return
    let active = true
    loadPacksShared(false).then((next) => {
      if (!active) return
      setState(next)
      setLoading(false)
    })
    return () => {
      active = false
    }
  }, [initialPacks])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const next = await loadPacksShared(true)
      setState(next)
      setLoading(false)
      return next
    } finally {
      setRefreshing(false)
    }
  }, [])

  return { ...state, loading, refreshing, refresh }
}

const KIND_ICONS: Record<PackWidgetKind, typeof Activity> = {
  'stat-strip': Layers,
  'status-list': ListChecks,
  'data-table': Table2,
  'log-stream': Terminal,
  timeline: Clock,
  'key-value': Layers,
  'action-bar': Play,
  'live-feed': Radio,
}

export interface PackWidgetEditControls {
  onResize?: (blockId: string, colSpan: number) => void
  onSwapKind?: (blockId: string, kind: PackWidgetKind) => void
  onMove?: (blockId: string, delta: -1 | 1) => void
  onDelete?: (blockId: string) => void
}

export interface NormalizedPackTelemetry {
  status: string
  sourceMode: string
  updatedAt: string | null
  ttlSeconds: number | null
  expiresAt: string | null
  metrics: Record<string, string | number | boolean | null>
  records: Array<Record<string, unknown>>
  events: Array<Record<string, unknown>>
  items: Array<Record<string, unknown>>
  raw: Record<string, unknown> | null
}

export interface TelemetryFreshness {
  isLive: boolean
  isStale: boolean
  label: string
  modeLabel: string
  expiresAtMs: number | null
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asRecordArray(v: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(v)) return []
  return v
    .map((entry) => {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        return entry as Record<string, unknown>
      }
      if (typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean') {
        return { message: String(entry) }
      }
      return null
    })
    .filter((entry): entry is Record<string, unknown> => entry !== null)
}

function asScalarMetrics(v: unknown): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {}
  if (Array.isArray(v)) {
    for (const item of v) {
      const entry = asRecord(item)
      if (!entry) continue
      const label =
        typeof entry.label === 'string' && entry.label.trim()
          ? entry.label.trim()
          : typeof entry.key === 'string' && entry.key.trim()
            ? entry.key.trim()
            : typeof entry.name === 'string' && entry.name.trim()
              ? entry.name.trim()
              : null
      const val = entry.value
      if (
        label &&
        (val === null ||
          typeof val === 'string' ||
          typeof val === 'number' ||
          typeof val === 'boolean')
      ) {
        out[label] = val
      }
    }
    return out
  }
  const rec = asRecord(v)
  if (!rec) return {}
  for (const [k, val] of Object.entries(rec)) {
    if (
      val === null ||
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean'
    ) {
      out[k] = val
    }
  }
  return out
}

export function normalizePackTelemetry(
  livePack?: PackWidgetGroup | null,
  fallbackSource = 'pack-manifests',
): NormalizedPackTelemetry {
  const raw = asRecord(livePack?.telemetry)
  const status = typeof raw?.status === 'string' && raw.status.trim()
    ? raw.status.trim()
    : livePack?.measured
      ? 'live'
      : livePack?.status || 'manifest_ready'
  const sourceMode = typeof raw?.source_mode === 'string' && raw.source_mode.trim()
    ? raw.source_mode.trim()
    : typeof livePack?.mode === 'string' && livePack.mode.trim()
      ? livePack.mode.trim()
      : fallbackSource
  const updatedAt = typeof raw?.updated_at === 'string' && raw.updated_at.trim()
    ? raw.updated_at.trim()
    : null
  const ttlSeconds = typeof raw?.ttl_seconds === 'number' && Number.isFinite(raw.ttl_seconds)
    ? raw.ttl_seconds
    : null
  const expiresAt = typeof raw?.expires_at === 'string' && raw.expires_at.trim()
    ? raw.expires_at.trim()
    : updatedAt && ttlSeconds !== null
      ? new Date(Date.parse(updatedAt) + ttlSeconds * 1000).toISOString()
      : null

  return {
    status,
    sourceMode,
    updatedAt,
    ttlSeconds,
    expiresAt: expiresAt && !expiresAt.startsWith('Invalid') ? expiresAt : null,
    metrics: asScalarMetrics(raw?.metrics),
    records: asRecordArray(raw?.records),
    events: asRecordArray(raw?.events),
    items: asRecordArray(raw?.items),
    raw,
  }
}

export function computeTelemetryFreshness(
  telemetry: NormalizedPackTelemetry,
  measuredFlag: boolean,
  fallbackStatus: string,
  nowMs = Date.now(),
): TelemetryFreshness {
  const rawLive = telemetry.status.toLowerCase() === 'live' || measuredFlag
  let expiresAtMs: number | null = null
  if (telemetry.expiresAt) {
    const parsed = Date.parse(telemetry.expiresAt)
    if (Number.isFinite(parsed)) expiresAtMs = parsed
  } else if (telemetry.updatedAt && telemetry.ttlSeconds !== null) {
    const parsed = Date.parse(telemetry.updatedAt)
    if (Number.isFinite(parsed)) expiresAtMs = parsed + telemetry.ttlSeconds * 1000
  }

  const isExpired = expiresAtMs !== null && nowMs >= expiresAtMs
  if (isExpired && rawLive) {
    return {
      isLive: false,
      isStale: true,
      label: 'Stale',
      modeLabel: 'stale',
      expiresAtMs,
    }
  }
  if (telemetry.status.toLowerCase() === 'stale') {
    return {
      isLive: false,
      isStale: true,
      label: 'Stale',
      modeLabel: 'stale',
      expiresAtMs,
    }
  }
  if (rawLive) {
    return {
      isLive: true,
      isStale: false,
      label: 'Live',
      modeLabel: 'live',
      expiresAtMs,
    }
  }
  const fallback = ['offline', 'auth_needed', 'degraded'].includes(telemetry.status)
    ? telemetry.status
    : fallbackStatus || telemetry.status || 'manifest_ready'
  return {
    isLive: false,
    isStale: false,
    label: fallback,
    modeLabel: fallback,
    expiresAtMs,
  }
}

function formatScalarValue(v: unknown): string {
  if (v === null || v === undefined) return '—'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

function renderKindBody(input: {
  kind: PackWidgetKind
  packId: string
  widgetId: string
  packName: string
  description: string
  telemetry: NormalizedPackTelemetry
  freshness: TelemetryFreshness
  source: string
  refreshing: boolean
  onInspect: () => void
  onRefresh: () => void
}) {
  const {
    kind,
    packId,
    widgetId,
    packName,
    description,
    telemetry,
    freshness,
    source,
    refreshing,
    onInspect,
    onRefresh,
  } = input
  const metricEntries = Object.entries(telemetry.metrics)
  const recordRows = telemetry.records
  const eventRows = telemetry.events
  const itemRows = telemetry.items
  const modeLabel = freshness.modeLabel

  switch (kind) {
    case 'stat-strip': {
      const displayStats = metricEntries.length > 0
        ? metricEntries.slice(0, 6).map(([k, v]) => ({ key: k, value: formatScalarValue(v) }))
        : []
      return (
        <div className="hub-pw-stat-grid" data-pw-kind="stat-strip">
          {displayStats.length > 0 ? (
            displayStats.map((stat) => (
              <div key={stat.key} className="hub-pw-stat">
                <span className="hub-pw-k">{stat.key}</span>
                <strong className="hub-pw-v">{stat.value}</strong>
              </div>
            ))
          ) : (
            <>
              <div className="hub-pw-stat">
                <span className="hub-pw-k">Status</span>
                <strong className="hub-pw-v">{freshness.label}</strong>
              </div>
              <div className="hub-pw-stat">
                <span className="hub-pw-k">Source Mode</span>
                <strong className="hub-pw-v">{telemetry.sourceMode}</strong>
              </div>
              <div className="hub-pw-stat">
                <span className="hub-pw-k">Metrics</span>
                <strong className="hub-pw-v">No live data</strong>
              </div>
            </>
          )}
        </div>
      )
    }

    case 'status-list': {
      const rows = itemRows.length > 0 ? itemRows : recordRows
      return (
        <ul className="hub-pw-list" data-pw-kind="status-list">
          {rows.length > 0 ? (
            rows.slice(0, 8).map((row, idx) => {
              const rowName = String(row.name ?? row.title ?? row.id ?? row.label ?? `item-${idx + 1}`)
              const rowState = String(row.status ?? row.state ?? modeLabel)
              const dotLive = rowState.toLowerCase() === 'live' || rowState.toLowerCase() === 'ok' || rowState.toLowerCase() === 'running'
              return (
                <li key={`${rowName}-${idx}`}>
                  <span className={`hub-pw-dot ${dotLive ? 'is-live' : 'is-manifest'}`} aria-hidden="true" />
                  <span className="hub-pw-item-name">{rowName}</span>
                  <span className="hub-pw-meta">{rowState}</span>
                </li>
              )
            })
          ) : (
            <li>
              <span className={`hub-pw-dot ${freshness.isLive ? 'is-live' : 'is-manifest'}`} aria-hidden="true" />
              <span className="hub-pw-item-name">{packId} ({widgetId})</span>
              <span className="hub-pw-meta">{modeLabel} · awaiting telemetry</span>
            </li>
          )}
        </ul>
      )
    }

    case 'data-table': {
      if (recordRows.length > 0) {
        const columns = Array.from(
          new Set(recordRows.flatMap((row) => Object.keys(row))),
        ).slice(0, 5)
        return (
          <div className="hub-pw-table-wrap" data-pw-kind="data-table">
            <table className="hub-pw-table">
              <thead>
                <tr>
                  {columns.map((col) => (
                    <th key={col}>{col}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {recordRows.slice(0, 10).map((row, idx) => (
                  <tr key={String(row.id ?? idx)}>
                    {columns.map((col) => (
                      <td key={col}>{formatScalarValue(row[col])}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      return (
        <div className="hub-pw-table-wrap" data-pw-kind="data-table">
          <table className="hub-pw-table">
            <thead>
              <tr>
                <th>Field</th>
                <th>Value</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {metricEntries.length > 0 ? (
                metricEntries.slice(0, 8).map(([k, v]) => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td>{formatScalarValue(v)}</td>
                    <td>{modeLabel}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={3} className="text-[var(--muted)]">
                    No live records reported for {packId} ({source}).
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )
    }

    case 'log-stream': {
      const logLines = eventRows.length > 0 ? eventRows : itemRows
      return (
        <div className="hub-pw-logs" data-pw-kind="log-stream">
          {logLines.length > 0 ? (
            logLines.slice(0, 10).map((ev, idx) => {
              const ts = String(ev.timestamp ?? ev.ts ?? ev.updated_at ?? telemetry.updatedAt ?? telemetry.sourceMode)
              const msg = String(ev.message ?? ev.summary ?? ev.title ?? ev.event ?? JSON.stringify(ev))
              return (
                <div key={`${ts}-${idx}`}>
                  <span className="hub-pw-ts">[{ts}]</span> {msg}
                </div>
              )
            })
          ) : (
            <div>
              <span className="hub-pw-ts">[{telemetry.sourceMode}]</span> No live events for {packId}/{widgetId} ({modeLabel}).
            </div>
          )}
        </div>
      )
    }

    case 'timeline': {
      const timelineRows = eventRows.length > 0 ? eventRows : itemRows
      return (
        <ol className="hub-pw-timeline" data-pw-kind="timeline">
          {timelineRows.length > 0 ? (
            timelineRows.slice(0, 8).map((ev, idx) => {
              const label = String(ev.title ?? ev.message ?? ev.event ?? `Event ${idx + 1}`)
              const meta = String(ev.timestamp ?? ev.ts ?? ev.updated_at ?? ev.status ?? modeLabel)
              return (
                <li key={`${label}-${idx}`}>
                  <span className={`hub-pw-dot ${freshness.isLive ? 'is-live' : 'is-manifest'}`} aria-hidden="true" />
                  <div>
                    <div className="hub-pw-item-name">{label}</div>
                    <div className="hub-pw-meta">{meta}</div>
                  </div>
                </li>
              )
            })
          ) : (
            <li>
              <span className={`hub-pw-dot ${freshness.isLive ? 'is-live' : 'is-manifest'}`} aria-hidden="true" />
              <div>
                <div className="hub-pw-item-name">
                  {freshness.isStale ? 'Telemetry expired (stale)' : 'Awaiting live telemetry events'}
                </div>
                <div className="hub-pw-meta">{packName} · {telemetry.sourceMode}</div>
              </div>
            </li>
          )}
        </ol>
      )
    }

    case 'key-value':
      return (
        <dl className="hub-pw-kv" data-pw-kind="key-value">
          <div>
            <dt>Status</dt>
            <dd>{freshness.label}</dd>
          </div>
          <div>
            <dt>Source Mode</dt>
            <dd>{telemetry.sourceMode}</dd>
          </div>
          {telemetry.updatedAt && (
            <div>
              <dt>Updated At</dt>
              <dd>{telemetry.updatedAt}</dd>
            </div>
          )}
          {telemetry.ttlSeconds !== null && (
            <div>
              <dt>TTL</dt>
              <dd>{telemetry.ttlSeconds}s</dd>
            </div>
          )}
          {telemetry.expiresAt && (
            <div>
              <dt>Expires At</dt>
              <dd>{telemetry.expiresAt}</dd>
            </div>
          )}
          {metricEntries.slice(0, 6).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{formatScalarValue(v)}</dd>
            </div>
          ))}
          {description && metricEntries.length === 0 && (
            <div>
              <dt>Summary</dt>
              <dd>{description}</dd>
            </div>
          )}
        </dl>
      )

    case 'action-bar':
      return (
        <div className="hub-pw-actions" data-pw-kind="action-bar">
          <span className="hub-pw-meta">
            {packName} · {freshness.label} · {telemetry.sourceMode}
            {telemetry.updatedAt ? ` · ${telemetry.updatedAt}` : ''}
          </span>
          <div className="hub-pw-action-row">
            <button
              type="button"
              className="hub-chip-btn cursor-pointer"
              data-testid={`pw-inspect-${packId}-${widgetId}`}
              onClick={onInspect}
            >
              Inspect {packId}
            </button>
            <button
              type="button"
              className="hub-chip-btn cursor-pointer inline-flex items-center gap-1 disabled:opacity-50"
              data-testid={`pw-refresh-${packId}-${widgetId}`}
              disabled={refreshing}
              onClick={onRefresh}
            >
              <RefreshCw
                size={11}
                className={refreshing ? 'animate-spin' : undefined}
                aria-hidden="true"
              />
              <span>{refreshing ? 'Refreshing…' : `Refresh ${widgetId}`}</span>
            </button>
          </div>
        </div>
      )

    case 'live-feed': {
      const feedRows = eventRows.length > 0 ? eventRows : itemRows
      return (
        <div className="hub-pw-feed" data-pw-kind="live-feed">
          {feedRows.length > 0 ? (
            feedRows.slice(0, 6).map((ev, idx) => (
              <div key={idx} className="hub-pw-feed-item">
                <Radio size={12} aria-hidden="true" className="text-[var(--accent)]" />
                <span>{String(ev.message ?? ev.title ?? ev.summary ?? JSON.stringify(ev))}</span>
                <span className="hub-pw-meta">{String(ev.timestamp ?? ev.status ?? modeLabel)}</span>
              </div>
            ))
          ) : (
            <div className="hub-pw-feed-item">
              <Activity size={12} aria-hidden="true" className="text-[var(--muted)]" />
              <span>
                {description || `No live feed events for ${packName} (${modeLabel}).`}
              </span>
              <span className="hub-pw-meta">{telemetry.sourceMode}</span>
            </div>
          )}
        </div>
      )
    }
  }
}

export function PackWidgetBlock({
  block,
  editControls,
  initialPacks,
  nowMs,
}: {
  block: HubBlock
  editControls?: PackWidgetEditControls
  initialPacks?: readonly PackWidgetGroup[]
  nowMs?: number
}) {
  const { packs, source, refreshing, refresh } = usePackWidgetsCatalog(initialPacks)
  const [inspectOpen, setInspectOpen] = useState(false)
  const [tickNow, setTickNow] = useState(() => nowMs ?? Date.now())

  const p = block.props
  const packId = String(p.packId || p.pack_id || 'docker')
  const widgetId = String(p.widgetId || p.widget_id || 'engine-stats')
  const kind = normalizePackWidgetKind(p.kind ?? p.primitive)
  const colSpan = clampColSpan(p.colSpan, 4)

  const livePack = packs.find((pk) => pk.pack_id === packId)
  const liveSpec = livePack?.widgets.find((w) => w.id === widgetId)

  const packName = livePack?.name ?? String(p.packName || packId)
  const title = String(p.title || liveSpec?.title || `${packName}: ${widgetId}`)
  const description = String(p.description || '')
  const isCatalogUnavailable = !initialPacks && source === 'unavailable' && !livePack
  const resolvedSource = livePack ? source : isCatalogUnavailable ? 'unavailable' : 'pack-manifests'
  const telemetry = normalizePackTelemetry(livePack, resolvedSource)
  const freshness = isCatalogUnavailable
    ? {
        label: 'error',
        modeLabel: 'error' as const,
        isLive: false,
        isStale: true,
        expiresAtMs: null,
        detail: 'Failed to load /api/v1/packs/widgets.',
      }
    : computeTelemetryFreshness(
        telemetry,
        Boolean(livePack?.measured),
        livePack?.status || 'manifest_ready',
        nowMs ?? tickNow,
      )
  const KindIcon = KIND_ICONS[kind]

  useEffect(() => {
    if (nowMs !== undefined) return
    if (freshness.expiresAtMs === null) return
    const timer = window.setInterval(() => {
      setTickNow(Date.now())
    }, 15_000)
    return () => window.clearInterval(timer)
  }, [nowMs, freshness.expiresAtMs])

  const handleRefresh = () => {
    setTickNow(Date.now())
    void refresh()
  }

  return (
    <section
      className={`hub-card hub-pack-widget hub-pw-span-${colSpan}`}
      data-block-id={block.id}
      data-pack-id={packId}
      data-widget-id={widgetId}
      data-widget-kind={kind}
      data-col-span={String(colSpan)}
      data-freshness={freshness.modeLabel}
      style={{ gridColumn: `span ${colSpan} / span ${colSpan}` }}
      aria-label={`${title} pack widget`}
    >
      <div className="hub-card-head flex-wrap gap-2">
        <span className="hub-card-title">
          <KindIcon size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="truncate">{title}</span>
          <span
            data-testid={`pw-status-badge-${packId}`}
            className={`hub-pw-badge ${
              freshness.isLive ? 'is-live' : freshness.isStale ? 'is-stale' : 'is-manifest'
            }`}
          >
            {freshness.label}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <span className="hub-pw-meta">{packName}</span>
          <button
            type="button"
            className="hub-icon-btn"
            aria-label={`Inspect ${title}`}
            title={`Inspect ${title}`}
            data-testid={`pw-head-inspect-${packId}-${widgetId}`}
            onClick={() => setInspectOpen(true)}
          >
            <Activity size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="hub-icon-btn"
            aria-label={`Refresh ${title}`}
            title={`Refresh ${title}`}
            data-testid={`pw-head-refresh-${packId}-${widgetId}`}
            disabled={refreshing}
            onClick={handleRefresh}
          >
            <RefreshCw
              size={12}
              className={refreshing ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
          </button>
          {editControls && (
            <>
              <select
                aria-label={`Change widget kind for ${title}`}
                className="hub-studio-select"
                value={kind}
                onChange={(e) => editControls.onSwapKind?.(block.id, normalizePackWidgetKind(e.target.value))}
              >
                {PACK_WIDGET_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Change column span for ${title}`}
                className="hub-studio-select"
                value={String(colSpan)}
                onChange={(e) => editControls.onResize?.(block.id, clampColSpan(e.target.value, colSpan))}
              >
                {[4, 6, 8, 12].map((span) => (
                  <option key={span} value={String(span)}>
                    {span}/12
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="hub-icon-btn"
                aria-label={`Move ${title} up`}
                onClick={() => editControls.onMove?.(block.id, -1)}
              >
                <ArrowUp size={12} />
              </button>
              <button
                type="button"
                className="hub-icon-btn"
                aria-label={`Move ${title} down`}
                onClick={() => editControls.onMove?.(block.id, 1)}
              >
                <ArrowDown size={12} />
              </button>
              <button
                type="button"
                className="hub-icon-btn hover:text-[var(--danger)]"
                aria-label={`Delete ${title}`}
                onClick={() => editControls.onDelete?.(block.id)}
              >
                <Trash2 size={12} />
              </button>
            </>
          )}
        </div>
      </div>
      <div className="p-3">
        {renderKindBody({
          kind,
          packId,
          widgetId,
          packName,
          description,
          telemetry,
          freshness,
          source: resolvedSource,
          refreshing,
          onInspect: () => setInspectOpen(true),
          onRefresh: handleRefresh,
        })}
      </div>

      {inspectOpen && (
        <Modal
          open
          size="md"
          testId={`pw-inspect-modal-${packId}-${widgetId}`}
          title={`Inspect ${packName}`}
          subtitle={`${widgetId} · ${freshness.label} · ${telemetry.sourceMode}`}
          icon={<KindIcon size={16} aria-hidden="true" />}
          onClose={() => setInspectOpen(false)}
        >
          <div className="flex flex-col gap-3 text-xs">
            <dl className="m-0 grid grid-cols-2 gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5">
              <div>
                <dt className="text-[10px] uppercase text-[var(--muted)]">Status</dt>
                <dd className="m-0 font-mono text-[var(--text)]">{freshness.label}</dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase text-[var(--muted)]">Source Mode</dt>
                <dd className="m-0 font-mono text-[var(--text)]">{telemetry.sourceMode}</dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase text-[var(--muted)]">Updated At</dt>
                <dd className="m-0 font-mono text-[var(--text)]">{telemetry.updatedAt ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-[10px] uppercase text-[var(--muted)]">TTL / Expires</dt>
                <dd className="m-0 font-mono text-[var(--text)]">
                  {telemetry.ttlSeconds !== null ? `${telemetry.ttlSeconds}s` : '—'}
                  {telemetry.expiresAt ? ` (${telemetry.expiresAt})` : ''}
                </dd>
              </div>
            </dl>
            <div>
              <div className="mb-1 text-[10.5px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                Raw Telemetry Snapshot
              </div>
              <pre className="m-0 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-[var(--border)] bg-[var(--bg)] p-2.5 font-mono text-[11px] text-[var(--text)]">
                {JSON.stringify(
                  telemetry.raw ?? {
                    status: telemetry.status,
                    source_mode: telemetry.sourceMode,
                    updated_at: telemetry.updatedAt,
                    ttl_seconds: telemetry.ttlSeconds,
                    expires_at: telemetry.expiresAt,
                    metrics: telemetry.metrics,
                    records: telemetry.records,
                    events: telemetry.events,
                    items: telemetry.items,
                  },
                  null,
                  2,
                )}
              </pre>
            </div>
          </div>
        </Modal>
      )}
    </section>
  )
}
