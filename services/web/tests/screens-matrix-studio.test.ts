import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ScreenWallClient } from '@/components/ScreenWallClient'
import { paneStatus } from '@/components/ScreenMatrix'
import { StudioEditJobPanel, classifyDiff, type StudioEditJob } from '@/components/studio/StudioEditJobPanel'
import { probeScreenWall, readConfiguredScreens, type ScreenWallResponse } from '@/lib/screen-wall'

const four = {
  HUB_LIVE_SCREENS_JSON: JSON.stringify([
    { url: 'https://desk.example.test/vnc', label: 'Desk', mode: 'desktop' },
    { url: 'https://web.example.test/', label: 'Web', mode: 'browser' },
  ]),
  HUB_SCREEN_1_URL: 'https://t1.example.test/',
  HUB_SCREEN_1_LABEL: 'Shell one',
  HUB_SCREEN_1_MODE: 'terminal',
  HUB_SCREEN_2_URL: 'https://t2.example.test/',
  HUB_SCREEN_2_MODE: 'terminal',
}
const answering = (async () => new Response('ok', { status: 200 })) as typeof fetch
const render = (data: ScreenWallResponse, hubHost: string | null = 'hub.example.test') =>
  renderToStaticMarkup(createElement(ScreenWallClient, { initialData: data, hubHost }))

describe('configured screen feeds', () => {
  it('is empty by default', () => {
    expect(readConfiguredScreens({})).toEqual([])
  })

  it('merges the JSON list with the numbered variables, at most four', () => {
    const tiles = readConfiguredScreens({ ...four, HUB_SCREEN_3_URL: 'https://fifth.example.test/' })
    expect(tiles.map((t) => t.agentName)).toEqual(['Desk', 'Web', 'Shell one', 'Screen 4'])
    expect(tiles.map((t) => t.mode)).toEqual(['desktop', 'browser', 'terminal', 'terminal'])
  })

  it('reads CSV entries', () => {
    const tiles = readConfiguredScreens({ HUB_LIVE_SCREENS_JSON: 'https://a.example.test/,A,browser;https://b.example.test/,B,terminal' })
    expect(tiles.map((t) => [t.agentName, t.mode])).toEqual([['A', 'browser'], ['B', 'terminal']])
  })

  it('rejects unsafe URLs without probing or echoing them', async () => {
    const asked: string[] = []
    const wall = await probeScreenWall({
      env: {
        HUB_SCREEN_1_URL: 'javascript:alert(1)',
        HUB_SCREEN_2_URL: 'http://plain.example.test/',
        HUB_SCREEN_3_URL: 'https://user:pw@auth.example.test/',
        HUB_SCREEN_4_URL: 'data:text/html,x',
      },
      fetcher: (async (url) => {
        asked.push(String(url))
        return new Response('ok')
      }) as typeof fetch,
    })
    expect(asked).toEqual([])
    expect(wall.tiles.map((t) => [t.embedUrl, t.provenance, t.reason])).toEqual(
      Array(4).fill([null, 'offline', 'unsafe_embed_url']),
    )
    const out = render(wall)
    expect(out).not.toContain('<iframe')
    expect(out).not.toContain('javascript:')
  })
})

