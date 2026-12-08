// Spec 0077: /systems' Infrastructure Command Center, its pure half. Four platform health tiles (the c1 cluster, the VPS
// app host, the hypervisor, the edge's DNS and TLS) and one fleet table (Proxmox nodes, VMs, containers and storage, the
// c1 services, the VPS apps), every value from what this request read: spec 0067's Connected Systems cards, the Proxmox
// feed, the saved connectors and Paperclip's status. Each tile carries an honesty tag saying where its state came from;
// what was not read says so, and the edge tile is the design, never a probe. No address is shown: a connector's name is
// matched and never its endpoint, and every reason went through scrub().
import type { ProxmoxResource, ProxmoxSnapshot, SnapshotState } from './hub'
import type { PaperclipView } from './paperclip'
import { scrub, type SystemCard, type SystemFact, type SystemState } from './systems-overview'
import type { ConnectorStatus, WbConnector } from './workbench-catalog'
import type { WbHarnessWorkers } from './acpx'
import type { WbBoxStatus } from './boxes'
import { fleetLive, type SpriteState } from './live-agents'

export type HealthState = SystemState | 'design'
export interface HealthBar { label: string; value: number | null; text: string }
export interface HealthService { id: string; name: string; role: string; state: HealthState; status: string }
export interface HealthTile {
  id: 'c1' | 'vps' | 'hypervisor' | 'edge'; label: string; brand: string; state: HealthState; badge: string
  /** Where this tile's state came from: a live read, saved connectors, a feed snapshot, or the design. */
  honesty: string
  summary: string; facts: SystemFact[]; bars: HealthBar[]; services: HealthService[]
  callout: { text: string; href: string; label: string } | null; href: string
}

export interface CommandInput {
  cards: readonly SystemCard[]
  proxmox: SnapshotState<{ snapshot: ProxmoxSnapshot }>
  /** The saved connectors, or null when they were not read (with why in `gap`). */
  connectors: readonly WbConnector[] | null
  gap: string | null
  paperclip: PaperclipView
  inCluster: boolean
  /** Spec 0079: the acpx workers and the agent boxes' status, when read (null: not read, or refused). */
  workers?: WbHarnessWorkers | null
  boxes?: WbBoxStatus | null
}

/** The VPS app host's services: Docker Compose apps behind Caddy's TLS edge. Each is linked when a saved connector names it. */
export const VPS_SERVICES = [
  { id: 'caddy', name: 'Caddy', role: 'TLS edge', match: /caddy/i },
  { id: 'valkey', name: 'Valkey', role: 'Cache and queue', match: /valkey/i },
  { id: 'omniroute', name: 'OmniRoute', role: 'LLM router', match: /omni[\s_-]?route/i },
  { id: 'openclaw', name: 'OpenClaw', role: 'Agent runtime', match: /open[\s_-]?claw/i },
  { id: 'hermes', name: 'Hermes', role: 'Agent runtime', match: /hermes/i },
  { id: 'paperclip', name: 'Paperclip', role: 'Agent company', match: /paperclip/i },
] as const

const CONNECTOR_STATE: Record<ConnectorStatus, { state: HealthState; status: string }> = {
  connected: { state: 'live', status: 'Connected' }, not_tested: { state: 'configured', status: 'Configured · not tested' },
  auth_required: { state: 'degraded', status: 'Auth required' }, unreachable: { state: 'degraded', status: 'Unreachable' }, error: { state: 'degraded', status: 'Error' },
}
const rank = (c: WbConnector) => (c.enabled ? 0 : 10) + ['connected', 'not_tested', 'auth_required', 'unreachable', 'error'].indexOf(c.status)
const best = (cs: readonly WbConnector[], test: (c: WbConnector) => boolean) => cs.filter(test).sort((a, b) => rank(a) - rank(b))[0] ?? null
const n = (v: number) => v.toLocaleString('en-US')
const gib = (b: number) => `${(b / 2 ** 30).toFixed(0)} GiB`
const up = (r: ProxmoxResource) => r.status === 'running' || r.status === 'online' || r.status === 'available'
const cap = (s: string) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : s)

