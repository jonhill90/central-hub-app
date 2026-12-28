import { describe, expect, it, vi, afterEach } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  AgentAboutWidget,
  AgentActivityWidget,
  AgentConfigWidget,
  AgentContextRotWidget,
  AgentNowWidget,
  AgentOrgChartWidget,
  AgentProfileDataContext,
  AgentReachabilityWidget,
  AgentRoleKpisWidget,
  AgentSkillsWidget,
  AgentTasksWidget,
  type AgentProfileWidgetContextValue,
} from '@/components/agent-profiles/AgentProfileWidgets'
import { buildAgentProfileData } from '@/components/agent-profiles/AgentProfileData'
import type { AgentCharacter } from '@/lib/agent-character'
import type { LiveTelemetryResponse } from '@/app/api/v1/agents/live-telemetry/route'

const src = (p: string) => readFileSync(p, 'utf8')

const SAMPLE_CHAR: AgentCharacter = {
  id: 'builder',
  name: 'Builder',
  role: 'Principal Implementation Agent',
  purpose: 'Ships verified code in isolated worktrees.',
  owner: 'Platform',
  stats: { runs: { value: '0', known: false }, passRate: { value: '—', known: false } },
  activity: [],
  sections: [],
} as unknown as AgentCharacter

const CONNECTED_TELEMETRY: LiveTelemetryResponse = {
  measuredAt: '2026-12-27T05:15:00.000Z',
  codexbar: {
    status: 'measured',
    codex: { status: 'measured', sessionPct: 80, weeklyPct: 70 },
    claude: { status: 'measured', sessionPct: 60, weeklyPct: 50 },
    antigravity: {
      status: 'measured',
      gemini5hPct: 75,
      geminiWeeklyPct: 65,
      claudeGpt5hPct: 55,
      claudeGptWeeklyPct: 45,
    },
    grok: { status: 'unmeasured', weeklyPct: null },
  },
  rex: { status: 'measured', windowCount: 2 },
  loopEngine: { status: 'connected', httpStatus: 200, latencyMs: 14, configured: true },
  summary: {
    quotaHeadroomPct: 68,
    activeRexWindows: 2,
    loopEngineStatus: 'connected',
    connectedSources: 3,
    unmeasuredCount: 0,
  },
}

function renderWidgets(mode: 'live' | 'mock', telemetry: LiveTelemetryResponse | null) {
  const profile = buildAgentProfileData(SAMPLE_CHAR, [], mode === 'mock')
  const ctx: AgentProfileWidgetContextValue = {
    profile,
    bio: 'Mock bio for dev preview',
    stopState: 'running',
    avgFollowRate: 92,
    dataMode: mode,
    liveTelemetry: telemetry,
  }
  const tree = createElement(
    AgentProfileDataContext.Provider,
    { value: ctx },
    createElement(AgentAboutWidget, { agentId: 'builder' }),
    createElement(AgentRoleKpisWidget, { agentId: 'builder' }),
    createElement(AgentNowWidget, { agentId: 'builder' }),
    createElement(AgentTasksWidget, { agentId: 'builder' }),
    createElement(AgentSkillsWidget, { agentId: 'builder' }),
    createElement(AgentConfigWidget, { agentId: 'builder' }),
    createElement(AgentActivityWidget, { agentId: 'builder' }),
    createElement(AgentOrgChartWidget, { agentId: 'builder' }),
    createElement(AgentReachabilityWidget, { agentId: 'builder' }),
    createElement(AgentContextRotWidget, { agentId: 'builder' }),
  )
  return renderToStaticMarkup(tree)
}

