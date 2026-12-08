// Spec 0077: /connect/identity's Identity & Auth Replaceability Matrix, the pure half. The app signs in through one
// OpenID Connect issuer, and everything it needs of that issuer is a small contract: the issuer, a confidential client
// and its secret, the public URLs it may return to, and a groups claim that names lab-admins or lab-viewers. Any FOSS
// issuer that meets the contract replaces another by changing the three files the platform mounts (auth/config.ts reads
// them), with no app code changed. The options are compared against the platform's FOSS-only rule (STD-0006); an
// open-core or paid edition is flagged, never offered. The active provider is read live from the same settings sign-in
// uses (identity.ts), never the client secret.
import type { IdentityView } from './identity'

export type IdpOptionId = 'keycloak' | 'entra' | 'generic' | 'authentik-enterprise'
export type Std0006 = 'allowed' | 'brokered' | 'flagged'
export interface IdpOption {
  id: IdpOptionId; name: string; role: string; licence: string; std0006: Std0006; std0006Text: string; brand: string
  /** What it brings, in a few words each. */
  brings: string[]
  /** What switching to it takes. */
  swap: string
}

export const IDP_OPTIONS: readonly IdpOption[] = [
  { id: 'keycloak', name: 'Keycloak', role: 'Active primary', licence: 'Apache-2.0', std0006: 'allowed', std0006Text: 'FOSS · allowed', brand: 'keycloak',
    brings: ['Self-hosted OpenID Connect', 'TOTP second factor', 'Brokers external IdPs (GitHub, Entra ID)', 'Groups mapper → groups claim'],
    swap: 'In use: the issuer is its realm.' },
  { id: 'entra', name: 'Microsoft Entra ID', role: 'Optional brokered IdP via Keycloak', licence: 'Proprietary service', std0006: 'brokered', std0006Text: 'Opt-in upstream only · never the app\'s issuer', brand: 'entra',
    brings: ['Enterprise single sign-on', 'Added as an identity provider in Keycloak', 'Keycloak maps its groups to lab-admins / lab-viewers', 'Removable without touching the app'],
    swap: 'No file changes: Keycloak brokers it, and the app\'s issuer stays Keycloak.' },
  { id: 'generic', name: 'Generic OIDC · exit path', role: 'Dex · Zitadel · Pocket ID', licence: 'Apache-2.0 · AGPL-3.0 · BSD-2-Clause', std0006: 'allowed', std0006Text: 'FOSS · allowed', brand: 'oidc',
    brings: ['Any issuer with /.well-known/openid-configuration', 'Authorization code flow + PKCE', 'A groups claim', 'Zero app code change'],
    swap: 'Change the three mounted files below and restart the app.' },
  { id: 'authentik-enterprise', name: 'authentik Enterprise', role: 'Open-core paid edition', licence: 'Proprietary enterprise licence', std0006: 'flagged', std0006Text: 'Flagged · paid edition breaks STD-0006', brand: 'authentik',
    brings: ['Enterprise-only features behind a licence', 'Vendor lock-in on those features'],
    swap: 'Not offered: a paid or open-core edition is outside the FOSS-only rule.' },
]

/** The three files the platform mounts under HUB_OIDC_DIR (auth/config.ts), and what each holds. Swapping these is the
 *  whole move to another issuer. The client secret is a file, never an environment value. */
export const OIDC_SWAP_FILES = [
  { file: 'issuer', holds: 'The new issuer\'s https URL (the realm or application address).', env: 'HUB_OIDC_ISSUER' },
  { file: 'client-secret', holds: 'The confidential client\'s secret from the new issuer, as a mounted Secret.', env: 'HUB_OIDC_CLIENT_SECRET_FILE' },
  { file: 'public-urls', holds: 'This app\'s https origins, which must match the redirect URIs registered at the new issuer.', env: 'HUB_PUBLIC_URLS' },
] as const
/** Spec 0079: two more files auth/config.ts reads when they are there, for an issuer that needs them: the client id it
 *  assigned (Entra ID's app registration id; else central-hub-app) and a group map from the group ids it sends to the
 *  names the app admits. Neither is needed by Keycloak, Dex or Pocket ID. */
export const OIDC_OPTIONAL_FILES = [
  { file: 'client-id', holds: 'The client id the issuer assigned, when it is not central-hub-app.', env: 'HUB_OIDC_CLIENT_ID' },
  { file: 'group-map', holds: 'One <group id>=<name> per line: the issuer\'s group ids mapped to lab-admins and lab-viewers.', env: 'HUB_OIDC_GROUP_MAP' },
] as const

export interface OidcContractRow { label: string; value: string; live: boolean }
/** The contract as this app is set now: each value read live, or what it must be when sign-in is off or broken. */
export function oidcContract(id: IdentityView): OidcContractRow[] {
  const on = id.mode === 'oidc'
  const admins = id.adminGroups.length ? id.adminGroups.join(', ') : 'none set'
  const allowed = id.allowedGroups.length ? id.allowedGroups.join(', ') : 'any signed-in user'
  return [
    { label: 'issuer', value: on && id.issuer ? id.issuer : 'set by the platform (mounted file)', live: on },
    { label: 'client', value: on && id.clientId ? `${id.clientId} · confidential` : 'central-hub-app · confidential', live: on },
    { label: 'client-secret', value: 'mounted file · never shown', live: false },
    { label: 'groups claim → admin', value: on ? admins : 'lab-admins', live: on },
    { label: 'groups claim → viewer', value: on ? allowed : 'lab-viewers', live: on },
  ]
}

/** The option sign-in is using now, by the issuer's provider; null with sign-in off or broken. */
export function activeOption(id: IdentityView): IdpOptionId | null {
  if (id.mode !== 'oidc') return null
  if (id.provider === 'keycloak') return 'keycloak'
  if (id.provider === 'entra') return 'entra'
  // authentik's free edition is an ordinary OIDC issuer; only its paid edition is flagged, and that is not told by an address.
  return 'generic'
}

/** The active provider's one-line label: from the live settings, never guessed. */
export function activeLabel(id: IdentityView): string {
  if (id.mode === 'off') return 'Sign-in off (local mode): HUB_AUTH is not oidc'
  if (id.mode === 'broken') return 'Sign-in on but misconfigured: refusing every request'
  const o = IDP_OPTIONS.find((x) => x.id === activeOption(id))
  return `${id.provider === 'authentik' ? 'authentik' : o?.name ?? 'OpenID Connect'} via OpenID Connect (HUB_AUTH=oidc)`
}
