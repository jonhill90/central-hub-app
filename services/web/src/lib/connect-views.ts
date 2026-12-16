import type { ConnectTab } from './workbench-catalog'

export type ConnectModelsView = 'models' | 'egress'
export type ConnectHarnessesView = 'harnesses' | 'workers'
export type ConnectSystemsView = 'integrations' | 'boundaries'
export type ConnectIdentityView = 'sso' | 'groups' | 'clients'
export type ConnectExtensionsView = 'skills' | 'mcp'
export type ConnectGuardrailsView = 'budgets' | 'vault'
export type OperationsApprovalsView = 'writes' | 'asks' | 'rules'
export type SystemsPageView = 'fleet' | 'proxmox' | 'capabilities'
export type SystemsSandboxesView = 'templates' | 'active'

export type AnyConnectView =
  | ConnectModelsView
  | ConnectHarnessesView
  | ConnectSystemsView
  | ConnectIdentityView
  | ConnectExtensionsView
  | ConnectGuardrailsView

export interface ConnectViewDef<T extends string> {
  id: T
  label: string
}

export const CONNECT_MODELS_VIEWS: readonly ConnectViewDef<ConnectModelsView>[] = [
  { id: 'models', label: 'Providers & Models' },
  { id: 'egress', label: 'Provider c1 Egress' },
]

export const CONNECT_HARNESSES_VIEWS: readonly ConnectViewDef<ConnectHarnessesView>[] = [
  { id: 'harnesses', label: 'Subscription & CLI Harnesses' },
  { id: 'workers', label: 'acpx Workers & Queue' },
]

export const CONNECT_SYSTEMS_VIEWS: readonly ConnectViewDef<ConnectSystemsView>[] = [
  { id: 'integrations', label: 'Saved & Quick-Connect' },
  { id: 'boundaries', label: 'Access Modes & c1 Egress' },
]

export const CONNECT_IDENTITY_VIEWS: readonly ConnectViewDef<ConnectIdentityView>[] = [
  { id: 'sso', label: 'SSO & Realm' },
  { id: 'groups', label: 'Access & Groups' },
  { id: 'clients', label: 'Clients' },
]

export const CONNECT_EXTENSIONS_VIEWS: readonly ConnectViewDef<ConnectExtensionsView>[] = [
  { id: 'skills', label: 'Skills & Sources' },
  { id: 'mcp', label: 'MCP Gateway & Plugins' },
]

export const CONNECT_GUARDRAILS_VIEWS: readonly ConnectViewDef<ConnectGuardrailsView>[] = [
  { id: 'budgets', label: 'Budgets & Policy Gate' },
  { id: 'vault', label: 'Secret Vault' },
]

export const OPERATIONS_APPROVALS_VIEWS: readonly ConnectViewDef<OperationsApprovalsView>[] = [
  { id: 'writes', label: 'Queued Connector Writes' },
  { id: 'asks', label: 'Paused Run Asks' },
  { id: 'rules', label: 'Approval-Gated Systems' },
]

export const SYSTEMS_PAGE_VIEWS: readonly ConnectViewDef<SystemsPageView>[] = [
  { id: 'fleet', label: 'Command Center & Fleet Table' },
  { id: 'proxmox', label: 'Proxmox Racks & Storage' },
  { id: 'capabilities', label: 'Capability Registry' },
]

export const SYSTEMS_SANDBOXES_VIEWS: readonly ConnectViewDef<SystemsSandboxesView>[] = [
  { id: 'templates', label: 'Box Builder & Templates' },
  { id: 'active', label: 'Active Agent Boxes' },
]

function cleanToken(v?: string | null): string {
  return (v ?? '').trim().toLowerCase()
}

export function isLegacyHarnessesQuery(v?: string | null): boolean {
  const k = cleanToken(v)
  return k === 'harnesses' || k === 'harness' || k === 'acpx' || k === 'workers'
}

export function parseConnectModelsView(v?: string | null): ConnectModelsView {
  const k = cleanToken(v)
  if (k === 'egress' || k === 'runtime' || k === 'runtime-egress' || k === 'c1-egress' || k === 'gateways') return 'egress'
  return 'models'
}

export function parseConnectHarnessesView(v?: string | null): ConnectHarnessesView {
  const k = cleanToken(v)
  if (k === 'workers' || k === 'worker' || k === 'queue' || k === 'acpx') return 'workers'
  return 'harnesses'
}

export function legacyConnectSystemsRedirect(v?: string | null): string | null {
  const k = cleanToken(v)
  if (k === 'approvals' || k === 'queue' || k === 'approval-queue') return '/operations/approvals'
  if (k === 'vault' || k === 'secrets' || k === 'vault-secrets') return '/connect/guardrails?view=vault'
  return null
}

