'use client'

// The 2x2 and Spotlight layouts: every pane shows its screen in place. Panes are placed with CSS only, never moved in
// the DOM or remounted for a layout change or full screen, because either would reload the iframe and drop its session.
import { useEffect, useState } from 'react'
import { Focus, Hand, Maximize2, Minimize2, MousePointerClick } from 'lucide-react'
import { BoxTerminal } from '@/components/BoxTerminal'
import { inferScreenMode, isSafeEmbedUrl } from '@/lib/screen-wall-helpers'
import type { ScreenTile } from '@/lib/screen-wall'

export const MATRIX_PANES = 4
/** A probe older than this is no longer called live. */
const STALE_MS = 90_000
const PANE_MODE_LABELS = { desktop: 'Desktop', browser: 'Browser', terminal: 'Terminal', app: 'App' } as const

/** The URL a pane may frame. The hub's own host is refused: with allow-same-origin it would escape its sandbox. The
 *  one exception is the authenticated screen proxy's own path, which only operator-configured feeds are served on. */
export function paneEmbedUrl(tile: ScreenTile, hubHost: string | null): string | null {
  if (tile.provenance !== 'measured_live' || tile.session_active === false) return null
  const url = isSafeEmbedUrl(tile.embedUrl ?? tile.embed_url)
  if (!url) return null
  if (url.startsWith('/')) return url
  if (hubHost && new URL(url).host === hubHost.toLowerCase()) return null
  return url
}

export function paneStatus(tile: ScreenTile, measuredAt: string, now: number | null): { label: string; dot: string } {
  if (tile.provenance === 'offline') return { label: 'Offline', dot: 'is-warn' }
  if (tile.provenance === 'unmeasured') return { label: 'Unmeasured', dot: '' }
  const age = now === null ? 0 : now - Date.parse(measuredAt)
  if (age > STALE_MS) return { label: `Stale · ${Math.round(age / 1000)}s`, dot: 'is-warn' }
  return { label: typeof tile.latencyMs === 'number' ? `Live · ${tile.latencyMs}ms` : 'Live', dot: 'is-ok' }
}

/** Tiles with a screen to frame come first, then agent-box terminals; the order does not change as probes do. */
export function orderForMatrix(tiles: ScreenTile[]): ScreenTile[] {
  const rank = (t: ScreenTile) => (t.embedUrl ? 0 : t.id.startsWith('tile-box-') ? 1 : 2)
  return [...tiles].sort((a, b) => rank(a) - rank(b))
}

export interface ScreenMatrixProps {
  layout: 'matrix' | 'spotlight'
  tiles: ScreenTile[]
  measuredAt: string
  hubHost: string | null
  takeovers: Record<string, boolean>
  takeoverBusy: Record<string, boolean>
  onToggleTakeover: (id: string) => void
}

