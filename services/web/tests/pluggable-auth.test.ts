import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as loginPost } from '@/app/auth/login/route'
import { proxy } from '@/proxy'
import { isLoopbackHost, loadPluggableAuthConfig, resolveAuthMode } from '@/lib/auth/config'
import { discover, forgetDiscovery, startLogin } from '@/lib/auth/flow'
import { SESSION_COOKIE, decide } from '@/lib/auth/guard'
import { createLocalSession, hashLocalPassword, localSessionKey, verifyLocalPassword, verifyLocalSession } from '@/lib/auth/local'
import { viewerFrom } from '@/lib/viewer'

describe('pluggable auth mode resolution and backward compatibility', () => {
  it('defaults to oidc when HUB_AUTH_MODE is unset and HUB_AUTH=oidc or OIDC env vars are set (c1 Keycloak compat)', () => {
    expect(resolveAuthMode({ HUB_AUTH: 'oidc' })).toBe('oidc')
    expect(resolveAuthMode({ HUB_OIDC_ISSUER: 'https://sso.example.test/realms/lab' })).toBe('oidc')
    expect(resolveAuthMode({ HUB_OIDC_DIR: '/var/run/hub/oidc' })).toBe('oidc')
  })

  it('defaults to loopback-none when neither HUB_AUTH_MODE nor OIDC env vars are set', () => {
    expect(resolveAuthMode({})).toBe('loopback-none')
    expect(resolveAuthMode({ HUB_AUTH: 'off' })).toBe('loopback-none')
  })

  it('fails closed on invalid HUB_AUTH_MODE values', () => {
    expect(resolveAuthMode({ HUB_AUTH_MODE: 'magic' })).toBe('invalid')
    const cfg = loadPluggableAuthConfig({ HUB_AUTH_MODE: 'magic' })
    expect(cfg.mode).toBe('broken')
    if (cfg.mode === 'broken') expect(cfg.reason).toContain('HUB_AUTH_MODE')
  })
})

describe('loopback-none fail-closed non-loopback guard', () => {
  it('recognizes loopback hosts only', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('localhost')).toBe(true)
    expect(isLoopbackHost('::1')).toBe(true)
    expect(isLoopbackHost('[::1]')).toBe(true)
    expect(isLoopbackHost('0.0.0.0')).toBe(false)
    expect(isLoopbackHost('192.0.2.1')).toBe(false)
    expect(isLoopbackHost('hub.example.test')).toBe(false)
  })

  it('allows loopback-none on 127.0.0.1, localhost, and ::1', () => {
    for (const host of ['127.0.0.1', 'localhost', '::1']) {
      const cfg = loadPluggableAuthConfig({ HUB_AUTH_MODE: 'loopback-none', HUB_BIND_HOST: host })
      expect(cfg).toEqual({ mode: 'loopback-none', host })
      expect(decide(cfg, null, '/runs', '', undefined)).toEqual({ action: 'allow' })
    }
  })

  it('refuses loopback-none on non-loopback host unless HUB_ALLOW_INSECURE_NON_LOOPBACK=1', () => {
    const refused = loadPluggableAuthConfig({ HUB_AUTH_MODE: 'loopback-none', HUB_BIND_HOST: '0.0.0.0' })
    expect(refused.mode).toBe('broken')
    if (refused.mode === 'broken') expect(refused.reason).toContain('non-loopback')
    expect(decide(refused, null, '/runs', '', undefined)).toMatchObject({ action: 'deny', status: 503 })

    const override = loadPluggableAuthConfig({
      HUB_AUTH_MODE: 'loopback-none',
      HUB_BIND_HOST: '0.0.0.0',
      HUB_ALLOW_INSECURE_NON_LOOPBACK: '1',
    })
    expect(override).toEqual({ mode: 'loopback-none', host: '0.0.0.0' })
  })
})

