'use client'
import { useEffect, useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Clock,
  Layers,
  ListChecks,
  Play,
  Radio,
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

function loadPacksShared(): Promise<CachedPacksState> {
  if (cachedPacks) return Promise.resolve(cachedPacks)
  if (!inflightPacks) {
    inflightPacks = fetch('/api/v1/packs/widgets', { cache: 'no-store' })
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
        inflightPacks = null
      })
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

  useEffect(() => {
    if (initialPacks) return
    let active = true
    loadPacksShared().then((next) => {
      if (!active) return
      setState(next)
      setLoading(false)
    })
    return () => {
      active = false
    }
  }, [initialPacks])

  return { ...state, loading }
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

function renderKindBody(
  kind: PackWidgetKind,
  packId: string,
  widgetId: string,
  packName: string,
  description: string,
  measured: boolean,
  source: string,
) {
  const modeLabel = measured ? 'live' : 'manifest_ready'

  switch (kind) {
    case 'stat-strip':
      return (
        <div className="hub-pw-stat-grid" data-pw-kind="stat-strip">
          <div className="hub-pw-stat">
            <span className="hub-pw-k">Pack</span>
            <strong className="hub-pw-v">{packName}</strong>
          </div>
          <div className="hub-pw-stat">
            <span className="hub-pw-k">Widget</span>
            <strong className="hub-pw-v">{widgetId}</strong>
          </div>
          <div className="hub-pw-stat">
            <span className="hub-pw-k">Source</span>
            <strong className="hub-pw-v">{source}</strong>
          </div>
        </div>
      )

    case 'status-list':
      return (
        <ul className="hub-pw-list" data-pw-kind="status-list">
          <li>
            <span className={`hub-pw-dot ${measured ? 'is-live' : 'is-manifest'}`} aria-hidden="true" />
            <span className="hub-pw-item-name">{packId} manifest</span>
            <span className="hub-pw-meta">{modeLabel}</span>
          </li>
          <li>
            <span className="hub-pw-dot is-manifest" aria-hidden="true" />
            <span className="hub-pw-item-name">{widgetId}</span>
            <span className="hub-pw-meta">{measured ? 'measured' : 'unverified'}</span>
          </li>
        </ul>
      )

    case 'data-table':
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
              <tr>
                <td>pack_id</td>
                <td>{packId}</td>
                <td>{modeLabel}</td>
              </tr>
              <tr>
                <td>widget_id</td>
                <td>{widgetId}</td>
                <td>{measured ? 'live' : 'ready'}</td>
              </tr>
              <tr>
                <td>source</td>
                <td>{source}</td>
                <td>read-only</td>
              </tr>
            </tbody>
          </table>
        </div>
      )

    case 'log-stream':
      return (
        <div className="hub-pw-logs" data-pw-kind="log-stream">
          <div>
            <span className="hub-pw-ts">[{source}]</span> pack={packId} widget={widgetId}
          </div>
          <div>
            <span className="hub-pw-ts">[status]</span> {modeLabel} · read_only=true
          </div>
          {description && (
            <div>
              <span className="hub-pw-ts">[info]</span> {description}
            </div>
          )}
        </div>
      )

    case 'timeline':
      return (
        <ol className="hub-pw-timeline" data-pw-kind="timeline">
          <li>
            <span className="hub-pw-dot is-live" aria-hidden="true" />
            <div>
              <div className="hub-pw-item-name">Discovered via /api/v1/packs/widgets</div>
              <div className="hub-pw-meta">{packName} · {source}</div>
            </div>
          </li>
          <li>
            <span className={`hub-pw-dot ${measured ? 'is-live' : 'is-manifest'}`} aria-hidden="true" />
            <div>
              <div className="hub-pw-item-name">{measured ? 'Live probe verified' : 'Awaiting live backend probe'}</div>
              <div className="hub-pw-meta">{modeLabel}</div>
            </div>
          </li>
        </ol>
      )

    case 'key-value':
      return (
        <dl className="hub-pw-kv" data-pw-kind="key-value">
          <div>
            <dt>Pack</dt>
            <dd>{packName} ({packId})</dd>
          </div>
          <div>
            <dt>Widget ID</dt>
            <dd>{widgetId}</dd>
          </div>
          <div>
            <dt>Status</dt>
            <dd>{modeLabel}</dd>
          </div>
          {description && (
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
            {packName} · {measured ? 'Live actions ready' : 'Manifest actions (read-only)'}
          </span>
          <div className="hub-pw-action-row">
            <span className="hub-chip-btn">Inspect {packId}</span>
            <span className="hub-chip-btn">Refresh {widgetId}</span>
          </div>
        </div>
      )

    case 'live-feed':
      return (
        <div className="hub-pw-feed" data-pw-kind="live-feed">
          <div className="hub-pw-feed-item">
            <Radio size={12} aria-hidden="true" className="text-[var(--accent)]" />
            <span>{packName} feed bound to <code>{widgetId}</code></span>
            <span className="hub-pw-meta">{measured ? 'streaming' : 'standby'}</span>
          </div>
          <div className="hub-pw-feed-item">
            <Activity size={12} aria-hidden="true" className="text-[var(--muted)]" />
            <span>{description || `Honest ${modeLabel} status from ${source}`}</span>
          </div>
        </div>
      )
  }
}

export function PackWidgetBlock({
  block,
  editControls,
  initialPacks,
}: {
  block: HubBlock
  editControls?: PackWidgetEditControls
  initialPacks?: readonly PackWidgetGroup[]
}) {
  const { packs, source } = usePackWidgetsCatalog(initialPacks)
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
  const measured = Boolean(livePack?.measured)
  const statusLabel = measured ? 'Live' : livePack?.status || 'manifest_ready'
  const resolvedSource = livePack ? source : 'pack-manifests'
  const KindIcon = KIND_ICONS[kind]

  return (
    <section
      className={`hub-card hub-pack-widget hub-pw-span-${colSpan}`}
      data-block-id={block.id}
      data-pack-id={packId}
      data-widget-id={widgetId}
      data-widget-kind={kind}
      data-col-span={String(colSpan)}
      style={{ gridColumn: `span ${colSpan} / span ${colSpan}` }}
      aria-label={`${title} pack widget`}
    >
      <div className="hub-card-head flex-wrap gap-2">
        <span className="hub-card-title">
          <KindIcon size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="truncate">{title}</span>
          <span className={`hub-pw-badge ${measured ? 'is-live' : 'is-manifest'}`}>
            {statusLabel}
          </span>
        </span>
        <div className="flex flex-wrap items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <span className="hub-pw-meta">{packName}</span>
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
        {renderKindBody(kind, packId, widgetId, packName, description, measured, resolvedSource)}
      </div>
    </section>
  )
}
