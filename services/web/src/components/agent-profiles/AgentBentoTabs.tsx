'use client'

import Link from 'next/link'
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleDot,
  Database,
  FileCode2,
  FlaskConical,
  GitBranch,
  GitPullRequest,
  Layers,
  PauseCircle,
  Repeat,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { BrandIcon } from '../BrandIcon'
import { roleOf } from '../RolePictogram'
import { AgentAvatar, COVER_ACCENTS, EFFORTS, saveAgentPrefs, useAgentPrefs } from './AgentAvatar'
import { AgentProfileDataContext, OrgChart } from './AgentProfileWidgets'
import { defaultAgentOverviewBlocks, ensureRoutePageDoc } from '@/lib/hub-workspace-doc'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubInlineWidgetGrid } from '../studio/HubInlineWidgetGrid'
import { useHubWorkspace } from '../studio/HubWorkspaceProvider'
import type { LiveTelemetryResponse } from '@/app/api/v1/agents/live-telemetry/route'
import type { DataMode } from './useLiveTelemetry'
import type { NormalizedAgentProfile, ProfileTab, RunHistoryItem, SkillItem } from './AgentProfileData'

export type BentoModalId =
  | 'active'
  | 'queue'
  | 'triggers'
  | 'runs'
  | 'routing'
  | 'providers'
  | 'usage'
  | 'quota'
  | 'prompts'
  | 'retrieval'
  | 'compaction'
  | 'cache'
  | 'tools'
  | 'memory'
  | 'skills'
  | 'runtime'
  | 'policies'
  | 'team'
  | 'sheet'

const PROVIDER_SLOT_TO_MODAL: Record<string, BentoModalId> = {
  MODEL: 'routing',
  CONTEXT: 'retrieval',
  MEMORY: 'memory',
  RUNTIME: 'runtime',
  TOOLS: 'tools',
  POLICIES: 'policies',
}

export type MemoryDecision = 'approved' | 'deferred'

const SKILL_ICONS = {
  shield: ShieldCheck,
  'file-code': FileCode2,
  'git-pr': GitPullRequest,
  layers: Layers,
  flask: FlaskConical,
  sparkles: Sparkles,
}

export function SkillIcon({ icon }: { icon: SkillItem['icon'] }) {
  const Icon = SKILL_ICONS[icon]
  return (
    <span className="apg-skill-icon" aria-hidden="true">
      <Icon size={13} />
    </span>
  )
}

/* ---------- Shared pieces ---------- */

const VIEWS_KEY = 'hub.agentProfile.cardViews.v1'

function readViews(): Record<string, number> {
  try {
    return JSON.parse(window.localStorage.getItem(VIEWS_KEY) ?? '{}') ?? {}
  } catch {
    return {}
  }
}

interface CardView {
  name: string
  body: ReactNode
}

interface ConsoleCardProps {
  id: string
  title: string
  meta?: ReactNode
  extra?: ReactNode
  views: CardView[]
  onOpen?: () => void
  elastic?: boolean
  className?: string
}

function ConsoleCard({ id, title, meta, extra, views, onOpen, elastic, className }: ConsoleCardProps) {
  const [index, setIndex] = useState(0)

  useEffect(() => {
    const saved = readViews()[id]
    if (Number.isInteger(saved) && saved >= 0 && saved < views.length) setIndex(saved)
  }, [id, views.length])

  function step(e: MouseEvent, delta: number) {
    e.stopPropagation()
    const next = (index + delta + views.length) % views.length
    setIndex(next)
    try {
      window.localStorage.setItem(VIEWS_KEY, JSON.stringify({ ...readViews(), [id]: next }))
    } catch {
      // Storage can be blocked; the view still switches for this visit.
    }
  }

  const view = views[index] ?? views[0]

  return (
    <article className={`apg-panel${elastic ? ' is-elastic' : ''}${className ? ` ${className}` : ''}`} onClick={onOpen}>
      <header className="apg-panel-head">
        <div className="apg-panel-titles">
          <h2 className="apg-panel-title">{title}</h2>
          {meta && <span className="apg-panel-meta">{meta}</span>}
        </div>
        <div className="apg-panel-tools">
          {extra}
          {views.length > 1 && (
            <span className="apg-view-pager" title={view.name} onClick={(e) => e.stopPropagation()}>
              <button type="button" className="apg-icon-btn" onClick={(e) => step(e, -1)} aria-label={`${title}: previous view`}>
                <ChevronLeft size={12} aria-hidden="true" />
              </button>
              <span aria-live="polite" aria-label={view.name}>
                {index + 1}/{views.length}
              </span>
              <button type="button" className="apg-icon-btn" onClick={(e) => step(e, 1)} aria-label={`${title}: next view`}>
                <ChevronRight size={12} aria-hidden="true" />
              </button>
            </span>
          )}
        </div>
      </header>
      {view.body}
    </article>
  )
}

interface Kpi {
  label: string
  value: ReactNode
  sub: string
  modal: BentoModalId
  good?: boolean
  visual?: ReactNode
}