/** A sum's share of a total over the resources that reported both, or null when none did. */
function pool(rs: readonly ProxmoxResource[], used: (r: ProxmoxResource) => number | null, total: (r: ProxmoxResource) => number | null): { share: number | null; used: number; total: number } {
  let u = 0, t = 0
  for (const r of rs) { const a = used(r), b = total(r); if (a != null && b) { u += a; t += b } }
  return { share: t ? Math.min(1, Math.max(0, u / t)) : null, used: u, total: t }
}

/** The VPS services as the saved connectors say, or "not read" when the connectors were not. */
export function vpsServices(connectors: readonly WbConnector[] | null): HealthService[] {
  return VPS_SERVICES.map((s) => {
    if (!connectors) return { id: s.id, name: s.name, role: s.role, state: 'off', status: 'Not read' }
    const c = s.id === 'paperclip' ? best(connectors, (x) => x.kind === 'paperclip') ?? best(connectors, (x) => s.match.test(`${x.id} ${x.name}`)) : best(connectors, (x) => s.match.test(`${x.id} ${x.name}`))
    return c ? { id: s.id, name: s.name, role: s.role, ...CONNECTOR_STATE[c.status] } : { id: s.id, name: s.name, role: s.role, state: 'off', status: 'Not linked' }
  })
}

