// Spec 0059: whether loop-engine on c1 can reach a connector at all, restated from loop-engine's reachability rule (this
// module never imports it, AGENTS.md rule 9). loop-engine's NetworkPolicy on c1 lets it out to DNS, facts-db and public
// HTTPS on 443 only (every RFC 6890 block excepted), plus the API server when live boxes are on, OpenBao's server pods when
// the vault is openbao, and nothing to the VPS unless the vps-egress proxy is configured. So a lab system (Proxmox,
// OPNsense, Grafana, Keycloak, a vault's Local REST API) is honestly unreachable from c1, whatever its probe would say,
// and /connect badges it. loop-engine answers each saved connector's `c1_egress`; this is the same rule for the
// quick-connect templates and for an older loop-engine that does not answer it. Pure: no file, no network.

export const C1_EGRESS_STATUSES = ['reachable', 'unreachable_from_c1', 'needs_egress_switch'] as const
export type C1EgressStatus = (typeof C1_EGRESS_STATUSES)[number]
export interface C1Egress { status: C1EgressStatus; reason: string }

export const C1_EGRESS_LABELS: Record<C1EgressStatus, string> = {
  reachable: 'Reachable from c1', unreachable_from_c1: 'Unreachable from c1', needs_egress_switch: 'Needs egress switch',
}

/** The kinds that live on the lab's private network (or beside a person's desktop): never on c1's egress path. */
export const LAB_KINDS = ['proxmox', 'opnsense', 'grafana', 'keycloak', 'obsidian'] as const
const PRIVATE_SUFFIXES = ['.lan', '.local', '.internal', '.home.arpa']
const isTailnetName = (h: string) => {
  const parts = h.split('.')
  return parts.length >= 2 && parts[parts.length - 2] === 'ts' && parts[parts.length - 1] === 'net'
}
const LAB_REASON = 'lab-private; loop-engine\'s c1 NetworkPolicy allows DNS, facts-db and public HTTPS only'
const PRIVATE_REASON = 'a loopback, cluster-internal or private name; loop-engine\'s c1 NetworkPolicy allows DNS, facts-db and public HTTPS only'
export const PAPERCLIP_SWITCH_REASON = 'the VPS is reached only through the vps-egress proxy: vpsEgressEnabled and LOOP_ENGINE_VPS_EGRESS_PROXY with the host in LOOP_ENGINE_VPS_EGRESS_HOSTS'
const OPENBAO_SWITCH_REASON = 'an in-cluster OpenBao is reached only with secretVault openbao, which adds the egress rule to its server pods'

type Env = Record<string, string | undefined>

const hostOf = (url: string | null | undefined): string | null => {
  if (!url) return null
  try { return new URL(url).hostname.toLowerCase().replace(/\.$/, '') || null } catch { return null }
}
const portOf = (url: string | null | undefined): number | null => {
  if (!url) return null
  try { const u = new URL(url); return u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80 } catch { return null }
}
const isLoopback = (h: string) => h === 'localhost' || h === '[::1]' || h === '::1' || /^127\./.test(h)
const isClusterService = (h: string) => h.endsWith('.svc') || h.endsWith('.svc.cluster.local')
const isPrivateName = (h: string) => PRIVATE_SUFFIXES.some((s) => h.endsWith(s)) || isTailnetName(h) || !h.includes('.')

/** The VPS hosts the deployment allows through the vps-egress proxy (LOOP_ENGINE_VPS_EGRESS_HOSTS), only while
 *  LOOP_ENGINE_VPS_EGRESS_PROXY is set; empty otherwise, so nothing is proxied by default. */
export function proxiedHosts(env: Env = process.env): Set<string> {
  if (!(env.LOOP_ENGINE_VPS_EGRESS_PROXY ?? '').trim()) return new Set()
  return new Set((env.LOOP_ENGINE_VPS_EGRESS_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean))
}

/** Whether loop-engine on c1 can reach a connector of `kind` at `endpointUrl` (the module says how). */
export function c1EgressStatus(kind: string, endpointUrl?: string | null, env: Env = process.env): C1Egress {
  const host = hostOf(endpointUrl)
  if ((LAB_KINDS as readonly string[]).includes(kind)) return { status: 'unreachable_from_c1', reason: LAB_REASON }
  if (kind === 'paperclip') {
    return host && proxiedHosts(env).has(host)
      ? { status: 'reachable', reason: 'through the vps-egress proxy (LOOP_ENGINE_VPS_EGRESS_PROXY), its host allowlisted' }
      : { status: 'needs_egress_switch', reason: PAPERCLIP_SWITCH_REASON }
  }
  if (host && kind === 'kubernetes' && isClusterService(host)) return { status: 'reachable', reason: 'the API server, whose egress rule comes with liveBoxes' }
  if (host && kind === 'openbao' && isClusterService(host)) return { status: 'needs_egress_switch', reason: OPENBAO_SWITCH_REASON }
  if (host && (isLoopback(host) || isClusterService(host) || isPrivateName(host))) return { status: 'unreachable_from_c1', reason: PRIVATE_REASON }
  const port = portOf(endpointUrl)
  if (port !== null && port !== 443) return { status: 'unreachable_from_c1', reason: 'loop-engine\'s c1 NetworkPolicy allows public HTTPS on port 443 only' }
  return { status: 'reachable', reason: 'a public HTTPS name on 443, which loop-engine\'s c1 egress allows' }
}

/** loop-engine's answer when it is one, else this rule's. */
export function checkC1Egress(v: unknown): C1Egress | null {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return null
  const r = v as Record<string, unknown>
  if (!(C1_EGRESS_STATUSES as readonly unknown[]).includes(r.status) || typeof r.reason !== 'string' || [...r.reason].length > 300 || /[\p{Cc}]/u.test(r.reason)) return null
  return { status: r.status as C1EgressStatus, reason: r.reason }
}
