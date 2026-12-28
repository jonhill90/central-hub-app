// Spec 0079 (W10-AUTH-SWAP): the same app code signs in, checks ID tokens, maps groups to roles, keeps admin routes from
// viewers and signs out against three identity providers, Keycloak, a generic FOSS issuer (Dex / Pocket ID) and Microsoft
// Entra ID, with only mounted files changed and the environment identical. Keycloak and Dex differ by the three files the
// platform mounts under HUB_OIDC_DIR (issuer, client-secret, public-urls; auth/config.ts); Entra also mounts client-id
// (its app registration's GUID) and group-map (its group object ids to lab-admins / lab-viewers). Each provider is an
// in-process mock with its own discovery document and its own, distinct endpoint paths, behind a stubbed global fetch
// that refuses any address it does not own, so no socket is opened. The real /auth/login, /auth/callback and /auth/logout
// route handlers, the proxy, the viewer and an admin-only route (POST /api/v1/runs) are driven end to end, and the app is
// shown to use exactly the endpoints and scopes each provider publishes. A token or session from one provider is refused
// while the app is set for another (even one given the same client secret), which shows the swap is real; a discovery
// document that names another issuer, or an endpoint off the issuer's https origin, is not trusted (Keycloak's paths, as
// before discovery); a group-map with a reserved or malformed entry breaks sign-in rather than being half read.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash, createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { GET as loginRoute } from '@/app/auth/login/route'
import { GET as callbackRoute } from '@/app/auth/callback/route'
import { GET as logoutRoute } from '@/app/auth/logout/route'
import { POST as startRoute } from '@/app/api/v1/runs/route'
import { GET as graphsRoute } from '@/app/api/v1/runs/graphs/route'
import { proxy } from '@/proxy'
import { b64u, deriveKey, seal } from '@/lib/auth/crypto'
import { loadConfig, parseGroupMap } from '@/lib/auth/config'
import { discover, forgetDiscovery, groupsOf } from '@/lib/auth/flow'
import { LOGIN_COOKIE, SESSION_COOKIE } from '@/lib/auth/guard'
import { viewerFrom } from '@/lib/viewer'
import { canControl, isAdmin, sessionFrom } from '@/lib/loop-control'
import { identityView, issuerProvider } from '@/lib/identity'

// --- three identity providers ------------------------------------------------------------------------------------------

interface User { admin: boolean }
interface Discovery {
  issuer: string; authorization_endpoint: string; token_endpoint: string; jwks_uri: string
  end_session_endpoint?: string; scopes_supported: string[]
}
interface Idp {
  id: 'keycloak' | 'generic' | 'entra'
  issuer: string; clientId: string; secret: string; site: string
  /** Files mounted beyond issuer, client-secret and public-urls (Entra's client-id and group-map). */
  extraFiles: Record<string, string>
  /** What the provider publishes at <issuer>/.well-known/openid-configuration. */
  discovery: Discovery
  /** The scope the app should ask for, from scopes_supported. */
  scope: string
  /** The display name the app should take from this provider's claims. */
  name: (u: User) => string
  /** The provider's own claim shape for a user, beyond iss, aud, exp, nonce. */
  claims: (u: User) => Record<string, unknown>
  key: KeyObject; jwk: object; kid: string
}

function keys(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  return { key: privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }, kid }
}

// Made-up GUIDs: Entra's tenant, the app registration's client id, and the two groups' object ids.
const TENANT = '7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f'
const ENTRA_CLIENT = '0f9e8d7c-6b5a-4f3e-9d2c-1b0a9f8e7d6c'
const ENTRA_ADMINS = '3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d'
const ENTRA_VIEWERS = '9e8d7c6b-5a4f-4e3d-a2c1-b0a9f8e7d6c5'
const ENTRA_OTHER = 'c0ffee00-1234-4567-89ab-cdef01234567'
const ENTRA_HOST = 'https://login.microsoftonline.com'

