// Spec 0049: what /connect/identity shows of sign-in, read on the server from the same settings the sign-in itself uses
// (auth/config.ts) and the viewer's session, never the client secret. The app signs in through one OpenID Connect issuer
// at a time, set by the platform (HUB_OIDC_ISSUER or the mounted file); which identity provider that issuer is (Keycloak,
// authentik, Microsoft Entra ID or another) is read from its address, and the others are shown as what could be set
// instead, with what each needs. Pure: the page passes the settings in.
import type { AuthConfig } from './auth/config'

export type IdpId = 'keycloak' | 'authentik' | 'entra' | 'github' | 'oidc'
export interface IdentityView {
  mode: 'off' | 'oidc' | 'broken'
  /** Why sign-in is on but refusing every request (a missing or bad setting), never a value. */
  reason: string | null
  issuer: string | null; realm: string | null; clientId: string | null
  /** The identity provider the issuer belongs to, by its address; null with sign-in off. */
  provider: IdpId | null
  discoveryUrl: string | null; accountUrl: string | null
  allowedGroups: string[]; adminGroups: string[]
  viewer: { signedIn: boolean; name: string | null; groups: string[]; admin: boolean }
}

/** The identity provider an issuer belongs to: Keycloak's /realms/<realm>, authentik's /application/o/<app>, Entra's
 *  login.microsoftonline.com; anything else is a generic OpenID Connect issuer. */
export function issuerProvider(issuer: string): IdpId {
  let u: URL
  try { u = new URL(issuer) } catch { return 'oidc' }
  if (/^\/realms\/[^/]+\/?$/.test(u.pathname) || /^\/auth\/realms\/[^/]+\/?$/.test(u.pathname)) return 'keycloak'
  if (/^\/application\/o\/[^/]+\/?$/.test(u.pathname)) return 'authentik'
  if (u.hostname === 'login.microsoftonline.com' || u.hostname.endsWith('.ciamlogin.com')) return 'entra'
  return 'oidc'
}

/** A Keycloak issuer's realm, else null. */
export const realmOf = (issuer: string): string | null => {
  try { return /\/realms\/([^/]+)\/?$/.exec(new URL(issuer).pathname)?.[1] ?? null } catch { return null }
}

export function identityView(cfg: AuthConfig, viewer: { signedIn: boolean; name: string | null; groups: string[] }, adminGroups: string[], admin: boolean): IdentityView {
  const v = { signedIn: viewer.signedIn, name: viewer.name, groups: viewer.groups, admin }
  if (cfg.mode === 'off') return { mode: 'off', reason: null, issuer: null, realm: null, clientId: null, provider: null, discoveryUrl: null, accountUrl: null, allowedGroups: [], adminGroups, viewer: v }
  if (cfg.mode === 'broken') return { mode: 'broken', reason: cfg.reason, issuer: null, realm: null, clientId: null, provider: null, discoveryUrl: null, accountUrl: null, allowedGroups: [], adminGroups, viewer: v }
  const provider = issuerProvider(cfg.issuer)
  return {
    mode: 'oidc', reason: null, issuer: cfg.issuer, realm: provider === 'keycloak' ? realmOf(cfg.issuer) : null, clientId: cfg.clientId, provider,
    discoveryUrl: `${cfg.issuer}/.well-known/openid-configuration`, accountUrl: provider === 'keycloak' ? `${cfg.issuer}/account` : null,
    allowedGroups: cfg.groups, adminGroups, viewer: v,
  }
}

/** The identity providers /connect/identity offers, each with what pointing sign-in at it takes. */
export const IDENTITY_PROVIDERS: { id: IdpId; name: string; protocol: string; issuer: string; steps: string[] }[] = [
  { id: 'keycloak', name: 'Keycloak', protocol: 'OpenID Connect', issuer: 'https://sso.example.com/realms/<realm>', steps: [
    'A confidential client central-hub-app with the standard flow on and the app\'s /auth/callback as its redirect URI.',
    'A groups mapper on the client so the ID token carries groups (a full path\'s leading / is dropped); lab-admins for the admins.',
  ] },
  { id: 'authentik', name: 'authentik', protocol: 'OpenID Connect', issuer: 'https://auth.example.com/application/o/<app>/', steps: [
    'An OAuth2/OpenID provider and application, confidential, redirect URI the app\'s /auth/callback.',
    'Groups in the ID token: the app asks for the groups scope when the discovery document lists it, else a scope mapping on openid.',
  ] },
  { id: 'entra', name: 'Microsoft Entra ID', protocol: 'OpenID Connect', issuer: 'https://login.microsoftonline.com/<tenant-id>/v2.0', steps: [
    'An app registration with a web redirect URI to the app\'s /auth/callback and a client secret.',
    'Group claims on in the token configuration; Entra sends group object ids, so a mounted group-map file maps them to lab-admins and lab-viewers.',
    'Its client id is the app registration\'s id: mount it as client-id beside the three files.',
  ] },
  { id: 'github', name: 'GitHub OAuth', protocol: 'OAuth 2.0 (not OpenID Connect)', issuer: 'through a broker', steps: [
    'GitHub issues no ID token, so the app cannot use it directly: add GitHub as an identity provider in Keycloak or authentik and sign in through that.',
    'Map GitHub organisation or team membership to a group there.',
  ] },
  { id: 'oidc', name: 'Generic OIDC', protocol: 'OpenID Connect', issuer: 'https://idp.example.com', steps: [
    'Any issuer that serves /.well-known/openid-configuration, the authorization code flow and a groups claim.',
  ] },
]

/** The settings every provider above is wired through; the platform sets them (docs/runbooks), never this page. */
export const SIGN_IN_SETTINGS = ['HUB_AUTH=oidc', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_ID', 'client secret (a mounted file)', 'HUB_PUBLIC_URLS', 'HUB_OIDC_ALLOWED_GROUPS', 'LOOP_ENGINE_ADMIN_GROUPS'] as const
