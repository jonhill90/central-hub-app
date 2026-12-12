// Spec 0077: /systems' Infrastructure Command Center (four honesty-tagged health tiles and a filterable fleet table),
// /connect's two pillars (AI Connectors & Agent Gateways with the MCP Gateway, and Platform & Infrastructure Connectors
// with Cloudflare, each with its capability mode and secret boundary), /connect/identity's auth replaceability matrix and
// its three-file exit path, and /chat's phone-first command workspace (threads rail and drawer, pins, rename, search,
// slash chips, rich replies with action cards, and the Web · Phone · Rex channels strip). The pages render on the server
// with loop control off; the pure halves are tested on fixtures.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { ProxmoxSnapshot } from '@/lib/hub'
import { buildSystemsOverview, type SystemsInput } from '@/lib/systems-overview'
import { FLEET_ALL, VPS_SERVICES, connectorsRead, filterFleet, fleetFacets, fleetRows, healthTiles, vpsServices, type CommandInput } from '@/lib/systems-command'
import { SystemsCommandView } from '@/components/SystemsCommandView'
import { PLATFORM_CONNECTORS, aiPillar, boundaryOf, platformPillar } from '@/lib/connector-pillars'
import { ConnectPillars } from '@/components/ConnectPillars'
import { IDP_OPTIONS, OIDC_SWAP_FILES, activeLabel, activeOption, oidcContract } from '@/lib/auth-replaceability'
import { AuthReplaceabilityPanel } from '@/components/AuthReplaceabilityPanel'
import { identityView, type IdentityView } from '@/lib/identity'
import { loadConfig } from '@/lib/auth/config'
import {
  CHAT_CHANNELS, PINS_KEY, SLASH_COMMANDS, arrangeThreads, channelsLine, hasDefaultTitle, layoutFlow, parseFlow, parseSlash, readPins, safeHref,
  slashDraft, threadPills, threadTitle, titleFromPrompt, togglePin, turnCards,
} from '@/lib/chat-workspace'
import type { WbChatThread } from '@/lib/chat-threads'
import { ChannelsStrip, RichMessage, SlashChips, ThreadRow, TurnCards } from '@/components/ChatWorkspace'
import { ChatWorkspaceClient } from '@/components/ChatWorkspaceClient'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT, type WbAgent, type WbConnector, type WbProvider, type WorkbenchView } from '@/lib/workbench-catalog'
import type { HarnessView } from '@/lib/acpx'

vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))
const { default: Systems } = await import('@/app/systems/page')
const { default: ConnectPage } = await import('@/app/connect/page')
const { default: IdentityPage } = await import('@/app/connect/identity/page')

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(path.join(__dirname, '..', f), 'utf8')
const LEAK = new RegExp(['/' + 'Users/', 'agent-' + 'notebook', 'ts' + '\\.net', '\\b10\\.\\d+\\.\\d+\\.\\d+', '\\b192\\.168\\.\\d+\\.\\d+', '\\bJon\\b'].join('|'))
const T = '2026-12-07T09:00:00.000000+00:00'
afterEach(() => { delete process.env.HUB_FEED_DIR; delete process.env.HUB_ALLOW_OPEN_DATA })

// --- fixtures ---------------------------------------------------------------------------------------------------------------

