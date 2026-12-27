import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  XSignalRadarWidget,
  buildIngestPayload,
  countStrippedSanitizerItems,
  formatLicensePill,
  normalizeRadarItem,
  type XRadarItem,
} from '@/components/XSignalRadarWidget'
import {
  AgentTraceTimeline,
  buildTraceNodesFromRun,
  type AgentTraceNode,
} from '@/components/AgentTraceTimeline'
import { GET as radarGet } from '@/app/api/v1/radar/x/route'
import { POST as radarIngestPost } from '@/app/api/v1/radar/x/ingest/route'
import { POST as radarActionPost } from '@/app/api/v1/radar/x/[itemId]/action/route'
import type { RunEvent, RunStep } from '@/lib/hub'

const SAMPLE_ITEMS: XRadarItem[] = [
  {
    item_id: 'xr_sig_01',
    bucket: 'signal',
    score: 88,
    title: 'Open-source MIT sanitizer benchmark',
    summary: 'Deterministic prompt-injection filter for agent MCP tool outputs.',
    text: 'Open-source MIT sanitizer benchmark https://github.com/example/sanitizer',
    author: 'Ada',
    handle: 'ada_dev',
    url: 'https://x.com/ada_dev/status/123456',
    github_repos: [
      { repo: 'example/sanitizer', spdx: 'MIT', license_status: 'allowed', stars: 420 },
    ],
    license_status: 'allowed',
    overlap_matches: [],
    reasons: ['std0006_allowed_license', 'has_github_repo'],
    sanitizer_audit: {
      sanitized: true,
      stripped_directives: 2,
      stripped_tags: 1,
      stripped_zero_width: 0,
    },
    action: null,
    created_at: '2026-12-27T11:00:00Z',
  },
  {
    item_id: 'xr_ovl_02',
    bucket: 'overlap',
    score: 70,
    title: 'Hub-Brain SQLite recall note',
    summary: 'Matches an existing Hub-Brain subsystem.',
    text: 'Hub-Brain SQLite recall note',
    author: 'Grace',
    handle: 'grace_h',
    url: 'https://x.com/grace_h/status/654321',
    github_repos: [
      { repo: 'example/closed', spdx: 'SSPL-1.0', license_status: 'blocked' },
    ],
    license_status: 'blocked',
    overlap_matches: ['Hub-Brain Recall'],
    reasons: ['hub_brain_overlap'],
    sanitizer_audit: {
      sanitized: true,
      stripped_directives: 0,
      stripped_tags: 0,
      stripped_zero_width: 0,
    },
    action: null,
    created_at: '2026-12-27T11:01:00Z',
  },
  {
    item_id: 'xr_noi_03',
    bucket: 'noise',
    score: 12,
    title: 'Retweet to win giveaway',
    summary: 'Engagement bait promo.',
    text: 'Retweet to win giveaway',
    author: 'Promo',
    handle: 'promo_bot',
    url: 'https://x.com/promo_bot/status/999',
    github_repos: [],
    license_status: 'unknown',
    overlap_matches: [],
    reasons: ['noise_pattern:giveaway'],
    sanitizer_audit: {
      sanitized: true,
      stripped_directives: 0,
      stripped_tags: 0,
      stripped_zero_width: 0,
    },
    action: 'dismiss_noise',
    created_at: '2026-12-27T11:02:00Z',
  },
]

