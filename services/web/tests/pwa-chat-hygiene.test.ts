import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { existsSync, readFileSync } from 'node:fs'
import manifest from '@/app/manifest'
import { metadata, viewport } from '@/app/layout'
import { isPublic } from '@/lib/auth/guard'
import {
  CHAT_SURFACE_LABELS,
  SELF_APPROVAL_FORBIDDEN_MESSAGE,
  STALE_APPROVAL_CONFLICT_MESSAGE,
  buildChatApprovalDecisionBody,
  detectMessageSurface,
  formatApprovalDecisionError,
  formatSurfaceLabel,
  normalizePendingApprovals,
  summarizeThreadSurfaces,
} from '@/lib/chat-surface-helpers'
import {
  BLOCK_CATALOG,
  DEFAULT_NAV_ITEMS,
  DEFAULT_PAGES,
  DEFAULT_WORKSPACE_DOC,
  HUB_ICON_NAMES,
  findMostSpecificNavItem,
  resolveStudioPageIdForPath,
  type HubWorkspaceDoc,
} from '@/lib/hub-workspace-doc'
import { messageFromThreadRow, readLocalThreads, type LocalChatThread } from '@/lib/tinker-chat-state'
import { messageOut } from '@/lib/workbench-chat'
import { ACTION_CODES } from '@/lib/workbench-control'
import { approvalErrorText } from '@/components/ApprovalQueue'
import { HUB_ICONS } from '@/components/studio/hub-icons'
import { TinkerChat } from '@/components/TinkerChat'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const DIGEST = '0123456789abcdef'.repeat(4)