export function healthTiles(i: CommandInput): HealthTile[] {
  const card = (id: string) => i.cards.find((c) => c.id === id) ?? null
  const cs = i.connectors ?? []

  // c1: the app's own runtime, loop-engine, hub-mcp and facts-db as this request found them; the cluster API through a
  // saved Kubernetes connector. Argo CD is not read by this app, and the tile says so rather than guess.
  const c1 = card('c1'), loop = card('loop-engine'), mcp = card('hub-mcp'), fdb = card('facts-db')
  const k8s = best(cs, (c) => c.kind === 'kubernetes')
  const svc = [loop, mcp, fdb].filter((c): c is SystemCard => Boolean(c))
  const worst = svc.some((c) => c.state === 'degraded') ? 'degraded' : null
  const c1Tile: HealthTile = {
    id: 'c1', label: 'c1 Kubernetes cluster', brand: 'kubernetes', href: '/connect/systems',
    state: c1?.state === 'off' ? 'off' : worst ?? c1?.state ?? 'off', badge: c1?.badge ?? 'Not read',
    honesty: i.inCluster ? 'Live read · this request' : 'Not in a cluster · not checked from here',
    summary: i.inCluster ? 'This app runs on c1; its services answered (or not) on this request.' : 'This app runs outside Kubernetes, so the cluster\'s own state is not read from here.',
    facts: [
      ...svc.map((c) => ({ label: c.label, value: c.badge })),
      { label: 'Cluster API', value: k8s ? CONNECTOR_STATE[k8s.status].status : i.gap ? 'not read' : 'no Kubernetes connector saved' },
      { label: 'Argo CD apps', value: 'not read by this app' },
      { label: 'Nodes · storage · gateway', value: k8s ? 'through the Kubernetes connector' : 'not read' },
    ],
    bars: [], services: [],
    callout: k8s ? null : { text: 'Save a Kubernetes (c1) connector to have agents read nodes, workloads and the gateway.', href: '/connect/systems', label: 'Connect Kubernetes' },
  }

  // The VPS: its Docker Compose apps behind Caddy, each from a saved connector; Paperclip's adapter and egress proxy.
  const services = vpsServices(i.connectors)
  const linked = services.filter((s) => s.state !== 'off')
  const pc = i.paperclip.status
  const vps: HealthTile = {
    id: 'vps', label: 'VPS app host', brand: 'docker', href: '/connect/systems',
    state: !i.connectors ? 'off' : services.some((s) => s.state === 'degraded') ? 'degraded' : services.some((s) => s.state === 'live') ? 'live' : linked.length ? 'configured' : 'off',
    badge: !i.connectors ? 'Not read' : `${linked.length} of ${services.length} linked`,
    honesty: i.connectors ? 'From saved connectors · no live probe here' : 'Not read',
    summary: i.connectors ? 'Docker Compose apps behind Caddy\'s TLS edge. A service is linked once a connector for it is saved and tested on Connect.' : `${cap(i.gap ?? 'the saved connectors cannot be read')}.`,
    facts: [
      { label: 'Paperclip adapter', value: pc ? (pc.enabled ? 'on' : 'off') : 'not read' },
      { label: 'vps-egress proxy', value: pc ? (pc.proxy.configured ? 'configured' : 'not configured') : 'not read' },
    ],
    bars: [], services,
    callout: linked.length ? null : { text: 'No VPS service is linked yet: save a connector for each on Connect.', href: '/connect/systems', label: 'Link a service' },
  }

  // The hypervisor: the Proxmox feed's nodes, guests and pooled CPU, memory and storage.
  const px = i.proxmox
  let hyper: HealthTile
  if (px.connected) {
    const s = px.snapshot
    const nodes = s.resources.filter((r) => r.type === 'node')
    const guests = s.resources.filter((r) => r.type === 'qemu' || r.type === 'lxc')
    const stores = s.resources.filter((r) => r.type === 'storage')
    const cpu = pool(nodes, (r) => (r.cpu == null || !r.maxcpu ? null : r.cpu * r.maxcpu), (r) => r.maxcpu)
    const mem = pool(nodes, (r) => r.mem, (r) => r.maxmem)
    const disk = pool(stores, (r) => r.disk, (r) => r.maxdisk)
    const pct = (v: number | null) => (v == null ? 'unknown' : `${Math.round(v * 100)}%`)
    hyper = {
      id: 'hypervisor', label: 'Hypervisor · Proxmox', brand: 'proxmox', href: '/systems#proxmox',
      state: s.stale ? 'degraded' : 'live', badge: s.stale ? 'Stale feed' : 'Live feed',
      honesty: `Feed snapshot · ${s.ageSeconds < 5400 ? `${Math.max(1, Math.round(s.ageSeconds / 60))} min` : `${(s.ageSeconds / 3600).toFixed(1)} h`} old${s.partial ? ' · partial' : ''}`,
      summary: `${n(nodes.length)} node${nodes.length === 1 ? '' : 's'}, ${n(guests.filter(up).length)} of ${n(guests.length)} guests running.`,
      facts: [
        { label: 'VMs', value: n(guests.filter((g) => g.type === 'qemu').length) },
        { label: 'Containers (LXC)', value: n(guests.filter((g) => g.type === 'lxc').length) },
        { label: 'Storage pools', value: n(stores.length) },
      ],
      bars: [
        { label: 'CPU', value: cpu.share, text: cpu.share == null ? 'unknown' : `${pct(cpu.share)} of ${n(Math.round(cpu.total))} cores` },
        { label: 'RAM', value: mem.share, text: mem.share == null ? 'unknown' : `${gib(mem.used)} / ${gib(mem.total)}` },
        { label: 'Storage', value: disk.share, text: disk.share == null ? 'unknown' : `${gib(disk.used)} / ${gib(disk.total)}` },
      ],
      services: [], callout: null,
    }
  } else {
    hyper = {
      id: 'hypervisor', label: 'Hypervisor · Proxmox', brand: 'proxmox', href: '/systems#proxmox', state: 'off', badge: 'Not configured',
      honesty: 'No feed · nothing probed', summary: `${cap(scrub(px.reason))}.`, facts: [],
      bars: [{ label: 'CPU', value: null, text: 'no feed' }, { label: 'RAM', value: null, text: 'no feed' }, { label: 'Storage', value: null, text: 'no feed' }],
      services: [],
      callout: { text: 'Set up the platform\'s Proxmox feed (a read-only API token) and this tile fills with live nodes, guests and their CPU, memory and storage.', href: '/connect/systems', label: 'Set up Proxmox' },
    }
  }

  // The edge: split-horizon DNS and Let's Encrypt certificates by the DNS-01 challenge through Cloudflare's API. This is
  // the platform's design, shown as such: the app probes neither DNS nor a certificate.
  const edge: HealthTile = {
    id: 'edge', label: 'Edge DNS & TLS', brand: '', href: '/connect',
    state: 'design', badge: 'Architecture',
    honesty: 'Design · not probed from this app',
    summary: 'Split-horizon DNS: the lab\'s names resolve inside, and only the public edge is published. Certificates come from Let\'s Encrypt by DNS-01, so no inside service is opened to the internet to prove a name.',
    facts: [
      { label: 'Public DNS', value: 'Cloudflare zones' },
      { label: 'Certificates', value: 'Let\'s Encrypt · DNS-01' },
      { label: 'Challenge token', value: 'OpenBao · scoped to DNS edits' },
      { label: 'Inside names', value: 'split-horizon resolver' },
    ],
    bars: [], services: [],
    callout: { text: 'Cloudflare is a platform connector (spec 0078): save one with a zone-scoped token on /connect/systems to list its zones and records. This tile still probes nothing.', href: '/connect/systems', label: 'Connect Cloudflare' },
  }
  return [c1Tile, vps, hyper, edge]
}

