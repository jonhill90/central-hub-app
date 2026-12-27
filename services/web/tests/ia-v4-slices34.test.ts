import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { API_SURFACE } from '@/lib/api-surface'
import { PageViewSwitcher, buildPageViewSearch } from '@/components/PageViewSwitcher'
import { parseArchitectureView } from '@/components/harness/SystemArchitectureClient'
import { isLegacyApiView, parseDeveloperView } from '@/lib/page-views'
import { parseLoopsView } from '@/components/LoopsWorkspaceClient'
import { SignalsRadar, parseSignalsTab } from '@/components/SignalsRadar'
import { PROFILE_THEME_PRESETS, ProfileClient } from '@/components/ProfileClient'
import { SIGNED_OFF } from '@/lib/viewer'
import { DSN, mockLoop } from './runs-fixture'

const jar = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === 'hub_session' && jar.value ? { name, value: jar.value } : undefined),
  }),
}))

const { default: HarnessPage } = await import('@/app/harness/page')
const { default: DeveloperApiPage } = await import('@/app/developer/api/page')
const { default: RunsPage } = await import('@/app/runs/page')
const { default: RunDetailPage } = await import('@/app/runs/[runId]/page')
const { default: LoopsPage } = await import('@/app/loops/page')
const { default: MemoriesPage } = await import('@/app/knowledge/memories/page')
const { default: SignalsPage } = await import('@/app/signals/page')

const SECRET = 'oidc-ia-v4-slices34-secret'
const TOKEN = 'loop-engine-slices34-token-0123456789'
const SITE = 'https://hub.example.com'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-ia-v4-s34-'))
writeFileSync(path.join(dir, 'client-secret'), SECRET)
writeFileSync(path.join(dir, 'token'), TOKEN)

const session = (groups: string[]) =>
  seal(
    { sub: 'u-admin', name: 'operator', groups, exp: Math.floor(Date.now() / 1000) + 600 },
    deriveKey({ issuer: 'https://sso.example.com/realms/lab', clientId: 'central-hub-app', secret: SECRET }, 'session'),
  )

const ENV_KEYS = [
  'HUB_AUTH',
  'HUB_OIDC_ISSUER',
  'HUB_OIDC_CLIENT_SECRET_FILE',
  'HUB_PUBLIC_URLS',
  'HUB_FACTS_DSN',
  'HUB_ALLOW_OPEN_DATA',
  'LOOP_ENGINE_API_URL',
  'LOOP_ENGINE_API_TOKEN_FILE',
]

