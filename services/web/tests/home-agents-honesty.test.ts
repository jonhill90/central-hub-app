import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { summarizeSystemHonesty, type TinkerLiveData } from '@/lib/tinker-data'
import { HubBlockRenderer } from '@/components/studio/HubBlockRenderer'
import { HubPageView } from '@/components/studio/HubPageView'
import { AgentsActivityDeck } from '@/components/interactions/decks'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const EMPTY_LIVE_DATA: TinkerLiveData = {
  runningAgents: 0,
  configuredAgents: 0,
  openTasks: 0,
  chatThreads: 0,
  pendingApprovals: 0,
  systemStatus: 'Unverified',
  systemDetail: '0/3 core reads verified',
  factCount: null,
  entityCount: null,
  noteCount: null,
  loopCount: 0,
  agents: [],
  recentRuns: [],
  infraNodes: [
    { name: 'c1 Kubernetes', kind: 'Cluster', status: 'unverified', detail: 'Core cluster reads unavailable · inspect live probes on /systems', href: '/systems' },
    { name: 'Proxmox (pve)', kind: 'Hypervisor', status: 'unverified', detail: 'Inspect live probes on /systems', href: '/systems' },
    { name: 'VPS App Host', kind: 'Docker', status: 'unverified', detail: 'Inspect live probes on /systems', href: '/systems' },
    { name: 'Edge DNS & Auth', kind: 'Platform', status: 'standby', detail: 'Inspect connectors on /connect', href: '/connect/systems' },
  ],
}

const ACTIVE_LIVE_DATA: TinkerLiveData = {
  runningAgents: 1,
  configuredAgents: 2,
  openTasks: 1,
  chatThreads: 0,
  pendingApprovals: 0,
  systemStatus: 'Healthy',
  systemDetail: '3/3 core reads live · workbench',
  factCount: 865,
  entityCount: 224,
  noteCount: 3313,
  loopCount: 19,
  agents: [
    { id: 'builder', name: 'Builder', role: 'Code & PR execution', status: 'running' },
    { id: 'verifier/v1', name: 'Verifier', role: 'Diff & security audit', status: 'idle' },
  ],
  recentRuns: [
    { id: 'run-1', graph: 'pr-review-loop', status: 'DELIVERED', updatedAt: '2026-12-10T12:00:00Z' },
    { id: 'run-2', graph: 'research-loop', status: 'RUNNING', updatedAt: '2026-12-10T12:05:00Z' },
  ],
  infraNodes: [
    { name: 'c1 Kubernetes', kind: 'Cluster', status: 'live', detail: 'loop-engine live · facts-db live · inspect live probes on /systems', href: '/systems' },
    { name: 'VPS App Host', kind: 'Docker', status: 'unverified', detail: 'Inspect live probes on /systems', href: '/systems' },
    { name: 'Edge DNS & Auth', kind: 'Platform', status: 'standby', detail: 'Inspect connectors on /connect', href: '/connect/systems' },
  ],
}