const KC = 'https://sso.example.com/realms/lab'
const KEYCLOAK: Idp = {
  id: 'keycloak', issuer: KC, clientId: 'central-hub-app', secret: 'kc-client-secret-0001', site: 'https://hub-kc.example.com', extraFiles: {},
  discovery: {
    issuer: KC, authorization_endpoint: `${KC}/protocol/openid-connect/auth`, token_endpoint: `${KC}/protocol/openid-connect/token`,
    jwks_uri: `${KC}/protocol/openid-connect/certs`, end_session_endpoint: `${KC}/protocol/openid-connect/logout`,
    scopes_supported: ['openid', 'profile', 'email', 'roles', 'web-origins', 'offline_access'],
  },
  scope: 'openid profile',
  name: (u) => (u.admin ? 'kc-admin' : 'kc-viewer'),
  // Keycloak with a groups mapper, full group path off: plain group names (full paths are covered below).
  claims: (u) => ({ sub: u.admin ? 'b1e7c9a0-0000-4000-8000-000000000001' : 'b1e7c9a0-0000-4000-8000-000000000002', typ: 'ID', azp: 'central-hub-app',
    preferred_username: u.admin ? 'kc-admin' : 'kc-viewer', groups: [u.admin ? 'lab-admins' : 'lab-viewers'] }),
  ...keys('kc-rs256'),
}
const DEX = 'https://idp.example.com'
const GENERIC: Idp = {
  id: 'generic', issuer: DEX, clientId: 'central-hub-app', secret: 'dex-client-secret-0002', site: 'https://hub-dex.example.com', extraFiles: {},
  // Dex: short paths, groups listed as a scope, no end_session_endpoint.
  discovery: {
    issuer: DEX, authorization_endpoint: `${DEX}/auth`, token_endpoint: `${DEX}/token`, jwks_uri: `${DEX}/keys`,
    scopes_supported: ['openid', 'email', 'groups', 'profile', 'offline_access'],
  },
  scope: 'openid profile groups',
  name: (u) => (u.admin ? 'Dex Admin' : 'Dex Viewer'),
  // An opaque base64 subject, name and email, no preferred_username, groups by name.
  claims: (u) => ({ sub: u.admin ? 'CgVhZG1pbhIFbG9jYWw' : 'CgZ2aWV3ZXISBWxvY2Fs', name: u.admin ? 'Dex Admin' : 'Dex Viewer',
    email: u.admin ? 'admin@example.com' : 'viewer@example.com', email_verified: true, groups: [u.admin ? 'lab-admins' : 'lab-viewers'] }),
  ...keys('dex-rs256'),
}
const ENTRA_ISS = `${ENTRA_HOST}/${TENANT}/v2.0`
const ENTRA: Idp = {
  id: 'entra', issuer: ENTRA_ISS, clientId: ENTRA_CLIENT, secret: 'entra-client-secret-0003', site: 'https://hub-entra.example.com',
  // The app registration's id, and the group object ids by the names the app admits.
  extraFiles: {
    'client-id': ENTRA_CLIENT,
    'group-map': `# Entra group object ids\n${ENTRA_ADMINS}=lab-admins\n${ENTRA_VIEWERS} = lab-viewers\n`,
  },
  // Entra v2.0: endpoints under the tenant, not under the issuer's /v2.0, keys under /discovery.
  discovery: {
    issuer: ENTRA_ISS, authorization_endpoint: `${ENTRA_HOST}/${TENANT}/oauth2/v2.0/authorize`, token_endpoint: `${ENTRA_HOST}/${TENANT}/oauth2/v2.0/token`,
    jwks_uri: `${ENTRA_HOST}/${TENANT}/discovery/v2.0/keys`, end_session_endpoint: `${ENTRA_HOST}/${TENANT}/oauth2/v2.0/logout`,
    scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
  },
  scope: 'openid profile',
  name: (u) => (u.admin ? 'admin@contoso.example.com' : 'viewer@contoso.example.com'),
  // tid, oid, ver, and the groups claim as object ids (group claims on in the token configuration).
  claims: (u) => ({
    sub: u.admin ? 'AAAAAAAAAAAAAAAAAAAAAIkzqFVrSaSaFHy782bbtaQ' : 'AAAAAAAAAAAAAAAAAAAAAJx1d2Vtf3B4cXJzdHV2d3g',
    tid: TENANT, oid: u.admin ? '11111111-2222-4333-8444-555555555555' : '66666666-7777-4888-9999-aaaaaaaaaaaa', ver: '2.0',
    name: u.admin ? 'Entra Admin' : 'Entra Viewer', preferred_username: u.admin ? 'admin@contoso.example.com' : 'viewer@contoso.example.com',
    groups: [u.admin ? ENTRA_ADMINS : ENTRA_VIEWERS],
  }),
  ...keys('entra-rs256'),
}
const IDPS = [KEYCLOAK, GENERIC, ENTRA]
const ADMIN: User = { admin: true }
const VIEWER: User = { admin: false }

const ATTACKER = keys('kc-rs256') // a key no provider publishes: a forged signature
const EVIL = 'https://evil.example.com' // a host no provider owns: the stubbed fetch refuses it

function mintJwt(claims: object, signer: KeyObject, kid: string): string {
  const h = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })), p = b64u(JSON.stringify(claims))
  return `${h}.${p}.${b64u(createSign('RSA-SHA256').update(`${h}.${p}`).sign(signer))}`
}
const nowS = () => Math.floor(Date.now() / 1000)
/** A good ID token from this provider for this user and nonce. */
const idToken = (idp: Idp, u: User, nonce: string, over: Record<string, unknown> = {}) =>
  mintJwt({ iss: idp.issuer, aud: idp.clientId, iat: nowS(), exp: nowS() + 300, nonce, ...idp.claims(u), ...over }, idp.key, idp.kid)

// --- the deployment inputs -----------------------------------------------------------------------------------------------

