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
  LEGACY_V3_NAV_GROUPS,
  LEGACY_V3_NAV_ITEMS,
  findMostSpecificNavItem,
  migrateWorkspaceDoc,
  type HubNavItem,
} from '@/lib/hub-workspace-doc'
import {
  CONNECT_EXTENSIONS_VIEWS,
  CONNECT_GUARDRAILS_VIEWS,
  CONNECT_HARNESSES_VIEWS,
  CONNECT_IDENTITY_VIEWS,
  CONNECT_MODELS_VIEWS,
  CONNECT_SYSTEMS_VIEWS,
  buildViewSearch,
  legacyConnectSystemsRedirect,
  parseConnectExtensionsView,
  parseConnectGuardrailsView,
  parseConnectHarnessesView,
  parseConnectIdentityView,
  parseConnectModelsView,
  parseConnectSystemsView,
  sectionLinksForConnectTab,
} from '@/lib/connect-views'
import { aiPillar } from '@/lib/connector-pillars'
import { identityView } from '@/lib/identity'
import type { HarnessView } from '@/lib/acpx'
import type { PaperclipView } from '@/lib/paperclip'
import type { SkillSourcesView } from '@/lib/skill-sources'
import type { VaultView } from '@/lib/vault'
import type { WbConnector, WbModel, WbProvider, WorkbenchView } from '@/lib/workbench-catalog'
import { ConnectClient } from '@/components/ConnectClient'
import { ConnectAiSummaryStrip } from '@/components/ConnectPillars'

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
const { default: ConnectPage } = await import('@/app/connect/page')
const { default: HarnessesPage } = await import('@/app/connect/harnesses/page')
const { default: SystemsPage } = await import('@/app/connect/systems/page')
const { default: IdentityPage } = await import('@/app/connect/identity/page')
const { default: ExtensionsPage } = await import('@/app/connect/extensions/page')
const { default: GuardrailsPage } = await import('@/app/connect/guardrails/page')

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

describe('schemaVersion 5 sidebar drawer split & workspace migration', () => {
  it('defines 5 coherent drawers with unique pathnames, Service Integrations in infra, Approvals in operations, and Identity & SSO in admin', () => {
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(5)
    expect(DEFAULT_NAV_GROUPS.map((g) => g.id)).toEqual(['operations', 'connect', 'knowledge', 'infra', 'developer', 'admin'])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core').map((i) => [i.label, i.href])).toEqual([
      ['Home', '/'],
      ['Chat', '/chat'],
      ['Work', '/work'],
      ['Agents', '/agents'],
      ['Studio', '/studio'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'operations').map((i) => [i.id, i.label, i.href])).toEqual([
      ['runs', 'Runs', '/runs'],
      ['approvals', 'Approvals', '/operations/approvals'],
      ['loops', 'Workflows', '/loops'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'infra').map((i) => [i.id, i.label, i.href])).toEqual([
      ['systems', 'Fleet & Hosts', '/systems'],
      ['sandboxes', 'Sandboxes & Boxes', '/systems/sandboxes'],
      ['connect-sys', 'Service Integrations', '/connect/systems'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'developer').map((i) => [i.id, i.label, i.href])).toEqual([
      ['architecture', 'System Architecture', '/harness'],
      ['developer-api', 'API & Developer', '/developer/api'],
    ])
    expect(DEFAULT_NAV_ITEMS.some((i) => i.id === 'profile')).toBe(false)
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'admin').map((i) => [i.id, i.label, i.href])).toEqual([
      ['connect-id', 'Identity & SSO', '/connect/identity'],
    ])
    expect(DEFAULT_NAV_ITEMS.filter((i) => i.group === 'connect').map((i) => [i.id, i.label, i.href])).toEqual([
      ['connect-ai', 'Models & Providers', '/connect'],
      ['connect-harnesses', 'Agent Harnesses', '/connect/harnesses'],
      ['connect-ext', 'Skills & MCP', '/connect/extensions'],
      ['connect-grd', 'Guardrails & Vault', '/connect/guardrails'],
    ])

    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/systems')).toMatchObject({
      id: 'connect-sys',
      group: 'infra',
    })
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/harnesses')).toMatchObject({
      id: 'connect-harnesses',
      group: 'connect',
    })
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/operations/approvals')).toMatchObject({
      id: 'approvals',
      group: 'operations',
    })
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/systems/sandboxes')).toMatchObject({
      id: 'sandboxes',
      group: 'infra',
    })
    expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, '/connect/identity')).toMatchObject({
      id: 'connect-id',
      group: 'admin',
    })
  })

  it('auto-upgrades untouched v2 and v3 workspaces to v4 defaults while preserving custom pages and custom nav items', () => {
    const untouchedV2 = {
      schemaVersion: 2,
      theme: 'azure',
      density: 'compact',
      navGroups: LEGACY_V2_NAV_GROUPS,
      navItems: LEGACY_V2_NAV_ITEMS,
      pages: DEFAULT_WORKSPACE_DOC.pages,
    }
    const upgradedV2 = migrateWorkspaceDoc(untouchedV2)!
    expect(upgradedV2.schemaVersion).toBe(5)
    expect(upgradedV2.theme).toBe('azure')
    expect(upgradedV2.density).toBe('compact')
    expect(upgradedV2.navItems).toEqual(DEFAULT_NAV_ITEMS)

    const untouchedV3 = {
      schemaVersion: 3,
      theme: 'github',
      density: 'comfortable',
      navGroups: LEGACY_V3_NAV_GROUPS,
      navItems: LEGACY_V3_NAV_ITEMS,
      pages: DEFAULT_WORKSPACE_DOC.pages,
    }
    const upgradedV3 = migrateWorkspaceDoc(untouchedV3)!
    expect(upgradedV3.schemaVersion).toBe(5)
    expect(upgradedV3.navGroups).toEqual(DEFAULT_NAV_GROUPS)
    expect(upgradedV3.navItems).toEqual(DEFAULT_NAV_ITEMS)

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
    expect(out.schemaVersion).toBe(5)
    expect(out.pages.some((p) => p.id === 'pg-rel')).toBe(true)
    const byId = new Map(out.navItems.map((i) => [i.id, i]))
    // Customized connect-sys stays where user edited it; untouched connect-id promotes to admin; connect-apr upgrades to approvals
    expect(byId.get('connect-sys')).toEqual(customSys)
    expect(byId.get('connect-id')).toMatchObject({ label: 'Identity & SSO', group: 'admin' })
    expect(byId.get('custom-board')).toEqual(customNav)
    expect(byId.get('approvals')).toMatchObject({ href: '/operations/approvals', group: 'operations' })
    expect(byId.get('connect-harnesses')).toMatchObject({ href: '/connect/harnesses', group: 'connect' })
    expect(byId.get('sandboxes')).toMatchObject({ href: '/systems/sandboxes', group: 'infra' })
    // Deleted item stays deleted; required operations + admin groups are restored
    expect(byId.has('dictionary')).toBe(false)
    expect(out.navGroups.some((g) => g.id === 'operations')).toBe(true)
    expect(out.navGroups.some((g) => g.id === 'admin')).toBe(true)
  })
})

