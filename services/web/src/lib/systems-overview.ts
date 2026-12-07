// Spec 0067: /systems' Connected Systems cards, their pure half (the page reads, this decides what each card says). Eight
// cards: the c1 cluster, Proxmox, facts-db, hub-mcp, loop-engine, OpenBao, GitHub and the app VPS. Each card's state comes
// only from what this request read: the process's own environment (whether it runs in a Kubernetes pod, whether loop
// control is set), the Proxmox feed, the fact graph's counts, the workbench and its saved connectors, the secret vault's
// status and Paperclip's. Nothing is made up: what was not read says why, and a count that was not read is not shown.
// No card carries an address: a connector's endpoint is never read here, its name is matched and never shown, and every
// reason is scrubbed of URLs and IP addresses before it is.
import type { FactStats, ProxmoxSnapshot, RunList, SnapshotState } from './hub'
import type { PaperclipView } from './paperclip'
import type { VaultView } from './vault'
import { TOOLS, type ConnectorStatus, type WbConnector, type WorkbenchView } from './workbench-catalog'

/** live: answered now; configured: set up but not checked by this read; degraded: set up and failing or stale; off: not
 *  set up or not readable. */
export type SystemState = 'live' | 'configured' | 'degraded' | 'off'
export interface SystemFact { label: string; value: string }
export interface SystemCard { id: string; label: string; brand: string; state: SystemState; badge: string; detail: string; facts: SystemFact[]; href: string }

export interface SystemsInput {
  /** Whether this process runs in a Kubernetes pod (KUBERNETES_SERVICE_HOST is set); its value is never kept. */
  inCluster: boolean
  /** Whether LOOP_ENGINE_API_URL is set. */
  loopConfigured: boolean
  workbench: Pick<WorkbenchView, 'state' | 'agents' | 'connectors' | 'notes'>
  runs: RunList | null
  proxmox: SnapshotState<{ snapshot: ProxmoxSnapshot }>
  facts: FactStats | null
  vault: VaultView
  paperclip: PaperclipView
}

export const VPS_APPS = [
  { id: 'paperclip', label: 'Paperclip', match: /paperclip/i },
  { id: 'omniroute', label: 'OmniRoute', match: /omni[\s_-]?route/i },
  { id: 'openclaw', label: 'OpenClaw', match: /open[\s_-]?claw/i },
  { id: 'hermes', label: 'Hermes', match: /hermes/i },
] as const

const SAFE_VAULT_BACKENDS = new Set(['openbao', 'disabled', 'k8s-secret', 'local', 'mock', 'file', 'memory', 'env'])

/** A reason as shown: one line, at most 200 characters, scrubbed of URLs, IPv4/IPv6 addresses, host:port endpoints,
 *  dotted hostnames, file paths and inline token/secret assignments. */
export function scrub(s: string | null | undefined): string {
  return (s ?? '')
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s)]+/gi, '[address]')
    .replace(/\b(?:bearer|authorization)\s+[a-z0-9._~+/=-]{4,}\b/gi, '[redacted]')
    .replace(/\b(?:token|secret|password|passwd|api[_-]?key|private[_-]?key)\s*[:=]\s*[^\s,;)]+/gi, '[redacted]')
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[address]')
    // IPv6 (full and compressed, e.g. ::1, fe80::1, [::1]:8080, 2001:db8::1:2); ISO times (01:00:00) stay intact.
    .replace(/(^|[\s(,;])\[?(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}\]?(?::\d{1,5})?(?=[\s),;]|$)/gi, (m, lead: string) => {
      const core = m.slice(lead.length)
      if (!core.includes('::') && core.split(':').length < 4) return m
      return `${lead}[address]`
    })
    .replace(/\b[a-z][a-z0-9.-]*:\d{2,5}\b/gi, '[address]')
    .replace(/\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}\b/gi, '[host]')
    .replace(/(^|\s)\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*/g, '$1[path]')
    .replace(/\s+/g, ' ').trim().slice(0, 200)
}

