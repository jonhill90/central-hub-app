// Spec 0077: /connect's two pillars, the pure half. Pillar 1, AI Connectors & Agent Gateways: the model providers and
// routers, the agent runtimes and workbenches, and the MCP Gateway (hub-mcp and a slot for external MCP servers behind
// the same policy boundary). Pillar 2, Platform & Infrastructure Connectors: Cloudflare, Azure, OpenBao, Proxmox, GitHub,
// OPNsense, Tailscale and Kubernetes (c1 / Talos), each with its capability mode, its secret boundary and where to
// configure and test it. Every state is from this request's reads (the providers, the saved connectors, the acpx
// workers); an entry nothing was saved for says "not connected", and one loop-engine has no connector kind for says
// "catalog only" (spec 0078 gave Cloudflare its kind, so none does today). Nothing here reads or sends anything.
import type { HarnessView } from './acpx'
import {
  CONNECTOR_TEMPLATES, HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT,
  type AccessMode, type ConnectorKind, type ConnectorStatus, type WbConnector, type WbProvider, type WorkbenchView,
} from './workbench-catalog'

export type PillarState = 'live' | 'configured' | 'degraded' | 'off' | 'catalog'
export interface PillarEntry {
  id: string; name: string; brand: string | null; summary: string; state: PillarState; status: string
  /** Pillar 2: read_only or approval_gated writes (the saved connector's, else its template's). */
  mode?: AccessMode
  /** Pillar 2: where its key lives, never the key: the saved secret_ref's scheme and path, or the template's. */
  boundary?: string
  configureHref: string
  /** The saved connector's id, so Test can probe it; null when nothing is saved to test. */
  testId?: string | null
  note?: string
}
export interface PillarGroup { id: string; title: string; entries: PillarEntry[] }

const CONN: Record<ConnectorStatus, { state: PillarState; status: string }> = {
  connected: { state: 'live', status: 'Connected' }, not_tested: { state: 'configured', status: 'Saved · not tested' },
  auth_required: { state: 'degraded', status: 'Auth required' }, unreachable: { state: 'degraded', status: 'Unreachable' }, error: { state: 'degraded', status: 'Error' },
}
const PROV: Record<WbProvider['status'], { state: PillarState; status: string }> = {
  connected: { state: 'live', status: 'Connected' }, auth_required: { state: 'degraded', status: 'Auth required' }, not_connected: { state: 'degraded', status: 'Not connected' },
  degraded: { state: 'degraded', status: 'Degraded' }, unknown: { state: 'configured', status: 'Saved · not tested' },
}
const rankC = (c: WbConnector) => (c.enabled ? 0 : 10) + ['connected', 'not_tested', 'auth_required', 'unreachable', 'error'].indexOf(c.status)
const rankP = (p: WbProvider) => (p.enabled ? 0 : 10) + ['connected', 'unknown', 'auth_required', 'degraded', 'not_connected'].indexOf(p.status)
const bestC = (cs: readonly WbConnector[], test: (c: WbConnector) => boolean) => cs.filter(test).sort((a, b) => rankC(a) - rankC(b))[0] ?? null
const bestP = (ps: readonly WbProvider[], test: (p: WbProvider) => boolean) => ps.filter(test).sort((a, b) => rankP(a) - rankP(b))[0] ?? null

/** Why nothing could be read, or null when the lists were read. */
function unread(view: WorkbenchView, list: 'providers' | 'connectors'): string | null {
  if (view.state === 'off') return 'Loop control off'
  if (view.state === 'signed_out') return 'Sign in to read'
  return view[list] ? null : 'Not read'
}
const offEntry = (status: string): Pick<PillarEntry, 'state' | 'status'> => ({ state: 'off', status })

function provider(view: WorkbenchView, test: (p: WbProvider) => boolean): Pick<PillarEntry, 'state' | 'status'> {
  const gap = unread(view, 'providers')
  if (gap) return offEntry(gap)
  const p = bestP(view.providers ?? [], test)
  if (!p) return offEntry('Not connected')
  return p.enabled ? PROV[p.status] : { state: 'off', status: 'Saved · switched off' }
}
function connector(view: WorkbenchView, test: (c: WbConnector) => boolean): Pick<PillarEntry, 'state' | 'status'> & { c: WbConnector | null } {
  const gap = unread(view, 'connectors')
  if (gap) return { ...offEntry(gap), c: null }
  const c = bestC(view.connectors ?? [], test)
  if (!c) return { ...offEntry('Not connected'), c: null }
  return { ...(c.enabled ? CONN[c.status] : { state: 'off' as const, status: 'Saved · switched off' }), c }
}
const where = (p: WbProvider) => `${p.provider_id} ${p.display_name} ${p.base_url}`.toLowerCase()