// --- the fleet table ---------------------------------------------------------------------------------------------------------

export const FLEET_TYPES = ['Node', 'VM', 'LXC', 'Storage', 'Pod', 'Container'] as const
export type FleetType = (typeof FLEET_TYPES)[number]
export type FleetStatus = 'up' | 'down' | 'configured' | 'unknown'
export interface FleetRow {
  id: string; name: string; type: FleetType; host: string; status: FleetStatus; statusLabel: string
  cpu: number | null; mem: number | null; disk: number | null; metrics: string; source: string; detail: string; href: string
  /** Spec 0079: the live agent sprite's state on this row: only a row of agents really at work has one. */
  live?: SpriteState | null
}
const share = (a: number | null, b: number | null) => (a == null || !b ? null : Math.min(1, Math.max(0, a / b)))
const PX_TYPE: Record<ProxmoxResource['type'], FleetType> = { node: 'Node', qemu: 'VM', lxc: 'LXC', storage: 'Storage' }
const STATE_STATUS: Record<HealthState, FleetStatus> = { live: 'up', degraded: 'down', configured: 'configured', off: 'unknown', design: 'unknown' }

export function fleetRows(i: CommandInput): FleetRow[] {
  const rows: FleetRow[] = []
  if (i.proxmox.connected) {
    for (const r of i.proxmox.snapshot.resources) {
      const t = PX_TYPE[r.type]
      const mem = share(r.mem, r.maxmem), disk = share(r.disk, r.maxdisk)
      rows.push({
        id: `px:${r.id}`, name: r.name, type: t, host: r.node || r.name, status: up(r) ? 'up' : r.status === 'unknown' ? 'unknown' : 'down', statusLabel: r.status,
        cpu: r.cpu == null ? null : Math.min(1, r.cpu), mem, disk,
        metrics: [r.cpu != null && `CPU ${Math.round(Math.min(1, r.cpu) * 100)}%`, mem != null && `RAM ${Math.round(mem * 100)}%`, disk != null && `disk ${Math.round(disk * 100)}%`].filter(Boolean).join(' · ') || 'no metrics',
        source: 'Proxmox feed', detail: `${t} ${r.id} on ${r.node || 'its node'}, as the feed reported it.`, href: '/systems#proxmox',
      })
    }
  }
  for (const id of ['loop-engine', 'hub-mcp', 'facts-db'] as const) {
    const c = i.cards.find((x) => x.id === id)
    if (!c) continue
    rows.push({ id: `c1:${id}`, name: c.label, type: 'Pod', host: 'c1', status: STATE_STATUS[c.state], statusLabel: c.badge, cpu: null, mem: null, disk: null,
      metrics: c.facts.map((f) => `${f.label} ${f.value}`).join(' · ') || 'no metrics', source: 'This request\'s read', detail: c.detail, href: c.href })
  }
  // Spec 0079: the agents themselves, when read: the agent boxes on c1 and the acpx workers, each live only while at work.
  const live = fleetLive({ workers: i.workers ?? null, boxes: i.boxes ?? null })
  if (i.boxes) {
    const b = i.boxes
    rows.push({ id: 'c1:agent-boxes', name: 'agent boxes', type: 'Pod', host: 'c1', status: b.live_enabled ? 'up' : 'configured', statusLabel: b.live_enabled ? `${b.active_count}/${b.max_active} running` : 'live boxes off',
      cpu: null, mem: null, disk: null, metrics: `${b.active_count} of ${b.max_active} boxes running`, source: 'loop-engine box status', live: b.live_enabled && b.active_count > 0 ? 'working' : null,
      detail: b.live_enabled ? 'The agents\' container boxes (Kubernetes Jobs) loop-engine launches; a running one is an agent at work.' : 'Live boxes are off: launches are dry runs.', href: '/systems#systems-box-builder' })
  }
  if (i.workers) {
    const w = i.workers
    rows.push({ id: 'c1:acpx-workers', name: 'acpx workers', type: 'Pod', host: 'c1', status: w.online > 0 ? 'up' : 'down', statusLabel: `${w.online}/${w.count} online`,
      cpu: null, mem: null, disk: null, metrics: `${live.busy} on a job · ${w.queue.queued} queued · ${w.queue.running} running`, source: 'loop-engine harness workers', live: live.busy > 0 ? 'working' : null,
      detail: 'The acpx harness workers that claim jobs from loop-engine; one on a job is an agent at work.', href: '/connect' })
  }
  if (i.inCluster) rows.push({ id: 'c1:web', name: 'central-hub-app', type: 'Pod', host: 'c1', status: 'up', statusLabel: 'Serving this page', cpu: null, mem: null, disk: null, metrics: 'no metrics', source: 'This process', detail: 'The web app itself, answering this request from its pod.', href: '/systems' })
  for (const s of vpsServices(i.connectors)) {
    rows.push({ id: `vps:${s.id}`, name: s.name, type: 'Container', host: 'vps', status: STATE_STATUS[s.state], statusLabel: s.status, cpu: null, mem: null, disk: null,
      metrics: s.role, source: i.connectors ? 'Saved connector' : 'Not read', detail: `${s.role} on the VPS (Docker Compose). ${s.state === 'off' ? 'No connector links it yet.' : 'Its state is its saved connector\'s last test.'}`, href: '/connect/systems' })
  }
  return rows
}

