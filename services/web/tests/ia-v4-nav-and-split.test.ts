// IA v4 (PR #114, Slices 1 & 2): schemaVersion 5 five-drawer navigation with unique pathnames, lossless v1->v2->v3->v4
// migration, depth-2 route extraction (/operations/approvals, /connect/harnesses, /systems/sandboxes), /systems breakup,
// and /connect/* single-switcher de-duplication.
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  DEFAULT_NAV_GROUPS,
  DEFAULT_NAV_ITEMS,
  DEFAULT_WORKSPACE_DOC,
  LEGACY_V1_NAV_GROUPS,
  LEGACY_V1_NAV_ITEMS,
  LEGACY_V2_NAV_GROUPS,
  LEGACY_V2_NAV_ITEMS,
  LEGACY_V3_NAV_GROUPS,
  LEGACY_V3_NAV_ITEMS,
  findMostSpecificNavItem,
  migrateWorkspaceDoc,
  type HubNavItem,
} from '@/lib/hub-workspace-doc'
import { buildNav, currentLink } from '@/lib/nav'
import { loadCatalog } from '@/lib/catalog'
import { QUICK_HARNESSES, type HarnessView } from '@/lib/acpx'
import type { ApprovalsView } from '@/lib/approvals'
import type { BoxTemplate } from '@/lib/box-templates'
import type { WbBoxList, WbBoxStatus } from '@/lib/boxes'
import type { ProxmoxSnapshot, SnapshotState } from '@/lib/hub'
import type { VaultView } from '@/lib/vault'
import type { PendingAsks } from '@/lib/viewer'
import type { WbConnector, WorkbenchView } from '@/lib/workbench-catalog'

