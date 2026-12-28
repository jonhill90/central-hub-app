// The authorization code flow with PKCE, against Keycloak or any OpenID provider (spec 0007). Spec 0079: the provider's
// endpoints come from its discovery document (<issuer>/.well-known/openid-configuration, read back-channel through
// HUB_OIDC_INTERNAL_URL when set, and only if it names the same issuer), so Keycloak, Dex, Pocket ID and Entra ID all sign
// in with the same code; a provider whose document cannot be read gets Keycloak's paths, as before. The scope adds profile
// and groups when the provider lists them; a mounted group map turns group ids (Entra's object ids) into the names the
// app admits; Keycloak's full group paths lose their leading '/'.
import { IdClaims, Jwk, deriveKey, pkce, randomToken, seal, unseal, verifyIdToken } from './crypto'
import type { AuthConfig } from './config'
import { LOGIN_COOKIE, Session, safeNext } from './guard'

type Oidc = Extract<AuthConfig, { mode: 'oidc' }>
export const SESSION_SECONDS = 8 * 3600
export const LOGIN_SECONDS = 600

/** Where the provider takes a sign-in, a code, and keeps its keys; and what it says it can add to the ID token. */
export interface Endpoints { authorization: string; token: string; jwks: string; endSession: string | null; scopes: string[] }

/** Keycloak's paths under the issuer (spec 0007's only provider), for a provider that publishes no discovery document. */
export function keycloakEndpoints(cfg: Pick<Oidc, 'issuer' | 'internal'>): Endpoints {
  return { authorization: `${cfg.issuer}/protocol/openid-connect/auth`, token: `${cfg.internal}/protocol/openid-connect/token`, jwks: `${cfg.internal}/protocol/openid-connect/certs`, endSession: `${cfg.issuer}/protocol/openid-connect/logout`, scopes: [] }
}

const DISCOVERY_SECONDS = 600
const discovered = new Map<string, { at: number; ep: Endpoints }>()
/** Forget every discovery document read (tests swap providers). */
export function forgetDiscovery() { discovered.clear() }

/** The provider's endpoints from its discovery document; Keycloak's paths when it cannot be read, names another issuer, or
 *  names an endpoint that is not https on the issuer's own origin (so a bad document can send neither the browser, the
 *  code nor the client secret to another host). A redirect on the document itself is an error, not followed.
 *  The back-channel ones (token, keys) go through HUB_OIDC_INTERNAL_URL when it is set; the browser keeps the issuer's. */
export async function discover(cfg: Pick<Oidc, 'issuer' | 'internal'>, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<Endpoints> {
  const key = `${cfg.issuer} ${cfg.internal}`
  const hit = discovered.get(key)
  if (hit && now - hit.at < DISCOVERY_SECONDS * 1000) return hit.ep
  try {
    const res = await fetchFn(`${cfg.internal}/.well-known/openid-configuration`, { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) })
    if (!res.ok) return keycloakEndpoints(cfg)
    const d = (await res.json()) as Record<string, unknown>
    const origin = new URL(cfg.issuer).origin
    const url = (v: unknown) => {
      if (typeof v !== 'string') return null
      const u = URL.canParse(v) ? new URL(v) : null
      return u && u.protocol === 'https:' && u.origin === origin && !u.username && !u.password ? v : null
    }
    const back = (u: string) => (cfg.internal !== cfg.issuer && u.startsWith(`${cfg.issuer}/`) ? cfg.internal + u.slice(cfg.issuer.length) : u)
    const authorization = url(d.authorization_endpoint), token = url(d.token_endpoint), jwks = url(d.jwks_uri)
    const endSession = url(d.end_session_endpoint) // optional, but when named it must pass like the others
    if (String(d.issuer ?? '').replace(/\/$/, '') !== cfg.issuer || !authorization || !token || !jwks) return keycloakEndpoints(cfg)
    if (d.end_session_endpoint !== undefined && !endSession) return keycloakEndpoints(cfg)
    const ep: Endpoints = {
      authorization, token: back(token), jwks: back(jwks), endSession,
      scopes: Array.isArray(d.scopes_supported) ? d.scopes_supported.filter((x): x is string => typeof x === 'string') : [],
    }
    discovered.set(key, { at: now, ep })
    return ep
  } catch {
    return keycloakEndpoints(cfg)
  }
}

