'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Hand, Maximize2, Monitor, Shield, TerminalSquare } from 'lucide-react'
import { BoxTerminal } from '@/components/BoxTerminal'
import { ScreenChatPanel } from '@/components/ScreenChatPanel'
import { MATRIX_PANES, ScreenMatrix, orderForMatrix, paneEmbedUrl } from '@/components/ScreenMatrix'
import { DevMockBadge, useDevMock } from '@/components/control/DevMockContext'
import { Modal } from '@/components/ui/Modal'
import {
  inferProviderLabel,
  inferScreenMode,
  isSafeEmbedUrl,
  type ScreenMode,
  type ScreenSourceKind,
} from '@/lib/screen-wall-helpers'
import type { ScreenTile, ScreenWallResponse } from '@/lib/screen-wall'

export interface ScreenWallClientProps {
  initialData: ScreenWallResponse
  /** SPEC-0130: /screens?filter=terminal|desktop|browser|app opens on that mode (the Connect drawer's fallback links). */
  initialFilter?: 'all' | ScreenMode
  /** The host this page was asked for, so a pane never frames the hub itself. */
  hubHost?: string | null
}

type WallLayout = 'matrix' | 'spotlight' | 'cards'
const LAYOUTS: { id: WallLayout; label: string }[] = [
  { id: 'matrix', label: '2x2 Matrix' },
  { id: 'spotlight', label: 'Spotlight (1+3)' },
  { id: 'cards', label: 'Cards' },
]
const REFRESH_MS = 30_000

const MODE_FILTERS: { id: 'all' | ScreenMode; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'browser', label: 'Browser' },
  { id: 'desktop', label: 'Desktop' },
  { id: 'app', label: 'App' },
]

const MODE_LABELS: Record<ScreenMode, string> = {
  terminal: 'Terminal',
  browser: 'Browser',
  desktop: 'Desktop',
  app: 'App',
}

const SOURCE_LABELS: Record<ScreenSourceKind, string> = {
  terminal_pty: 'Terminal PTY',
  browser: 'Browser',
  desktop_vnc: 'Desktop VNC',
  rex_pane: 'Rex Pane',
  acpx_stream: 'acpx Stream',
  app_preview: 'App Preview',
}

const PROVENANCE_DOT: Record<ScreenTile['provenance'], string> = {
  measured_live: 'is-ok',
  offline: 'is-warn',
  unmeasured: '',
}

function summarizeTiles(tiles: ScreenTile[]) {
  return tiles.reduce(
    (acc, tile) => {
      acc[tile.provenance] += 1
      return acc
    },
    { measured_live: 0, offline: 0, unmeasured: 0 },
  )
}

function extractBoxId(tile: ScreenTile): string | null {
  if (tile.id.startsWith('tile-box-')) {
    const id = tile.id.slice('tile-box-'.length).trim()
    return id || null
  }
  return null
}

function isTileVerifiedLive(tile: ScreenTile): boolean {
  return tile.provenance === 'measured_live' && tile.session_active !== false
}

function getVerifiedEmbedUrl(tile: ScreenTile): string | null {
  if (!isTileVerifiedLive(tile)) return null
  return isSafeEmbedUrl(tile.embedUrl ?? tile.embed_url)
}