describe('W56-S1b: XSignalRadarWidget', () => {
  it('formats STD-0006 license pills cleanly', () => {
    expect(formatLicensePill({ spdx: 'MIT', license_status: 'allowed' })).toEqual({
      label: 'MIT · STD-0006 OK',
      tone: 'ok',
    })
    expect(formatLicensePill({ spdx: 'SSPL-1.0', license_status: 'blocked' })).toEqual({
      label: 'SSPL-1.0 · STD-0006 Blocked',
      tone: 'blocked',
    })
    expect(formatLicensePill({ spdx: null, license_status: 'unknown' })).toEqual({
      label: 'Unknown · STD-0006 Unknown',
      tone: 'unknown',
    })
  })

  it('counts stripped sanitizer items and builds ingest payloads', () => {
    expect(
      countStrippedSanitizerItems({ stripped_directives: 2, stripped_tags: 1, stripped_zero_width: 3 }),
    ).toBe(6)
    expect(buildIngestPayload('https://x.com/ada/status/42')).toEqual({
      url: 'https://x.com/ada/status/42',
      fetch_remote: true,
    })
    expect(buildIngestPayload('[{"url":"https://x.com/a/status/1"}]')).toEqual({
      bookmarks: [{ url: 'https://x.com/a/status/1' }],
    })
    expect(buildIngestPayload('plain engineering post')).toEqual({
      text: 'plain engineering post',
    })
  })

  it('normalizes raw backend payloads aligned with x_radar.py', () => {
    expect(normalizeRadarItem(null)).toBeNull()
    const item = normalizeRadarItem({
      item_id: 'xr_abc',
      bucket: 'signal',
      score: 91,
      title: 'Test',
      text: 'Body',
      sanitizer_audit: { sanitized: true, stripped_directives: 1, stripped_tags: 0, stripped_zero_width: 0 },
    })
    expect(item?.item_id).toBe('xr_abc')
    expect(item?.bucket).toBe('signal')
    expect(item?.sanitizer_audit.stripped_directives).toBe(1)
  })

  it('renders 3-bucket cards, STD-0006 pills, sanitizer badges, and 1-click actions', () => {
    const html = renderToStaticMarkup(
      createElement(XSignalRadarWidget, { title: 'X Signal Radar', initialItems: SAMPLE_ITEMS }),
    )
    expect(html).toContain('x-signal-radar-widget')
    expect(html).toContain('All (3)')
    expect(html).toContain('Signal (1)')
    expect(html).toContain('Already Built (1)')
    expect(html).toContain('Noise (1)')
    expect(html).toContain('MIT · STD-0006 OK')
    expect(html).toContain('SSPL-1.0 · STD-0006 Blocked')
    expect(html).toContain('Sanitized · 3 stripped')
    expect(html).toContain('Promote to Signal')
    expect(html).toContain('Copy Notebook Note')
    expect(html).toContain('Dismiss as Noise')
  })
})

describe('W56-S1b: AgentTraceTimeline', () => {
  it('builds nested trace nodes from RunStep and RunEvent records', () => {
    const steps: RunStep[] = [
      {
        step_index: 1,
        node_id: 'plan',
        round_num: 1,
        status: 'ok',
        verdict: 'PASS',
        tokens_in: 120,
        tokens_out: 45,
        receipt_sha256: 'abcdef1234567890',
        created_at: '2026-12-27T11:00:00Z',
      },
      {
        step_index: 2,
        node_id: 'approve_gate',
        round_num: 1,
        status: 'ok',
        verdict: 'BLOCKED',
        tokens_in: 80,
        tokens_out: 10,
        receipt_sha256: '123456abcdef7890',
        created_at: '2026-12-27T11:01:00Z',
      },
    ]
    const events: RunEvent[] = [
      {
        kind: 'tool_sanitized',
        node_id: 'plan',
        step_index: 1,
        created_at: '2026-12-27T11:00:30Z',
      },
      {
        kind: 'agent_handoff',
        node_id: 'verifier',
        step_index: null,
        created_at: '2026-12-27T11:02:00Z',
      },
    ]
    const nodes = buildTraceNodesFromRun(steps, events, [])
    expect(nodes.length).toBe(3)
    expect(nodes[0].children?.[0].status).toBe('sanitized')
    expect(nodes[1].approval?.state).toBe('required')
    expect(nodes[2].handoffTo).toBe('verifier')
  })

  it('renders collapsible spans, all status pills, handoff/approval badges, and zero drawers', () => {
    const nodes: AgentTraceNode[] = [
      {
        id: 'root',
        label: 'orchestrator',
        role: 'planner',
        status: 'running',
        toolName: 'hub_search',
        toolArgs: 'q="trust ledger"',
        handoffTo: 'builder',
        approval: { state: 'approved', label: 'verified' },
        sanitizedCount: 2,
        children: [
          { id: 'child-ok', label: 'build', status: 'completed' },
          { id: 'child-fail', label: 'lint', status: 'failed' },
          { id: 'child-san', label: 'fetch', status: 'sanitized' },
        ],
      },
    ]
    const html = renderToStaticMarkup(createElement(AgentTraceTimeline, { nodes }))
    expect(html).toContain('agent-trace-timeline')
    expect(html).toContain('trace-toggle-root')
    expect(html).toContain('trace-status-running')
    expect(html).toContain('trace-status-completed')
    expect(html).toContain('trace-status-failed')
    expect(html).toContain('trace-status-sanitized')
    expect(html).toContain('handoff → builder')
    expect(html).toContain('approval: verified')
    expect(html).toContain('2 sanitized')
    expect(html).not.toContain('drawer')
  })
})