describe('connect-views URL parsers, search builder, and contextual section links', () => {
  it('normalizes ?view= parameters and aliases cleanly and preserves unrelated search params', () => {
    expect(CONNECT_MODELS_VIEWS.map((v) => v.label)).toEqual(['Providers & Models', 'Provider c1 Egress'])
    expect(CONNECT_HARNESSES_VIEWS.map((v) => v.label)).toEqual(['Subscription & CLI Harnesses', 'acpx Workers & Queue'])
    expect(CONNECT_SYSTEMS_VIEWS.map((v) => v.label)).toEqual(['Saved & Quick-Connect', 'Access Modes & c1 Egress'])
    expect(CONNECT_IDENTITY_VIEWS.map((v) => v.label)).toEqual(['SSO & Realm', 'Access & Groups', 'Clients'])
    expect(CONNECT_EXTENSIONS_VIEWS.map((v) => v.label)).toEqual(['Skills & Sources', 'MCP Gateway & Plugins'])
    expect(CONNECT_GUARDRAILS_VIEWS.map((v) => v.label)).toEqual(['Budgets & Policy Gate', 'Secret Vault'])

    expect([parseConnectModelsView(undefined), parseConnectModelsView('egress'), parseConnectModelsView('runtime'), parseConnectModelsView('unknown')]).toEqual([
      'models', 'egress', 'egress', 'models',
    ])
    expect([parseConnectHarnessesView(undefined), parseConnectHarnessesView('workers'), parseConnectHarnessesView('acpx'), parseConnectHarnessesView('other')]).toEqual([
      'harnesses', 'workers', 'workers', 'harnesses',
    ])
    expect([parseConnectSystemsView(null), parseConnectSystemsView('boundaries'), parseConnectSystemsView('egress'), parseConnectSystemsView('other')]).toEqual([
      'integrations', 'boundaries', 'boundaries', 'integrations',
    ])
    expect([legacyConnectSystemsRedirect('approvals'), legacyConnectSystemsRedirect('vault'), legacyConnectSystemsRedirect('integrations')]).toEqual([
      '/operations/approvals', '/connect/guardrails?view=vault', null,
    ])
    expect([parseConnectIdentityView(''), parseConnectIdentityView('groups'), parseConnectIdentityView('oidc'), parseConnectIdentityView('nope')]).toEqual([
      'sso', 'groups', 'clients', 'sso',
    ])
    expect([parseConnectExtensionsView(undefined), parseConnectExtensionsView('mcp'), parseConnectExtensionsView('plugins'), parseConnectExtensionsView('bad')]).toEqual([
      'skills', 'mcp', 'mcp', 'skills',
    ])
    expect([parseConnectGuardrailsView(undefined), parseConnectGuardrailsView('vault'), parseConnectGuardrailsView('secrets'), parseConnectGuardrailsView('bad')]).toEqual([
      'budgets', 'vault', 'vault', 'budgets',
    ])

    expect(buildViewSearch('', 'egress', 'models')).toBe('?view=egress')
    expect(buildViewSearch('?view=egress', 'models', 'models')).toBe('')
    expect(buildViewSearch('?connect=1&view=egress', 'egress', 'models')).toBe('?connect=1&view=egress')
    expect(buildViewSearch('?connect=1&view=egress', 'models', 'models')).toBe('?connect=1')

    expect(sectionLinksForConnectTab('models').links.map((l) => l.href)).toEqual([
      '/connect', '/connect/harnesses', '/connect/extensions', '/connect/guardrails',
    ])
    expect(sectionLinksForConnectTab('connectors').links.map((l) => l.href)).toEqual([
      '/systems', '/systems/sandboxes', '/connect/systems',
    ])
    expect(sectionLinksForConnectTab('identity').links.map((l) => l.href)).toEqual([
      '/connect/identity', '/harness', '/profile',
    ])
  })
})

