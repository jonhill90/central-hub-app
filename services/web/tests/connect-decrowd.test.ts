import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_NAV_GROUPS,
  DEFAULT_NAV_ITEMS,
  DEFAULT_WORKSPACE_DOC,
  LEGACY_V2_NAV_GROUPS,
  LEGACY_V2_NAV_ITEMS,
  findMostSpecificNavItem,
  migrateWorkspaceDoc,
  type HubNavItem,
} from '@/lib/hub-workspace-doc'
import {
  CONNECT_EXTENSIONS_VIEWS,
  CONNECT_IDENTITY_VIEWS,
  CONNECT_MODELS_VIEWS,
  CONNECT_SYSTEMS_VIEWS,
  buildViewSearch,
  parseConnectExtensionsView,
  parseConnectIdentityView,
  parseConnectModelsView,
  parseConnectSystemsView,
  sectionLinksForConnectTab,
} from '@/lib/connect-views'
import { aiPillar } from '@/lib/connector-pillars'
import { identityView } from '@/lib/identity'
import type { HarnessView } from '@/lib/acpx'
import type { ApprovalsView } from '@/lib/approvals'
import type { PaperclipView } from '@/lib/paperclip'
import type { SkillSourcesView } from '@/lib/skill-sources'
import type { VaultView } from '@/lib/vault'
import type { WbConnector, WbModel, WbProvider, WorkbenchView } from '@/lib/workbench-catalog'
import { ConnectClient } from '@/components/ConnectClient'
import { ConnectAiSummaryStrip } from '@/components/ConnectPillars'

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
const { default: ConnectPage } = await import('@/app/connect/page')
const { default: SystemsPage } = await import('@/app/connect/systems/page')
const { default: IdentityPage } = await import('@/app/connect/identity/page')
const { default: ExtensionsPage } = await import('@/app/connect/extensions/page')

const AT = '2026-12-12T04:00:00Z'
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const mkProvider = (id: string, over: Partial<WbProvider> = {}): WbProvider => ({
  provider_id: id,
  display_name: id === 'anthropic' ? 'Anthropic' : 'OmniRoute Router',
  kind: id === 'anthropic' ? 'anthropic' : 'openai_compatible',
  base_url: id === 'anthropic' ? 'https://api.anthropic.com' : 'https://router.example.com/v1',
  secret_ref: `openbao:c1/providers/${id}`,
  key_hint: '••••9x2A',
  enabled: true,
  status: 'connected',
  latency_ms: 42,
  last_checked_at: AT,
  has_secret_ref: true,
  secret_status: 'ready',
  created_at: AT,
  updated_at: AT,
  ...over,
})

const mkModel = (id: string, providerId: string): WbModel => ({
  model_id: id,
  provider_id: providerId,
  display_name: id,
  context_window: 200_000,
  capabilities: ['tools'],
  input_cost_per_mtok: '3.00',
  output_cost_per_mtok: '15.00',
  enabled: true,
  updated_at: AT,
})

const mkConnector = (id: string, kind: WbConnector['kind'], over: Partial<WbConnector> = {}): WbConnector => ({
  id,
  name: id,
  kind,
  endpoint_url: `https://${id}.example.com`,
  access_mode: 'read_only',
  secret_ref: `openbao:c1/connectors/${id}`,
  key_hint: '••••4k1P',
  has_secret_ref: true,
  secret_status: 'ready',
  enabled: true,
  notes: '',
  status: 'connected',
  last_latency_ms: 19,
  last_checked_at: AT,
  version: 1,
  updated_at: AT,
  ...over,
})

const LIVE_VIEW: WorkbenchView = {
  state: 'on',
  canWrite: true,
  agents: [],
  providers: [mkProvider('anthropic'), mkProvider('omniroute')],
  models: [mkModel('claude-sonnet-5-5', 'anthropic')],
  connectors: [
    mkConnector('github', 'git_forge'),
    mkConnector('docs-mcp', 'mcp_server', { name: 'Docs MCP' }),
  ],
  usage: null,
  marketplace: null,
  notes: {},
}

