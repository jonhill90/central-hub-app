import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from '@/lib/auth/config'
import { deriveKey, seal } from '@/lib/auth/crypto'
import { createLocalSession } from '@/lib/auth/local'
import { isSafeEmbedUrl } from '@/lib/screen-wall-helpers'
import { probeScreenWall, readConfiguredScreens } from '@/lib/screen-wall'
import { paneEmbedUrl } from '@/components/ScreenMatrix'
import { authConfig, authorize, createFrontDoor, parseLiveScreens, route, unseal } from '../scripts/live-screens-proxy.mjs'

const HUB = 'https://hub.example.test'
const dir = mkdtempSync(path.join(tmpdir(), 'hub-proxy-'))
writeFileSync(path.join(dir, 'issuer'), 'https://sso.example.test/realms/lab\n')
writeFileSync(path.join(dir, 'client-secret'), 'test-only-secret\n')
const OTHER_HUB = 'https://hub2.example.test'
writeFileSync(path.join(dir, 'public-urls'), `${HUB}\n${OTHER_HUB}\n`)
const oidcEnv = { HUB_AUTH: 'oidc', HUB_OIDC_DIR: dir }
const config = loadConfig(oidcEnv)
if (config.mode !== 'oidc') throw new Error('fixture')
const exp = () => Math.floor(Date.now() / 1000) + 600
const cookie = (value = seal({ sub: 's', name: 'n', groups: [], exp: exp() }, deriveKey(config, 'session'))) => `hub_session=${value}`

const listen = async (server: net.Server) => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return (server.address() as AddressInfo).port
}

let seen: { url?: string; method?: string; headers: http.IncomingHttpHeaders; body?: string } = { headers: {} }
const upstream = http.createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    seen = { url: req.url, method: req.method, headers: req.headers, body }
    if (req.url === '/redirect') return res.writeHead(302, { location: '/login?x=1' }).end()
    res.writeHead(200, {
      'content-type': 'text/plain',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'set-cookie': 'hub_session=planted',
    })
    res.end('from upstream')
  })
})
upstream.on('upgrade', (req, socket) => {
  seen = { url: req.url, headers: req.headers }
  if (req.url === '/refused') return socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
  const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSet-Cookie: x=1\r\n\r\n`)
  socket.on('error', () => {})
  socket.pipe(socket)
})
const next = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ url: req.url, headers: req.headers }))
})

let port = 0
let upstreamPort = 0
let door: ReturnType<typeof createFrontDoor>
beforeAll(async () => {
  upstreamPort = await listen(upstream)
  const inner = { host: '127.0.0.1', port: await listen(next) }
  const screens = parseLiveScreens(JSON.stringify([{ id: 'desktop', probeUrl: `http://127.0.0.1:${upstreamPort}/health` }]))
  door = createFrontDoor({ inner, env: oidcEnv, screens })
  port = await listen(door)
})
afterAll(() => {
  door.destroyAll()
  for (const s of [door, upstream, next]) s.close()
  upstream.closeAllConnections()
  rmSync(dir, { recursive: true, force: true })
})

const request = (url: string, headers: Record<string, string> = {}, method = 'GET', body?: string) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers }, (res) => {
      let text = ''
      res.on('data', (c) => (text += c))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }))
    })
    req.on('error', reject)
    req.end(body)
  })