describe('W56-S1b: Proxy route guards & CSS/D-0013 hygiene', () => {
  it('enforces action headers and validation on X Radar proxy routes', async () => {
    const prev = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    try {
      const getRes = await radarGet(new Request('http://localhost/api/v1/radar/x'))
      expect(getRes.status).toBe(503)

      const noHdr = await radarIngestPost(
        new Request('http://localhost/api/v1/radar/x/ingest', {
          method: 'POST',
          body: JSON.stringify({ text: 'hello' }),
        }),
      )
      expect(noHdr.status).toBe(403)

      const crossOriginIngest = await radarIngestPost(
        new Request('http://localhost/api/v1/radar/x/ingest', {
          method: 'POST',
          headers: {
            'x-central-hub-action': '1',
            origin: 'https://evil.example',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ text: 'hello' }),
        }),
      )
      expect(crossOriginIngest.status).toBe(403)

      const crossOriginAction = await radarActionPost(
        new Request('http://localhost/api/v1/radar/x/xr_1/action', {
          method: 'POST',
          headers: {
            'x-central-hub-action': '1',
            origin: 'https://evil.example',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ action: 'promote_signal' }),
        }),
        { params: Promise.resolve({ itemId: 'xr_1' }) },
      )
      expect(crossOriginAction.status).toBe(403)

      const badBody = await radarIngestPost(
        new Request('http://localhost/api/v1/radar/x/ingest', {
          method: 'POST',
          headers: {
            'x-central-hub-action': '1',
            origin: 'http://localhost',
            'content-type': 'application/json',
          },
          body: JSON.stringify({}),
        }),
      )
      expect(badBody.status).toBe(400)

      const badAction = await radarActionPost(
        new Request('http://localhost/api/v1/radar/x/xr_1/action', {
          method: 'POST',
          headers: {
            'x-central-hub-action': '1',
            origin: 'http://localhost',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ action: 'delete_all' }),
        }),
        { params: Promise.resolve({ itemId: 'xr_1' }) },
      )
      expect(badAction.status).toBe(400)
    } finally {
      if (prev !== undefined) process.env.LOOP_ENGINE_API_URL = prev
    }
  })

  it('contains zero hex color literals and zero private paths/hostnames', () => {
    const hexRe = /#[0-9a-fA-F]{3,8}\b/
    // Build private markers by concatenation so literals never appear in the public repo (D-0013).
    const leakPatterns = [
      '/' + 'Users' + '/j' + 'on',
      'pro' + 'file/' + 'Jo' + 'n',
      '10' + '0.12' + '7.',
      'hi' + 'll9' + '0.com',
    ]
    const files = [
      'src/components/XSignalRadarWidget.tsx',
      'src/components/AgentTraceTimeline.tsx',
      'src/app/api/v1/radar/x/route.ts',
      'src/app/api/v1/radar/x/ingest/route.ts',
      'src/app/api/v1/radar/x/[itemId]/action/route.ts',
    ]
    for (const rel of files) {
      const text = readFileSync(path.resolve(process.cwd(), rel), 'utf8')
      expect(hexRe.test(text), `hex literal found in ${rel}`).toBe(false)
      for (const pat of leakPatterns) {
        expect(text.toLowerCase().includes(pat.toLowerCase()), `D-0013 leak found in ${rel}`).toBe(false)
      }
    }
  })
})