/** openid, and profile and groups when the provider lists them (Dex and Pocket ID send groups only when asked). */
export const scopeFor = (ep: Endpoints) => ['openid', ...['profile', 'groups'].filter((s) => ep.scopes.includes(s))].join(' ')

/** The groups claim as the app compares it: Keycloak's '/name' as name, a mapped id (Entra) as its name. */
export function groupsOf(claim: unknown, map: Readonly<Record<string, string>> = {}): string[] {
  return Array.isArray(claim) ? claim.filter((g): g is string => typeof g === 'string').map((g) => (Object.hasOwn(map, g) ? map[g] : g.replace(/^\/+/, ''))) : []
}

export interface Login { state: string; nonce: string; verifier: string; next: string; origin: string; exp: number }

export function startLogin(cfg: Oidc, origin: string, next: string, now = Date.now(), ep: Endpoints = keycloakEndpoints(cfg)): { url: string; cookie: string } {
  const { verifier, challenge } = pkce()
  const login: Login = { state: randomToken(), nonce: randomToken(), verifier, next: safeNext(next), origin, exp: Math.floor(now / 1000) + LOGIN_SECONDS }
  const q = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: `${origin}/auth/callback`, scope: scopeFor(ep),
    state: login.state, nonce: login.nonce, code_challenge: challenge, code_challenge_method: 'S256',
  })
  return { url: `${ep.authorization}${ep.authorization.includes('?') ? '&' : '?'}${q}`, cookie: seal(login, deriveKey(cfg, 'login')) }
}

export type CallbackResult = { ok: true; session: string; next: string } | { ok: false; status: number; message: string }

export async function finishLogin(cfg: Oidc, query: URLSearchParams, loginCookie: string | undefined, fetchFn: typeof fetch = fetch, now = Date.now()): Promise<CallbackResult> {
  const login = unseal<Login>(loginCookie, deriveKey(cfg, 'login'), now)
  if (!login) return { ok: false, status: 400, message: 'the sign-in took too long or did not start here; try again' }
  if (query.get('error')) return { ok: false, status: 403, message: `the sign-in was refused: ${query.get('error')}` }
  const code = query.get('code')
  if (!code || query.get('state') !== login.state) return { ok: false, status: 400, message: 'the sign-in answer does not match the request' }
  try {
    const ep = await discover(cfg, fetchFn, now)
    const tokenRes = await fetchFn(ep.token, {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: `${login.origin}/auth/callback`, client_id: cfg.clientId, client_secret: cfg.secret, code_verifier: login.verifier }),
    })
    if (!tokenRes.ok) return { ok: false, status: 502, message: `the identity provider refused the code (${tokenRes.status})` }
    const idToken = ((await tokenRes.json()) as { id_token?: string }).id_token
    if (!idToken) return { ok: false, status: 502, message: 'the identity provider sent no ID token' }
    const jwksRes = await fetchFn(ep.jwks, { cache: 'no-store', signal: AbortSignal.timeout(10000) })
    if (!jwksRes.ok) return { ok: false, status: 502, message: `the identity provider's keys are not available (${jwksRes.status})` }
    const claims: IdClaims = verifyIdToken(idToken, ((await jwksRes.json()) as { keys: Jwk[] }).keys, { issuer: cfg.issuer, audience: cfg.clientId, nonce: login.nonce, now })
    const groups = groupsOf(claims.groups, cfg.groupMap)
    if (cfg.groups.length > 0 && !groups.some((g) => cfg.groups.includes(g))) return { ok: false, status: 403, message: 'this account is not in a group that may open the app' }
    const session: Session = { sub: claims.sub, name: claims.preferred_username || claims.name || claims.email || claims.sub, ...(claims.preferred_username ? { username: claims.preferred_username } : {}), groups, exp: Math.floor(now / 1000) + SESSION_SECONDS }
    return { ok: true, session: seal(session, deriveKey(cfg, 'session')), next: login.next }
  } catch (e) {
    return { ok: false, status: 502, message: `the sign-in could not be checked: ${(e as Error).message}` }
  }
}

export { LOGIN_COOKIE }
