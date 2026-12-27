'use client'

import Link from 'next/link'
import { createContext, useContext, useMemo, type ReactNode } from 'react'
import {
  BookOpen,
  CheckCircle2,
  Database,
  GitBranch,
  GitPullRequest,
  PauseCircle,
  Repeat,
} from 'lucide-react'
import { BrandIcon } from '../BrandIcon'
import { roleOf } from '../RolePictogram'
import {
  kpiRole,
  roleKpis,
  type NormalizedAgentProfile,
  type ProfileTab,
} from './AgentProfileData'
import type { LiveTelemetryResponse } from '@/app/api/v1/agents/live-telemetry/route'
import type { DataMode } from './useLiveTelemetry'

export type AgentWidgetStopState = 'running' | 'paused' | 'draining' | 'killed' | 'quarantined'

export interface AgentProfileWidgetContextValue {
  profile: NormalizedAgentProfile
  bio: string
  stopState: AgentWidgetStopState
  avgFollowRate: number
  dataMode: DataMode
  liveTelemetry: LiveTelemetryResponse | null
  onOpenModal?: (modal: string) => void
  onSelectTab?: (tab: ProfileTab) => void
  heroBanner?: ReactNode
  profilesById?: Record<string, NormalizedAgentProfile>
}

export const AgentProfileDataContext = createContext<AgentProfileWidgetContextValue | null>(null)

export function useAgentProfileData(): AgentProfileWidgetContextValue | null {
  return useContext(AgentProfileDataContext)
}

export const AVAILABLE_AGENT_OPTIONS = [
  { id: '', label: 'Active route agent' },
  { id: 'builder', label: 'Builder' },
  { id: 'verifier', label: 'Verifier' },
  { id: 'researcher', label: 'Researcher' },
  { id: 'coordinator', label: 'Coordinator' },
  { id: 'steward', label: 'Knowledge Steward' },
] as const

export type AgentSignalState = 'working' | 'idle' | 'blocked' | 'paused'

/** Fluid dot / animated signal SVG avatar — ZERO human faces (ui-taste-and-locks rule 10). */
export function AgentSignalAvatar({
  state = 'idle',
  size = 36,
  label = 'Agent signal',
}: {
  state?: AgentSignalState
  size?: number
  label?: string
}) {
  const fillVar =
    state === 'blocked'
      ? 'var(--warn)'
      : state === 'paused'
        ? 'var(--muted)'
        : state === 'working'
          ? 'var(--accent)'
          : 'var(--info)'
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      role="img"
      aria-label={`${label} (${state})`}
      className={`apw-signal-avatar is-${state}`}
    >
      <circle cx="20" cy="20" r="18" fill="none" stroke="var(--border)" strokeWidth="1" />
      <circle
        cx="20"
        cy="20"
        r="12"
        fill="none"
        stroke={fillVar}
        strokeWidth="1.5"
        strokeOpacity="0.45"
        strokeDasharray={state === 'working' ? '6 4' : undefined}
      />
      <circle cx="20" cy="20" r="5.5" fill={fillVar} />
      <circle cx="28" cy="12" r="2.2" fill={fillVar} fillOpacity={state === 'paused' ? 0.4 : 0.9} />
    </svg>
  )
}

function resolveTargetLabel(agentId?: string, ctx?: AgentProfileWidgetContextValue | null): {
  id: string
  name: string
  role: string
  profile: NormalizedAgentProfile | null
} {
  const trimmed = (agentId ?? '').trim()
  if (trimmed && ctx?.profilesById?.[trimmed]) {
    const p = ctx.profilesById[trimmed]
    return { id: p.id, name: p.name, role: p.role, profile: p }
  }
  if (!trimmed && ctx?.profile) {
    return { id: ctx.profile.id, name: ctx.profile.name, role: ctx.profile.role, profile: ctx.profile }
  }
  if (trimmed && ctx?.profile && ctx.profile.id === trimmed) {
    return { id: ctx.profile.id, name: ctx.profile.name, role: ctx.profile.role, profile: ctx.profile }
  }
  const id = trimmed || 'agent'
  const pretty = id.charAt(0).toUpperCase() + id.slice(1)
  return { id, name: pretty, role: roleOf(id, pretty), profile: null }
}