let pathname = '/'
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: () => {}, replace: () => {} }),
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`)
  },
}))

const { Shell } = await import('@/components/Shell')
const { ConnectClient } = await import('@/components/ConnectClient')
const { OperationsApprovalsClient } = await import('@/components/OperationsApprovalsClient')
const { SystemsPageClient } = await import('@/components/SystemsPageClient')
const { SystemsSandboxesClient } = await import('@/components/SystemsSandboxesClient')
const { default: ConnectPage } = await import('@/app/connect/page')
const { default: ConnectHarnessesPage } = await import('@/app/connect/harnesses/page')
const { default: ConnectSystemsPage } = await import('@/app/connect/systems/page')
const { default: ConnectExtensionsPage } = await import('@/app/connect/extensions/page')
const { default: ConnectGuardrailsPage } = await import('@/app/connect/guardrails/page')
const { default: ConnectIdentityPage } = await import('@/app/connect/identity/page')
const { default: OperationsApprovalsPage } = await import('@/app/operations/approvals/page')
const { default: SystemsPage } = await import('@/app/systems/page')
const { default: SystemsSandboxesPage } = await import('@/app/systems/sandboxes/page')
const { default: AgentsPage } = await import('@/app/agents/page')

const AT = '2026-12-12T12:00:00Z'
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const LIVE_CONNECTOR: WbConnector = {
  id: 'proxmox',
  name: 'Proxmox VE',
  kind: 'proxmox',
  endpoint_url: 'https://pve.example.com:8006',
  access_mode: 'approval_gated',
  secret_ref: 'vault:connectors/proxmox',
  key_hint: '••••4k1P',
  has_secret_ref: true,
  secret_status: 'ready',
  enabled: true,
  notes: '',
  status: 'connected',
  last_latency_ms: 14,
  last_checked_at: AT,
  version: 1,
  updated_at: AT,
}

const LIVE_WB: WorkbenchView = {
  state: 'on',
  canWrite: true,
  agents: [],
  providers: [],
  models: [],
  connectors: [LIVE_CONNECTOR],
  usage: null,
  marketplace: null,
  notes: {},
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
        run_id: 'run-42',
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

const LIVE_HARNESS: HarnessView = {
  state: 'on',
  note: null,
  workers: {
    count: 1,
    online: 1,
    stale_after_seconds: 90,
    queue: { queued: 0, claimed: 0, running: 1, by_harness: { 'claude-acpx': 1 } },
    workers: [
      {
        worker_id: 'w-pro',
        display_name: 'Worker Pro',
        host_label: 'box-1',
        harnesses: ['claude-acpx', 'codex-acpx'],
        status: 'online',
        state: 'online',
        last_heartbeat_at: AT,
        heartbeat_age_seconds: 5,
        active_job_id: null,
        created_at: AT,
        updated_at: AT,
      },
    ],
  },
}

describe('IA v4 schemaVersion 5 sidebar, SSR_SIDE_LINKS=5, and 1:1 nav.ts sync', () => {
  it('defines 5 pinned core links, 6 default-closed drawers, and 24 unique pathnames with zero query strings', () => {
    expect(DEFAULT_WORKSPACE_DOC.schemaVersion).toBe(5)

    const core = DEFAULT_NAV_ITEMS.filter((i) => i.group === 'core')
    expect(core.map((i) => [i.label, i.href])).toEqual([
      ['Home', '/'],
      ['Chat', '/chat'],
      ['Work', '/work'],
      ['Agents', '/agents'],
      ['Studio', '/studio'],
    ])

    expect(DEFAULT_NAV_GROUPS).toEqual([
      { id: 'operations', label: 'Operations', icon: 'activity', defaultOpen: false },
      { id: 'connect', label: 'AI & Harnesses', icon: 'cpu', defaultOpen: false },
      { id: 'knowledge', label: 'Knowledge', icon: 'book', defaultOpen: false },
      { id: 'infra', label: 'Infrastructure', icon: 'server', defaultOpen: false },
      { id: 'developer', label: 'Developer', icon: 'code', defaultOpen: false },
      { id: 'admin', label: 'Admin', icon: 'settings', defaultOpen: false },
    ])

    expect(DEFAULT_NAV_ITEMS).toHaveLength(24)
    const hrefs = DEFAULT_NAV_ITEMS.map((i) => i.href)
    expect(new Set(hrefs).size).toBe(24)
    for (const h of hrefs) {
      expect(h, `${h} must be a pure pathname`).not.toContain('?')
      expect(h, `${h} must not contain a hash`).not.toContain('#')
    }

    // Every item highlights uniquely by pathname alone
    for (const item of DEFAULT_NAV_ITEMS) {
      expect(findMostSpecificNavItem(DEFAULT_NAV_ITEMS, item.href)?.id).toBe(item.id)
    }

    // SSR <nav id="side"> keeps exact 5 core links when drawers are closed (CI SSR_SIDE_LINKS=5 gate)
    pathname = '/'
    const shellHtml = html(createElement(Shell, { nav: buildNav(loadCatalog('catalog')), children: createElement('p', null, 'ok') }))
    const sideHtml = shellHtml.match(/<nav id="side"[\s\S]*?<\/nav>/)?.[0] ?? ''
    expect((sideHtml.match(/<a /g) ?? []).length).toBe(5)
  })

  it('syncs src/lib/nav.ts labels, groups, and longest-prefix currentLink 1:1 with v4 DEFAULT_NAV_ITEMS', () => {
    const nav = buildNav(loadCatalog('catalog'))
    expect(nav.sections.map((s) => [s.id, s.label])).toEqual([
      ['core', 'Core'],
      ['operations', 'Operations'],
      ['connect', 'AI & Harnesses'],
      ['knowledge', 'Knowledge'],
      ['infra', 'Infrastructure'],
      ['developer', 'Developer'],
      ['admin', 'Admin'],
    ])

    for (const group of DEFAULT_NAV_GROUPS) {
      const expected = DEFAULT_NAV_ITEMS
        .filter((i) => i.group === group.id && i.id !== 'profile')
        .map((i) => [i.label, i.href])
      const actual = nav.sections.find((s) => s.id === group.id)?.links.map((i) => [i.label, i.href])
      expect(actual).toEqual(expected)
    }
    expect(nav.account.map((i) => [i.label, i.href])).toEqual([['Preferences', '/profile']])

    expect(currentLink(nav, '/operations/approvals')).toMatchObject({ id: 'approvals', label: 'Approvals' })
    expect(currentLink(nav, '/connect/harnesses')).toMatchObject({ id: 'connect-harnesses', label: 'Agent Harnesses' })
    expect(currentLink(nav, '/systems/sandboxes')).toMatchObject({ id: 'sandboxes', label: 'Sandboxes & Boxes' })
    expect(currentLink(nav, '/systems')).toMatchObject({ id: 'systems', label: 'Fleet & Hosts' })
    expect(currentLink(nav, '/connect/systems')).toMatchObject({ id: 'connect-sys', label: 'Service Integrations' })
    expect(currentLink(nav, '/connect')).toMatchObject({ id: 'connect-ai', label: 'Models & Providers' })
  })
})

describe('lossless migrateWorkspaceDoc v1 -> v2 -> v3 -> v4 chain', () => {
  it('auto-upgrades untouched v1, v2, and v3 docs to schemaVersion 5 defaults while preserving theme, density, and pages', () => {
    const customPages = [
      ...DEFAULT_WORKSPACE_DOC.pages,
      { id: 'pg-1', slug: 'ops', name: 'Ops', kind: 'custom' as const, blocks: [] },
    ]
    for (const legacy of [
      { schemaVersion: 1, theme: 'hill90', density: 'compact', navGroups: LEGACY_V1_NAV_GROUPS, navItems: LEGACY_V1_NAV_ITEMS, pages: customPages },
      { schemaVersion: 2, theme: 'github', density: 'comfortable', navGroups: LEGACY_V2_NAV_GROUPS, navItems: LEGACY_V2_NAV_ITEMS, pages: customPages },
      { schemaVersion: 3, theme: 'azure', density: 'compact', navGroups: LEGACY_V3_NAV_GROUPS, navItems: LEGACY_V3_NAV_ITEMS, pages: customPages },
    ]) {
      const out = migrateWorkspaceDoc(legacy)!
      expect(out.schemaVersion).toBe(5)
      expect(out.navGroups).toEqual(DEFAULT_NAV_GROUPS)
      expect(out.navItems).toEqual(DEFAULT_NAV_ITEMS)
      expect(out.theme).toBe(legacy.theme)
      expect(out.density).toBe(legacy.density)
      expect(out.pages).toBe(customPages)
    }
  })

  it('preserves user-edited items, custom drawers, and deleted defaults (including deleted connect-apr) when upgrading v3 -> v4', () => {
    const customDrawer = { id: 'team-links', label: 'Team Links', icon: 'star', defaultOpen: true }
    const customItem: HubNavItem = {
      id: 'team-runbook',
      label: 'Runbook',
      href: '/p/runbook',
      icon: 'book',
      group: 'team-links',
    }
    const renamedSystems: HubNavItem = {
      ...LEGACY_V3_NAV_ITEMS.find((i) => i.id === 'systems')!,
      label: 'My Rack Wall',
    }

    // Case A: user deleted connect-apr in v3 -> approvals is NOT re-added in v4, while new v4 routes (connect-harnesses, sandboxes) are appended
    const deletedAprV3 = {
      schemaVersion: 3,
      theme: 'hill90',
      density: 'compact',
      navGroups: [...LEGACY_V3_NAV_GROUPS, customDrawer],
      navItems: LEGACY_V3_NAV_ITEMS
        .filter((i) => i.id !== 'connect-apr' && i.id !== 'signals')
        .map((i) => (i.id === 'systems' ? renamedSystems : i))
        .concat([customItem]),
      pages: DEFAULT_WORKSPACE_DOC.pages,
    }
    const outDeleted = migrateWorkspaceDoc(deletedAprV3)!
    expect(outDeleted.schemaVersion).toBe(5)
    const byIdDeleted = new Map(outDeleted.navItems.map((i) => [i.id, i]))
    expect(byIdDeleted.has('connect-apr')).toBe(false)
    expect(byIdDeleted.has('approvals')).toBe(false)
    expect(byIdDeleted.has('signals')).toBe(false)
    expect(byIdDeleted.get('systems')).toEqual(renamedSystems)
    expect(byIdDeleted.get('team-runbook')).toEqual(customItem)
    expect(byIdDeleted.get('connect-harnesses')).toMatchObject({ href: '/connect/harnesses', group: 'connect' })
    expect(byIdDeleted.get('sandboxes')).toMatchObject({ href: '/systems/sandboxes', group: 'infra' })
    expect(byIdDeleted.get('runs')).toMatchObject({ href: '/runs', group: 'operations' })
    expect(byIdDeleted.get('loops')).toMatchObject({ label: 'Workflows', group: 'operations' })
    expect(outDeleted.navGroups.some((g) => g.id === 'team-links')).toBe(true)
    expect(outDeleted.navGroups[0]?.id).toBe('operations')

    // Case B: untouched connect-apr in a customized v3 doc remaps cleanly to approvals (/operations/approvals)
    const keptAprV3 = {
      ...deletedAprV3,
      navItems: LEGACY_V3_NAV_ITEMS
        .map((i) => (i.id === 'systems' ? renamedSystems : i))
        .concat([customItem]),
    }
    const outKept = migrateWorkspaceDoc(keptAprV3)!
    const byIdKept = new Map(outKept.navItems.map((i) => [i.id, i]))
    expect(byIdKept.has('connect-apr')).toBe(false)
    expect(byIdKept.get('approvals')).toMatchObject({
      id: 'approvals',
      label: 'Approvals',
      href: '/operations/approvals',
      group: 'operations',
    })

    // Case C: user already had a custom nav item with id 'approvals' -> BOTH survive without collision or data loss
    const customApprovals: HubNavItem = {
      id: 'approvals',
      label: 'My Custom Approvals',
      href: '/p/custom-approvals',
      icon: 'star',
      group: 'team-links',
    }
    const collidingV3 = {
      ...deletedAprV3,
      navItems: [customApprovals, ...LEGACY_V3_NAV_ITEMS],
    }
    const outCollide = migrateWorkspaceDoc(collidingV3)!
    const byIdCollide = new Map(outCollide.navItems.map((i) => [i.id, i]))
    expect(byIdCollide.get('approvals')).toEqual(customApprovals)
    expect(byIdCollide.get('connect-apr')).toMatchObject({
      id: 'connect-apr',
      label: 'Approvals',
      href: '/operations/approvals',
      group: 'operations',
    })
  })
})

describe('legacy query and tab redirects across /connect, /connect/systems, /systems, and /agents', () => {
  it('redirects moved sub-views to their canonical IA v4 depth-2 routes', async () => {
    await expect(ConnectPage({ searchParams: Promise.resolve({ view: 'harnesses' }) })).rejects.toThrow(
      'REDIRECT:/connect/harnesses',
    )
    await expect(ConnectPage({ searchParams: Promise.resolve({ view: 'workers' }) })).rejects.toThrow(
      'REDIRECT:/connect/harnesses?view=workers',
    )
    await expect(ConnectPage({ searchParams: Promise.resolve({ tab: 'harnesses' }) })).rejects.toThrow(
      'REDIRECT:/connect/harnesses',
    )
    await expect(ConnectSystemsPage({ searchParams: Promise.resolve({ view: 'approvals' }) })).rejects.toThrow(
      'REDIRECT:/operations/approvals',
    )
    await expect(ConnectSystemsPage({ searchParams: Promise.resolve({ view: 'vault' }) })).rejects.toThrow(
      'REDIRECT:/connect/guardrails?view=vault',
    )
    await expect(SystemsPage({ searchParams: Promise.resolve({ view: 'boxes' }) })).rejects.toThrow(
      'REDIRECT:/systems/sandboxes',
    )
    await expect(SystemsPage({ searchParams: Promise.resolve({ view: 'sandboxes' }) })).rejects.toThrow(
      'REDIRECT:/systems/sandboxes',
    )
    await expect(AgentsPage({ searchParams: Promise.resolve({ view: 'boxes' }) })).rejects.toThrow(
      'REDIRECT:/systems/sandboxes',
    )
  })
})

describe('3 new depth-2 routes: /operations/approvals, /connect/harnesses, and /systems/sandboxes', () => {
  it('/operations/approvals renders Approvals & Human Gates with writes, asks (live + UX-05-safe offline), and rules views', async () => {
    const ssrOffline = html(await OperationsApprovalsPage({ searchParams: Promise.resolve({ view: 'asks' }) }))
    expect(ssrOffline).toContain('Approvals &amp; Human Gates</h1>')
    expect(ssrOffline).toContain('data-testid="operations-approvals-switcher"')
    expect(ssrOffline).toContain('data-active-view="asks"')
    expect(ssrOffline).toContain('Not connected.')
    // UX-05 invariant: zero <li> elements inside degraded offline view
    expect(ssrOffline).not.toContain('<li')

    const writesHtml = html(
      createElement(OperationsApprovalsClient, {
        initialView: 'writes',
        loopConfigured: true,
        view: LIVE_WB,
        approvals: LIVE_APPROVALS,
        vault: LIVE_VAULT,
        asks: { known: true, items: [], truncated: false },
      }),
    )
    expect(writesHtml).toContain('data-testid="approvals-writes-view"')
    expect(writesHtml).toContain('proxmox.start_vm')
    expect(writesHtml).not.toContain('data-testid="approvals-asks-view"')

    const asksLive: PendingAsks = {
      known: true,
      truncated: false,
      items: [{ run_id: 'run-ask-7', graph_id: 'deploy_gate', created_at: AT, updated_at: AT }],
    }
    const asksHtml = html(
      createElement(OperationsApprovalsClient, {
        initialView: 'asks',
        loopConfigured: true,
        view: LIVE_WB,
        approvals: LIVE_APPROVALS,
        vault: LIVE_VAULT,
        asks: asksLive,
      }),
    )
    expect(asksHtml).toContain('data-testid="approvals-asks-view"')
    expect(asksHtml).toContain('data-paused-run="run-ask-7"')
    expect(asksHtml).toContain('href="/runs/run-ask-7"')

    const rulesHtml = html(
      createElement(OperationsApprovalsClient, {
        initialView: 'rules',
        loopConfigured: true,
        view: LIVE_WB,
        approvals: LIVE_APPROVALS,
        vault: LIVE_VAULT,
        asks: asksLive,
      }),
    )
    expect(rulesHtml).toContain('data-testid="approvals-rules-view"')
    expect(rulesHtml).toContain('Approval-Gated Systems')
    expect(rulesHtml).toContain('Proxmox VE')
  })

  it('/connect/harnesses renders Agent Harnesses with Claude Pro (acpx) label while preserving claude-max-acpx IDs', async () => {
    const claudeEntry = QUICK_HARNESSES.find((h) => h.harness === 'claude-acpx')!
    expect(claudeEntry.provider_id).toBe('claude-max-acpx')
    expect(claudeEntry.model_id).toBe('claude-max-acpx/default')
    expect(claudeEntry.display_name).toBe('Claude Pro (acpx)')

    const ssrDefault = html(await ConnectHarnessesPage({ searchParams: Promise.resolve({}) }))
    expect(ssrDefault).toContain('Agent Harnesses</h1>')
    expect(ssrDefault).toContain('data-testid="harnesses-view-switcher"')
    expect(ssrDefault).toContain('data-active-view="harnesses"')
    expect(ssrDefault).toContain('Claude Pro (acpx)')
    expect(ssrDefault).not.toContain('Claude Max (acpx)')
    expect(ssrDefault).not.toContain('class="cx-nav"')

    const workersHtml = html(
      createElement(ConnectClient, {
        view: LIVE_WB,
        harness: LIVE_HARNESS,
        vault: LIVE_VAULT,
        initialTab: 'harnesses',
        initialHarnessesView: 'workers',
      }),
    )
    expect(workersHtml).toContain('data-active-view="workers"')
    expect(workersHtml).toContain('data-testid="connect-workers-view"')
    expect(workersHtml).toContain('Worker Pro')
  })

  it('/systems/sandboxes renders Sandboxes & Boxes with BoxTemplateBuilder (?view=templates) and Active Agent Boxes (?view=active)', async () => {
    const ssrTemplates = html(await SystemsSandboxesPage({ searchParams: Promise.resolve({}) }))
    expect(ssrTemplates).toContain('Sandboxes &amp; Boxes</h1>')
    expect(ssrTemplates).toContain('data-testid="sandboxes-view-switcher"')
    expect(ssrTemplates).toContain('data-active-view="templates"')
    expect(ssrTemplates).toContain('id="systems-box-builder"')
    expect(ssrTemplates).toContain('id="sys-boxes-title"')

    const ssrActiveOffline = html(await SystemsSandboxesPage({ searchParams: Promise.resolve({ view: 'active' }) }))
    expect(ssrActiveOffline).toContain('data-active-view="active"')
    expect(ssrActiveOffline).toContain('data-testid="sandboxes-active-view"')
    expect(ssrActiveOffline).toContain('Not connected.')
    expect(ssrActiveOffline).not.toContain('<li')

    const tpl: BoxTemplate = {
      template_id: 'bt-0123456789abcdef',
      name: 'Dev Box',
      description: 'Hardened dev container',
      base_image: `ghcr.io/example/box@sha256:${'a'.repeat(64)}`,
      command: ['sleep', '1800'],
      cpu_millicores: 500,
      memory_mb: 512,
      ephemeral_mb: 1024,
      timeout_seconds: 1800,
      egress_policy: 'deny_all',
      allowed_hosts: [],
      connector_ids: [],
      created_by: 'admin',
      created_at: AT,
      updated_at: AT,
    }
    const boxStatus: WbBoxStatus = {
      live_enabled: true,
      target: 'c1',
      target_namespace: 'agent-boxes',
      active_count: 1,
      max_active: 4,
    }
    const boxList: WbBoxList = {
      count: 1,
      limit: 20,
      live_enabled: true,
      active_count: 1,
      boxes: [
        {
          box_id: 'bx-01234567',
          agent_id: 'builder-1',
          run_id: null,
          target: 'c1',
          status: 'running',
          exit_code: null,
          dry_run: false,
          k8s_namespace: 'agent-boxes',
          k8s_job_name: 'agent-box-99',
          pod_name: null,
          command_summary: 'sleep 1800',
          log_lines_read: 0,
          created_by: 'admin',
          started_at: AT,
          finished_at: null,
          created_at: AT,
          updated_at: AT,
        },
      ],
    }
    const activeLiveHtml = html(
      createElement(SystemsSandboxesClient, {
        initialView: 'active',
        state: 'on',
        templates: [tpl],
        agents: [],
        connectors: [LIVE_CONNECTOR],
        canWrite: true,
        boxStatus,
        boxList,
        boxNote: null,
      }),
    )
    expect(activeLiveHtml).toContain('data-box-row="bx-01234567"')
    expect(activeLiveHtml).toContain('href="/agents?agent=builder-1&amp;tab=box"')
  })
})

describe('/systems breakup into single-screen Fleet & Hosts (?view=fleet|proxmox) and /connect/* 1:1 headings', () => {
  it('/systems isolates Command Center & Fleet Table from Proxmox Racks & Storage and retires inline Connected Systems & BoxTemplateBuilder', async () => {
    const ssrFleet = html(await SystemsPage({ searchParams: Promise.resolve({}) }))
    expect(ssrFleet).toContain('Fleet &amp; Hosts</h1>')
    expect(ssrFleet).toContain('data-testid="systems-page-view-switcher"')
    expect(ssrFleet).toContain('data-active-view="fleet"')
    expect(ssrFleet).toContain('data-testid="systems-command"')
    expect(ssrFleet).not.toContain('data-testid="systems-overview"')
    expect(ssrFleet).not.toContain('id="systems-box-builder"')
    expect(ssrFleet).not.toContain('data-testid="systems-proxmox-view"')
    expect(ssrFleet).toContain('href="/systems/sandboxes"')
    expect(ssrFleet).toContain('href="/connect/systems"')

    const pxLive: SnapshotState<{ snapshot: ProxmoxSnapshot }> = {
      connected: true,
      snapshot: {
        generatedAt: AT,
        ageSeconds: 12,
        stale: false,
        partial: false,
        resources: [
          { id: 'node/pve01', type: 'node', name: 'pve01', node: 'pve01', status: 'online', cpu: 0.2, maxcpu: 16, mem: 8 * 2 ** 30, maxmem: 64 * 2 ** 30, disk: 40 * 2 ** 30, maxdisk: 500 * 2 ** 30, uptime: 86400 },
        ],
      },
    }
    const proxmoxHtml = html(
      createElement(SystemsPageClient, {
        initialView: 'proxmox',
        tiles: [],
        rows: [],
        live: null,
        proxmox: pxLive,
      }),
    )
    expect(proxmoxHtml).toContain('data-active-view="proxmox"')
    expect(proxmoxHtml).toContain('data-testid="systems-proxmox-view"')
    expect(proxmoxHtml).toContain('Proxmox Racks &amp; Storage')
    expect(proxmoxHtml).toContain('pve01')
    expect(proxmoxHtml).not.toContain('data-testid="systems-command"')

    // Client hash listener forwards legacy #sys-boxes-title / #systems-box-builder links to /systems/sandboxes
    const clientSrc = src('src/components/SystemsPageClient.tsx')
    expect(clientSrc).toContain('#sys-boxes-title')
    expect(clientSrc).toContain('#systems-box-builder')
    expect(clientSrc).toContain("window.location.replace('/systems/sandboxes')")
  })

  it('aligns all 6 /connect/* h1 headings 1:1 with sidebar labels and renders zero horizontal ConnectNav bars', async () => {
    const pages: Array<[string, string]> = [
      [html(await ConnectPage({ searchParams: Promise.resolve({}) })), 'Models &amp; Providers'],
      [html(await ConnectHarnessesPage({ searchParams: Promise.resolve({}) })), 'Agent Harnesses'],
      [html(await ConnectSystemsPage({ searchParams: Promise.resolve({}) })), 'Service Integrations'],
      [html(await ConnectExtensionsPage({ searchParams: Promise.resolve({}) })), 'Skills &amp; MCP'],
      [html(await ConnectGuardrailsPage({ searchParams: Promise.resolve({}) })), 'Guardrails &amp; Vault'],
      [html(await ConnectIdentityPage({ searchParams: Promise.resolve({}) })), 'Identity &amp; SSO'],
    ]
    for (const [markup, expectedH1] of pages) {
      expect(markup).toMatch(new RegExp(`<h1>[\\s\\S]*?${expectedH1}<\\/h1>`))
      expect(markup).not.toContain('class="cx-nav"')
      expect(markup.match(/role="tablist"/g)).toHaveLength(1)
    }
  })
})