describe('provenance comes from the probe', () => {
  it('marks what answers as live with a latency and the rest offline', async () => {
    const wall = await probeScreenWall({
      env: four,
      fetcher: (async (url) => {
        const host = new URL(String(url)).hostname
        if (host.startsWith('web.')) throw new TypeError('connect refused')
        if (host.startsWith('t1.')) return new Response('', { status: 502 })
        return new Response('', { status: host.startsWith('t2.') ? 401 : 200 })
      }) as typeof fetch,
    })
    expect(wall.tiles.map((t) => t.provenance)).toEqual(['measured_live', 'offline', 'offline', 'measured_live'])
    expect(wall.tiles.map((t) => typeof t.latencyMs)).toEqual(['number', 'undefined', 'undefined', 'number'])
    expect(wall.tiles[2].reason).toBe('embed_http_502')
    expect(wall.status).toBe('degraded')
  })

  it('probes loop-engine embed URLs too and sends them no bearer token', async () => {
    const headers: unknown[] = []
    const wall = await probeScreenWall({
      env: { LOOP_ENGINE_API_URL: 'https://loop.example.test', LOOP_ENGINE_API_TOKEN: 'test-token-123456' },
      fetcher: (async (url, init) => {
        const u = String(url)
        if (u.endsWith('/api/v1/packs/widgets')) {
          return Response.json({ packs: [{ id: 'neko-browser', sessions: [{ id: 's1', active: true, measured: true, embed_url: 'https://dead.example.test/' }] }] })
        }
        if (u.startsWith('https://dead.')) {
          headers.push(init?.headers)
          throw new TypeError('down')
        }
        return new Response('', { status: 404 })
      }) as typeof fetch,
    })
    expect(wall.tiles.find((t) => t.providerPack === 'neko-browser')?.provenance).toBe('offline')
    expect(headers).toEqual([undefined])
  })

  it('stops calling an old measurement live', () => {
    const tile = readConfiguredScreens(four)[0]
    const live = { ...tile, provenance: 'measured_live' as const, latencyMs: 42 }
    const at = '2026-12-28T00:00:00Z'
    expect(paneStatus(live, at, Date.parse(at) + 1000).label).toBe('Live · 42ms')
    expect(paneStatus(live, at, Date.parse(at) + 120_000).label).toBe('Stale · 120s')
  })
})

describe('2x2 matrix', () => {
  it('is the default with four live feeds and frames each one in place, locked', async () => {
    const out = render(await probeScreenWall({ env: four, fetcher: answering }))
    expect(out).toContain('data-layout="matrix"')
    expect(out.match(/<iframe/g)).toHaveLength(4)
    expect(out.match(/sandbox="allow-same-origin allow-scripts allow-forms allow-pointer-lock allow-modals"/g)).toHaveLength(4)
    expect(out.match(/allow="clipboard-read; clipboard-write"/g)).toHaveLength(4)
    expect(out.match(/data-testid="screen-guard-tile-env-/g)).toHaveLength(4)
    expect(out).not.toContain('data-testid="screen-wall-focus"')
  })

  it('never frames the hub itself', async () => {
    const wall = await probeScreenWall({ env: four, fetcher: answering })
    const out = render(wall, 'desk.example.test')
    expect(out.match(/<iframe/g)).toHaveLength(3)
    expect(out).not.toContain('src="https://desk.example.test/vnc"')
  })
})

describe('remote Studio edit panel', () => {
  const base: StudioEditJob = { jobId: 'hj-1234abcd', status: 'queued', startedAt: 1000 }
  const panel = (job: StudioEditJob, workersOnline: number | null = 1) =>
    renderToStaticMarkup(
      createElement(StudioEditJobPanel, { job, now: 13_000, workersOnline, onCopyDiff() {}, onFollowUp() {}, onDismiss() {} }),
    )

  it('shows the stage, elapsed time and a missing worker', () => {
    const out = panel(base, 0)
    expect(out).toContain('aria-current="step">Queued<')
    expect(out).toContain('12s')
    expect(out).toContain('No Antigravity worker is online')
    expect(panel(base, 1)).not.toContain('No Antigravity worker')
    expect(panel({ ...base, status: 'running', workerId: 'box-studio' })).toContain('Claimed by box-studio')
  })

  it('renders the returned diff with its actions', () => {
    const diff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n'
    const out = panel({ ...base, status: 'completed', endedAt: 5000, diff, prUrl: 'https://github.com/o/r/pull/1' })
    for (const text of ['data-line="add">+new<', 'data-line="del">-old<', 'data-line="hunk"', 'Open PR', 'Copy Diff', 'Start Follow-up Edit', '4s']) {
      expect(out).toContain(text)
    }
    expect(classifyDiff(diff).map((l) => l.kind)).toEqual(['file', 'file', 'file', 'hunk', 'del', 'add'])
  })

  it('shows the worker error and no PR button when the job failed', () => {
    const out = panel({ ...base, status: 'failed', endedAt: 2000, error: 'agy exited 1' })
    expect(out).toContain('agy exited 1')
    expect(out).not.toContain('Open PR')
    expect(out).not.toContain('Copy Diff')
  })
})