describe('local auth mode (stdlib scrypt + timingSafeEqual + signed sessions)', () => {
  it('fails closed when password hash or session secret is missing', () => {
    expect(loadPluggableAuthConfig({ HUB_AUTH_MODE: 'local' }).mode).toBe('broken')
    expect(loadPluggableAuthConfig({ HUB_AUTH_MODE: 'local', HUB_LOCAL_PASSWORD_HASH: 'scrypt$aa$bb' }).mode).toBe('broken')
  })

  it('hashes and verifies passwords with constant-time scrypt comparison', () => {
    const hash = hashLocalPassword('correct-horse-battery-staple', '0011223344556677')
    expect(hash.startsWith('scrypt$0011223344556677$')).toBe(true)
    expect(verifyLocalPassword('correct-horse-battery-staple', hash)).toBe(true)
    expect(verifyLocalPassword('wrong-password', hash)).toBe(false)
    expect(verifyLocalPassword('correct-horse-battery-staple', 'invalid-hash')).toBe(false)
    expect(verifyLocalPassword('correct-horse-battery-staple', 'scrypt$salt$nothex')).toBe(false)
  })

  it('issues, validates, and rejects tampered or expired local session cookies', () => {
    const passwordHash = hashLocalPassword('s3cr3t-pass')
    const cfg = loadPluggableAuthConfig({
      HUB_AUTH_MODE: 'local',
      HUB_LOCAL_USERNAME: 'starter-admin',
      HUB_LOCAL_PASSWORD_HASH: passwordHash,
      HUB_LOCAL_SESSION_SECRET: 'test-session-secret-0123456789abcdef',
      HUB_LOCAL_GROUPS: 'lab-admins,lab-viewers',
    })
    expect(cfg.mode).toBe('local')
    if (cfg.mode !== 'local') return

    const now = 1_700_000_000_000
    const cookie = createLocalSession(cfg, undefined, now)
    expect(verifyLocalSession(cfg, cookie, now)).toMatchObject({
      sub: 'local:starter-admin',
      name: 'starter-admin',
      groups: ['lab-admins', 'lab-viewers'],
    })
    expect(verifyLocalSession(cfg, `${cookie}tamper`, now)).toBeNull()
    expect(verifyLocalSession(cfg, cookie, now + 9 * 3600 * 1000)).toBeNull()

    const key = localSessionKey(cfg)
    expect(decide(cfg, key, '/runs', '', undefined, now)).toEqual({ action: 'login', next: '/runs' })
    expect(decide(cfg, key, '/api/v1/runs', '', undefined, now)).toEqual({ action: 'deny', status: 401, message: 'sign in first' })
    expect(decide(cfg, key, '/runs', '', cookie, now)).toEqual({ action: 'allow' })
  })
})