describe('W48-S1b /agents/[agent] Live cleanup & Loop Engine Health', () => {
  const prevEnv = { ...process.env }

  afterEach(() => {
    vi.restoreAllMocks()
    process.env = { ...prevEnv }
  })

  it('removes redundant Customize tab and duplicate Edit Layout button', () => {
    const gallery = src('src/components/agent-profiles/AgentProfileGallery.tsx')
    const bento = src('src/components/agent-profiles/AgentBentoTabs.tsx')
    const data = src('src/components/agent-profiles/AgentProfileData.ts')

    expect(gallery).not.toContain("{ id: 'customize', label: 'Customize' }")
    expect(gallery).not.toContain("selectTab('customize')")
    expect(bento).not.toContain('Edit Layout')
    expect(bento).not.toContain('agent-overview-edit-btn')
    expect(bento).not.toContain('key="customize"')
    expect(bento).toContain("dataMode: dataMode ?? 'live'")
    expect(data).not.toContain("| 'customize'")
  })

  it('shows zero fake W24-S1/142 tasks/mock activity strings in Live mode and renders live telemetry', () => {
    const html = renderWidgets('live', CONNECTED_TELEMETRY)

    expect(html).not.toContain('W24-S1')
    expect(html).not.toContain('142 tasks')
    expect(html).not.toContain('14d streak')
    expect(html).not.toContain('Merged read-only connector tools')
    expect(html).not.toContain('Lane 1')
    expect(html).not.toContain('compactions')
    expect(html).not.toContain('no local probe')

    expect(html).toContain('Loop Engine Health')
    expect(html).toContain('Connected')
    expect(html).toContain('HTTP 200 · 14ms')
    expect(html).toContain('68%')
    expect(html).toContain('2 Rex windows observed')
    expect(html).toContain('No live activity recorded yet.')
  })

  it('keeps sample data available when Dev Mock mode is explicitly selected', () => {
    const html = renderWidgets('mock', CONNECTED_TELEMETRY)

    expect(html).toContain('W24-S1')
    expect(html).toContain('142 tasks')
    expect(html).toContain('14d streak')
    expect(html).toContain('Merged read-only connector tools')
    expect(html).toContain('Lane 1')
    expect(html).toContain('compactions')
  })

  it('probes LOOP_ENGINE_API_URL/healthz server-side with Bearer token and never leaks token', async () => {
    const secretToken = 'test-loop-engine-bearer-secret-12345'
    process.env.LOOP_ENGINE_API_URL = 'https://loop.example.test'
    process.env.LOOP_ENGINE_API_TOKEN = secretToken
    delete process.env.LOOP_ENGINE_API_TOKEN_FILE

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ status: 'ok', live_enabled: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )

    const { GET } = await import('@/app/api/v1/agents/live-telemetry/route')
    const res = await GET()
    const raw = await res.text()
    const body = JSON.parse(raw) as LiveTelemetryResponse

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [calledUrl, calledInit] = fetchSpy.mock.calls[0]
    expect(calledUrl).toBe('https://loop.example.test/healthz')
    expect((calledInit?.headers as Record<string, string>)?.authorization).toBe(`Bearer ${secretToken}`)
    expect(raw).not.toContain(secretToken)
    expect(body.loopEngine.status).toBe('connected')
    expect(body.loopEngine.httpStatus).toBe(200)
    expect(body.loopEngine.configured).toBe(true)
    expect(typeof body.loopEngine.latencyMs).toBe('number')
  }, 20_000) // renders a whole page; took ~4.8s of the default 5s on a loaded machine

  it('does not fall back to 142 runsCount in Live mode and gates Work tab behind Dev Mock', () => {
    const dataSrc = src('src/components/agent-profiles/AgentProfileData.ts')
    expect(dataSrc).not.toMatch(/runs\.known \? Number\(c\.stats\.runs\.value\) \|\| 142 : 142/)
    const bentoSrc = src('src/components/agent-profiles/AgentBentoTabs.tsx')
    expect(bentoSrc).toMatch(/if \(tab === 'work'\) \{\s*if \(dataMode !== 'mock'\)/)
  })

  it('keeps zero hex color literals in modified source files', () => {
    for (const file of [
      'src/components/agent-profiles/AgentProfileGallery.tsx',
      'src/components/agent-profiles/AgentBentoTabs.tsx',
      'src/components/agent-profiles/AgentProfileWidgets.tsx',
      'src/app/api/v1/agents/live-telemetry/route.ts',
    ]) {
      expect(src(file), file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})