const LIVE_HARNESS: HarnessView = {
  state: 'on',
  note: null,
  workers: {
    count: 2,
    online: 1,
    stale_after_seconds: 90,
    queue: { queued: 0, claimed: 0, running: 1, by_harness: { 'claude-acpx': 1 } },
    workers: [
      {
        worker_id: 'w-1',
        display_name: 'Worker 1',
        host_label: 'box-a',
        harnesses: ['claude-acpx', 'codex-acpx'],
        status: 'online',
        state: 'online',
        last_heartbeat_at: AT,
        heartbeat_age_seconds: 8,
        active_job_id: null,
        created_at: AT,
        updated_at: AT,
      },
    ],
  },
}

const LIVE_VAULT: VaultView = {
  state: 'on',
  note: null,
  status: {
    backend: 'openbao',
    writable: true,
    refs: ['vault:connectors/proxmox', 'vault:providers/anthropic'],
  },
}

const LIVE_APPROVALS: ApprovalsView = {
  state: 'on',
  canWrite: true,
  note: null,
  list: {
    count: 1,
    pending: 1,
    approvals: [
      {
        approval_id: 'apr-0123456789abcdef01234567',
        connector_id: 'proxmox',
        kind: 'proxmox',
        action: 'start_vm',
        params: { vmid: 101 },
        requested_by: 'web:operator',
        run_id: null,
        status: 'pending',
        payload_sha256: 'ab'.repeat(32),
        decided_by: null,
        decision_note: '',
        decided_at: null,
        receipt: null,
        created_at: AT,
        updated_at: AT,
      },
    ],
  },
}

const LIVE_PAPERCLIP: PaperclipView = {
  state: 'on',
  note: null,
  status: {
    enabled: false,
    proxy: { configured: true, hosts: 1 },
    c1_egress: { status: 'needs_egress_switch', reason: 'paperclip switch off' },
    actions: [],
    connectors: [],
  },
}

const LIVE_SOURCES: SkillSourcesView = {
  state: 'on',
  canWrite: true,
  note: null,
  list: { count: 0, skill_sources: [] },
}