function KpiSparkline({ points, color }: { points: number[]; color: string }) {
  const max = Math.max(...points)
  const min = Math.min(...points)
  const span = Math.max(1, max - min)
  const w = 74
  const h = 26
  const coords = points.map((p, i) => {
    const x = (i / Math.max(1, points.length - 1)) * w
    const y = h - 3 - ((p - min) / span) * (h - 6)
    return `${x.toFixed(1)},${y.toFixed(1)}`
  })
  const area = `0,${h} ${coords.join(' ')} ${w},${h}`
  return (
    <svg className="apg-kpi-spark" viewBox={`0 0 ${w} ${h}`} width={w} height={h} aria-hidden="true">
      <polygon points={area} fill={color} fillOpacity={0.13} />
      <polyline points={coords.join(' ')} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function KpiBars({ values }: { values: number[] }) {
  const max = Math.max(1, ...values)
  return (
    <span className="apg-kpi-bars" aria-hidden="true">
      {values.map((v, i) => (
        <i key={i} style={{ height: `${Math.max(18, Math.round((v / max) * 100))}%` }} className={i === values.length - 1 ? 'is-latest' : undefined} />
      ))}
    </span>
  )
}

function KpiStreak({ states }: { states: ('ok' | 'bad')[] }) {
  return (
    <span className="apg-kpi-streak" aria-hidden="true">
      {states.map((s, i) => (
        <i key={i} className={`is-${s}`} />
      ))}
    </span>
  )
}

function KpiFillBar({ pct }: { pct: number }) {
  return (
    <span className="apg-kpi-fillbar" aria-hidden="true">
      <i style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </span>
  )
}

function KpiStrip({ kpis, size, onOpenModal }: { kpis: Kpi[]; size: 4 | 6; onOpenModal: (modal: BentoModalId) => void }) {
  return (
    <div className={`apg-kpi-strip-${size}`}>
      {kpis.map((kpi) => (
        <button key={kpi.label} type="button" className={`apg-kpi-card${kpi.visual ? ' has-visual' : ''}`} onClick={() => onOpenModal(kpi.modal)}>
          <div className="apg-kpi-copy">
            <span className="apg-kpi-lbl">{kpi.label}</span>
            <span className="apg-kpi-val">{kpi.value}</span>
            <span className={`apg-kpi-delta${kpi.good ? ' is-good' : ''}`}>{kpi.sub}</span>
          </div>
          {kpi.visual && <div className="apg-kpi-viz">{kpi.visual}</div>}
        </button>
      ))}
    </div>
  )
}

type Tone = 'ok' | 'warn' | 'bad' | 'off'

function Dot({ tone }: { tone: Tone }) {
  return <span className={`apg-dot is-${tone}`} aria-hidden="true" />
}

function State({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className="apg-state">
      <Dot tone={tone} />
      {children}
    </span>
  )
}

function Verdict({ value }: { value: 'ALLOW' | 'GATE' | 'DENY' }) {
  return <span className={`apg-verdict is-${value.toLowerCase()}`}>{value}</span>
}

function Bar({ pct, tone = 'ok' }: { pct: number; tone?: 'ok' | 'warn' | 'bad' | 'info' }) {
  return (
    <div className="apg-bar-4">
      <div className={`apg-bar-4-fill is-${tone}`} style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  )
}

function leftTone(pct: number): 'ok' | 'warn' | 'bad' {
  return pct <= 10 ? 'bad' : pct <= 25 ? 'warn' : 'ok'
}

function Brand({ slug, children }: { slug: string; children: ReactNode }) {
  return (
    <span className="apg-brand-cell">
      <BrandIcon slug={slug} size={13} />
      <span className="apg-cut">{children}</span>
    </span>
  )
}

/** Columns listed in `num` (by index) are right-aligned. */
function Table({
  head,
  num = [],
  opt = {},
  children,
}: {
  head: string[]
  num?: number[]
  /** Column index to the class that hides it in a narrow panel. */
  opt?: Record<number, string>
  children: ReactNode
}) {
  return (
    <table className="apg-table">
      <thead>
        <tr>
          {head.map((h, i) => (
            <th key={h} className={[num.includes(i) ? 'apg-num' : '', opt[i] ?? ''].join(' ').trim() || undefined}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  )
}

function Scroll({ children }: { children: ReactNode }) {
  return <div className="apg-table-wrap">{children}</div>
}

function EmptyRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={span} className="apg-muted">
        {children}
      </td>
    </tr>
  )
}

function GroupRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr className="apg-group-row">
      <td colSpan={span}>{children}</td>
    </tr>
  )
}

function KV({ k, children }: { k: ReactNode; children: ReactNode }) {
  return (
    <div className="apg-kv-row">
      <span className="apg-muted">{k}</span>
      <span className="apg-kv-val">{children}</span>
    </div>
  )
}

function Code({ lines }: { lines: string[] }) {
  return <pre className="apg-pre">{lines.join('\n')}</pre>
}

function seconds(duration: string): number {
  const [m, s] = duration.split(':').map(Number)
  return Number.isFinite(m) && Number.isFinite(s) ? m * 60 + s : 0
}

const k = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

function ruleLabel(label: string): string {
  const lower = label.toLowerCase().replace(/\bpr\b/, 'PR').replace('oauth', 'OAuth')
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

/* ---------- Runs table (Overview and Work share it) ---------- */

type RunColumn = 'branch' | 'trigger' | 'loop' | 'duration' | 'tokens' | 'model' | 'age'

const RUN_COLUMNS: Record<RunColumn, { head: string; num?: boolean; mono?: boolean; get: (r: RunHistoryItem) => string }> = {
  branch: { head: 'Branch', mono: true, get: (r) => r.branch },
  trigger: { head: 'Trigger', get: (r) => r.trigger },
  loop: { head: 'Loop', get: (r) => r.loop },
  duration: { head: 'Duration', num: true, get: (r) => r.duration },
  tokens: { head: 'Tokens', num: true, get: (r) => r.tokens },
  model: { head: 'Model', get: (r) => r.model },
  age: { head: 'Age', num: true, get: (r) => r.when },
}

const OPTIONAL_RUN_COLUMNS: Partial<Record<RunColumn, string>> = {
  branch: 'apg-opt-wide',
  model: 'apg-opt-wide',
  trigger: 'apg-opt-mid',
}

const OVERVIEW_COLS: RunColumn[] = ['trigger', 'duration', 'tokens', 'age']
const WORK_COLS: RunColumn[] = ['branch', 'trigger', 'loop', 'duration', 'tokens', 'model', 'age']

function RunsTable({ runs, cols, groupByLoop }: { runs: RunHistoryItem[]; cols: RunColumn[]; groupByLoop?: boolean }) {
  const head = ['Status', 'Run', ...cols.map((c) => RUN_COLUMNS[c].head)]
  const num = cols.flatMap((c, i) => (RUN_COLUMNS[c].num ? [i + 2] : []))
  const row = (run: RunHistoryItem) => (
    <tr key={run.id}>
      <td>
        <State tone={run.verdict === 'PASS' ? 'ok' : 'bad'}>{run.verdict === 'PASS' ? 'Pass' : 'Fail'}</State>
      </td>
      <td className="apg-name-cell" title={`${run.title} · ${run.runKey}`}>
        {run.title}
      </td>
      {cols.map((c) => {
        const col = RUN_COLUMNS[c]
        const tone = col.num ? 'apg-num' : col.mono ? 'apg-mono apg-muted' : 'apg-muted'
        return (
          <td key={c} className={`${tone} ${OPTIONAL_RUN_COLUMNS[c] ?? ''}`}>
            {col.get(run)}
          </td>
        )
      })}
    </tr>
  )
  const loops = Array.from(new Set(runs.map((r) => r.loop)))

  return (
    <Scroll>
      <Table
        head={head}
        num={num}
        opt={Object.fromEntries(cols.map((c, i) => [i + 2, OPTIONAL_RUN_COLUMNS[c] ?? '']))}
      >
        {runs.length === 0 && <EmptyRow span={head.length}>No runs match.</EmptyRow>}
        {groupByLoop
          ? loops.flatMap((loop) => {
              const group = runs.filter((r) => r.loop === loop)
              const passed = group.filter((r) => r.verdict === 'PASS').length
              return [
                <GroupRow key={loop} span={head.length}>
                  {loop} · {passed}/{group.length} passed
                </GroupRow>,
                ...group.map(row),
              ]
            })
          : runs.map(row)}
      </Table>
    </Scroll>
  )
}

/* ---------- Calls per hour ---------- */

function CallsChart({ values, limit }: { values: number[]; limit: number }) {
  const top = Math.max(limit, ...values)
  const y = (v: number) => 60 - (v / top) * 60
  const points = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * 100},${y(v)}`).join(' ')
  return (
    <figure className="apg-chart" aria-label={`Calls per hour over 24 hours, limit ${limit}`}>
      <div className="apg-chart-y">
        <span>{top}/hr</span>
        <span>{Math.round(top / 2)}</span>
        <span>0</span>
      </div>
      <svg viewBox="0 0 100 60" preserveAspectRatio="none" role="img" aria-hidden="true">
        <line x1="0" x2="100" y1="60" y2="60" className="apg-chart-axis" />
        <line x1="0" x2="0" y1="0" y2="60" className="apg-chart-axis" />
        <line x1="0" x2="100" y1={y(limit)} y2={y(limit)} className="apg-chart-limit" />
        <polyline points={points} className="apg-chart-line" />
      </svg>
      <div className="apg-chart-x">
        <span>-23h</span>
        <span>-12h</span>
        <span>now</span>
      </div>
    </figure>
  )
}

/* ---------- Tools table ---------- */

type ToolMode = 'all' | 'grouped' | 'gated'

function ToolsView({ profile, mode }: { profile: NormalizedAgentProfile; mode: ToolMode }) {
  const [query, setQuery] = useState('')
  const [server, setServer] = useState('all')
  const { toolCatalog, mcpServers } = profile.harness

  const rows = toolCatalog.filter(
    (t) =>
      (server === 'all' || t.server === server) &&
      (mode !== 'gated' || t.access !== 'read') &&
      t.name.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const head = ['Name', 'Server', 'Access', 'Policy', 'Calls 24h', 'Errors', 'p50', 'Schema hash']
  const row = (t: (typeof rows)[number]) => (
    <tr key={t.id}>
      <td className="apg-mono apg-name-cell">{t.name}</td>
      <td>
        <Brand slug={t.brand}>{t.server}</Brand>
      </td>
      <td className="apg-muted">{t.access}</td>
      <td>
        <Verdict value={t.policy} />
      </td>
      <td className="apg-num">{t.calls24h}</td>
      <td className={`apg-num${t.errors24h ? ' apg-bad' : ' apg-muted'}`}>{t.errors24h}</td>
      <td className="apg-num">{t.p50Ms}ms</td>
      <td className="apg-num apg-mono apg-muted">{t.schemaHash}</td>
    </tr>
  )

  return (
    <>
      <div className="apg-toolbar" onClick={(e) => e.stopPropagation()}>
        <input
          type="search"
          className="apg-search"
          placeholder="Filter tools"
          aria-label="Filter tools by name"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {['all', ...mcpServers.map((m) => m.name)].map((name) => (
          <button key={name} type="button" className="apg-filter" aria-pressed={server === name} onClick={() => setServer(name)}>
            {name === 'all' ? 'All servers' : name}
          </button>
        ))}
        <span className="apg-muted apg-toolbar-count">
          {rows.length} of {toolCatalog.length}
        </span>
      </div>
      <Scroll>
        <Table head={head} num={[4, 5, 6, 7]}>
          {rows.length === 0 && <EmptyRow span={head.length}>No tools match.</EmptyRow>}
          {mode === 'grouped'
            ? mcpServers.flatMap((m) => {
                const group = rows.filter((t) => t.server === m.name)
                if (group.length === 0) return []
                return [
                  <GroupRow key={m.id} span={head.length}>
                    {m.name} · {m.transport} · {m.schemaHash}
                  </GroupRow>,
                  ...group.map(row),
                ]
              })
            : rows.map(row)}
        </Table>
      </Scroll>
    </>
  )
}

/* ---------- Tabs ---------- */

function SummaryCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <ConsoleCard id={title} title={title} className="apg-summary-card"
      views={[{ name: 'Summary', body: children }]} />
  )
}

function WorkDetails({ profile }: { profile: NormalizedAgentProfile }) {
  const { delegationContract: contract, approvalsInbox } = profile.org
  return (
    <div className="apg-details">
      <SummaryCard title="Org chart"><OrgChart profile={profile} /></SummaryCard>
      <SummaryCard title="Parallel lanes & dead ends">
        {!profile.lanes.length && <KV k="Lanes">None</KV>}
        {profile.lanes.map(lane => (
          <KV key={lane.id} k={lane.label}>
            {lane.status} · {lane.deadEnds.join(' · ') || 'No dead ends'}
          </KV>
        ))}
      </SummaryCard>
      <SummaryCard title="Delegation contract">
        <KV k="Required">{contract.inputFloor.join(', ')}</KV>
        <KV k="Output">{contract.outputShape}</KV>
        <KV k="File limit">{contract.safeMaxFiles}</KV>
        <KV k="When stuck">{contract.stuckBreaker}</KV>
      </SummaryCard>
      <SummaryCard title="Approvals inbox">
        {!approvalsInbox.length && <KV k="Pending">None</KV>}
        {approvalsInbox.map(a => (
          <KV key={a.id} k={a.action}>
            {a.target} · {a.risk} risk · {a.age} old<br />
            If unanswered · {a.timeoutPolicy} after {a.ttl}
          </KV>
        ))}
      </SummaryCard>
    </div>
  )
}

function ModelDetails({ profile }: { profile: NormalizedAgentProfile }) {
  const { actuallyServed: served, auxiliarySlots, localGpu: gpu, costTyping: cost, spendWalletTier } = profile.modelOps
  return (
    <div className="apg-details">
      <SummaryCard title="Configured vs actually served">
        <KV k="Configured">{served.configuredModel}</KV>
        <KV k="Served">{served.servedContextK ? `${served.servedModel} · ${served.servedContextK}k` : 'Unverified'}</KV>
        <KV k={<State tone={served.matched ? 'ok' : 'warn'}>{!served.servedContextK ? 'Unknown' : served.matched ? 'Match' : 'Mismatch'}</State>}>
          {served.note}
        </KV>
      </SummaryCard>
      <SummaryCard title="Auxiliary model slots">
        {auxiliarySlots.map(slot => (
          <KV key={slot.slot} k={slot.slot}>
            {slot.model} · {slot.status}{slot.dimensionLock && <> · {slot.dimensionLock}</>}
          </KV>
        ))}
      </SummaryCard>
      <SummaryCard title="Local GPU">
        <KV k={gpu.host}>{gpu.loadedModel}</KV>
        <KV k="VRAM">{gpu.vramUsedGb} / {gpu.vramTotalGb} GB
          {gpu.vramTotalGb > 0 && <Bar pct={100 * gpu.vramUsedGb / gpu.vramTotalGb} />}
        </KV>
        <KV k="Keep alive">{gpu.keepAlive} · {gpu.queueDepth} queued</KV>
      </SummaryCard>
      <SummaryCard title="Cost by billing type">
        <KV k="Spend wallet">{spendWalletTier}</KV>
        <KV k="Billed">{cost.billedUsd === null ? 'Unknown' : '$' + cost.billedUsd}</KV>
        <KV k="Local · $0">{cost.localZeroCalls} calls</KV>
        <KV k="Subscription">{cost.subscriptionCalls} calls · {cost.unpricedNote}</KV>
      </SummaryCard>
    </div>
  )
}

function ContextDetails({ profile }: { profile: NormalizedAgentProfile }) {
  const { tone, verbosity, bannedPhrases, interimUpdates, voice } = profile.styleVoice
  const { soulGate } = profile.identity
  const [updates, setUpdates] = useState(interimUpdates)
  const labels = { showReasoning: 'Reasoning', toolProgress: 'Tool progress', interimMessages: 'Interim messages' }
  return (
    <div className="apg-details">
      <SummaryCard title="Conversation style & voice">
        <KV k="Style">{tone} · {verbosity}</KV>
        <KV k="Banned phrases">{bannedPhrases.join(', ') || 'None'}</KV>
        <KV k="Speech">{voice.sttEngine} → {voice.ttsEngine} · {voice.voiceId}</KV>
        <KV k="Alternative stack">faster-whisper → Kokoro</KV>
      </SummaryCard>
      <SummaryCard title="Interim updates · preview">
        {(Object.keys(labels) as (keyof typeof labels)[]).map(key => (
          <KV key={key} k={labels[key]}>
            <input type="checkbox" role="switch" aria-label={labels[key]} checked={updates[key]}
              onChange={() => setUpdates(current => ({ ...current, [key]: !current[key] }))} />
          </KV>
        ))}
      </SummaryCard>
      <SummaryCard title="Standing rules">
        <KV k="Human-gated SOUL.md">
          <State tone={soulGate === 'human-approved' ? 'ok' : 'warn'}>{soulGate}</State>
        </KV>
        {profile.governance.standingRulesWithProvenance.map(r => (
          <KV key={r.id} k={r.rule}>{r.author} · {r.date}</KV>
        ))}
      </SummaryCard>
    </div>
  )
}

function capability(value?: boolean) {
  return value === undefined ? 'Unknown' : value ? 'Yes' : 'No'
}

export type StopState = 'running' | 'paused' | 'draining' | 'killed' | 'quarantined'

export interface AgentBentoTabsProps {
  tab: ProfileTab
  profile: NormalizedAgentProfile
  stopState: StopState
  triggerStates: Record<string, boolean>
  pendingWritesCount: number
  avgFollowRate: number
  onOpenModal: (modal: BentoModalId) => void
  bio: string
  instructionId: string
  onSelectInstruction: (fileId: string) => void
  onOpenInstruction: (fileId: string) => void
  onToggleTrigger: (id: string) => void
  decisions: Record<string, MemoryDecision>
  onDecide: (id: string, decision: MemoryDecision | null) => void
  onOpenSheet?: () => void
  onSelectTab: (tab: ProfileTab) => void
  dataMode?: DataMode
  liveTelemetry?: LiveTelemetryResponse | null
}

export function AgentBentoTabs({
  tab,
  profile,
  stopState,
  triggerStates,
  pendingWritesCount,
  avgFollowRate,
  onOpenModal,
  bio,
  instructionId,
  onSelectInstruction,
  onOpenInstruction,
  onToggleTrigger,
  decisions,
  onDecide,
  onOpenSheet,
  onSelectTab,
  dataMode,
  liveTelemetry,
}: AgentBentoTabsProps) {
  const { doc, setDoc, studioOpen, openStudio } = useHubWorkspace()
  const agentPrefs = useAgentPrefs(profile.id)
  const open = (modal: BentoModalId) => () => onOpenModal(modal)
  const { work, model, context, harness } = profile
  const { active } = work
  const doneSteps = active.steps.filter((s) => s.done).length
  const stepCount = `${doneSteps} of ${active.steps.length}`
  const paused = stopState !== 'running'
  const runState = stopState[0].toUpperCase() + stopState.slice(1)
  const failures = work.runs.filter((r) => r.verdict === 'FAIL')
  const triggerOn = (id: string, fallback: boolean) => triggerStates[id] ?? fallback
  const { guardrails, loopBounds } = harness.policies
  // One rule per decision type fits the card; the modal lists all of them.
  const shownRules = guardrails.filter((g) => g.id !== 'gr-read')

  const stepRow = (st: (typeof active.steps)[number]) => {
    const Icon = st.done ? Check : st.active ? CircleDot : Circle
    return (
      <span className={`apg-step-line${st.done ? ' is-done' : st.active ? ' is-active' : ''}`} title={st.label}>
        <Icon size={13} aria-hidden="true" />
        <span className="apg-cut">{st.label}</span>
      </span>
    )
  }

  /* ---------------- Overview (Unified HubInlineWidgetGrid + RightWidgetDrawer) ---------------- */
  if (tab === 'overview') {
    const routePath = `/agents/${profile.id}`
    const { page: ensuredPage } = ensureRoutePageDoc(doc, routePath, profile.name)
    const defaultBlocks = defaultAgentOverviewBlocks(profile.id)
    const overviewPage =
      ensuredPage.blocks.length > 0 ? ensuredPage : { ...ensuredPage, blocks: defaultBlocks }
    const liveDataStub: TinkerLiveData = {
      runningAgents: stopState === 'running' ? 1 : 0,
      configuredAgents: 1,
      openTasks: work.queue.length,
      chatThreads: 0,
      pendingApprovals: profile.org.approvalsInbox.length,
      systemStatus: stopState === 'running' ? 'Healthy' : stopState,
      systemDetail: `${profile.harness.runtime.isolation}`,
      factCount: null,
      entityCount: null,
      noteCount: null,
      loopCount: work.loops.length,
      agents: [{ id: profile.id, name: profile.name, role: profile.role, status: stopState }],
      recentRuns: work.runs.slice(0, 6).map((r) => ({
        id: r.id,
        graph: r.loop,
        status: r.verdict === 'PASS' ? 'done' : 'failed',
        updatedAt: r.when,
      })),
      infraNodes: [],
    }
    return (
      <AgentProfileDataContext.Provider
        value={{
          profile,
          bio,
          stopState,
          avgFollowRate,
          dataMode: dataMode ?? 'mock',
          liveTelemetry: liveTelemetry ?? null,
          onOpenModal: (m) => onOpenModal(m as BentoModalId),
          onSelectTab,
        }}
      >
        <div className="apw-overview-shell" data-testid="agent-overview-unified-editor">
          {!studioOpen && (
            <div className="apw-overview-bar">
              <button
                type="button"
                className="hub-chip-btn"
                data-testid="agent-overview-edit-btn"
                onClick={() => {
                  const ensured = ensureRoutePageDoc(doc, routePath, profile.name)
                  setDoc(
                    () => ({
                      ...ensured.doc,
                      pages: ensured.doc.pages.map((p) =>
                        p.id === ensured.page.id && p.blocks.length === 0 ? { ...p, blocks: defaultBlocks } : p,
                      ),
                    }),
                    { history: false },
                  )
                  openStudio(ensured.page.id)
                }}
              >
                Edit Layout
              </button>
            </div>
          )}
          <HubInlineWidgetGrid
            page={overviewPage}
            liveData={liveDataStub}
            editable={studioOpen}
            agentId={profile.id}
            defaultBlocks={defaultBlocks}
          />
        </div>
      </AgentProfileDataContext.Provider>
    )
  }

  /* ---------------- Work ---------------- */
  if (tab === 'work') {
    const ready = work.queue.filter((q) => q.blockedBy.length === 0)
    const blocked = work.queue.filter((q) => q.blockedBy.length > 0)
    const queueRow = (q: (typeof work.queue)[number], indent = false) => (
      <div key={q.id} className={`apg-list-row apg-queue-row${indent ? ' is-indented' : ''}`}>
        <span className="apg-mono">{q.code}</span>
        <div className="apg-grow">
          <div>{q.title}</div>
          <div className="apg-muted">
            {q.repo} · {q.estimate}
          </div>
        </div>
        <State tone={q.blockedBy.length ? 'warn' : 'ok'}>{q.blockedBy.length ? `after ${q.blockedBy[0]}` : 'Ready'}</State>
      </div>
    )
    const queueFoot = (
      <div className="apg-list-row apg-muted">
        {ready.length} ready · {blocked.length} blocked
      </div>
    )
    return (
      <div className="apg-tab-layout apg-enriched" key="work">
        <KpiStrip
          size={4}
          onOpenModal={onOpenModal}
          kpis={[
            { label: 'Total Runs', value: profile.profileStats.prsShipped.value, sub: profile.profileStats.prsShipped.delta, modal: 'runs', good: true },
            { label: 'CI Pass Rate', value: `${profile.profileStats.ciPassRate.value}%`, sub: profile.profileStats.ciPassRate.sub, modal: 'runs' },
            { label: 'Active Slice', value: `${active.progressPct}%`, sub: `${stepCount} steps`, modal: 'active' },
            { label: 'Ready / Blocked', value: `${ready.length} / ${blocked.length}`, sub: `${work.queue.length} queued`, modal: 'queue' },
          ]}
        />
        <WorkDetails profile={profile} />
        <div className="apg-top-band">
          <ConsoleCard
            id="work.active"
            title="Active Slice"
            meta={`${active.code} · ${stepCount}`}
            className="apg-span-6"
            onOpen={open('active')}
            views={[
              {
                name: 'Milestones',
                body: (
                  <>
                    {active.steps.map((st) => (
                      <div key={st.id} className="apg-list-row">
                        <span className="apg-grow apg-min0 apg-wrap-step">{stepRow(st)}</span>
                        <span className="apg-muted">{st.done ? 'Done' : st.active ? runState : 'Queued'}</span>
                        <span className="apg-num apg-muted">{st.elapsed}</span>
                      </div>
                    ))}
                  </>
                ),
              },
              {
                name: 'Metadata',
                body: (
                  <>
                    <KV k="Branch">
                      <span className="apg-mono">{active.branch}</span>
                    </KV>
                    <KV k="Worktree">
                      <span className="apg-mono">{active.worktree}</span>
                    </KV>
                    <KV k="Repository">{active.repo}</KV>
                    <KV k="Elapsed">{active.elapsed}</KV>
                  </>
                ),
              },
            ]}
          />
          <ConsoleCard
            id="work.queue"
            title="Queue"
            meta={`${work.queue.length}`}
            className="apg-span-6"
            onOpen={open('queue')}
            views={[
              {
                name: 'Flat List',
                body: (
                  <>
                    {work.queue.map((q) => queueRow(q))}
                    {queueFoot}
                  </>
                ),
              },
              {
                name: 'Grouped',
                body: (
                  <>
                    <div className="apg-list-label">Ready · {ready.length}</div>
                    {ready.map((q) => queueRow(q))}
                    <div className="apg-list-label">Blocked · {blocked.length}</div>
                    {blocked.map((q) => queueRow(q))}
                  </>
                ),
              },
              {
                name: 'Dependency Tree',
                body: (
                  <>
                    <div className="apg-list-row">
                      <span className="apg-mono">{active.code}</span>
                      <span className="apg-cut apg-grow">{active.title}</span>
                      <State tone={paused ? 'off' : 'ok'}>{runState}</State>
                    </div>
                    {work.queue.filter((q) => q.blockedBy.includes(active.code)).map((q) => queueRow(q, true))}
                    {work.queue.filter((q) => !q.blockedBy.includes(active.code)).map((q) => queueRow(q))}
                  </>
                ),
              },
            ]}
          />
        </div>
        <div className="apg-bottom-band">
          <ConsoleCard
            id="work.runs"
            title="Runs"
            meta={`${work.runs.length} recent of ${profile.stats.runsCount}`}
            elastic
            className="apg-span-12"
            onOpen={open('runs')}
            views={[
              { name: 'All Runs', body: <RunsTable runs={work.runs} cols={WORK_COLS} /> },
              { name: 'Grouped by Loop', body: <RunsTable runs={work.runs} cols={WORK_COLS} groupByLoop /> },
              { name: 'Failures Only', body: <RunsTable runs={failures} cols={WORK_COLS} /> },
            ]}
          />
        </div>
      </div>
    )
  }

  /* ---------------- Model ---------------- */
  if (tab === 'model') {
    const { usage, quota, calls, routingPool } = model
    const split = [
      { label: 'Uncached Input', m: usage.window24h.uncachedInputM, text: usage.window24h.uncachedInput, tone: 'a' },
      { label: 'Cached Input', m: usage.window24h.cachedInputM, text: usage.window24h.cachedInput, tone: 'b' },
      { label: 'Reasoning', m: usage.window24h.reasoningM, text: usage.window24h.reasoning, tone: 'c' },
      { label: 'Output', m: usage.window24h.outputM, text: usage.window24h.output, tone: 'd' },
    ]
    const splitTotal = split.reduce((s, p) => s + p.m, 0)
    const lowestPool = quota.pools.reduce((low, p) => (p.window5hPct < low.window5hPct ? p : low))

    const callsTable = (rows: typeof calls) => (
      <Scroll>
        <Table head={['Time', 'Model', 'Run', 'Uncached', 'Cached', 'Output', 'Latency', 'Status']} num={[3, 4, 5, 6]} opt={{ 2: 'apg-opt-calls' }}>
          {rows.map((c) => (
            <tr key={c.id}>
              <td className="apg-mono apg-muted">{c.time}</td>
              <td>
                <Brand slug={c.brand}>{c.model}</Brand>
              </td>
              <td className="apg-mono apg-muted apg-opt-calls">{c.runKey.replace('loop-run:', '#')}</td>
              <td className="apg-num">{k(c.uncachedIn)}</td>
              <td className="apg-num">{k(c.cachedIn)}</td>
              <td className="apg-num">{k(c.output)}</td>
              <td className="apg-num">{c.latencyMs}ms</td>
              <td>
                <State tone={c.status === 'OK' ? 'ok' : 'warn'}>{c.status === 'OK' ? 'OK' : c.status === 'RETRY' ? 'Retry' : 'Fallback'}</State>
              </td>
            </tr>
          ))}
        </Table>
      </Scroll>
    )

    return (
      <div className="apg-tab-layout apg-enriched" key="model">
        <KpiStrip
          size={4}
          onOpenModal={onOpenModal}
          kpis={[
            { label: 'Tokens 24h', value: usage.window24h.total, sub: `${usage.window24h.cacheHitPct}% cached`, modal: 'usage' },
            { label: 'Tokens 7d', value: usage.window7d.total, sub: `${profile.profileStats.avgTokPerPr.value} / PR`, modal: 'usage' },
            { label: 'Lowest 5h Pool', value: `${lowestPool.window5hPct}%`, sub: lowestPool.name, modal: 'quota' },
            { label: 'Extra Spend', value: quota.currentSpend, sub: `${quota.spendCap} cap`, modal: 'quota' },
          ]}
        />
        <ModelDetails profile={profile} />
        <div className="apg-top-band">
          <ConsoleCard
            id="model.routing"
            title="Routing"
            meta={`${model.providers.length} connected`}
            className="apg-span-7"
            onOpen={open('routing')}
            views={[
              {
                name: 'Pool Table',
                body: (
                  <table className="apg-table">
                    <thead>
                      <tr>
                        <th>Order / Role</th>
                        <th>Model</th>
                        <th>Effort / Type</th>
                        <th className="apg-opt-routing">Endpoint</th>
                        <th className="apg-num">Latency</th>
                        <th>Health</th>
                      </tr>
                    </thead>
                    <tbody>
                      {routingPool.map((r) => (
                        <tr key={r.id}>
                          <td className="apg-muted">
                            {r.order} {r.role}
                          </td>
                          <td>
                            <Brand slug={r.brand}>{r.model}</Brand>
                          </td>
                          <td className="apg-muted">{r.effort}</td>
                          <td className="apg-mono apg-muted apg-endpoint apg-opt-routing" title={r.endpoint}>
                            {r.endpoint}
                          </td>
                          <td className="apg-num">{r.latencyMs}ms</td>
                          <td>
                            <State tone={r.health === 'healthy' ? 'ok' : r.health === 'degraded' ? 'warn' : 'off'}>{r.health}</State>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ),
              },
              {
                name: 'Failover Chain',
                body: (
                  <>
                    {routingPool
                      .filter((r) => r.order !== '—')
                      .map((r) => (
                        <KV key={r.id} k={`Step ${r.order}`}>
                          {r.model} · {r.latencyMs}ms
                        </KV>
                      ))}
                    <KV k="Outside the chain">
                      {routingPool
                        .filter((r) => r.order === '—')
                        .map((r) => `${r.role}: ${r.model}`)
                        .join(' · ')}
                    </KV>
                  </>
                ),
              },
            ]}
          />
          <ConsoleCard
            id="model.quota"
            title="Quota"
            meta={`% left · spend ${quota.currentSpend} of ${quota.spendCap}`}
            className="apg-span-5"
            onOpen={open('quota')}
            views={[
              {
                name: 'Usage Bars',
                body: (
                  <table className="apg-table apg-table-tall">
                    <thead>
                      <tr>
                        <th>Provider</th>
                        <th>5h</th>
                        <th>Weekly</th>
                        <th>Reset</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quota.pools.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <Brand slug={p.brand}>{p.name}</Brand>
                          </td>
                          {[p.window5hPct, p.weeklyPct].map((pct, i) => (
                            <td key={i} className="apg-quota-col">
                              <span>{pct}% left</span>
                              <Bar pct={pct} tone={leftTone(pct)} />
                            </td>
                          ))}
                          <td className="apg-muted apg-reset" title={`${p.window5hReset} · ${p.weeklyReset}`}>
                            {p.window5hReset}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ),
              },
              {
                name: 'Plain Table',
                body: (
                  <table className="apg-table apg-table-tall">
                    <thead>
                      <tr>
                        <th>Provider</th>
                        <th className="apg-num">5h left</th>
                        <th className="apg-num">Weekly left</th>
                        <th>Weekly reset</th>
                      </tr>
                    </thead>
                    <tbody>
                      {quota.pools.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <Brand slug={p.brand}>{p.name}</Brand>
                          </td>
                          <td className="apg-num">{p.window5hPct}%</td>
                          <td className="apg-num">{p.weeklyPct}%</td>
                          <td className="apg-muted apg-reset">{p.weeklyReset}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ),
              },
            ]}
          />
        </div>
        <div className="apg-bottom-band">
          <ConsoleCard
            id="model.usage"
            title="Usage"
            meta="tokens and call rate"
            className="apg-span-5"
            onOpen={open('usage')}
            views={[
              {
                name: 'Token Split + Rate',
                body: (
                  <div className="apg-pad">
                    <div className="apg-figures">
                      {[
                        ['24h', usage.window24h.total],
                        ['7d', usage.window7d.total],
                        ['calls/hr', String(usage.callsPerHour)],
                        ['cache hit', `${usage.promptCacheHitPct}%`],
                      ].map(([label, value]) => (
                        <div key={label}>
                          <div className="apg-figure">{value}</div>
                          <div className="apg-muted">{label}</div>
                        </div>
                      ))}
                    </div>
                    <div className="apg-stack" role="img" aria-label="24 hour token split">
                      {split.map((p) => (
                        <span key={p.label} className={`apg-seg is-${p.tone}`} style={{ width: `${(p.m / splitTotal) * 100}%` }} />
                      ))}
                    </div>
                    <div className="apg-legend">
                      {split.map((p) => (
                        <span key={p.label}>
                          <i className={`apg-swatch is-${p.tone}`} />
                          {p.label} {p.text}
                        </span>
                      ))}
                    </div>
                    <div className="apg-muted apg-chart-title">Calls per hour, 24h. Dashed line: {usage.callsAnomalyThreshold}/hr limit.</div>
                    <CallsChart values={usage.callsHourly24h} limit={usage.callsAnomalyThreshold} />
                  </div>
                ),
              },
              {
                name: '24h vs 7d Table',
                body: (
                  <table className="apg-table">
                    <thead>
                      <tr>
                        <th>Tokens</th>
                        <th className="apg-num">24h</th>
                        <th className="apg-num">7d</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(
                        [
                          ['Uncached Input', 'uncachedInput'],
                          ['Cached Input', 'cachedInput'],
                          ['Reasoning', 'reasoning'],
                          ['Output', 'output'],
                          ['Total', 'total'],
                        ] as const
                      ).map(([label, key]) => (
                        <tr key={key}>
                          <td>{label}</td>
                          <td className="apg-num">{usage.window24h[key]}</td>
                          <td className="apg-num">{usage.window7d[key]}</td>
                        </tr>
                      ))}
                      <tr>
                        <td>Cache hit (share of input)</td>
                        <td className="apg-num">{usage.window24h.cacheHitPct}%</td>
                        <td className="apg-num">{usage.window7d.cacheHitPct}%</td>
                      </tr>
                    </tbody>
                  </table>
                ),
              },
            ]}
          />
          <ConsoleCard
            id="model.calls"
            title="Calls"
            meta={`${calls.length} recent`}
            elastic
            className="apg-span-7"
            onOpen={open('usage')}
            views={[
              { name: 'Recent Calls', body: callsTable(calls) },
              { name: 'Retries & Fallbacks', body: callsTable(calls.filter((c) => c.status !== 'OK')) },
              { name: 'Slowest First', body: callsTable([...calls].sort((a, b) => b.latencyMs - a.latencyMs)) },
            ]}
          />
        </div>
      </div>
    )
  }

  /* ---------------- Context ---------------- */
  if (tab === 'context') {
    const { prompts, retrieval, cache, compaction, contextWindowItems } = context
    const numbered = (items: string[]) => (
      <>
        {items.map((text, i) => (
          <div key={text} className="apg-list-row apg-rule">
            <span className="apg-muted">{i + 1}</span>
            <span className="apg-grow">{text}</span>
          </div>
        ))}
      </>
    )
    const windowTable = (items: typeof contextWindowItems) => (
      <>
        <div className="apg-window-head">
          <div className="apg-window-bar" role="img" aria-label={`${compaction.usedTokens} of ${compaction.maxTokens} used`}>
            {contextWindowItems.map((item) => (
              <span
                key={item.id}
                className={`apg-window-seg is-${item.type}`}
                style={{ width: `${(item.tokensK / compaction.maxK) * 100}%` }}
                title={`${item.source} · ${item.tokensK}k`}
              />
            ))}
            <span className="apg-window-marker" style={{ left: `${compaction.autoCompactThresholdPct}%` }} title="Auto-compact" />
          </div>
          <div className="apg-window-caption">
            <span>
              {compaction.usedTokens} / {compaction.maxTokens} ({compaction.usedPct}%) · {compaction.untilCompactK}k until compaction ·{' '}
              {compaction.freeK}k free
            </span>
            <span className="apg-legend">
              {(['system', 'retrieval', 'tool-output', 'conversation'] as const).map((type) => (
                <span key={type}>
                  <i className={`apg-swatch is-${type}`} />
                  {type}
                </span>
              ))}
              <span>marker: {compaction.autoCompactThresholdPct}% auto-compact</span>
            </span>
          </div>
        </div>
        <Scroll>
          <Table head={['Type', 'Source', 'Tokens', 'Share', 'Turn added', 'Prunable']} num={[2, 3, 4]}>
            {items.map((item) => (
              <tr key={item.id}>
                <td className="apg-muted">
                  <i className={`apg-swatch is-${item.type}`} />
                  {item.type}
                </td>
                <td>
                  <Brand slug={item.brand}>
                    {item.source}
                    {item.pinned ? ' · pinned' : ''}
                  </Brand>
                </td>
                <td className="apg-num">{item.tokensK}k</td>
                <td className="apg-num">{((item.tokensK / compaction.maxK) * 100).toFixed(1)}%</td>
                <td className="apg-num">{item.turnAdded}</td>
                <td className="apg-muted">{item.prunable ? 'Yes' : 'No'}</td>
              </tr>
            ))}
          </Table>
        </Scroll>
      </>
    )
    const prunable = contextWindowItems.filter((i) => i.prunable)
    const file = context.instructionFiles.find((f) => f.id === instructionId) ?? context.instructionFiles[0]

    return (
      <div className="apg-tab-layout apg-enriched" key="context">
        <KpiStrip
          size={4}
          onOpenModal={onOpenModal}
          kpis={[
            { label: `of ${compaction.maxTokens} Window`, value: compaction.usedTokens, sub: `${compaction.usedPct}% used`, modal: 'compaction' },
            { label: 'Until Compact', value: `${compaction.untilCompactK}k`, sub: `${compaction.autoCompactThresholdPct}% trigger`, modal: 'compaction' },
            { label: 'Cache Hit', value: `${cache.hitRatioPct}%`, sub: profile.profileStats.cacheHitPct.sub, modal: 'cache' },
            { label: 'Notes + Entities', value: '412 + 184', sub: `${retrieval.length} sources`, modal: 'retrieval' },
          ]}
        />
        <ContextDetails profile={profile} />
        <div className="apg-top-band">
          <ConsoleCard
            id="context.instructions"
            title="Instructions"
            meta={<span className="apg-mono">{file.hash}</span>}
            className="apg-span-5"
            onOpen={() => onOpenInstruction(file.id)}
            views={[
              {
                name: 'Files',
                body: (
                  <div onClick={(e) => e.stopPropagation()}>
                    <div className="apg-toolbar" role="tablist" aria-label="Instruction files">
                      {context.instructionFiles.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          role="tab"
                          aria-selected={f.id === file.id}
                          className="apg-file-chip"
                          onClick={() => onSelectInstruction(f.id)}
                        >
                          {f.name}
                        </button>
                      ))}
                    </div>
                    <div className="apg-card-foot apg-mono">
                      {file.path} · {file.id === 'system' ? file.hash : file.size}
                    </div>
                    <pre className="apg-pre apg-file-body">{file.content}</pre>
                    <button type="button" className="apg-card-foot apg-card-link" onClick={() => onOpenInstruction(file.id)}>
                      Open full file →
                    </button>
                  </div>
                ),
              },
              { name: 'Standing Rules', body: numbered(prompts.standingRules) },
              { name: 'Hard Constraints', body: numbered(prompts.constraints) },
            ]}
          />
          <ConsoleCard
            id="context.retrieval"
            title="Retrieval"
            meta={`${retrieval.length} indexes`}
            className="apg-span-4"
            onOpen={open('retrieval')}
            views={[
              {
                name: 'Indexes',
                body: (
                  <>
                    {retrieval.map((s) => (
                      <div key={s.id} className="apg-list-row apg-two-line">
                        <div className="apg-min0 apg-grow">
                          <Brand slug={s.brand}>{s.name}</Brand>
                          <div className="apg-muted apg-cut">
                            {s.kind} · {s.entitiesCount}
                          </div>
                        </div>
                        <span className="apg-muted">{s.freshness}</span>
                      </div>
                    ))}
                  </>
                ),
              },
              {
                name: 'Scopes',
                body: (
                  <>
                    {retrieval.map((s) => (
                      <div key={s.id} className="apg-list-row apg-two-line">
                        <div className="apg-min0">
                          <Brand slug={s.brand}>{s.name}</Brand>
                          <div className="apg-muted">{s.scope}</div>
                        </div>
                      </div>
                    ))}
                  </>
                ),
              },
            ]}
          />
          <ConsoleCard
            id="context.cache"
            title="Cache"
            meta="prompt prefix"
            className="apg-span-3"
            onOpen={open('cache')}
            views={[
              {
                name: 'Analytics',
                body: (
                  <>
                    <KV k="Status">
                      <State tone={cache.status === 'warm' ? 'ok' : 'off'}>{cache.status}</State>
                    </KV>
                    <KV k="Hit ratio">{cache.hitRatioPct}%</KV>
                    <KV k="Saved 24h">{cache.savedTokens24h.replace(/\s+saved$/i, '')}</KV>
                    <KV k="TTL">{cache.ttl.replace(/\s*\(.*\)$/, '')}</KV>
                    <KV k="Pinned prefix">{cache.pinnedPrefixTokens.replace(/\s+static prefix$/i, '')}</KV>
                  </>
                ),
              },
              {
                name: 'Compaction Rules',
                body: (
                  <>
                    <KV k="Auto-compact">at {compaction.autoCompactThresholdPct}%</KV>
                    <KV k="Protected tail">{compaction.protectedTailTurns} turns</KV>
                    <KV k="Pruning">{compaction.toolOutputPruning}</KV>
                    <KV k="Strategy">{compaction.strategy}</KV>
                  </>
                ),
              },
            ]}
          />
        </div>
        <div className="apg-bottom-band">
          <ConsoleCard
            id="context.window"
            title="Window"
            meta={`${contextWindowItems.length} items`}
            elastic
            className="apg-span-12"
            onOpen={open('compaction')}
            views={[
              { name: 'Items Table', body: windowTable(contextWindowItems) },
              { name: 'Prunable Only', body: windowTable(prunable) },
            ]}
          />
        </div>
      </div>
    )
  }

  const { memoryProviders, gatedWrites, skills, runtime, policies, toolCatalog, mcpServers, connectors } = harness

  /* ---------------- Routines ---------------- */
  if (tab === 'routines') {
    const enabled = work.triggers.filter((t) => triggerOn(t.id, t.enabled)).length
    const failedLoops = 0
    const triggered = work.runs.filter((r) => r.trigger !== 'manual' && r.trigger !== '—')

    return (
      <div className="apg-tab-layout" key="routines">
        <KpiStrip
          size={4}
          onOpenModal={onOpenModal}
          kpis={[
            { label: 'Active Triggers', value: `${enabled} / ${work.triggers.length}`, sub: 'kanban · cron', modal: 'triggers' },
            { label: 'Loop Graphs', value: work.loops.length, sub: 'bounded turns', modal: 'triggers' },
            { label: 'Triggered Runs', value: triggered.length, sub: 'scheduled · webhook', modal: 'runs' },
            { label: 'Failed Loops', value: failedLoops, sub: 'last status', modal: 'triggers' },
          ]}
        />
        <div className="apg-top-band">
          <ConsoleCard
            id="routines.triggers"
            title="Triggers & Schedules"
            meta={`${enabled} of ${work.triggers.length} on`}
            className="apg-span-7"
            onOpen={open('triggers')}
            views={[
              {
                name: 'Triggers',
                body: (
                  <>
                    {work.triggers.map((t) => {
                      const on = triggerOn(t.id, t.enabled)
                      return (
                        <div key={t.id} className="apg-list-row apg-two-line">
                          <Dot tone={on ? 'ok' : 'off'} />
                          <BrandIcon slug={t.brand} size={15} />
                          <div className="apg-grow">
                            <div>{t.name}</div>
                            <div className="apg-muted">
                              <span className="apg-mono">{t.schedule}</span> · {t.condition}
                            </div>
                          </div>
                          <span className="apg-muted apg-nowrap">{t.lastFired}</span>
                          <button
                            type="button"
                            className="apg-toggle-btn"
                            aria-pressed={on}
                            aria-label={`${t.name} ${on ? 'on' : 'off'}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              onToggleTrigger(t.id)
                            }}
                          >
                            <span className="apg-switch" data-on={on}>
                              <span className="apg-switch-thumb" />
                            </span>
                          </button>
                        </div>
                      )
                    })}
                  </>
                ),
              },
            ]}
          />
          <ConsoleCard
            id="routines.loops"
            title="Loops"
            meta={`${work.loops.length} verified graphs`}
            className="apg-span-5"
            onOpen={open('triggers')}
            views={[
              {
                name: 'Loop Graphs',
                body: (
                  <Table head={['Loop', 'Nodes', 'Turns', 'Retries', 'Last']} num={[1, 2, 3]}>
                    {work.loops.map((l) => (
                      <tr key={l.id} title={l.description}>
                        <td className="apg-mono">{l.name}</td>
                        <td className="apg-num">{l.nodes}</td>
                        <td className="apg-num">{l.maxTurns}</td>
                        <td className="apg-num">{l.retryCap}</td>
                        <td>
                          <State tone={l.lastStatus === 'PASS' ? 'ok' : 'off'}>{l.lastStatus}</State>
                        </td>
                      </tr>
                    ))}
                  </Table>
                ),
              },
            ]}
          />
        </div>
        <div className="apg-bottom-band">
          <ConsoleCard
            id="routines.runs"
            title="Recent Routine Runs"
            meta={`${triggered.length} scheduled or webhook`}
            elastic
            className="apg-span-12"
            onOpen={open('runs')}
            views={[
              { name: 'All Triggered', body: <RunsTable runs={triggered} cols={['trigger', 'loop', 'duration', 'tokens', 'age']} /> },
              {
                name: 'Grouped by Loop',
                body: <RunsTable runs={triggered} cols={['trigger', 'loop', 'duration', 'tokens', 'age']} groupByLoop />,
              },
            ]}
          />
        </div>
      </div>
    )
  }

  /* ---------------- Memory ---------------- */
  if (tab === 'memory') {
    const pending = gatedWrites.filter((w) => w.status === 'pending' && !decisions[w.id])
    const writes = [
      ...gatedWrites.map((w) => ({
        store: w.target.split(' · ')[0],
        scope: w.gate,
        entry: w.summary,
        status: decisions[w.id] ?? 'pending',
        updated: 'today',
      })),
      ...profile.harness.experiences.map((x) => ({
        store: 'Qdrant Shared',
        scope: 'Lesson',
        entry: x.title,
        status: `reinforced ×${x.reinforcedCount}`,
        updated: x.source,
      })),
    ]
    const sync = memoryProviders.find((m) => m.scope === 'Canonical')

    return (
      <div className="apg-tab-layout apg-enriched" key="memory">
        <KpiStrip
          size={4}
          onOpenModal={onOpenModal}
          kpis={[
            { label: 'Memory Stores', value: memoryProviders.length, sub: 'short · long · canonical', modal: 'memory' },
            { label: 'Total Records', value: '5,544', sub: 'vectors · entries · notes', modal: 'memory' },
            { label: 'Pending Reviews', value: pending.length, sub: pending.map((w) => w.gate).join(' / ') || 'none waiting', modal: 'memory' },
            { label: 'Canonical Vault', value: sync?.status === 'synced' ? 'Synced' : 'Stale', sub: sync?.name ?? '', modal: 'memory' },
          ]}
        />
        <div className="apg-top-band">
          <ConsoleCard
            id="memory.stores"
            title="Memory providers"
            meta={`${memoryProviders.length}`}
            className="apg-span-6"
            onOpen={open('memory')}
            views={[
              {
                name: 'Stores',
                body: (
                  <>
                    <KV k="Private">Session and agent recall</KV>
                    <KV k="Promoted library">Reviewed shared knowledge</KV>
                    <KV k="Pluggable options">Mem0 · Fact Graph · Basic Memory · Honcho</KV>
                    {memoryProviders.map((m) => (
                      <div key={m.id} className="apg-list-row apg-two-line">
                        <BrandIcon slug={m.brand} size={16} />
                        <div className="apg-grow">
                          <div>{m.name}</div>
                          <div className="apg-muted">
                            {m.records} · {m.scope}
                          </div>
                        </div>
                        <State tone="ok">{m.status}</State>
                      </div>
                    ))}
                  </>
                ),
              },
            ]}
          />
          <ConsoleCard
            id="memory.pending"
            title="Pending G4/G5 Promotions"
            meta="decisions saved in this browser"
            className="apg-span-6"
            onOpen={open('memory')}
            views={[
              {
                name: 'Review Queue',
                body: (
                  <>
                    {gatedWrites.map((w) => (
                      <div key={w.id} className="apg-list-row apg-two-line" onClick={(e) => e.stopPropagation()}>
                        <span className="apg-verdict is-gate">{w.gate}</span>
                        <div className="apg-grow">
                          <div>{w.target}</div>
                          <div className="apg-muted">{w.summary}</div>
                        </div>
                        {decisions[w.id] ? (
                          <>
                            <State tone={decisions[w.id] === 'approved' ? 'ok' : 'off'}>{decisions[w.id]}</State>
                            <button type="button" className="apg-filter" onClick={() => onDecide(w.id, null)}>
                              Undo
                            </button>
                          </>
                        ) : (
                          <>
                            <button type="button" className="apg-btn apg-btn-sm apg-btn-primary" onClick={() => onDecide(w.id, 'approved')}>
                              Approve
                            </button>
                            <button type="button" className="apg-btn apg-btn-sm" onClick={() => onDecide(w.id, 'deferred')}>
                              Defer
                            </button>
                          </>
                        )}
                      </div>
                    ))}
                  </>
                ),
              },
            ]}
          />
        </div>
        <div className="apg-bottom-band">
          <ConsoleCard
            id="memory.index"
            title="Memory Index & Recent Writes"
            meta={`${writes.length} entries`}
            elastic
            className="apg-span-12"
            onOpen={open('memory')}
            views={[
              {
                name: 'All Entries',
                body: (
                  <Scroll>
                    <Table head={['Store', 'Scope', 'Record / Entry', 'Status', 'Updated']}>
                      {writes.map((w) => (
                        <tr key={w.entry}>
                          <td>{w.store}</td>
                          <td className="apg-muted">{w.scope}</td>
                          <td className="apg-ellipsis" title={w.entry}>
                            {w.entry}
                          </td>
                          <td>{w.status}</td>
                          <td className="apg-muted">{w.updated}</td>
                        </tr>
                      ))}
                    </Table>
                  </Scroll>
                ),
              },
            ]}
          />
        </div>
      </div>
    )
  }

  /* ---------------- Skills ---------------- */
  if (tab === 'skills') {
    const uses = skills.reduce((n, s) => n + s.usesCount, 0)
    const loadAvg = Math.round(skills.reduce((n, s) => n + s.loadRatePct, 0) / Math.max(1, skills.length))
    const meter = (label: string, pct: number, tone: 'ok' | 'info') => (
      <div className="apg-skill-meter">
        <span className="apg-muted">{label}</span>
        <Bar pct={pct} tone={tone} />
        <span className="apg-num">{pct}%</span>
      </div>
    )

    return (
      <div className="apg-tab-layout" key="skills">
        <KpiStrip
          size={4}
          onOpenModal={onOpenModal}
          kpis={[
            { label: 'Active Skills', value: skills.length, sub: 'pinned', modal: 'skills' },
            { label: 'Total Uses', value: uses, sub: 'all skills', modal: 'skills' },
            { label: 'Avg Follow', value: `${avgFollowRate}%`, sub: 'when loaded', modal: 'skills' },
            { label: 'Avg Load', value: `${loadAvg}%`, sub: 'when relevant', modal: 'skills' },
          ]}
        />
        <div className="apg-bottom-band">
          <ConsoleCard
            id="skills.catalog"
            title="Skills Catalog"
            meta={`${skills.length} skills`}
            elastic
            className="apg-span-12"
            onOpen={open('skills')}
            views={[
              {
                name: 'Skill Cards',
                body: (
                  <Scroll>
                    <div className="apg-skill-grid">
                      {skills.map((s) => (
                        <section key={s.id} className="apg-skill-card">
                          <header className="apg-skill-title">
                            <SkillIcon icon={s.icon} />
                            <strong className="apg-grow apg-mono">{s.name}</strong>
                            <span className="apg-badge">{s.usesCount} uses</span>
                          </header>
                          <p className="apg-muted">{s.detail}</p>
                          <div>Equipped · {capability(s.equipped)} / Available · {capability(s.available)} / Evaluated · {capability(s.evaluated)}</div>
                          <div>Token overhead · {s.tokenOverhead ?? 'Unknown'}</div>
                          <div>Permissions · {s.permissionDiff ?? 'Unknown'}</div>
                          {meter('Load', s.loadRatePct, 'info')}
                          {meter('Follow', s.followRatePct, 'ok')}
                        </section>
                      ))}
                    </div>
                  </Scroll>
                ),
              },
              {
                name: 'Compact Comparison Table',
                body: (
                  <Scroll>
                    <Table head={['Skill', 'Category', 'Uses', 'Load', 'Follow', 'Equipped', 'Available', 'Evaluated', 'Token overhead', 'Permission change']} num={[2, 3, 4]}>
                      {skills.map((s) => (
                        <tr key={s.id} title={s.detail}>
                          <td className="apg-mono">
                            <span className="apg-skill-title">
                              <SkillIcon icon={s.icon} />
                              {s.name}
                            </span>
                          </td>
                          <td className="apg-muted">{s.category}</td>
                          <td className="apg-num">{s.usesCount}</td>
                          <td className="apg-num">{s.loadRatePct}%</td>
                          <td className="apg-num">{s.followRatePct}%</td>
                          <td>{capability(s.equipped)}</td>
                          <td>{capability(s.available)}</td>
                          <td>{capability(s.evaluated)}</td>
                          <td>{s.tokenOverhead ?? 'Unknown'}</td>
                          <td>{s.permissionDiff ?? 'Unknown'}</td>
                        </tr>
                      ))}
                    </Table>
                  </Scroll>
                ),
              },
            ]}
          />
        </div>
      </div>
    )
  }

  /* ---------------- Connectors ---------------- */
  if (tab === 'connectors') {
    const unhealthy = 0
    const toolViews: { name: string; mode: ToolMode }[] = [
      { name: `All ${toolCatalog.length} Tools`, mode: 'all' },
      { name: 'By Server', mode: 'grouped' },
      { name: 'Gated & Write Tools', mode: 'gated' },
    ]

    return (
      <div className="apg-tab-layout" key="connectors">
        <KpiStrip
          size={4}
          onOpenModal={onOpenModal}
          kpis={[
            { label: 'Platform Connectors', value: connectors.length, sub: 'scoped', modal: 'tools' },
            { label: 'MCP Servers', value: mcpServers.length, sub: mcpServers.map((m) => m.name).join(' · '), modal: 'tools' },
            { label: 'MCP Tools', value: toolCatalog.length, sub: 'schema pinned', modal: 'tools' },
            { label: 'Unhealthy', value: unhealthy, sub: 'sample status', modal: 'tools' },
          ]}
        />
        <div className="apg-top-band">
          <ConsoleCard
            id="connectors.platform"
            title="Platform Connectors"
            meta={`${connectors.length}`}
            className="apg-span-12"
            onOpen={open('tools')}
            views={[
              {
                name: 'Grid',
                body: (
                  <div className="apg-connector-grid">
                    {connectors.map((cn) => (
                      <div key={cn.id} className="apg-connector" title={cn.detail}>
                        <BrandIcon slug={cn.brand} size={18} />
                        <div className="apg-grow">
                          <div className="apg-cut">
                            <strong>{cn.name}</strong> <span className="apg-muted">{cn.category}</span>
                          </div>
                          <div className="apg-muted apg-cut">{cn.scope}</div>
                        </div>
                        <Dot tone="ok" />
                      </div>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        </div>
        <div className="apg-bottom-band">
          <ConsoleCard
            id="connectors.tools"
            title="MCP Tools"
            meta={`${toolCatalog.length} tools`}
            elastic
            className="apg-span-12"
            onOpen={open('tools')}
            views={toolViews.map((v) => ({ name: v.name, body: <ToolsView key={v.mode} profile={profile} mode={v.mode} /> }))}
          />
        </div>
      </div>
    )
  }

  /* ---------------- Customize (Identity, Avatar, Runtime & Guardrails) ---------------- */
  const hosts = runtime.computeNodes.slice(0, 3)

  const launchUnifiedAgentsStudio = () => {
    const { doc: withRoute, page } = ensureRoutePageDoc(doc, '/agents', 'Agents')
    if (withRoute !== doc) setDoc((prev) => ensureRoutePageDoc(prev, '/agents', 'Agents').doc, { history: false })
    openStudio(page.id)
  }

  return (
    <div className="apg-tab-layout apg-overview-scroll" key="customize">
      <article className="apg-panel is-static" data-testid="unified-studio-trigger-card">
        <header className="apg-panel-head">
          <div className="apg-panel-titles">
            <h2 className="apg-panel-title">Unified Site-Wide Studio</h2>
            <span className="apg-panel-meta">pack widgets · presets · floating dock</span>
          </div>
          <div className="apg-panel-tools">
            {onOpenSheet && (
              <button type="button" className="apg-filter" onClick={onOpenSheet}>
                Agent Sheet
              </button>
            )}
            <button
              type="button"
              className="hub-btn-primary"
              data-testid="open-unified-agents-studio"
              onClick={launchUnifiedAgentsStudio}
            >
              <Sparkles size={13} aria-hidden="true" />
              <span>Customize in Studio</span>
            </button>
          </div>
        </header>
        <div className="apg-studio-body">
          <p className="apg-muted">
            Customize <strong>/agents</strong> directly inside the unified Central Hub Studio Mode with all discovered
            integration pack widgets, 1-click presets, Click-to-Pick, and Draw-on-Screen annotations.
          </p>
          <div className="grid gap-2 sm:grid-cols-2" key={profile.id} data-testid="agent-identity-inline-prefs">
            <label className="flex flex-col gap-1 text-xs">
              <span className="apg-muted">Display Name</span>
              <input
                type="text"
                className="hub-studio-input"
                defaultValue={agentPrefs.displayName ?? profile.name}
                onBlur={(e) => saveAgentPrefs(profile.id, { displayName: e.target.value.trim() || undefined })}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="apg-muted">Tagline</span>
              <input
                type="text"
                className="hub-studio-input"
                defaultValue={agentPrefs.tagline ?? ''}
                placeholder="Short role summary…"
                onBlur={(e) => saveAgentPrefs(profile.id, { tagline: e.target.value.trim() || undefined })}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs sm:col-span-2">
              <span className="apg-muted">Bio</span>
              <textarea
                rows={2}
                className="hub-studio-input"
                defaultValue={agentPrefs.bio ?? ''}
                placeholder="Agent bio saved in this browser…"
                onBlur={(e) => saveAgentPrefs(profile.id, { bio: e.target.value.trim() || undefined })}
              />
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="apg-muted">Cover Accent</span>
              <select
                className="hub-studio-select"
                value={agentPrefs.coverAccent ?? 'emerald'}
                onChange={(e) => saveAgentPrefs(profile.id, { coverAccent: e.target.value as (typeof COVER_ACCENTS)[number] })}
              >
                {COVER_ACCENTS.map((accent) => (
                  <option key={accent} value={accent}>
                    {accent}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs">
              <span className="apg-muted">Default Effort</span>
              <select
                className="hub-studio-select"
                value={agentPrefs.defaultEffort ?? 'medium'}
                onChange={(e) => saveAgentPrefs(profile.id, { defaultEffort: e.target.value as (typeof EFFORTS)[number] })}
              >
                {EFFORTS.map((effort) => (
                  <option key={effort} value={effort}>
                    {effort}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="apg-swatch-row">
            {profile.context.instructionFiles.slice(0, 3).map((file) => (
              <button
                key={file.id}
                type="button"
                className="apg-filter"
                onClick={() => onOpenInstruction(file.id)}
              >
                {file.name}
              </button>
            ))}
          </div>
        </div>
      </article>
      <div className="apg-top-band">
        <ConsoleCard
          id="customize.runtime"
          title="Runtime & Hosts"
          meta={runtime.harness}
          className="apg-span-6"
          onOpen={open('runtime')}
          views={[
            {
              name: 'Hosts & Limits',
              body: (
                <>
                  {hosts.map((h) => (
                    <div key={h.name} className="apg-list-row">
                      <Brand slug={h.brand}>{h.name}</Brand>
                      <span className="apg-muted apg-cut apg-grow">{h.role}</span>
                      <State tone={h.state === 'online' ? 'ok' : 'off'}>{h.state}</State>
                    </div>
                  ))}
                  <div className="apg-card-foot">
                    {runtime.envelope.cpu} · {runtime.envelope.ram} · {runtime.envelope.disk} · {runtime.envelope.timeout}
                  </div>
                </>
              ),
            },
            {
              name: 'Sandbox Details',
              body: (
                <>
                  <KV k="Isolation">{runtime.isolation}</KV>
                  <KV k="Interactive">{runtime.interactiveMode}</KV>
                  <KV k="Harnesses">{runtime.harnessOptions.join(', ')}</KV>
                </>
              ),
            },
          ]}
        />
        <ConsoleCard
          id="customize.policies"
          title="Policies & Identity"
          meta={`${shownRules.length} of ${guardrails.length} rules`}
          className="apg-span-6"
          onOpen={open('policies')}
          views={[
            {
              name: 'Rules & Bounds',
              body: (
                <>
                  {shownRules.map((g) => (
                    <div key={g.id} className="apg-list-row">
                      <span className="apg-cut">{ruleLabel(g.label)}</span>
                      <span className="apg-muted apg-cut apg-grow">{g.scope}</span>
                      <Verdict value={g.verdict} />
                    </div>
                  ))}
                  <div className="apg-card-foot">
                    Turns {loopBounds.maxTurns} · Retries {loopBounds.retryCap} · Stop {loopBounds.toolLoopHardStop} · Spend cap{' '}
                    {model.quota.spendCap}
                  </div>
                </>
              ),
            },
            {
              name: 'Zero-Trust Boundary',
              body: (
                <>
                  <KV k="OIDC principal">
                    <span className="apg-mono">{policies.oidcPrincipal}</span> ({policies.oidcRealm})
                  </KV>
                  <KV k="Egress firewall">
                    {policies.egressPolicy.firewall} · {policies.egressPolicy.allowedPorts}
                  </KV>
                  <KV k="Egress proxy">
                    {policies.egressPolicy.proxy} · {policies.egressPolicy.dnsMode}
                  </KV>
                </>
              ),
            },
          ]}
        />
      </div>
    </div>
  )
}
