'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import { GridLayout, useContainerWidth, type Layout, type LayoutItem } from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import {
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  Database,
  GitBranch,
  GitPullRequest,
  GripVertical,
  LayoutGrid,
  PauseCircle,
  Plus,
  Repeat,
  RotateCcw,
  Settings2,
  X,
} from 'lucide-react'
import { BrandIcon } from '../BrandIcon'
import { roleOf } from '../RolePictogram'
import { AgentAvatar } from './AgentAvatar'
import { kpiRole, roleKpis, type NormalizedAgentProfile, type ProfileTab } from './AgentProfileData'
import { SkillIcon, type BentoModalId, type StopState } from './AgentBentoTabs'
import type { LiveTelemetryResponse } from '@/app/api/v1/agents/live-telemetry/route'
import type { DataMode } from './useLiveTelemetry'


export type OverviewWidgetId =
  | 'kpis'
  | 'now'
  | 'about'
  | 'tasks'
  | 'skills'
  | 'config'
  | 'activity'
  | 'model-mix'
  | 'quota'
  | 'team'
  | 'org-chart'
  | 'experience'
  | 'reachability'
  | 'context-rot'

interface WidgetMeta {
  id: OverviewWidgetId
  title: string
  category: 'Core' | 'Activity' | 'Models & Infra'
  description: string
  defaultLayout: Omit<LayoutItem, 'i'>
  views: { id: string; label: string }[]
  modal: BentoModalId
  targetTab?: ProfileTab
}

export const OVERVIEW_WIDGET_CATALOG: WidgetMeta[] = [
  {
    id: 'kpis',
    title: 'KPI Strip',
    category: 'Core',
    description: '6 headline metrics for this agent’s role: builder, reviewer or persistent.',
    defaultLayout: { x: 0, y: 2, w: 12, h: 2, minW: 6, minH: 2, maxH: 3 },
    views: [
      { id: 'visual', label: 'Numbers + Bars' },
      { id: 'compact', label: 'Compact Numbers' },
    ],
    modal: 'runs',
  },
  {
    id: 'now',
    title: 'Now',
    category: 'Activity',
    description: 'Live task pulse, active branch, segmented step bar, and current step or paused status.',
    defaultLayout: { x: 0, y: 4, w: 8, h: 2, minW: 4, minH: 2, maxH: 4 },
    views: [
      { id: 'progress', label: 'Progress Strip' },
      { id: 'compact', label: 'Compact Banner' },
    ],
    modal: 'active',
  },
  {
    id: 'about',
    title: 'About',
    category: 'Core',
    description: 'Agent bio and operating scope.',
    defaultLayout: { x: 0, y: 0, w: 12, h: 2, minW: 3, minH: 2, maxH: 5 },
    views: [
      { id: 'full', label: 'Bio + Scope' },
      { id: 'brief', label: 'Bio Only' },
    ],
    modal: 'prompts',
  },
  {
    id: 'tasks',
    title: 'Tasks',
    category: 'Activity',
    description: 'GitHub-style contribution heatmap or weekly task bar chart.',
    defaultLayout: { x: 8, y: 4, w: 4, h: 4, minW: 3, minH: 3, maxH: 6 },
    views: [
      { id: 'year', label: 'Full Year Heatmap' },
      { id: 'quarter', label: 'Last 90 Days' },
      { id: 'bars', label: 'Weekly Bars' },
    ],
    modal: 'runs',
  },
  {
    id: 'skills',
    title: 'Skills',
    category: 'Core',
    description: 'Pinned skills with semantic icons and proportional usage bars, table, or compact chips.',
    defaultLayout: { x: 0, y: 8, w: 4, h: 7, minW: 3, minH: 4, maxH: 10 },
    views: [
      { id: 'bars', label: 'Usage Bars' },
      { id: 'table', label: 'Compact Table' },
      { id: 'chips', label: 'Compact Chips' },
    ],
    modal: 'skills',
  },
  {
    id: 'config',
    title: 'Configuration',
    category: 'Models & Infra',
    description: 'High-level Model, Context, Memory, Runtime, Tools, and Identity summary.',
    defaultLayout: { x: 4, y: 8, w: 4, h: 7, minW: 3, minH: 4, maxH: 10 },
    views: [
      { id: 'tiles', label: '2×3 Tiles' },
      { id: 'list', label: 'Compact List' },
    ],
    modal: 'tools',
  },
  {
    id: 'activity',
    title: 'Activity',
    category: 'Activity',
    description: 'GitHub-style high-level feed of PRs, tasks, handbook updates, memory promotions, and routines.',
    defaultLayout: { x: 8, y: 8, w: 4, h: 7, minW: 3, minH: 4, maxH: 10 },
    views: [
      { id: 'timeline', label: 'Timeline Feed' },
      { id: 'compact', label: 'Compact List' },
    ],
    modal: 'runs',
  },
  {
    id: 'model-mix',
    title: 'Model & Token Mix',
    category: 'Models & Infra',
    description: 'Proportional 7-day token share across Claude, Gemini, local GPU, and OpenRouter.',
    defaultLayout: { x: 0, y: 15, w: 4, h: 5, minW: 3, minH: 4, maxH: 8 },
    views: [
      { id: 'bar', label: 'Share Bar + List' },
      { id: 'compact', label: 'Compact Rows' },
    ],
    modal: 'usage',
  },
  {
    id: 'quota',
    title: 'Quota & Guardrails',
    category: 'Models & Infra',
    description: '5h subscription pool headroom bars, context window fill, and key policy rules.',
    defaultLayout: { x: 4, y: 15, w: 4, h: 5, minW: 3, minH: 4, maxH: 8 },
    views: [
      { id: 'bars', label: 'Pool Bars' },
      { id: 'rules', label: 'Access Rules' },
    ],
    modal: 'quota',
  },
  {
    id: 'team',
    title: 'Team',
    category: 'Core',
    description: 'Collaborating peer agents with role avatars and live status.',
    defaultLayout: { x: 8, y: 15, w: 4, h: 5, minW: 3, minH: 4, maxH: 8 },
    views: [
      { id: 'cards', label: 'Collaborators' },
      { id: 'compact', label: 'Compact List' },
    ],
    modal: 'team',
  },
  {
    id: 'org-chart', title: 'Org chart', category: 'Core',
    description: 'Manager, peers and direct reports',
    defaultLayout: { x: 0, y: 15, w: 3, h: 4, minW: 3, minH: 3 },
    views: [{ id: 'summary', label: 'Summary' }],
    modal: 'team', targetTab: 'work',
  },
  {
    id: 'experience', title: 'Experience', category: 'Activity',
    description: 'Time multiplier, shipments and distilled skills',
    defaultLayout: { x: 3, y: 15, w: 3, h: 4, minW: 3, minH: 3 },
    views: [{ id: 'summary', label: 'Summary' }],
    modal: 'runs', targetTab: 'experience',
  },
  {
    id: 'reachability', title: 'Target reachability', category: 'Models & Infra',
    description: 'Access and last probe by target',
    defaultLayout: { x: 6, y: 15, w: 3, h: 4, minW: 3, minH: 3 },
    views: [{ id: 'summary', label: 'Summary' }],
    modal: 'policies', targetTab: 'access',
  },
  {
    id: 'context-rot', title: 'Parallel lanes · context', category: 'Activity',
    description: 'Window fill and compactions per active lane',
    defaultLayout: { x: 9, y: 15, w: 3, h: 4, minW: 3, minH: 3 },
    views: [{ id: 'summary', label: 'Summary' }],
    modal: 'compaction', targetTab: 'screen',
  }
]