/** Shared by Agent Profile Overview and Work tabs. */
export function OrgChart({ profile }: { profile: NormalizedAgentProfile }) {
  const { reportsTo, peers, directReports } = profile.org
  return (
    <div className="apg-summary apg-org">
      <div>Reports to<strong>{reportsTo.name} · {reportsTo.role}</strong></div>
      <div>This agent<strong>{profile.name}</strong></div>
      <div>Peers<span>{peers.map((p) => p.name).join(', ') || 'None'}</span></div>
      <div>Direct reports<span>{directReports.map((p) => p.name).join(', ') || 'None'}</span></div>
    </div>
  )
}

export interface AgentWidgetProps {
  agentId?: string
  title?: string
  view?: string
}

export function AgentProfileHeaderWidget({ agentId, title }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  if (ctx?.heroBanner && target.profile && ctx.profile.id === target.profile.id) {
    return <div data-testid="widget-agent-profile-header">{ctx.heroBanner}</div>
  }
  const stopState = ctx?.stopState ?? 'running'
  const sigState: AgentSignalState =
    stopState === 'running' ? 'working' : stopState === 'quarantined' ? 'blocked' : 'paused'
  return (
    <div className="apw-card apw-header" data-testid="widget-agent-profile-header">
      <AgentSignalAvatar state={sigState} size={42} label={target.name} />
      <div className="apw-header-copy">
        <div className="apw-header-top">
          <h3 className="apw-title">{title || target.name}</h3>
          <span className={`apw-pill is-${sigState}`}>{stopState}</span>
        </div>
        <p className="apw-sub">
          {target.role}
          {target.profile ? ` · ${target.profile.harness.runtime.isolation}` : ` · @${target.id}`}
        </p>
      </div>
      {target.profile && (
        <Link href={`/agents/${encodeURIComponent(target.id)}`} className="apw-link">
          Open profile
        </Link>
      )}
    </div>
  )
}

export function AgentAboutWidget({ agentId, title, view = 'full' }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  const rawPurpose = target.profile?.purpose?.trim()
  const bio = isLive
    ? rawPurpose && rawPurpose !== 'unknown'
      ? rawPurpose
      : `No live bio recorded for @${target.id} yet.`
    : target.profile && ctx?.profile.id === target.profile.id
      ? ctx.bio
      : `${target.name} operates as a ${target.role} inside isolated worktrees with deterministic checks before merge.`
  return (
    <div
      className="apw-card apw-about"
      data-testid="widget-agent-about"
      onClick={() => target.profile && ctx?.onOpenModal?.('prompts')}
    >
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'About'}</h3>
        <span className="apw-meta">
          {!isLive && target.profile
            ? `${target.profile.work.active.repo} · ${target.profile.harness.runtime.isolation}`
            : `@${target.id}`}
        </span>
      </div>
      <p className="apw-prose">{bio}</p>
      {view !== 'brief' && !isLive && (
        <p className="apw-sub">
          Operates inside isolated worktrees with deterministic TypeScript, lint, and cross-family review checks before merge.
        </p>
      )}
    </div>
  )
}