const conn = (over: Partial<WbConnector>): WbConnector => ({
  id: 'c', name: 'c', kind: 'git_forge', endpoint_url: 'https://192.0.2.7:8443/api', access_mode: 'read_only', secret_ref: null, key_hint: null, enabled: true, notes: '',
  status: 'connected', last_latency_ms: 12, last_checked_at: T, has_secret_ref: false, version: 1, updated_at: T, secret_status: 'not_required', ...over,
})
const prov = (over: Partial<WbProvider>): WbProvider => ({
  provider_id: 'p', display_name: 'P', kind: 'openai_compatible', base_url: 'https://api.example.com/v1', secret_ref: null, key_hint: null, enabled: true,
  status: 'connected', latency_ms: 10, last_checked_at: T, has_secret_ref: false, created_at: T, updated_at: T, secret_status: 'ready', ...over,
})
const CONNECTORS: WbConnector[] = [
  conn({ id: 'github', name: 'GitHub', kind: 'git_forge', secret_ref: 'openbao:c1/connectors/github' }),
  conn({ id: 'proxmox', name: 'Proxmox VE', kind: 'proxmox', access_mode: 'approval_gated', status: 'unreachable', secret_ref: 'vault:connectors/proxmox' }),
  conn({ id: 'omniroute', name: 'OmniRoute router', kind: 'obsidian', status: 'not_tested' }),
  conn({ id: 'hub-mcp', name: 'hub-mcp', kind: 'mcp_server' }),
  conn({ id: 'docs-mcp', name: 'Docs MCP', kind: 'mcp_server', status: 'not_tested' }),
  conn({ id: 'paperclip', name: 'Paperclip', kind: 'paperclip', access_mode: 'approval_gated' }),
]
const VIEW: WorkbenchView = {
  state: 'on', canWrite: true, agents: [], usage: null, notes: {}, models: [], connectors: CONNECTORS,
  providers: [
    prov({ provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com' }),
    prov({ provider_id: 'omniroute', display_name: 'OmniRoute', base_url: 'https://router.example.com/v1', status: 'auth_required' }),
    prov({ provider_id: 'gemini-sub', display_name: 'Gemini', kind: 'acpx_harness', base_url: 'acpx://gemini-acpx', harness: 'gemini-acpx', secret_status: 'subscription_harness' }),
  ],
}
const OFF_VIEW: WorkbenchView = { state: 'off', canWrite: false, agents: null, providers: null, models: null, usage: null, connectors: null, notes: {} }
const HARNESS: HarnessView = { state: 'on', note: null, workers: { workers: [], count: 2, online: 1, stale_after_seconds: 90, queue: { queued: 0, claimed: 0, running: 0, by_harness: {} } } }
const SNAP: ProxmoxSnapshot = {
  generatedAt: T, ageSeconds: 120, stale: false, partial: false,
  resources: [
    { type: 'node', id: 'node/pve1', name: 'pve1', node: 'pve1', status: 'online', cpu: 0.5, maxcpu: 8, mem: 8 * 2 ** 30, maxmem: 32 * 2 ** 30, disk: null, maxdisk: null, uptime: 3600 },
    { type: 'node', id: 'node/pve2', name: 'pve2', node: 'pve2', status: 'online', cpu: 0.25, maxcpu: 8, mem: 8 * 2 ** 30, maxmem: 32 * 2 ** 30, disk: null, maxdisk: null, uptime: 3600 },
    { type: 'qemu', id: 'qemu/101', name: 'talos-cp', node: 'pve1', status: 'running', cpu: 0.9, maxcpu: 4, mem: 7 * 2 ** 30, maxmem: 8 * 2 ** 30, disk: 1, maxdisk: 10, uptime: 60 },
    { type: 'lxc', id: 'lxc/200', name: 'dns', node: 'pve2', status: 'stopped', cpu: null, maxcpu: 1, mem: null, maxmem: null, disk: null, maxdisk: null, uptime: null },
    { type: 'storage', id: 'storage/pve1/local', name: 'local', node: 'pve1', status: 'available', cpu: null, maxcpu: null, mem: null, maxmem: null, disk: 50 * 2 ** 30, maxdisk: 100 * 2 ** 30, uptime: null },
  ],
}
const OVERVIEW: SystemsInput = {
  inCluster: true, loopConfigured: true, workbench: { state: 'on', agents: [], connectors: CONNECTORS, notes: {} },
  runs: null, proxmox: { connected: true, snapshot: SNAP }, facts: { available: false, reason: 'the fact graph is not connected' } as never,
  vault: { state: 'off', status: null, note: null }, paperclip: { state: 'on', status: { enabled: true, proxy: { configured: true, hosts: 2 }, c1_egress: { reachable: true } as never, actions: [], connectors: [] }, note: null },
}
const input = (over: Partial<CommandInput> = {}): CommandInput => ({
  cards: buildSystemsOverview(OVERVIEW), proxmox: OVERVIEW.proxmox, connectors: CONNECTORS, gap: null, paperclip: OVERVIEW.paperclip, inCluster: true, ...over,
})

// --- 1. /systems ---------------------------------------------------------------------------------------------------------------

describe('/systems: the Infrastructure Command Center (spec 0077)', () => {
  it('has four health tiles, c1, the VPS, the hypervisor and the edge, each with an honesty tag', () => {
    const tiles = healthTiles(input())
    expect(tiles.map((t) => t.id)).toEqual(['c1', 'vps', 'hypervisor', 'edge'])
    for (const t of tiles) expect(t.honesty.length, t.id).toBeGreaterThan(4)
    const [c1, vps, hyper, edge] = tiles
    expect(c1.honesty).toBe('Live read · this request')
    expect(c1.facts.find((f) => f.label === 'Argo CD apps')?.value).toBe('not read by this app')
    expect(vps.services.map((s) => s.name)).toEqual(['Caddy', 'Valkey', 'OmniRoute', 'OpenClaw', 'Hermes', 'Paperclip'])
    expect(vps.services.find((s) => s.id === 'omniroute')).toMatchObject({ state: 'configured', status: 'Configured · not tested' })
    expect(vps.services.find((s) => s.id === 'valkey')).toMatchObject({ state: 'off', status: 'Not linked' })
    expect(vps.badge).toBe('2 of 6 linked')
    expect(hyper).toMatchObject({ state: 'live', badge: 'Live feed', summary: '2 nodes, 1 of 2 guests running.' })
    expect(hyper.bars.map((b) => [b.label, b.text])).toEqual([['CPU', '38% of 16 cores'], ['RAM', '16 GiB / 64 GiB'], ['Storage', '50 GiB / 100 GiB']])
    expect(edge).toMatchObject({ state: 'design', honesty: 'Design · not probed from this app' })
    expect(edge.facts.map((f) => f.value)).toContain('Let\'s Encrypt · DNS-01')
  })
  it('says what was not read, never a made-up probe: no feed is a setup callout, no connectors is "Not read"', () => {
    const tiles = healthTiles(input({ proxmox: { connected: false, reason: 'no Proxmox snapshot at https://203.0.113.5:8006' }, connectors: null, gap: 'loop control is off, so the saved connectors are not read' }))
    const hyper = tiles.find((t) => t.id === 'hypervisor')!
    expect(hyper).toMatchObject({ state: 'off', honesty: 'No feed · nothing probed' })
    expect(hyper.summary).not.toMatch(/203\.0|https:/)
    expect(hyper.callout?.label).toBe('Set up Proxmox')
    expect(hyper.bars.every((b) => b.value === null)).toBe(true)
    expect(vpsServices(null).every((s) => s.status === 'Not read')).toBe(true)
    expect(tiles.find((t) => t.id === 'vps')!.summary).toBe('Loop control is off, so the saved connectors are not read.')
    expect(connectorsRead(OFF_VIEW)).toEqual({ connectors: null, gap: 'loop control is off, so the saved connectors are not read' })
    expect(VPS_SERVICES).toHaveLength(6)
  })
  it('the fleet table lists Proxmox nodes, VMs, LXCs and storage, the c1 pods and the VPS containers, filterable', () => {
    const rows = fleetRows(input())
    expect(rows.filter((r) => r.source === 'Proxmox feed').map((r) => [r.name, r.type, r.host, r.status])).toEqual([
      ['pve1', 'Node', 'pve1', 'up'], ['pve2', 'Node', 'pve2', 'up'], ['talos-cp', 'VM', 'pve1', 'up'], ['dns', 'LXC', 'pve2', 'down'], ['local', 'Storage', 'pve1', 'up']])
    expect(rows.filter((r) => r.type === 'Pod').map((r) => r.name)).toEqual(['loop-engine', 'hub-mcp', 'facts-db', 'central-hub-app'])
    expect(rows.filter((r) => r.type === 'Container')).toHaveLength(6)
    expect(filterFleet(rows, { ...FLEET_ALL, host: 'pve1' }).map((r) => r.name)).toEqual(['pve1', 'talos-cp', 'local'])
    expect(filterFleet(rows, { ...FLEET_ALL, status: 'down' }).map((r) => r.name)).toEqual(['dns'])
    expect(filterFleet(rows, { ...FLEET_ALL, type: 'VM' }).map((r) => r.name)).toEqual(['talos-cp'])
    expect(filterFleet(rows, { ...FLEET_ALL, q: 'omni' }).map((r) => r.name)).toEqual(['OmniRoute'])
    const f = fleetFacets(rows)
    expect(f.types.map(([t]) => t)).toEqual(['Node', 'VM', 'LXC', 'Storage', 'Pod', 'Container'])
    expect(f.hosts.map(([h]) => h)).toEqual(['c1', 'pve1', 'pve2', 'vps'])
    expect(rows.find((r) => r.name === 'talos-cp')).toMatchObject({ cpu: 0.9, mem: 0.875, disk: 0.1 })
  })
  it('draws the strip and the table with host, status and type filters, and changes nothing', () => {
    const c = input()
    const h = html(createElement(SystemsCommandView, { tiles: healthTiles(c), rows: fleetRows(c) }))
    expect(h).toContain('data-testid="systems-command"')
    expect(h).toContain('Infrastructure Command Center')
    expect(h.match(/data-health="/g)).toHaveLength(4)
    expect(h.match(/data-honesty/g)).toHaveLength(4)
    expect(h).toContain('data-testid="fleet-table"')
    for (const l of ['aria-label="Host"', 'aria-label="Status"', 'aria-label="Find in the fleet"', 'data-type="VM"', 'data-type="LXC"', 'data-type="Pod"', 'data-type="Container"']) expect(h).toContain(l)
    expect(h.match(/<tr class="st-/g)).toHaveLength(fleetRows(c).length)
    expect(h).toContain('aria-expanded="false"')
    expect(h).not.toContain('data-system="')
    expect(src('src/components/SystemsCommandView.tsx')).not.toMatch(/fetch\(|send\(/)
  })
  it('the page puts the command center first and keeps the cards, the racks and the Box Builder', async () => {
    process.env.HUB_FEED_DIR = '/nonexistent-feed-dir'
    process.env.HUB_ALLOW_OPEN_DATA = 'yes'
    const h = html(await Systems())
    expect(h).toMatch(/<h1><svg[^>]*lucide-server/)
    expect(h.indexOf('data-testid="systems-command"')).toBeLessThan(h.indexOf('data-testid="systems-overview"'))
    expect(h.indexOf('data-testid="systems-overview"')).toBeLessThan(h.indexOf('id="proxmox"'))
    expect(h.indexOf('id="proxmox"')).toBeLessThan(h.indexOf('data-testid="systems-box-builder"'))
    expect(h.match(/data-system="/g)).toHaveLength(8)
    expect(h).toContain('data-health="hypervisor" data-state="off"')
    expect(h).toContain('Awaiting live host probe')
    expect(h).not.toMatch(LEAK)
  })
})

// --- 2. /connect -------------------------------------------------------------------------------------------------------------

describe('/connect: two pillars, AI connectors and the MCP Gateway beside platform connectors (spec 0077)', () => {
  it('pillar 1 has the model providers and routers, the agent runtimes and the MCP Gateway, each from this request\'s reads', () => {
    const g = aiPillar(VIEW, HARNESS)
    expect(g.map((x) => x.id)).toEqual(['models', 'runtimes', 'mcp-gateway'])
    const all = Object.fromEntries(g.flatMap((x) => x.entries).map((e) => [e.id, e]))
    expect(g[0].entries.map((e) => e.id)).toEqual(['anthropic', 'openai', 'gemini', 'omniroute', 'local'])
    expect(all.anthropic).toMatchObject({ state: 'live', status: 'Connected' })
    expect(all.openai).toMatchObject({ state: 'off', status: 'Not connected' })
    expect(all.gemini.state).toBe('live')
    expect(all.omniroute).toMatchObject({ state: 'degraded', status: 'Auth required' })
    expect(g[1].entries.map((e) => e.name)).toEqual(['Paperclip', 'OpenClaw', 'Hermes', 'acpx subscription harness worker'])
    expect(all.acpx).toMatchObject({ state: 'live', status: '1 of 2 workers online' })
    expect(all.paperclip).toMatchObject({ state: 'live', testId: 'paperclip' })
    expect(g[2].entries.map((e) => e.id)).toEqual(['hub-mcp', 'mcp:docs-mcp', 'mcp-slot'])
    expect(all['hub-mcp'].summary).toBe(`${HUB_MCP_TOOL_COUNT} tools: ${HUB_MCP_TOOL_COUNT - HUB_MCP_ADMIN_TOOL_COUNT} read-only, and ${HUB_MCP_ADMIN_TOOL_COUNT} admin-gated writes, each off unless loop control (or, for gateway_invoke, the MCP gateway's policy) is set.`)
    expect([HUB_MCP_TOOL_COUNT, HUB_MCP_TOOL_COUNT - HUB_MCP_ADMIN_TOOL_COUNT]).toEqual([37, 23])  // spec 0080: was 35, 22 (29, 18 before spec 0078)
    expect(all['mcp-slot']).toMatchObject({ state: 'catalog', status: 'Open slot' })
    expect(aiPillar(OFF_VIEW, { state: 'off', workers: null, note: null }).flatMap((x) => x.entries).filter((e) => e.id !== 'mcp-slot').every((e) => e.state === 'off')).toBe(true)
  })
  it('pillar 2 lists Cloudflare, Azure, OpenBao, Proxmox, GitHub, OPNsense, Tailscale and Kubernetes with mode and secret boundary', () => {
    const p = platformPillar(VIEW)
    expect(p.map((e) => e.name)).toEqual(['Cloudflare', 'Azure', 'OpenBao', 'Proxmox VE', 'GitHub', 'OPNsense', 'Tailscale', 'Kubernetes · c1 / Talos'])
    // Spec 0078: Cloudflare is a real connector kind now, no longer catalog only (spec0078.test.ts).
    expect(PLATFORM_CONNECTORS.find((x) => x.id === 'cloudflare')?.kind).toBe('cloudflare')
    const by = Object.fromEntries(p.map((e) => [e.id, e]))
    expect(by.cloudflare).toMatchObject({ state: 'off', status: 'Not connected', mode: 'read_only', boundary: 'OpenBao vault · connectors/cloudflare', testId: null })
    expect(by.github).toMatchObject({ state: 'live', mode: 'read_only', boundary: 'OpenBao · c1/connectors/github', testId: 'github' })
    expect(by.proxmox).toMatchObject({ state: 'degraded', status: 'Unreachable', mode: 'approval_gated', boundary: 'OpenBao vault · connectors/proxmox' })
    expect(by.tailscale).toMatchObject({ state: 'off', status: 'Not connected', mode: 'read_only', boundary: 'OpenBao · c1/connectors/tailscale', testId: null })
    expect(by.kubernetes.mode).toBe('approval_gated')
    for (const e of p) { expect(['read_only', 'approval_gated']).toContain(e.mode); expect(e.boundary, e.id).toBeTruthy() }
    expect([boundaryOf(null), boundaryOf('env:X'), boundaryOf('k8s:ns/s')]).toEqual(['No key (read with none)', 'Environment of loop-engine (from a k8s secret)', 'Kubernetes secret'])
    expect(platformPillar(OFF_VIEW).every((e) => e.status === 'Loop control off')).toBe(true)
  })
  it('draws both pillars with capability badges and Configure / Test; Test is an admin\'s on a saved connector', () => {
    const h = html(createElement(ConnectPillars, { ai: aiPillar(VIEW, HARNESS), platform: platformPillar(VIEW), canTest: true }))
    expect(h).toContain('data-testid="connect-pillars"')
    expect(h).toContain('AI Connectors &amp; Agent Gateways')
    expect(h).toContain('Platform &amp; Infrastructure Connectors')
    expect(h).toContain('data-group="mcp-gateway"')
    for (const id of ['cloudflare', 'azure', 'openbao', 'proxmox', 'github', 'opnsense', 'tailscale', 'kubernetes', 'hub-mcp', 'mcp-slot', 'omniroute', 'paperclip', 'openclaw', 'hermes', 'acpx']) expect(h).toContain(`data-connector="${id}"`)
    expect(h).toContain('data-mode="read_only"')
    expect(h).toContain('data-mode="approval_gated"')
    expect(h.match(/data-boundary/g)).toHaveLength(8)
    expect(h.match(/>Configure</g)!.length).toBeGreaterThanOrEqual(8)
    expect(h).toMatch(/<button type="button" class="btn sm">Test<\/button>/)
    expect(h).toMatch(/<button type="button" class="btn sm" disabled="" title="Nothing saved to test yet">Test<\/button>/)
    const ro = html(createElement(ConnectPillars, { ai: aiPillar(VIEW, HARNESS), platform: platformPillar(VIEW), canTest: false }))
    expect(ro).not.toMatch(/<button type="button" class="btn sm">Test<\/button>/)
    expect(h).not.toContain('192.0.2.7')
  })
  it('/connect renders the compact AI summary strip and view switcher under the tabs, before the providers grid', async () => {
    const h = html(await ConnectPage({ searchParams: Promise.resolve({}) }))
    expect(h).toContain('<a aria-current="page" href="/connect">')
    expect(h.indexOf('<a aria-current="page" href="/connect">')).toBeLessThan(h.indexOf('data-testid="connect-pillars"'))
    expect(h.indexOf('data-testid="connect-pillars"')).toBeLessThan(h.indexOf('data-testid="connect-view-switcher"'))
    expect(h.indexOf('data-testid="connect-view-switcher"')).toBeLessThan(h.indexOf('id="cx-models-title"'))
    expect(h).not.toContain('data-pillar="platform"')
  })
})

// --- 3. /connect/identity ----------------------------------------------------------------------------------------------------

const viewer = { signedIn: true, name: 'person', groups: ['lab-admins'] }
const KC: IdentityView = identityView({ mode: 'oidc', issuer: 'https://sso.example.com/realms/lab', internal: '', clientId: 'central-hub-app', secret: 'x', origins: [], groups: ['lab-viewers', 'lab-admins'] }, viewer, ['lab-admins'], true)

describe('/connect/identity: the auth replaceability matrix (spec 0077)', () => {
  it('reads the active provider live and states the OIDC contract, never the client secret', () => {
    expect(activeOption(KC)).toBe('keycloak')
    expect(activeLabel(KC)).toBe('Keycloak via OpenID Connect (HUB_AUTH=oidc)')
    const c = oidcContract(KC)
    expect(c.map((r) => r.label)).toEqual(['issuer', 'client', 'client-secret', 'groups claim → admin', 'groups claim → viewer'])
    expect(c.find((r) => r.label === 'issuer')).toMatchObject({ value: 'https://sso.example.com/realms/lab', live: true })
    expect(c.find((r) => r.label === 'client-secret')).toMatchObject({ value: 'mounted file · never shown', live: false })
    expect(c.find((r) => r.label === 'groups claim → admin')?.value).toBe('lab-admins')
    const off = identityView({ mode: 'off' }, { signedIn: false, name: null, groups: [] }, ['lab-admins'], false)
    expect([activeOption(off), activeLabel(off)]).toEqual([null, 'Sign-in off (local mode): HUB_AUTH is not oidc'])
    expect(oidcContract(off).find((r) => r.label === 'groups claim → viewer')?.value).toBe('lab-viewers')
    const generic = identityView({ mode: 'oidc', issuer: 'https://id.example.com', internal: '', clientId: 'central-hub-app', secret: 'x', origins: [], groups: [] }, viewer, [], false)
    expect(activeOption(generic)).toBe('generic')
  })
  it('compares Keycloak, Entra ID through Keycloak, a generic FOSS issuer and flags authentik Enterprise against STD-0006', () => {
    expect(IDP_OPTIONS.map((o) => [o.id, o.std0006])).toEqual([['keycloak', 'allowed'], ['entra', 'brokered'], ['generic', 'allowed'], ['authentik-enterprise', 'flagged']])
    expect(IDP_OPTIONS[0]).toMatchObject({ licence: 'Apache-2.0', role: 'Active primary' })
    expect(IDP_OPTIONS[0].brings.join(' ')).toMatch(/TOTP/)
    expect(IDP_OPTIONS[1].role).toBe('Optional brokered IdP via Keycloak')
    expect(IDP_OPTIONS[2].role).toBe('Dex · Zitadel · Pocket ID')
    expect(IDP_OPTIONS[3].std0006Text).toMatch(/STD-0006/)
  })
  it('the exit path is the three files auth/config.ts really reads: issuer, client-secret and public-urls', () => {
    expect(OIDC_SWAP_FILES.map((f) => f.file)).toEqual(['issuer', 'client-secret', 'public-urls'])
    const asked: string[] = []
    // An absent group-map reads as empty (a bare 's' there would be a malformed entry, which breaks sign-in).
    const cfg = loadConfig({ HUB_AUTH: 'oidc', HUB_OIDC_DIR: '/mnt/oidc' }, (f) => { asked.push(path.basename(f)); return f.endsWith('public-urls') ? 'https://hub.example.com' : f.endsWith('issuer') ? 'https://id.example.com' : f.endsWith('group-map') ? '' : 's' })
    // Spec 0079: and, when they are there, the optional client-id and group-map files (OIDC_OPTIONAL_FILES).
    expect(asked.sort()).toEqual(['client-id', 'client-secret', 'group-map', 'issuer', 'public-urls'])
    expect(cfg.mode).toBe('oidc')
  })
  it('draws the matrix with the active option marked and one picked to compare', () => {
    const h = html(createElement(AuthReplaceabilityPanel, { identity: KC }))
    expect(h).toContain('data-testid="auth-replaceability"')
    expect(h).toContain('Identity &amp; Auth Replaceability')
    expect(h.match(/data-idp-option="/g)).toHaveLength(4)
    expect(h).toMatch(/class="arp-opt std-allowed active" data-idp-option="keycloak"/)
    expect(h).toMatch(/role="radio" aria-checked="true" class="arp-opt std-allowed on" data-idp-option="generic"/)
    expect(h).toContain('class="arp-std std-flagged"')
    expect(h).toContain('data-testid="oidc-swap-files"')
    for (const f of ['issuer', 'client-secret', 'public-urls']) expect(h).toContain(`<code>${f}</code>`)
    expect(h).not.toMatch(/client secret: s\b/)
  })
  it('/connect/identity renders the replaceability matrix cleanly inside the Clients view', async () => {
    const sso = html(await IdentityPage({}))
    expect(sso).toContain('id="cx-signin-title"')
    expect(sso).not.toContain('data-testid="auth-replaceability"')
    const h = html(await IdentityPage({ searchParams: Promise.resolve({ view: 'clients' }) }))
    expect(h).toContain('data-testid="auth-replaceability"')
    expect(h).toContain('Sign-in off (local mode)')
  })
})

// --- 4. /chat ------------------------------------------------------------------------------------------------------------------

const TID = 'ct-0123456789abcdef01234567'
const thread = (over: Partial<WbChatThread>): WbChatThread => ({ thread_id: TID, agent_id: 'builder-core', title: 'Plan the release', task_id: null, run_id: null, archived: false, message_count: 2, last_message_at: T, created_at: T, updated_at: T, ...over })
const agent = (id: string, over: Partial<WbAgent> = {}): WbAgent => ({
  agent_id: id, display_name: 'Builder Core', handle: `@${id}`, role: 'Builds specs', status: 'idle', owner: 'the owner', soul_md: '', rules: [], skills: ['tdd'], tools: ['hub_orient'],
  primary_model: 'gpt-6-sol', fallback_model: null, rpm_limit: 30, daily_tokens_limit: 1_000_000, daily_cost_usd_limit: null, max_delegation_depth: 1,
  box_runtime: 'k8s-job', box_target: 'c1', box_gui_vnc: false, version: 1, created_at: T, updated_at: T, ...over,
})
const CHAT_VIEW: WorkbenchView = {
  state: 'on', canWrite: true, agents: [agent('builder-core')], usage: null, notes: {},
  providers: [prov({ provider_id: 'openai', display_name: 'OpenAI', kind: 'openai' })],
  models: [{ model_id: 'gpt-6-sol', provider_id: 'openai', display_name: 'GPT', context_window: null, capabilities: [], enabled: true, updated_at: T }],
}

describe('/chat: threads, pins, search and titles (spec 0077)', () => {
  it('shows a thread by its title, never its raw id', () => {
    expect(threadTitle(thread({}))).toBe('Plan the release')
    expect(threadTitle(thread({ title: TID }))).toBe('Untitled thread · 2026-12-07 09:00')
    expect(threadTitle(thread({ title: '   ' }))).not.toContain('ct-')
    expect(hasDefaultTitle(thread({ title: 'Chat with Builder Core', message_count: 0 }), 'Builder Core')).toBe(true)
    expect(hasDefaultTitle(thread({ title: 'Chat with Builder Core', message_count: 2 }), 'Builder Core')).toBe(false)
    expect(titleFromPrompt('## Ship **spec 0077** today\nand more')).toBe('Ship spec 0077 today')
  })
  it('keeps pins on this device, pinned first, and searches titles, tasks and runs', () => {
    const a = thread({ thread_id: 'ct-aaaaaaaa', title: 'Alpha plan' }), b = thread({ thread_id: 'ct-bbbbbbbb', title: 'Beta', task_id: 'spec-0077.tasks' }), c = thread({ thread_id: 'ct-cccccccc', title: 'Gamma', run_id: 'pr-review-1' })
    expect(arrangeThreads([a, b, c], ['ct-cccccccc'], '').map((t) => t.title)).toEqual(['Gamma', 'Alpha plan', 'Beta'])
    expect(arrangeThreads([a, b, c], [], 'spec-0077').map((t) => t.title)).toEqual(['Beta'])
    expect(arrangeThreads([a, b, c], [], 'review').map((t) => t.title)).toEqual(['Gamma'])
    expect(readPins('["ct-aaaaaaaa","nope","ct-aaaaaaaa",3]')).toEqual(['ct-aaaaaaaa'])
    expect([readPins('{'), readPins(null)]).toEqual([[], []])
    expect(togglePin(['ct-aaaaaaaa'], 'ct-bbbbbbbb')).toEqual(['ct-bbbbbbbb', 'ct-aaaaaaaa'])
    expect(togglePin(['ct-aaaaaaaa'], 'ct-aaaaaaaa')).toEqual([])
    expect(PINS_KEY).toBe('hub.chat.pinned')
  })
  it('a thread\'s pills: Needs approval or Active run from the runs read, never guessed', () => {
    const runs = { known: true, asks: ['r-ask'], running: ['r-run'] }
    expect(threadPills(thread({ run_id: 'r-ask' }), runs)).toEqual([{ kind: 'approval', label: 'Needs approval' }])
    expect(threadPills(thread({ run_id: 'r-run' }), runs)).toEqual([{ kind: 'run', label: 'Active run' }])
    expect(threadPills(thread({ run_id: 'r-ask' }), { known: false, asks: [], running: [] })).toEqual([{ kind: 'linked', label: 'Run linked · status not read' }])
    expect(threadPills(thread({ archived: true }), runs)).toEqual([{ kind: 'archived', label: 'Archived' }])
  })
  it('a thread row has pin, rename and archive, and its pills', () => {
    const h = html(createElement(ThreadRow, { t: thread({ run_id: 'r-ask', task_id: 'spec-0077.tasks' }), on: true, pinned: true, runs: { known: true, asks: ['r-ask'], running: [] }, onOpen: () => {}, onPin: () => {}, onRename: async () => true, onArchive: () => {} }))
    for (const l of ['aria-label="Unpin Plan the release"', 'aria-label="Rename Plan the release"', 'aria-label="Archive Plan the release"', 'class="chw-pill p-approval">Needs approval', 'aria-label="Pinned"', 'href="/runs/r-ask"']) expect(h).toContain(l)
    expect(h).toContain('class="pinned"')
  })
})

describe('/chat: slash commands, rich replies and action cards (spec 0077)', () => {
  it('has the five slash commands: links go to their page, prompts fill the composer', () => {
    expect(SLASH_COMMANDS.map((c) => c.cmd)).toEqual(['/run', '/status', '/facts', '/approve', '/work'])
    expect(parseSlash('/status')?.command.cmd).toBe('/status')
    expect(parseSlash('  /run now')).toMatchObject({ rest: 'now' })
    expect(parseSlash('/tmp is full')).toBeNull()
    expect(parseSlash('hello /status')).toBeNull()
    const status = SLASH_COMMANDS[1]
    expect(slashDraft(status)).toMatch(/^Give me a short status/)
    expect(slashDraft(status, 'and the backlog')).toMatch(/\n\nand the backlog$/)
    expect(slashDraft(SLASH_COMMANDS[0])).toBeNull()
    const h = html(createElement(SlashChips, { onPrompt: () => {}, disabled: false, asks: 3 }))
    expect(h).toContain('href="/runs#start"')
    expect(h).toContain('href="/runs?status=PAUSED_ASK"')
    expect(h).toContain('<span class="chw-chip-n">3</span>')
    expect(h.match(/data-slash="/g)).toHaveLength(5)
  })
  it('draws a reply\'s Markdown as elements: headings, lists, tables, code with Copy, a Mermaid flow; never runs HTML or javascript:', () => {
    const md = '## Plan\n\n- one\n- **two**\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1\n```\n\n```mermaid\ngraph TD\nA[Read] --> B[Write]\nB -->|ok| C\n```\n\n<script>alert(1)</script>\n\nSee [bad](javascript:alert(1)) and [good](/runs).'
    const h = html(createElement(RichMessage, { text: md }))
    expect(h).toContain('<h4 class="chm-h">Plan</h4>')
    expect(h).toContain('<strong>two</strong>')
    expect(h).toContain('<th>a</th>')
    expect(h).toContain('<pre><code>const x = 1</code></pre>')
    expect(h.match(/aria-label="Copy code"/g)).toHaveLength(2)
    expect(h).toContain('aria-label="Flowchart: 3 steps, 2 links"')
    expect(h).not.toContain('<script')
    expect(h).toContain('&lt;script&gt;')
    expect(h).not.toMatch(/href="javascript/i)
    expect(h).toContain('href="/runs"')
    expect([safeHref('javascript:x'), safeHref('//evil.example'), safeHref('https://a.example')]).toEqual([null, null, 'https://a.example'])
  })
  it('parses and lays out a plain flowchart, and refuses any other diagram', () => {
    const g = parseFlow('flowchart LR\n  A[Plan] --> B(Build)\n  B --> C{Ship?}\n  C -->|yes| D')!
    expect(g.dir).toBe('LR')
    expect(g.nodes).toEqual([{ id: 'A', label: 'Plan' }, { id: 'B', label: 'Build' }, { id: 'C', label: 'Ship?' }, { id: 'D', label: 'D' }])
    const l = layoutFlow(g)
    expect(l.boxes.map((b) => b.x)).toEqual([0, 174, 348, 522])
    expect(parseFlow('sequenceDiagram\nA->>B: hi')).toBeNull()
    expect(parseFlow('graph TD\nA --> B\nweird ::: line')).toBeNull()
    expect(layoutFlow(parseFlow('graph TD\nA-->B\nB-->A')!).boxes).toHaveLength(2)
  })
  it('a reply\'s action cards come from its turn: facts in context, the harness, an approval it waits on', () => {
    const ctx = { skills_injected: 2, facts_injected: 4, ontology_version: '2.0', skills: ['tdd', 'review'] }
    expect(turnCards({ context: ctx, harness: 'claude-acpx' }, { run_id: 'r-1', awaiting: true }).map((c) => [c.kind, c.title, c.href])).toEqual([
      ['fact', '4 facts in context', '/facts'], ['tool', 'Ran via claude-acpx', '/harness'], ['approval', 'Awaiting the owner\'s answer', '/runs/r-1']])
    expect(turnCards({}, { run_id: 'r-1', awaiting: false })).toEqual([])
    const h = html(createElement(TurnCards, { cards: turnCards({ context: ctx }, { run_id: null, awaiting: false }) }))
    expect(h).toContain('data-card="fact"')
    expect(h).toContain('Skills in context')
  })
})

describe('/chat: the workspace, phone-first, and the channels strip (spec 0077)', () => {
  it('renders the channels strip, the phone bar, the threads rail with search, the agent and mode selector, and the slash chips', () => {
    const h = html(createElement(ChatWorkspaceClient, { view: CHAT_VIEW, initialAgent: 'builder-core', runs: { known: true, asks: ['r-1', 'r-2'], running: [] } }))
    expect(h).toContain('data-chat-workspace="v2"')
    expect(h).toContain('class="ch-ws with-threads"')
    expect(h).toContain('data-testid="chat-channels"')
    expect(h).toContain('data-testid="chat-mobile-bar"')
    expect(h).toMatch(/aria-expanded="false" aria-controls="chw-threads"[^>]*>.*Threads/)
    expect(h).toContain('id="chw-threads" class="ch-threads"')
    expect(h).toContain('aria-label="Search threads"')
    expect(h).toMatch(/class="btn sm primary ch-th-new"[^>]*>.*New thread<\/button>/)
    expect(h).toContain('aria-label="Agent and mode"')
    expect(h).toContain('<option value="graph" disabled="">Direct Graph Chat · not wired yet</option>')
    expect(h).toContain('class="btn sm chw-ctx-btn" aria-pressed="true"')
    expect(h.match(/data-slash="/g)).toHaveLength(5)
    expect(h).toContain('<span class="chw-chip-n">2</span>')
    expect(h).toContain('Enter sends · Shift+Enter for a new line · / for commands')
    expect(h).toContain('enterKeyHint="send"')
    const ro = html(createElement(ChatWorkspaceClient, { view: { ...CHAT_VIEW, canWrite: false } }))
    expect(ro).not.toContain('chat-mobile-bar')
    expect(ro).toContain('data-testid="chat-channels"')
  })
  it('the channels strip says Web active · Phone responsive · Rex bridge ready for token/channel', () => {
    expect(CHAT_CHANNELS.map((c) => c.id)).toEqual(['web', 'phone', 'rex'])
    expect(channelsLine()).toBe('Web active · Phone responsive · Rex bridge ready for token/channel')
    const h = html(createElement(ChannelsStrip))
    expect(h).toMatch(/^<details class="chw-channels"/)
    expect(h).toContain('Channels:')
    for (const c of ['web', 'phone', 'rex']) expect(h).toContain(`data-channel="${c}"`)
    expect(h).toContain('Not connected from this app yet')
  })
  it('the styles: full height under the top bar, a 280px threads rail, and on a 390x844 phone a drawer and a thumb-height composer', () => {
    const css = src('src/styles/workspace-v2.css')
    expect(css).toContain('height: calc(100dvh - var(--topbar-h) - var(--chw-head-h))')
    expect(css).toMatch(/\.chw \.ch-ws\.with-threads \{ grid-template-columns: 280px minmax\(0, 1fr\) 272px;/)
    const phone = css.slice(css.indexOf('@media (max-width: 900px)'))
    expect(phone).toContain('.chw { height: calc(100dvh - var(--topbar-h)); min-height: 0; }')
    expect(phone).toMatch(/\.chw \.ch-threads \{ position: fixed;[^}]*transform: translateX\(-102%\)/)
    expect(phone).toMatch(/\.chw \.ch-threads\.open \{ transform: none; visibility: visible; \}/)
    expect(phone).toMatch(/\.chw-bar \{ display: flex;/)
    expect(phone).toContain('padding: 8px 10px calc(10px + env(safe-area-inset-bottom))')
    expect(phone).toMatch(/\.chw \.ch-stream \{ flex: 1; min-height: 0; overflow-y: auto;/)
    expect(phone).toMatch(/textarea \{ font-size: 16px;/)
    expect(css).toMatch(/\.chw \.ch-composer \{ position: sticky; bottom: 0;/)
    // 390px wide: the drawer is at most 86vw (335px) and leaves the scrim to tap.
    expect(phone).toContain('width: min(86vw, 320px)')
  })
})

// --- 5. rules ------------------------------------------------------------------------------------------------------------------

describe('spec 0077\'s rules', () => {
  const FILES = ['src/lib/chat-workspace.ts', 'src/lib/systems-command.ts', 'src/lib/connector-pillars.ts', 'src/lib/auth-replaceability.ts', 'src/components/ChatWorkspace.tsx',
    'src/components/SystemsCommandView.tsx', 'src/components/ConnectPillars.tsx', 'src/components/AuthReplaceabilityPanel.tsx', 'src/styles/workspace-v2.css', 'tests/spec0077.test.ts']
  it('imports workspace-v2.css once, from the layout, after app.css and motion.css', () => {
    const layout = src('src/app/layout.tsx')
    expect(layout.match(/import '@\/styles\/workspace-v2\.css'/g)).toHaveLength(1)
    expect(layout.indexOf("'@/styles/motion.css'")).toBeLessThan(layout.indexOf("'@/styles/workspace-v2.css'"))
  })
  it('adds no package, names no colour, private host, path or person, and the new clients send only through the app\'s routes', () => {
    const pkg = JSON.parse(src('package.json'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'pg', 'react', 'react-dom', 'yaml'])
    for (const f of FILES) {
      if (f.startsWith('src/')) expect(src(f), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(src(f), f).not.toMatch(LEAK)
      if (f.endsWith('.tsx')) expect(src(f), f).not.toMatch(/fetch\(|dangerouslySetInnerHTML/)
    }
    expect(src('src/components/ConnectPillars.tsx')).toContain('connectorPath(e.testId)')
  })
})