export function parseConnectSystemsView(v?: string | null): ConnectSystemsView {
  const k = cleanToken(v)
  if (k === 'boundaries' || k === 'egress' || k === 'modes' || k === 'access-modes') return 'boundaries'
  return 'integrations'
}

export function parseConnectIdentityView(v?: string | null): ConnectIdentityView {
  const k = cleanToken(v)
  if (k === 'groups' || k === 'access' || k === 'rbac' || k === 'access-groups') return 'groups'
  if (k === 'clients' || k === 'oidc' || k === 'providers' || k === 'replaceability') return 'clients'
  return 'sso'
}

export function parseConnectExtensionsView(v?: string | null): ConnectExtensionsView {
  const k = cleanToken(v)
  if (k === 'mcp' || k === 'plugins' || k === 'mcp-plugins' || k === 'gateway') return 'mcp'
  return 'skills'
}

export function parseConnectGuardrailsView(v?: string | null): ConnectGuardrailsView {
  const k = cleanToken(v)
  if (k === 'vault' || k === 'secrets' || k === 'secret-vault') return 'vault'
  return 'budgets'
}

export function parseOperationsApprovalsView(v?: string | null): OperationsApprovalsView {
  const k = cleanToken(v)
  if (k === 'asks' || k === 'paused' || k === 'paused_ask' || k === 'runs') return 'asks'
  if (k === 'rules' || k === 'systems' || k === 'gated') return 'rules'
  return 'writes'
}

export function isLegacySystemsBoxesQuery(v?: string | null): boolean {
  const k = cleanToken(v)
  return k === 'boxes' || k === 'sandboxes' || k === 'box-builder' || k === 'templates'
}

export function parseSystemsPageView(v?: string | null): SystemsPageView {
  const k = cleanToken(v)
  if (k === 'proxmox' || k === 'racks' || k === 'storage' || k === 'hypervisor') return 'proxmox'
  if (k === 'capabilities' || k === 'capability' || k === 'registry' || k === 'ask-25' || k === 'ask25') return 'capabilities'
  return 'fleet'
}

export function parseSystemsSandboxesView(v?: string | null): SystemsSandboxesView {
  const k = cleanToken(v)
  if (k === 'active' || k === 'boxes' || k === 'live' || k === 'running') return 'active'
  return 'templates'
}

export function buildViewSearch(currentSearch: string, viewId: string, defaultViewId: string): string {
  const raw = currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch
  const params = new URLSearchParams(raw)
  if (!viewId || viewId === defaultViewId) {
    params.delete('view')
  } else {
    params.set('view', viewId)
  }
  const serialized = params.toString()
  return serialized ? `?${serialized}` : ''
}

export type SectionNavIcon =
  | 'cpu'
  | 'terminal'
  | 'store'
  | 'shield'
  | 'server'
  | 'monitor'
  | 'plug'
  | 'layers'
  | 'fingerprint'
  | 'user'

export interface ContextualSectionLink {
  id: string
  href: string
  label: string
  icon: SectionNavIcon
}

const AI_CONNECT_SECTION_LINKS: readonly ContextualSectionLink[] = [
  { id: 'models', href: '/connect', label: 'Models & Providers', icon: 'cpu' },
  { id: 'harnesses', href: '/connect/harnesses', label: 'Agent Harnesses', icon: 'terminal' },
  { id: 'marketplace', href: '/connect/extensions', label: 'Skills & MCP', icon: 'store' },
  { id: 'policies', href: '/connect/guardrails', label: 'Guardrails & Vault', icon: 'shield' },
]

const INFRA_SECTION_LINKS: readonly ContextualSectionLink[] = [
  { id: 'systems', href: '/systems', label: 'Fleet & Hosts', icon: 'server' },
  { id: 'sandboxes', href: '/systems/sandboxes', label: 'Sandboxes & Boxes', icon: 'monitor' },
  { id: 'connectors', href: '/connect/systems', label: 'Service Integrations', icon: 'plug' },
]

const ADMIN_SECTION_LINKS: readonly ContextualSectionLink[] = [
  { id: 'identity', href: '/connect/identity', label: 'Identity & SSO', icon: 'fingerprint' },
  { id: 'architecture', href: '/harness', label: 'System Architecture', icon: 'layers' },
  { id: 'profile', href: '/profile', label: 'Preferences', icon: 'user' },
]

export function sectionLinksForConnectTab(tab: ConnectTab): {
  ariaLabel: string
  links: readonly ContextualSectionLink[]
} {
  if (tab === 'connectors') {
    return { ariaLabel: 'Infrastructure sections', links: INFRA_SECTION_LINKS }
  }
  if (tab === 'identity') {
    return { ariaLabel: 'Admin sections', links: ADMIN_SECTION_LINKS }
  }
  return { ariaLabel: 'AI and harnesses sections', links: AI_CONNECT_SECTION_LINKS }
}