describe('oidc mode with BYO .well-known/openid-configuration discovery + PKCE S256', () => {
  afterEach(() => {
    forgetDiscovery()
    vi.restoreAllMocks()
  })

  it('discovers endpoints for Pocket ID / Authelia / Authentik / Keycloak issuers and emits PKCE S256', async () => {
    const issuer = 'https://id.example.test'
    const mockFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(`${issuer}/.well-known/openid-configuration`)
      return new Response(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/api/oidc/token`,
          jwks_uri: `${issuer}/.well-known/jwks.json`,
          end_session_endpoint: `${issuer}/logout`,
          scopes_supported: ['openid', 'profile', 'groups'],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    })

    const cfg = loadPluggableAuthConfig(
      {
        HUB_AUTH_MODE: 'oidc',
        HUB_OIDC_ISSUER: issuer,
        HUB_OIDC_CLIENT_ID: 'starter-hub',
        HUB_OIDC_CLIENT_SECRET_FILE: '/tmp/fake-secret',
        HUB_PUBLIC_URLS: 'https://hub.example.test',
      },
      (f) => (f.endsWith('fake-secret') ? 'test-client-secret' : ''),
    )
    expect(cfg.mode).toBe('oidc')
    if (cfg.mode !== 'oidc') return

    const ep = await discover(cfg, mockFetch as never)
    expect(ep.authorization).toBe(`${issuer}/authorize`)
    expect(ep.token).toBe(`${issuer}/api/oidc/token`)
    expect(ep.jwks).toBe(`${issuer}/.well-known/jwks.json`)
    expect(ep.scopes).toContain('groups')

    const started = startLogin(cfg, 'https://hub.example.test', '/runs', 1_700_000_000_000, ep)
    const parsed = new URL(started.url)
    expect(parsed.origin + parsed.pathname).toBe(`${issuer}/authorize`)
    expect(parsed.searchParams.get('code_challenge_method')).toBe('S256')
    expect(parsed.searchParams.get('scope')).toBe('openid profile groups')
  })

  it('keeps exact Keycloak fallback when HUB_AUTH_MODE is unset and HUB_AUTH=oidc', () => {
    const cfg = loadPluggableAuthConfig(
      {
        HUB_AUTH: 'oidc',
        HUB_OIDC_ISSUER: 'https://sso.example.test/realms/lab',
        HUB_OIDC_CLIENT_SECRET_FILE: '/tmp/fake-secret',
        HUB_PUBLIC_URLS: 'https://hub.example.test',
      },
      (f) => (f.endsWith('fake-secret') ? 'kc-secret' : ''),
    )
    expect(cfg).toMatchObject({
      mode: 'oidc',
      issuer: 'https://sso.example.test/realms/lab',
      clientId: 'central-hub-app',
    })
  })
})

describe('runtime integration: proxy.ts, POST /auth/login, and viewerFrom', () => {
  const saved = { ...process.env }
  afterEach(() => {
    for (const k of [
      'HUB_AUTH_MODE',
      'HUB_BIND_HOST',
      'HUB_ALLOW_INSECURE_NON_LOOPBACK',
      'HUB_LOCAL_USERNAME',
      'HUB_LOCAL_PASSWORD_HASH',
      'HUB_LOCAL_SESSION_SECRET',
      'HUB_LOCAL_GROUPS',
    ]) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  it('proxy fails closed (503) in loopback-none on non-loopback bind or request Host', () => {
    process.env.HUB_AUTH_MODE = 'loopback-none'
    process.env.HUB_BIND_HOST = '0.0.0.0'
    expect(proxy(new NextRequest('http://127.0.0.1:3000/runs')).status).toBe(503)

    process.env.HUB_BIND_HOST = '127.0.0.1'
    expect(proxy(new NextRequest('http://hub.example.test/runs', { headers: { host: 'hub.example.test' } })).status).toBe(503)
    expect(proxy(new NextRequest('http://127.0.0.1:3000/runs', { headers: { host: 'hub.example.test', 'x-forwarded-host': '127.0.0.1:3000' } })).status).toBe(503)
    expect(proxy(new NextRequest('http://127.0.0.1:3000/runs', { headers: { host: '127.0.0.1:3000', 'x-forwarded-host': 'hub.example.test' } })).status).toBe(503)
    expect(proxy(new NextRequest('http://127.0.0.1:3000/runs', { headers: { host: '127.0.0.1:3000', 'x-forwarded-host': '127.0.0.1:3000, hub.example.test' } })).status).toBe(503)
    expect(proxy(new NextRequest('http://127.0.0.1:3000/runs', { headers: { host: '127.0.0.1:3000' } })).headers.get('x-middleware-next')).toBe('1')
  })

  it('POST /auth/login, proxy, and viewerFrom work end-to-end in local mode', async () => {
    process.env.HUB_AUTH_MODE = 'local'
    process.env.HUB_LOCAL_USERNAME = 'starter-admin'
    process.env.HUB_LOCAL_PASSWORD_HASH = hashLocalPassword('starter-pass-123')
    process.env.HUB_LOCAL_SESSION_SECRET = 'local-secret-0123456789abcdef'
    process.env.HUB_LOCAL_GROUPS = 'lab-admins'

    // Unauthenticated API & page requests are blocked/redirected by proxy
    expect(proxy(new NextRequest('http://127.0.0.1:3000/api/v1/runs')).status).toBe(401)
    expect(proxy(new NextRequest('http://127.0.0.1:3000/runs')).status).toBe(307)

    // Wrong password rejected with 401
    const bad = await loginPost(new NextRequest('http://127.0.0.1:3000/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'starter-admin', password: 'wrong' }),
    }))
    expect(bad.status).toBe(401)

    // Valid credentials issue HttpOnly SameSite=Lax cookie
    const ok = await loginPost(new NextRequest('http://127.0.0.1:3000/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'starter-admin', password: 'starter-pass-123' }),
    }))
    expect(ok.status).toBe(200)
    const cookie = ok.cookies.get(SESSION_COOKIE)
    expect(cookie?.value).toBeTruthy()
    expect(cookie?.httpOnly).toBe(true)
    expect(cookie?.sameSite).toBe('lax')

    // Proxy allows authenticated request and viewerFrom resolves local viewer
    const authed = proxy(new NextRequest('http://127.0.0.1:3000/runs', {
      headers: { cookie: `${SESSION_COOKIE}=${cookie!.value}` },
    }))
    expect(authed.headers.get('x-middleware-next')).toBe('1')
    expect(viewerFrom(cookie!.value, process.env)).toMatchObject({
      authMode: 'local',
      signedIn: true,
      name: 'starter-admin',
      sub: 'local:starter-admin',
      groups: ['lab-admins'],
      accountUrl: null,
    })
  })
})