/** Pillar 1: model providers and routers, agent runtimes and workbenches, and the MCP Gateway. */
export function aiPillar(view: WorkbenchView, harness: HarnessView): PillarGroup[] {
  const isHarness = (p: WbProvider, h: string) => p.kind === 'acpx_harness' && (p.harness === h || p.base_url === `acpx://${h}`)
  const models: PillarEntry[] = [
    { id: 'anthropic', name: 'Anthropic · Claude', brand: 'anthropic', summary: 'Claude models by API key, or the Claude subscription through acpx.', configureHref: '/connect?connect=1',
      ...provider(view, (p) => p.kind === 'anthropic' || isHarness(p, 'claude-acpx')) },
    { id: 'openai', name: 'OpenAI · Codex', brand: 'openai', summary: 'GPT models by API key, or the Codex subscription through acpx.', configureHref: '/connect?connect=1',
      ...provider(view, (p) => p.kind === 'openai' || isHarness(p, 'codex-acpx')) },
    { id: 'gemini', name: 'Google Gemini', brand: 'gemini', summary: 'Gemini through an OpenAI-compatible endpoint, or the Gemini subscription through acpx.', configureHref: '/connect?connect=1',
      ...provider(view, (p) => isHarness(p, 'gemini-acpx') || /gemini|generativelanguage/.test(where(p))) },
    { id: 'omniroute', name: 'OmniRoute', brand: 'omniroute', summary: 'The VPS LLM router: one OpenAI-compatible endpoint in front of many providers.', configureHref: '/connect?connect=1',
      ...provider(view, (p) => /omni[\s_-]?route/.test(where(p))) },
    { id: 'local', name: 'Local · open-weight', brand: 'ollama', summary: 'Ollama or vLLM on the lab\'s own hardware: no key, no data leaves.', configureHref: '/connect?connect=1',
      ...provider(view, (p) => p.kind === 'ollama' || p.lane === 'open_weight_fast' || /vllm|ollama|llamacpp/.test(where(p))) },
  ]
  const workers = harness.workers
  const acpx: Pick<PillarEntry, 'state' | 'status'> = harness.state === 'on' && workers
    ? (workers.online > 0 ? { state: 'live', status: `${workers.online} of ${workers.count} worker${workers.count === 1 ? '' : 's'} online` } : workers.count ? { state: 'degraded', status: `0 of ${workers.count} workers online` } : offEntry('No worker registered'))
    : offEntry(harness.state === 'off' ? 'Loop control off' : harness.state === 'viewer' ? 'An admin\'s to read' : harness.state === 'signed_out' ? 'Sign in to read' : 'Not read')
  const named = (re: RegExp) => (c: WbConnector) => re.test(`${c.id} ${c.name}`)
  const runtimes: PillarEntry[] = [
    { id: 'paperclip', name: 'Paperclip', brand: 'paperclip', summary: 'Agent company orchestration: goals, tickets and budgets.', configureHref: '/connect/systems',
      ...pick(connector(view, (c) => c.kind === 'paperclip' || named(/paperclip/i)(c))) },
    { id: 'openclaw', name: 'OpenClaw', brand: null, summary: 'An agent runtime on the VPS, reached as a saved connector.', configureHref: '/connect/systems',
      ...pick(connector(view, named(/open[\s_-]?claw/i))) },
    { id: 'hermes', name: 'Hermes', brand: null, summary: 'An agent runtime on the VPS, reached as a saved connector.', configureHref: '/connect/systems',
      ...pick(connector(view, named(/hermes/i))) },
    { id: 'acpx', name: 'acpx subscription harness worker', brand: 'acpx', summary: 'Runs Claude, Codex and Gemini subscription turns as jobs on a worker.', configureHref: '/connect/harnesses?view=workers', ...acpx },
  ]
  // The MCP Gateway: hub-mcp first, then every other saved MCP server, then the open slot for the next one.
  const readOnly = HUB_MCP_TOOL_COUNT - HUB_MCP_ADMIN_TOOL_COUNT
  const hub = connector(view, (c) => c.kind === 'mcp_server' && /hub[\s_-]?mcp/i.test(`${c.id} ${c.name}`))
  const external = (view.connectors ?? []).filter((c) => c.kind === 'mcp_server' && !/hub[\s_-]?mcp/i.test(`${c.id} ${c.name}`))
  const gateway: PillarEntry[] = [
    { id: 'hub-mcp', name: 'hub-mcp', brand: 'mcp', summary: `${HUB_MCP_TOOL_COUNT} tools: ${readOnly} read-only, and ${HUB_MCP_ADMIN_TOOL_COUNT} admin-gated writes, each off unless loop control (or, for gateway_invoke, the MCP gateway's policy) is set.`,
      configureHref: '/connect/extensions?view=mcp', note: hub.c ? undefined : 'Save it as an MCP connector to track its health here.', ...pick(hub) },
    ...external.map((c) => ({ id: `mcp:${c.id}`, name: c.name, brand: 'mcp', summary: 'An external MCP server behind the same policy boundary.', configureHref: '/connect/systems',
      ...(c.enabled ? CONN[c.status] : { state: 'off' as const, status: 'Saved · switched off' }), testId: c.id })),
    { id: 'mcp-slot', name: 'Add an MCP server', brand: null, summary: 'Plug in the next MCP server or tool set: one connector, one key in the vault, the same policy gate and approval queue.',
      configureHref: '/connect/systems', state: 'catalog', status: 'Open slot' },
  ]
  return [
    { id: 'models', title: 'Model providers & routers', entries: models },
    { id: 'runtimes', title: 'Agent runtimes & workbenches', entries: runtimes },
    { id: 'mcp-gateway', title: 'MCP Gateway · plugin & connector hub', entries: gateway },
  ]
}
function pick(r: Pick<PillarEntry, 'state' | 'status'> & { c: WbConnector | null }): Pick<PillarEntry, 'state' | 'status' | 'testId'> {
  return { state: r.state, status: r.status, testId: r.c?.id ?? null }
}