describe('schemaVersion 3 sidebar drawer split & workspace migration', () => {
  it('promotes Platform Connectors to infra, Identity & SSO to admin, and keeps connect focused on AI tooling', () => {
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(3)
    expect(DEFAULT_NAV_GROUPS.map((g) => g.id)).toEqual(['knowledge', 'infra', 'connect', 'admin'])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core').map((i) => [i.label, i.href])).toEqual([
      ['Home', '/'],
      ['Chat', '/chat'],
      ['Work', '/work'],
      ['Agents', '/agents'],
      ['Studio', '/studio'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'infra').map((i) => [i.id, i.label, i.href])).toEqual([
      ['systems', 'Systems', '/systems'],
      ['runs', 'Runs', '/runs'],
      ['architecture', 'Harness', '/harness'],
      ['connect-sys', 'Platform Connectors', '/connect/systems'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'admin').map((i) => [i.id, i.label, i.href])).toEqual([
      ['connect-id', 'Identity & SSO', '/connect/identity'],
      ['profile', 'Preferences', '/profile'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'connect').map((i) => [i.id, i.label, i.href])).toEqual([
      ['connect-ai', 'AI & Harnesses', '/connect'],
      ['connect-ext', 'Extensions & MCP', '/connect/extensions'],
      ['connect-grd', 'Guardrails', '/connect/guardrails'],
      ['connect-apr', 'Approvals', '/connect/systems?view=approvals'],
    ])

    // Query-aware most-specific nav matching
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/systems')).toMatchObject({
      id: 'connect-sys',
      group: 'infra',
    })
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/systems?view=approvals')).toMatchObject({
      id: 'connect-apr',
      group: 'connect',
    })
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/systems?view=vault')).toMatchObject({
      id: 'connect-sys',
      group: 'infra',
    })
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/identity')).toMatchObject({
      id: 'connect-id',
      group: 'admin',
    })
  })

  it('auto-upgrades untouched v2 workspaces to v3 defaults while preserving custom pages and custom nav items', () => {
    const untouchedV2 = {
      schemaVersion: 2,
      theme: 'azure',
      density: 'compact',
      navGroups: LEGACY_V2_NAV_GROUPS,
      navItems: LEGACY_V2_NAV_ITEMS,
      pages: DEFAULT_WORKSPACE_DOC.pages,
    }
    const upgraded = migrateWorkspaceDoc(untouchedV2)!
    expect(upgraded.schemaVersion).toBe(3)
    expect(upgraded.theme).toBe('azure')
    expect(upgraded.density).toBe('compact')
    expect(upgraded.navItems).toEqual(DEFAULT_NAV_ITEMS)

    const customNav: HubNavItem = {
      id: 'custom-board',
      label: 'Release Board',
      href: '/p/release-board',
      icon: 'star',
      group: 'connect',
      pageId: 'pg-rel',
    }
    const customSys = {
      ...LEGACY_V2_NAV_ITEMS.find((i) => i.id === 'connect-sys')!,
      label: 'My Custom MCP',
    }
    const customPages = [
      ...DEFAULT_WORKSPACE_DOC.pages,
      { id: 'pg-rel', slug: 'release-board', name: 'Release Board', kind: 'custom' as const, blocks: [] },
    ]
    const customizedV2 = {
      schemaVersion: 2,
      theme: 'hill90',
      density: 'comfortable',
      navGroups: LEGACY_V2_NAV_GROUPS.filter((g) => g.id !== 'admin'),
      navItems: LEGACY_V2_NAV_ITEMS
        .filter((i) => i.id !== 'dictionary')
        .map((i) => (i.id === 'connect-sys' ? customSys : i))
        .concat([customNav]),
      pages: customPages,
    }
    const out = migrateWorkspaceDoc(customizedV2)!
    expect(out.schemaVersion).toBe(3)
    expect(out.pages.some((p) => p.id === 'pg-rel')).toBe(true)
    const byId = new Map(out.navItems.map((i) => [i.id, i]))
    // Customized connect-sys stays where user edited it; untouched connect-id promotes to admin
    expect(byId.get('connect-sys')).toEqual(customSys)
    expect(byId.get('connect-id')).toMatchObject({ label: 'Identity & SSO', group: 'admin' })
    expect(byId.get('custom-board')).toEqual(customNav)
    expect(byId.get('connect-apr')).toMatchObject({ href: '/connect/systems?view=approvals', group: 'connect' })
    // Deleted item stays deleted; required admin group is restored for promoted connect-id
    expect(byId.has('dictionary')).toBe(false)
    expect(out.navGroups.some((g) => g.id === 'admin')).toBe(true)
  })
})