export function ScreenWallClient({ initialData, initialFilter = 'all', hubHost = null }: ScreenWallClientProps) {
  const { devMock, fixtures } = useDevMock()
  const [data, setData] = useState<ScreenWallResponse>(initialData)
  const [modeFilter, setModeFilter] = useState<'all' | ScreenMode>(initialFilter)
  const [selectedId, setSelectedId] = useState<string | null>(initialData.tiles[0]?.id ?? null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [openTerminals, setOpenTerminals] = useState<Record<string, boolean>>({})
  const [takeovers, setTakeovers] = useState<Record<string, boolean>>({})
  const [takeoverBusy, setTakeoverBusy] = useState<Record<string, boolean>>({})
  const [takeoverError, setTakeoverError] = useState<string | null>(null)
  const [chosenLayout, setChosenLayout] = useState<WallLayout | null>(null)
  const [chatOpen, setChatOpen] = useState(false)
  const [matrixLayout, setMatrixLayout] = useState<'matrix' | 'spotlight' | null>(null)
  const [host, setHost] = useState<string | null>(hubHost)

  useEffect(() => {
    setHost(window.location.host)
  }, [])

  useEffect(() => {
    let active = true
    fetch('/api/v1/screens/takeovers', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null
        return (await res.json().catch(() => null)) as {
          takeovers?: Array<string | { tile_id?: string; tileId?: string }>
        } | null
      })
      .then((payload) => {
        if (!active || !payload || !Array.isArray(payload.takeovers)) return
        const next: Record<string, boolean> = {}
        for (const item of payload.takeovers) {
          const id = typeof item === 'string' ? item : item.tile_id ?? item.tileId
          if (typeof id === 'string' && id.trim()) next[id.trim()] = true
        }
        setTakeovers(next)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  function toggleTerminal(id: string) {
    setOpenTerminals((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  async function toggleTakeover(id: string) {
    if (takeoverBusy[id]) return
    const currentlyActive = Boolean(takeovers[id])
    const method = currentlyActive ? 'DELETE' : 'POST'
    setTakeoverBusy((prev) => ({ ...prev, [id]: true }))
    setTakeoverError(null)
    try {
      const res = await fetch(`/api/v1/screens/${encodeURIComponent(id)}/takeover`, {
        method,
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-central-hub-action': '1',
        },
        ...(method === 'POST' ? { body: JSON.stringify({ mode: 'delegate_human' }) } : {}),
      })
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        const msg =
          typeof payload.error === 'string'
            ? payload.error
            : `Takeover ${method === 'POST' ? 'acquire' : 'release'} failed (HTTP ${res.status}).`
        setTakeoverError(msg)
        return
      }
      setTakeovers((prev) => ({ ...prev, [id]: method === 'POST' }))
    } catch {
      setTakeoverError('Could not reach takeover API; control state was not changed.')
    } finally {
      setTakeoverBusy((prev) => ({ ...prev, [id]: false }))
    }
  }

  const activeTiles: ScreenTile[] = devMock ? fixtures.screensWall.tiles : data.tiles
  const summary = devMock ? summarizeTiles(activeTiles) : data.provenance_summary
  const modeCounts = activeTiles.reduce(
    (acc, tile) => {
      const m = inferScreenMode(tile)
      acc[m] += 1
      return acc
    },
    { terminal: 0, browser: 0, desktop: 0, app: 0 } as Record<ScreenMode, number>,
  )
  const visibleTiles =
    modeFilter === 'all' ? activeTiles : activeTiles.filter((tile) => inferScreenMode(tile) === modeFilter)
  const selectedTile = visibleTiles.find((t) => t.id === selectedId) ?? visibleTiles[0] ?? null
  const expandedTile = expandedId ? activeTiles.find((t) => t.id === expandedId) ?? null : null
  const expandedEmbedUrl = expandedTile ? getVerifiedEmbedUrl(expandedTile) : null
  const embeddable = activeTiles.filter((t) => paneEmbedUrl(t, host)).length
  const layout: WallLayout = chosenLayout ?? (embeddable >= 2 ? 'matrix' : 'cards')
  // Once shown, the matrix stays mounted (hidden under Cards) so its iframes keep their sessions.
  if (layout !== 'cards' && layout !== matrixLayout) setMatrixLayout(layout)
  const shownMatrix = layout === 'cards' ? matrixLayout : layout
  const ordered = orderForMatrix(visibleTiles)
  const paneTiles = ordered.slice(0, MATRIX_PANES)
  const cardTiles = layout === 'cards' ? visibleTiles : ordered.slice(MATRIX_PANES)

  // Panes claim "Live", so they are probed again while they are on screen.
  useEffect(() => {
    if (layout === 'cards' || devMock) return
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return
      fetch('/api/v1/screens/wall', { headers: { Accept: 'application/json' }, cache: 'no-store' })
        .then((res) => (res.ok ? res.json() : null))
        .then((next: ScreenWallResponse | null) => next && setData(next))
        .catch(() => {})
    }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [layout, devMock])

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
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <h1 style={{ margin: 0, fontSize: 20 }}>Screen Wall</h1>
            {devMock && <DevMockBadge />}
          </div>
          <p className="apg-muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
            Agent screens side by side. Input stays locked until you take control. Secrets are scrubbed from text previews.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span className="apg-state" data-testid="wall-summary-live">
            <span className="apg-dot is-ok" />
            {summary.measured_live} live
          </span>
          <span className="apg-state" data-testid="wall-summary-offline">
            <span className="apg-dot is-warn" />
            {summary.offline} offline
          </span>
          <span className="apg-state" data-testid="wall-summary-unmeasured">
            <span className="apg-dot" />
            {summary.unmeasured} unmeasured
          </span>
          <button
            type="button"
            className="apg-btn apg-btn-sm"
            data-testid="screen-chat-toggle"
            aria-expanded={chatOpen}
            onClick={() => setChatOpen((prev) => !prev)}
          >
            Talk to Agent
          </button>
          <button
            type="button"
            className="apg-btn apg-btn-sm"
            onClick={refreshWall}
            disabled={refreshing || devMock}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      <div className="apg-seg-toggle" role="group" aria-label="Screen layout" data-testid="screen-layout-switcher" style={{ alignSelf: 'flex-start', flexWrap: 'wrap', maxWidth: '100%' }}>
        {LAYOUTS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="apg-seg-btn"
            data-testid={`screen-layout-${item.id}`}
            aria-pressed={layout === item.id}
            onClick={() => setChosenLayout(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        className="apg-seg-toggle"
        role="tablist"
        aria-label="Filter screens by mode"
        data-testid="screen-mode-tabs"
        style={{ flexWrap: 'wrap', maxWidth: '100%' }}
      >
        {MODE_FILTERS.map((item) => {
          const count = item.id === 'all' ? activeTiles.length : modeCounts[item.id]
          const isSelected = modeFilter === item.id
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              data-testid={`screen-mode-tab-${item.id}`}
              className="apg-seg-btn"
              aria-pressed={isSelected}
              onClick={() => setModeFilter(item.id)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <span>{item.label}</span>
              <span
                data-testid={`screen-mode-count-${item.id}`}
                className="apg-muted"
                style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 11 }}
              >
                {count}
              </span>
            </button>
          )
        })}
      </div>

      {takeoverError && (
        <div
          role="alert"
          data-testid="screen-takeover-error"
          style={{
            padding: '8px 12px',
            borderRadius: 6,
            border: '1px solid var(--danger)',
            background: 'var(--danger-bg)',
            color: 'var(--danger)',
            fontSize: 12.5,
          }}
        >
          {takeoverError}
        </div>
      )}

      <div className="hub-screens-body">
      <div className="hub-screens-main">
      {shownMatrix && visibleTiles.length > 0 && (
        <div data-testid="screen-matrix-keep" style={{ display: layout === 'cards' ? 'none' : 'contents' }}>
          <ScreenMatrix
            layout={shownMatrix}
            tiles={paneTiles}
            measuredAt={devMock ? '' : data.measured_at}
            hubHost={host}
            takeovers={takeovers}
            takeoverBusy={takeoverBusy}
            onToggleTakeover={toggleTakeover}
          />
        </div>
      )}

      {cardTiles.length > 0 && (
        <div
          data-testid="screen-wall-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 280px), 1fr))',
            gap: 12,
          }}
        >
          {cardTiles.map((tile) => {
            const isSelected = selectedTile?.id === tile.id
            const tileMode = inferScreenMode(tile)
            const providerLabel = inferProviderLabel(tile)
            const trustZone = tile.trustZone ?? tile.trust_zone ?? 'unassigned'
            return (
              <div
                key={tile.id}
                data-testid={`screen-tile-${tile.id}`}
                style={{
                  color: 'var(--text)',
                  background: isSelected ? 'var(--raised)' : 'var(--surface)',
                  border: `1px solid ${isSelected ? 'var(--info)' : 'var(--border)'}`,
                  borderRadius: 8,
                  padding: 12,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <button
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedId(tile.id)}
                  style={{
                    font: 'inherit',
                    textAlign: 'left',
                    color: 'inherit',
                    background: 'transparent',
                    border: 0,
                    padding: 0,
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
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center', fontSize: 11 }}>
                    <span
                      data-testid={`screen-mode-${tile.id}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        fontFamily: 'var(--font-mono, monospace)',
                        color: 'var(--text)',
                      }}
                    >
                      {MODE_LABELS[tileMode]}
                    </span>
                    <span
                      data-testid={`screen-provider-${tile.id}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        fontFamily: 'var(--font-mono, monospace)',
                        color: 'var(--accent)',
                      }}
                    >
                      {providerLabel}
                    </span>
                    <span
                      data-testid={`screen-zone-${tile.id}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '2px 6px',
                        borderRadius: 4,
                        background: 'var(--bg)',
                        border: '1px solid var(--border)',
                        fontFamily: 'var(--font-mono, monospace)',
                        color: 'var(--muted)',
                      }}
                    >
                      <Shield size={10} aria-hidden="true" />
                      {trustZone}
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
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    <span
                      data-testid={`screen-readiness-${tile.id}`}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        padding: '2px 6px',
                        borderRadius: 999,
                        fontSize: 10.5,
                        fontWeight: 600,
                        border: `1px solid ${isTileVerifiedLive(tile) ? 'var(--accent)' : 'var(--warn)'}`,
                        color: isTileVerifiedLive(tile) ? 'var(--accent)' : 'var(--warn)',
                        background: isTileVerifiedLive(tile) ? 'var(--accent-soft)' : 'var(--warn-bg)',
                      }}
                    >
                      {isTileVerifiedLive(tile) ? 'Verified Live' : 'Offline / Unreachable'}
                    </span>
                    {takeovers[tile.id] && (
                      <span
                        data-testid={`screen-takeover-badge-${tile.id}`}
                        style={{
                          padding: '2px 6px',
                          borderRadius: 999,
                          fontSize: 10.5,
                          fontWeight: 600,
                          border: '1px solid var(--info)',
                          color: 'var(--info)',
                          background: 'var(--info-bg)',
                        }}
                      >
                        Human Control Active
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {tileMode === 'terminal' && (
                      <button
                        type="button"
                        className="apg-btn apg-btn-sm"
                        data-testid={`screen-terminal-toggle-${tile.id}`}
                        aria-pressed={Boolean(openTerminals[tile.id])}
                        onClick={() => toggleTerminal(tile.id)}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                      >
                        <TerminalSquare size={12} aria-hidden="true" />
                        <span>{openTerminals[tile.id] ? 'Close Terminal' : 'Open Terminal'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      className="apg-btn apg-btn-sm"
                      data-testid={`screen-delegate-${tile.id}`}
                      aria-pressed={Boolean(takeovers[tile.id])}
                      onClick={() => toggleTakeover(tile.id)}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                    >
                      <Hand size={12} aria-hidden="true" />
                      <span>{takeovers[tile.id] ? 'Release takeover' : 'Take over (delegate_human)'}</span>
                    </button>
                    <button
                      type="button"
                      className="apg-btn apg-btn-sm"
                      data-testid={`screen-expand-${tile.id}`}
                      onClick={() => {
                        setSelectedId(tile.id)
                        setExpandedId(tile.id)
                      }}
                      style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <Maximize2 size={12} aria-hidden="true" />
                      <span>Expand</span>
                    </button>
                  </div>
                </div>
                {tileMode === 'terminal' && openTerminals[tile.id] && (
                  <div data-testid={`screen-terminal-pane-${tile.id}`}>
                    {extractBoxId(tile) ? (
                      <BoxTerminal boxId={extractBoxId(tile)!} onClose={() => toggleTerminal(tile.id)} />
                    ) : (
                      <p
                        className="apg-muted"
                        style={{
                          margin: 0,
                          padding: 10,
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                          background: 'var(--bg)',
                          fontSize: 12,
                        }}
                      >
                        Offline / Unreachable: no active agent-box PTY is attached to this tile. Start a running box or connect ttyd to enable interactive shell input.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {visibleTiles.length === 0 && (
        <section
          className="apg-panel is-static"
          data-testid="screen-wall-empty"
          style={{
            padding: 24,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-start',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Monitor size={18} style={{ color: 'var(--accent)' }} aria-hidden="true" />
            <h2 style={{ margin: 0, fontSize: 16 }}>
              {modeFilter === 'all'
                ? 'No active streaming screens'
                : `No active ${MODE_LABELS[modeFilter].toLowerCase()} screens`}
            </h2>
          </div>
          <p className="apg-muted" style={{ margin: 0, fontSize: 13, maxWidth: 580, lineHeight: 1.5 }}>
            {activeTiles.length === 0
              ? 'Screen backends plug in as swappable SPEC-0087 screen-provider packs (ttyd, neko, noVNC, or rex). No live sessions are currently reported.'
              : `No active ${modeFilter === 'all' ? '' : `${MODE_LABELS[modeFilter].toLowerCase()} `}screens are currently reported.`}
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
            <Link href="/connect" className="apg-btn apg-btn-sm">
              Install a screen pack
            </Link>
            {modeFilter !== 'all' && (
              <button
                type="button"
                className="apg-btn apg-btn-sm"
                onClick={() => setModeFilter('all')}
              >
                Show all modes
              </button>
            )}
          </div>
        </section>
      )}

      {layout === 'cards' && selectedTile && (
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
                {inferProviderLabel(selectedTile)} · {selectedTile.trustZone ?? 'unassigned'} ·{' '}
                {selectedTile.host} · {selectedTile.target} ·{' '}
                {selectedTile.controlMode === 'takeover_ready' ? 'takeover-ready' : 'view-only'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="apg-state">
                <span className={`apg-dot ${PROVENANCE_DOT[selectedTile.provenance]}`} />
                {selectedTile.status} ({selectedTile.provenance})
              </span>
              <button
                type="button"
                className="apg-btn apg-btn-sm"
                onClick={() => setExpandedId(selectedTile.id)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              >
                <Maximize2 size={12} aria-hidden="true" />
                <span>Expand</span>
              </button>
            </div>
          </div>
          <div className="apg-pad" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontSize: 11,
                  fontWeight: 600,
                  border: `1px solid ${isTileVerifiedLive(selectedTile) ? 'var(--accent)' : 'var(--warn)'}`,
                  color: isTileVerifiedLive(selectedTile) ? 'var(--accent)' : 'var(--warn)',
                  background: isTileVerifiedLive(selectedTile) ? 'var(--accent-soft)' : 'var(--warn-bg)',
                }}
              >
                {isTileVerifiedLive(selectedTile) ? 'Verified Live' : 'Offline / Unreachable'}
              </span>
              <button
                type="button"
                className="apg-btn apg-btn-sm"
                aria-pressed={Boolean(takeovers[selectedTile.id])}
                onClick={() => toggleTakeover(selectedTile.id)}
                style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
              >
                <Hand size={12} aria-hidden="true" />
                <span>{takeovers[selectedTile.id] ? 'Release takeover' : 'Take over (delegate_human)'}</span>
              </button>
            </div>
            {inferScreenMode(selectedTile) === 'terminal' && extractBoxId(selectedTile) ? (
              <BoxTerminal boxId={extractBoxId(selectedTile)!} />
            ) : getVerifiedEmbedUrl(selectedTile) ? (
              <iframe
                title={`${selectedTile.agentName} interactive transport`}
                src={getVerifiedEmbedUrl(selectedTile)!}
                sandbox="allow-scripts allow-forms"
                loading="lazy"
                style={{
                  width: '100%',
                  height: 360,
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  background: 'var(--bg)',
                }}
              />
            ) : (
              <p className="apg-muted" style={{ margin: 0, fontSize: 12.5 }}>
                Transport offline or unverified. Connect a live {inferProviderLabel(selectedTile)} session with a verified HTTPS/loopback embed URL to enable interactive control.
              </p>
            )}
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
      {chatOpen && <ScreenChatPanel onClose={() => setChatOpen(false)} />}
      </div>

      {expandedTile && (
        <Modal
          open
          size="xl"
          testId="screen-wall-modal"
          title={expandedTile.agentName}
          subtitle={`${inferProviderLabel(expandedTile)} · ${expandedTile.trustZone ?? 'unassigned'} · ${expandedTile.controlMode === 'takeover_ready' ? 'takeover-ready' : 'view-only'}`}
          icon={<Monitor size={18} aria-hidden="true" />}
          onClose={() => setExpandedId(null)}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
              <span className="apg-state">
                <span className={`apg-dot ${PROVENANCE_DOT[expandedTile.provenance]}`} />
                {expandedTile.status} ({expandedTile.provenance})
              </span>
              <span className="apg-state">pack: {expandedTile.providerPack ?? inferProviderLabel(expandedTile)}</span>
              <span className="apg-state">zone: {expandedTile.trustZone ?? 'unassigned'}</span>
              <span className="apg-state">host: {expandedTile.host}</span>
              <span className="apg-state">target: {expandedTile.target}</span>
              {devMock && <DevMockBadge />}
            </div>

            {expandedEmbedUrl && (
              <iframe
                title={`${expandedTile.agentName} live stream`}
                src={expandedEmbedUrl}
                sandbox="allow-scripts allow-forms"
                loading="lazy"
                style={{
                  width: '100%',
                  height: 380,
                  border: '1px solid var(--border)',
                  borderRadius: 6,
                  background: 'var(--bg)',
                }}
              />
            )}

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
                wordBreak: 'break-word',
              }}
            >
              {expandedTile.previewLines.join('\n') || 'No preview lines available.'}
            </pre>
          </div>
        </Modal>
      )}
    </div>
  )
}
