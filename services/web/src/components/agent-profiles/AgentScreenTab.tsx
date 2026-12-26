'use client'

import { useState } from 'react'
import type { NormalizedAgentProfile } from './AgentProfileData'

export interface AgentScreenTabProps {
  profile: NormalizedAgentProfile
  activeLaneId: string
  onSelectLane: (laneId: string) => void
}

type Feed = NormalizedAgentProfile['screen']['feeds'][number]
type Mode = Feed['mode']

const MODES: { id: Mode; label: string }[] = [
  { id: 'terminal', label: 'Terminal PTY' },
  { id: 'browser', label: 'Browser' },
  { id: 'vnc', label: 'Desktop VNC' },
]

const LANE_DOT = { working: 'is-ok', verifying: 'is-ok', blocked: 'is-warn', idle: '' } as const
const FEED_DOT = { live: 'is-ok', idle: '', unavailable: 'is-warn' } as const

const fillTone = (pct: number) => (pct >= 85 ? 'is-bad' : pct >= 70 ? 'is-warn' : 'is-info')

function Fill({ pct }: { pct: number }) {
  return (
    <span className="apg-bar-4" style={{ display: 'block' }} aria-hidden="true">
      <span className={`apg-bar-4-fill ${fillTone(pct)}`} style={{ display: 'block', width: `${Math.min(100, Math.max(0, pct))}%` }} />
    </span>
  )
}

export function AgentScreenTab(props: AgentScreenTabProps) {
  return <ScreenConsole key={props.profile.id} {...props} />
}