export function AgentRoleKpisWidget({ agentId, title, view = 'visual' }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  const s = ctx?.liveTelemetry?.summary
  const cb = ctx?.liveTelemetry?.codexbar
  const le = ctx?.liveTelemetry?.loopEngine
  const bars = view !== 'compact'

  const loopEngineSub =
    le?.httpStatus != null
      ? le.latencyMs != null
        ? `HTTP ${le.httpStatus} · ${le.latencyMs}ms`
        : `HTTP ${le.httpStatus}`
      : le?.configured === false
        ? 'LOOP_ENGINE_API_URL unset'
        : 'probe unreachable'

  const kpis = isLive
    ? [
        {
          label: 'Quota Pool Headroom',
          value: s?.quotaHeadroomPct != null ? `${s.quotaHeadroomPct}%` : 'unmeasured',
          sub: cb?.status === 'measured' ? 'Live · codexbar' : 'unmeasured',
          pct: s?.quotaHeadroomPct ?? undefined,
          warn: s?.quotaHeadroomPct != null && s.quotaHeadroomPct < 30,
          modal: 'quota',
        },
        {
          label: 'Active Lanes (Rex)',
          value: s?.activeRexWindows != null ? String(s.activeRexWindows) : 'unmeasured',
          sub: ctx?.liveTelemetry?.rex.status === 'measured' ? 'Live · rex window ls' : 'unmeasured',
          pct: undefined,
          warn: false,
          modal: 'runtime',
        },
        {
          label: 'Loop Engine Health',
          value: s?.loopEngineStatus === 'connected' ? 'Connected' : 'not connected',
          sub: loopEngineSub,
          pct: undefined,
          warn: s?.loopEngineStatus !== 'connected',
          modal: 'runs',
        },
        {
          label: 'Connected Sources',
          value: s ? `${s.connectedSources}/3` : 'unmeasured',
          sub: s ? `${s.unmeasuredCount} unmeasured` : 'awaiting probe',
          pct: s ? Math.round((s.connectedSources / 3) * 100) : undefined,
          warn: s ? s.connectedSources < 2 : true,
          modal: 'policies',
        },
      ]
    : target.profile
      ? roleKpis(target.profile).map((k) => ({ ...k }))
      : [
          { label: 'Agent', value: target.name, sub: target.role, pct: undefined, warn: false, modal: 'runs' },
          { label: 'Telemetry', value: 'unknown', sub: 'open /agents/[agent]', pct: undefined, warn: false, modal: 'runs' },
        ]

  return (
    <div
      className="apw-card"
      data-testid="widget-agent-role-kpis"
      data-kpi-role={isLive ? 'live' : target.profile ? kpiRole(target.profile) : 'unbound'}
    >
      {title && (
        <div className="apw-head">
          <h3 className="apw-panel-title">{title}</h3>
        </div>
      )}
      <div className="apw-kpi-grid">
        {kpis.map((kpi) => (
          <button
            key={kpi.label}
            type="button"
            className="apw-kpi-tile"
            onClick={() => target.profile && ctx?.onOpenModal?.(kpi.modal)}
          >
            <span className="apw-kpi-lbl">{kpi.label}</span>
            <span className="apw-kpi-val">{kpi.value}</span>
            <span className={`apw-kpi-sub${kpi.warn ? ' is-warn' : ''}`}>{kpi.sub}</span>
            {bars && kpi.pct !== undefined && (
              <span className="apw-bar" aria-hidden="true">
                <span
                  className={`apw-bar-fill ${kpi.warn ? 'is-warn' : 'is-ok'}`}
                  style={{ width: `${Math.max(0, Math.min(100, kpi.pct))}%` }}
                />
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}

export function AgentNowWidget({ agentId, title, view = 'progress' }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  const stopState = ctx?.stopState ?? 'running'
  const paused = stopState !== 'running'
  if (isLive) {
    const rexCount = ctx?.liveTelemetry?.rex.status === 'measured' ? ctx.liveTelemetry.rex.windowCount : null
    return (
      <div className="apw-card apw-now" data-testid="widget-agent-now">
        <div className="apw-head">
          <div className="apw-now-status">
            <span className="apw-panel-title">{title || 'Now'}</span>
            <span className="apw-meta">idle</span>
          </div>
          <span className="apw-meta apw-mono">@{target.id}</span>
        </div>
        <p className="apw-sub">
          {rexCount !== null
            ? `Idle · no live run active (${rexCount} Rex ${rexCount === 1 ? 'window' : 'windows'} observed).`
            : 'Idle · no live data yet.'}
        </p>
      </div>
    )
  }
  const active = target.profile?.work.active
  if (!active) {
    return (
      <div className="apw-card" data-testid="widget-agent-now">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Now'}</h3>
          <span className="apw-meta">@{target.id}</span>
        </div>
        <p className="apw-sub">No active task telemetry attached to this page.</p>
      </div>
    )
  }
  const currentStep = active.steps.find((s) => s.active) ?? active.steps[active.steps.length - 1]
  const currentStepIdx = Math.max(1, active.steps.findIndex((s) => s.active) + 1)
  return (
    <div
      className={`apw-card apw-now${paused ? ' is-paused' : ''}`}
      data-testid="widget-agent-now"
      onClick={() => ctx?.onOpenModal?.('active')}
    >
      <div className="apw-head">
        <div className="apw-now-status">
          {paused ? <PauseCircle size={14} aria-hidden="true" /> : <span className="apw-live-dot" aria-hidden="true" />}
          <span className="apw-panel-title">{paused ? stopState : `Working on ${active.code}`}</span>
          {!paused && <span className="apw-meta">{active.title}</span>}
        </div>
        <div className="apw-meta apw-mono">
          {paused ? (
            <span>Paused</span>
          ) : (
            <>
              <GitBranch size={11} aria-hidden="true" /> {active.branch} · Step {currentStepIdx}/{active.steps.length} · {active.elapsed}
            </>
          )}
        </div>
      </div>
      {view !== 'compact' && (
        <div className="apw-now-segments" aria-label={`${active.progressPct}% complete`}>
          {active.steps.map((st) => (
            <span
              key={st.id}
              className={`apw-now-seg${st.done ? ' is-done' : st.active && !paused ? ' is-active' : ''}`}
              title={st.label}
            />
          ))}
        </div>
      )}
      <p className="apw-sub">{paused ? 'Review stop controls in Access.' : currentStep?.label}</p>
    </div>
  )
}

export function AgentTasksWidget({ agentId, title, view = 'bars' }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  const weeks = target.profile?.contributionWeeks.weeks ?? []
  const weekTotals = useMemo(
    () => weeks.map((w) => ({ from: w[0].dateLabel, runs: w.reduce((n, d) => n + d.count, 0) })),
    [weeks],
  )
  if (isLive) {
    return (
      <div className="apw-card" data-testid="widget-agent-tasks">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Tasks'}</h3>
          <span className="apw-meta">idle</span>
        </div>
        <p className="apw-sub">No live task history yet. Switch to Dev Mock for sample charts.</p>
      </div>
    )
  }
  if (!target.profile) {
    return (
      <div className="apw-card" data-testid="widget-agent-tasks">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Tasks'}</h3>
          <span className="apw-meta">@{target.id}</span>
        </div>
        <p className="apw-sub">Task contribution history is bound on /agents/{target.id}.</p>
      </div>
    )
  }
  const last10 = weekTotals.slice(-10)
  const maxW = Math.max(1, ...last10.map((w) => w.runs))
  const stats = target.profile.profileStats
  return (
    <div className="apw-card" data-testid="widget-agent-tasks" onClick={() => ctx?.onOpenModal?.('runs')}>
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'Tasks'}</h3>
        <span className="apw-meta">{stats.prsShipped.value} tasks · {stats.activeStreakDays}d streak</span>
      </div>
      {view === 'quarter' || view === 'year' ? (
        <div className="apw-heat-grid" role="img" aria-label={`${stats.prsShipped.value} tasks`}>
          {(view === 'quarter' ? weeks.slice(-14) : weeks.slice(-26)).flat().map((d) => (
            <i key={d.dateLabel} className={`apw-day lvl-${d.level}`} title={`${d.dateLabel}: ${d.count}`} />
          ))}
        </div>
      ) : (
        <div className="apw-bars">
          {last10.map((w) => (
            <div key={w.from} className="apw-bar-col" title={`${w.from}: ${w.runs} tasks`}>
              <span className="apw-mono apw-bar-num">{w.runs}</span>
              <span className="apw-bar-track">
                <i style={{ height: `${Math.max(10, Math.round((w.runs / maxW) * 100))}%` }} />
              </span>
              <span className="apw-mono apw-bar-lbl">{w.from.slice(0, 6)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function AgentSkillsWidget({ agentId, title, view = 'bars' }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  if (isLive) {
    return (
      <div className="apw-card" data-testid="widget-agent-skills">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Skills'}</h3>
          <span className="apw-meta">unmeasured</span>
        </div>
        <p className="apw-sub">No live skills telemetry yet. Switch to Dev Mock for sample metrics.</p>
      </div>
    )
  }
  const skills = target.profile?.harness.skills ?? []
  const maxUses = Math.max(1, ...skills.map((s) => s.usesCount))
  return (
    <div className="apw-card" data-testid="widget-agent-skills" onClick={() => target.profile && ctx?.onOpenModal?.('skills')}>
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'Skills'}</h3>
        <span className="apw-meta">
          {target.profile ? `${target.profile.profileStats.skillUsesTotal.value} uses` : `@${target.id}`}
        </span>
      </div>
      {!skills.length ? (
        <p className="apw-sub">No skills telemetry attached on this page.</p>
      ) : view === 'chips' ? (
        <div className="apw-chips">
          {skills.map((s) => (
            <span key={s.id} className="apw-chip apw-mono">
              {s.name} · {s.usesCount}
            </span>
          ))}
        </div>
      ) : (
        <div className="apw-list">
          {skills.slice(0, 6).map((s) => (
            <div key={s.id} className="apw-skill-row" title={s.detail}>
              <span className="apw-mono apw-cut">{s.name}</span>
              <span className="apw-bar">
                <span className="apw-bar-fill is-ok" style={{ width: `${Math.round((s.usesCount / maxUses) * 100)}%` }} />
              </span>
              <span className="apw-mono apw-meta">{s.usesCount}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function AgentConfigWidget({ agentId, title }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  if (isLive) {
    const t = ctx?.liveTelemetry
    const rows = [
      { id: 'codexbar', slot: 'QUOTA', name: 'codexbar', status: t?.codexbar.status === 'measured' ? 'connected' : 'unmeasured' },
      { id: 'rex', slot: 'LANES', name: 'Rex sessions', status: t?.rex.status === 'measured' ? 'connected' : 'unmeasured' },
      { id: 'loop-engine', slot: 'ENGINE', name: 'loop-engine', status: t?.loopEngine.status === 'connected' ? 'connected' : 'not connected' },
    ]
    return (
      <div className="apw-card" data-testid="widget-agent-config">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Configuration'}</h3>
          <span className="apw-meta">live probes</span>
        </div>
        <div className="apw-tiles">
          {rows.map((r) => (
            <div key={r.id} className="apw-tile">
              <div className="apw-min0">
                <div className="apw-tile-slot">{r.slot}</div>
                <div className="apw-cut">{r.name} · {r.status}</div>
              </div>
              <span className={`apw-dot is-${r.status === 'connected' ? 'ok' : 'off'}`} />
            </div>
          ))}
        </div>
      </div>
    )
  }
  const providers = target.profile?.connectedProviders ?? []
  return (
    <div className="apw-card" data-testid="widget-agent-config" onClick={() => target.profile && ctx?.onOpenModal?.('tools')}>
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'Configuration'}</h3>
        <span className="apw-meta">{providers.length ? `${providers.length} bindings` : `@${target.id}`}</span>
      </div>
      {!providers.length ? (
        <p className="apw-sub">Model, context, memory, runtime, and policy bindings load on /agents/{target.id}.</p>
      ) : (
        <div className="apw-tiles">
          {providers.map((p) => (
            <div key={p.id} className="apw-tile">
              <BrandIcon slug={p.brand} size={14} />
              <div className="apw-min0">
                <div className="apw-tile-slot">{p.slot}</div>
                <div className="apw-cut">{p.name}</div>
              </div>
              <span className={`apw-dot is-${p.status === 'standby' ? 'off' : 'ok'}`} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function AgentActivityWidget({ agentId, title }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  if (isLive) {
    return (
      <div className="apw-card" data-testid="widget-agent-activity">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Activity'}</h3>
          <span className="apw-meta">@{target.id}</span>
        </div>
        <p className="apw-sub">No live activity recorded yet.</p>
      </div>
    )
  }
  const items = [
    { id: 'a1', kind: 'pr', text: 'Merged read-only connector tools', meta: '14m ago' },
    { id: 'a2', kind: 'task', text: 'Completed isolated worktree check', meta: '41m ago' },
    { id: 'a3', kind: 'note', text: 'Updated design rules handbook', meta: '1h ago' },
    { id: 'a4', kind: 'memory', text: 'Promoted scoped CSS invariant', meta: '2h ago' },
    { id: 'a5', kind: 'routine', text: 'Ran ontology predicate drift check', meta: '4h ago' },
  ]
  const iconFor = (kind: string) => {
    if (kind === 'pr') return <GitPullRequest size={12} aria-hidden="true" />
    if (kind === 'task') return <CheckCircle2 size={12} aria-hidden="true" />
    if (kind === 'note') return <BookOpen size={12} aria-hidden="true" />
    if (kind === 'memory') return <Database size={12} aria-hidden="true" />
    return <Repeat size={12} aria-hidden="true" />
  }
  return (
    <div className="apw-card" data-testid="widget-agent-activity" onClick={() => target.profile && ctx?.onOpenModal?.('runs')}>
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'Activity'}</h3>
        <span className="apw-meta">@{target.id}</span>
      </div>
      <ul className="apw-list apw-feed">
        {items.map((it) => (
          <li key={it.id} className="apw-feed-row">
            <span className="apw-feed-icon">{iconFor(it.kind)}</span>
            <span className="apw-cut apw-grow">{it.text}</span>
            <span className="apw-meta apw-mono">{it.meta}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function AgentOrgChartWidget({ agentId, title }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  return (
    <div className="apw-card" data-testid="widget-agent-org-chart" onClick={() => !isLive && target.profile && ctx?.onSelectTab?.('work')}>
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'Org chart'}</h3>
        <span className="apw-meta">@{target.id}</span>
      </div>
      {isLive ? (
        <p className="apw-sub">No live org telemetry yet. Switch to Dev Mock for sample chart.</p>
      ) : target.profile ? (
        <OrgChart profile={target.profile} />
      ) : (
        <p className="apw-sub">Reporting chain loads on /agents/{target.id}.</p>
      )}
    </div>
  )
}

export function AgentReachabilityWidget({ agentId, title }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  if (isLive) {
    return (
      <div className="apw-card" data-testid="widget-agent-reachability">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Target reachability'}</h3>
          <span className="apw-meta">@{target.id}</span>
        </div>
        <p className="apw-sub">No live reachability probes yet.</p>
      </div>
    )
  }
  const targets = target.profile?.governance.reachabilityMatrix.slice(0, 5) ?? []
  return (
    <div className="apw-card" data-testid="widget-agent-reachability" onClick={() => target.profile && ctx?.onSelectTab?.('access')}>
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'Target reachability'}</h3>
        <span className="apw-meta">@{target.id}</span>
      </div>
      {!targets.length ? (
        <p className="apw-sub">No targets probed for @{target.id}.</p>
      ) : (
        <div className="apg-summary">
          {targets.map((t) => (
            <div key={t.target}>
              <span>{t.target}</span>
              <small>{t.verifyReach} · {t.lastProbed}</small>
              <strong data-access={t.access}>{t.access}</strong>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function AgentContextRotWidget({ agentId, title }: AgentWidgetProps) {
  const ctx = useAgentProfileData()
  const target = resolveTargetLabel(agentId, ctx)
  const isLive = ctx?.dataMode !== 'mock'
  if (isLive) {
    const rexCount = ctx?.liveTelemetry?.rex.status === 'measured' ? ctx.liveTelemetry.rex.windowCount : null
    return (
      <div className="apw-card" data-testid="widget-agent-context-rot">
        <div className="apw-head">
          <h3 className="apw-panel-title">{title || 'Parallel lanes · context'}</h3>
          <span className="apw-meta">@{target.id}</span>
        </div>
        <p className="apw-sub">
          {rexCount !== null
            ? `${rexCount} Rex ${rexCount === 1 ? 'window' : 'windows'} observed · no context-fill probe yet.`
            : 'No live lane context telemetry yet.'}
        </p>
      </div>
    )
  }
  const lanes = target.profile?.lanes.filter((l) => l.status !== 'idle') ?? []
  return (
    <div className="apw-card" data-testid="widget-agent-context-rot" onClick={() => target.profile && ctx?.onSelectTab?.('screen')}>
      <div className="apw-head">
        <h3 className="apw-panel-title">{title || 'Parallel lanes · context'}</h3>
        <span className="apw-meta">@{target.id}</span>
      </div>
      {!lanes.length ? (
        <p className="apw-sub">No active lanes reported for @{target.id}.</p>
      ) : (
        <div className="apg-summary">
          {lanes.map((lane) => (
            <div key={lane.id} className="apg-lane-fill">
              <span>{lane.label}</span>
              <span>{lane.contextFillPct}% · {lane.compactions} compactions</span>
              <div className="apg-bar-4">
                <div className="apg-bar-4-fill is-info" style={{ width: `${lane.contextFillPct}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
