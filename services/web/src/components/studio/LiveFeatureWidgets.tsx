'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Activity,
  BookOpen,
  GitBranch,
  MessageSquare,
  Monitor,
  RefreshCw,
  Timer,
} from 'lucide-react'
import { NowStrip } from '@/components/control/NowStrip'
import { DevMockBadge, useDevMock } from '@/components/control/DevMockContext'
import { TasteConstraintDeck } from '@/components/control/TasteConstraintDeck'
import { DecisionCards } from '@/components/control/DecisionCards'
import { Modal } from '@/components/ui/Modal'
import { inferProviderLabel, isSafeEmbedUrl, type ScreenSourceKind } from '@/lib/screen-wall-helpers'

type LoadState<T> = {
  loading: boolean
  data: T | null
  error: string | null
  status: number | null
}

function useJsonWidget<T>(url: string, reloadTick: number): LoadState<T> {
  const [state, setState] = useState<LoadState<T>>({
    loading: true,
    data: null,
    error: null,
    status: null,
  })

  useEffect(() => {
    let active = true
    setState((prev) => ({ ...prev, loading: true, error: null }))
    fetch(url, { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as T | null
        if (!active) return
        if (res.ok && json) {
          setState({ loading: false, data: json, error: null, status: res.status })
        } else {
          const msg =
            json && typeof json === 'object' && 'error' in (json as Record<string, unknown>)
              ? String((json as Record<string, unknown>).error)
              : `HTTP ${res.status}`
          setState({ loading: false, data: json, error: msg, status: res.status })
        }
      })
      .catch(() => {
        if (!active) return
        setState({ loading: false, data: null, error: 'Network unavailable', status: null })
      })
    return () => {
      active = false
    }
  }, [url, reloadTick])

  return state
}

function WidgetHeader({
  title,
  icon,
  href,
  mock = false,
  onReload,
}: {
  title: string
  icon: React.ReactNode
  href?: string
  mock?: boolean
  onReload?: () => void
}) {
  return (
    <div className="hub-card-head">
      <span className="hub-card-title">
        {icon}
        <span>{title}</span>
        {mock && <DevMockBadge />}
      </span>
      <span className="flex items-center gap-2">
        {onReload && (
          <button
            type="button"
            className="hub-icon-btn"
            aria-label={`Refresh ${title}`}
            title={`Refresh ${title}`}
            onClick={onReload}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        )}
        {href && (
          <Link href={href} className="text-xs font-medium text-[var(--accent)] no-underline hover:underline">
            Open
          </Link>
        )}
      </span>
    </div>
  )
}