describe('IA v4 Slices 3 & 4 — Architecture, Runs/Loops, Memories/Signals/Profile & Legacy Retirement', () => {
  afterEach(() => {
    for (const k of ENV_KEYS) delete process.env[k]
    jar.value = undefined
    vi.restoreAllMocks()
  })

  it('PageViewSwitcher serializes ?view= cleanly and renders WAI-ARIA tablist controls', () => {
    expect(buildPageViewSearch('', 'overview', 'overview')).toBe('')
    expect(buildPageViewSearch('?graph=saga-compensate.json&view=schedules', 'graphs', 'graphs')).toBe('?graph=saga-compensate.json')
    expect(buildPageViewSearch('?q=rag', 'sources', 'feed')).toBe('?q=rag&view=sources')

    expect(parseArchitectureView('c4')).toBe('c4')
    expect(parseArchitectureView('api')).toBe('overview')
    expect(isLegacyApiView('api')).toBe(true)
    expect(isLegacyApiView('openapi')).toBe(true)
    expect(isLegacyApiView('c4')).toBe(false)
    expect(parseDeveloperView('mcp')).toBe('mcp')
    expect(parseDeveloperView('tools')).toBe('mcp')
    expect(parseDeveloperView('rest')).toBe('rest')
    expect(parseDeveloperView(null)).toBe('rest')
    expect(parseArchitectureView('unknown')).toBe('overview')
    expect(parseLoopsView('schedules')).toBe('schedules')
    expect(parseLoopsView(null)).toBe('graphs')
    expect(parseSignalsTab('sources')).toBe('sources')
    expect(parseSignalsTab('')).toBe('feed')

    const switcherHtml = renderToStaticMarkup(
      createElement(PageViewSwitcher, {
        tabs: [
          { id: 'overview', label: 'Control-Plane & Seams', badge: 16 },
          { id: 'c4', label: 'C4 Model', badge: 3 },
        ],
        active: 'overview',
        onSelect: () => {},
        ariaLabel: 'Architecture views',
        idPrefix: 'arch',
        testId: 'arch-switcher',
      }),
    )
    expect(switcherHtml).toContain('role="tablist"')
    expect(switcherHtml).toContain('id="arch-tab-overview"')
    expect(switcherHtml).toContain('aria-selected="true"')
    expect(switcherHtml).toContain('tabindex="0"')
    expect(switcherHtml).toContain('tabindex="-1"')
  })

  it('/harness renders System Architecture with single-screen overview | c4 | api views', async () => {
    const overview = renderToStaticMarkup(await HarnessPage({ searchParams: Promise.resolve({}) }))
    expect(overview).toContain('System Architecture</h1>')
    expect(overview).toContain('data-testid="harness-control-plane"')
    expect(overview).toContain('data-testid="harness-seam-matrix"')
    expect(overview).not.toContain('data-testid="harness-c4"')
    expect(overview).not.toContain('data-testid="harness-api-contract"')

    const c4 = renderToStaticMarkup(await HarnessPage({ searchParams: Promise.resolve({ view: 'c4' }) }))
    expect(c4).toContain('data-testid="harness-c4"')
    expect(c4).not.toContain('data-testid="harness-control-plane"')

    // The Hub API contract left /harness: its old ?view=api link redirects to /developer/api.
    await expect(HarnessPage({ searchParams: Promise.resolve({ view: 'api' }) })).rejects.toMatchObject({ digest: expect.stringContaining('/developer/api') })
    expect(overview).not.toContain('Hub API Contract')
    expect(overview).toContain('href="/developer/api"')

    const dev = renderToStaticMarkup(await DeveloperApiPage({ searchParams: Promise.resolve({}) }))
    expect(dev).toContain('API &amp; Developer')
    expect(dev).toContain('data-testid="developer-api-contract"')
    expect(dev).toContain('data-testid="developer-api-scroll"')
    expect(dev.match(/data-api-op="/g)).toHaveLength(API_SURFACE.length)
    const mcp = renderToStaticMarkup(await DeveloperApiPage({ searchParams: Promise.resolve({ view: 'mcp' }) }))
    expect(mcp).toContain('data-testid="developer-mcp-tools"')
    expect(mcp.match(/data-mcp-tool="/g)).toHaveLength(39)
  })

  it('/runs strips duplicate ScheduledLoops & GraphCatalog and /runs/[runId] elevates RunActions above RunDetailActivityDeck', async () => {
    Object.assign(process.env, {
      HUB_AUTH: 'oidc',
      HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab',
      HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'),
      HUB_PUBLIC_URLS: SITE,
      HUB_FACTS_DSN: DSN,
      LOOP_ENGINE_API_URL: 'http://127.0.0.1:1',
    })
    jar.value = session(['lab-admins'])
    mockLoop()

    const runsHtml = renderToStaticMarkup(await RunsPage({ searchParams: Promise.resolve({}) }))
    expect(runsHtml).toContain('data-testid="runs-board"')
    expect(runsHtml).toContain('data-testid="runs-workflows-link"')
    for (const gone of ['Agent radar', 'Agent org chart', 'Verdict sorter', 'runs-loops-banner']) expect(runsHtml).not.toContain(gone)
    expect(runsHtml).not.toContain('Scheduled Workflows')
    expect(runsHtml).not.toContain('Loop Definitions (19)')

    const detailHtml = renderToStaticMarkup(await RunDetailPage({ params: Promise.resolve({ runId: 'r-paused' }) }))
    const actionsIdx = detailHtml.indexOf('Approve (YES)')
    const deckIdx = detailHtml.indexOf('data-deck="run"')
    expect(actionsIdx).toBeGreaterThan(0)
    expect(deckIdx).toBeGreaterThan(0)
    expect(actionsIdx).toBeLessThan(deckIdx)
  })

  it('/loops isolates Blueprints (?view=graphs) from Schedules (?view=schedules)', async () => {
    const graphsHtml = renderToStaticMarkup(await LoopsPage({ searchParams: Promise.resolve({}) }))
    expect(graphsHtml).toContain('data-testid="loops-view-switcher"')
    expect(graphsHtml).toContain('data-testid="loops-explorer"')
    expect(graphsHtml).not.toContain('id="sch-title"')

    const schedulesHtml = renderToStaticMarkup(await LoopsPage({ searchParams: Promise.resolve({ view: 'schedules' }) }))
    expect(schedulesHtml).toContain('id="sch-title"')
    expect(schedulesHtml).toContain('Scheduled Workflows')
    expect(schedulesHtml).not.toContain('data-testid="loops-explorer"')
  })

  it('/knowledge/memories replaces raw facts dump with compact count card + /facts link and shows recent-runs selector + lessons', async () => {
    const mock = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      if (req.url?.startsWith('/workbench/facts')) {
        res.end(
          JSON.stringify({
            total: 14,
            limit: 20,
            truncated: false,
            facts: [
              {
                fact_id: 'rf-0123456789abcdef',
                subject: 'svc:loop-engine',
                predicate: 'runs_on',
                object: 'c1',
                trust_grade: 'measured_live',
                evidence_kind: 'command_output',
                evidence_ref: 'probe-1',
                evidence_sha256: 'a'.repeat(64),
                valid_from: '2026-12-10T10:00:00Z',
                valid_to: null,
                supersedes_fact_id: null,
                source_run_id: null,
                actor: 'web:jon',
                recorded_at: '2026-12-10T10:00:00Z',
                superseded_at: null,
                superseded_by: null,
                active: true,
                source: 'runtime',
              },
            ],
          }),
        )
      } else if (req.url?.includes('/lessons')) {
        res.end(
          JSON.stringify({
            lessons: [
              {
                lesson_id: 'les-1',
                kind: 'verification',
                trigger: 'diff check failed',
                guidance: 'Run tsc before opening PR',
              },
            ],
          }),
        )
      } else {
        res.end(JSON.stringify({}))
      }
    })
    const base = await new Promise<string>((ok) =>
      mock.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${(mock.address() as AddressInfo).port}`)),
    )
    try {
      Object.assign(process.env, {
        HUB_AUTH: 'oidc',
        HUB_OIDC_ISSUER: 'https://sso.example.com/realms/lab',
        HUB_OIDC_CLIENT_SECRET_FILE: path.join(dir, 'client-secret'),
        HUB_PUBLIC_URLS: SITE,
        HUB_FACTS_DSN: DSN,
        LOOP_ENGINE_API_URL: base,
        LOOP_ENGINE_API_TOKEN_FILE: path.join(dir, 'token'),
      })
      jar.value = session(['lab-admins'])
      mockLoop()

      const memHtml = renderToStaticMarkup(await MemoriesPage({ searchParams: Promise.resolve({ run: 'r-delivered' }) }))
      expect(memHtml).toContain('data-testid="memories-facts-summary"')
      expect(memHtml).toContain('14 verified')
      expect(memHtml).toContain('Browse all verified facts → /facts')
      expect(memHtml).not.toContain('probe-1')
      expect(memHtml).toContain('data-testid="memories-recent-runs"')
      expect(memHtml).toContain('href="/knowledge/memories?run=r-delivered"')
      expect(memHtml).toContain('data-testid="memories-lesson-list"')
      expect(memHtml).toContain('Run tsc before opening PR')
    } finally {
      mock.closeAllConnections()
      mock.close()
    }
  })

  it('/signals splits ?view=feed (folded <details> offline catalog) and ?view=sources (Feed Sources + Add Source)', async () => {
    const feedHtml = renderToStaticMarkup(await SignalsPage({ searchParams: Promise.resolve({}) }))
    expect(feedHtml).toContain('data-testid="signals-view-switcher"')
    expect(feedHtml).toContain('<details class="card p-4" data-testid="signals-default-catalog">')
    expect(feedHtml).not.toContain('data-testid="signals-sources-panel"')

    const sourcesHtml = renderToStaticMarkup(await SignalsPage({ searchParams: Promise.resolve({ view: 'sources' }) }))
    expect(sourcesHtml).toContain('data-testid="signals-sources-panel"')
    expect(sourcesHtml).toContain('data-testid="add-source-form"')
  })

  it('/profile syncs all 11 current theme presets (Hill90 Dark first) and links to /connect/identity', () => {
    expect(PROFILE_THEME_PRESETS.map(([id]) => id)).toEqual(['hill90', 'hill90-light', 'catppuccin-mocha', 'catppuccin-latte', 'gruvbox', 'tokyo-night', 'nord', 'dracula', 'rose-pine', 'github-dark', 'github-light'])
    const html = renderToStaticMarkup(createElement(ProfileClient, { viewer: SIGNED_OFF }))
    expect(html).toContain('Manage SSO &amp; groups → /connect/identity')
    for (const [, label] of PROFILE_THEME_PRESETS) expect(html).toContain(label)
  })

  it('retires all 5 orphaned pre-0081 legacy components and 8 retired /harness clutter components with zero hex literals', () => {
    const retired = [
      'src/components/CommandCenter.tsx',
      'src/components/DashboardStudio.tsx',
      'src/components/ChatWorkspaceClient.tsx',
      'src/components/WorkBoardClient.tsx',
      'src/components/WorkBacklog.tsx',
      'src/components/HarnessCatalogClient.tsx',
      'src/components/LoopGraphGallery.tsx',
      'src/components/harness/HarnessLoopLab.tsx',
      'src/components/harness/AmberPipeline.tsx',
      'src/components/harness/LoopExplorable.tsx',
      'src/components/harness/ToolLoopGraph.tsx',
      'src/components/harness/CooldownRings.tsx',
      'src/components/harness/LoopTopologyGraph.tsx',
    ]
    for (const f of retired) expect(existsSync(f), f).toBe(false)

    const touched = [
      'src/components/PageViewSwitcher.tsx',
      'src/components/harness/SystemArchitectureClient.tsx',
      'src/components/LoopsWorkspaceClient.tsx',
      'src/components/SignalsRadar.tsx',
      'src/components/ProfileClient.tsx',
      'src/app/harness/page.tsx',
      'src/app/runs/page.tsx',
      'src/app/runs/[runId]/page.tsx',
      'src/app/loops/page.tsx',
      'src/app/knowledge/memories/page.tsx',
      'src/app/signals/page.tsx',
    ]
    for (const f of touched) expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})
