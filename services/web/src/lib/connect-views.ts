import type { ConnectTab } from './workbench-catalog'

export type ConnectModelsView = 'models' | 'harnesses' | 'runtime'
export type ConnectSystemsView = 'connectors' | 'approvals' | 'vault'
export type ConnectIdentityView = 'sso' | 'groups' | 'clients'
export type ConnectExtensionsView = 'skills' | 'mcp'
export type AnyConnectView =
  | ConnectModelsView
  | ConnectSystemsView
  | ConnectIdentityView
  | ConnectExtensionsView

export interface ConnectViewDef<T extends string> {
  id: T
  label: string
}

export const CONNECT_MODELS_VIEWS: readonly ConnectViewDef<ConnectModelsView>[] = [
  { id: 'models', label: 'Models & Providers' },
  { id: 'harnesses', label: 'Harnesses' },
  { id: 'runtime', label: 'Runtime & Egress' },
]

export const CONNECT_SYSTEMS_VIEWS: readonly ConnectViewDef<ConnectSystemsView>[] = [
  { id: 'connectors', label: 'Infra Connectors' },
  { id: 'approvals', label: 'Approvals & Queue' },
  { id: 'vault', label: 'Vault & Secrets' },
]

export const CONNECT_IDENTITY_VIEWS: readonly ConnectViewDef<ConnectIdentityView>[] = [
  { id: 'sso', label: 'SSO & Realm' },
  { id: 'groups', label: 'Access & Groups' },
  { id: 'clients', label: 'Clients' },
]

export const CONNECT_EXTENSIONS_VIEWS: readonly ConnectViewDef<ConnectExtensionsView>[] = [
  { id: 'skills', label: 'Skills & Sources' },
  { id: 'mcp', label: 'MCP & Plugins' },
]

function cleanToken(v?: string | null): string {
  return (v ?? '').trim().toLowerCase()
}

export function parseConnectModelsView(v?: string | null): ConnectModelsView {
  const k = cleanToken(v)
  if (k === 'harnesses' || k === 'harness' || k === 'acpx' || k === 'workers') return 'harnesses'
  if (k === 'runtime' || k === 'egress' || k === 'runtime-egress' || k === 'gateways') return 'runtime'
  return 'models'
}

export function parseConnectSystemsView(v?: string | null): ConnectSystemsView {
  const k = cleanToken(v)
  if (k === 'approvals' || k === 'queue' || k === 'approval-queue') return 'approvals'
  if (k === 'vault' || k === 'secrets' || k === 'vault-secrets') return 'vault'
  return 'connectors'
}

export function parseConnectIdentityView(v?: string | null): ConnectIdentityView {
  const k = cleanToken(v)
  if (k === 'groups' || k === 'access' || k === 'rbac' || k === 'access-groups') return 'groups'
  if (k === 'clients' || k === 'oidc' || k === 'providers' || k === 'replaceability') return 'clients'
  return 'sso'
}

export function parseConnectExtensionsView(v?: string | null): ConnectExtensionsView {
  const k = cleanToken(v)
  if (k === 'mcp' || k === 'plugins' || k === 'mcp-plugins') return 'mcp'
  return 'skills'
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
  | 'store'
  | 'shield'
  | 'server'
  | 'plug'
  | 'activity'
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
  { id: 'models', href: '/connect', label: 'AI Models & Harnesses', icon: 'cpu' },
  { id: 'marketplace', href: '/connect/extensions', label: 'Marketplaces, Plugins & Skills', icon: 'store' },
  { id: 'policies', href: '/connect/guardrails', label: 'Guardrails & Vault', icon: 'shield' },
]

const INFRA_SECTION_LINKS: readonly ContextualSectionLink[] = [
  { id: 'systems', href: '/systems', label: 'Systems', icon: 'server' },
  { id: 'connectors', href: '/connect/systems', label: 'Platform Connectors', icon: 'plug' },
  { id: 'runs', href: '/runs', label: 'Runs', icon: 'activity' },
  { id: 'harness', href: '/harness', label: 'Harness', icon: 'layers' },
]

const ADMIN_SECTION_LINKS: readonly ContextualSectionLink[] = [
  { id: 'identity', href: '/connect/identity', label: 'Identity & SSO', icon: 'fingerprint' },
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
  return { ariaLabel: 'Connect sections', links: AI_CONNECT_SECTION_LINKS }
}