export function OpsBriefWidget({ title = 'Ops Brief' }: { title?: string }) {
  const { devMock, fixtures } = useDevMock()
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/ops/brief', tick)
  const gapsState = useJsonWidget<{ available?: boolean; gaps?: Array<Record<string, unknown>>; count?: number; rule_of_three_threshold?: number }>(
    '/api/v1/capability-gaps',
    tick,
  )
  const data = devMock ? (fixtures.opsBrief as unknown as Record<string, unknown>) : state.data
  const gapItems = Array.isArray(gapsState.data?.gaps) ? gapsState.data.gaps : []
  const gapCount = typeof gapsState.data?.count === 'number' ? gapsState.data.count : gapItems.length
  const gapThreshold = typeof gapsState.data?.rule_of_three_threshold === 'number' ? gapsState.data.rule_of_three_threshold : 3
  const brief =
    data?.brief && typeof data.brief === 'object'
      ? (data.brief as Record<string, unknown>)
      : null
  const resultText = typeof data?.result === 'string' ? data.result : null
  const decisionNeeded =
    typeof data?.decision_needed === 'string' && data.decision_needed.trim()
      ? data.decision_needed
      : null
  const pendingCount = Number(brief?.quarantine_count ?? brief?.pending_asks ?? 0)
  const health = typeof brief?.health === 'string' ? brief.health : null
  const items = Array.isArray(data?.items)
    ? (data.items as Array<Record<string, unknown>>)
    : []

  return (
    <div className="hub-card" data-testid="widget-ops-brief">
      <WidgetHeader
        title={title}
        icon={<Activity size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/operations/approvals"
        mock={devMock}
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {!devMock && state.loading ? (
          <span className="text-[var(--muted)]">Loading live ops brief…</span>
        ) : !devMock && state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : (
          <div className="flex flex-col gap-2">
            {resultText && <p className="m-0 leading-relaxed text-[var(--text)]">{resultText}</p>}
            {brief && (
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
                  <div className="text-[10.5px] uppercase text-[var(--muted)]">Health</div>
                  <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">{health ?? 'unknown'}</div>
                </div>
                <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
                  <div className="text-[10.5px] uppercase text-[var(--muted)]">Pending Quarantine</div>
                  <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                    {Number.isFinite(pendingCount) ? pendingCount : 0}
                  </div>
                </div>
              </div>
            )}
            {decisionNeeded && (
              <div className="rounded border border-[var(--warn)] bg-[var(--warn-bg)] px-2.5 py-1.5 text-[var(--text)]">
                {decisionNeeded}
              </div>
            )}
            {!resultText && !brief && !decisionNeeded && items.length === 0 && (
              <span className="text-[var(--muted)]">Ops brief connected — awaiting triage data.</span>
            )}
            {items.length > 0 && (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {items.slice(0, 5).map((item, idx) => (
                  <li
                    key={String(item.id ?? idx)}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
                  >
                    <span className="font-medium text-[var(--text)]">
                      {String(item.title ?? item.label ?? item.name ?? `Brief item ${idx + 1}`)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <div
              className="mt-1 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-2"
              data-testid="ops-brief-capability-gaps"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Capability Gaps (Rule-of-{gapThreshold})
                </span>
                <span className="font-mono text-[10.5px] text-[var(--accent)]">
                  {gapsState.loading ? '…' : `${gapCount}`}
                </span>
              </div>
              {!gapsState.loading && gapItems.length === 0 ? (
                <div className="mt-1 text-[11px] text-[var(--muted)]">
                  {gapsState.data?.available === false
                    ? 'Gap ledger offline (0 reported).'
                    : 'No recurring capability gaps logged.'}
                </div>
              ) : (
                <ul className="m-0 mt-1.5 flex list-none flex-col gap-1 p-0">
                  {gapItems.slice(0, 3).map((g, idx) => {
                    const hits = Number(g.count ?? g.hits ?? 1)
                    const label = String(g.capability ?? g.name ?? g.gap_id ?? `gap-${idx + 1}`)
                    return (
                      <li key={String(g.gap_id ?? label ?? idx)} className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate text-[var(--text)]">{label}</span>
                        <span
                          className={`shrink-0 font-mono text-[10px] ${
                            hits >= gapThreshold ? 'text-[var(--warn)]' : 'text-[var(--muted)]'
                          }`}
                        >
                          {hits}/{gapThreshold}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function SpeedrunWidget({ title = 'Speedrun' }: { title?: string }) {
  const { devMock, fixtures } = useDevMock()
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/speedrun', tick)
  const data = devMock ? (fixtures.speedrun as unknown as Record<string, unknown>) : state.data
  const splits = Array.isArray(data?.active_splits)
    ? (data.active_splits as Array<Record<string, unknown>>)
    : []
  const needsYou = Array.isArray(data?.needs_you)
    ? (data.needs_you as Array<Record<string, unknown>>)
    : []

  return (
    <div className="hub-card" data-testid="widget-speedrun">
      <WidgetHeader
        title={title}
        icon={<Timer size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/speedrun"
        mock={devMock}
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {!devMock && state.loading ? (
          <span className="text-[var(--muted)]">Loading speedrun splits…</span>
        ) : !devMock && state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
              <div className="text-[10.5px] uppercase text-[var(--muted)]">Active Splits</div>
              <div className="mt-0.5 text-lg font-semibold text-[var(--text)]">{splits.length}</div>
            </div>
            <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
              <div className="text-[10.5px] uppercase text-[var(--muted)]">Needs You</div>
              <div className="mt-0.5 text-lg font-semibold text-[var(--text)]">{needsYou.length}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function TechTreeWidget({ title = 'Tech Tree' }: { title?: string }) {
  const { devMock, fixtures } = useDevMock()
  const [tick, setTick] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/tech-tree', tick)
  const data = devMock ? (fixtures.techTree as unknown as Record<string, unknown>) : state.data
  const nodes = Array.isArray(data?.nodes)
    ? (data.nodes as Array<Record<string, unknown>>)
    : Array.isArray(data?.tracks)
      ? (data.tracks as Array<Record<string, unknown>>)
      : []
  const unlockedCount = nodes.filter((n) => n.unlocked === true || n.status === 'unlocked').length
  const visibleNodes = expanded ? nodes : nodes.slice(0, 6)

  return (
    <div className="hub-card" data-testid="widget-tech-tree">
      <WidgetHeader
        title={title}
        icon={<GitBranch size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/harness"
        mock={devMock}
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {!devMock && state.loading ? (
          <span className="text-[var(--muted)]">Loading tech tree…</span>
        ) : !devMock && state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : nodes.length === 0 ? (
          <span className="text-[var(--muted)]">Tech tree connected — no nodes reported yet.</span>
        ) : (
          <div className="flex flex-col gap-1.5">
            <div className="text-[10.5px] font-mono text-[var(--muted)]">
              {unlockedCount} / {nodes.length} unlocked
            </div>
            {visibleNodes.map((n, idx) => {
              const isUnlocked = n.unlocked === true || n.status === 'unlocked'
              const statusLabel = isUnlocked ? 'unlocked' : String(n.status ?? 'locked')
              return (
                <div
                  key={String(n.id ?? idx)}
                  className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
                >
                  <span className="truncate font-medium text-[var(--text)]">
                    {String(n.title ?? n.name ?? n.label ?? n.pack_id ?? `Node ${idx + 1}`)}
                  </span>
                  <span
                    className={`shrink-0 font-mono text-[10px] uppercase ${
                      isUnlocked ? 'text-[var(--accent)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    {statusLabel}
                  </span>
                </div>
              )
            })}
            {nodes.length > 6 && (
              <button
                type="button"
                className="mt-1 self-start font-mono text-[11px] text-[var(--accent)] hover:underline"
                onClick={() => setExpanded((prev) => !prev)}
              >
                {expanded ? 'Show top 6 nodes' : `View full ${nodes.length}-node Tech Tree →`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function NowStripWidget() {
  return (
    <div data-testid="widget-now-strip">
      <NowStrip />
    </div>
  )
}

export function TasteConstraintDeckWidget() {
  return (
    <div data-testid="widget-taste-constraint-deck">
      <TasteConstraintDeck />
    </div>
  )
}

export function DecisionCardsWidget() {
  return (
    <div data-testid="widget-decision-cards">
      <DecisionCards />
    </div>
  )
}

export function SubagentChatWidget({ title = 'Subagent Chat' }: { title?: string }) {
  const { devMock, fixtures } = useDevMock()
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/chat/subagents', tick)
  const data = devMock ? (fixtures.subagentChat as unknown as Record<string, unknown>) : state.data
  const streams = Array.isArray(data?.streams)
    ? (data.streams as Array<Record<string, unknown>>)
    : Array.isArray(data?.threads)
      ? (data.threads as Array<Record<string, unknown>>)
      : []

  return (
    <div className="hub-card" data-testid="widget-subagent-chat">
      <WidgetHeader
        title={title}
        icon={<MessageSquare size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/chat"
        mock={devMock}
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {!devMock && state.loading ? (
          <span className="text-[var(--muted)]">Loading subagent feed…</span>
        ) : !devMock && state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : streams.length === 0 ? (
          <span className="text-[var(--muted)]">Subagent feed live — no active streams yet.</span>
        ) : (
          <div className="flex flex-col gap-1.5">
            {streams.slice(0, 5).map((stream, idx) => {
              const messages = Array.isArray(stream.messages)
                ? (stream.messages as Array<Record<string, unknown>>)
                : []
              const latest = messages.length > 0 ? messages[messages.length - 1] : null
              const agentLabel = String(
                stream.subagentName ?? stream.parentAgentName ?? stream.agent ?? `subagent-${idx + 1}`,
              )
              const statusLabel = String(stream.status ?? 'unmeasured')
              const previewText = latest?.text
                ? String(latest.text)
                : typeof stream.reason === 'string' && stream.reason
                  ? stream.reason
                  : `${messages.length} messages`
              return (
                <div
                  key={String(stream.id ?? idx)}
                  className="flex flex-col gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[10.5px] font-semibold text-[var(--accent)]">
                      {agentLabel}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] uppercase text-[var(--muted)]">
                      {statusLabel}
                    </span>
                  </div>
                  <span className="truncate text-[var(--text)]">{previewText}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

export function ScreensWallWidget({ title = 'Screens Wall' }: { title?: string }) {
  const { devMock, fixtures } = useDevMock()
  const [tick, setTick] = useState(0)
  const [modeFilter, setModeFilter] = useState<'all' | 'terminal' | 'browser' | 'desktop' | 'app'>('all')
  const [expandedScreen, setExpandedScreen] = useState<Record<string, unknown> | null>(null)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/screens/wall', tick)
  const data = devMock ? (fixtures.screensWall as unknown as Record<string, unknown>) : state.data
  const screens = Array.isArray(data?.tiles)
    ? (data.tiles as Array<Record<string, unknown>>)
    : Array.isArray(data?.screens)
      ? (data.screens as Array<Record<string, unknown>>)
      : []
  const inferMode = (s: Record<string, unknown>): 'terminal' | 'browser' | 'desktop' | 'app' => {
    const raw = typeof s.mode === 'string' ? s.mode : ''
    if (raw === 'terminal' || raw === 'browser' || raw === 'desktop' || raw === 'app') return raw
    const sk = typeof s.sourceKind === 'string' ? s.sourceKind : ''
    if (sk === 'browser') return 'browser'
    if (sk === 'desktop_vnc') return 'desktop'
    if (sk === 'app_preview') return 'app'
    return 'terminal'
  }
  const modeCounts = screens.reduce<Record<'terminal' | 'browser' | 'desktop' | 'app', number>>(
    (acc, s) => {
      acc[inferMode(s)] += 1
      return acc
    },
    { terminal: 0, browser: 0, desktop: 0, app: 0 },
  )
  const filteredScreens = modeFilter === 'all' ? screens : screens.filter((s) => inferMode(s) === modeFilter)
  const modeTabs: Array<{ id: 'all' | 'terminal' | 'browser' | 'desktop' | 'app'; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'terminal', label: 'Terminal' },
    { id: 'browser', label: 'Browser' },
    { id: 'desktop', label: 'Desktop' },
    { id: 'app', label: 'App' },
  ]
  const expandedEmbedUrl = expandedScreen
    ? isSafeEmbedUrl(typeof expandedScreen.embedUrl === 'string' ? expandedScreen.embedUrl : null)
    : null

  return (
    <div className="hub-card" data-testid="widget-screens-wall">
      <WidgetHeader
        title={title}
        icon={<Monitor size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/screens"
        mock={devMock}
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="flex flex-col gap-2 p-3 text-xs">
        <div
          role="tablist"
          aria-label="Filter screens widget by mode"
          data-testid="widget-screen-mode-tabs"
          className="flex flex-wrap gap-1"
        >
          {modeTabs.map((tab) => {
            const count = tab.id === 'all' ? screens.length : modeCounts[tab.id]
            const active = modeFilter === tab.id
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`widget-screen-mode-${tab.id}`}
                onClick={() => setModeFilter(tab.id)}
                className={`cursor-pointer rounded border px-2 py-0.5 text-[11px] font-medium ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--raised)] text-[var(--text)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {tab.label} ({count})
              </button>
            )
          })}
        </div>
        {!devMock && state.loading ? (
          <span className="text-[var(--muted)]">Probing screen wall…</span>
        ) : !devMock && state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : filteredScreens.length === 0 ? (
          <div className="flex flex-col gap-2" data-testid="widget-screens-empty">
            <span className="text-[var(--muted)]">
              {screens.length === 0
                ? 'No active streaming screens — plug in a SPEC-0087 screen-provider pack (ttyd, neko, noVNC, or rex).'
                : `No active ${modeFilter} screens.`}
            </span>
            <Link
              href="/connect"
              className="w-fit font-medium text-[var(--accent)] no-underline hover:underline"
            >
              Install a screen pack
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {filteredScreens.slice(0, 6).map((s, idx) => {
              const status = String(s.status ?? 'unmeasured')
              const modeLabel = inferMode(s)
              const providerLabel = inferProviderLabel({
                providerPack: typeof s.providerPack === 'string' ? s.providerPack : undefined,
                sourceKind: typeof s.sourceKind === 'string' ? (s.sourceKind as ScreenSourceKind) : undefined,
                id: typeof s.id === 'string' ? s.id : undefined,
              })
              const trustZone = typeof s.trustZone === 'string' && s.trustZone ? s.trustZone : 'unassigned'
              const dotClass =
                status === 'live'
                  ? 'bg-[var(--live)]'
                  : status === 'idle'
                    ? 'bg-[var(--warn)]'
                    : 'bg-[var(--muted)] opacity-60'
              return (
                <button
                  key={String(s.id ?? idx)}
                  type="button"
                  data-screen-status={status}
                  data-testid={`widget-screen-tile-${String(s.id ?? idx)}`}
                  onClick={() => setExpandedScreen(s)}
                  className="flex cursor-pointer flex-col gap-1.5 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-2 text-left text-inherit hover:border-[var(--accent)]"
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="truncate font-medium text-[var(--text)]">
                      {String(s.laneLabel ?? s.agentName ?? s.title ?? s.label ?? s.id ?? `Screen ${idx + 1}`)}
                    </span>
                    <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} title={status} aria-label={status} />
                  </div>
                  <div className="flex flex-wrap items-center gap-1 font-mono text-[10px]">
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg)] px-1.5 py-0.5 text-[var(--text)]">
                      {modeLabel}
                    </span>
                    <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg)] px-1.5 py-0.5 text-[var(--accent)]">
                      {providerLabel}
                    </span>
                    <span className="truncate rounded border border-[var(--border-subtle)] bg-[var(--bg)] px-1.5 py-0.5 text-[var(--muted)]">
                      {trustZone}
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        )}
      </div>
      {expandedScreen && (
        <Modal
          open
          size="lg"
          testId="screens-widget-modal"
          title={String(expandedScreen.agentName ?? expandedScreen.laneLabel ?? expandedScreen.id ?? 'Screen')}
          subtitle={`${inferProviderLabel({
            providerPack: typeof expandedScreen.providerPack === 'string' ? expandedScreen.providerPack : undefined,
            sourceKind:
              typeof expandedScreen.sourceKind === 'string'
                ? (expandedScreen.sourceKind as ScreenSourceKind)
                : undefined,
            id: typeof expandedScreen.id === 'string' ? expandedScreen.id : undefined,
          })} · ${typeof expandedScreen.trustZone === 'string' ? expandedScreen.trustZone : 'unassigned'} · ${expandedScreen.controlMode === 'takeover_ready' ? 'takeover-ready' : 'view-only'}`}
          icon={<Monitor size={16} aria-hidden="true" />}
          onClose={() => setExpandedScreen(null)}
        >
          <div className="flex flex-col gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-[var(--muted)]">
              <span>status: {String(expandedScreen.status ?? 'unmeasured')}</span>
              <span>·</span>
              <span>provenance: {String(expandedScreen.provenance ?? 'unmeasured')}</span>
              {expandedScreen.host ? (
                <>
                  <span>·</span>
                  <span>host: {String(expandedScreen.host)}</span>
                </>
              ) : null}
              {devMock && <DevMockBadge />}
            </div>
            {expandedEmbedUrl && (
              <iframe
                title={`${String(expandedScreen.agentName ?? expandedScreen.laneLabel ?? 'Screen')} stream`}
                src={expandedEmbedUrl}
                sandbox="allow-scripts allow-forms"
                loading="lazy"
                className="h-80 w-full rounded border border-[var(--border)] bg-[var(--bg)]"
              />
            )}
            <pre className="m-0 whitespace-pre-wrap break-words rounded border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text)]">
              {Array.isArray(expandedScreen.previewLines) && expandedScreen.previewLines.length > 0
                ? expandedScreen.previewLines.map(String).join('\n')
                : 'No preview lines available.'}
            </pre>
          </div>
        </Modal>
      )}
    </div>
  )
}

export function DictionaryWidget({ title = 'Dictionary' }: { title?: string }) {
  const { devMock, fixtures } = useDevMock()
  const [query, setQuery] = useState('')
  const [tick, setTick] = useState(0)
  const url = `/api/v1/dictionary?page=1${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''}`
  const state = useJsonWidget<{ cards?: Array<Record<string, unknown>>; items?: Array<Record<string, unknown>>; total?: number }>(url, tick)
  const rawItems = devMock
    ? (fixtures.dictionary.cards as unknown as Array<Record<string, unknown>>)
    : Array.isArray(state.data?.cards)
      ? state.data.cards
      : Array.isArray(state.data?.items)
        ? state.data.items
        : []
  const items = query.trim() && devMock
    ? rawItems.filter((it) =>
        `${String(it.term ?? '')} ${String(it.summary ?? '')}`.toLowerCase().includes(query.trim().toLowerCase()),
      )
    : rawItems

  return (
    <div className="hub-card" data-testid="widget-dictionary">
      <WidgetHeader
        title={title}
        icon={<BookOpen size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/dictionary"
        mock={devMock}
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="flex flex-col gap-2 p-3 text-xs">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search visual dictionary…"
          className="hub-studio-input w-full"
          aria-label="Search visual dictionary"
        />
        {!devMock && state.loading ? (
          <span className="text-[var(--muted)]">Searching dictionary…</span>
        ) : !devMock && state.error ? (
          <span className="text-[var(--muted)]">Standby ({state.error})</span>
        ) : items.length === 0 ? (
          <span className="text-[var(--muted)]">No matching entries.</span>
        ) : (
          <div className="flex flex-col gap-1.5">
            {items.slice(0, 5).map((item, idx) => (
              <div
                key={String(item.id ?? item.term ?? idx)}
                className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
              >
                <div className="font-medium text-[var(--text)]">
                  {String(item.term ?? item.title ?? item.name ?? `Entry ${idx + 1}`)}
                </div>
                {item.definition || item.summary ? (
                  <div className="mt-0.5 truncate text-[var(--muted)]">
                    {String(item.definition ?? item.summary)}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
