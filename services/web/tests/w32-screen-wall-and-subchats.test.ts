import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  probeScreenWall,
  probeSubagentChatFeed,
  scrubSecrets,
  type ScreenWallResponse,
  type SubagentChatFeedResponse,
} from '@/lib/screen-wall'
import { ScreenWallClient } from '@/components/ScreenWallClient'
import { SubagentChatFeed } from '@/components/SubagentChatFeed'

describe('scrubSecrets', () => {
  it('redacts bearer tokens, API keys, JWTs, private keys, and secret env values', () => {
    const input = [
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig123456789',
      'OPENAI_API_KEY=sk-proj1234567890abcdef',
      'GH=ghp_1234567890abcdefghij',
      'DB_PASSWORD="super-secret-password"',
      ['-----', 'BEGIN RSA ', 'PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----', 'END RSA ', 'PRIVATE KEY-----'].join(''),
    ].join('\n')

    const out = scrubSecrets(input)
    expect(out).not.toContain('sig123456789')
    expect(out).not.toContain('sk-proj1234567890abcdef')
    expect(out).not.toContain('ghp_1234567890abcdefghij')
    expect(out).not.toContain('super-secret-password')
    expect(out).not.toContain('MIIEowIBAAKCAQEA')
    expect(out).toContain('Bearer [REDACTED]')
    expect(out).toContain('[REDACTED_PRIVATE_KEY]')
    expect(out).toContain('DB_PASSWORD=[REDACTED]')
  })
  it('redacts JSON-formatted credentials', () => {
    const input = '{"password":"my-json-pass","apiKey":"abc123xyz","access_token":"tok_999"}'
    const out = scrubSecrets(input)
    expect(out).not.toContain('my-json-pass')
    expect(out).not.toContain('abc123xyz')
    expect(out).not.toContain('tok_999')
    expect(out).toContain('"password":"[REDACTED]"')
    expect(out).toContain('"apiKey":"[REDACTED]"')
    expect(out).toContain('"access_token":"[REDACTED]"')
  })

  it('scrubs tile reason and never emits live when measured is false or string "false"', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: 'cli_available',
          measured: false,
          reason: 'auth failed: {"token":"secret-tok"}',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const wall = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test' },
      fetcher: mockFetch,
    })
    expect(wall.tiles[0].status).toBe('unmeasured')
    expect(wall.tiles[0].provenance).toBe('unmeasured')
    expect(wall.tiles[0].reason).not.toContain('secret-tok')
    expect(wall.tiles[0].reason).toContain('[REDACTED]')
  })

  it('treats string measured: "false" as unmeasured in subagent feed and scrubs stream id', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          measured: 'false',
          conversations: [
            {
              id: 'sub-Bearer abcdefghijklmnop',
              parent_agent_id: 'orchestrator',
              title: 'Child',
              status: 'running',
              messages: [],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const feed = await probeSubagentChatFeed({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test' },
      fetcher: mockFetch,
    })
    expect(feed.streams[0].provenance).toBe('unmeasured')
    expect(feed.streams[0].status).toBe('unmeasured')
    expect(feed.streams[0].id).not.toContain('abcdefghijklmnop')
    expect(feed.streams[0].id).toContain('Bearer [REDACTED]')
  })
})