describe('connect-views URL parsers, search builder, and contextual section links', () => {
  it('normalizes ?view= parameters and aliases cleanly and preserves unrelated search params', () => {
    expect(CONNECT_MODELS_VIEWS.map((v) => v.label)).toEqual(['Models & Providers', 'Harnesses', 'Runtime & Egress'])
    expect(CONNECT_SYSTEMS_VIEWS.map((v) => v.label)).toEqual(['Infra Connectors', 'Approvals & Queue', 'Vault & Secrets'])
    expect(CONNECT_IDENTITY_VIEWS.map((v) => v.label)).toEqual(['SSO & Realm', 'Access & Groups', 'Clients'])
    expect(CONNECT_EXTENSIONS_VIEWS.map((v) => v.label)).toEqual(['Skills & Sources', 'MCP & Plugins'])

    expect([parseConnectModelsView(undefined), parseConnectModelsView('harnesses'), parseConnectModelsView('egress'), parseConnectModelsView('unknown')]).toEqual([
      'models', 'harnesses', 'runtime', 'models',
    ])
    expect([parseConnectSystemsView(null), parseConnectSystemsView('approvals'), parseConnectSystemsView('secrets'), parseConnectSystemsView('other')]).toEqual([
      'connectors', 'approvals', 'vault', 'connectors',
    ])
    expect([parseConnectIdentityView(''), parseConnectIdentityView('groups'), parseConnectIdentityView('oidc'), parseConnectIdentityView('nope')]).toEqual([
      'sso', 'groups', 'clients', 'sso',
    ])
    expect([parseConnectExtensionsView(undefined), parseConnectExtensionsView('mcp'), parseConnectExtensionsView('plugins'), parseConnectExtensionsView('bad')]).toEqual([
      'skills', 'mcp', 'mcp', 'skills',
    ])

    expect(buildViewSearch('', 'harnesses', 'models')).toBe('?view=harnesses')
    expect(buildViewSearch('?view=harnesses', 'models', 'models')).toBe('')
    expect(buildViewSearch('?connect=1&view=harnesses', 'runtime', 'models')).toBe('?connect=1&view=runtime')
    expect(buildViewSearch('?connect=1&view=runtime', 'models', 'models')).toBe('?connect=1')

    expect(sectionLinksForConnectTab('models').links.map((l) => l.href)).toEqual([
      '/connect', '/connect/extensions', '/connect/guardrails',
    ])
    expect(sectionLinksForConnectTab('connectors').links.map((l) => l.href)).toEqual([
      '/systems', '/connect/systems', '/runs', '/harness',
    ])
    expect(sectionLinksForConnectTab('identity').links.map((l) => l.href)).toEqual([
      '/connect/identity', '/profile',
    ])
  })
})

