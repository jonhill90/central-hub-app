import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_AUTHOR_GRAPH,
  canonicalGraphFilename,
  extractSavedGraphFilename,
  toLoopEngineGraphV1,
} from '@/lib/graph-author'
import { buildAgentProfileData } from '@/components/agent-profiles/AgentProfileData'
import { AgentExperienceTab, normalizeBoxScoreRows } from '@/components/agent-profiles/AgentExperienceTab'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)

const BASE_AGENT = {
  id: 'builder',
  name: 'Builder',
  owner: 'platform',
  purpose: 'Implements scoped diffs.',
  preset: 'builder',
  status: 'ready',
  harness: 'Hermes',
  host: 'jumpbox.example.test',
  stats: {
    runs: { known: false, value: 0 },
  },
  sections: [],
  activity: [],
} as unknown as Parameters<typeof buildAgentProfileData>[0]

describe('W57-S1b: VisualGraphAuthor save vs launch filename parity', () => {
  it('canonicalizes graph filenames to match loop-engine slug rules', () => {
    expect(canonicalGraphFilename('Custom_Review Flow')).toBe('custom_review-flow.json')
    expect(canonicalGraphFilename('example.json')).toBe('example.json')
    expect(canonicalGraphFilename('  My Graph/v1  ')).toBe('my-graph-v1.json')
    expect(canonicalGraphFilename('   ')).toBe('authored-graph.json')
  })

  it('extracts the exact saved filename returned by POST /api/v1/graphs', () => {
    expect(extractSavedGraphFilename({ ok: true, filename: 'exact-name.json' }, 'fallback')).toBe('exact-name.json')
    expect(extractSavedGraphFilename({ ok: true, file: 'server-file.json' }, 'fallback')).toBe('server-file.json')
    expect(extractSavedGraphFilename({ ok: true, graph: { file: 'nested-file.json' } }, 'fallback')).toBe('nested-file.json')
    expect(extractSavedGraphFilename({ ok: true }, 'custom-review-flow')).toBe('custom-review-flow.json')
  })

  it('compiles loop-engine-graph/v1 with valid /v1 graph id while canonical filename avoids -v1.json', () => {
    const compiled = toLoopEngineGraphV1(DEFAULT_AUTHOR_GRAPH)
    expect(compiled.format).toBe('loop-engine-graph/v1')
    expect(compiled.graph).toBe('custom-review-flow/v1')
    expect(canonicalGraphFilename(DEFAULT_AUTHOR_GRAPH.id)).toBe('custom-review-flow.json')
  })

  it('wires exact returned filename into save and launch flow', () => {
    const route = readFileSync('src/app/api/v1/graphs/route.ts', 'utf8')
    expect(route).toContain('filename: requestedFilename')
    expect(route).toContain('extractSavedGraphFilename')

    const vga = readFileSync('src/components/VisualGraphAuthor.tsx', 'utf8')
    expect(vga).toContain('extractSavedGraphFilename(data, requestedFilename)')
    expect(vga).toContain('const filename = savedFilename ?? canonicalGraphFilename(graph.id)')
  })
})