export function ScreenMatrix({ layout, tiles, measuredAt, hubHost, takeovers, takeoverBusy, onToggleTakeover }: ScreenMatrixProps) {
  const [interact, setInteract] = useState<Record<string, boolean>>({})
  const [terminals, setTerminals] = useState<Record<string, boolean>>({})
  const [spotlightId, setSpotlightId] = useState<string | null>(null)
  const [fullId, setFullId] = useState<string | null>(null)
  const [now, setNow] = useState<number | null>(null)

  useEffect(() => {
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [measuredAt])

  useEffect(() => {
    if (!fullId) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setFullId(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fullId])

  const spotlight = tiles.find((t) => t.id === spotlightId)?.id ?? tiles[0]?.id

  return (
    <div className="hub-matrix" data-testid="screen-matrix" data-layout={layout}>
      {tiles.map((tile) => {
        const mode = inferScreenMode(tile)
        const url = paneEmbedUrl(tile, hubHost)
        const boxId = tile.id.startsWith('tile-box-') ? tile.id.slice('tile-box-'.length) : null
        const taken = Boolean(takeovers[tile.id])
        const interactive = taken || Boolean(interact[tile.id])
        const status = paneStatus(tile, measuredAt, now)
        const full = fullId === tile.id
        return (
          <section
            key={tile.id}
            className={`hub-pane${full ? ' is-full' : ''}${layout === 'spotlight' && spotlight === tile.id ? ' is-spotlight' : ''}`}
            data-testid={`screen-pane-${tile.id}`}
            aria-label={`${tile.agentName} screen`}
          >
            <header className="hub-pane-head">
              <span className="hub-pane-mode">{PANE_MODE_LABELS[mode]}</span>
              <strong className="apg-cut">{tile.agentName}</strong>
              <span className="apg-state" data-testid={`screen-pane-status-${tile.id}`} title={tile.reason ?? `Checked ${measuredAt}`}>
                <span className={`apg-dot ${status.dot}`} />
                {status.label}
              </span>
              <span className="hub-pane-actions">
                {url && !taken && tile.controlMode === 'view_only' && (
                  <button
                    type="button"
                    className="hub-pane-btn"
                    data-testid={`screen-interact-${tile.id}`}
                    aria-label={interact[tile.id] ? 'Lock' : 'Interact'}
                    aria-pressed={Boolean(interact[tile.id])}
                    onClick={() => setInteract((prev) => ({ ...prev, [tile.id]: !prev[tile.id] }))}
                  >
                    <MousePointerClick size={12} aria-hidden="true" />
                    <span>{interact[tile.id] ? 'Lock' : 'Interact'}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="hub-pane-btn"
                  data-testid={`screen-take-control-${tile.id}`}
                  aria-label={taken ? 'Release' : 'Take Control'}
                  aria-pressed={taken}
                  disabled={takeoverBusy[tile.id]}
                  onClick={() => {
                    setInteract((prev) => ({ ...prev, [tile.id]: false }))
                    onToggleTakeover(tile.id)
                  }}
                >
                  <Hand size={12} aria-hidden="true" />
                  <span>{taken ? 'Release' : 'Take Control'}</span>
                </button>
                {layout === 'spotlight' && spotlight !== tile.id && (
                  <button type="button" className="hub-pane-btn" aria-label={`Spotlight ${tile.agentName}`} onClick={() => setSpotlightId(tile.id)}>
                    <Focus size={12} aria-hidden="true" />
                  </button>
                )}
                <button
                  type="button"
                  className="hub-pane-btn"
                  data-testid={`screen-full-${tile.id}`}
                  aria-label={full ? `Exit full screen for ${tile.agentName}` : `Full screen ${tile.agentName}`}
                  aria-pressed={full}
                  onClick={() => setFullId(full ? null : tile.id)}
                >
                  {full ? <Minimize2 size={12} aria-hidden="true" /> : <Maximize2 size={12} aria-hidden="true" />}
                </button>
              </span>
            </header>
            <div className="hub-pane-body">
              {url ? (
                <>
                  <iframe
                    title={`${tile.agentName} live screen`}
                    src={url}
                    allow="clipboard-read; clipboard-write"
                    sandbox="allow-same-origin allow-scripts allow-forms allow-pointer-lock allow-modals"
                    tabIndex={interactive ? 0 : -1}
                  />
                  {interactive ? (
                    <span className="hub-pane-pill is-on">{taken ? 'You have control' : 'Input unlocked, no takeover'}</span>
                  ) : (
                    <div className="hub-pane-guard" data-testid={`screen-guard-${tile.id}`}>
                      <span className="hub-pane-pill">View only</span>
                    </div>
                  )}
                </>
              ) : boxId && terminals[tile.id] ? (
                <BoxTerminal boxId={boxId} onClose={() => setTerminals((prev) => ({ ...prev, [tile.id]: false }))} />
              ) : (
                <div className="hub-pane-empty">
                  <pre>{tile.previewLines.slice(-6).join('\n') || 'No output reported.'}</pre>
                  {boxId ? (
                    <button type="button" className="apg-btn apg-btn-sm" onClick={() => setTerminals((prev) => ({ ...prev, [tile.id]: true }))}>
                      Open Terminal
                    </button>
                  ) : (
                    <span className="apg-muted">
                      {tile.provenance === 'offline' ? 'Offline. The screen did not answer.' : 'No screen to embed.'}
                    </span>
                  )}
                </div>
              )}
            </div>
          </section>
        )
      })}
      {Array.from({ length: Math.max(0, MATRIX_PANES - tiles.length) }, (_, i) => (
        <section key={`empty-${i}`} className="hub-pane is-vacant">
          <span className="apg-muted">No screen in this pane. Set HUB_SCREEN_1_URL to HUB_SCREEN_4_URL or connect a screen provider.</span>
        </section>
      ))}
    </div>
  )
}
