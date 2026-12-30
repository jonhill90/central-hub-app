// Spec 0081: Native workspace shell, 3-pane self-editor studio, live /work task manager, split-stage /chat,
// and composable Agent Profile Builder with real retrieval benchmark results.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  BLOCK_CATALOG,
  DEFAULT_NAV_GROUPS,
  DEFAULT_NAV_ITEMS,
  DEFAULT_PAGES,
  DEFAULT_WORKSPACE_DOC,
  deleteBlockById,
  duplicateBlockById,
  findBlockById,
  insertBlockInColumn,
  makeBlock,
  moveBlockById,
  updateBlockById,
} from '@/lib/hub-workspace-doc'
import {
  KNOWLEDGE_BENCHMARK_SUMMARY,
  KNOWLEDGE_METHODS,
  KNOWLEDGE_PROVE_IT_MATRIX,
  STARTER_AGENT_PROFILES,
} from '@/lib/agent-sheet-v1'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubWorkManager, type ManagedTask } from '@/components/studio/HubWorkManager'
import { AgentSheetForge } from '@/components/studio/AgentSheetForge'
import { HubPageView } from '@/components/studio/HubPageView'
import { TinkerChat } from '@/components/TinkerChat'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const LIVE_DATA: TinkerLiveData = {
  runningAgents: 1,
  configuredAgents: 4,
  openTasks: 2,
  chatThreads: 1,
  pendingApprovals: 0,
  systemStatus: 'All Go',
  systemDetail: 'c1 · VPS · Tailnet',
  factCount: 865,
  entityCount: 224,
  noteCount: 3313,
  loopCount: 19,
  agents: [{ id: 'builder', name: 'Builder', role: 'Code & PR execution', status: 'running' }],
  recentRuns: [{ id: 'run-1', graph: 'pr-review-loop', status: 'done', updatedAt: '2026-12-09T12:00:00Z' }],
  infraNodes: [{ name: 'c1 Kubernetes', kind: 'Cluster', status: 'live', detail: 'Argo CD · OpenBao', href: '/systems' }],
}

describe('HubWorkManager API wiring and rendering (spec 0081)', () => {
  const tasks: ManagedTask[] = [
    { id: 'task-1', title: 'Wire live task mutations', status: 'in_progress', wave: 'Wave 13', priority: 'P1', assignee: 'builder', source: 'api', version: 2 },
    { id: 'task-2', title: 'Review pending owner gate', status: 'blocked_owner', wave: 'Wave 13', priority: 'P0', assignee: 'Owner', source: 'backlog' },
  ]

  it('renders board columns, counts, and live vs offline sync badges honestly', () => {
    const live = html(createElement(HubWorkManager, { initialTasks: tasks, liveApi: true, canWrite: true }))
    expect(live).toContain('Tasks &amp; Projects')
    expect(live).toContain('Wire live task mutations')
    expect(live).toContain('Needs Decision')
    expect(live).toContain('data-testid="work-sync-mode">Live loop-engine</span>')
    const off = html(createElement(HubWorkManager, { initialTasks: tasks, liveApi: false, canWrite: false }))
    expect(off).toContain('data-testid="work-sync-mode">Local preview fallback</span>')
  })

  it('calls POST and PATCH /api/v1/workbench/tasks through send() with expected_version, rollback, wave labels, and 409 error notice', () => {
    const code = src('src/components/studio/HubWorkManager.tsx')
    expect(code).toContain("import { send, sentence } from '@/components/workbench-api'")
    expect(code).toContain("const API = '/api/v1/workbench/tasks'")
    expect(code).toContain("send<WorkTaskWrite>('POST', API, apiPayload)")
    expect(code).toContain("send<WorkTaskWrite>('PATCH', `${API}/${encodeURIComponent(id)}`, apiBody)")
    expect(code).toContain('expected_version: current.version')
    expect(code).toContain('apiBody.labels = [...nonWaveLabels, ...waveLabels]')
    expect(code).toContain('const previousSnapshot: ManagedTask')
    expect(code).toContain('restoreSnapshot()')
    expect(code).toContain('Could not reload latest task state after conflict')
    expect(code).toContain("reason === 'loop_control_not_configured'")
    expect(code).toContain("reason === 'loop_api_unreachable'")
    expect(code).toContain('res.status === 409')
  })
})