// One mount path for all three: only the files change between providers.
const MOUNT = mkdtempSync(path.join(tmpdir(), 'hub-0079-oidc-'))
afterAll(() => rmSync(MOUNT, { recursive: true, force: true }))
const LOOP = 'http://127.0.0.1:9' // loop-engine on loopback (no token needed); answered by the fetch stub, never dialled
/** The environment, identical for every provider. */
const ENV = { HUB_AUTH: 'oidc', HUB_OIDC_DIR: MOUNT, HUB_OIDC_ALLOWED_GROUPS: 'lab-admins,lab-viewers', LOOP_ENGINE_ADMIN_GROUPS: 'lab-admins', LOOP_ENGINE_API_URL: LOOP }
const KEYS = ['HUB_AUTH', 'HUB_OIDC_DIR', 'HUB_OIDC_ISSUER', 'HUB_OIDC_CLIENT_SECRET_FILE', 'HUB_PUBLIC_URLS', 'HUB_OIDC_CLIENT_ID', 'HUB_OIDC_GROUP_MAP',
  'HUB_OIDC_INTERNAL_URL', 'HUB_OIDC_ALLOWED_GROUPS', 'LOOP_ENGINE_API_URL', 'LOOP_ENGINE_API_TOKEN_FILE', 'LOOP_ENGINE_ADMIN_GROUPS']
const OPTIONAL_FILES = ['client-id', 'group-map']

/** Point the app at a provider: write its mounted files; the environment is the same for all. */
function useIdp(idp: Idp) {
  writeFileSync(path.join(MOUNT, 'issuer'), idp.issuer + '\n')
  writeFileSync(path.join(MOUNT, 'client-secret'), idp.secret + '\n')
  writeFileSync(path.join(MOUNT, 'public-urls'), idp.site + '\n')
  for (const f of OPTIONAL_FILES) rmSync(path.join(MOUNT, f), { force: true })
  for (const [f, v] of Object.entries(idp.extraFiles)) writeFileSync(path.join(MOUNT, f), v)
  for (const k of KEYS) delete process.env[k]
  Object.assign(process.env, ENV)
}

// --- the network: one stub for every provider and loop-engine ----------------------------------------------------------