describe('Installable Phone PWA manifest & mobile keyboard viewport', () => {
  it('exports a valid standalone Web App Manifest referencing existing icons with zero hex literals', () => {
    const m = manifest()
    expect(m.name).toBe('Central Hub')
    expect(m.short_name).toBe('Central Hub')
    expect(m.start_url).toBe('/')
    expect(m.scope).toBe('/')
    expect(m.display).toBe('standalone')
    expect(m.orientation).toBe('any')
    expect(Array.isArray(m.icons)).toBe(true)
    expect((m.icons ?? []).length).toBeGreaterThan(0)
    for (const icon of m.icons ?? []) {
      expect(icon.src).toBe('/icon.svg')
      expect(icon.type).toBe('image/svg+xml')
    }
    expect(existsSync('src/app/icon.svg')).toBe(true)
    expect(JSON.stringify(m)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('allows unauthenticated browser fetches for /manifest.webmanifest and /icon.svg under OIDC guard', () => {
    expect(isPublic('/manifest.webmanifest')).toBe(true)
    expect(isPublic('/icon.svg')).toBe(true)
    expect(isPublic('/chat')).toBe(false)
    expect(isPublic('/api/v1/workbench/approvals')).toBe(false)
  })

  it('exports mobile keyboard-aware Viewport and iOS standalone appleWebApp Metadata in layout.tsx', () => {
    expect(viewport).toMatchObject({
      width: 'device-width',
      initialScale: 1,
      viewportFit: 'cover',
      interactiveWidget: 'resizes-content',
    })
    expect(metadata).toMatchObject({
      title: 'Central Hub',
      appleWebApp: {
        capable: true,
        title: 'Central Hub',
        statusBarStyle: 'black-translucent',
      },
    })
  })
})

describe('/chat surface provenance & pending approval helpers', () => {
  it('detects web:, mcp:, rex:, assistant, and system surfaces and returns null for unknown provenance without fabricating', () => {
    expect(detectMessageSurface({ actor: 'web:owner' })).toBe('web')
    expect(detectMessageSurface({ actor: 'web:' })).toBe('web')
    expect(detectMessageSurface({ metadata: { actor: 'WEB:Alice' } })).toBe('web')
    expect(detectMessageSurface({ actor: 'mcp:claude' })).toBe('mcp')
    expect(detectMessageSurface({ actor: 'mcp:rex' })).toBe('mcp')
    expect(detectMessageSurface({ actor: 'mcp:' })).toBe('mcp')
    expect(detectMessageSurface({ actor: 'rex:hermes' })).toBe('rex')
    expect(detectMessageSurface({ actor: 'rex:' })).toBe('rex')
    expect(detectMessageSurface({ surface: 'rex' })).toBe('rex')
    expect(detectMessageSurface({ role: 'assistant' })).toBe('agent')
    expect(detectMessageSurface({ who: 'agent' })).toBe('agent')
    expect(detectMessageSurface({ role: 'system' })).toBe('system')
    expect(detectMessageSurface({ who: 'system' })).toBe('system')

    // Never fabricate a surface for unknown/legacy user turns or malformed inputs
    expect(detectMessageSurface({ role: 'user', metadata: {} })).toBeNull()
    expect(detectMessageSurface({ role: 'user', metadata: { actor: 'api' } })).toBeNull()
    expect(detectMessageSurface({ who: 'user' })).toBeNull()
    expect(detectMessageSurface({ actor: 'unknown-origin' })).toBeNull()
    expect(detectMessageSurface({})).toBeNull()
    expect(detectMessageSurface(null)).toBeNull()
    expect(detectMessageSurface(undefined)).toBeNull()

    expect(CHAT_SURFACE_LABELS).toEqual({
      web: 'Web',
      mcp: 'MCP',
      rex: 'Rex',
      agent: 'Agent',
      system: 'System',
    })
    expect(formatSurfaceLabel('web')).toBe('Web')
    expect(formatSurfaceLabel('mcp')).toBe('MCP')
    expect(formatSurfaceLabel('rex')).toBe('Rex')
    expect(formatSurfaceLabel('agent')).toBe('Agent')
    expect(formatSurfaceLabel('system')).toBe('System')

    expect(
      summarizeThreadSurfaces([
        { who: 'agent', synthetic: true },
        { who: 'user', actor: 'mcp:client' },
        { who: 'agent' },
        { who: 'user', actor: 'web:owner' },
      ]),
    ).toEqual(['web', 'mcp', 'agent'])
  })

  it('preserves metadata.actor and metadata.surface through workbench-chat messageOut() and TinkerChat thread mapping', () => {
    const rawRow = {
      message_id: 'cm-0123456789abcdef',
      thread_id: 'ct-0123456789abcdef',
      seq: 1,
      role: 'user' as const,
      status: 'ok' as const,
      content: 'Continue deployment check from phone',
      provider_id: null,
      model_id: null,
      usage_id: null,
      tokens_in: 0,
      tokens_out: 0,
      cost_usd: null,
      created_at: '2026-12-12T05:00:00Z',
      metadata: { actor: 'mcp:client', surface: 'mcp', ignored_extra: 'drop-me' },
    }
    const rebuilt = messageOut(rawRow)
    expect(rebuilt).not.toBeNull()
    expect((rebuilt as { metadata: Record<string, unknown> }).metadata).toEqual({
      actor: 'mcp:client',
      surface: 'mcp',
    })

    const uiMsg = messageFromThreadRow(rawRow, 'Builder')
    expect(uiMsg.actor).toBe('mcp:client')
    expect(uiMsg.surface).toBe('mcp')

    const localRoundTrip: LocalChatThread[] = [
      {
        id: 'local-1',
        agentId: 'builder',
        title: 'Surface thread',
        pinned: false,
        archived: false,
        createdAt: '2026-12-12T05:00:00Z',
        updatedAt: '2026-12-12T05:00:00Z',
        messages: [uiMsg],
      },
    ]
    const hydrated = readLocalThreads(JSON.stringify(localRoundTrip))
    expect(hydrated[0].messages[0].actor).toBe('mcp:client')
    expect(hydrated[0].messages[0].surface).toBe('mcp')
  })

  it('normalizes pending approvals without inventing fake rows and maps 403 self-approval & 409 stale errors', () => {
    expect(normalizePendingApprovals(null)).toEqual([])
    expect(normalizePendingApprovals(undefined)).toEqual([])
    expect(normalizePendingApprovals({ approvals: [] })).toEqual([])

    const items = normalizePendingApprovals({
      approvals: [
        {
          approval_id: 'apr-' + '1a'.repeat(12),
          connector_id: 'github',
          kind: 'git_forge',
          action: 'create_pr',
          params: { owner: 'octo', repo: 'hub', head: 'feat/pwa' },
          payload_sha256: DIGEST,
          run_id: 'run-42',
          requested_by: 'mcp:client',
          status: 'pending',
          created_at: '2026-12-12T05:10:00Z',
        },
        {
          approval_id: 'apr-' + '2b'.repeat(12),
          connector_id: 'github',
          kind: 'git_forge',
          action: 'comment_issue',
          params: { number: 9 },
          requested_by: 'web:owner',
          status: 'executed',
        },
      ],
    })

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'apr-' + '1a'.repeat(12),
      connectorId: 'github',
      action: 'create_pr',
      requestedBy: 'mcp:client',
      requestedSurface: 'mcp',
      payloadSha256: DIGEST,
      runId: 'run-42',
      status: 'pending',
    })
    expect(items[0].summary).toContain('owner: octo')

    expect(buildChatApprovalDecisionBody(items[0], 'approve', '  verified  ')).toEqual({
      note: 'verified',
      expected_payload_sha256: DIGEST,
    })
    expect(buildChatApprovalDecisionBody(items[0], 'reject', '')).toEqual({})

    expect(ACTION_CODES.self_approval_forbidden).toContain('cannot approve')
    expect(
      formatApprovalDecisionError({
        status: 403,
        code: 'self_approval_forbidden',
        error: ACTION_CODES.self_approval_forbidden,
      }),
    ).toBe(SELF_APPROVAL_FORBIDDEN_MESSAGE)
    expect(
      approvalErrorText({
        status: 403,
        code: 'self_approval_forbidden',
        error: ACTION_CODES.self_approval_forbidden,
      }),
    ).toContain('Self-approval blocked (403)')
    expect(
      formatApprovalDecisionError({
        status: 409,
        code: 'stale_approval',
        error: 'stale',
      }),
    ).toBe(STALE_APPROVAL_CONFLICT_MESSAGE)
  })
})

describe('TinkerChat SSR surface badges and honest inline pending approvals', () => {
  const AGENTS = [
    { id: 'builder', name: 'Builder', role: 'Code & PR execution', model: 'claude-subscription', status: 'online' as const },
  ]

  it('renders per-turn data-surface badges when known, omits unknown user provenance, and shows honest empty approvals', () => {
    const emptyHtml = html(
      createElement(TinkerChat, {
        agents: AGENTS,
        initialAgent: 'builder',
        liveControl: false,
        initialMessages: [
          { id: 'u-web', who: 'user', sender: 'You', text: 'From browser', ts: '10:00', actor: 'web:owner' },
          { id: 'u-mcp', who: 'user', sender: 'You', text: 'From MCP tool', ts: '10:01', actor: 'mcp:client' },
          { id: 'u-rex', who: 'user', sender: 'You', text: 'From Rex bridge', ts: '10:02', actor: 'rex:hermes' },
          { id: 'u-legacy', who: 'user', sender: 'You', text: 'Legacy turn without actor', ts: '10:03' },
          { id: 'a-1', who: 'agent', sender: 'Builder', text: 'Checked all surfaces.', ts: '10:04' },
          { id: 's-1', who: 'system', sender: 'Refused', text: 'Rate ceiling reached', ts: '10:05', status: 'blocked' },
        ],
      }),
    )

    expect(emptyHtml).toContain('data-surface="web">Web</span>')
    expect(emptyHtml).toContain('data-surface="mcp">MCP</span>')
    expect(emptyHtml).toContain('data-surface="rex">Rex</span>')
    expect(emptyHtml).toContain('data-surface="agent">Agent</span>')
    expect(emptyHtml).toContain('data-surface="system">System</span>')
    // 5 known badges across 6 messages (the 4th legacy user turn has no fabricated badge)
    expect(emptyHtml.match(/class="tkr-surface-badge"/g)).toHaveLength(5)
    expect(emptyHtml).toContain('Surfaces: Web · MCP · Rex · Agent · System')

    // Honest empty approvals state: 0 pending, real /connect links, zero fake approval cards
    expect(emptyHtml).toContain('data-testid="chat-pending-approvals"')
    expect(emptyHtml).toContain('data-pending-count="0"')
    expect(emptyHtml).toContain('0 pending approvals')
    expect(emptyHtml).toContain('href="/connect/systems"')
    expect(emptyHtml).toContain('href="/connect/guardrails"')
    expect(emptyHtml).not.toContain('data-approval-id=')
    expect(emptyHtml).not.toContain('>Approve</button>')
    expect(emptyHtml).not.toContain('>Reject</button>')
  })

  it('renders populated inline pending approvals with requester surface badge, digest prefix, and Approve/Reject actions', () => {
    const aprId = 'apr-' + '3c'.repeat(12)
    const populatedHtml = html(
      createElement(TinkerChat, {
        agents: AGENTS,
        initialAgent: 'builder',
        liveControl: true,
        initialPendingApprovals: [
          {
            id: aprId,
            connectorId: 'github',
            action: 'create_pr',
            summary: 'owner: octo · repo: central-hub-app · head: feat/pwa',
            requestedBy: 'mcp:client',
            requestedSurface: 'mcp',
            createdAt: '2026-12-12T05:15:00Z',
            runId: 'run-7',
            payloadSha256: DIGEST,
            status: 'pending',
          },
        ],
      }),
    )

    expect(populatedHtml).toContain('data-pending-count="1"')
    expect(populatedHtml).toContain('1 pending approval')
    expect(populatedHtml).toContain(`data-approval-id="${aprId}"`)
    expect(populatedHtml).toContain('github.create_pr')
    expect(populatedHtml).toContain('data-surface="mcp">MCP</span>')
    expect(populatedHtml).toContain(`sha256:${DIGEST.slice(0, 10)}`)
    expect(populatedHtml).toContain('Requested by mcp:client · run run-7')
    expect(populatedHtml).toContain('Approve</button>')
    expect(populatedHtml).toContain('Reject</button>')
  })
})

describe('Audit #9 UI hygiene: Connect nav completeness, neutral badges, Studio route target & guardrails', () => {
  it('includes AI tooling and Approvals in the Operate drawer, and Service Integrations and Identity & SSO in System, with unique pathnames (IA v6)', () => {
    const operateItems = DEFAULT_NAV_ITEMS.filter((i) => i.group === 'operate')
    expect(operateItems.map((i) => i.href)).toEqual([
      '/operations/approvals',
      '/connect',
      '/connect/harnesses',
      '/connect/extensions',
      '/connect/guardrails',
    ])
    expect(operateItems.find((i) => i.href === '/connect')?.label).toBe('AI Models')
    expect(operateItems.find((i) => i.href === '/connect/harnesses')?.label).toBe('Agent Harnesses')
    expect(operateItems.find((i) => i.href === '/connect/extensions')?.label).toBe('Skills & MCP')
    expect(operateItems.find((i) => i.href === '/connect/guardrails')?.label).toBe('Guardrails & Vault')
    expect(operateItems.find((i) => i.href === '/operations/approvals')?.label).toBe('Approvals')
    expect(DEFAULT_NAV_ITEMS.find((i) => i.href === '/systems/sandboxes' && i.group === 'system')?.label).toBe('Sandboxes')
    expect(DEFAULT_NAV_ITEMS.find((i) => i.href === '/connect/systems' && i.group === 'system')?.label).toBe('Service Integrations')
    expect(DEFAULT_NAV_ITEMS.find((i) => i.href === '/connect/identity' && i.group === 'system')?.label).toBe('Identity & SSO')

    for (const item of DEFAULT_NAV_ITEMS) {
      expect(HUB_ICON_NAMES).toContain(item.icon)
      expect(HUB_ICONS[item.icon], item.icon).toBeDefined()
    }

    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect')?.href).toBe('/connect')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/harnesses')?.id).toBe('connect-harnesses')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/systems')?.id).toBe('connect-sys')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/operations/approvals')?.id).toBe('approvals')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/systems/sandboxes')?.id).toBe('sandboxes')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/identity')?.id).toBe('connect-id')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/extensions')?.href).toBe('/connect/extensions')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/guardrails')?.href).toBe('/connect/guardrails')
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/runs/run-99')?.href).toBe('/runs')
  })

  it('IA v6: the Build and Knowledge drawer items carry valid icons and the core is the four pins', () => {
    const build = DEFAULT_NAV_ITEMS.filter((i) => i.group === 'build' || i.group === 'knowledge')
    expect(build.map((i) => i.href)).toEqual(['/work', '/loops', '/studio', '/developer/api', '/notebook', '/knowledge/library', '/knowledge/memories', '/dictionary', '/facts', '/graphs', '/signals'])
    for (const item of build) expect(HUB_ICONS[item.icon], item.icon).toBeDefined()
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core').map((i) => i.href)).toEqual(['/', '/chat', '/runs', '/agents'])
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/knowledge/memories')?.label).toBe('Memories')
  })

  it('contains zero hardcoded All Go badges in hub-workspace-doc.ts', () => {
    const docSrc = src('src/lib/hub-workspace-doc.ts')
    expect(docSrc).not.toContain('All Go')
    const pageHeaderSpec = BLOCK_CATALOG.find((b) => b.type === 'PageHeader')
    expect(pageHeaderSpec?.defaultProps.badge).toBe('Command')
    const homeHeader = DEFAULT_PAGES.find((p) => p.id === 'home')?.blocks[0]
    expect(homeHeader?.props.badge).toBe('Command')
  })

  it('resolves the topbar Studio button to the current editable workspace page id instead of dumping to home', () => {
    const customPageId = 'page-ops-wall-m5k9'
    const docWithCustom: HubWorkspaceDoc = {
      ...DEFAULT_WORKSPACE_DOC,
      pages: [
        ...DEFAULT_WORKSPACE_DOC.pages,
        {
          id: customPageId,
          slug: 'ops-wall',
          name: 'Ops Wall',
          kind: 'custom',
          blocks: [],
        },
      ],
      navItems: [
        ...DEFAULT_WORKSPACE_DOC.navItems,
        {
          id: 'nav-ops-wall',
          label: 'Ops Wall',
          href: '/p/ops-wall',
          icon: 'layers',
          group: 'core',
          pageId: customPageId,
        },
      ],
    }

    expect(resolveStudioPageIdForPath('/', docWithCustom, 'studio-whiteboard')).toBe('home')
    expect(resolveStudioPageIdForPath('/p/whiteboard', docWithCustom, 'home')).toBe('studio-whiteboard')
    expect(resolveStudioPageIdForPath('/p/command-overview', docWithCustom, 'home')).toBe('studio-overview')
    expect(resolveStudioPageIdForPath('/p/ops-wall', docWithCustom, 'home')).toBe(customPageId)
    expect(resolveStudioPageIdForPath('/studio', docWithCustom, 'home')).toBe('studio-overview')
    expect(resolveStudioPageIdForPath('/studio', docWithCustom, 'studio-whiteboard')).toBe('studio-whiteboard')
    expect(resolveStudioPageIdForPath('/systems', docWithCustom, 'studio-whiteboard')).toBe('studio-whiteboard')

    const shellSrc = src('src/components/Shell.tsx')
    expect(shellSrc).toContain('resolveStudioPageIdForPath(path, doc, studioPageId)')
    expect(shellSrc).not.toContain("else openStudio('home')")
  })

  it('keeps mobile safe-area insets, zero hex literals, zero private leaks, and exact 9 runtime dependencies', () => {
    const css = src('src/styles/tinker-v2.css')
    expect(css).toContain('env(safe-area-inset-bottom, 0px)')
    expect(css).toContain('env(safe-area-inset-top, 0px)')

    const LEAK = new RegExp(
      [
        '/' + 'Users/',
        'agent-' + 'notebook',
        '~/\\.her' + 'mes',
        'hill' + '90\\.com',
        'ts\\.n' + 'et',
        '\\b10\\.\\d+\\.\\d+\\.\\d+',
        '\\b100\\.\\d+\\.\\d+\\.\\d+',
        '\\b192\\.168\\.\\d+\\.\\d+',
        '\\bJ' + 'on\\b',
      ].join('|'),
    )
    const CHANGED_SRC_FILES = [
      'src/app/manifest.ts',
      'src/app/layout.tsx',
      'src/lib/auth/guard.ts',
      'src/lib/chat-surface-helpers.ts',
      'src/lib/hub-workspace-doc.ts',
      'src/lib/tinker-chat-state.ts',
      'src/lib/workbench-chat.ts',
      'src/lib/workbench-control.ts',
      'src/components/ApprovalQueue.tsx',
      'src/components/CleanSidebarNav.tsx',
      'src/components/Shell.tsx',
      'src/components/TinkerChat.tsx',
      'src/components/studio/HubPageView.tsx',
      'src/components/studio/hub-icons.ts',
      'src/components/studio/HubInlineWidgetGrid.tsx',
      'src/components/studio/RightWidgetDrawer.tsx',
      'src/styles/tinker-v2.css',
    ]

    for (const f of CHANGED_SRC_FILES) {
      const content = src(f)
      expect(content, `${f} hex literal check`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(LEAK.test(content), `${f} private leak check`).toBe(false)
    }

    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual([
      '@xterm/addon-fit',
      '@xterm/xterm',
      'lucide-react',
      'marked',
      'next',
      'pg',
      'react',
      'react-dom',
      'react-grid-layout',
      'yaml',
    ])
  })
})
