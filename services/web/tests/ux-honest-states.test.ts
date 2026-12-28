// Nothing on /chat, the widgets or the collapsed rail may claim what no live data backs.
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import type { WbHarnessWorker, WbHarnessWorkers } from '@/lib/acpx'
import { computeLiveStatus } from '@/lib/live-status'
import {
  DEFAULT_NAV_GROUPS,
  DEFAULT_NAV_ITEMS,
  DEFAULT_PAGES,
  LEGACY_V6_NAV_GROUPS,
  LEGACY_V6_NAV_ITEMS,
  migrateWorkspaceDoc,
  type HubBlock,
} from '@/lib/hub-workspace-doc'
import type { TinkerLiveData } from '@/lib/tinker-data'

const probe = vi.hoisted(() => vi.fn((): WbHarnessWorkers | null => null))
vi.mock('@/components/useHarnessWorkers', () => ({ useHarnessWorkers: probe }))
vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ push: () => {}, replace: () => {} }) }))

const { HarnessWorkersCard } = await import('@/components/HarnessWorkers')
const { TinkerChat } = await import('@/components/TinkerChat')
const { HubBlockRenderer } = await import('@/components/studio/HubBlockRenderer')
const { CleanSidebarNav } = await import('@/components/CleanSidebarNav')

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const FAKE = /STREAM READY|7\/7 services|kubectl|verdict: PASS|noVNC|not tested live|Working tree diff|agent-box-1|62%/
const AGENT = { id: 'builder', name: 'Builder', role: 'Code', model: 'claude-subscription', status: 'idle' as const }

const EMPTY: TinkerLiveData = {
  runningAgents: 0, configuredAgents: 0, openTasks: 0, chatThreads: 0, pendingApprovals: 0,
  systemStatus: 'Unverified', systemDetail: '0/3 core reads verified',
  factCount: null, entityCount: null, noteCount: null, loopCount: 0,
  agents: [], recentRuns: [], infraNodes: [],
}
const block = (b: HubBlock, liveData = EMPTY) => html(createElement(HubBlockRenderer, { block: b, liveData }))

describe('/chat without live data', () => {
  it('invents no agents and links to where one is connected', () => {
    const h = html(createElement(TinkerChat, { agents: [], liveControl: true }))
    expect(h).toContain('data-testid="chat-no-agents"')
    expect(h).toContain('href="/connect/systems"')
    expect(h).toContain('href="/screens"')
    for (const name of ['Builder', 'Coordinator', 'Operator', 'Planner', 'Researcher', 'Reviewer', 'Synthesizer']) expect(h).not.toContain(name)
  })

  it('says Not connected when live control is off', () => {
    const h = html(createElement(TinkerChat, { agents: [AGENT], liveControl: false }))
    expect(h).toContain('data-testid="chat-no-live-agent"')
    expect(h).toContain('Not connected')
    expect(h).not.toMatch(FAKE)
  })

  it('carries none of the canned stage strings in its source', () => {
    const src = readFileSync('src/components/TinkerChat.tsx', 'utf8')
    expect(src).not.toMatch(FAKE)
    expect(src).not.toMatch(/DEFAULT_AGENTS|Take Control|Local Sandbox Preview/)
  })
})

describe('computeLiveStatus', () => {
  const worker = (over: Partial<WbHarnessWorker>) =>
    ({ worker_id: 'w', state: 'online', active_job_id: null, heartbeat_age_seconds: 4, ...over }) as WbHarnessWorker
  const list = (...workers: WbHarnessWorker[]) => ({ workers }) as WbHarnessWorkers

  it.each(['online', 'busy'] as const)('shows a green %s worker in Chat and Studio', (state) => {
    const data = list(worker({ state, display_name: 'Worker One', harnesses: ['antigravity'] }))
    probe.mockReturnValueOnce(data).mockReturnValueOnce(data)
    const chat = html(createElement(TinkerChat, { agents: [AGENT], liveControl: true }))
    const studio = block({ id: 'watch', type: 'LiveAgentStage', props: {} })
    for (const h of [chat, studio]) {
      expect(h).toContain('Worker One')
      expect(h).toContain('Antigravity')
      expect(h).toContain(state + ' · heartbeat 4s ago')
      expect(h).toContain('bg-[var(--live)]')
      expect(h).not.toContain('chat-no-live-agent')
    }
    expect(chat).toContain('tkr-dot live')
  })

  it('labels direct workers and their queue on Connect', () => {
    const workers = {
      ...list(worker({ display_name: 'Worker One', harnesses: ['antigravity', 'claude-code'] })),
      count: 1, online: 1, stale_after_seconds: 90,
      queue: { queued: 1, claimed: 0, running: 0, by_harness: { openclaw: 1 } },
    }
    const h = html(createElement(HarnessWorkersCard, { harness: { state: 'on', workers, note: null } }))
    expect(h).toContain('Antigravity')
    expect(h).toContain('Claude Code')
    expect(h).toContain('OpenClaw <b>1</b>')
  })

  it('shows an offline stage for stale workers and no connection for empty reads', () => {
    const stage: HubBlock = { id: 'watch', type: 'LiveAgentStage', props: {} }
    probe.mockReturnValueOnce(list(worker({ state: 'stale', harnesses: ['antigravity'] }))).mockReturnValueOnce(list())
    const stale = block(stage)
    expect(stale).toContain('Offline')
    expect(stale).not.toContain('bg-[var(--live)]')
    expect(block(stage)).toContain('Not connected')
  })

  it.each([undefined, 0])('shows running agents on Home when the worker count is %s', (onlineWorkers) => {
    const tile: HubBlock = { id: 'agents', type: 'KpiStat', props: { binding: 'runningAgents', label: 'Agents' } }
    const h = block(tile, { ...EMPTY, onlineWorkers, runningAgents: 4, configuredAgents: 3 })
    expect(h).toContain('>4</span>')
    expect(h).not.toContain('workers online')
  })

  it('counts ready workers on Home independently of running loops', () => {
    const tile: HubBlock = { id: 'agents', type: 'KpiStat', props: { binding: 'runningAgents', label: 'Agents' } }
    const h = block(tile, { ...EMPTY, runningAgents: 4, onlineWorkers: 2, configuredAgents: 3 })
    expect(h).toContain('>2</span>')
    expect(h).toContain('workers online · 3 configured')
  })

  it('is Live only with work in hand and a measured heartbeat', () => {
    expect(computeLiveStatus(undefined).label).toBe('Checking…')
    expect(computeLiveStatus(null).label).toBe('Not connected')
    expect(computeLiveStatus(list()).label).toBe('Not connected')
    expect(computeLiveStatus(list(worker({ state: 'stale' }))).label).toBe('Offline')
    expect(computeLiveStatus(list(worker({}))).label).toBe('Idle')
    expect(computeLiveStatus(list(worker({ state: 'busy' }))).label).toBe('Live · 4s')
    expect(computeLiveStatus(list(worker({})), true).label).toBe('Live · 4s')
    expect(computeLiveStatus(list(worker({ heartbeat_age_seconds: null })), true).label).toBe('Idle')
  })
})