/** Where a key is kept, never the key: an openbao: or vault: reference's scheme and path, a Kubernetes secret, or none. */
export function boundaryOf(ref: string | null | undefined): string {
  const r = (ref ?? '').trim()
  if (!r) return 'No key (read with none)'
  if (r.startsWith('openbao:')) return `OpenBao · ${r.slice('openbao:'.length)}`
  if (r.startsWith('vault:')) return `OpenBao vault · ${r.slice('vault:'.length)}`
  if (r.startsWith('k8s:') || r.startsWith('secret:')) return 'Kubernetes secret'
  if (r.startsWith('env:')) return 'Environment of loop-engine (from a k8s secret)'
  return 'Named reference'
}

interface PlatformSpec { id: string; name: string; brand: string | null; summary: string; kind: ConnectorKind | null; template: string | null; mode: AccessMode; boundary: string }
/** Pillar 2's systems: each with its loop-engine connector kind and quick-connect template (spec 0078: Cloudflare's too). */
export const PLATFORM_CONNECTORS: readonly PlatformSpec[] = [
  { id: 'cloudflare', name: 'Cloudflare', brand: 'cloudflare', summary: 'DNS zones and records: list, read, and an approval-gated record upsert.', kind: 'cloudflare', template: 'cloudflare', mode: 'read_only', boundary: '' },
  { id: 'azure', name: 'Azure', brand: 'opentofu', summary: 'Plan and apply on Azure through OpenTofu.', kind: 'azure_tofu', template: 'azure-tofu', mode: 'approval_gated', boundary: '' },
  { id: 'openbao', name: 'OpenBao', brand: 'openbao', summary: 'The secrets vault: health and seal status.', kind: 'openbao', template: 'openbao', mode: 'read_only', boundary: '' },
  { id: 'proxmox', name: 'Proxmox VE', brand: 'proxmox', summary: 'VM and container lifecycle on the hypervisor.', kind: 'proxmox', template: 'proxmox', mode: 'approval_gated', boundary: '' },
  { id: 'github', name: 'GitHub', brand: 'github', summary: 'Repositories, pull requests and issues.', kind: 'git_forge', template: 'github', mode: 'read_only', boundary: '' },
  { id: 'opnsense', name: 'OPNsense', brand: 'opnsense', summary: 'Firewall aliases and rules.', kind: 'opnsense', template: 'opnsense', mode: 'approval_gated', boundary: '' },
  { id: 'tailscale', name: 'Tailscale', brand: 'tailscale', summary: 'The tailnet\'s devices, ACLs and keys.', kind: 'tailscale', template: 'tailscale', mode: 'read_only', boundary: '' },
  { id: 'kubernetes', name: 'Kubernetes · c1 / Talos', brand: 'kubernetes', summary: 'The c1 cluster\'s API: nodes, workloads and jobs.', kind: 'kubernetes', template: 'kubernetes-c1', mode: 'approval_gated', boundary: '' },
]

/** Pillar 2: every platform connector with its mode, its secret boundary and its state from the saved connectors. */
export function platformPillar(view: WorkbenchView): PillarEntry[] {
  return PLATFORM_CONNECTORS.map((p) => {
    const t = CONNECTOR_TEMPLATES.find((x) => x.id === p.template) ?? null
    if (!p.kind) {
      return { id: p.id, name: p.name, brand: p.brand, summary: p.summary, state: 'catalog', status: 'Catalog only', mode: p.mode, boundary: p.boundary, configureHref: '/connect/systems', testId: null,
        note: `loop-engine has no ${p.name} connector kind yet: adding one is a loop-engine change.` }
    }
    const kind = p.kind
    const r = connector(view, (c) => c.kind === kind)
    return {
      id: p.id, name: p.name, brand: p.brand, summary: p.summary, state: r.state, status: r.status,
      mode: r.c?.access_mode ?? t?.access_mode ?? p.mode, boundary: boundaryOf(r.c ? r.c.secret_ref : t?.secret_ref),
      configureHref: '/connect/systems', testId: r.c?.id ?? null,
    }
  })
}

export const MODE_TEXT: Record<AccessMode, string> = { read_only: 'read_only', approval_gated: 'approval_gated writes' }