const DEFAULT_ACTIVE_IDS: OverviewWidgetId[] = ['about', 'kpis', 'now', 'tasks', 'skills', 'config', 'activity', 'org-chart', 'experience', 'reachability', 'context-rot']

interface SavedGridState {
  activeIds: OverviewWidgetId[]
  layout: LayoutItem[]
  views: Record<string, string>
  filters: {
    activityKind: 'all' | 'pr' | 'task' | 'note' | 'memory' | 'routine'
    skillsSort: 'uses' | 'follow'
  }
}

function defaultState(): SavedGridState {
  const layout: LayoutItem[] = DEFAULT_ACTIVE_IDS.map((id) => {
    const meta = OVERVIEW_WIDGET_CATALOG.find((w) => w.id === id)!
    return { i: id, ...meta.defaultLayout }
  })
  return {
    activeIds: [...DEFAULT_ACTIVE_IDS],
    layout,
    views: {},
    filters: { activityKind: 'all', skillsSort: 'uses' },
  }
}

/** The default layout before W25, as `id:x,y,w,h`. A saved layout equal to it was never customized. */
const PREVIOUS_DEFAULT_LAYOUT = [
  'kpis:0,0,12,2', 'now:0,2,8,2', 'about:0,4,8,2', 'tasks:8,2,4,4', 'skills:0,6,4,7', 'config:4,6,4,7',
  'activity:8,6,4,7', 'org-chart:0,13,3,4', 'experience:3,13,3,4', 'reachability:6,13,3,4', 'context-rot:9,13,3,4',
].sort().join(' ')

const layoutKey = (layout: readonly LayoutItem[]) => layout.map((l) => `${l.i}:${l.x},${l.y},${l.w},${l.h}`).sort().join(' ')

function loadGridState(key: string): SavedGridState {
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return defaultState()
    const parsed = JSON.parse(raw) as Partial<SavedGridState>
    const validIds = new Set(OVERVIEW_WIDGET_CATALOG.map((w) => w.id))
    const activeIds = (parsed.activeIds ?? []).filter((id): id is OverviewWidgetId => validIds.has(id))
    if (!activeIds.length) return defaultState()
    const layoutById = new Map((parsed.layout ?? []).map((item) => [item.i, item]))
    const layout: LayoutItem[] = activeIds.map((id) => {
      const meta = OVERVIEW_WIDGET_CATALOG.find((w) => w.id === id)!
      const saved = layoutById.get(id)
      return saved
        ? {
            i: id,
            x: saved.x,
            y: saved.y,
            w: saved.w,
            h: saved.h,
            minW: meta.defaultLayout.minW,
            minH: meta.defaultLayout.minH,
            maxH: meta.defaultLayout.maxH,
          }
        : { i: id, ...meta.defaultLayout }
    })
    const untouched = layoutKey(parsed.layout ?? []) === PREVIOUS_DEFAULT_LAYOUT && activeIds.length === DEFAULT_ACTIVE_IDS.length
    const fresh = defaultState()
    return {
      activeIds: untouched ? fresh.activeIds : activeIds,
      layout: untouched ? fresh.layout : layout,
      views: parsed.views ?? {},
      filters: {
        activityKind: parsed.filters?.activityKind ?? 'all',
        skillsSort: parsed.filters?.skillsSort ?? 'uses',
      },
    }
  } catch {
    return defaultState()
  }
}

const PROVIDER_SLOT_TO_MODAL: Record<string, BentoModalId> = {
  MODEL: 'routing',
  CONTEXT: 'retrieval',
  MEMORY: 'memory',
  RUNTIME: 'runtime',
  TOOLS: 'tools',
  POLICIES: 'policies',
}