export interface FleetFilter { host: string; status: 'all' | FleetStatus; type: 'all' | FleetType; q: string }
export const FLEET_ALL: FleetFilter = { host: 'all', status: 'all', type: 'all', q: '' }

/** The rows of one host, status and type (or all) whose name, host, type or status has every word of the query. */
export function filterFleet(rows: readonly FleetRow[], f: FleetFilter): FleetRow[] {
  const words = f.q.toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((r) => (f.host === 'all' || r.host === f.host) && (f.status === 'all' || r.status === f.status) && (f.type === 'all' || r.type === f.type)
    && words.every((w) => `${r.name} ${r.host} ${r.type} ${r.statusLabel} ${r.source}`.toLowerCase().includes(w)))
}

/** The hosts and types present, each with its row count, for the filters. */
export function fleetFacets(rows: readonly FleetRow[]): { hosts: [string, number][]; types: [FleetType, number][]; statuses: [FleetStatus, number][] } {
  const count = <K extends string>(key: (r: FleetRow) => K) => { const m = new Map<K, number>(); for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1); return m }
  const hosts = [...count((r) => r.host)].sort((a, b) => a[0].localeCompare(b[0]))
  const types = FLEET_TYPES.map((t) => [t, count((r) => r.type).get(t) ?? 0] as [FleetType, number]).filter(([, k]) => k > 0)
  const statuses = (['up', 'down', 'configured', 'unknown'] as const).map((s) => [s, count((r) => r.status).get(s) ?? 0] as [FleetStatus, number]).filter(([, k]) => k > 0)
  return { hosts, types, statuses }
}

/** The saved connectors as this request read them, or null with why they were not (as spec 0067's cards say it). */
export function connectorsRead(w: { state: 'off' | 'signed_out' | 'on'; connectors?: WbConnector[] | null; notes: Partial<Record<string, string>> }): { connectors: WbConnector[] | null; gap: string | null } {
  if (w.state === 'off') return { connectors: null, gap: 'loop control is off, so the saved connectors are not read' }
  if (w.state === 'signed_out') return { connectors: null, gap: 'sign in to read the saved connectors' }
  if (!w.connectors) return { connectors: null, gap: scrub(w.notes.connectors) || 'the saved connectors cannot be read' }
  return { connectors: w.connectors, gap: null }
}
