'use client'

import Link from 'next/link'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  FileText,
  GitBranch,
  MessageSquare,
  Pause,
  Play,
  ShieldCheck,
  Pencil,
  Terminal,
  X,
} from 'lucide-react'
import type { AgentCharacter } from '@/lib/agent-character'
import type { Section } from '@/lib/sheet'
import { roleOf } from '../RolePictogram'
import { AgentAvatar, useAgentPrefs } from './AgentAvatar'
import { BrandIcon } from '../BrandIcon'
import {
  buildAgentProfileData,
  hasLiveTelemetry,
  type ProfileTab,
} from './AgentProfileData'
import { AgentBentoTabs, SkillIcon, type BentoModalId, type MemoryDecision, type StopState } from './AgentBentoTabs'
import { AgentChatTab } from './AgentChatTab'
import { AgentScreenTab } from './AgentScreenTab'
import { AgentExperienceTab } from './AgentExperienceTab'
import { AgentAccessTab } from './AgentAccessTab'
import { DataModeToggle, useLiveTelemetry } from './useLiveTelemetry'
import '../../styles/agent-profiles-gallery.css'

const PRIMARY_TABS: { id: ProfileTab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'chat', label: 'Chat' },
  { id: 'screen', label: 'Screen' },
  { id: 'experience', label: 'Experience' },
  { id: 'work', label: 'Work' },
  { id: 'routines', label: 'Routines' },
  { id: 'model', label: 'Model' },
  { id: 'context', label: 'Context' },
  { id: 'memory', label: 'Memory' },
  { id: 'skills', label: 'Skills' },
  { id: 'connectors', label: 'Connectors' },
  { id: 'access', label: 'Access' },
]

const TABS_KEY = 'hub.agentProfile.tabs.v2'
const DEFAULT_TABS = PRIMARY_TABS.map(t => t.id).filter(id => !['routines', 'context', 'connectors'].includes(id))

type ModalModuleId = BentoModalId

function isProfileTab(v: string | null): v is ProfileTab {
  return PRIMARY_TABS.some((t) => t.id === v)
}

function verdictBadgeClass(verdict: 'ALLOW' | 'DENY' | 'GATE' | 'PASS' | 'FAIL' | 'UNMEASURED'): string {
  if (verdict === 'ALLOW' || verdict === 'PASS') return 'apg-badge apg-badge-green'
  if (verdict === 'DENY' || verdict === 'FAIL') return 'apg-badge apg-badge-red'
  if (verdict === 'UNMEASURED') return 'apg-badge'
  return 'apg-badge apg-badge-amber'
}

export interface AgentProfileGalleryProps {
  c: AgentCharacter
  sections?: Section[]
  raw?: ReactNode
  footnote?: ReactNode
}