export function OrgChart({ profile }: { profile: NormalizedAgentProfile }) {
  const { reportsTo, peers, directReports } = profile.org
  return (
    <div className="apg-summary apg-org">
      <div>Reports to<strong>{reportsTo.name} · {reportsTo.role}</strong></div>
      <div>This agent<strong>{profile.name}</strong></div>
      <div>Peers<span>{peers.map(p => p.name).join(', ') || 'None'}</span></div>
      <div>Direct reports<span>{directReports.map(p => p.name).join(', ') || 'None'}</span></div>
    </div>
  )
}

export interface OverviewWidgetGridProps {
  profile: NormalizedAgentProfile
  bio: string
  stopState: StopState
  avgFollowRate: number
  onOpenModal: (modal: BentoModalId) => void
  onSelectTab: (tab: ProfileTab) => void
  dataMode?: DataMode
  liveTelemetry?: LiveTelemetryResponse | null
}

export function OverviewWidgetGrid({
  profile,
  bio,
  stopState,
  onOpenModal,
  onSelectTab,
  dataMode = 'mock',
  liveTelemetry = null,
}: OverviewWidgetGridProps) {
  const paused = stopState !== 'running'
  const storageKey = `hub.overviewGrid.v1.${profile.id}`
  const [state, setState] = useState<SavedGridState>(() => defaultState())
  const [hydrated, setHydrated] = useState(false)
  const [editMode, setEditMode] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [configOpenId, setConfigOpenId] = useState<OverviewWidgetId | null>(null)
  const [copied, setCopied] = useState(false)

  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true })

  useEffect(() => {
    setState(loadGridState(storageKey))
    setHydrated(true)
  }, [storageKey])

  function persist(next: SavedGridState) {
    setState(next)
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // Browser storage blocked; keep in-memory state.
    }
  }

  function handleLayoutChange(nextLayout: Layout) {
    if (!hydrated || !editMode) return
    const nextItems: LayoutItem[] = nextLayout.map((item) => {
      const meta = OVERVIEW_WIDGET_CATALOG.find((w) => w.id === item.i)
      return {
        i: item.i,
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        minW: meta?.defaultLayout.minW,
        minH: meta?.defaultLayout.minH,
        maxH: meta?.defaultLayout.maxH,
      }
    })
    persist({ ...state, layout: nextItems })
  }

  function addWidget(id: OverviewWidgetId) {
    if (state.activeIds.includes(id)) return
    const meta = OVERVIEW_WIDGET_CATALOG.find((w) => w.id === id)
    if (!meta) return
    const maxY = state.layout.reduce((acc, item) => Math.max(acc, item.y + item.h), 0)
    const nextItem: LayoutItem = { ...meta.defaultLayout, i: id, x: 0, y: maxY }
    persist({
      ...state,
      activeIds: [...state.activeIds, id],
      layout: [...state.layout, nextItem],
    })
  }

  function removeWidget(id: OverviewWidgetId) {
    persist({
      ...state,
      activeIds: state.activeIds.filter((x) => x !== id),
      layout: state.layout.filter((item) => item.i !== id),
    })
    if (configOpenId === id) setConfigOpenId(null)
  }

  function setWidgetView(id: OverviewWidgetId, viewId: string) {
    persist({ ...state, views: { ...state.views, [id]: viewId } })
  }

  function resetAll() {
    const fresh = defaultState()
    persist(fresh)
    setConfigOpenId(null)
  }

  function copySnapshot() {
    const payload = {
      agent: profile.id,
      layout: state.layout.map(({ i, x, y, w, h }) => ({ id: i, x, y, w, h, view: state.views[i] ?? 'default' })),
      filters: state.filters,
    }
    navigator.clipboard?.writeText(JSON.stringify(payload, null, 2)).catch(() => {})
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1800)
  }

  const { profileStats: stats, contributionWeeks, connectedProviders, work, harness, model, modelMix, collaborators } = profile
  const { active } = work
  const { weeks, months } = contributionWeeks
  const weekTotals = useMemo(() => weeks.map((w) => ({ from: w[0].dateLabel, runs: w.reduce((n, d) => n + d.count, 0) })), [weeks])
  const sortedSkills = useMemo(() => {
    const copy = [...harness.skills]
    return state.filters.skillsSort === 'follow'
      ? copy.sort((a, b) => b.followRatePct - a.followRatePct || b.usesCount - a.usesCount)
      : copy.sort((a, b) => b.usesCount - a.usesCount || b.followRatePct - a.followRatePct)
  }, [harness.skills, state.filters.skillsSort])
  const maxSkillUses = Math.max(1, ...sortedSkills.map((s) => s.usesCount))

  const allActivity: {
    id: string
    kind: 'pr' | 'task' | 'note' | 'memory' | 'routine'
    title: string
    meta: string
    modal: BentoModalId
  }[] = [
    { id: 'act-1', kind: 'pr', title: 'Merged PR 159 · Read-only connector tools', meta: 'central-hub-app · 14m ago', modal: 'runs' },
    { id: 'act-2', kind: 'task', title: 'Completed W24-S1 · Agent Profile Redesign', meta: 'central-hub-app · 41m ago', modal: 'active' },
    { id: 'act-3', kind: 'note', title: 'Updated handbook · ui-craft.md design rules', meta: 'docs-vault · 1h ago', modal: 'retrieval' },
    { id: 'act-4', kind: 'memory', title: 'Promoted lesson · Scoped apg-* CSS invariant', meta: 'Qdrant Shared · 2h ago', modal: 'memory' },
    { id: 'act-5', kind: 'pr', title: 'Merged PR 158 · Pluggable MemoryProvider', meta: 'central-hub-app · 3h ago', modal: 'runs' },
    { id: 'act-6', kind: 'routine', title: 'Ran routine · Ontology predicate drift check', meta: 'central-hub · 4h ago', modal: 'triggers' },
  ]
  const shownActivity =
    state.filters.activityKind === 'all' ? allActivity : allActivity.filter((a) => a.kind === state.filters.activityKind)

  const currentStep = active.steps.find((s) => s.active) ?? active.steps[active.steps.length - 1]
  const currentStepIdx = Math.max(1, active.steps.findIndex((s) => s.active) + 1)

  const tileLabel: Record<string, string> = {
    MODEL: 'MODEL',
    CONTEXT: 'CONTEXT',
    MEMORY: 'MEMORY',
    RUNTIME: 'RUNTIME',
    TOOLS: 'TOOLS',
    POLICIES: 'IDENTITY',
  }
  const tileName: Record<string, string> = {
    CONTEXT: 'Obsidian + ontology',
    MEMORY: 'Qdrant + FTS5',
    RUNTIME: 'Hermes · c1 Box',
    TOOLS: `${harness.mcpServers.length} MCP · ${harness.toolCatalog.length} tools`,
    POLICIES: `${harness.policies.oidcPrincipal} · OIDC`,
  }

  const stop = (fn: () => void) => (e: MouseEvent) => {
    e.stopPropagation()
    fn()
  }

  function openIfViewing(modal: BentoModalId) {
    if (editMode) return
    onOpenModal(modal)
  }

  function renderWidgetBody(id: OverviewWidgetId, viewId: string): ReactNode {
    if (id === 'org-chart') return <OrgChart profile={profile} />
    if (id === 'experience') {
      const { multiplier, projects, skillsDistilled } = profile.experience
      return (
        <div className="apg-summary">
          <div>7d multiplier<strong>{multiplier.factorLabel}</strong></div>
          <div title="Projects with merged PRs">Projects shipped<strong>{projects.filter(p => p.prsMerged > 0).length}</strong></div>
          <div>Skills distilled<strong>{skillsDistilled.length}</strong></div>
        </div>
      )
    }
    if (id === 'reachability') {
      const targets = profile.governance.reachabilityMatrix.slice(0, 5)
      return (
        <div className="apg-summary">
          {!targets.length && <div>No targets probed</div>}
          {targets.map(t => (
            <div key={t.target}>
              <span>{t.target}</span>
              <small>{t.verifyReach} · {t.lastProbed}</small>
              <strong data-access={t.access}>{t.access}</strong>
            </div>
          ))}
        </div>
      )
    }
    if (id === 'context-rot') {
      const active = profile.lanes.filter(lane => lane.status !== 'idle')
      return (
        <div className="apg-summary">
          {!active.length && <div>No active lanes</div>}
          {active.map(lane => (
            <div key={lane.id} className="apg-lane-fill">
              <span>{lane.label}</span>
              <span>{lane.contextFillPct}% · {lane.compactions} compactions</span>
              <div className="apg-bar-4">
                <div className="apg-bar-4-fill is-info" style={{ width: lane.contextFillPct + '%' }} />
              </div>
            </div>
          ))}
        </div>
      )
    }
    if (id === 'kpis') {
      const bars = viewId !== 'compact'
      const isLive = dataMode === 'live'
      const s = liveTelemetry?.summary
      const cb = liveTelemetry?.codexbar
      const kpis = isLive
        ? [
            {
              label: 'Quota Pool Headroom',
              value: s?.quotaHeadroomPct != null ? `${s.quotaHeadroomPct}%` : 'unmeasured',
              sub: cb?.status === 'measured' ? 'Live · codexbar' : 'unmeasured',
              pct: s?.quotaHeadroomPct ?? undefined,
              warn: s?.quotaHeadroomPct != null && s.quotaHeadroomPct < 30,
              modal: 'quota' as BentoModalId,
            },
            {
              label: 'Active Lanes (Rex)',
              value: s?.activeRexWindows != null ? String(s.activeRexWindows) : 'unmeasured',
              sub: liveTelemetry?.rex.status === 'measured' ? 'Live · rex window ls' : 'unmeasured',
              pct: undefined,
              warn: false,
              modal: 'runtime' as BentoModalId,
            },
            {
              label: 'Loop Engine Health',
              value: s?.loopEngineStatus === 'connected' ? 'Connected' : 'not connected',
              sub: liveTelemetry?.loopEngine.httpStatus != null ? `HTTP ${liveTelemetry.loopEngine.httpStatus}` : 'no local probe',
              pct: undefined,
              warn: s?.loopEngineStatus !== 'connected',
              modal: 'runs' as BentoModalId,
            },
            {
              label: 'Codex Session',
              value: cb?.codex.sessionPct != null ? `${cb.codex.sessionPct}%` : 'unmeasured',
              sub: cb?.codex.weeklyPct != null ? `Weekly ${cb.codex.weeklyPct}%` : 'unmeasured',
              pct: cb?.codex.sessionPct ?? undefined,
              warn: cb?.codex.sessionPct != null && cb.codex.sessionPct < 30,
              modal: 'quota' as BentoModalId,
            },
            {
              label: 'Claude Session',
              value: cb?.claude.sessionPct != null ? `${cb.claude.sessionPct}%` : 'unmeasured',
              sub: cb?.claude.weeklyPct != null ? `Weekly ${cb.claude.weeklyPct}%` : 'unmeasured',
              pct: cb?.claude.sessionPct ?? undefined,
              warn: cb?.claude.sessionPct != null && cb.claude.sessionPct < 30,
              modal: 'quota' as BentoModalId,
            },
            {
              label: 'Connected Sources',
              value: s ? `${s.connectedSources}/3` : 'unmeasured',
              sub: s ? `${s.unmeasuredCount} unmeasured` : 'awaiting probe',
              pct: s ? Math.round((s.connectedSources / 3) * 100) : undefined,
              warn: s ? s.connectedSources < 2 : true,
              modal: 'policies' as BentoModalId,
            },
          ]
        : roleKpis(profile)
      return (
        <div className="apg-kpi-strip-6 apg-kpi-grid-fill" data-kpi-role={isLive ? 'live' : kpiRole(profile)} data-mode={dataMode}>
          {kpis.map((kpi) => (
            <button
              key={kpi.label}
              type="button"
              className="apg-kpi-card"
              onClick={() => openIfViewing(kpi.modal)}
            >
              <span className="apg-kpi-copy">
                <span className="apg-kpi-lbl">{kpi.label}</span>
                <span className="apg-kpi-val">{kpi.value}</span>
                <span className={`apg-kpi-delta${kpi.warn ? ' is-warn' : ''}`}>{kpi.sub}</span>
              </span>
              {bars && kpi.pct !== undefined && (
                <span className="apg-bar-4 apg-kpi-bar" aria-hidden="true">
                  <span className={`apg-bar-4-fill ${kpi.warn ? 'is-warn' : 'is-ok'}`} style={{ width: `${kpi.pct}%` }} />
                </span>
              )}
            </button>
          ))}
        </div>
      )
    }

    if (id === 'now') {
      return (
        <div className={`apg-now-card apg-w-fill${paused ? ' is-paused' : ''}`} onClick={() => openIfViewing('active')}>
          <div className="apg-now-top">
            <div className="apg-now-status">
              {paused ? (
                <PauseCircle size={14} className="apg-now-pause-icon" aria-hidden="true" />
              ) : (
                <span className="apg-live-pulse" aria-hidden="true" />
              )}
              <span className="apg-now-state">{paused ? stopState : `Working on ${active.code}`}</span>
              {!paused && <span className="apg-now-title">{active.title}</span>}
            </div>
            <div className="apg-now-meta apg-mono">
              {paused ? (
                <span>Local preview</span>
              ) : (
                <>
                  <span>
                    <GitBranch size={11} aria-hidden="true" /> {active.branch}
                  </span>
                  <span>
                    Step {currentStepIdx}/{active.steps.length}
                  </span>
                  <span>{active.elapsed}</span>
                </>
              )}
            </div>
          </div>
          {viewId !== 'compact' && (
            <div className="apg-now-segments" aria-label={`${active.progressPct}% complete`}>
              {active.steps.map((st) => (
                <span
                  key={st.id}
                  className={`apg-now-seg${st.done ? ' is-done' : st.active && !paused ? ' is-active' : ''}`}
                  title={st.label}
                />
              ))}
            </div>
          )}
          <div className="apg-now-action">
            {paused
              ? 'Review stop controls in Access.'
              : currentStep?.label}
          </div>
        </div>
      )
    }

    if (id === 'about') {
      return (
        <div className="apg-about-card apg-w-fill" onClick={() => openIfViewing('prompts')}>
          <div className="apg-about-head">
            <h2 className="apg-panel-title">About</h2>
            <span className="apg-panel-meta">
              {active.repo} · {harness.runtime.isolation}
            </span>
          </div>
          <p className="apg-about-prose">{bio}</p>
          {viewId !== 'brief' && (
            <p className="apg-about-sub">
              Operates inside isolated worktrees with deterministic TypeScript, lint, and cross-family review checks before merge.
            </p>
          )}
        </div>
      )
    }

    if (id === 'tasks') {
      if (viewId === 'bars') {
        const last10 = weekTotals.slice(-10)
        const maxW = Math.max(1, ...last10.map((w) => w.runs))
        return (
          <div className="apg-w-body apg-w-bars">
            {last10.map((w) => (
              <div key={w.from} className="apg-w-bar-col" title={`${w.from}: ${w.runs} tasks`}>
                <span className="apg-w-bar-num apg-mono">{w.runs}</span>
                <span className="apg-w-bar-track">
                  <i style={{ height: `${Math.max(10, Math.round((w.runs / maxW) * 100))}%` }} />
                </span>
                <span className="apg-w-bar-lbl apg-mono">{w.from.slice(0, 6)}</span>
              </div>
            ))}
          </div>
        )
      }
      const shownWeeks = viewId === 'quarter' ? weeks.slice(-14) : weeks
      const shownMonths =
        viewId === 'quarter'
          ? months.filter((m) => m.week >= weeks.length - 14).map((m) => ({ ...m, week: m.week - (weeks.length - 14) }))
          : months
      return (
        <div className="apg-contrib-wrap">
          <div className="apg-contrib-graph">
            <div className="apg-contrib-months" aria-hidden="true">
              {shownMonths.map((m) => (
                <span key={`${m.label}-${m.week}`} style={{ left: `${(m.week / shownWeeks.length) * 100}%` }}>
                  {m.label}
                </span>
              ))}
            </div>
            <div className="apg-contrib-days" aria-hidden="true">
              <span />
              <span>Mon</span>
              <span />
              <span>Wed</span>
              <span />
              <span>Fri</span>
              <span />
            </div>
            <div className="apg-contrib-grid" role="img" aria-label={`${stats.prsShipped.value} tasks`}>
              {shownWeeks.flat().map((d) => (
                <i
                  key={d.dateLabel}
                  className={`apg-day lvl-${d.level}`}
                  title={`${d.dateLabel}: ${d.count} ${d.count === 1 ? 'task' : 'tasks'}`}
                />
              ))}
            </div>
          </div>
        </div>
      )
    }

    if (id === 'skills') {
      if (viewId === 'chips') {
        return (
          <div className="apg-w-chips">
            {sortedSkills.map((s) => (
              <span key={s.id} className="apg-w-skill-chip" title={s.detail}>
                <SkillIcon icon={s.icon} />
                <span className="apg-mono">{s.name}</span>
                <span className="apg-muted apg-mono">{s.usesCount}</span>
              </span>
            ))}
          </div>
        )
      }
      if (viewId === 'table') {
        return (
          <table className="apg-table">
            <thead>
              <tr>
                <th>Skill</th>
                <th className="apg-num">Uses</th>
                <th className="apg-num">Follow</th>
              </tr>
            </thead>
            <tbody>
              {sortedSkills.map((s) => (
                <tr key={s.id} title={s.detail}>
                  <td className="apg-mono apg-ellipsis">
                    <span className="apg-skill-title">
                      <SkillIcon icon={s.icon} />
                      <span className="apg-cut">{s.name}</span>
                    </span>
                  </td>
                  <td className="apg-num">{s.usesCount}</td>
                  <td className="apg-num">{s.followRatePct}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      }
      return (
        <div className="apg-skills-visual-list">
          {sortedSkills.map((s) => (
            <div key={s.id} className="apg-skill-viz-row" title={s.detail}>
              <span className="apg-skill-title">
                <SkillIcon icon={s.icon} />
                <span className="apg-mono apg-cut">{s.name}</span>
              </span>
              <span className="apg-skill-viz-bar" aria-hidden="true">
                <i style={{ width: `${Math.round((s.usesCount / maxSkillUses) * 100)}%` }} />
              </span>
              <span className="apg-num apg-mono apg-muted">{s.usesCount}</span>
            </div>
          ))}
        </div>
      )
    }

    if (id === 'config') {
      if (viewId === 'list') {
        return (
          <div className="apg-w-scroll">
            {connectedProviders.map((p) => (
              <div
                key={p.id}
                className="apg-list-row"
                onClick={editMode ? undefined : stop(() => onOpenModal(PROVIDER_SLOT_TO_MODAL[p.slot] ?? 'tools'))}
              >
                <span className="apg-muted apg-mono apg-binding-layer">{tileLabel[p.slot] ?? p.slot}</span>
                <span className="apg-brand-cell apg-grow">
                  <BrandIcon slug={p.brand} size={13} />
                  <span className="apg-cut">{tileName[p.slot] ?? p.name}</span>
                </span>
                <span className={`apg-dot is-${p.status === 'standby' ? 'off' : 'ok'}`} />
              </div>
            ))}
          </div>
        )
      }
      return (
        <div className="apg-stack-grid-2x3 apg-w-grid-fill">
          {connectedProviders.map((p) => (
            <button
              key={p.id}
              type="button"
              className="apg-stack-tile"
              title={`${p.name} · ${p.subtitle}`}
              onClick={editMode ? undefined : stop(() => onOpenModal(PROVIDER_SLOT_TO_MODAL[p.slot] ?? 'tools'))}
            >
              <BrandIcon slug={p.brand} size={16} />
              <span className="apg-min0 apg-grow">
                <span className="apg-provider-slot">{tileLabel[p.slot] ?? p.slot}</span>
                <span className="apg-stack-name">{tileName[p.slot] ?? p.name}</span>
              </span>
              <span className={`apg-dot is-${p.status === 'standby' ? 'off' : 'ok'}`} />
            </button>
          ))}
        </div>
      )
    }

    if (id === 'activity') {
      const iconFor = (kind: (typeof allActivity)[number]['kind']) => {
        if (kind === 'pr') return <GitPullRequest size={12} aria-hidden="true" />
        if (kind === 'task') return <CheckCircle2 size={12} aria-hidden="true" />
        if (kind === 'note') return <BookOpen size={12} aria-hidden="true" />
        if (kind === 'memory') return <Database size={12} aria-hidden="true" />
        return <Repeat size={12} aria-hidden="true" />
      }
      if (viewId === 'compact') {
        return (
          <div className="apg-w-scroll">
            {shownActivity.map((item) => (
              <button
                key={item.id}
                type="button"
                className="apg-list-row"
                onClick={editMode ? undefined : stop(() => onOpenModal(item.modal))}
              >
                <span className={`apg-act-icon is-${item.kind}`}>{iconFor(item.kind)}</span>
                <span className="apg-cut apg-grow">{item.title}</span>
                <span className="apg-muted apg-nowrap">{item.meta.split(' · ')[1]}</span>
              </button>
            ))}
          </div>
        )
      }
      return (
        <ul className="apg-act-feed apg-w-scroll">
          {shownActivity.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="apg-act-row"
                onClick={editMode ? undefined : stop(() => onOpenModal(item.modal))}
              >
                <span className={`apg-act-icon is-${item.kind}`}>{iconFor(item.kind)}</span>
                <span className="apg-act-body">
                  <span className="apg-act-title">{item.title}</span>
                  <span className="apg-act-meta">{item.meta}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )
    }

    if (id === 'model-mix') {
      return (
        <div className="apg-w-scroll">
          {viewId !== 'compact' && (
            <div className="apg-mix-bar">
              {modelMix.map((m) => (
                <span key={m.id} style={{ flexGrow: m.pct, background: m.color }} title={`${m.name}: ${m.pct}%`} />
              ))}
            </div>
          )}
          {modelMix.map((m) => (
            <div key={m.id} className="apg-list-row apg-mix-row">
              <span className="apg-mix-dot" style={{ background: m.color }} />
              <span className="apg-brand-cell apg-grow">
                <BrandIcon slug={m.brand} size={13} />
                <span className="apg-cut">{m.name}</span>
              </span>
              <span className="apg-num apg-muted apg-mono">{m.tokens7d}</span>
              <span className="apg-num apg-mix-pct apg-mono">{m.pct}%</span>
            </div>
          ))}
        </div>
      )
    }

    if (id === 'quota') {
      if (viewId === 'rules') {
        return (
          <div className="apg-w-scroll">
            {harness.policies.guardrails.slice(0, 4).map((g) => (
              <div key={g.id} className="apg-list-row">
                <span className="apg-cut apg-grow">{g.label}</span>
                <span className={`apg-verdict is-${g.verdict.toLowerCase()}`}>{g.verdict}</span>
              </div>
            ))}
          </div>
        )
      }
      return (
        <div className="apg-w-scroll">
          {model.quota.pools.slice(0, 4).map((p) => (
            <div key={p.id} className="apg-list-row apg-meter-line">
              <span className="apg-brand-cell">
                <BrandIcon slug={p.brand} size={13} />
                <span className="apg-cut">{p.name}</span>
              </span>
              <div className="apg-bar-4">
                <div className="apg-bar-4-fill is-ok" style={{ width: `${p.window5hPct}%` }} />
              </div>
              <span className="apg-num apg-muted">{p.window5hPct}% left</span>
            </div>
          ))}
        </div>
      )
    }

    // team
    return (
      <div className="apg-w-scroll">
        {collaborators.map((c) => (
          <Link
            key={c.id}
            href={c.href}
            className="apg-list-row apg-collab"
            onClick={(e) => {
              if (editMode) e.preventDefault()
              else e.stopPropagation()
            }}
          >
            {viewId !== 'compact' && (
              <span className="apg-mini-avatar">
                <AgentAvatar agentId={c.id} name={c.name} defaultRole={roleOf(c.id, c.name)} size={18} />
              </span>
            )}
            <span className="apg-cut">{c.name}</span>
            <span className="apg-muted apg-cut apg-grow">{c.relation}</span>
            <span className={`apg-dot is-${c.status === 'online' ? 'ok' : 'off'}`} />
          </Link>
        ))}
      </div>
    )
  }

  return (
    <div className="apg-overview-grid-shell apg-overview-scroll" ref={containerRef}>
      {/* Compact Studio Bar: 1 subtle button in normal view; full drag/add/reset/copy bar in Edit Mode */}
      <div className={`apg-grid-bar${editMode ? ' is-editing' : ''}`}>
        {editMode ? (
          <>
            <span className="apg-grid-bar-hint">
              <LayoutGrid size={13} aria-hidden="true" />
              <strong>Edit Layout</strong> · Drag headers to move, pull corners to resize, click ⚙ to reroll view or filter
            </span>
            <div className="apg-grid-bar-actions">
              <button
                type="button"
                className="apg-filter"
                aria-pressed={drawerOpen}
                onClick={() => setDrawerOpen((v) => !v)}
              >
                <Plus size={12} aria-hidden="true" /> Add Widget
              </button>
              <button type="button" className="apg-filter" onClick={copySnapshot}>
                {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                {copied ? 'Copied' : 'Copy Layout'}
              </button>
              <button type="button" className="apg-filter" onClick={resetAll}>
                <RotateCcw size={12} aria-hidden="true" /> Reset
              </button>
              <button
                type="button"
                className="apg-btn apg-btn-primary apg-btn-sm"
                onClick={() => {
                  setEditMode(false)
                  setDrawerOpen(false)
                  setConfigOpenId(null)
                }}
              >
                Done
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            className="apg-edit-layout-trigger"
            onClick={() => setEditMode(true)}
            title="Drag, resize, add/remove, or change widget styles"
          >
            <LayoutGrid size={12} aria-hidden="true" />
            <span>Edit Layout</span>
          </button>
        )}
      </div>

      {/* Inline + Add Widget Drawer */}
      {editMode && drawerOpen && (
        <div className="apg-widget-drawer" role="region" aria-label="Add widget">
          <div className="apg-widget-drawer-head">
            <span className="apg-panel-title">Widget Catalog</span>
            <span className="apg-panel-meta">
              {state.activeIds.length} of {OVERVIEW_WIDGET_CATALOG.length} active
            </span>
            <button type="button" className="apg-icon-btn" onClick={() => setDrawerOpen(false)} aria-label="Close catalog">
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="apg-widget-drawer-grid">
            {OVERVIEW_WIDGET_CATALOG.map((w) => {
              const on = state.activeIds.includes(w.id)
              return (
                <div key={w.id} className={`apg-widget-pick${on ? ' is-on' : ''}`}>
                  <div className="apg-min0 apg-grow">
                    <div className="apg-widget-pick-top">
                      <strong>{w.title}</strong>
                      <span className="apg-muted">{w.category}</span>
                    </div>
                    <p>{w.description}</p>
                  </div>
                  <button
                    type="button"
                    className={on ? 'apg-filter' : 'apg-btn apg-btn-primary apg-btn-sm'}
                    onClick={() => (on ? removeWidget(w.id) : addWidget(w.id))}
                  >
                    {on ? 'Remove' : '+ Add'}
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 12-Col MIT react-grid-layout Canvas */}
      {mounted && hydrated && (
        <GridLayout
          className={`apg-rgl apg-grid-wrap${editMode ? ' is-editing' : ''}`}
          width={Math.max(320, width)}
          layout={state.layout}
          gridConfig={{ cols: 12, rowHeight: 38, margin: [12, 12], containerPadding: [0, 0] }}
          dragConfig={{ enabled: editMode, handle: '.apg-w-drag', cancel: '.apg-w-nodrag' }}
          resizeConfig={{ enabled: editMode, handles: ['se', 'e', 's'] }}
          onLayoutChange={handleLayoutChange}
        >
          {state.activeIds.map((id) => {
            const meta = OVERVIEW_WIDGET_CATALOG.find((w) => w.id === id)!
            const viewId = state.views[id] ?? meta.views[0].id
            const frameless = id === 'kpis' || id === 'now' || id === 'about'
            const isConfigOpen = editMode && configOpenId === id

            return (
              <div key={id} className={`apg-rgl-item${editMode ? ' is-editing' : ''}`}>
                <article
                  className={`apg-panel apg-w-card${frameless ? ' is-frameless' : ''}${editMode ? ' is-editing' : ''}`}
                  onClick={() => {
                    if (frameless || editMode) return
                    if (meta.targetTab) onSelectTab(meta.targetTab)
                    else openIfViewing(meta.modal)
                  }}
                >
                  {/* Header: always shown on standard cards; shown as sleek edit strip on frameless cards in Edit Mode */}
                  {(!frameless || editMode) && (
                    <header className={`apg-panel-head${editMode ? ' apg-w-drag' : ''}${frameless ? ' is-edit-strip' : ''}`}>
                      <div className="apg-panel-titles">
                        {editMode && <GripVertical size={13} className="apg-w-grip" aria-hidden="true" />}
                        <h2 className="apg-panel-title">{meta.title}</h2>
                        {!frameless && id === 'tasks' && (
                          <span className="apg-panel-meta">
                            {stats.prsShipped.value} tasks · {stats.activeStreakDays}d streak
                          </span>
                        )}
                        {!frameless && id === 'skills' && (
                          <span className="apg-panel-meta">{stats.skillUsesTotal.value} uses</span>
                        )}
                        {!frameless && id === 'activity' && (
                          <span className="apg-panel-meta">
                            {state.filters.activityKind === 'all' ? 'recent work' : state.filters.activityKind}
                          </span>
                        )}
                        {!frameless && id === 'model-mix' && <span className="apg-panel-meta">last 7 days</span>}
                      </div>
                      <div className="apg-panel-tools apg-w-nodrag">
                        {!editMode && id === 'tasks' && viewId !== 'bars' && (
                          <span className="apg-contrib-legend" aria-label="Fewer tasks to more tasks">
                            Less
                            {[0, 1, 2, 3, 4].map((l) => (
                              <i key={l} className={`apg-day lvl-${l}`} />
                            ))}
                            More
                          </span>
                        )}
                        {editMode && (
                          <>
                            <button
                              type="button"
                              className="apg-icon-btn"
                              aria-pressed={isConfigOpen}
                              aria-label={`Configure ${meta.title}`}
                              title="Change view style or filter"
                              onClick={stop(() => setConfigOpenId(isConfigOpen ? null : id))}
                            >
                              <Settings2 size={13} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="apg-icon-btn"
                              aria-label={`Remove ${meta.title}`}
                              title="Remove widget"
                              onClick={stop(() => removeWidget(id))}
                            >
                              <X size={13} aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                    </header>
                  )}

                  {/* Per-Widget Settings Popover (Style Reroll + Filters) */}
                  {isConfigOpen && (
                    <div className="apg-w-popover apg-w-nodrag" onClick={(e) => e.stopPropagation()}>
                      <div className="apg-w-pop-row">
                        <span className="apg-muted">Style</span>
                        <div className="apg-w-pop-opts">
                          {meta.views.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              className="apg-filter"
                              aria-pressed={viewId === v.id}
                              onClick={() => setWidgetView(id, v.id)}
                            >
                              {v.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      {id === 'activity' && (
                        <div className="apg-w-pop-row">
                          <span className="apg-muted">Filter</span>
                          <div className="apg-w-pop-opts">
                            {(['all', 'pr', 'task', 'note', 'memory', 'routine'] as const).map((k) => (
                              <button
                                key={k}
                                type="button"
                                className="apg-filter"
                                aria-pressed={state.filters.activityKind === k}
                                onClick={() => persist({ ...state, filters: { ...state.filters, activityKind: k } })}
                              >
                                {k === 'all' ? 'All' : k === 'pr' ? 'PRs' : k.charAt(0).toUpperCase() + k.slice(1)}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {id === 'skills' && (
                        <div className="apg-w-pop-row">
                          <span className="apg-muted">Sort</span>
                          <div className="apg-w-pop-opts">
                            <button
                              type="button"
                              className="apg-filter"
                              aria-pressed={state.filters.skillsSort === 'uses'}
                              onClick={() => persist({ ...state, filters: { ...state.filters, skillsSort: 'uses' } })}
                            >
                              Most Used
                            </button>
                            <button
                              type="button"
                              className="apg-filter"
                              aria-pressed={state.filters.skillsSort === 'follow'}
                              onClick={() => persist({ ...state, filters: { ...state.filters, skillsSort: 'follow' } })}
                            >
                              Highest Follow
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {renderWidgetBody(id, viewId)}
                </article>
              </div>
            )
          })}
        </GridLayout>
      )}
    </div>
  )
}
