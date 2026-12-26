'use client'

import { useState } from 'react'
import type { ScreenSourceKind, ScreenTile, ScreenWallResponse } from '@/lib/screen-wall'

export interface ScreenWallClientProps {
  initialData: ScreenWallResponse
}

const SOURCE_FILTERS: { id: 'all' | ScreenSourceKind; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'terminal_pty', label: 'Terminal PTY' },
  { id: 'browser', label: 'Browser' },
  { id: 'desktop_vnc', label: 'Desktop VNC' },
  { id: 'rex_pane', label: 'Rex' },
  { id: 'acpx_stream', label: 'acpx' },
]

const SOURCE_LABELS: Record<ScreenSourceKind, string> = {
  terminal_pty: 'Terminal PTY',
  browser: 'Browser',
  desktop_vnc: 'Desktop VNC',
  rex_pane: 'Rex Pane',
  acpx_stream: 'acpx Stream',
}

const PROVENANCE_DOT: Record<ScreenTile['provenance'], string> = {
  measured_live: 'is-ok',
  offline: 'is-warn',
  unmeasured: '',
}

export function ScreenWallClient({ initialData }: ScreenWallClientProps) {
  const [data, setData] = useState<ScreenWallResponse>(initialData)
  const [filter, setFilter] = useState<'all' | ScreenSourceKind>('all')
  const [selectedId, setSelectedId] = useState<string | null>(initialData.tiles[0]?.id ?? null)
  const [refreshing, setRefreshing] = useState(false)

  const visibleTiles =
    filter === 'all' ? data.tiles : data.tiles.filter((tile) => tile.sourceKind === filter)
  const selectedTile = visibleTiles.find((t) => t.id === selectedId) ?? visibleTiles[0] ?? null

  async function refreshWall() {
    if (refreshing) return
    setRefreshing(true)
    try {
      const res = await fetch('/api/v1/screens/wall', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (res.ok) {
        const next = (await res.json()) as ScreenWallResponse
        setData(next)
      }
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, padding: 16 }}>
      <header style={{ display: 'flex', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20 }}>Screen Wall</h1>
          <p className="apg-muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
            Read-only Classroom view of parallel agent screens. Secrets are scrubbed before display.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span className="apg-state" data-testid="wall-summary-live">
            <span className="apg-dot is-ok" />
            {data.provenance_summary.measured_live} live
          </span>
          <span className="apg-state" data-testid="wall-summary-offline">
            <span className="apg-dot is-warn" />
            {data.provenance_summary.offline} offline
          </span>
          <span className="apg-state" data-testid="wall-summary-unmeasured">
            <span className="apg-dot" />
            {data.provenance_summary.unmeasured} unmeasured
          </span>
          <button
            type="button"
            className="apg-btn apg-btn-sm"
            onClick={refreshWall}
            disabled={refreshing}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      <div className="apg-seg-toggle" role="group" aria-label="Filter screens by source">
        {SOURCE_FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="apg-seg-btn"
            aria-pressed={filter === item.id}
            onClick={() => setFilter(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        data-testid="screen-wall-grid"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))',
          gap: 12,
        }}
      >
        {visibleTiles.map((tile) => {
          const isSelected = selectedTile?.id === tile.id
          return (
            <button
              key={tile.id}
              type="button"
              data-testid={`screen-tile-${tile.id}`}
              aria-pressed={isSelected}
              onClick={() => setSelectedId(tile.id)}
              style={{
                font: 'inherit',
                textAlign: 'left',
                color: 'var(--text)',
                background: isSelected ? 'var(--raised)' : 'var(--surface)',
                border: `1px solid ${isSelected ? 'var(--info)' : 'var(--border)'}`,
                borderRadius: 8,
                padding: 12,
                cursor: 'pointer',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <strong className="apg-cut">{tile.agentName}</strong>
                <span className="apg-state">
                  <span className={`apg-dot ${PROVENANCE_DOT[tile.provenance]}`} />
                  {tile.provenance}
                </span>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, fontSize: 12 }} className="apg-muted">
                <span>{SOURCE_LABELS[tile.sourceKind]}</span>
                <span>·</span>
                <span>{tile.laneLabel}</span>
                <span>·</span>
                <span data-testid={`screen-control-${tile.id}`}>
                  {tile.controlMode === 'takeover_ready' ? 'takeover-ready' : 'view-only'}
                </span>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: 8,
                  borderRadius: 6,
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  fontSize: 11,
                  lineHeight: 1.4,
                  overflow: 'hidden',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  minHeight: 54,
                }}
              >
                {tile.previewLines.slice(-4).join('\n') || 'No preview lines available.'}
              </pre>
            </button>
          )
        })}
      </div>

      {visibleTiles.length === 0 && (
        <p className="apg-muted" style={{ fontSize: 13 }}>
          No screens match this filter.
        </p>
      )}

      {selectedTile && (
        <section
          className="apg-panel is-static"
          aria-label={`Inspect ${selectedTile.agentName}`}
          data-testid="screen-wall-focus"
        >
          <div className="apg-panel-head">
            <div className="apg-panel-titles">
              <h2 className="apg-panel-title" style={{ margin: 0, fontSize: 15 }}>
                {selectedTile.agentName} · {SOURCE_LABELS[selectedTile.sourceKind]}
              </h2>
              <span className="apg-panel-meta">
                {selectedTile.host} · {selectedTile.target} ·{' '}
                {selectedTile.controlMode === 'takeover_ready' ? 'takeover-ready' : 'view-only'}
              </span>
            </div>
            <span className="apg-state">
              <span className={`apg-dot ${PROVENANCE_DOT[selectedTile.provenance]}`} />
              {selectedTile.status} ({selectedTile.provenance})
            </span>
          </div>
          <div className="apg-pad">
            <pre
              style={{
                margin: 0,
                padding: 12,
                borderRadius: 6,
                background: 'var(--bg)',
                border: '1px solid var(--border)',
                fontSize: 12,
                lineHeight: 1.5,
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
              }}
            >
              {selectedTile.previewLines.join('\n') || 'No output reported.'}
            </pre>
          </div>
        </section>
      )}
    </div>
  )
}