interface Grant { idp: Idp; user: User; nonce: string; challenge: string; redirect: string; token?: string }
const grants = new Map<string, Grant>()
let calls: string[] = []
let loopCalls: string[] = []
let codeSeq = 0
/** A test's replacement for a provider's discovery answer: another document, or a status. */
const discoveryOverride = new Map<string, { doc?: object; status?: number }>()
/** In-cluster base URL → the issuer it stands for (HUB_OIDC_INTERNAL_URL). */
const INTERNAL_KC = 'http://sso.internal:8080/realms/lab'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const raw = String(input instanceof Request ? input.url : input)
  calls.push(raw)
  if (raw.startsWith(LOOP + '/')) {
    loopCalls.push(`${init?.method ?? 'GET'} ${raw.slice(LOOP.length)}`)
    if (raw.endsWith('/graphs')) return json({ graphs_dir_configured: true, graphs: [], live_enabled: false })
    return json({ run_id: 'r-1', graph_id: 'g', status: 'RUNNING' }, 202)
  }
  const u = raw.startsWith(INTERNAL_KC + '/') ? KC + raw.slice(INTERNAL_KC.length) : raw
  for (const idp of IDPS) {
    const d = idp.discovery
    if (u === `${idp.issuer}/.well-known/openid-configuration`) {
      const o = discoveryOverride.get(idp.issuer)
      if (o?.status) return json({ error: 'unavailable' }, o.status)
      return json(o?.doc ?? { ...d, response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'] })
    }
    if (u === d.token_endpoint) {
      const body = new URLSearchParams(String(init?.body ?? ''))
      const g = grants.get(body.get('code') ?? '')
      if (body.get('grant_type') !== 'authorization_code' || !g || g.idp !== idp) return json({ error: 'invalid_grant' }, 400)
      if (body.get('client_id') !== idp.clientId || body.get('client_secret') !== idp.secret) return json({ error: 'invalid_client' }, 401)
      if (body.get('redirect_uri') !== g.redirect) return json({ error: 'invalid_grant' }, 400)
      if (b64u(createHash('sha256').update(body.get('code_verifier') ?? '').digest()) !== g.challenge) return json({ error: 'invalid_grant', error_description: 'PKCE' }, 400)
      grants.delete(body.get('code')!) // a code is good once
      return json({ token_type: 'Bearer', access_token: 'at', id_token: g.token ?? idToken(idp, g.user, g.nonce) })
    }
    if (u === d.jwks_uri) return json({ keys: [idp.jwk] })
  }
  // Every provider's host is known: an unknown path there is a 404; anything else never leaves the process.
  if (IDPS.some((p) => u.startsWith(new URL(p.issuer).origin + '/'))) return json({ error: 'not_found' }, 404)
  throw new Error(`network refused in test: ${raw}`)
}

beforeEach(() => { calls = []; loopCalls = []; grants.clear(); discoveryOverride.clear(); forgetDiscovery(); vi.stubGlobal('fetch', vi.fn(fakeFetch)) })
const saved = { ...process.env }
afterEach(() => {
  vi.unstubAllGlobals()
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
})

// --- the browser ----------------------------------------------------------------------------------------------------------

const hostOf = (site: string) => new URL(site).host
const withCookie = (name: string, v?: string): Record<string, string> => (v ? { cookie: `${name}=${v}` } : {})
/** GET /auth/login on the app: the provider address it sends the browser to, and the login cookie. */
async function startSignIn(idp: Idp, next = '/runs') {
  const res = await loginRoute(new NextRequest(`${idp.site}/auth/login?next=${encodeURIComponent(next)}`, { headers: { host: hostOf(idp.site) } }))
  expect(res.status).toBe(307)
  const to = new URL(res.headers.get('location')!)
  return { to, q: to.searchParams, loginCookie: res.cookies.get(LOGIN_COOKIE)!.value }
}
/** The provider's authorize step: the user signs in there and comes back with a code (and, for a test, any token). */
function authorize(idp: Idp, q: URLSearchParams, user: User, token?: (nonce: string) => string) {
  const code = `code-${idp.id}-${++codeSeq}`
  grants.set(code, { idp, user, nonce: q.get('nonce')!, challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')!, token: token?.(q.get('nonce')!) })
  return code
}
/** GET /auth/callback on the app. */
const callback = (site: string, params: Record<string, string>, loginCookie?: string) =>
  callbackRoute(new NextRequest(`${site}/auth/callback?${new URLSearchParams(params)}`, { headers: { host: hostOf(site), ...withCookie(LOGIN_COOKIE, loginCookie) } }))

/** The whole sign-in for one user: the session cookie the app sets, and where it sends the browser. */
async function signIn(idp: Idp, user: User, token?: (nonce: string) => string) {
  const { q, loginCookie } = await startSignIn(idp)
  const res = await callback(idp.site, { code: authorize(idp, q, user, token), state: q.get('state')! }, loginCookie)
  return { res, session: res.cookies.get(SESSION_COOKIE)?.value, body: res.status === 307 ? null : await res.json() as { error: string } }
}

// The app's own pages: same origin, the action header, the session cookie.
const startRun = (idp: Idp, cookie?: string) => startRoute(new Request(`${idp.site}/api/v1/runs`, {
  method: 'POST', body: JSON.stringify({ graph: 'g.json' }),
  headers: { 'content-type': 'application/json', origin: idp.site, 'sec-fetch-site': 'same-origin', 'x-central-hub-action': '1', ...withCookie(SESSION_COOKIE, cookie) },
}))
const listGraphs = (idp: Idp, cookie?: string) => graphsRoute(new Request(`${idp.site}/api/v1/runs/graphs`, { headers: withCookie(SESSION_COOKIE, cookie) }))
const page = (idp: Idp, p: string, cookie?: string) => proxy(new NextRequest(`${idp.site}${p}`, { headers: { host: hostOf(idp.site), ...withCookie(SESSION_COOKIE, cookie) } }))

// --- the tests --------------------------------------------------------------------------------------------------------------

describe.each(IDPS.map((p) => [p.id, p] as const))('%s: the same code, only the mounted files changed', (_id, idp) => {
  beforeEach(() => useIdp(idp))

  it('reads the provider from the mounted files, with the same environment, and names it by its address', () => {
    expect(Object.fromEntries(KEYS.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]))).toEqual(ENV)
    const cfg = loadConfig()
    expect(cfg).toMatchObject({ mode: 'oidc', issuer: idp.issuer, internal: idp.issuer, clientId: idp.clientId, secret: idp.secret, origins: [idp.site], groups: ['lab-admins', 'lab-viewers'] })
    expect(cfg.mode === 'oidc' && cfg.groupMap).toEqual(idp.id === 'entra' ? { [ENTRA_ADMINS]: 'lab-admins', [ENTRA_VIEWERS]: 'lab-viewers' } : undefined)
    expect(issuerProvider(idp.issuer)).toBe(idp.id === 'generic' ? 'oidc' : idp.id)
    if (cfg.mode === 'oidc') expect(identityView(cfg, { signedIn: false, name: null, groups: [] }, [], false).discoveryUrl).toBe(`${idp.issuer}/.well-known/openid-configuration`)
  })

  it('sends the browser to the provider\'s own authorization endpoint with its scopes, PKCE S256, state and nonce', async () => {
    const { to, q } = await startSignIn(idp)
    expect(to.origin + to.pathname).toBe(idp.discovery.authorization_endpoint)
    expect(calls).toEqual([`${idp.issuer}/.well-known/openid-configuration`])
    expect(Object.fromEntries(q)).toMatchObject({ response_type: 'code', client_id: idp.clientId, redirect_uri: `${idp.site}/auth/callback`, scope: idp.scope, code_challenge_method: 'S256' })
    for (const k of ['state', 'nonce', 'code_challenge']) expect(q.get(k), k).toMatch(/^[A-Za-z0-9_-]{20,}$/)
  })

  it('signs an admin in: the code is swapped at its token endpoint, the token checked against its keys, a session set', async () => {
    const { res, session } = await signIn(idp, ADMIN)
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe(`${idp.site}/runs`)
    expect(session).toBeTruthy()
    // Discovery once (cached for the callback), then exactly the endpoints this provider published.
    expect(calls).toEqual([`${idp.issuer}/.well-known/openid-configuration`, idp.discovery.token_endpoint, idp.discovery.jwks_uri])
    const v = viewerFrom(session)
    expect(v).toMatchObject({ authMode: 'oidc', signedIn: true, name: idp.name(ADMIN), groups: ['lab-admins'] })
    expect(isAdmin(sessionFrom(session), process.env)).toBe(true)
  })

  it('maps the groups claim to roles: the admin starts a run, the viewer reads but is refused 403', async () => {
    const admin = (await signIn(idp, ADMIN)).session!
    const viewer = (await signIn(idp, VIEWER)).session!
    expect(isAdmin(sessionFrom(viewer), process.env)).toBe(false)
    expect(viewerFrom(viewer)).toMatchObject({ name: idp.name(VIEWER), groups: ['lab-viewers'] })

    // Pages: both pass the proxy with a session; without one the browser is sent to sign in on this site.
    for (const c of [admin, viewer]) expect(page(idp, '/runs', c).headers.get('x-middleware-next')).toBe('1')
    const out = page(idp, '/runs')
    expect(out.status).toBe(307)
    expect(out.headers.get('location')).toBe(`${idp.site}/auth/login?next=%2Fruns`)

    // A read any admitted group may make.
    expect((await listGraphs(idp, viewer)).status).toBe(200)
    expect((await listGraphs(idp)).status).toBe(401)

    // The admin-only action.
    loopCalls = []
    expect((await startRun(idp, admin)).status).toBe(202)
    expect(loopCalls).toEqual(['POST /runs'])
    loopCalls = []
    const v = await startRun(idp, viewer)
    expect(v.status).toBe(403)
    expect((await v.json()).reason).toBe('forbidden_admin_required')
    expect((await startRun(idp)).status).toBe(401)
    expect(loopCalls).toEqual([]) // a refused caller makes no call
    expect(canControl(admin)).toBe(true)
    expect(canControl(viewer)).toBe(false)
  })

  it('signs out at the provider\'s end_session_endpoint, or back home when it publishes none', async () => {
    const { session } = await signIn(idp, ADMIN)
    const res = await logoutRoute(new NextRequest(`${idp.site}/auth/logout`, { headers: { host: hostOf(idp.site), ...withCookie(SESSION_COOKIE, session) } }))
    expect(res.status).toBe(307)
    const to = res.headers.get('location')!
    if (idp.discovery.end_session_endpoint) {
      const u = new URL(to)
      expect(u.origin + u.pathname).toBe(idp.discovery.end_session_endpoint)
      expect(Object.fromEntries(u.searchParams)).toEqual({ client_id: idp.clientId, post_logout_redirect_uri: `${idp.site}/` })
    } else {
      expect(to).toBe(`${idp.site}/`)
    }
    expect(res.cookies.get(SESSION_COOKIE)?.value ?? '').toBe('') // the session cookie is cleared
  })

  it.each([
    ['wrong issuer', (n: string) => idToken(idp, ADMIN, n, { iss: 'https://evil.example.com/realms/lab' }), /wrong issuer/],
    ['wrong audience', (n: string) => idToken(idp, ADMIN, n, { aud: 'some-other-client' }), /wrong audience/],
    ['expired', (n: string) => idToken(idp, ADMIN, n, { iat: nowS() - 600, exp: nowS() - 60 }), /expired/],
    ['bad signature', (n: string) => mintJwt({ iss: idp.issuer, aud: idp.clientId, exp: nowS() + 300, nonce: n, ...idp.claims(ADMIN) }, ATTACKER.key, idp.kid), /bad signature/],
    ['nonce mismatch', () => idToken(idp, ADMIN, 'a-replayed-nonce'), /wrong nonce/],
  ])('refuses an ID token with a %s, and sets no session', async (_n, token, why) => {
    const { res, session, body } = await signIn(idp, ADMIN, token)
    expect(res.status).toBe(502)
    expect(body!.error).toMatch(why)
    expect(session).toBeUndefined()
    expect((await startRun(idp)).status).toBe(401)
  })

  it('refuses a state mismatch, a missing login cookie and a group the app does not admit', async () => {
    const s = await startSignIn(idp)
    const code = authorize(idp, s.q, ADMIN)
    expect((await callback(idp.site, { code, state: 'forged' }, s.loginCookie)).status).toBe(400)
    expect((await callback(idp.site, { code, state: s.q.get('state')! })).status).toBe(400)
    const other = await signIn(idp, ADMIN, (n) => idToken(idp, ADMIN, n, { groups: [idp.id === 'entra' ? ENTRA_OTHER : 'some-other-group'] }))
    expect(other.res.status).toBe(403)
    expect(other.body!.error).toMatch(/not in a group/)
    expect(other.session).toBeUndefined()
  })
})

describe('the swap is real: what one provider issued is refused while the app is set for another', () => {
  const pairs = IDPS.flatMap((a) => IDPS.filter((b) => b !== a).map((b) => [a.id, b.id, a, b] as const))

  it.each(pairs)('a %s ID token is refused when the app is set for %s', async (_a, _b, from, to) => {
    useIdp(to)
    // The app's provider (to) hands back a token minted by the other (from), with the right nonce: wrong keys and issuer.
    const { res, session, body } = await signIn(to, ADMIN, (n) => idToken(from, ADMIN, n))
    expect(res.status).toBe(502)
    expect(body!.error).toMatch(/no key for this token|bad signature|wrong issuer/)
    expect(session).toBeUndefined()
    // Even signed with the app's own key, the other provider's issuer and audience are refused.
    const iss = await signIn(to, ADMIN, (n) => mintJwt({ iss: from.issuer, aud: to.clientId, exp: nowS() + 300, nonce: n, ...from.claims(ADMIN) }, to.key, to.kid))
    expect(iss.body!.error).toMatch(/wrong issuer/)
    if (from.clientId !== to.clientId) {
      const aud = await signIn(to, ADMIN, (n) => mintJwt({ iss: to.issuer, aud: from.clientId, exp: nowS() + 300, nonce: n, ...from.claims(ADMIN) }, to.key, to.kid))
      expect(aud.body!.error).toMatch(/wrong audience/)
    }
    // Nothing was fetched from the other provider.
    expect(calls.some((c) => Object.values(from.discovery).includes(c))).toBe(false)
  })

  it.each(pairs)('a %s session cookie is refused when the app is set for %s (another client secret)', async (_a, _b, from, to) => {
    useIdp(from)
    const { session } = await signIn(from, ADMIN)
    expect(isAdmin(sessionFrom(session), process.env)).toBe(true)
    useIdp(to)
    expect(sessionFrom(session)).toBeNull()
    expect(viewerFrom(session).signedIn).toBe(false)
    expect((await startRun(to, session)).status).toBe(401)
    expect(page(to, '/runs', session).status).toBe(307)
  })
})

describe('Entra group object ids, through the mounted group-map', () => {
  beforeEach(() => useIdp(ENTRA))

  it('a mapped admin GUID reaches the admin route; a mapped viewer GUID is refused it', async () => {
    const admin = (await signIn(ENTRA, ADMIN)).session!
    const viewer = (await signIn(ENTRA, VIEWER)).session!
    expect(viewerFrom(admin).groups).toEqual(['lab-admins'])
    expect(viewerFrom(viewer).groups).toEqual(['lab-viewers'])
    expect((await startRun(ENTRA, admin)).status).toBe(202)
    expect((await startRun(ENTRA, viewer)).status).toBe(403)
  })

  it('an unmapped GUID is refused by the allow-list; next to a mapped one it is kept as the id', async () => {
    const lone = await signIn(ENTRA, ADMIN, (n) => idToken(ENTRA, ADMIN, n, { groups: [ENTRA_OTHER] }))
    expect(lone.res.status).toBe(403)
    const both = await signIn(ENTRA, ADMIN, (n) => idToken(ENTRA, ADMIN, n, { groups: [ENTRA_OTHER, ENTRA_VIEWERS] }))
    expect(viewerFrom(both.session).groups).toEqual([ENTRA_OTHER, 'lab-viewers'])
    expect(isAdmin(sessionFrom(both.session), process.env)).toBe(false)
  })

  it('without the group-map file the GUIDs stay ids and no Entra user is admitted', async () => {
    rmSync(path.join(MOUNT, 'group-map'))
    const r = await signIn(ENTRA, ADMIN)
    expect(r.res.status).toBe(403)
    expect(r.session).toBeUndefined()
  })
})

describe('Keycloak group paths', () => {
  it('a full group path /lab-admins is admitted by the allow-list and is an admin', async () => {
    useIdp(KEYCLOAK)
    const { res, session } = await signIn(KEYCLOAK, ADMIN, (n) => idToken(KEYCLOAK, ADMIN, n, { groups: ['/lab-admins'] }))
    expect(res.status).toBe(307)
    expect(viewerFrom(session).groups).toEqual(['lab-admins'])
    expect((await startRun(KEYCLOAK, session)).status).toBe(202)
  })
})

describe('discovery is trusted only for its own issuer', () => {
  it.each([
    ['names another issuer', { doc: { ...GENERIC.discovery, issuer: 'https://evil.example.com' } }],
    ['has an http endpoint', { doc: { ...GENERIC.discovery, token_endpoint: 'http://idp.example.com/token' } }],
    ['sends the browser off the issuer\'s origin', { doc: { ...GENERIC.discovery, authorization_endpoint: `${EVIL}/auth` } }],
    ['sends the code and client secret off the issuer\'s origin', { doc: { ...GENERIC.discovery, token_endpoint: `${EVIL}/token` } }],
    ['takes keys from off the issuer\'s origin', { doc: { ...GENERIC.discovery, jwks_uri: `${EVIL}/keys` } }],
    ['signs out off the issuer\'s origin', { doc: { ...GENERIC.discovery, end_session_endpoint: `${EVIL}/logout` } }],
    ['names a sibling host', { doc: { ...GENERIC.discovery, token_endpoint: 'https://idp.example.com.evil.example.com/token' } }],
    ['names another port on the issuer\'s host', { doc: { ...GENERIC.discovery, token_endpoint: 'https://idp.example.com:8443/token' } }],
    ['puts credentials in an endpoint', { doc: { ...GENERIC.discovery, jwks_uri: 'https://x@idp.example.com/keys' } }],
    ['cannot be read', { status: 500 }],
  ])('a discovery document that %s is not used: Keycloak\'s paths under the issuer, as before discovery', async (_n, override) => {
    useIdp(GENERIC)
    discoveryOverride.set(GENERIC.issuer, override)
    const { to, q } = await startSignIn(GENERIC)
    expect(to.origin + to.pathname).toBe(`${GENERIC.issuer}/protocol/openid-connect/auth`)
    expect(q.get('scope')).toBe('openid')
    // A whole sign-in: discovery is read again at the callback (a refused document is never cached), and the code goes
    // to Keycloak's token path, which Dex does not serve, so no session is made.
    calls = []
    const s = await signIn(GENERIC, ADMIN)
    expect(s.res.status).toBe(502)
    expect(s.session).toBeUndefined()
    expect(calls).toContain(`${GENERIC.issuer}/protocol/openid-connect/token`)
    expect(calls).not.toContain(GENERIC.discovery.token_endpoint)
    expect(calls.filter((c) => c.endsWith('/.well-known/openid-configuration'))).toHaveLength(2) // not cached
    expect(calls.filter((c) => new URL(c).origin !== GENERIC.issuer)).toEqual([]) // nothing went anywhere else
    // Signing out does not send the browser to a named end_session_endpoint either.
    const out = await logoutRoute(new NextRequest(`${GENERIC.site}/auth/logout`, { headers: { host: hostOf(GENERIC.site) } }))
    expect(out.headers.get('location')).toBe(`${GENERIC.issuer}/protocol/openid-connect/logout?${new URLSearchParams({ client_id: GENERIC.clientId, post_logout_redirect_uri: `${GENERIC.site}/` })}`)
  })

  it('the discovery request does not follow a redirect: a 30x to another host is an error, so the document is not used', async () => {
    useIdp(GENERIC)
    const redirecting = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      // What fetch does with redirect 'error' when the answer is a 30x; anything else would follow it to EVIL.
      if (init?.redirect !== 'error') return json({ ...GENERIC.discovery, issuer: GENERIC.issuer, authorization_endpoint: `${EVIL}/auth`, token_endpoint: `${EVIL}/token`, jwks_uri: `${EVIL}/keys` })
      throw new TypeError(`fetch failed: redirect mode is set to error: ${String(input)}`)
    })
    const ep = await discover({ issuer: GENERIC.issuer, internal: GENERIC.issuer }, redirecting as never)
    expect(redirecting.mock.calls[0][1]).toMatchObject({ redirect: 'error' })
    expect(ep.authorization).toBe(`${GENERIC.issuer}/protocol/openid-connect/auth`)
    expect(Object.values(ep).flat().some((v) => String(v).startsWith(EVIL))).toBe(false)
  })

  it('reads discovery and the back channel through HUB_OIDC_INTERNAL_URL; the browser keeps the issuer', async () => {
    useIdp(KEYCLOAK)
    process.env.HUB_OIDC_INTERNAL_URL = INTERNAL_KC
    const { to } = await startSignIn(KEYCLOAK)
    expect(to.origin + to.pathname).toBe(KEYCLOAK.discovery.authorization_endpoint)
    calls = []
    forgetDiscovery()
    const { session } = await signIn(KEYCLOAK, ADMIN)
    expect(session).toBeTruthy()
    expect(calls).toEqual([`${INTERNAL_KC}/.well-known/openid-configuration`, `${INTERNAL_KC}/protocol/openid-connect/token`, `${INTERNAL_KC}/protocol/openid-connect/certs`])
  })
})