describe('tinker-data system honesty helper (WJ04)', () => {
  it('never fabricates configuredAgents=6 or hardcoded All Go status', () => {
    const none = summarizeSystemHonesty({
      runsAvailable: false,
      factsAvailable: false,
      notebookConnected: false,
      workbenchAvailable: false,
      configuredAgentCount: 0,
    })
    expect(none.configuredAgents).toBe(0)
    expect(none.systemStatus).toBe('Unverified')
    expect(none.systemDetail).toContain('0/3')
    expect(none.infraNodes.every((n) => n.status !== 'live')).toBe(true)
    expect(none.infraNodes.find((n) => n.name === 'c1 Kubernetes')?.status).toBe('unverified')

    const partial = summarizeSystemHonesty({
      runsAvailable: true,
      factsAvailable: false,
      notebookConnected: false,
      workbenchAvailable: false,
      configuredAgentCount: 2,
    })
    expect(partial.configuredAgents).toBe(2)
    expect(partial.systemStatus).toBe('Degraded')
    expect(partial.systemDetail).toContain('1/3')
    expect(partial.infraNodes.find((n) => n.name === 'c1 Kubernetes')?.status).toBe('unverified')
    expect(partial.infraNodes.find((n) => n.name === 'c1 Kubernetes')?.detail).toContain('loop-engine live')
    expect(partial.infraNodes.find((n) => n.name === 'Proxmox (pve)')?.status).toBe('unverified')
    expect(partial.infraNodes.find((n) => n.name === 'VPS App Host')?.status).toBe('unverified')
    expect(partial.infraNodes.find((n) => n.name === 'Edge DNS & Auth')?.status).toBe('standby')

    const all = summarizeSystemHonesty({
      runsAvailable: true,
      factsAvailable: true,
      notebookConnected: true,
      workbenchAvailable: true,
      configuredAgentCount: 3,
    })
    expect(all.configuredAgents).toBe(3)
    expect(all.systemStatus).toBe('Healthy')
    expect(all.systemStatus).not.toBe('All Go')
    expect(all.systemDetail).toContain('3/3 core reads live')
    expect(all.infraNodes.find((n) => n.name === 'c1 Kubernetes')?.status).toBe('unverified')
    expect(all.infraNodes.find((n) => n.name === 'c1 Kubernetes')?.detail).toContain('facts-db live')
    expect(all.infraNodes.find((n) => n.name === 'VPS App Host')?.detail).toContain('/systems')
    expect(all.infraNodes.find((n) => n.name === 'Edge DNS & Auth')?.detail).toContain('/connect')
  })

  it('never falls back to || 6, hardcodes All Go, or marks all agents running in tinker-data.ts', () => {
    const code = src('src/lib/tinker-data.ts')
    expect(code).not.toContain('|| 6')
    expect(code).not.toContain("'All Go'")
    expect(code).not.toContain("runningRuns > 0 ? 'running'")
    expect(code).toContain('loopSource: loops.source')
  })
})