const n = (v: number) => v.toLocaleString('en-US')
const age = (s: number) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`)
const CONNECTOR: Record<ConnectorStatus, { state: SystemState; badge: string }> = {
  connected: { state: 'live', badge: 'Connected' }, not_tested: { state: 'configured', badge: 'Configured · not tested' },
  auth_required: { state: 'degraded', badge: 'Auth required' }, unreachable: { state: 'degraded', badge: 'Unreachable' }, error: { state: 'degraded', badge: 'Error' },
}
/** The best-placed connector of a kind: an enabled, connected one first. */
function pick(cs: readonly WbConnector[], test: (c: WbConnector) => boolean): WbConnector | null {
  const rank = (c: WbConnector) => (c.enabled ? 0 : 10) + ['connected', 'not_tested', 'auth_required', 'unreachable', 'error'].indexOf(c.status)
  return cs.filter(test).sort((a, b) => rank(a) - rank(b))[0] ?? null
}
const checked = (c: WbConnector) => (c.last_checked_at ? `last checked ${c.last_checked_at.replace('T', ' ').slice(0, 16)} UTC` : 'never tested')

/** Why the connectors were not read, or null when they were. */
function connectorsGap(w: SystemsInput['workbench']): string | null {
  if (w.state === 'off') return 'loop control is off, so the saved connectors are not read'
  if (w.state === 'signed_out') return 'sign in to read the saved connectors'
  if (!w.connectors) return scrub(w.notes.connectors) || 'the saved connectors cannot be read'
  return null
}

export function buildSystemsOverview(i: SystemsInput): SystemCard[] {
  const w = i.workbench
  const gap = connectorsGap(w)
  const cs = w.connectors ?? []
  const loopUp = w.state === 'on' && w.agents !== null
  const loopFact: SystemFact = { label: 'loop-engine', value: !i.loopConfigured ? 'not configured' : loopUp ? 'reachable' : w.state === 'signed_out' ? 'sign in to check' : 'unreachable' }
  const cards: SystemCard[] = []

  // 1. c1: the process's own runtime, and whether loop-engine (in the cluster) answered.
  cards.push({
    id: 'c1', label: 'c1 Cluster', brand: 'kubernetes', href: '/connect/systems',
    ...(i.inCluster
      ? { state: loopUp || !i.loopConfigured ? 'live' as const : 'degraded' as const, badge: 'In cluster', detail: 'This app runs in a Kubernetes pod (an in-cluster service account is present).' }
      : { state: 'off' as const, badge: 'Not in a cluster', detail: 'This app runs outside Kubernetes, so the cluster is not checked from here.' }),
    facts: [{ label: 'Runtime', value: i.inCluster ? 'Kubernetes pod' : 'local process' }, loopFact],
  })

  // 2. Proxmox: the platform's feed.
  const px = i.proxmox
  if (px.connected) {
    const s = px.snapshot
    const guests = s.resources.filter((r) => r.type === 'qemu' || r.type === 'lxc')
    const up = guests.filter((r) => r.status === 'running').length
    cards.push({
      id: 'proxmox', label: 'Proxmox', brand: 'proxmox', href: '/systems#proxmox', state: s.stale ? 'degraded' : 'live', badge: s.stale ? 'Stale feed' : 'Live feed',
      detail: `Snapshot ${age(s.ageSeconds)} old${s.partial ? ', partial (dev token)' : ''}.`,
      facts: [{ label: 'Nodes', value: n(s.resources.filter((r) => r.type === 'node').length) }, { label: 'Guests running', value: `${n(up)} / ${n(guests.length)}` }],
    })
  } else {
    cards.push({ id: 'proxmox', label: 'Proxmox', brand: 'proxmox', href: '/systems#proxmox', state: 'off', badge: 'Not configured', detail: `${scrub(px.reason)}.`, facts: [] })
  }

  // 3. facts-db: the fact graph's counts.
  const f = i.facts
  cards.push(f && f.available
    ? { id: 'facts-db', label: 'facts-db', brand: 'postgres', href: '/facts', state: 'live', badge: 'Reachable', detail: 'PostgreSQL fact store, read on this request.',
      facts: [{ label: 'Entities', value: n(f.entities) }, { label: 'Active facts', value: n(f.active_facts) }] }
    : { id: 'facts-db', label: 'facts-db', brand: 'postgres', href: '/facts', state: 'off', badge: 'Unavailable', detail: `${scrub(f ? f.reason : 'the fact graph cannot be read') || 'the fact graph cannot be read'}.`, facts: [] })

  // 4. hub-mcp: its tools are this build's; its health is its saved MCP connector's last test.
  const tools = TOOLS.filter((t) => t.group === 'hub-mcp')
  const toolFact = { label: 'Tools', value: `${tools.length} (${tools.filter((t) => !t.writes).length} read-only)` }
  const mcp = pick(cs, (c) => c.kind === 'mcp_server' && /hub[\s_-]?mcp/i.test(`${c.id} ${c.name}`)) ?? pick(cs, (c) => c.kind === 'mcp_server')
  cards.push(mcp
    ? { id: 'hub-mcp', label: 'hub-mcp', brand: 'mcp', href: '/connect/systems', ...CONNECTOR[mcp.status], detail: `Saved as an MCP connector, ${checked(mcp)}.`, facts: [toolFact] }
    : { id: 'hub-mcp', label: 'hub-mcp', brand: 'mcp', href: '/connect/systems', state: gap ? 'off' : 'configured', badge: gap ? 'Not read' : 'Not linked',
      detail: gap ? `${gap[0].toUpperCase()}${gap.slice(1)}.` : 'No MCP connector is saved for it; save one on Connect to track its health.', facts: [toolFact] })

  // 5. loop-engine: reachability from the workbench read, and the runs it holds.
  const runs = i.runs && i.runs.available ? i.runs : null
  const active = runs ? runs.runs.filter((r) => r.status === 'RUNNING' || r.status === 'WAITING_CHILDREN').length : null
  const runFacts: SystemFact[] = runs ? [{ label: 'Active runs', value: n(active ?? 0) }, { label: runs.truncated ? `Runs (newest ${runs.limit})` : 'Runs', value: n(runs.count) }] : []
  cards.push(!i.loopConfigured
    ? { id: 'loop-engine', label: 'loop-engine', brand: '', href: '/runs', state: runs ? 'configured' : 'off', badge: 'Control off', detail: `LOOP_ENGINE_API_URL is not set${runs ? '; its runs are read from schema loop' : ''}.`, facts: runFacts }
    : loopUp
      ? { id: 'loop-engine', label: 'loop-engine', brand: '', href: '/runs', state: 'live', badge: 'Reachable', detail: 'Its workbench API answered this request.', facts: runFacts }
      : w.state === 'signed_out'
        ? { id: 'loop-engine', label: 'loop-engine', brand: '', href: '/runs', state: 'configured', badge: 'Configured', detail: 'Sign in to check its API.', facts: runFacts }
        : { id: 'loop-engine', label: 'loop-engine', brand: '', href: '/runs', state: 'degraded', badge: 'Unreachable', detail: `${scrub(w.notes.agents) || 'its workbench API did not answer'}.`, facts: runFacts })

  // 6. OpenBao: the secret vault's backend (allowlisted so arbitrary dynamic strings cannot reach the card).
  const v = i.vault
  const rawBackend = v.status?.backend
  const backend = rawBackend ? (SAFE_VAULT_BACKENDS.has(rawBackend) ? rawBackend : 'local') : undefined
  cards.push(backend
    ? { id: 'openbao', label: 'OpenBao', brand: 'openbao', href: '/connect/guardrails', state: backend === 'openbao' ? 'live' : backend === 'disabled' ? 'off' : 'configured',
      badge: backend === 'openbao' ? 'OpenBao live' : backend === 'disabled' ? 'Vault disabled' : `Local · ${backend}`,
      detail: backend === 'openbao' ? 'Secrets are kept in OpenBao.' : backend === 'disabled' ? 'loop-engine keeps no secret.' : `Secrets are kept in the ${backend} backend, not OpenBao.`,
      facts: [{ label: 'Writable', value: v.status!.writable ? 'yes' : 'no' }, { label: 'Secrets', value: n(v.status!.refs.length) }] }
    : { id: 'openbao', label: 'OpenBao', brand: 'openbao', href: '/connect/guardrails', state: v.state === 'off' ? 'off' : 'configured',
      badge: v.state === 'off' ? 'Control off' : v.state === 'on' ? 'Not read' : 'Admin only', detail: `${scrub(v.note) || (v.state === 'off' ? 'loop control is off' : 'the vault status is an admin\'s')}.`, facts: [] })

  // 7. GitHub: the git forge connector.
  const gh = pick(cs, (c) => c.kind === 'git_forge')
  cards.push(gh
    ? { id: 'github', label: 'GitHub', brand: 'github', href: '/connect/systems', ...CONNECTOR[gh.status], detail: `Git forge connector, ${checked(gh)}.`, facts: [{ label: 'Access', value: gh.access_mode === 'read_only' ? 'read-only' : 'approval-gated' }] }
    : { id: 'github', label: 'GitHub', brand: 'github', href: '/connect/systems', state: 'off', badge: gap ? 'Not read' : 'Not linked',
      detail: gap ? `${gap[0].toUpperCase()}${gap.slice(1)}.` : 'No git forge connector is saved.', facts: [] })

  // 8. The app VPS: each app linked when a saved connector names it (the name is matched, never shown).
  const pc = i.paperclip.status
  const apps = VPS_APPS.map((a) => {
    const c = a.id === 'paperclip' ? pick(cs, (x) => x.kind === 'paperclip') ?? pick(cs, (x) => a.match.test(`${x.id} ${x.name}`)) : pick(cs, (x) => a.match.test(`${x.id} ${x.name}`))
    return { ...a, c }
  })
  const linked = apps.filter((a) => a.c)
  const anyLive = linked.some((a) => a.c!.status === 'connected')
  cards.push({
    id: 'vps', label: 'App VPS', brand: 'paperclip', href: '/connect/systems',
    state: gap ? 'off' : anyLive ? 'live' : linked.length ? 'configured' : 'off',
    badge: gap ? 'Not read' : linked.length ? `${linked.length} of ${apps.length} linked` : 'Not linked',
    detail: gap ? `${gap[0].toUpperCase()}${gap.slice(1)}.` : pc ? `Paperclip adapter ${pc.enabled ? 'on' : 'off'}; vps-egress proxy ${pc.proxy.configured ? 'configured' : 'not configured'}.` : 'Apps are linked by saving a connector for each on Connect.',
    facts: apps.map((a) => ({ label: a.label, value: gap ? 'not read' : a.c ? (a.c.status === 'connected' ? 'Connected' : 'Configured') : 'Not linked' })),
  })
  return cards
}

/** How many cards are in each state, for the section's summary line. */
export function overviewCounts(cards: readonly SystemCard[]): Record<SystemState, number> {
  const out: Record<SystemState, number> = { live: 0, configured: 0, degraded: 0, off: 0 }
  for (const c of cards) out[c.state]++
  return out
}