function ScreenConsole({ profile, activeLaneId, onSelectLane }: AgentScreenTabProps) {
  const [modeByLane, setModeByLane] = useState<Record<string, Mode>>({})
  const [takeover, setTakeover] = useState<Record<string, boolean>>({})

  const lane = profile.lanes.find((l) => l.id === activeLaneId) ?? profile.lanes[0]
  if (!lane) {
    return <div className="apg-tab-layout"><p className="apg-muted">No lanes reported for this agent.</p></div>
  }
  const laneFeeds = profile.screen.feeds.filter((f) => f.laneId === lane.id)
  const mode = modeByLane[lane.id] ?? laneFeeds[0]?.mode ?? 'terminal'
  const feed = laneFeeds.find((f) => f.mode === mode)
  const canTakeOver = feed?.controlMode === 'takeover-ready' && feed.status !== 'unavailable'
  const takingOver = canTakeOver && !!takeover[feed.id]
  const modeLabel = MODES.find((m) => m.id === mode)!.label

  return (
    <div className="apg-tab-layout">
      <div className="apg-overview-scroll" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', gap: 8, flexShrink: 0 }} role="group" aria-label="Parallel lanes">
          {profile.lanes.map((l) => (
            <button
              key={l.id}
              type="button"
              aria-pressed={l.id === lane.id}
              onClick={() => onSelectLane(l.id)}
              style={{
                font: 'inherit', fontSize: 12, textAlign: 'left', color: 'var(--text)', cursor: 'pointer', minWidth: 0,
                padding: '8px 10px', borderRadius: 6, background: l.id === lane.id ? 'var(--raised)' : 'var(--surface)',
                border: `1px solid ${l.id === lane.id ? 'var(--info)' : 'var(--border)'}`,
                display: 'flex', flexDirection: 'column', gap: 4,
              }}
            >
              <span style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <strong className="apg-cut">{l.label} · {l.code}</strong>
                <span className="apg-state"><span className={`apg-dot ${LANE_DOT[l.status]}`} />{l.status}</span>
              </span>
              <span className="apg-cut apg-muted">{l.host} · {l.runtimeBackend}</span>
              <span className="apg-num apg-muted" style={{ textAlign: 'left' }}>Context {l.contextFillPct}%</span>
              <Fill pct={l.contextFillPct} />
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
          <div className="apg-seg-toggle" role="group" aria-label="Feed mode">
            {MODES.map((m) => (
              <button key={m.id} type="button" className="apg-seg-btn" aria-pressed={m.id === mode} onClick={() => setModeByLane((p) => ({ ...p, [lane.id]: m.id }))}>
                {m.label}
              </button>
            ))}
          </div>
          <div className="apg-seg-toggle" role="group" aria-label="Control mode">
            <button type="button" className="apg-seg-btn" aria-pressed={!takingOver} onClick={() => feed && setTakeover((p) => ({ ...p, [feed.id]: false }))}>
              View-Only
            </button>
            <button type="button" className="apg-seg-btn" aria-pressed={takingOver} disabled={!canTakeOver} onClick={() => feed && setTakeover((p) => ({ ...p, [feed.id]: true }))}>
              Takeover-Ready
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
          <section className="apg-panel is-static" aria-label={`${modeLabel} feed`} style={{ flex: '999 1 480px' }}>
            <div className="apg-panel-head">
              <div className="apg-panel-titles">
                <h3 className="apg-panel-title">{modeLabel}</h3>
                <span className="apg-panel-meta">{feed ? `${feed.host} · ${feed.target}` : `${lane.label} · ${lane.code}`}</span>
              </div>
              <span className="apg-state">
                <span className={`apg-dot ${feed ? FEED_DOT[feed.status] : ''}`} />
                {feed ? feed.status : 'no feed'}
              </span>
            </div>

            {!feed && (
              <div className="apg-pad apg-muted">No {modeLabel} feed is reported for this lane.</div>
            )}

            {feed?.mode === 'terminal' && (
              <div className="apg-terminal-frame apg-pad">
                {feed.status === 'unavailable' ? 'Terminal unavailable.' : feed.terminalLines?.join('\n') || 'No terminal output reported.'}
              </div>
            )}

            {feed?.mode === 'browser' && (
              <div className="apg-browser-frame">
                <div className="apg-kv-row">
                  <span className="apg-muted">URL</span>
                  <span className="apg-kv-val apg-mono">{feed.browserUrl ?? 'not reported'}</span>
                </div>
                <div className="apg-pad">
                  <strong>{feed.browserTitle ?? 'Untitled page'}</strong>
                  <span>{feed.browserNotes ?? 'No notes reported.'}</span>
                  <span className="apg-muted">No page image is connected. Only the reported address and notes are shown.</span>
                </div>
              </div>
            )}

            {feed?.mode === 'vnc' && (
              <div className="apg-vnc-frame apg-pad">
                <strong>{feed.status === 'live' ? 'Desktop reported live' : `Desktop ${feed.status}`}</strong>
                <span>{feed.vncNote ?? 'No note reported.'}</span>
                <span className="apg-muted">
                  Resolution {feed.vncResolution ?? 'not reported'}. No VNC picture is connected to this view.
                </span>
              </div>
            )}

            <div className="apg-card-foot">
              {takingOver
                ? 'Takeover selected in this view. No input is sent to the lane.'
                : feed?.controlMode === 'takeover-ready'
                  ? 'View only. Takeover is offered for this feed.'
                  : 'View only. Takeover is not offered for this feed.'}
            </div>
          </section>

          <section className="apg-panel is-static" aria-label="Working set and locks" style={{ flex: '1 1 280px' }}>
            <div className="apg-panel-head">
              <h3 className="apg-panel-title">Working set and locks</h3>
              <span className="apg-panel-meta">{lane.code}</span>
            </div>
            <div className="apg-list-label">Worktree</div>
            <div className="apg-list-row apg-mono" style={{ overflowWrap: 'anywhere' }}>{lane.worktree}</div>
            {([
              ['Touched files', lane.touchedFiles, 'No files touched.'],
              ['Held locks', lane.locks, 'No locks held.'],
              ['Dead ends already ruled out', lane.deadEnds, 'None recorded.'],
            ] as const).map(([title, items, empty]) => (
              <div key={title}>
                <div className="apg-list-label">{title}</div>
                {items.length === 0 && <div className="apg-list-row apg-muted">{empty}</div>}
                {items.map((item) => (
                  <div key={item} className="apg-list-row" style={{ justifyContent: 'flex-start', overflowWrap: 'anywhere' }}>{item}</div>
                ))}
              </div>
            ))}
            <div className="apg-list-label">Context rot</div>
            <div className="apg-kv-row">
              <span className="apg-muted">Context fill</span>
              <span className="apg-kv-val">{lane.contextFillPct}%</span>
            </div>
            <div style={{ padding: '0 12px 8px' }}><Fill pct={lane.contextFillPct} /></div>
            <div className="apg-kv-row">
              <span className="apg-muted">Compactions</span>
              <span className="apg-kv-val">{lane.compactions}</span>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