describe('probeScreenWall', () => {
  it('degrades gracefully to empty offline state when LOOP_ENGINE_API_URL is unset', async () => {
    const wall = await probeScreenWall({ env: {} })
    expect(wall.status).toBe('offline')
    expect(wall.provenance_summary.measured_live).toBe(0)
    expect(wall.total).toBe(0)
    expect(wall.tiles).toEqual([])
    expect(wall.reason).toBe('loop_control_not_configured')
  })

  it('treats fresh live_telemetry as live/measured_live even when local status is not_connected', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          harness: 'antigravity',
          status: 'not_connected',
          measured: false,
          live_telemetry: {
            age_seconds: 57,
            fresh: true,
            latency_ms: 229,
            pack_id: 'antigravity',
            source: 'workstation-probe',
            status: 'live',
            summary: 'agy CLI ready (1.6.4)',
            worker_id: 'agent-box-1',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const wall = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test' },
      fetcher: mockFetch,
    })
    expect(wall.tiles).toHaveLength(1)
    expect(wall.tiles[0].id).toBe('tile-agy-terminal')
    expect(wall.tiles[0].status).toBe('live')
    expect(wall.tiles[0].provenance).toBe('measured_live')
    expect(wall.tiles[0].laneLabel).toBe('agent-box-1')
    expect(wall.tiles[0].host).toBe('agent-box-1')
    expect(wall.tiles[0].previewLines.join(' ')).toContain('agy CLI ready (1.6.4)')
    expect(wall.tiles[0].previewLines.join(' ')).toContain('229ms')
    expect(wall.tiles[0].previewLines.join(' ')).toContain('57s')
  })

  it('returns empty tiles when live_telemetry is stale and status is not_connected', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          harness: 'antigravity',
          status: 'not_connected',
          measured: false,
          live_telemetry: {
            age_seconds: 900,
            fresh: false,
            latency_ms: 229,
            pack_id: 'antigravity',
            source: 'workstation-probe',
            status: 'live',
            summary: 'agy CLI ready (1.6.4)',
            worker_id: 'agent-box-1',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const wall = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test' },
      fetcher: mockFetch,
    })
    expect(wall.tiles).toEqual([])
  })

  it('scrubs secrets from live_telemetry worker_id and summary', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          harness: 'antigravity',
          status: 'not_connected',
          measured: false,
          live_telemetry: {
            age_seconds: 12,
            fresh: true,
            latency_ms: 88,
            pack_id: 'antigravity',
            source: 'workstation-probe',
            status: 'live',
            summary: 'ok Bearer secret-tok-1234567890 sk-ant-FAKE1234567890123456',
            worker_id: 'agent-box-Bearer secret-tok-1234567890',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const wall = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test' },
      fetcher: mockFetch,
    })
    expect(wall.tiles).toHaveLength(1)
    const tile = wall.tiles[0]
    expect(tile.laneLabel).not.toContain('secret-tok-1234567890')
    expect(tile.host).not.toContain('secret-tok-1234567890')
    expect(tile.laneLabel).toContain('[REDACTED]')
    const preview = tile.previewLines.join(' ')
    expect(preview).not.toContain('secret-tok-1234567890')
    expect(preview).not.toContain('sk-ant-FAKE1234567890123456')
    expect(preview).toContain('[REDACTED]')
  })

  it('keeps connected/unmeasured status when live_telemetry is stale', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          harness: 'antigravity',
          status: 'connected',
          measured: false,
          live_telemetry: {
            age_seconds: 900,
            fresh: false,
            latency_ms: 120,
            pack_id: 'antigravity',
            source: 'workstation-probe',
            status: 'live',
            summary: 'agy CLI ready (1.6.4)',
            worker_id: 'agent-box-1',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const wall = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test' },
      fetcher: mockFetch,
    })
    expect(wall.tiles).toHaveLength(1)
    expect(wall.tiles[0].status).toBe('unmeasured')
    expect(wall.tiles[0].provenance).toBe('unmeasured')
  })

  it('forwards server-side bearer token to loop-engine and marks measured_live', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'w32-tok-'))
    const tokFile = join(dir, 'token')
    writeFileSync(tokFile, 'unit-test-token\n', 'utf8')
    try {
      const seenHeaders: Array<string | null> = []
      const mockFetch: typeof fetch = async (_url, init) => {
        const h = new Headers(init?.headers)
        seenHeaders.push(h.get('authorization'))
        return new Response(
          JSON.stringify({
            status: 'connected',
            measured: true,
            usage: { summary: 'token leak sk-proj1234567890abcdef' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      const wall = await probeScreenWall({
        env: { LOOP_ENGINE_API_URL: 'https://loop.example.test', LOOP_ENGINE_API_TOKEN_FILE: tokFile },
        fetcher: mockFetch,
      })
      expect(wall.provenance_summary.measured_live).toBe(1)
      expect(wall.tiles[0].host).toBe('loop-engine')
      expect(wall.tiles[0].previewLines.join(' ')).not.toContain('sk-proj1234567890abcdef')
      expect(wall.tiles[0].previewLines.join(' ')).toContain('[REDACTED_API_KEY]')
      expect(seenHeaders[0]).toBe('Bearer unit-test-token')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('probeSubagentChatFeed', () => {
  it('degrades gracefully when LOOP_ENGINE_API_URL is unset', async () => {
    const feed = await probeSubagentChatFeed({ env: {} })
    expect(feed.status).toBe('offline')
    expect(feed.count).toBe(0)
    expect(feed.reason).toBe('loop_control_not_configured')
  })

  it('scrubs transcript messages and filters by agent id', async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          measured: true,
          conversations: [
            {
              id: 'sub-1',
              parent_agent_id: 'orchestrator',
              title: 'Builder Child',
              source: 'acpx',
              status: 'running',
              messages: [
                { id: 'm1', role: 'assistant', author: 'builder', text: 'Bearer abcdefghijklmnop' },
              ],
            },
            {
              id: 'sub-2',
              parent_agent_id: 'reviewer',
              title: 'Other Child',
              source: 'agy',
              status: 'idle',
              messages: [],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    const feed = await probeSubagentChatFeed({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test' },
      fetcher: mockFetch,
      agent: 'orchestrator',
    })
    expect(feed.count).toBe(1)
    expect(feed.streams[0].id).toBe('sub-1')
    expect(feed.streams[0].messages[0].text).toBe('Bearer [REDACTED]')
  })
})

describe('SSR markup for ScreenWallClient and SubagentChatFeed', () => {
  it('renders tile grid, provenance summary, and view-only badge', () => {
    const data: ScreenWallResponse = {
      status: 'offline',
      measured_at: '2026-12-26T00:00:00Z',
      provenance_summary: { measured_live: 0, offline: 1, unmeasured: 0 },
      total: 1,
      tiles: [
        {
          id: 'tile-1',
          agentId: 'orchestrator',
          agentName: 'Orchestrator',
          role: 'Coordinator',
          laneLabel: 'agy-main',
          sourceKind: 'terminal_pty',
          status: 'offline',
          provenance: 'offline',
          controlMode: 'view_only',
          host: 'loop.example.test',
          target: 'pty/1',
          contextFillPct: null,
          previewLines: ['offline'],
          lastUpdated: null,
        },
      ],
    }
    const html = renderToStaticMarkup(createElement(ScreenWallClient, { initialData: data }))
    expect(html).toContain('Screen Wall')
    expect(html).toContain('view-only')
    expect(html).toContain('data-testid="screen-wall-grid"')
    expect(html).toContain('data-testid="screen-wall-focus"')
  })

  it('renders SubagentChatFeed streams cleanly', () => {
    const data: SubagentChatFeedResponse = {
      status: 'ok',
      measured_at: '2026-12-26T00:00:00Z',
      provenance_summary: { measured_live: 1, offline: 0, unmeasured: 0 },
      count: 1,
      streams: [
        {
          id: 'sub-1',
          parentAgentId: 'orchestrator',
          parentAgentName: 'Orchestrator',
          subagentName: 'Builder Child',
          source: 'acpx',
          status: 'running',
          provenance: 'measured_live',
          model: 'test-model',
          updatedAt: null,
          messageCount: 1,
          messages: [{ id: 'm1', role: 'assistant', author: 'builder', timestamp: null, text: 'hello' }],
        },
      ],
    }
    const html = renderToStaticMarkup(createElement(SubagentChatFeed, { initialData: data }))
    expect(html).toContain('Subagent &amp; acpx streams (1)')
    expect(html).toContain('Builder Child')
    expect(html).toContain('measured_live')
  })
})