describe('single-screen top-bar view switchers & UX-01..05 / Spec 0062 invariants', () => {
  it('/connect and /connect/harnesses render single-switcher views with zero duplicate ConnectNav bar', async () => {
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
    expect(modelsHtml).not.toContain('class="cx-nav"')
    expect(modelsHtml).toContain('data-testid="connect-view-switcher"')
    expect(modelsHtml).toContain('data-active-view="models"')
    expect(modelsHtml).toContain('role="tablist"')
    expect(modelsHtml).toContain('id="cx-ai-tab-models" aria-selected="true"')
    expect(modelsHtml).toContain('<details class="cx-catalog-fold">')
    expect(modelsHtml).toContain('id="cx-models-title"')
    expect(modelsHtml).not.toContain('data-testid="connect-egress-view"')

    const egressHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        harness: LIVE_HARNESS,
        vault: LIVE_VAULT,
        initialTab: 'models',
        initialModelsView: 'egress',
      }),
    )
    expect(egressHtml).toContain('data-active-view="egress"')
    expect(egressHtml).toContain('data-testid="connect-egress-view"')
    expect(egressHtml).toContain('Provider c1 Egress &amp; Proxy Posture')
    expect(egressHtml).toContain('data-provider-egress="omniroute"')
    expect(egressHtml).not.toContain('id="cx-models-title"')

    const harnessesHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        harness: LIVE_HARNESS,
        vault: LIVE_VAULT,
        initialTab: 'harnesses',
        initialHarnessesView: 'harnesses',
      }),
    )
    expect(harnessesHtml).toContain('data-testid="harnesses-view-switcher"')
    expect(harnessesHtml).toContain('data-active-view="harnesses"')
    expect(harnessesHtml).toContain('data-testid="connect-harnesses-view"')
    expect(harnessesHtml).toContain('Subscription &amp; CLI Harnesses')
    expect(harnessesHtml).toContain('Claude Pro (acpx)')
    expect(harnessesHtml).not.toContain('Claude Max (acpx)')
    expect(harnessesHtml).not.toContain('data-testid="connect-workers-view"')

    const workersHtml = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        harness: LIVE_HARNESS,
        vault: LIVE_VAULT,
        initialTab: 'harnesses',
        initialHarnessesView: 'workers',
      }),
    )
    expect(workersHtml).toContain('data-active-view="workers"')
    expect(workersHtml).toContain('data-testid="connect-workers-view"')
    expect(workersHtml).toContain('Harness workers')

    const ssrEgress = html(await ConnectPage({ searchParams: Promise.resolve({ view: 'egress' }) }))
    expect(ssrEgress).toContain('Models &amp; Providers</h1>')
    expect(ssrEgress).toContain('data-active-view="egress"')

    const ssrHarnesses = html(await HarnessesPage({ searchParams: Promise.resolve({ view: 'workers' }) }))
    expect(ssrHarnesses).toContain('Agent Harnesses</h1>')
    expect(ssrHarnesses).toContain('data-active-view="workers"')
  })

  it('/connect/systems isolates Saved & Quick-Connect and Access Modes & c1 Egress while preserving Spec 0062 default-view egress badges', async () => {
    const defaultSystems = html(
      createElement(ConnectClient, {
        view: { ...LIVE_VIEW, connectors: [] },
        vault: LIVE_VAULT,
        paperclip: LIVE_PAPERCLIP,
        initialTab: 'connectors',
        initialSystemsView: 'integrations',
      }),
    )
    expect(defaultSystems).toContain('data-testid="systems-view-switcher"')
    expect(defaultSystems).toContain('data-active-view="integrations"')
    expect(defaultSystems).not.toContain('<details class="wb-hubmcp-fold">')
    // Spec 0062: default view on /connect/systems keeps Unreachable from c1 badges on Obsidian + lab hosts + Paperclip egress badge
    expect(defaultSystems).toMatch(/data-kind="obsidian"[\s\S]*?data-c1-egress="unreachable_from_c1"/)
    expect(defaultSystems).toMatch(/data-kind="proxmox"[\s\S]*?data-c1-egress="unreachable_from_c1"/)
    expect(defaultSystems).toMatch(/data-paperclip="off"[\s\S]*?data-c1-egress="needs_egress_switch"/)
    expect(defaultSystems).not.toContain('data-testid="systems-boundaries-view"')

    const boundariesSystems = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        vault: LIVE_VAULT,
        paperclip: LIVE_PAPERCLIP,
        initialTab: 'connectors',
        initialSystemsView: 'boundaries',
      }),
    )
    expect(boundariesSystems).toContain('data-active-view="boundaries"')
    expect(boundariesSystems).toContain('data-testid="systems-boundaries-view"')
    expect(boundariesSystems).toContain('data-testid="platform-boundaries-grid"')
    expect(boundariesSystems.match(/data-boundary/g)).toHaveLength(8)

    const ssrBoundaries = html(await SystemsPage({ searchParams: Promise.resolve({ view: 'boundaries' }) }))
    expect(ssrBoundaries).toContain('Service Integrations</h1>')
    expect(ssrBoundaries).toContain('data-active-view="boundaries"')
  })

  it('/connect/identity, /connect/extensions, and /connect/guardrails isolate each single-screen view cleanly', async () => {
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
    expect(ssrGroups).toContain('Identity &amp; SSO</h1>')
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
    expect(mcpHtml).toContain('<details class="wb-hubmcp-fold">')
    expect(mcpHtml).not.toContain('Author Custom Skill')

    const ssrMcp = html(await ExtensionsPage({ searchParams: Promise.resolve({ view: 'mcp' }) }))
    expect(ssrMcp).toContain('Skills &amp; MCP</h1>')
    expect(ssrMcp).toContain('data-active-view="mcp"')

    const vaultGuardrails = html(
      createElement(ConnectClient, {
        view: LIVE_VIEW,
        vault: LIVE_VAULT,
        initialTab: 'policies',
        initialGuardrailsView: 'vault',
      }),
    )
    expect(vaultGuardrails).toContain('data-testid="guardrails-view-switcher"')
    expect(vaultGuardrails).toContain('data-active-view="vault"')
    expect(vaultGuardrails).toContain('data-testid="guardrails-vault-view"')
    expect(vaultGuardrails).toContain('vault:connectors/proxmox')
    expect(vaultGuardrails).toContain('vault:providers/anthropic')

    const ssrVault = html(await GuardrailsPage({ searchParams: Promise.resolve({ view: 'vault' }) }))
    expect(ssrVault).toContain('Guardrails &amp; Vault</h1>')
    expect(ssrVault).toContain('data-active-view="vault"')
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
      'src/components/OperationsApprovalsClient.tsx',
      'src/components/SystemsPageClient.tsx',
      'src/components/SystemsSandboxesClient.tsx',
      'src/app/connect/page.tsx',
      'src/app/connect/harnesses/page.tsx',
      'src/app/connect/systems/page.tsx',
      'src/app/connect/identity/page.tsx',
      'src/app/connect/extensions/page.tsx',
      'src/app/connect/guardrails/page.tsx',
      'src/app/operations/approvals/page.tsx',
      'src/app/systems/page.tsx',
      'src/app/systems/sandboxes/page.tsx',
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