describe('Home & Studio widgets honesty (NightShiftGrid, AgentTeamTree, VerifiedStamp, AgentRoster, InfraPulse)', () => {
  it('renders NightShiftGridWidget honestly when idle: zero fake runs, zero mascot hop, 9 free slots', () => {
    const h = html(createElement(HubPageView, { pageId: 'home', liveData: EMPTY_LIVE_DATA }))
    expect(h).not.toContain('vps-egress-verify')
    expect(h).not.toContain('openclaw-proxy-check')
    expect(h).not.toContain('pr-review-loop/v1')
    expect(h).not.toContain('hub-mascot-hop')
    expect(h).toContain('data-night-shift="idle"')
    expect(h).toContain('Idle — 0 recent runs recorded')
    expect(h.match(/>free slot</g)).toHaveLength(9)
  })

  it('handles uppercase and lowercase run statuses in NightShiftGridWidget and animates mascot ONLY on running slots', () => {
    const runningHtml = html(
      createElement(HubBlockRenderer, {
        block: { id: 'ns-1', type: 'NightShiftGrid', props: { title: 'Night-Shift Grid', subtitle: '' } },
        liveData: ACTIVE_LIVE_DATA,
      }),
    )
    expect(runningHtml).toContain('data-night-shift="running"')
    expect(runningHtml).toContain('hub-mascot-hop')
    expect(runningHtml).toContain('pr-review-loop')
    expect(runningHtml).toContain('research-loop')
    expect(runningHtml).toContain('1 active')
    expect(runningHtml).toContain('1 settled')

    const settledOnlyHtml = html(
      createElement(HubBlockRenderer, {
        block: { id: 'ns-2', type: 'NightShiftGrid', props: { title: 'Night-Shift Grid', subtitle: '' } },
        liveData: {
          ...ACTIVE_LIVE_DATA,
          runningAgents: 0,
          recentRuns: [
            { id: 'r1', graph: 'nightly-loop', status: 'DELIVERED', updatedAt: '2026-12-10T10:00:00Z' },
            { id: 'r2', graph: 'check-loop', status: 'done', updatedAt: '2026-12-10T10:01:00Z' },
          ],
        },
      }),
    )
    expect(settledOnlyHtml).toContain('data-night-shift="settled"')
    expect(settledOnlyHtml).not.toContain('hub-mascot-hop')
    expect(settledOnlyHtml).toContain('2 settled')
  })

  it('renders AgentTeamTreeWidget and VerifiedStampWidget from liveData with zero fake harness strings', () => {
    const emptyTree = html(
      createElement(HubBlockRenderer, {
        block: { id: 'tree-1', type: 'AgentTeamTree', props: { title: 'Agent Team Topology' } },
        liveData: EMPTY_LIVE_DATA,
      }),
    )
    for (const fake of ['Hermes v0.23', 'live 200', 'Paperclip', 'v0.23', 'animate-pulse']) {
      expect(emptyTree, fake).not.toContain(fake)
    }
    expect(emptyTree).toContain('href="/systems"')
    expect(emptyTree).toContain('href="/connect"')
    expect(emptyTree).toContain('unverified')

    const activeTree = html(
      createElement(HubBlockRenderer, {
        block: { id: 'tree-2', type: 'AgentTeamTree', props: { title: 'Agent Team Topology' } },
        liveData: ACTIVE_LIVE_DATA,
      }),
    )
    expect(activeTree).toContain('19 graphs')
    expect(activeTree).toContain('865 facts')
    expect(activeTree).toContain('3,313 notes')
    expect(activeTree).toContain('animate-pulse')

    const emptyStamp = html(
      createElement(HubBlockRenderer, {
        block: { id: 'stamp-1', type: 'VerifiedStamp', props: { title: 'Done Gate & Proof Checks' } },
        liveData: EMPTY_LIVE_DATA,
      }),
    )
    expect(emptyStamp).not.toContain('VPS 7/7 Services')
    expect(emptyStamp).not.toContain('STD-0006 Strict FOSS')
    expect(emptyStamp).toContain('>UNVERIFIED<')
    expect(emptyStamp.match(/>unverified</g)).toHaveLength(4)

    const liveStamp = html(
      createElement(HubBlockRenderer, {
        block: { id: 'stamp-2', type: 'VerifiedStamp', props: { title: 'Done Gate & Proof Checks' } },
        liveData: { ...ACTIVE_LIVE_DATA, loopSource: 'live' },
      }),
    )
    expect(liveStamp).toContain('>VERIFIED<')
    expect(liveStamp.match(/>pass</g)).toHaveLength(4)

    const bundledStamp = html(
      createElement(HubBlockRenderer, {
        block: { id: 'stamp-3', type: 'VerifiedStamp', props: { title: 'Done Gate & Proof Checks' } },
        liveData: { ...ACTIVE_LIVE_DATA, loopSource: 'bundled' },
      }),
    )
    expect(bundledStamp).not.toContain('>VERIFIED<')
    expect(bundledStamp).toContain('3/4 LIVE')
    expect(bundledStamp).toContain('19 bundled (live read unavailable)')
  })

  it('targets specific agents on AgentRoster Watch links and shows an honest empty state', () => {
    const populated = html(
      createElement(HubBlockRenderer, {
        block: { id: 'roster-1', type: 'AgentRoster', props: { title: 'Agents & Harnesses' } },
        liveData: ACTIVE_LIVE_DATA,
      }),
    )
    expect(populated).toContain('href="/chat?agent=builder"')
    expect(populated).toContain('href="/chat?agent=verifier%2Fv1"')

    const empty = html(
      createElement(HubBlockRenderer, {
        block: { id: 'roster-2', type: 'AgentRoster', props: { title: 'Agents & Harnesses' } },
        liveData: EMPTY_LIVE_DATA,
      }),
    )
    expect(empty).toContain('data-testid="agent-roster-empty"')
    expect(empty).toContain('No configured agents reported yet')
  })

  it('renders live, standby, and unverified badges honestly in InfraPulse', () => {
    const h = html(
      createElement(HubBlockRenderer, {
        block: { id: 'infra-1', type: 'InfraPulse', props: { title: 'Infrastructure' } },
        liveData: ACTIVE_LIVE_DATA,
      }),
    )
    expect(h).toContain('data-infra-status="live"')
    expect(h).toContain('data-infra-status="unverified"')
    expect(h).toContain('data-infra-status="standby"')
  })
})

