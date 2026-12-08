// Spec 0059: whether loop-engine on c1 can reach a connector at all, restated from loop-engine's reachability rule (this
// module never imports it, AGENTS.md rule 9). loop-engine's NetworkPolicy on c1 lets it out to DNS, facts-db and public
// HTTPS on 443 only (every RFC 6890 block excepted), plus the API server when live boxes are on, OpenBao's server pods when
// the vault is openbao, and nothing to the VPS unless the vps-egress proxy is configured. So a lab system (Proxmox,
// OPNsense, Grafana, Keycloak, a vault's Local REST API) is honestly unreachable from c1, whatever its probe would say,
// and /connect badges it. loop-engine answers each saved connector's `c1_egress`; this is the same rule for the
// quick-connect templates and for an older loop-engine that does not answer it. Pure: no file, no network.
//
// Spec 0075: a model provider has the same verdict (providerC1Egress, loop-engine's provider_c1_egress restated). An
// openai_compatible provider (OmniRoute on the VPS) on a host the vps-egress proxy allowlists, on one of its ports
// (proxiedTarget), is reachable; one on a tailnet name, or on a name at one of those ports, that it does not allow
// needs the egress switch, as Paperclip does. No other kind is ever proxied.
//
// Spec 0078: a cloudflare connector's endpoint, https://api.cloudflare.com/client/v4, is a public HTTPS name on 443, so
// the rule below answers reachable with no switch; the kind pointed at a private or tailnet name is not.

export const C1_EGRESS_STATUSES = ['reachable', 'unreachable_from_c1', 'needs_egress_switch'] as const
export type C1EgressStatus = (typeof C1_EGRESS_STATUSES)[number]
export interface C1Egress { status: C1EgressStatus; reason: string }

export const C1_EGRESS_LABELS: Record<C1EgressStatus, string> = {
  reachable: 'Reachable from c1', unreachable_from_c1: 'Unreachable from c1', needs_egress_switch: 'Needs egress switch',
}

/** The kinds that live on the lab's private network (or beside a person's desktop): never on c1's egress path. */
export const LAB_KINDS = ['proxmox', 'opnsense', 'grafana', 'keycloak', 'obsidian'] as const
const PRIVATE_SUFFIXES = ['.lan', '.local', '.internal', '.home', '.home.arpa']
const isLabPrivateSuffix = (h: string) => PRIVATE_SUFFIXES.some((s) => h.endsWith(s))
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

/** Validate LOOP_ENGINE_VPS_EGRESS_PROXY identically to loop-engine's egress_proxy._proxy_url:
 *  http://<loopback or *.svc.cluster.local>[:port] with no credentials, query, fragment or path. */
export function isValidProxyUrl(raw: string | null | undefined): boolean {
  const value = (raw ?? '').trim()
  if (!value) return false
  let u: URL
  try { u = new URL(value) } catch { return false }
  if (u.protocol !== 'http:' || u.username || u.password || u.search || u.hash) return false
  if (u.pathname !== '' && u.pathname !== '/') return false
  const host = u.hostname.toLowerCase().replace(/\.+$/, '')
  return Boolean(host) && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' || host.endsWith('.svc.cluster.local'))
}

/** The VPS hosts the deployment allows through the vps-egress proxy (LOOP_ENGINE_VPS_EGRESS_HOSTS), only while
 *  LOOP_ENGINE_VPS_EGRESS_PROXY is valid; empty otherwise, so nothing is proxied by default. */
export function proxiedHosts(env: Env = process.env): Set<string> {
  if (!isValidProxyUrl(env.LOOP_ENGINE_VPS_EGRESS_PROXY)) return new Set()
  return new Set((env.LOOP_ENGINE_VPS_EGRESS_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase().replace(/\.+$/, '')).filter(Boolean))
}

/** The ports vps-egress lets through (LOOP_ENGINE_VPS_EGRESS_PORTS, else Paperclip's, OmniRoute's and OpenClaw's). */
export const DEFAULT_EGRESS_PORTS = [3100, 20128, 18789] as const
export function egressPorts(env: Env = process.env): number[] {
  const raw = (env.LOOP_ENGINE_VPS_EGRESS_PORTS ?? '').trim()
  if (!raw) return [...DEFAULT_EGRESS_PORTS]
  const ports = raw.split(',').map((p) => p.trim())
  return ports.every((p) => /^\d{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65535) ? ports.map(Number) : [...DEFAULT_EGRESS_PORTS]
}

const isAddress = (h: string) => /^[0-9.]+$/.test(h) || h.startsWith('[') || h.includes(':')

/** Spec 0075, loop-engine's egress_proxy.proxy_for restated: http or https to a host NAME (never an address) the
 *  deployment allowlists, on one of the proxy's ports, while LOOP_ENGINE_VPS_EGRESS_PROXY is set. */
export function proxiedTarget(url: string | null | undefined, env: Env = process.env): boolean {
  if (!url) return false
  let u: URL
  try { u = new URL(url) } catch { return false }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  const host = u.hostname.toLowerCase().replace(/\.+$/, '')
  if (!host || isAddress(host) || isLoopback(host) || isClusterService(host) || isLabPrivateSuffix(host)) return false
  const hosts = proxiedHosts(env)
  if ([...hosts].some((h) => isAddress(h) || isLoopback(h) || isClusterService(h) || isLabPrivateSuffix(h))) return false // a bad allowlist opens nothing
  return hosts.has(host) && egressPorts(env).includes(portOf(url) ?? -1)
}

const PROVIDER_PROXY_REASON = 'the VPS over the tailnet, through the vps-egress proxy this deployment names and allowlists'
export const PROVIDER_SWITCH_REASON = 'on the VPS\'s tailnet: an openai_compatible provider there is reached only through the vps-egress proxy (LOOP_ENGINE_VPS_EGRESS_PROXY with the host in LOOP_ENGINE_VPS_EGRESS_HOSTS, on one of its ports)'

/** Spec 0075: whether loop-engine on c1 can reach a model provider of `kind` at `baseUrl` (the module says how). */
export function providerC1Egress(kind: string, baseUrl?: string | null, env: Env = process.env): C1Egress {
  if (kind === 'acpx_harness') return { status: 'reachable', reason: 'a subscription harness: an acpx worker runs it off c1, and loop-engine dials no URL for it' }
  const host = hostOf(baseUrl)
  if (!host) return { status: 'unreachable_from_c1', reason: 'no endpoint to judge' }
  const local = isLoopback(host) || isClusterService(host)
  if (kind === 'openai_compatible' && !local) {
    if (proxiedTarget(baseUrl, env)) return { status: 'reachable', reason: PROVIDER_PROXY_REASON }
    if (!isAddress(host) && (isTailnetName(host) || egressPorts(env).includes(portOf(baseUrl) ?? -1))) return { status: 'needs_egress_switch', reason: PROVIDER_SWITCH_REASON }
  }
  if (local || isAddress(host) || isPrivateName(host)) return { status: 'unreachable_from_c1', reason: PRIVATE_REASON }
  const port = portOf(baseUrl)
  if (!baseUrl!.toLowerCase().startsWith('https:') || (port !== null && port !== 443)) return { status: 'unreachable_from_c1', reason: 'loop-engine\'s c1 NetworkPolicy allows public HTTPS on port 443 only' }
  return { status: 'reachable', reason: 'a public HTTPS name on 443, which loop-engine\'s c1 egress allows' }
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