describe('widgets without live data', () => {
  it('shows no stream or service claim on any default dashboard block', () => {
    for (const page of DEFAULT_PAGES) for (const b of page.blocks) expect(block(b)).not.toMatch(FAKE)
  })

  it('reads a saved fake series as unmeasured, and charts real runs', () => {
    const legacy: HubBlock = { id: 'c', type: 'MetricChart', props: { title: 'Active Services by Platform', seriesCsv: 'c1:14, VPS:7, Proxmox:5, Edge:3' } }
    const empty = block(legacy)
    expect(empty).toContain('Waiting for live probe')
    expect(empty).not.toContain('Proxmox')
    const live = block(legacy, { ...EMPTY, recentRuns: [{ id: 'r1', graph: 'g', status: 'DELIVERED', updatedAt: '' }] })
    expect(live).toContain('DELIVERED')
    expect(live).toContain('Recent Runs by Status')
  })

  it('reads a saved fake series as unmeasured whatever its whitespace', () => {
    for (const seriesCsv of ['c1:14, VPS:7, Proxmox:5, Edge:3 ', ' c1:14,VPS:7 ,  Proxmox : 5, Edge:3']) {
      const h = block({ id: 'c', type: 'MetricChart', props: { title: 'Active Services by Platform', seriesCsv } })
      expect(h).toContain('Waiting for live probe')
      expect(h).toContain('Recent Runs by Status')
      expect(h).not.toContain('Typed values')
      expect(h).not.toContain('Proxmox')
    }
  })

  it('drops the invented agent box name from a saved stage block', () => {
    const h = block({ id: 's', type: 'LiveAgentStage', props: { title: 'Agent Watch', agentName: 'agent-box-1' } })
    expect(h).not.toMatch(FAKE)
    expect(h).toContain('href="/connect/systems"')
  })
})

describe('sidebar', () => {
  const rail = (collapsed: boolean) => html(createElement(CleanSidebarNav, { collapsed, openGroups: {}, setOpenGroups: () => {} }))

  it('gives every collapsed group icon a flyout holding its links', () => {
    const h = rail(true)
    for (const group of DEFAULT_NAV_GROUPS) {
      expect(h).toContain(`popoverTarget="nav-flyout-${group.id}"`)
      expect(h).toContain(`id="nav-flyout-${group.id}" popover="auto"`)
    }
    for (const item of DEFAULT_NAV_ITEMS) expect(h).toContain(`href="${item.href}"`)
  })

  it('renders no flyout when expanded', () => {
    expect(rail(false)).not.toContain('popover')
  })

  it('moves an untouched saved v6 nav to the new tree and leaves a customised one alone', () => {
    const doc = { schemaVersion: 6, theme: 'nord', density: 'compact', pages: DEFAULT_PAGES, navGroups: LEGACY_V6_NAV_GROUPS, navItems: LEGACY_V6_NAV_ITEMS }
    const out = migrateWorkspaceDoc(structuredClone(doc))!
    expect(out.navItems).toEqual(DEFAULT_NAV_ITEMS)
    expect(out.theme).toBe('nord')
    expect(migrateWorkspaceDoc(out)).toBe(out)
    const custom = { ...doc, navItems: LEGACY_V6_NAV_ITEMS.slice(1) }
    expect(migrateWorkspaceDoc(custom)!.navItems).toBe(custom.navItems)
  })
})
