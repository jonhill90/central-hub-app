// Spec 0078: Cloudflare is a real platform connector (loop-engine's `cloudflare` kind: list zones and DNS records, and an
// approval-gated record upsert), no longer "catalog only" on /connect; and hub-mcp's six new tools (the shared /chat
// threads, the connector approval queue and the MCP gateway's policy) on its inventory. The web app restates
// loop-engine's kinds and hub-mcp's tool list by name (AGENTS.md rule 9); services/loop-engine/tests/
// test_spec0078_cloudflare_and_actor.py and services/mcp/tests/test_spec0078_chat_approvals_and_gateway.py prove the
// other side.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CONNECTOR_KINDS, checkConnector, connectorOut } from '@/lib/workbench-control'
import {
  CONNECTOR_KIND_CHOICES, CONNECTOR_KIND_LABELS, CONNECTOR_TEMPLATES, HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT, TOOLS,
  type WbConnector, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { PLATFORM_CONNECTORS, platformPillar } from '@/lib/connector-pillars'
import { ConnectPillars } from '@/components/ConnectPillars'
import { c1EgressStatus } from '@/lib/c1-egress'
import { BRAND_MARKS, connectorSlug } from '@/lib/brand-icons'
import { healthTiles, type CommandInput } from '@/lib/systems-command'

const T = '2026-12-08T09:00:00.000000+00:00'
const CF_API = 'https://api.cloudflare.com/client/v4'
const cf = (over: Partial<WbConnector> = {}): WbConnector => ({
  id: 'cloudflare', name: 'Cloudflare', kind: 'cloudflare', endpoint_url: CF_API, access_mode: 'read_only',
  secret_ref: 'vault:connectors/cloudflare', key_hint: null, enabled: true, notes: '', status: 'connected', last_latency_ms: 40,
  last_checked_at: T, has_secret_ref: true, version: 1, updated_at: T, secret_status: 'ready', ...over,
})
const view = (connectors: WbConnector[]): WorkbenchView => ({ state: 'on', canWrite: true, agents: [], providers: [], models: [], usage: null, connectors, notes: {} })

describe('Cloudflare as a platform connector (spec 0078)', () => {
  it('is a connector kind in both restated lists, matching loop-engine\'s CONNECTOR_KINDS', () => {
    expect([...CONNECTOR_KINDS]).toEqual([...CONNECTOR_KIND_CHOICES])
    expect(CONNECTOR_KINDS).toContain('cloudflare')
    expect(CONNECTOR_KIND_LABELS.cloudflare).toBe('Cloudflare')
  })

  it('has a read-only quick-connect template on Cloudflare\'s API that the server\'s rules take', () => {
    const t = CONNECTOR_TEMPLATES.find((x) => x.kind === 'cloudflare')!
    expect(t).toMatchObject({ id: 'cloudflare', endpoint: CF_API, access_mode: 'read_only', secret_ref: 'vault:connectors/cloudflare' })
    expect(checkConnector({ id: t.id, name: t.name, kind: t.kind, endpoint_url: t.endpoint, access_mode: t.access_mode, secret_ref: t.secret_ref }, null))
      .toMatchObject({ kind: 'cloudflare', endpoint_url: CF_API })
    expect(checkConnector({ id: 'cf2', name: 'CF', kind: 'cloudflare', endpoint_url: CF_API, access_mode: 'approval_gated', secret_ref: 'vault:connectors/cf2' }, null))
      .toMatchObject({ access_mode: 'approval_gated' })
  })

  it('is reachable from c1 (public HTTPS on 443), and the kind on a private name is not', () => {
    expect(c1EgressStatus('cloudflare', CF_API, {}).status).toBe('reachable')
    expect(c1EgressStatus('cloudflare', 'https://cf.example.lan/client/v4', {}).status).toBe('unreachable_from_c1')
    const shown = connectorOut({ ...cf() }) as { c1_egress: { status: string } } | null
    expect(shown?.c1_egress.status).toBe('reachable')
  })

  it('has its own Simple Icons mark', () => {
    expect(connectorSlug('cloudflare')).toBe('cloudflare')
    expect(BRAND_MARKS.cloudflare).toMatchObject({ title: 'Cloudflare', source: 'simple-icons', upstream: 'cloudflare', accent: false })
  })

  it('pillar 2 shows it configurable and testable: not connected until saved, then its saved state and Test', () => {
    expect(PLATFORM_CONNECTORS.find((p) => p.id === 'cloudflare')).toMatchObject({ kind: 'cloudflare', template: 'cloudflare', brand: 'cloudflare' })
    expect(PLATFORM_CONNECTORS.every((p) => p.kind !== null)).toBe(true)
    const none = platformPillar(view([])).find((e) => e.id === 'cloudflare')!
    expect(none).toMatchObject({ state: 'off', status: 'Not connected', mode: 'read_only', boundary: 'OpenBao vault · connectors/cloudflare', testId: null, configureHref: '/connect/systems' })
    expect(none.note).toBeUndefined()
    const saved = platformPillar(view([cf({ access_mode: 'approval_gated' })])).find((e) => e.id === 'cloudflare')!
    expect(saved).toMatchObject({ state: 'live', status: 'Connected', mode: 'approval_gated', testId: 'cloudflare' })
    const auth = platformPillar(view([cf({ status: 'auth_required' })])).find((e) => e.id === 'cloudflare')!
    expect(auth).toMatchObject({ state: 'degraded', status: 'Auth required' })
    const h = renderToStaticMarkup(createElement(ConnectPillars, { ai: [], platform: platformPillar(view([cf()])), canTest: true }))
    expect(h).toContain('data-connector="cloudflare" data-state="live"')
    expect(h).not.toContain('data-state="catalog"')
    expect(h).not.toContain('Catalog only')
  })

  it('/systems\' edge tile no longer says loop-engine has no Cloudflare kind', () => {
    const edge = healthTiles({ cards: [], proxmox: { connected: false, reason: 'none' }, connectors: [], gap: null, paperclip: { state: 'off', status: null, note: null }, inCluster: false } as unknown as CommandInput)
      .find((t) => t.id === 'edge')!
    expect(edge.callout?.text).not.toMatch(/no Cloudflare connector kind/)
    expect(edge.callout).toMatchObject({ href: '/connect/systems', label: 'Connect Cloudflare' })
  })
})

describe('hub-mcp\'s spec 0078 tools on the inventory', () => {
  const hub = TOOLS.filter((t) => t.group === 'hub-mcp')
  it('lists the six new tools in the server\'s order, before spec 0080\'s two and ASK-25\'s two: the chat and approval writes admin-gated, the rest read-only', () => {
    expect(hub.slice(-10, -4).map((t) => [t.id, t.writes])).toEqual([
      ['chat_list_threads', false], ['chat_read_thread', false], ['chat_send', true], ['approval_list', false],
      ['approval_decide', true], ['gateway_policy_status', false],
    ])
    expect([HUB_MCP_TOOL_COUNT, HUB_MCP_TOOL_COUNT - HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_ADMIN_TOOL_COUNT]).toEqual([39, 25, 14])  // spec 0080's two gateway tools + ASK-25's two capability tools since
    for (const id of ['chat_list_threads', 'chat_read_thread', 'chat_send', 'approval_list', 'approval_decide']) {
      expect(hub.find((t) => t.id === id)!.summary, id).toMatch(/\(admin\)$/)
    }
    expect(hub.find((t) => t.id === 'approval_decide')!.summary).toMatch(/you did not request/)
  })
})