describe('W57-S1b: AgentProfileData & AgentExperienceTab honest live mode', () => {
  it('gates all hardcoded sample fixtures strictly behind sampleMode === true', () => {
    const live = buildAgentProfileData(BASE_AGENT, [], false)
    expect(live.profileStats.ciPassRate.value).toBeNull()
    expect(live.profileStats.ciPassRate.sub).toBe('Unmeasured')
    expect(live.stats.ciPassRate).toBeNull()
    expect(live.experience.projects).toEqual([])
    expect(live.experience.boxScore).toEqual([])
    expect(live.experience.multiplier.factorLabel).toBe('Unmeasured')
    expect(live.experience.multiplier.tasksCompleted7d).toBe(0)
    expect(live.experience.antiResume).toEqual([])
    expect(live.experience.peerReviews).toEqual([])
    expect(live.org.approvalsInbox).toEqual([])
    expect(live.governance.reachabilityMatrix).toEqual([])
    expect(live.governance.egressAllowlist).toEqual([])
    expect(live.governance.preflightChecks.every((c) => c.status === 'untested')).toBe(true)

    const out = html(createElement(AgentExperienceTab, { profile: live, onSelectTab: () => {} }))
    expect(out).toContain('Unmeasured')
    expect(out).not.toContain('18 PRs merged')
    expect(out).not.toContain('98.4%')
    expect(out).not.toContain('3×')
    expect(out).not.toContain('Profile changes')
    expect(out).not.toContain('>100<')
    expect(out).not.toContain('>96<')
    expect(out).not.toContain('Treating skipped tests as passing')
  })

  it('preserves sample fixtures when sampleMode === true is explicitly enabled', () => {
    const sample = buildAgentProfileData(BASE_AGENT, [], true)
    expect(sample.profileStats.ciPassRate.value).toBe(98.4)
    expect(sample.experience.projects[0]?.prsMerged).toBe(18)
    expect(sample.experience.boxScore[0]?.claimedDone).toBe(100)
    expect(sample.experience.multiplier.factorLabel).toBe('3×')
    expect(sample.experience.antiResume.length).toBeGreaterThan(0)
    expect(sample.experience.peerReviews.length).toBeGreaterThan(0)
    expect(sample.org.approvalsInbox.length).toBeGreaterThan(0)
    expect(sample.governance.reachabilityMatrix.length).toBeGreaterThan(0)
    expect(sample.governance.egressAllowlist.length).toBeGreaterThan(0)
    expect(sample.governance.preflightChecks.some((c) => c.status === 'pass')).toBe(true)
  })

  it('wires AgentExperienceTab to both /api/v1/telemetry/roti and /api/v1/agents/box-score and parses loop-engine buckets', () => {
    const src = readFileSync('src/components/agent-profiles/AgentExperienceTab.tsx', 'utf8')
    expect(src).toContain("fetch('/api/v1/telemetry/roti'")
    expect(src).toContain('/api/v1/agents/box-score')
    expect(src).toContain('agent_id=')

    const parsed = normalizeBoxScoreRows({
      buckets: [
        {
          agent_id: 'builder',
          task_class: 'bugfix',
          sample_size: 52,
          claimed_done_count: 10,
          verified_done_count: 9,
          first_pass_ci_pct: 90,
          verifier_pass_pct: 95,
        },
      ],
      count: 1,
    })
    expect(parsed).toEqual([
      {
        taskClass: 'bugfix',
        claimedDone: 10,
        verifiedDone: 9,
        firstPassCiPct: 90,
        sampleSize: 52,
        verifierPassPct: 95,
        honestyGateCatches: 0,
      },
    ])
  })
})

describe('W57-S1b: Studio honest telemetry & hygiene guards', () => {
  it('removes stale fake strings from HubBlockRenderer', () => {
    const src = readFileSync('src/components/studio/HubBlockRenderer.tsx', 'utf8')
    expect(src).not.toContain('vps-host: 7/7 services active')
    expect(src).not.toContain('hub-mcp 37 tools · 19 loop playbooks')
    expect(src.replace(/const LEGACY_FAKE_SERIES = .*/, '')).not.toContain('c1:14, VPS:7, Proxmox:5, Edge:3')
    expect(src).not.toContain('conf: 96')
    expect(src).toContain('Waiting for live probe. No recent runs.')
    expect(src).not.toContain('PTY STANDBY')
  })

  it('allows expanding full Tech Tree node list in LiveFeatureWidgets', () => {
    const src = readFileSync('src/components/studio/LiveFeatureWidgets.tsx', 'utf8')
    expect(src).toContain('View full ${nodes.length}-node Tech Tree')
    expect(src).toContain('href="/harness"')
  })

  it('contains zero hex color literals and zero D-0013 leaks across touched files', () => {
    const files = [
      'src/lib/graph-author.ts',
      'src/app/api/v1/graphs/route.ts',
      'src/components/VisualGraphAuthor.tsx',
      'src/components/agent-profiles/AgentExperienceTab.tsx',
      'src/components/studio/LiveFeatureWidgets.tsx',
    ]
    const forbiddenTailnet = ['ts', 'net'].join('.')
    const forbiddenPrivate = ['hill90', 'com'].join('.')
    for (const f of files) {
      const content = readFileSync(f, 'utf8')
      expect(content, `${f} hex guard`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(content, `${f} D-0013 tailnet`).not.toContain(forbiddenTailnet)
      expect(content, `${f} D-0013 private domain`).not.toContain(forbiddenPrivate)
    }
  })
})