export function AgentProfileView({ c, sections = [], raw, footnote }: AgentProfileGalleryProps) {
  const { mode, setMode, telemetry } = useLiveTelemetry()
  const sampleMode = mode === 'mock'
  const [tab, setTab] = useState<ProfileTab>('overview')
  const [visible, setVisible] = useState(DEFAULT_TABS)
  const tabList = useRef<HTMLDivElement>(null)
  const settings = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const list = tabList.current
    const active = list?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!list || !active) return
    const viewport = list.getBoundingClientRect()
    const item = active.getBoundingClientRect()
    if (item.left < viewport.left) list.scrollLeft += item.left - viewport.left
    else if (item.right > viewport.right) list.scrollLeft += item.right - viewport.right
  }, [tab, visible])
  const [usageWindow, setUsageWindow] = useState<'24h' | '7d'>('24h')
  const [activeModal, setActiveModal] = useState<ModalModuleId | null>(null)

  const profile = useMemo(() => buildAgentProfileData(c, sections, sampleMode), [c, sections, sampleMode])
  const [activeLaneId, setActiveLaneId] = useState(profile.lanes[0]?.id ?? '')
  const [stopState, setStopState] = useState<StopState>(profile.status === 'paused' ? 'paused' : 'running')
  const [stopMutating, setStopMutating] = useState(false)
  const firstLane = profile.lanes[0]?.id ?? ''
  useEffect(() => {
    setActiveLaneId(firstLane)
    setStopState(profile.status === 'paused' ? 'paused' : 'running')
  }, [profile.id, profile.status, firstLane])

  const paused = stopState !== 'running'
  const rexWindowCount = !sampleMode && telemetry?.rex.status === 'measured' ? telemetry.rex.windowCount : null
  const laneCount = sampleMode
    ? profile.lanes.filter(lane => lane.status !== 'idle').length
    : (rexWindowCount ?? 0)
  const laneBadgeText = paused
    ? `${stopState} · ${laneCount} ${laneCount === 1 ? 'lane' : 'lanes'}`
    : sampleMode
      ? `${laneCount ? 'Working' : 'Idle'} · ${laneCount} ${laneCount === 1 ? 'lane' : 'lanes'}`
      : rexWindowCount !== null
        ? `${rexWindowCount ? 'Active' : 'Idle'} · ${rexWindowCount} ${rexWindowCount === 1 ? 'window' : 'windows'}`
        : 'Idle · no live lanes'
  const { identity } = profile
  const prefs = useAgentPrefs(profile.id)
  const effectiveName = prefs.displayName?.trim() || profile.name
  const tagline = prefs.tagline?.trim() || profile.headline
  const bio = prefs.bio?.trim() || profile.context.prompts.summary
  const [instructionId, setInstructionId] = useState('soul')
  const instruction =
    profile.context.instructionFiles.find((f) => f.id === instructionId) ?? profile.context.instructionFiles[0]

  // Memory review decisions are kept in this browser; nothing is written to a memory store.
  const reviewKey = `hub.agentMemoryReviews.v1.${profile.id}`
  const [decisions, setDecisions] = useState<Record<string, MemoryDecision>>({})
  useEffect(() => {
    try {
      setDecisions(JSON.parse(window.localStorage.getItem(reviewKey) ?? '{}') ?? {})
    } catch {
      setDecisions({})
    }
  }, [reviewKey])

  function decide(id: string, decision: MemoryDecision | null) {
    const next = { ...decisions }
    if (decision) next[id] = decision
    else delete next[id]
    setDecisions(next)
    try {
      window.localStorage.setItem(reviewKey, JSON.stringify(next))
    } catch {
      // Storage can be blocked; the decision still shows for this visit.
    }
  }

  function openInstruction(id: string) {
    setInstructionId(id)
    setActiveModal('prompts')
  }

  const [triggerStates, setTriggerStates] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {}
    for (const t of profile.work.triggers) initial[t.id] = t.enabled
    return initial
  })

  // Hydrate ?tab= on mount
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const urlTab = params.get('tab')
    let ids = DEFAULT_TABS
    try {
      const saved = JSON.parse(window.localStorage.getItem(TABS_KEY) ?? 'null')
      if (Array.isArray(saved) && saved.length && saved.every(isProfileTab)) ids = [...new Set<ProfileTab>(saved)]
    } catch {
      // Use defaults when storage is unavailable.
    }
    setVisible(ids)
    setTab(isProfileTab(urlTab) ? urlTab : ids.includes('overview') ? 'overview' : ids[0])
  }, [])

  // Close center modal on Escape
  useEffect(() => {
    if (!activeModal) return
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setActiveModal(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeModal])

  function selectTab(nextTab: ProfileTab) {
    setTab(nextTab)
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    url.searchParams.delete('style')
    url.searchParams.delete('sub')
    if (nextTab === 'overview' && visible.includes('overview')) {
      url.searchParams.delete('tab')
    } else {
      url.searchParams.set('tab', nextTab)
    }
    window.history.replaceState(null, '', url.toString())
  }

  function saveTabs(ids: ProfileTab[]) {
    setVisible(ids)
    if (!ids.includes(tab)) selectTab(ids[0])
    try {
      window.localStorage.setItem(TABS_KEY, JSON.stringify(ids))
    } catch {
      // Keep changes for this visit.
    }
  }

  function moveTab(index: number, delta: number) {
    const next = [...visible]
    next.splice(index + delta, 0, ...next.splice(index, 1))
    saveTabs(next)
  }

  const orderedTabs = [...visible, ...PRIMARY_TABS.map(t => t.id).filter(id => !visible.includes(id))]
  const tabLabel = (id: ProfileTab) => PRIMARY_TABS.find(t => t.id === id)!.label

  function toggleTrigger(id: string) {
    setTriggerStates((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const currentUsage = usageWindow === '24h' ? profile.model.usage.window24h : profile.model.usage.window7d
  const pendingWritesCount = profile.harness.gatedWrites.filter((w) => w.status === 'pending' && !decisions[w.id]).length
  const avgFollowRate = Math.round(
    profile.harness.skills.reduce((acc, s) => acc + s.followRatePct, 0) / Math.max(1, profile.harness.skills.length),
  )

  const modalMeta: Record<
    ModalModuleId,
    { title: string; category: string; brand: string; href: string; hrefLabel: string }
  > = {
    active: {
      title: sampleMode ? `${profile.work.active.code} · ${profile.work.active.title}` : 'Active Slice · idle',
      category: 'Work · Active Slice',
      brand: 'github',
      href: profile.work.active.chatHref,
      hrefLabel: 'Open Live Thread',
    },
    queue: {
      title: 'Assigned Work Queue',
      category: 'Work · Queue',
      brand: 'github',
      href: '/loops',
      hrefLabel: 'Open Loop Board',
    },
    triggers: {
      title: 'Triggers & Loop Graphs',
      category: 'Routines',
      brand: 'argocd',
      href: '/loops',
      hrefLabel: 'Open /loops',
    },
    runs: {
      title: 'Verified Loop Runs',
      category: 'Work · Runs',
      brand: 'github',
      href: '/runs',
      hrefLabel: 'Open /runs',
    },
    routing: {
      title: 'Model Routing & Failover',
      category: 'Model · Routing',
      brand: 'claude',
      href: '/connect',
      hrefLabel: 'Open Model Providers',
    },
    providers: {
      title: 'Connected Inference Providers',
      category: 'Model · Providers',
      brand: 'gemini',
      href: '/connect',
      hrefLabel: 'Manage Providers',
    },
    usage: {
      title: 'Token Usage & Throughput',
      category: 'Model · Usage',
      brand: 'claude',
      href: '/runs',
      hrefLabel: 'Inspect Run Telemetry',
    },
    quota: {
      title: 'Live Quota Pools (codexbar)',
      category: 'Model · Quota',
      brand: 'openrouter',
      href: '/connect',
      hrefLabel: 'Quota & Routing',
    },
    prompts: {
      title: 'Instructions',
      category: 'Context · Instructions',
      brand: 'obsidian',
      href: '/facts',
      hrefLabel: 'Inspect Policy Graph',
    },
    retrieval: {
      title: 'Context Retrieval Sources',
      category: 'Context · Retrieval',
      brand: 'obsidian',
      href: '/facts',
      hrefLabel: 'Open /facts',
    },
    compaction: {
      title: 'Working Window & Compaction',
      category: 'Context · Compaction',
      brand: 'vllm',
      href: '/facts',
      hrefLabel: 'Context Controls',
    },
    cache: {
      title: 'Prompt Prefix Cache',
      category: 'Context · Cache',
      brand: 'claude',
      href: '/runs',
      hrefLabel: 'Inspect Cache Telemetry',
    },
    tools: {
      title: 'MCP Servers, Connectors & Channels',
      category: 'Connectors',
      brand: 'github',
      href: '/connect/extensions',
      hrefLabel: 'Manage Extensions',
    },
    memory: {
      title: 'Memory Providers & Learned Experiences',
      category: 'Memory',
      brand: 'obsidian',
      href: '/knowledge/memories',
      hrefLabel: 'Open /knowledge/memories',
    },
    skills: {
      title: 'Pinned Skills & Adherence',
      category: 'Skills',
      brand: 'github',
      href: '/connect/extensions',
      hrefLabel: 'Manage Skills',
    },
    runtime: {
      title: 'Harness Runtime & Compute Envelope',
      category: 'Harness · Runtime',
      brand: 'kubernetes',
      href: '/systems',
      hrefLabel: 'Open /systems',
    },
    policies: {
      title: 'Identity, Secrets & Authority Matrix',
      category: 'Harness · Policies',
      brand: 'keycloak',
      href: '/connect/identity',
      hrefLabel: 'Open /connect/identity',
    },
    team: {
      title: 'Collaborating Agent Team',
      category: 'Overview · Team',
      brand: 'tailscale',
      href: '/agents',
      hrefLabel: 'All Agents',
    },
    sheet: {
      title: `${profile.name} · Raw Agent Sheet`,
      category: 'Canonical Specification',
      brand: 'obsidian',
      href: '/dictionary',
      hrefLabel: 'Open Definitions',
    },
  }

  return (
    <div className="apg-root">
      {/* ==================== COMPACT STATIC TOP (~182px) ==================== */}
      <div className="apg-static-top">
        <section className="apg-hero-card" aria-label={`${effectiveName} profile summary`}>
          <div className="apg-cover" data-accent={prefs.coverAccent ?? 'emerald'}>
            <div className="apg-cover-grid" aria-hidden="true" />
            <div className="apg-cover-horizon" aria-hidden="true" />
            <div className="apg-cover-toprow">
              <Link href="/agents" className="apg-cover-back">
                <ArrowLeft size={12} aria-hidden="true" />
                <span>All Agents</span>
              </Link>
              <div className="apg-cover-right">
                <DataModeToggle mode={mode} onChange={setMode} compact />
              </div>
            </div>
          </div>

          <div className="apg-hero-body">
            <div className="apg-hero-head">
              <div className="apg-hero-identity">
                <div className="apg-avatar-wrap">
                  <div className="apg-avatar-btn" aria-label={`${effectiveName} avatar`}>
                    <AgentAvatar
                      agentId={profile.id}
                      name={effectiveName}
                      defaultRole={roleOf(profile.id, profile.name)}
                      size={78}
                      choiceOverride={prefs.avatar}
                    />
                  </div>
                  <span className="apg-avatar-status" data-paused={paused} aria-hidden="true" />
                </div>

                <div className="apg-name-block">
                  <div className="apg-name-row">
                    <h1 className="apg-name">{effectiveName}</h1>
                    <span className="apg-handle">{profile.handle}</span>
                  </div>
                  <p className="apg-hero-subline">{tagline}</p>
                  <div className="apg-identity-meta" data-stop={stopState}>
                    <span>{identity.originLens}</span>
                    <span>{identity.managementMode}</span>
                    <span>{identity.stateMode}</span>
                    <span>Sponsor · {identity.sponsor.name}</span>
                    <button type="button" onClick={() => selectTab('screen')}>
                      {laneBadgeText}
                    </button>
                  </div>
                </div>
              </div>

              <div className="apg-hero-right">
                <div className="apg-hero-actions">
                  <button type="button" onClick={() => selectTab('chat')} className="apg-btn apg-btn-primary">
                    <MessageSquare size={13} aria-hidden="true" />
                    <span>Chat</span>
                  </button>
                  <button type="button" onClick={() => selectTab('screen')} className="apg-btn">
                    <Terminal size={13} aria-hidden="true" />
                    <span>Screen</span>
                  </button>
                  <button
                    type="button"
                    className="apg-btn"
                    title="Send emergency-stop state to loop-engine"
                    disabled={stopMutating}
                    onClick={() => {
                      if (stopState !== 'running' && stopState !== 'paused') {
                        selectTab('access')
                        return
                      }
                      const next: StopState = paused ? 'running' : 'paused'
                      setStopMutating(true)
                      void fetch(`/api/v1/agents/${encodeURIComponent(profile.id)}/emergency-stop`, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' },
                        body: JSON.stringify({ state: next }),
                      })
                        .then((res) => {
                          if (res.ok) setStopState(next)
                          else selectTab('access')
                        })
                        .catch(() => {
                          selectTab('access')
                        })
                        .finally(() => {
                          setStopMutating(false)
                        })
                    }}
                    aria-pressed={paused}
                  >
                    {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
                    <span>{stopState === 'paused' ? 'Resume' : paused ? 'Access' : 'Pause'}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Single clean tab bar (Zero Sub-Nav Bars) */}
        <nav className="apg-nav-bar" aria-label="Agent profile sections">
          <div className="apg-tabs" role="tablist" ref={tabList}>
            {orderedTabs.filter(id => visible.includes(id) || id === tab).map((id) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                className="apg-tab"
                onClick={() => selectTab(id)}
              >
                {tabLabel(id)}
              </button>
            ))}
          </div>

          <div className="apg-nav-utils">
            {(raw || footnote) && (
              <button
                type="button"
                className="apg-util-btn"
                onClick={() => setActiveModal('sheet')}
                title="Inspect raw agent sheet and authority ceiling footnote"
              >
                <FileText size={13} aria-hidden="true" />
                <span>Sheet</span>
              </button>
            )}
            <button type="button" className="apg-util-btn" popoverTarget="apg-tab-settings"
              onClick={e => {
                const rect = e.currentTarget.getBoundingClientRect()
                const panel = settings.current
                if (!panel) return
                panel.style.top = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 460)) + 'px'
                panel.style.right = Math.max(8, window.innerWidth - rect.right) + 'px'
              }}>Tabs</button>
            <div ref={settings} id="apg-tab-settings" popover="auto" className="apg-tab-settings">
              <div><strong>Visible tabs</strong>
                <button type="button" className="apg-util-btn" onClick={() => saveTabs(DEFAULT_TABS)}>Reset</button>
              </div>
              {orderedTabs.map((id, i) => {
                const shown = visible.includes(id)
                return (
                  <div key={id}>
                    <label>
                      <input type="checkbox" checked={shown} disabled={shown && visible.length === 1}
                        onChange={() => saveTabs(shown ? visible.filter(t => t !== id) : [...visible, id])} />
                      {tabLabel(id)}
                    </label>
                    {shown && <>
                      <button type="button" className="apg-icon-btn" disabled={!i} aria-label={`Move ${tabLabel(id)} left`}
                        onClick={() => moveTab(i, -1)}><ArrowLeft size={14} /></button>
                      <button type="button" className="apg-icon-btn" disabled={i === visible.length - 1} aria-label={`Move ${tabLabel(id)} right`}
                        onClick={() => moveTab(i, 1)}><ArrowRight size={14} /></button>
                    </>}
                  </div>
                )
              })}
            </div>
          </div>
        </nav>
      </div>

      {/* ==================== 1-SCREEN VISUAL BENTO STAGE ==================== */}
      <div className="apg-stage">
        {tab === 'chat' ? (
          <AgentChatTab profile={profile} activeLaneId={activeLaneId} onSelectLane={setActiveLaneId} />
        ) : tab === 'screen' ? (
          <AgentScreenTab profile={profile} activeLaneId={activeLaneId} onSelectLane={setActiveLaneId} />
        ) : tab === 'experience' ? (
          <AgentExperienceTab profile={profile} onSelectTab={selectTab} />
        ) : tab === 'access' ? (
          <AgentAccessTab profile={profile} stopState={stopState} onChangeStopState={setStopState} />
        ) : (
          <AgentBentoTabs
            tab={tab}
            profile={profile}
            stopState={stopState}
            triggerStates={triggerStates}
            pendingWritesCount={pendingWritesCount}
            avgFollowRate={avgFollowRate}
            onOpenModal={setActiveModal}
            bio={bio}
            instructionId={instruction.id}
            onSelectInstruction={setInstructionId}
            onOpenInstruction={openInstruction}
            onToggleTrigger={toggleTrigger}
            decisions={decisions}
            onDecide={decide}
            onSelectTab={selectTab}
            dataMode={mode}
            liveTelemetry={telemetry}
          />
        )}
      </div>

      {/* ==================== CENTERED MODAL WINDOW ==================== */}
      {activeModal && (
        <div
          className="apg-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={modalMeta[activeModal].title}
          onClick={(e) => {
            if (e.target === e.currentTarget) setActiveModal(null)
          }}
        >
          <div className="apg-modal">
            <div className="apg-modal-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                <span className="apg-brand-box">
                  <BrandIcon slug={modalMeta[activeModal].brand} size={20} />
                </span>
                <div style={{ minWidth: 0 }}>
                  <div className="apg-provider-slot">{modalMeta[activeModal].category}</div>
                  <h2 className="apg-card-title" style={{ fontSize: 16 }}>
                    {modalMeta[activeModal].title}
                  </h2>
                </div>
              </div>
              <button
                type="button"
                className="apg-btn apg-btn-sm"
                onClick={() => setActiveModal(null)}
                aria-label="Close modal"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            <div className="apg-modal-body">
              {/* ACTIVE WORK MODAL */}
              {activeModal === 'active' && !sampleMode && (
                <p className="apg-modal-desc">
                  No active live work slice recorded for {profile.handle} yet. Switch to Dev Mock to preview sample slices.
                </p>
              )}
              {activeModal === 'active' && sampleMode && (
                <>
                  <p className="apg-modal-desc">{profile.work.active.summary}</p>
                  <div className="apg-chip-wrap">
                    <span className="apg-badge apg-badge-cyan">Running · {profile.work.active.progressPct}%</span>
                    <span className="apg-badge apg-mono">
                      <GitBranch size={11} aria-hidden="true" /> {profile.work.active.branch}
                    </span>
                    <span className="apg-badge apg-mono">{profile.work.active.worktree}</span>
                    <span className="apg-badge">{profile.work.active.elapsed} elapsed</span>
                  </div>
                  <div className="apg-meter" style={{ height: 9 }}>
                    <div className="apg-meter-fill" style={{ width: `${profile.work.active.progressPct}%` }} />
                  </div>
                  <div>
                    <div className="apg-modal-section-title">Execution Checklist</div>
                    <div className="apg-list-compact">
                      {profile.work.active.steps.map((st) => (
                        <div key={st.id} className="apg-modal-row">
                          <div className="apg-step" data-done={st.done} data-active={st.active}>
                            <span className="apg-step-dot">
                              {st.done && <Check size={10} aria-hidden="true" />}
                            </span>
                            <span style={{ whiteSpace: 'normal' }}>{st.label}</span>
                          </div>
                          <span className={`apg-badge ${st.done ? 'apg-badge-green' : st.active ? 'apg-badge-cyan' : ''}`}>
                            {st.done ? 'done' : st.active ? 'active' : 'queued'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* QUEUE MODAL */}
              {activeModal === 'queue' && !sampleMode && (
                <p className="apg-modal-desc">
                  No live queued tasks recorded for {profile.handle} yet. Switch to Dev Mock to preview sample queue items.
                </p>
              )}
              {activeModal === 'queue' && sampleMode && (
                <>
                  <p className="apg-modal-muted" style={{ margin: 0 }}>
                    Assigned backlog grounded in <span className="apg-mono">ontology.json</span> dependency edges.
                  </p>
                  <div className="apg-list-compact">
                    {profile.work.queue.map((item) => (
                      <div key={item.id} className="apg-modal-row">
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div className="apg-row-title" style={{ whiteSpace: 'normal' }}>
                            <span className="apg-mono" style={{ color: 'var(--apg-green-ink)', marginRight: 8 }}>
                              {item.code}
                            </span>
                            {item.title}
                          </div>
                          <div className="apg-chip-wrap" style={{ marginTop: 6 }}>
                            <span className="apg-badge">{item.priority}</span>
                            <span className="apg-badge">{item.repo}</span>
                            <span className="apg-badge apg-mono">{item.ontologyRef}</span>
                            {item.blockedBy.length > 0 ? (
                              item.blockedBy.map((dep) => (
                                <span key={dep} className="apg-badge apg-badge-amber apg-mono">
                                  blocked_by: {dep}
                                </span>
                              ))
                            ) : (
                              <span className="apg-badge apg-badge-green">ready</span>
                            )}
                          </div>
                        </div>
                        <span className="apg-badge apg-mono">{item.estimate}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* TRIGGERS & LOOPS MODAL */}
              {activeModal === 'triggers' && (
                <>
                  <div>
                    <div className="apg-modal-section-title">Auto-Dispatch Triggers (Live Toggles)</div>
                    <div className="apg-list-compact">
                      {profile.work.triggers.map((trg) => {
                        const isOn = triggerStates[trg.id] ?? trg.enabled
                        return (
                          <div key={trg.id} className="apg-modal-row">
                            <div className="apg-row-left">
                              <span className="apg-brand-box apg-brand-box-sm">
                                <BrandIcon slug={trg.brand} size={15} />
                              </span>
                              <div>
                                <div className="apg-row-title">{trg.name}</div>
                                <div className="apg-modal-muted">{trg.condition}</div>
                                <div className="apg-chip-wrap" style={{ marginTop: 5 }}>
                                  <span className="apg-badge apg-mono">{trg.schedule}</span>
                                  <span className="apg-badge">{trg.kind}</span>
                                  <span className="apg-modal-muted">Last fired: {trg.lastFired}</span>
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              className="apg-sample-toggle"
                              onClick={() => toggleTrigger(trg.id)}
                              aria-pressed={isOn}
                            >
                              <span>{isOn ? 'Enabled' : 'Paused'}</span>
                              <span className="apg-switch" data-on={isOn}>
                                <span className="apg-switch-thumb" />
                              </span>
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  </div>

                  <div>
                    <div className="apg-modal-section-title">Deterministic Loop Graphs</div>
                    <div className="apg-modal-grid-2">
                      {profile.work.loops.map((lp) => (
                        <div key={lp.id} className="apg-modal-row" style={{ flexDirection: 'column', gap: 6 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%' }}>
                            <span className="apg-row-title apg-mono">{lp.name}</span>
                            <span className={`apg-badge ${lp.lastStatus === 'PASS' ? 'apg-badge-green' : ''}`}>
                              {lp.lastStatus}
                            </span>
                          </div>
                          <p className="apg-modal-muted" style={{ margin: 0 }}>{lp.description}</p>
                          <div className="apg-chip-wrap">
                            <span className="apg-badge">{lp.nodes} nodes</span>
                            <span className="apg-badge">{lp.maxTurns} turns</span>
                            <span className="apg-badge">{lp.retryCap} retries</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* RUNS MODAL */}
              {activeModal === 'runs' && !sampleMode && (
                <p className="apg-modal-desc">
                  No live runs recorded for {profile.handle} yet. Switch to Dev Mock to preview sample runs.
                </p>
              )}
              {activeModal === 'runs' && sampleMode && (
                <div className="apg-list-compact">
                  {profile.work.runs.map((run) => (
                    <div key={run.id} className="apg-modal-row">
                      <div className="apg-row-left">
                        <span className="apg-brand-box apg-brand-box-sm">
                          <BrandIcon slug={run.brand} size={15} />
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div className="apg-row-title" style={{ whiteSpace: 'normal' }}>{run.title}</div>
                          <div className="apg-chip-wrap" style={{ marginTop: 6 }}>
                            <span className={verdictBadgeClass(run.verdict)}>{run.verdict}</span>
                            <span className="apg-badge apg-mono">{run.runKey}</span>
                            <span className="apg-modal-muted">
                              {run.repo} · {run.duration} · {run.when}
                            </span>
                          </div>
                        </div>
                      </div>
                      <Link href={run.href} className="apg-btn apg-btn-sm">
                        Receipt
                      </Link>
                    </div>
                  ))}
                </div>
              )}

              {/* ROUTING MODAL */}
              {activeModal === 'routing' && (
                <>
                  <div>
                    <div className="apg-modal-section-title">Primary Model</div>
                    <div className="apg-modal-row">
                      <div className="apg-row-left">
                        <span className="apg-brand-box">
                          <BrandIcon slug={profile.model.routing.primary.brand} size={20} />
                        </span>
                        <div>
                          <div className="apg-row-title">{profile.model.routing.primary.name}</div>
                          <div className="apg-modal-muted apg-mono">{profile.model.routing.primary.modelId}</div>
                        </div>
                      </div>
                      <div className="apg-chip-wrap">
                        <span className="apg-badge apg-badge-cyan">Effort: {profile.model.routing.primary.effort}</span>
                        <span className="apg-badge apg-badge-green">Cache Warm</span>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="apg-modal-section-title">Ordered Cross-Family Fallbacks</div>
                    <div className="apg-list-compact">
                      {profile.model.routing.fallbacks.map((fb) => (
                        <div key={fb.order} className="apg-modal-row">
                          <div className="apg-row-left">
                            <span className="apg-brand-box apg-brand-box-sm">
                              <BrandIcon slug={fb.brand} size={16} />
                            </span>
                            <div>
                              <div className="apg-row-title">{fb.name}</div>
                              <div className="apg-modal-muted">{fb.role} · <span className="apg-mono">{fb.modelId}</span></div>
                            </div>
                          </div>
                          <span className="apg-badge">Fallback #{fb.order}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="apg-modal-section-title">Auxiliary Local Model</div>
                    <div className="apg-modal-row">
                      <div className="apg-row-left">
                        <span className="apg-brand-box apg-brand-box-sm">
                          <BrandIcon slug={profile.model.routing.auxiliary.brand} size={16} />
                        </span>
                        <div>
                          <div className="apg-row-title">{profile.model.routing.auxiliary.name}</div>
                          <div className="apg-modal-muted">{profile.model.routing.auxiliary.purpose}</div>
                          <div className="apg-modal-muted apg-mono">{profile.model.routing.auxiliary.modelId}</div>
                        </div>
                      </div>
                      <span className="apg-badge apg-badge-green">$0.00 Local</span>
                    </div>
                  </div>
                </>
              )}

              {/* PROVIDERS MODAL */}
              {activeModal === 'providers' && (
                <div className="apg-list-compact">
                  {profile.model.providers.map((prov) => (
                    <div key={prov.id} className="apg-modal-row">
                      <div className="apg-row-left">
                        <span className="apg-brand-box">
                          <BrandIcon slug={prov.brand} size={18} />
                        </span>
                        <div>
                          <div className="apg-row-title">{prov.name}</div>
                          <div className="apg-modal-muted apg-mono">{prov.endpoint}</div>
                          <div className="apg-modal-muted">{prov.authMode}</div>
                        </div>
                      </div>
                      <div className="apg-chip-wrap">
                        <span className="apg-badge apg-mono">{prov.latencyMs} ms</span>
                        <span className={`apg-badge ${prov.health === 'healthy' ? 'apg-badge-green' : 'apg-badge-amber'}`}>
                          {prov.health}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* USAGE MODAL */}
              {activeModal === 'usage' && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="apg-modal-muted">
                      Throughput efficiency: <strong style={{ color: 'var(--apg-text)' }}>{profile.model.usage.tokensPerVerifiedPr}</strong>
                    </span>
                    <div className="apg-seg-toggle">
                      <button
                        type="button"
                        className="apg-seg-btn"
                        aria-pressed={usageWindow === '24h'}
                        onClick={() => setUsageWindow('24h')}
                      >
                        24h
                      </button>
                      <button
                        type="button"
                        className="apg-seg-btn"
                        aria-pressed={usageWindow === '7d'}
                        onClick={() => setUsageWindow('7d')}
                      >
                        7d
                      </button>
                    </div>
                  </div>
                  <div className="apg-kpi-row">
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Uncached Input</div>
                      <div className="apg-kpi-value">{currentUsage.uncachedInput}</div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Output Tokens</div>
                      <div className="apg-kpi-value">{currentUsage.output}</div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Cached Input</div>
                      <div className="apg-kpi-value">{currentUsage.cachedInput}</div>
                    </div>
                  </div>
                  <div className="apg-kpi-row">
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Reasoning</div>
                      <div className="apg-kpi-value">{currentUsage.reasoning}</div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Total ({usageWindow})</div>
                      <div className="apg-kpi-value">{currentUsage.total}</div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Calls / Hr (Cap {profile.model.usage.callsAnomalyThreshold})</div>
                      <div className="apg-kpi-value">{profile.model.usage.callsPerHour}</div>
                    </div>
                  </div>
                  <div>
                    <div className="apg-meter-row">
                      <span>Prompt Cache Hit Ratio</span>
                      <strong>{profile.model.usage.promptCacheHitPct}%</strong>
                    </div>
                    <div className="apg-meter" style={{ height: 9 }}>
                      <div className="apg-meter-fill" style={{ width: `${profile.model.usage.promptCacheHitPct}%` }} />
                    </div>
                  </div>
                </>
              )}

              {/* QUOTA MODAL */}
              {activeModal === 'quota' && (
                <>
                  <div className="apg-kpi-row-2">
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Hard Spend Cap</div>
                      <div className="apg-kpi-value" style={{ color: 'var(--apg-green-ink)' }}>
                        {profile.model.quota.spendCap}
                      </div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Current Extra Spend</div>
                      <div className="apg-kpi-value">{profile.model.quota.currentSpend}</div>
                    </div>
                  </div>
                  <div className="apg-list-compact">
                    {profile.model.quota.pools.map((pool) => (
                      <div key={pool.id} className="apg-modal-row" style={{ flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', alignItems: 'center' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                            <BrandIcon slug={pool.brand} size={16} />
                            {pool.name}
                          </span>
                          <span className="apg-badge">{pool.tier}</span>
                        </div>
                        <div style={{ width: '100%' }}>
                          <div className="apg-meter-row">
                            <span>5h Window: {pool.window5hPct}% left</span>
                            <span className="apg-modal-muted">{pool.window5hReset}</span>
                          </div>
                          <div className="apg-meter">
                            <div className="apg-meter-fill" style={{ width: `${pool.window5hPct}%` }} />
                          </div>
                        </div>
                        <div style={{ width: '100%' }}>
                          <div className="apg-meter-row">
                            <span>Weekly Window: {pool.weeklyPct}% left</span>
                            <span className="apg-modal-muted">{pool.weeklyReset}</span>
                          </div>
                          <div className="apg-meter">
                            <div className="apg-meter-fill apg-meter-fill-cyan" style={{ width: `${pool.weeklyPct}%` }} />
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}

              {/* INSTRUCTIONS MODAL */}
              {activeModal === 'prompts' && (
                <>
                  <div className="apg-file-row" role="tablist" aria-label="Instruction files">
                    {profile.context.instructionFiles.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        role="tab"
                        aria-selected={f.id === instruction.id}
                        className="apg-file-chip"
                        onClick={() => setInstructionId(f.id)}
                      >
                        {f.name}
                      </button>
                    ))}
                  </div>
                  <div className="apg-modal-muted apg-mono">
                    {[instruction.path, instruction.id === 'system' ? null : instruction.size, instruction.hash]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                  <pre className="apg-code-block apg-file-body is-full">{instruction.content}</pre>
                </>
              )}

              {/* RETRIEVAL MODAL */}
              {activeModal === 'retrieval' && (
                <div className="apg-list-compact">
                  {profile.context.retrieval.map((src) => (
                    <div key={src.id} className="apg-modal-row">
                      <div className="apg-row-left">
                        <span className="apg-brand-box">
                          <BrandIcon slug={src.brand} size={18} />
                        </span>
                        <div>
                          <div className="apg-row-title">{src.name}</div>
                          <div className="apg-modal-muted">{src.scope}</div>
                          <div className="apg-chip-wrap" style={{ marginTop: 6 }}>
                            <span className="apg-badge apg-badge-cyan">{src.kind}</span>
                            <span className="apg-badge">{src.entitiesCount}</span>
                            <span className="apg-modal-muted">{src.freshness}</span>
                          </div>
                        </div>
                      </div>
                      <Link href={src.href} className="apg-btn apg-btn-sm">
                        Open
                      </Link>
                    </div>
                  ))}
                </div>
              )}

              {/* COMPACTION MODAL */}
              {activeModal === 'compaction' && (
                <>
                  <div>
                    <div className="apg-meter-row">
                      <span>Working Context Occupancy</span>
                      <strong>
                        {profile.context.compaction.usedPct}% ({profile.context.compaction.usedTokens} / {profile.context.compaction.maxTokens})
                      </strong>
                    </div>
                    <div className="apg-meter" style={{ height: 11 }}>
                      <div
                        className="apg-meter-fill apg-meter-fill-cyan"
                        style={{ width: `${profile.context.compaction.usedPct}%` }}
                      />
                      <span
                        className="apg-meter-marker"
                        style={{ left: `${profile.context.compaction.autoCompactThresholdPct}%` }}
                      />
                    </div>
                  </div>
                  <div className="apg-modal-grid-2">
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Auto-Compact Threshold</div>
                      <div className="apg-kpi-value">{profile.context.compaction.autoCompactThresholdPct}%</div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Protected Tail Turns</div>
                      <div className="apg-kpi-value">{profile.context.compaction.protectedTailTurns} turns</div>
                    </div>
                  </div>
                  <div className="apg-modal-row" style={{ flexDirection: 'column', gap: 4 }}>
                    <div className="apg-kpi-label">Tool Output Pruning</div>
                    <div className="apg-modal-desc">{profile.context.compaction.toolOutputPruning}</div>
                  </div>
                  <div className="apg-modal-row" style={{ flexDirection: 'column', gap: 4 }}>
                    <div className="apg-kpi-label">Compaction Strategy</div>
                    <div className="apg-modal-desc">{profile.context.compaction.strategy}</div>
                  </div>
                </>
              )}

              {/* CACHE MODAL */}
              {activeModal === 'cache' && (
                <>
                  <div>
                    <div className="apg-meter-row">
                      <span>Prefix Cache Hit Ratio</span>
                      <strong style={{ color: 'var(--apg-green-ink)' }}>{profile.context.cache.hitRatioPct}%</strong>
                    </div>
                    <div className="apg-meter" style={{ height: 11 }}>
                      <div className="apg-meter-fill" style={{ width: `${profile.context.cache.hitRatioPct}%` }} />
                    </div>
                  </div>
                  <div className="apg-modal-grid-2">
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">24h Saved Tokens</div>
                      <div className="apg-kpi-value">{profile.context.cache.savedTokens24h}</div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Pinned Static Prefix</div>
                      <div className="apg-kpi-value">{profile.context.cache.pinnedPrefixTokens}</div>
                    </div>
                  </div>
                  <div className="apg-modal-row" style={{ flexDirection: 'column', gap: 4 }}>
                    <div className="apg-kpi-label">TTL &amp; Renewal Policy</div>
                    <div className="apg-modal-desc">{profile.context.cache.ttl}</div>
                  </div>
                </>
              )}

              {/* TOOLS MODAL */}
              {activeModal === 'tools' && (
                <>
                  <div>
                    <div className="apg-modal-section-title">Schema-Pinned MCP Servers</div>
                    <div className="apg-list-compact">
                      {profile.harness.mcpServers.map((mcp) => (
                        <div key={mcp.id} className="apg-modal-row">
                          <div className="apg-row-left">
                            <span className="apg-brand-box apg-brand-box-sm">
                              <BrandIcon slug={mcp.brand} size={15} />
                            </span>
                            <div>
                              <div className="apg-row-title apg-mono">{mcp.name}</div>
                              <div className="apg-modal-muted">
                                {mcp.transport} · <span className="apg-mono">{mcp.schemaHash}</span>
                              </div>
                            </div>
                          </div>
                          <div className="apg-chip-wrap">
                            <span className="apg-badge">{mcp.toolCount} tools</span>
                            <span className="apg-badge apg-badge-green">{mcp.status}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="apg-modal-section-title">Connected Infrastructure &amp; App Connectors</div>
                    <div className="apg-modal-grid-2">
                      {profile.harness.connectors.map((cn) => (
                        <div key={cn.id} className="apg-modal-row">
                          <div className="apg-row-left">
                            <span className="apg-brand-box apg-brand-box-sm">
                              <BrandIcon slug={cn.brand} size={16} />
                            </span>
                            <div style={{ minWidth: 0 }}>
                              <div className="apg-row-title">{cn.name}</div>
                              <div className="apg-modal-muted">{cn.scope}</div>
                            </div>
                          </div>
                          <span className="apg-badge">{cn.category}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="apg-modal-grid-2">
                    <div>
                      <div className="apg-modal-section-title">Toolsets</div>
                      <div className="apg-list-compact">
                        {profile.harness.toolsets.map((ts) => (
                          <div key={ts.id} className="apg-modal-row">
                            <div>
                              <div className="apg-row-title">{ts.name}</div>
                              <div className="apg-modal-muted">{ts.scope}</div>
                            </div>
                            <span className="apg-badge apg-badge-cyan">{ts.kind}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="apg-modal-section-title">Channels</div>
                      <div className="apg-list-compact">
                        {profile.harness.channels.map((ch) => (
                          <div key={ch.id} className="apg-modal-row">
                            <div className="apg-row-left">
                              <span className="apg-brand-box apg-brand-box-sm">
                                <BrandIcon slug={ch.brand} size={14} />
                              </span>
                              <div>
                                <div className="apg-row-title">{ch.name}</div>
                                <div className="apg-modal-muted">{ch.kind}</div>
                              </div>
                            </div>
                            <span className="apg-badge apg-badge-green">{ch.status}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {/* MEMORY MODAL */}
              {activeModal === 'memory' && (
                <>
                  <div>
                    <div className="apg-modal-section-title">Memory Providers</div>
                    <div className="apg-list-compact">
                      {profile.harness.memoryProviders.map((mp) => (
                        <div key={mp.id} className="apg-modal-row">
                          <div className="apg-row-left">
                            <span className="apg-brand-box apg-brand-box-sm">
                              <BrandIcon slug={mp.brand} size={15} />
                            </span>
                            <div>
                              <div className="apg-row-title">{mp.name}</div>
                              <div className="apg-modal-muted">{mp.detail}</div>
                            </div>
                          </div>
                          <div className="apg-chip-wrap">
                            <span className="apg-badge">{mp.scope}</span>
                            <span className="apg-badge apg-badge-green">{mp.records}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="apg-modal-section-title">Distilled Learned Experiences</div>
                    <div className="apg-list-compact">
                      {profile.harness.experiences.map((exp) => (
                        <div key={exp.id} className="apg-modal-row">
                          <div className="apg-row-left">
                            <span className="apg-brand-box apg-brand-box-sm">
                              <BrandIcon slug={exp.brand} size={15} />
                            </span>
                            <div>
                              <div className="apg-row-title" style={{ whiteSpace: 'normal' }}>{exp.title}</div>
                              <div className="apg-modal-muted">{exp.summary}</div>
                              <div className="apg-modal-muted" style={{ marginTop: 3 }}>{exp.source}</div>
                            </div>
                          </div>
                          <span className="apg-badge apg-badge-cyan">×{exp.reinforcedCount}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="apg-modal-section-title">G4 / G5 Gated Memory Writes</div>
                    <div className="apg-list-compact">
                      {profile.harness.gatedWrites.map((gw) => (
                        <div key={gw.id} className="apg-modal-row">
                          <div>
                            <div className="apg-row-title">{gw.target}</div>
                            <div className="apg-modal-muted">{gw.summary}</div>
                          </div>
                          <div className="apg-chip-wrap">
                            <span className="apg-badge apg-badge-amber">{gw.gate}</span>
                            <span className="apg-badge">{decisions[gw.id] ?? gw.status}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* SKILLS MODAL */}
              {activeModal === 'skills' && (
                <div className="apg-list-compact">
                  {profile.harness.skills.map((sk) => (
                    <div key={sk.id} className="apg-modal-row" style={{ flexDirection: 'column', gap: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', gap: 8 }}>
                        <div className="apg-row-title apg-mono apg-skill-title">
                          <SkillIcon icon={sk.icon} />
                          {sk.name}
                        </div>
                        <div className="apg-chip-wrap">
                          <span className="apg-badge">{sk.category}</span>
                          <span className="apg-badge">{sk.usesCount} uses</span>
                          <span className="apg-badge apg-mono">{sk.repo}</span>
                        </div>
                      </div>
                      <p className="apg-modal-muted" style={{ margin: 0 }}>{sk.detail}</p>
                      <div className="apg-modal-grid-2" style={{ width: '100%' }}>
                        <div>
                          <div className="apg-meter-row">
                            <span>Load Rate</span>
                            <span>{sk.loadRatePct}%</span>
                          </div>
                          <div className="apg-meter">
                            <div className="apg-meter-fill apg-meter-fill-cyan" style={{ width: `${sk.loadRatePct}%` }} />
                          </div>
                        </div>
                        <div>
                          <div className="apg-meter-row">
                            <span>Follow Rate</span>
                            <span>{sk.followRatePct}%</span>
                          </div>
                          <div className="apg-meter">
                            <div className="apg-meter-fill" style={{ width: `${sk.followRatePct}%` }} />
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* RUNTIME MODAL */}
              {activeModal === 'runtime' && (
                <>
                  <div className="apg-chip-wrap">
                    {profile.harness.runtime.harnessOptions.map((opt) => (
                      <span
                        key={opt}
                        className={`apg-badge ${opt === profile.harness.runtime.harness ? 'apg-badge-green' : ''}`}
                      >
                        {opt}
                      </span>
                    ))}
                  </div>
                  <div className="apg-modal-grid-2">
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">CPU &amp; Memory</div>
                      <div className="apg-kpi-value">
                        {profile.harness.runtime.envelope.cpu} · {profile.harness.runtime.envelope.ram}
                      </div>
                    </div>
                    <div className="apg-kpi-tile">
                      <div className="apg-kpi-label">Disk &amp; Timeout</div>
                      <div className="apg-kpi-value">
                        {profile.harness.runtime.envelope.disk} · {profile.harness.runtime.envelope.timeout}
                      </div>
                    </div>
                  </div>
                  <div className="apg-code-block">{profile.harness.runtime.isolation}</div>
                  <div>
                    <div className="apg-modal-section-title">Compute Nodes</div>
                    <div className="apg-modal-grid-2">
                      {profile.harness.runtime.computeNodes.map((node) => (
                        <div key={node.name} className="apg-modal-row">
                          <div className="apg-row-left">
                            <span className="apg-brand-box apg-brand-box-sm">
                              <BrandIcon slug={node.brand} size={16} />
                            </span>
                            <div>
                              <div className="apg-row-title">{node.name}</div>
                              <div className="apg-modal-muted">{node.role}</div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="apg-modal-muted">Interactive Mode: {profile.harness.runtime.interactiveMode}</div>
                </>
              )}

              {/* POLICIES MODAL */}
              {activeModal === 'policies' && (
                <>
                  <div className="apg-modal-grid-2">
                    <div className="apg-modal-row" style={{ flexDirection: 'column', gap: 6 }}>
                      <div className="apg-kpi-label">OIDC Principal &amp; Secret Leases</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <BrandIcon slug="keycloak" size={16} />
                        <span className="apg-row-title apg-mono">{profile.harness.policies.oidcPrincipal}</span>
                      </div>
                      <div className="apg-modal-muted">{profile.harness.policies.oidcRealm}</div>
                      <div className="apg-list-compact" style={{ width: '100%' }}>
                        {profile.harness.policies.secretRefs.map((sr) => (
                          <div key={sr.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, fontSize: 11.5 }}>
                            <span className="apg-mono">{sr.name}</span>
                            <span className="apg-badge">{sr.vault} · {sr.lease}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="apg-modal-row" style={{ flexDirection: 'column', gap: 6 }}>
                      <div className="apg-kpi-label">Egress Policy &amp; Loop Bounds</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <BrandIcon slug="opnsense" size={16} />
                        <span className="apg-row-title">
                          {profile.harness.policies.egressPolicy.firewall} · {profile.harness.policies.egressPolicy.proxy}
                        </span>
                      </div>
                      <div className="apg-modal-muted">{profile.harness.policies.egressPolicy.allowedPorts}</div>
                      <div className="apg-modal-muted">{profile.harness.policies.egressPolicy.dnsMode}</div>
                      <div className="apg-chip-wrap" style={{ marginTop: 4 }}>
                        <span className="apg-badge apg-badge-cyan">
                          Max Turns: {profile.harness.policies.loopBounds.maxTurns}
                        </span>
                        <span className="apg-badge apg-badge-cyan">
                          Retries: {profile.harness.policies.loopBounds.retryCap}
                        </span>
                        <span className="apg-badge apg-badge-amber">
                          Tool-Loop Stop: {profile.harness.policies.loopBounds.toolLoopHardStop}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="apg-modal-section-title">Authority Ceiling Matrix</div>
                    <div className="apg-modal-grid-2">
                      {profile.harness.policies.guardrails.map((g) => (
                        <div key={g.id} className="apg-modal-row">
                          <div className="apg-row-left">
                            <span className="apg-brand-box apg-brand-box-sm">
                              <BrandIcon slug={g.brand} size={15} />
                            </span>
                            <div>
                              <div className="apg-row-title">{g.label}</div>
                              <div className="apg-modal-muted">{g.detail}</div>
                              <div className="apg-chip-wrap" style={{ marginTop: 4 }}>
                                <span className="apg-badge apg-mono">{g.scope}</span>
                              </div>
                            </div>
                          </div>
                          <span className={verdictBadgeClass(g.verdict)}>{g.verdict}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {/* TEAM MODAL */}
              {activeModal === 'team' && (
                <div className="apg-list-compact">
                  {profile.collaborators.map((col) => (
                    <Link key={col.id} href={col.href} className="apg-modal-row" style={{ textDecoration: 'none', color: 'inherit' }}>
                      <div className="apg-row-left">
                        <AgentAvatar agentId={col.id} name={col.name} defaultRole={roleOf(col.id, col.name)} size={36} />
                        <div>
                          <div className="apg-row-title">
                            {col.name} <span className="apg-handle">{col.handle}</span>
                          </div>
                          <div className="apg-modal-muted">{col.role} · {col.relation}</div>
                        </div>
                      </div>
                      <div className="apg-chip-wrap">
                        <span className="apg-badge">{col.direction}</span>
                        <span className={`apg-badge ${col.status === 'online' ? 'apg-badge-green' : ''}`}>
                          {col.status}
                        </span>
                      </div>
                    </Link>
                  ))}
                </div>
              )}

              {/* RAW SHEET & FOOTNOTE MODAL */}
              {activeModal === 'sheet' && (
                <>
                  {footnote && <div className="apg-modal-row">{footnote}</div>}
                  {raw && <div className="apg-raw-sheet-wrap">{raw}</div>}
                </>
              )}
            </div>

            <div className="apg-modal-foot">
              <span className="apg-badge apg-badge-green">
                <ShieldCheck size={12} aria-hidden="true" />
                Zero-Trust Scoped
              </span>
              <Link href={modalMeta[activeModal].href} className="apg-btn apg-btn-primary">
                <span>{modalMeta[activeModal].hrefLabel}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Backwards-compatible alias for AgentCharacterView */
export const AgentProfileGallery = AgentProfileView