/** Send a raw WebSocket handshake and return the socket with what came back. */
const upgrade = (url: string, headers: Record<string, string>) =>
  new Promise<{ head: string; socket: net.Socket }>((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1')
    let text = ''
    socket.on('error', reject)
    socket.on('data', function onData(c) {
      text += c.toString('latin1')
      if (!text.includes('\r\n\r\n')) return
      socket.off('data', onData)
      resolve({ head: text, socket })
    })
    const all = { Host: 'hub.example.test', Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', ...headers }
    socket.write(`GET ${url} HTTP/1.1\r\n${Object.entries(all).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`)
  })

describe('sign-in at the front door', () => {
  const forged = seal({ sub: 's', name: 'n', groups: [], exp: exp() }, deriveKey(config, 'login'))
  const expired = seal({ sub: 's', name: 'n', groups: [], exp: 1 }, deriveKey(config, 'session'))

  it.each([
    ['no cookie', {}],
    ['junk', { cookie: 'hub_session=junk' }],
    ['the login cookie key', { cookie: cookie(forged) }],
    ['expired', { cookie: cookie(expired) }],
  ])('refuses %s with 401, for a page and a socket', async (_name, headers) => {
    seen = { headers: {} }
    expect((await request('/live-screens/desktop/', headers as Record<string, string>)).status).toBe(401)
    const ws = await upgrade('/live-screens/desktop/websockify', { Origin: HUB, ...(headers as Record<string, string>) })
    expect(ws.head).toMatch(/^HTTP\/1\.1 401 /)
    expect(seen.url).toBeUndefined()
  })

  it('answers 503 when sign-in is on but not configured', async () => {
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } }
    expect(authorize(req, { HUB_AUTH: 'oidc', HUB_OIDC_DIR: '/nonexistent' }, false)).toEqual({ status: 503 })
  })

  it('admits only loopback when sign-in is off', () => {
    const at = (remoteAddress: string, host: string) => authorize({ headers: { host }, socket: { remoteAddress } }, {}, false)
    expect(at('127.0.0.1', 'localhost:3000')).toEqual({})
    expect(at('192.0.2.5', 'localhost:3000')).toEqual({ status: 401 })
    expect(at('127.0.0.1', 'hub.example.test')).toEqual({ status: 401 })
  })

  it('checks a local-mode session as the app does', () => {
    const env = { HUB_AUTH_MODE: 'local', HUB_LOCAL_PASSWORD_HASH: 'x', HUB_LOCAL_SESSION_SECRET: 'test-only' }
    const value = createLocalSession({ mode: 'local', username: 'u', passwordHash: 'x', sessionSecret: 'test-only', groups: [] })
    const cfg = authConfig(env)
    expect(cfg.mode).toBe('local')
    expect(unseal(value, (cfg as { key: Buffer }).key)).toMatchObject({ sub: 'local:u' })
  })

  it('refuses a listed origin that is not the Host the request was sent to', async () => {
    seen = { headers: {} }
    expect((await upgrade('/live-screens/desktop/websockify', { Origin: OTHER_HUB, Cookie: cookie() })).head).toMatch(/^HTTP\/1\.1 403 /)
    expect((await upgrade('/live-screens/desktop/websockify', { Host: 'other.example.test', Origin: HUB, Cookie: cookie() })).head).toMatch(/^HTTP\/1\.1 403 /)
    expect((await request('/live-screens/desktop/x', { host: 'hub.example.test', origin: OTHER_HUB, cookie: cookie() }, 'POST', 'a')).status).toBe(403)
    expect(seen.url).toBeUndefined()
  })

  it('refuses a socket or a write from another origin, even with a session', async () => {
    for (const Origin of ['https://sibling.example.test', 'null']) {
      expect((await upgrade('/live-screens/desktop/websockify', { Origin, Cookie: cookie() })).head).toMatch(/^HTTP\/1\.1 403 /)
    }
    expect((await upgrade('/live-screens/desktop/websockify', { Cookie: cookie() })).head).toMatch(/^HTTP\/1\.1 403 /)
    expect((await request('/live-screens/desktop/x', { cookie: cookie() }, 'POST', 'a')).status).toBe(403)
  })
})

describe('forwarding', () => {
  it('strips the prefix, the session and the client address, and guards the response', async () => {
    const res = await request('/live-screens/desktop/vnc.html?a=1', { cookie: cookie(), authorization: 'Bearer x', 'x-forwarded-for': '192.0.2.1' })
    expect([res.status, res.body]).toEqual([200, 'from upstream'])
    expect(seen.url).toBe('/vnc.html?a=1')
    expect(seen.headers.host).toBe(`127.0.0.1:${upstreamPort}`)
    expect([seen.headers.cookie, seen.headers.authorization, seen.headers['x-forwarded-for']]).toEqual([undefined, undefined, undefined])
    expect(res.headers['set-cookie']).toBeUndefined()
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(res.headers['content-security-policy']).toBe("default-src 'self', frame-ancestors 'self'")
  })

  it('defaults to /, carries a chunked body and rewrites a redirect', async () => {
    await request('/live-screens/desktop', { cookie: cookie() })
    expect(seen.url).toBe('/')
    await request('/live-screens/desktop/x', { cookie: cookie(), host: 'hub.example.test', origin: HUB, 'transfer-encoding': 'chunked' }, 'DELETE', 'gone')
    expect([seen.method, seen.body]).toEqual(['DELETE', 'gone'])
    const res = await request('/live-screens/desktop/redirect', { cookie: cookie() })
    expect(res.headers.location).toBe('/live-screens/desktop/login?x=1')
  })

  it('answers 404 for an unlisted id, and refuses a service worker', async () => {
    expect((await request('/live-screens/other/', { cookie: cookie() })).status).toBe(404)
    expect((await request('/live-screens/desktop/sw.js', { cookie: cookie(), 'service-worker': 'script' })).status).toBe(403)
    expect(route('/live-screens-other')).toBeNull()
  })

  it.each([
    '/live-screens/desktop//example.org',
    '/live-screens/desktop/\\example.org',
    '/live-screens/desktop/../x',
    '/live-screens/desktop/%2e%2e/x',
  ])('rejects the path %s with 400, for a page and a socket', async (url) => {
    seen = { headers: {} }
    expect(route(url)).toEqual({ id: null })
    expect((await request(url, { cookie: cookie() })).status).toBe(400)
    const ws = await upgrade(url, { Origin: HUB, Cookie: cookie() })
    expect(ws.head).toMatch(/^HTTP\/1\.1 400 /)
    expect(seen.url).toBeUndefined()
  })

  it('tunnels a WebSocket both ways with the upstream origin and no cookie', async () => {
    const { head, socket } = await upgrade('/live-screens/desktop/websockify', { Origin: HUB, Cookie: cookie() })
    expect(head).toMatch(/^HTTP\/1\.1 101 /)
    expect(head.toLowerCase()).not.toContain('set-cookie')
    expect(seen.url).toBe('/websockify')
    expect(seen.headers.origin).toBe(`http://127.0.0.1:${upstreamPort}`)
    expect(seen.headers.host).toBe(`127.0.0.1:${upstreamPort}`)
    expect(seen.headers.cookie).toBeUndefined()
    for (const message of ['one', 'two']) {
      const echoed = new Promise<string>((r) => socket.once('data', (c) => r(c.toString())))
      socket.write(message)
      expect(await echoed).toBe(message)
    }
    socket.destroy()
  })

  it('opens no tunnel when the upstream refuses the upgrade', async () => {
    const { head, socket } = await upgrade('/live-screens/desktop/refused', { Origin: HUB, Cookie: cookie() })
    expect(head).toMatch(/^HTTP\/1\.1 502 /)
    socket.destroy()
  })

  it('passes everything else to Next.js with its Host, Cookie and forwarded headers', async () => {
    const res = await request('/api/v1/health?x=1', { host: 'hub.example.test', cookie: 'a=b', 'x-forwarded-proto': 'https' })
    const got = JSON.parse(res.body)
    expect(got.url).toBe('/api/v1/health?x=1')
    expect(got.headers).toMatchObject({ host: 'hub.example.test', cookie: 'a=b', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'hub.example.test' })
  })
})