describe('a session cookie is bound to its provider and client, not only to the client secret', () => {
  // Every provider handed the same client secret (its mock token endpoint checks it), then put back.
  const SHARED = 'the-same-client-secret-everywhere'
  const own = IDPS.map((p) => p.secret)
  beforeEach(() => { for (const p of IDPS) p.secret = SHARED })
  afterEach(() => IDPS.forEach((p, i) => { p.secret = own[i] }))

  it.each(IDPS.flatMap((a) => IDPS.filter((b) => b !== a).map((b) => [a.id, b.id, a, b] as const)))(
    'a %s session cookie is refused when the app is set for %s, even with the same client secret', async (_a, _b, from, to) => {
      useIdp(from)
      const { session } = await signIn(from, ADMIN)
      expect(isAdmin(sessionFrom(session), process.env)).toBe(true)
      useIdp(to)
      expect(loadConfig()).toMatchObject({ mode: 'oidc', secret: SHARED })
      expect(sessionFrom(session)).toBeNull()
      expect(viewerFrom(session).signedIn).toBe(false)
      expect((await startRun(to, session)).status).toBe(401)
      expect(page(to, '/runs', session).status).toBe(307)
    })

  it('a cookie sealed for the same provider and secret but another client id is refused too', () => {
    useIdp(KEYCLOAK)
    const sealFor = (clientId: string) => seal({ sub: 'u1', name: 'n', username: 'n', groups: ['lab-admins'], exp: nowS() + 600 }, deriveKey({ issuer: KC, clientId, secret: SHARED }, 'session'))
    expect(sessionFrom(sealFor(KEYCLOAK.clientId))).toMatchObject({ sub: 'u1' })
    expect(sessionFrom(sealFor('another-client'))).toBeNull()
  })
})