describe('single-screen top-bar view switchers & UX-01..05 / Spec 0062 invariants', () => {
  it('/connect renders 4 compact KPI tiles (subtitle <= 16 words), folds unsaved catalog when saved providers exist, and isolates each view', async () => {
    const strip = html(
      createElement(ConnectAiSummaryStrip, {
        view: LIVE_VIEW,
        harness: LIVE_HARNESS,
        ai: aiPillar(LIVE_VIEW, LIVE_HARNESS),
      }),
    )
    expect(strip).toContain('data-testid="connect-pillars"')
    expect(strip).not.toContain('data-pillar="platform"')
    expect(strip.match(/data-kpi="tile"/g)).toHaveLength(4)
    const subtitles = [...strip.matchAll(/data-kpi-subtitle="">([^<]+)</g)].map((m) => m[1])
    expect(subtitles).toHaveLength(4)
    for (const sub of subtitles) {
      expect(sub.trim().split(/\s+/).length).toBeLessThanOrEqual(16)
    }

    const modelsHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        harness: LIVE_HARNESS,
        vault: LIVE_VAULT,
        initialTab: 'models',
        initialModelsView: 'models',
      }),
    )
    expect(modelsHtml).toContain('data-testid="connect-view-switcher"')
    expect(modelsHtml).toContain('data-active-view="models"')
    expect(modelsHtml).toContain('role="tablist"')
    expect(modelsHtml).toContain('id="cx-ai-tab-models" aria-selected="true"')
    expect(modelsHtml).toContain('<details class="cx-catalog-fold">')
    expect(modelsHtml).toContain('id="cx-models-title"')
    expect(modelsHtml).not.toContain('data-testid="connect-harnesses-view"')
    expect(modelsHtml).not.toContain('data-testid="connect-runtime-view"')

    const harnessesHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        harness: LIVE_HARNESS,
        vault: LIVE_VAULT,
        initialTab: 'models',
        initialModelsView: 'harnesses',
      }),
    )
    expect(harnessesHtml).toContain('data-active-view="harnesses"')
    expect(harnessesHtml).toContain('data-testid="connect-harnesses-view"')
    expect(harnessesHtml).toContain('Harness workers')
    expect(harnessesHtml).toContain('Subscription Harnesses')
    expect(harnessesHtml).not.toContain('id="cx-models-title"')
    expect(harnessesHtml).not.toContain('data-testid="connect-runtime-view"')

    const runtimeHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        harness: LIVE_HARNESS,
        vault: LIVE_VAULT,
        initialTab: 'models',
        initialModelsView: 'runtime',
      }),
    )
    expect(runtimeHtml).toContain('data-active-view="runtime"')
    expect(runtimeHtml).toContain('data-testid="connect-runtime-view"')
    expect(runtimeHtml).toContain('Provider c1 Egress &amp; Proxy Posture')
    expect(runtimeHtml).toContain('data-provider-egress="omniroute"')
    expect(runtimeHtml).not.toContain('id="cx-models-title"')
    expect(runtimeHtml).not.toContain('data-testid="connect-harnesses-view"')

    const ssrHarnesses = html(await ConnectPage({ searchParams: Promise.resolve({ view: 'harnesses' }) }))
    expect(ssrHarnesses).toContain('data-active-view="harnesses"')
  })

  it('/connect/systems isolates Infra Connectors, Approvals & Queue, and Vault & Secrets while preserving Spec 0062 default-view egress badges', async () => {
    const defaultSystems = html(
      createElement(ConnectClient, {
        view: { ...LIVE_VIEW, connectors: [] },
        vault: LIVE_VAULT,
        approvals: LIVE_APPROVALS,
        paperclip: LIVE_PAPERCLIP,
        initialTab: 'connectors',
        initialSystemsView: 'connectors',
      }),
    )
    expect(defaultSystems).toContain('data-testid="systems-view-switcher"')
    expect(defaultSystems).toContain('data-active-view="connectors"')
    expect(defaultSystems).toContain('<details class="wb-hubmcp-fold">')
    // Spec 0062: default view on /connect/systems keeps Unreachable from c1 badges on Obsidian + lab hosts + Paperclip egress badge
    expect(defaultSystems).toMatch(/data-kind="obsidian"[\s\S]*?data-c1-egress="unreachable_from_c1"/)
    expect(defaultSystems).toMatch(/data-kind="proxmox"[\s\S]*?data-c1-egress="unreachable_from_c1"/)
    expect(defaultSystems).toMatch(/data-paperclip="off"[\s\S]*?data-c1-egress="needs_egress_switch"/)
    expect(defaultSystems).not.toContain('data-testid="systems-approvals-view"')
    expect(defaultSystems).not.toContain('data-testid="systems-vault-view"')

    const approvalsSystems = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        vault: LIVE_VAULT,
        approvals: LIVE_APPROVALS,
        paperclip: LIVE_PAPERCLIP,
        initialTab: 'connectors',
        initialSystemsView: 'approvals',
      }),
    )
    expect(approvalsSystems).toContain('data-active-view="approvals"')
    expect(approvalsSystems).toContain('data-testid="systems-approvals-view"')
    expect(approvalsSystems).toContain('proxmox.start_vm')
    expect(approvalsSystems).not.toContain('data-testid="systems-vault-view"')

    const vaultSystems = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        vault: LIVE_VAULT,
        approvals: LIVE_APPROVALS,
        paperclip: LIVE_PAPERCLIP,
        initialTab: 'connectors',
        initialSystemsView: 'vault',
      }),
    )
    expect(vaultSystems).toContain('data-active-view="vault"')
    expect(vaultSystems).toContain('data-testid="systems-vault-view"')
    expect(vaultSystems).toContain('data-testid="platform-boundaries-grid"')
    expect(vaultSystems).toContain('vault:connectors/proxmox')
    expect(vaultSystems.match(/data-boundary/g)).toHaveLength(8)

    const ssrApprovals = html(await SystemsPage({ searchParams: Promise.resolve({ view: 'approvals' }) }))
    expect(ssrApprovals).toContain('data-active-view="approvals"')
  })

  it('/connect/identity and /connect/extensions isolate each single-screen view cleanly', async () => {
    const id = identityView(
      {
        mode: 'oidc',
        issuer: 'https://sso.example.com/realms/lab',
        internal: 'https://sso.example.com/realms/lab',
        clientId: 'central-hub-app',
        secret: 'never-leaked',
        origins: ['https://hub.example.com'],
        groups: ['lab-viewers', 'lab-admins'],
      },
      { signedIn: true, name: 'Operator', groups: ['lab-admins'] },
      ['lab-admins'],
      true,
    )

    const ssoHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        identity: id,
        initialTab: 'identity',
        initialIdentityView: 'sso',
      }),
    )
    expect(ssoHtml).toContain('data-testid="identity-view-switcher"')
    expect(ssoHtml).toContain('data-active-view="sso"')
    expect(ssoHtml).toContain('Sign-in provider: Keycloak')
    expect(ssoHtml).not.toContain('data-testid="identity-groups-view"')
    expect(ssoHtml).not.toContain('data-testid="identity-clients-view"')

    const groupsHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        identity: id,
        initialTab: 'identity',
        initialIdentityView: 'groups',
      }),
    )
    expect(groupsHtml).toContain('data-active-view="groups"')
    expect(groupsHtml).toContain('data-testid="identity-groups-view"')
    expect(groupsHtml).toContain('RBAC Capability Matrix')
    expect(groupsHtml).not.toContain('data-testid="auth-replaceability"')

    const clientsHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        identity: id,
        initialTab: 'identity',
        initialIdentityView: 'clients',
      }),
    )
    expect(clientsHtml).toContain('data-active-view="clients"')
    expect(clientsHtml).toContain('data-testid="identity-clients-view"')
    expect(clientsHtml).toContain('data-oidc-client="hub-mcp"')
    expect(clientsHtml).toContain('data-testid="auth-replaceability"')
    expect(clientsHtml).not.toContain('never-leaked')

    const ssrGroups = html(await IdentityPage({ searchParams: Promise.resolve({ view: 'groups' }) }))
    expect(ssrGroups).toContain('data-active-view="groups"')

    const skillsHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        sources: LIVE_SOURCES,
        initialTab: 'marketplace',
        initialExtensionsView: 'skills',
      }),
    )
    expect(skillsHtml).toContain('data-testid="extensions-view-switcher"')
    expect(skillsHtml).toContain('data-active-view="skills"')
    expect(skillsHtml).toContain('Bundled marketplace')
    expect(skillsHtml).not.toContain('data-testid="extensions-mcp-view"')

    const mcpHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        sources: LIVE_SOURCES,
        initialTab: 'marketplace',
        initialExtensionsView: 'mcp',
      }),
    )
    expect(mcpHtml).toContain('data-active-view="mcp"')
    expect(mcpHtml).toContain('data-testid="extensions-mcp-view"')
    expect(mcpHtml).toContain('data-mcp-server="hub-mcp"')
    expect(mcpHtml).toContain('data-mcp-server="docs-mcp"')
    expect(mcpHtml).not.toContain('Author Custom Skill')

    const ssrMcp = html(await ExtensionsPage({ searchParams: Promise.resolve({ view: 'mcp' }) }))
    expect(ssrMcp).toContain('data-active-view="mcp"')
  })

  it('enforces zero hex color literals, zero private leaks, and locked runtime dependencies', () => {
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
    const FILES = [
      'src/lib/hub-workspace-doc.ts',
      'src/lib/connect-views.ts',
      'src/components/ConnectViewSwitcher.tsx',
      'src/components/ConnectClient.tsx',
      'src/components/ConnectCapabilities.tsx',
      'src/components/ConnectIdentity.tsx',
      'src/components/ConnectPillars.tsx',
      'src/app/connect/page.tsx',
      'src/app/connect/systems/page.tsx',
      'src/app/connect/identity/page.tsx',
      'src/app/connect/extensions/page.tsx',
      'src/styles/workspace-v2.css',
    ]
    for (const f of FILES) {
      const content = src(f)
      expect(content, `${f} hex check`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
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
      'yaml',
    ])
  })
})