describe('/agents density: AgentsActivityDeck idle collapse & page layout', () => {
  const NOW = Date.parse('2026-12-10T12:00:00Z')

  it('collapses secondary scenes into data-testid="agents-deck-idle" when idle, and expands when active', () => {
    const idleHtml = html(
      createElement(AgentsActivityDeck, {
        initial: [],
        poll: false,
        now: NOW,
        agents: ['builder', 'reviewer'],
      }),
    )
    expect(idleHtml).toContain('<details class="runs-deck-more" data-testid="agents-deck-idle">')
    expect(idleHtml).toContain('Live agent scenes')
    expect(idleHtml).toContain('all idle (2 agents sleeping)')
    expect(idleHtml).toContain('xr-atwork-card')

    const activeEvent: HubActivityEvent = {
      id: 'ev-1',
      at: '2026-12-10T11:59:00Z',
      kind: 'step_started',
      verb: 'running',
      agent: 'builder',
      peer: null,
      target: 'pr-review-loop',
      label: 'builder started build step',
      source: 'loop.run_steps',
      runId: 'run-1',
      nodeId: 'build',
      stepIndex: 0,
      taskId: null,
      factId: null,
      verdict: null,
      status: 'RUNNING',
      sha256: null,
      value: null,
      href: '/runs/run-1',
    }
    const activeHtml = html(
      createElement(AgentsActivityDeck, {
        initial: [activeEvent],
        poll: false,
        now: NOW,
        agents: ['builder', 'reviewer'],
      }),
    )
    expect(activeHtml).not.toContain('data-testid="agents-deck-idle"')
    expect(activeHtml).toContain('xr-atwork-card')
  })

  it('keeps AgentSheetForge as the 3rd top-bar tab (Profile Builder, ?view=builder) with the roster deck first in the Roster tab', () => {
    const page = src('src/app/agents/page.tsx')
    expect(page).toContain('<AgentsActivityDeck')
    expect(page).toContain('<AgentSheetForge')
    // No collapsed <details> builder on the page any more: the builder is a slot of AgentsStudioClient's tab.
    expect(page).not.toContain('agents-profile-builder')
    expect(page).not.toMatch(/<details[^>]*agents-profile-builder/)
    expect(page).toContain('roster={roster}')
    expect(page).toContain('builder={<AgentSheetForge')
    expect(page.indexOf('const roster = <AgentsActivityDeck')).toBeLessThan(page.indexOf('<AgentSheetForge'))
    const client = src('src/components/AgentsStudioClient.tsx')
    expect(client).toContain("{ id: 'builder' as const, label: 'Profile Builder' }")
    expect(client).toContain("mode === 'builder' && builder")
    expect(client).toContain('data-testid="agents-profile-builder"')
    expect(client.indexOf('data-testid="agents-roster-pane"')).toBeLessThan(client.indexOf('{roster}'))
  })
})

describe('Guardrails: zero hex literals, zero private leaks, zero RPG terminology in changed files', () => {
  const LEAK = new RegExp(
    ['/' + 'Users/', 'agent-' + 'notebook', '~/\\.her' + 'mes', 'hill' + '90\\.com', 'ts\\.n' + 'et', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJ' + 'on\\b'].join('|'),
  )
  const CHANGED_FILES = [
    'src/lib/tinker-data.ts',
    'src/components/studio/HubBlockRenderer.tsx',
    'src/components/interactions/decks.tsx',
    'src/app/agents/page.tsx',
  ]

  it('enforces zero hex literals, zero private leaks, and plain engineering naming', () => {
    for (const f of CHANGED_FILES) {
      const content = src(f)
      expect(content, `${f} hex literal check`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(LEAK.test(content), `${f} private leak check`).toBe(false)
      expect(content, `${f} RPG terminology check`).not.toMatch(/character sheet|dungeon|guild|\brpg\b|\bquest\b|bake-off|loadout/i)
    }
  })
})