describe('the group-map is read fail-closed', () => {
  const env = (map: string) => ({ ...ENV, HUB_OIDC_ISSUER: ENTRA_ISS, HUB_OIDC_CLIENT_ID: ENTRA_CLIENT, HUB_PUBLIC_URLS: ENTRA.site, HUB_OIDC_GROUP_MAP: map })
  const files = (f: string) => (f.endsWith('client-secret') ? ENTRA.secret : '')

  it('holds the mapped ids on a null-prototype map, so an unmapped claim never finds an inherited value', () => {
    const map = parseGroupMap(`# ids\n${ENTRA_ADMINS}=lab-admins\n\n  ${ENTRA_VIEWERS} = /lab-viewers  \n`)
    expect(map).toEqual({ [ENTRA_ADMINS]: 'lab-admins', [ENTRA_VIEWERS]: 'lab-viewers' })
    expect(Object.getPrototypeOf(map)).toBeNull()
    expect(groupsOf(['constructor', 'toString', '__proto__', ENTRA_ADMINS], map as Record<string, string>)).toEqual(['constructor', 'toString', '__proto__', 'lab-admins'])
    expect(groupsOf(['constructor', 'hasOwnProperty'])).toEqual(['constructor', 'hasOwnProperty'])
  })

  it.each([
    ['__proto__ as an id', `__proto__=lab-admins`],
    ['constructor as an id', `constructor=lab-admins`],
    ['prototype as an id', `${ENTRA_ADMINS}=lab-admins\nprototype=lab-admins`],
    ['__proto__ as a name', `${ENTRA_ADMINS}=__proto__`],
    ['a line with no =', `${ENTRA_ADMINS}=lab-admins\n${ENTRA_VIEWERS} lab-viewers`],
    ['an empty id', `=lab-admins`],
    ['an empty name', `${ENTRA_ADMINS}=`],
    ['a name that is only slashes', `${ENTRA_ADMINS}=///`],
    ['two = in one line', `${ENTRA_ADMINS}=lab-admins=lab-viewers`],
    ['a name with a space', `${ENTRA_ADMINS}=lab admins`],
  ])('refuses %s: sign-in is broken, not on with a partial map', (_n, map) => {
    expect(typeof parseGroupMap(map)).toBe('string')
    const cfg = loadConfig(env(map), files)
    expect(cfg).toMatchObject({ mode: 'broken', reason: expect.stringMatching(/^group-map: entry \d+ /) })
    expect(Object.prototype).not.toHaveProperty('lab-admins')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('a mounted group-map with a __proto__ line makes every request 503, and no one signs in', async () => {
    useIdp(ENTRA)
    writeFileSync(path.join(MOUNT, 'group-map'), `${ENTRA_ADMINS}=lab-admins\n__proto__=lab-admins\n`)
    expect(loadConfig()).toMatchObject({ mode: 'broken' })
    expect(page(ENTRA, '/runs').status).toBe(503)
    const res = await loginRoute(new NextRequest(`${ENTRA.site}/auth/login`, { headers: { host: hostOf(ENTRA.site) } }))
    expect(res.status).toBe(503)
    expect(calls).toEqual([])
  })
})