describe('same-origin embed addresses', () => {
  const svc = (id: string, mode: string, p: number) => ({ id, mode, probeUrl: `http://central-hub-app-screen-${id}:${p}/` })
  const env = { HUB_LIVE_SCREENS_JSON: JSON.stringify([svc('desktop', 'desktop', 7900), svc('browser', 'browser', 7900), svc('term1', 'terminal', 7681), svc('term2', 'terminal', 7681)]) }
  const vnc = (id: string) => `/live-screens/${id}/vnc.html?autoconnect=true&resize=scale&path=live-screens/${id}/websockify`

  it('builds proxy paths, probes the service and frames them on the hub host', async () => {
    const wall = await probeScreenWall({ env, adapters: [], fetcher: (async () => new Response(null)) as typeof fetch })
    expect(wall.tiles.map((t) => t.embedUrl)).toEqual([vnc('desktop'), vnc('browser'), '/live-screens/term1/', '/live-screens/term2/'])
    expect(wall.tiles.map((t) => paneEmbedUrl(t, 'hub.example.test'))).toEqual(wall.tiles.map((t) => t.embedUrl))
    expect(JSON.stringify(wall)).not.toContain('central-hub-app-screen')
  })

  it('agrees with the proxy on what it serves', () => {
    expect([...parseLiveScreens(env.HUB_LIVE_SCREENS_JSON).keys()]).toEqual(['desktop', 'browser', 'term1', 'term2'])
    const external = [{ id: 'far', url: 'https://a.example.test/', probeUrl: 'https://a.example.test/health' }]
    expect(parseLiveScreens(JSON.stringify(external)).size).toBe(0)
    expect(readConfiguredScreens({ HUB_LIVE_SCREENS_JSON: JSON.stringify(external) })[0].embedUrl).toBe('https://a.example.test/')
    for (const bad of [{ id: 'Bad_Id' }, { id: 'ok', probeUrl: 'http://u:p@screen:1/' }]) {
      expect(parseLiveScreens(JSON.stringify([{ probeUrl: 'http://screen:1/', ...bad }])).size).toBe(0)
    }
  })

  it('leaves app feeds out of the proxy allowlist', () => {
    const feeds = [svc('a1', 'app', 80), svc('a2', 'APP', 80), svc('desk', '', 80), svc('term', 'Terminal', 80)]
    expect([...parseLiveScreens(JSON.stringify(feeds)).keys()]).toEqual(['desk', 'term'])
  })

  it('accepts only clean proxy paths', () => {
    expect(isSafeEmbedUrl('/live-screens/desktop/vnc.html?path=live-screens/desktop/websockify')).not.toBeNull()
    for (const bad of ['/live-screens/desktop/../api', '/live-screens/desktop/%2e%2e/api', '//evil.test', '/live-screens/desktop//evil.test', '/api/v1/runs', '/live-screens/desktop/\\evil']) {
      expect(isSafeEmbedUrl(bad)).toBeNull()
    }
  })
})