describe('Composable Agent Profile Builder & empirical benchmark matrix (spec 0081)', () => {
  it('uses plain engineering roles, Apache-2.0 license, and zero RPG/D&D terminology', () => {
    expect(STARTER_AGENT_PROFILES.map((p) => p.identity.role)).toEqual(['Researcher', 'Builder', 'Verifier', 'Knowledge Steward'])
    for (const p of STARTER_AGENT_PROFILES) {
      expect(p.schemaVersion).toBe('agent-profile/v1')
      expect(p.license).toBe('Apache-2.0')
      expect(p.guardrails.defaultDeny).toBe(true)
      expect(p.guardrails.maxConcurrentTasks).toBe(1)
    }
    const h = html(createElement(AgentSheetForge))
    expect(h).toContain('Composable Agent Profile Builder (v1)')
    expect(h).toContain('Apache-2.0 · Zero Lock-In')
    expect(h).toContain('Knowledge Benchmark Matrix')
    expect(h).not.toMatch(/character sheet|dungeon|guild|\brpg\b|\bquest\b|bake-off|loadout|devil's advocate/i)
    for (const f of [
      'src/lib/agent-sheet-v1.ts',
      'src/components/studio/AgentSheetForge.tsx',
      'src/lib/hub-workspace-doc.ts',
      '../../docs/specs/0081-native-workspace-studio-work-manager-and-agent-profiles.md',
    ]) {
      expect(src(f), f).not.toMatch(/bake-off|loadout|devil's advocate/i)
    }
  })

  it('records measured KT-01..KT-04 retrieval results including live Fact Graph with honest coverage notes and keeps Episodic Skills not tested', () => {
    expect(KNOWLEDGE_METHODS.map((k) => k.id)).toEqual(['fact-graph', 'obsidian-vault', 'hybrid-bm25-vector-rag', 'episodic-skills'])
    expect(KNOWLEDGE_PROVE_IT_MATRIX.map((r) => r.id)).toEqual(['KT-01', 'KT-02', 'KT-03', 'KT-04'])
    expect(KNOWLEDGE_PROVE_IT_MATRIX[0].results['fact-graph'].precisionAt5).toBe('R@5 0.29 / MRR 0.30 (3/8 in-graph)')
    expect(KNOWLEDGE_PROVE_IT_MATRIX[1].results['fact-graph'].precisionAt5).toBe('R@5 0.08 / MRR 0.25 (1/12 in-graph)')
    expect(KNOWLEDGE_PROVE_IT_MATRIX[2].results['fact-graph'].precisionAt5).toBe('R@5 0.13 / MRR 0.25 (1/6 in-graph)')
    expect(KNOWLEDGE_PROVE_IT_MATRIX[3].results['fact-graph'].precisionAt5).toBe('R@5 0.00 / MRR 0.00 (0/9 in-graph)')
    expect(KNOWLEDGE_PROVE_IT_MATRIX[0].results['obsidian-vault'].precisionAt5).toBe('R@5 0.79 / MRR 0.88')
    expect(KNOWLEDGE_PROVE_IT_MATRIX[0].results['hybrid-bm25-vector-rag'].precisionAt5).toBe('R@5 0.75 / MRR 0.81')
    expect(KNOWLEDGE_PROVE_IT_MATRIX[3].results['obsidian-vault'].precisionAt5).toBe('R@5 0.79 / MRR 1.00')
    expect(KNOWLEDGE_PROVE_IT_MATRIX[3].results['hybrid-bm25-vector-rag'].precisionAt5).toBe('R@5 0.67 / MRR 1.00')
    for (const row of KNOWLEDGE_PROVE_IT_MATRIX) {
      expect(row.status).toBe('measured')
      expect(row.results['fact-graph'].precisionAt5).not.toBe('not tested')
      expect(row.results['fact-graph'].medianLatencyMs).toBe('253 ms')
      expect(row.results['fact-graph'].tokensPerAnswer).toBe('4,252 tok avg')
      expect(row.results['fact-graph'].hallucinationRate).toBe('abstention 100% (4/4)')
      expect(row.results['episodic-skills'].precisionAt5).toBe('not tested')
    }
    const fg = KNOWLEDGE_BENCHMARK_SUMMARY.find((s) => s.method === 'fact-graph')
    expect(fg).toBeDefined()
    expect(fg?.status).toBe('measured')
    expect(fg?.recallAt5).toBe(0.125)
    expect(fg?.mrr).toBe(0.2)
    expect(fg?.inGraphMrr).toBe(0.8)
    expect(fg?.latencyMs).toBe(253)
    expect(fg?.tokensPerQuery).toBe(4252)
    expect(fg?.abstentionRate).toBe(1.0)
    expect(fg?.note).toContain('5/5 in-graph oracle hit')
    expect(fg?.note).toContain('0/30 repo docs ingested into public.facts')
    expect(fg?.note).toContain('schema split with ontology')
    const ep = KNOWLEDGE_BENCHMARK_SUMMARY.find((s) => s.method === 'episodic-skills')
    expect(ep?.status).toBe('not_tested')

    const forgeSrc = src('src/components/studio/AgentSheetForge.tsx')
    expect(forgeSrc).toContain('Fact Graph: 253ms / 4,252 tok (5.3x leaner) / R@5 0.125 / MRR 0.200 (0.800 in-graph) / 100% abstention')
    expect(forgeSrc).toContain('Markdown Vault: 1815ms / ~120k tok')
    expect(forgeSrc).toContain('BM25+Graph: 53ms / ~23k tok / 100% abstention')
    expect(forgeSrc).toContain('Episodic Skills: not tested')
  })
})

describe('Native Workspace Studio document tree & sync indicator (spec 0081)', () => {
  it('supports block creation, recursive column insertion, update, move, duplicate, and delete', () => {
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(6)
    expect(DEFAULT_NAV_GROUPS.map((g) => g.id)).toEqual(['integrations', 'knowledge', 'system'])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core').map((i) => i.href)).toEqual(['/', '/chat', '/screens', '/studio', '/runs', '/operations/approvals'])
    expect(DEFAULT_PAGES.map((p) => p.id)).toEqual(['home', 'studio-overview', 'studio-whiteboard'])
    expect(BLOCK_CATALOG.some((b) => b.type === 'AgentProfileBuilder')).toBe(true)

    const cols = makeBlock('Columns')
    const kpi = makeBlock('KpiStat')
    let tree = insertBlockInColumn([cols], cols.id, 0, kpi)
    expect(findBlockById(tree, kpi.id)?.type).toBe('KpiStat')
    tree = updateBlockById(tree, kpi.id, (b) => ({ ...b, props: { ...b.props, label: 'Updated KPI' } }))
    expect(findBlockById(tree, kpi.id)?.props.label).toBe('Updated KPI')
    tree = duplicateBlockById(tree, kpi.id)
    expect(tree[0].slots?.[0]).toHaveLength(2)
    const secondId = tree[0].slots![0][1].id
    tree = moveBlockById(tree, secondId, -1)
    expect(tree[0].slots?.[0][0].id).toBe(secondId)
    tree = deleteBlockById(tree, kpi.id)
    expect(findBlockById(tree, kpi.id)).toBeNull()
  })

  it('renders HubPageView with studio-sync badge when dashboard tabs are shown', () => {
    const h = html(createElement(HubPageView, { pageId: 'studio-overview', liveData: LIVE_DATA, showDashboardTabs: true, sync: { server: true, canWrite: true } }))
    expect(h).toContain('data-testid="studio-sync"')
    expect(h).toContain('Loading from c1…')
    expect(h).toContain('Edit in Studio')
  })
})

describe('TinkerChat split stage and action header (spec 0081)', () => {
  it('renders Stage and Focus controls, honours initialAgent, and uses zero external split dependencies', () => {
    const h = html(
      createElement(TinkerChat, {
        agents: [
          { id: 'builder', name: 'Builder', role: 'Code', model: 'claude-subscription', status: 'online' },
          { id: 'verifier', name: 'Verifier', role: 'Audit', model: 'codex-plus', status: 'idle' },
        ],
        initialAgent: 'verifier',
        liveControl: true,
      }),
    )
    const code0 = src('src/components/TinkerChat.tsx')
    expect(h).toContain('tkr-chat-shell')
    expect(h).toContain('Stage')
    expect(h).toContain('Focus')
    expect(h).toContain('Message Verifier…')
    // Default is Focus (full chat): no stage pane, no splitter, no noVNC placeholder; Live Stage is a 1-click toggle.
    expect(h).not.toContain('role="separator"')
    expect(h).not.toContain('noVNC viewport')
    expect(h).not.toContain('tkr-pane-stage')
    expect(h).toMatch(/tkr-seg-btn active"[^>]*><svg[^>]*>.*?<\/svg> Focus/)
    expect(h).toContain('tkr-pane-chat focused')
    expect(h).not.toContain('1:1 Agent Channels')
    expect(h).toContain('>Channels</span>')
    expect(h).toContain('>Direct Messages</span>')
    expect(h).toContain('New Channel')
    expect(h).toContain('New Chat')
    expect(code0.includes("useState<'focus' | 'stage'>('focus')")).toBe(true)
    const code = src('src/components/TinkerChat.tsx')
    expect(code).not.toContain('react-resizable-panels')
    expect(code).not.toContain('BlueprintProvider')
    expect(code).toContain("'X-Central-Hub-Action': '1'")
    expect(h).toContain('data-mobile-pane="chat"')
    expect(h).toContain('tkr-chat-mobile-bar')
    expect(h).toContain('role="group" aria-label="Chat view"')
    expect(h).toContain('aria-pressed="true"')
    expect(h).toContain('Stage')
    expect(h).toContain('Channels')
  })
})

describe('Mobile (390x844) and cross-page consistency polish', () => {
  it('hides the topbar theme switcher on <640px and exposes it in the mobile sidebar drawer', () => {
    const shell = src('src/components/Shell.tsx')
    const css = src('src/styles/tinker-v2.css')
    expect(shell).toContain('tkr-theme-desktop hidden sm:inline-flex')
    expect(shell).toContain('tkr-mobile-drawer-theme sm:hidden')
    expect(shell).toContain('tkr-studio-pill')
    expect(css).toContain('.tkr-theme-desktop')
    expect(css).toContain('.tkr-mobile-drawer-theme')
  })

  it('uses explicit semantic responsive grids across AgentSheetForge, HubWorkManager, and Home/Studio blocks', () => {
    const forge = html(createElement(AgentSheetForge))
    expect(forge).toContain('forge-role-grid')
    expect(forge).toContain('forge-main-grid')
    expect(forge).toContain('forge-budget-stats')
    expect(forge).toContain('forge-metrics-row')
    expect(forge).toContain('forge-km-grid')

    const work = html(createElement(HubWorkManager, { initialTasks: [] }))
    expect(work).toContain('work-filter-pills')
    expect(work).toContain('whitespace-nowrap')
    expect(work).toContain('work-board-grid')
    expect(work).toContain('work-board-col')

    const home = html(createElement(HubPageView, { pageId: 'home', liveData: LIVE_DATA }))
    expect(home).toContain('data-cols="4"')
    expect(home).toContain('hub-night-grid')
    expect(home).toContain('hub-team-grid')

    const css = src('src/styles/tinker-v2.css')
    expect(css).toContain('.hub-night-grid')
    expect(css).toContain('.hub-team-grid')
    expect(css).toContain('.forge-main-grid')
    expect(css).toContain('.forge-budget-stats')
    expect(css).toContain('.forge-metrics-row')
    expect(css).toContain('.work-board-grid')
    expect(css).toContain('scroll-snap-type: x mandatory;')
  })

  it('keeps horizontal tab strips scrollable without shrinking labels and prevents horizontal overflow', () => {
    const css = src('src/styles/tinker-v2.css')
    expect(css).toContain('.cx-nav a,')
    expect(css).toContain('flex: 0 0 auto;')
    expect(css).toContain('-webkit-line-clamp: 3;')
    expect(css).toContain('overflow-x: clip;')
  })
})

describe('Spec 0081 public-repo hygiene and locked runtime dependencies', () => {
  const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', '~/\\.hermes', 'hill90\\.com', 'ts\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b100\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'))
  const FILES = [
    'src/app/layout.tsx',
    'src/app/page.tsx',
    'src/app/studio/page.tsx',
    'src/app/work/page.tsx',
    'src/app/chat/page.tsx',
    'src/app/agents/page.tsx',
    'src/app/p/[slug]/page.tsx',
    'src/components/Shell.tsx',
    'src/components/CleanSidebarNav.tsx',
    'src/components/TinkerChat.tsx',
    'src/components/studio/AgentSheetForge.tsx',
    'src/components/studio/HubBlockRenderer.tsx',
    'src/components/studio/HubPageView.tsx',
    'src/components/studio/hub-icons.ts',
    'src/components/studio/HubInlineWidgetGrid.tsx',
    'src/components/studio/RightWidgetDrawer.tsx',
    'src/components/studio/HubWorkManager.tsx',
    'src/components/studio/HubWorkspaceProvider.tsx',
    'src/lib/agent-sheet-v1.ts',
    'src/lib/hub-workspace-doc.ts',
    'src/lib/tinker-data.ts',
    'src/styles/tinker-v2.css',
    '../../docs/specs/0081-native-workspace-studio-work-manager-and-agent-profiles.md',
  ]

  it('names no private host, IP, home path, or owner name, and keeps exact 9 locked runtime dependencies', () => {
    for (const f of FILES) {
      const content = src(f)
      expect(LEAK.test(content), f).toBe(false)
      if (f.startsWith('src/')) expect(content, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'openid-client', 'pg', 'react', 'react-dom', 'react-grid-layout', 'yaml',
    ])
    expect(pkg.devDependencies.tailwindcss).toBe('4.3.5')
    expect(pkg.devDependencies['@tailwindcss/postcss']).toBe('4.3.5')
  })
})
