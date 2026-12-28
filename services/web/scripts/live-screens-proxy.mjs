// Front door of the standalone build: `/live-screens/<id>/*` (HTTP and WebSocket) goes to that feed's probeUrl origin
// behind the hub's own session cookie, everything else goes to Next.js on loopback. Node built-ins only.
//
// The sign-in checks repeat src/lib/auth/{config,crypto,guard}.ts, which plain Node cannot import from the build.
// tests/live-screens-proxy.test.ts holds the two together: change them together.
import { spawn } from 'node:child_process'
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'

const PREFIX = '/live-screens/'
const SESSION_COOKIE = 'hub_session'
const MAX_FEEDS = 4
const MAX_HEAD_BYTES = 16 * 1024
const CONNECT_TIMEOUT_MS = 10_000
// `app` feeds are framed directly, never proxied.
const PROXIED_MODES = new Set(['desktop', 'browser', 'terminal'])
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '::ffff:127.0.0.1'])

// ---------------------------------------------------------------- feeds

/** Same rule as screen-wall.ts isInternalProbeUrl: only a cluster, loopback or private address is ever proxied to. */
export function internalUpstream(raw) {
  try {
    const u = new URL(String(raw).trim())
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return null
    const host = u.hostname.toLowerCase()
    if (!host || host.startsWith('169.254.') || host === 'metadata' || host === 'metadata.google.internal') return null
    const internal =
      LOOPBACK.has(host) ||
      /^[a-z]([a-z0-9-]*[a-z0-9])?$/.test(host) ||
      host.endsWith('.svc') ||
      host.endsWith('.svc.cluster.local') ||
      /^(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+$/.test(host)
    return internal ? u : null
  } catch {
    return null
  }
}

/** The allowlist, id -> upstream URL. Read from the same entries screen-wall.ts frames: the first four with a URL. */
export function parseLiveScreens(raw) {
  const map = new Map()
  let list
  try { list = JSON.parse(raw || '[]') } catch { return map }
  if (!Array.isArray(list)) return map
  const first = (...v) => v.find((x) => typeof x === 'string' && x.trim())?.trim() ?? ''
  const feeds = list
    .filter((e) => e && typeof e === 'object')
    .filter((e) => first(e.embedUrl, e.url, e.embed_url) || first(e.probeUrl, e.probe_url))
    .slice(0, MAX_FEEDS)
  const taken = new Set()
  for (const e of feeds) {
    const id = first(e.id)
    // As in screen-wall.ts: any case, and a missing or unknown mode is a desktop.
    const rawMode = first(e.mode).toLowerCase()
    const mode = rawMode === 'app' || PROXIED_MODES.has(rawMode) ? rawMode : 'desktop'
    if (taken.has(id)) continue
    taken.add(id)
    if (!/^[a-z0-9-]{1,32}$/.test(id) || /^tile-(box|env|agy)-/.test(id)) continue
    if (!PROXIED_MODES.has(mode)) continue
    const upstream = internalUpstream(first(e.probeUrl, e.probe_url))
    if (upstream) map.set(id, upstream)
  }
  return map
}

// ---------------------------------------------------------------- sign-in

const read = (file) => { try { return readFileSync(file, 'utf8').trim() } catch { return '' } }

function groupMapOk(text) {
  const reserved = new Set(['__proto__', 'constructor', 'prototype'])
  return text.split(/[\n,]/).every((raw) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return true
    const m = /^([^=\s](?:[^=]*[^=\s])?)\s*=\s*\/*([^=\s/][^=\s]*)$/.exec(line)
    return Boolean(m) && !reserved.has(m[1]) && !reserved.has(m[2])
  })
}

const sessionKey = (issuer, clientId, secret) =>
  Buffer.from(hkdfSync('sha256', secret, 'central-hub-app', JSON.stringify(['session-cookie-v3', issuer, clientId]), 32))

function oidc(env, readFile) {
  const dir = env.HUB_OIDC_DIR || '/var/run/hub/oidc'
  const issuer = (env.HUB_OIDC_ISSUER || readFile(path.join(dir, 'issuer'))).replace(/\/$/, '')
  const secret = env.HUB_OIDC_CLIENT_SECRET_FILE ? readFile(env.HUB_OIDC_CLIENT_SECRET_FILE) : readFile(path.join(dir, 'client-secret'))
  const origins = (env.HUB_PUBLIC_URLS || readFile(path.join(dir, 'public-urls'))).split(/[,\s]+/).filter(Boolean).map((u) => u.replace(/\/$/, ''))
  const clientId = env.HUB_OIDC_CLIENT_ID || readFile(path.join(dir, 'client-id')) || 'central-hub-app'
  if (!issuer || !secret || origins.length === 0) return { mode: 'broken' }
  if (!/^https:\/\//.test(issuer) || origins.some((o) => !/^https:\/\/[^/]+$/.test(o))) return { mode: 'broken' }
  if (!groupMapOk(env.HUB_OIDC_GROUP_MAP || readFile(path.join(dir, 'group-map')))) return { mode: 'broken' }
  return { mode: 'oidc', key: sessionKey(issuer, clientId, secret), origins }
}

/** Which sign-in the app itself would run (src/proxy.ts): HUB_AUTH_MODE when set, else HUB_AUTH. Read per request. */
export function authConfig(env, readFile = read) {
  const explicit = env.HUB_AUTH_MODE
  if (!explicit) {
    const mode = env.HUB_AUTH ?? 'off'
    if (mode === 'off') return { mode: 'open' }
    return mode === 'oidc' ? oidc(env, readFile) : { mode: 'broken' }
  }
  const mode = explicit.trim() || (env.HUB_AUTH === 'oidc' || env.HUB_OIDC_ISSUER || env.HUB_OIDC_DIR ? 'oidc' : 'loopback-none')
  if (mode === 'oidc') return oidc({ ...env, HUB_AUTH: 'oidc' }, readFile)
  if (mode === 'loopback-none') return { mode: 'open' }
  if (mode !== 'local') return { mode: 'broken' }
  const hash = env.HUB_LOCAL_PASSWORD_HASH || (env.HUB_LOCAL_PASSWORD_HASH_FILE ? readFile(env.HUB_LOCAL_PASSWORD_HASH_FILE) : '')
  const secret = env.HUB_LOCAL_SESSION_SECRET || (env.HUB_LOCAL_SESSION_SECRET_FILE ? readFile(env.HUB_LOCAL_SESSION_SECRET_FILE) : '')
  return hash && secret ? { mode: 'local', key: sessionKey('local', 'central-hub-app', secret) } : { mode: 'broken' }
}

/** crypto.ts unseal. */
export function unseal(value, key, now = Date.now()) {
  if (!value) return null
  const parts = value.split('.')
  if (parts.length !== 2) return null
  const want = createHmac('sha256', key).update(parts[0]).digest()
  const got = Buffer.from(parts[1], 'base64url')
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null
  try {
    const p = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    return typeof p.exp === 'number' && p.exp * 1000 > now ? p : null
  } catch { return null }
}

/** Every `hub_session` value the browser sent; a sibling site can plant a second one, so a valid one is looked for. */
function sessionFrom(header, key) {
  for (const part of String(header || '').split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0 || part.slice(0, eq).trim() !== SESSION_COOKIE) continue
    let value = part.slice(eq + 1).trim().replace(/^"(.*)"$/, '$1')
    try { value = decodeURIComponent(value) } catch { /* keep as sent */ }
    const session = unseal(value, key)
    if (session) return session
  }
  return null
}

const hostName = (host) => {
  try { return new URL(`http://${host}`).hostname.toLowerCase() } catch { return '' }
}

/** `{ status }` refuses; `{ expires }` admits (expires in ms, absent without sign-in). `needsOrigin` for anything that
 *  can act: the session cookie alone would also ride a request made by a sibling site, and the upstream's own origin
 *  check is defeated by the Origin rewrite below. */
export function authorize(req, env, needsOrigin, readFile = read) {
  const cfg = authConfig(env, readFile)
  if (cfg.mode === 'broken') return { status: 503 }
  const origin = req.headers.origin
  const sameHost = () => {
    try { return new URL(origin).host === String(req.headers.host).toLowerCase() } catch { return false }
  }
  if (cfg.mode === 'open') {
    const local =
      env.HUB_ALLOW_INSECURE_NON_LOOPBACK === '1' ||
      (LOOPBACK.has(req.socket.remoteAddress) && LOOPBACK.has(hostName(req.headers.host)) && !req.headers['x-forwarded-for'])
    if (!local) return { status: 401 }
    return needsOrigin && origin && !sameHost() ? { status: 403 } : {}
  }
  const session = sessionFrom(req.headers.cookie, cfg.key)
  if (!session) return { status: 401 }
  if (needsOrigin) {
    const listed = cfg.mode !== 'oidc' || cfg.origins.some((o) => o.toLowerCase() === String(origin).toLowerCase())
    // Every listed hub address is not enough: the Origin must be the one this request was sent to.
    const ok = listed && sameHost()
    if (!ok) return { status: 403 }
  }
  return { expires: session.exp * 1000 }
}

// ---------------------------------------------------------------- headers

const HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']

/** rawHeaders -> [name, value] pairs without hop-by-hop ones, including any the Connection header names. */
function endToEnd(raw) {
  const pairs = []
  for (let i = 0; i < raw.length; i += 2) pairs.push([raw[i], raw[i + 1]])
  const drop = new Set(HOP)
  for (const [k, v] of pairs) if (k.toLowerCase() === 'connection') v.split(',').forEach((t) => drop.add(t.trim().toLowerCase()))
  return pairs.filter(([k]) => !drop.has(k.toLowerCase()))
}

/** What a screen container may see: never the session, a token or anything about the viewer. */
function upstreamRequestHeaders(req, upstream) {
  const out = endToEnd(req.rawHeaders).filter(([k]) => !/^(host|origin|referer|cookie|authorization|forwarded|expect|x-forwarded-.*|x-auth-.*|x-real-ip)$/i.test(k))
  out.push(['Host', upstream.host])
  if (req.headers.origin) out.push(['Origin', upstream.origin])
  return out
}

/** The upstream answers on the hub's origin, so it may not set cookies, widen scope or choose who frames it. */
function upstreamResponseHeaders(pairs, id, upstream) {
  const out = []
  for (const [k, v] of pairs) {
    const name = k.toLowerCase()
    if (/^(set-cookie2?|x-frame-options|clear-site-data|service-worker-allowed|strict-transport-security|access-control-.*)$/.test(name)) continue
    if (name === 'location') out.push([k, rewriteLocation(v, id, upstream)])
    else if (name === 'content-security-policy') {
      const kept = v.split(';').map((d) => d.trim()).filter((d) => d && !/^frame-ancestors\b/i.test(d))
      if (kept.length) out.push([k, kept.join('; ')])
    } else out.push([k, v])
  }
  out.push(['X-Frame-Options', 'SAMEORIGIN'], ['Content-Security-Policy', "frame-ancestors 'self'"])
  return out
}

export function rewriteLocation(value, id, upstream) {
  if (value.startsWith('/') && !value.startsWith('//')) return `${PREFIX}${id}${value}`
  try {
    const u = new URL(value.startsWith('//') ? `${upstream.protocol}${value}` : value)
    return u.host === upstream.host ? `${PREFIX}${id}${u.pathname}${u.search}${u.hash}` : value
  } catch {
    return value
  }
}

// ---------------------------------------------------------------- proxying

/** null when the request is not for a screen; `{ id: null }` when it is but the path is not acceptable. */
export function route(url = '') {
  if (!url.startsWith(PREFIX)) return null
  const m = /^\/live-screens\/([a-z0-9-]{1,32})(\/[^?#]*)?(\?.*)?$/.exec(url)
  if (!m || m[2]?.startsWith('//') || /(^|\/|\\)(\.|%2e){2}(\/|\\|$)|%2f|%5c|\\/i.test(m[2] ?? '')) return { id: null }
  return { id: m[1], path: `${m[2] || '/'}${m[3] || ''}` }
}

const connectUpstream = (u) => {
  const host = u.hostname.replace(/^\[|\]$/g, '')
  const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80)
  return u.protocol === 'https:' ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port })
}

function reply(res, status) {
  if (res.headersSent) return res.destroy()
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(`${http.STATUS_CODES[status]}\n`)
}

const refuse = (socket, status) =>
  socket.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)

/** One connection per request. `headers` are pairs; a chunked body is re-framed, whatever the method. */
function forward(req, res, { headers, ...options }, onResponse) {
  headers.push(['Connection', 'close'])
  if (req.headers['transfer-encoding']) headers.push(['Transfer-Encoding', 'chunked'])
  let out
  try { out = http.request({ ...options, headers: headers.flat(), setHost: false }) } catch { return reply(res, 400) }
  out.on('response', (inner) => {
    try { onResponse(inner) } catch { out.destroy(); return reply(res, 502) }
    res.flushHeaders()
    inner.on('error', () => res.destroy())
    inner.pipe(res)
  })
  out.on('error', () => reply(res, 502))
  res.on('close', () => out.destroy())
  req.on('error', () => out.destroy())
  req.pipe(out)
}

/** Request bytes for a tunnel: the request line, the headers and a blank line. */
const head = (start, pairs) => `${start}\r\n${pairs.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`

function join(a, b) {
  const end = () => { a.destroy(); b.destroy() }
  for (const s of [a, b]) s.on('error', end).on('close', end)
  a.pipe(b)
  b.pipe(a)
}

function tunnelScreen(req, socket, clientHead, id, upstream, target, expires) {
  const peer = connectUpstream(upstream)
  let buffered = Buffer.alloc(0)
  let timer = setTimeout(() => fail(), CONNECT_TIMEOUT_MS)
  const fail = () => { clearTimeout(timer); peer.destroy(); if (socket.writable) refuse(socket, 502) }
  peer.on('error', fail)
  socket.on('error', () => peer.destroy())
  socket.on('close', () => { clearTimeout(timer); peer.destroy() })
  peer.once(upstream.protocol === 'https:' ? 'secureConnect' : 'connect', () => {
    const headers = upstreamRequestHeaders(req, upstream)
    headers.push(['Connection', 'Upgrade'], ['Upgrade', 'websocket'])
    peer.write(head(`GET ${target} HTTP/1.1`, headers), 'latin1')
  })
  // The answer's head is read here so that nothing but a 101 opens a tunnel, and it carries no cookie back.
  const onData = (chunk) => {
    buffered = Buffer.concat([buffered, chunk])
    const end = buffered.indexOf('\r\n\r\n')
    if (end < 0) return buffered.length > MAX_HEAD_BYTES ? fail() : undefined
    peer.off('data', onData)
    peer.pause()
    clearTimeout(timer)
    const [status, ...lines] = buffered.subarray(0, end).toString('latin1').split('\r\n')
    if (!/^HTTP\/1\.1 101\b/.test(status)) return fail()
    const pairs = lines.map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()])
      .filter(([k]) => k && !/^set-cookie2?$/i.test(k))
    socket.write(head(status, pairs), 'latin1')
    const rest = buffered.subarray(end + 4)
    if (rest.length) socket.write(rest)
    if (clientHead.length) peer.write(clientHead)
    // An open socket does not outlive the session that opened it.
    if (expires) timer = setTimeout(() => socket.destroy(), Math.min(expires - Date.now(), 2 ** 31 - 1))
    join(socket, peer)
    peer.resume()
  }
  peer.on('data', onData)
}

/** The public server. `inner` is Next.js: `{ host, port }`. */
export function createFrontDoor({ inner, env = process.env, screens = parseLiveScreens(env.HUB_LIVE_SCREENS_JSON) }) {
  const server = http.createServer((req, res) => {
    const to = route(req.url)
    if (!to) {
      const headers = endToEnd(req.rawHeaders)
      const add = (name, value) => value && req.headers[name] === undefined && headers.push([name, value])
      add('x-forwarded-for', req.socket.remoteAddress)
      add('x-forwarded-host', req.headers.host)
      add('x-forwarded-proto', 'http')
      return forward(req, res, { ...inner, method: req.method, path: req.url, headers }, (r) =>
        res.writeHead(r.statusCode, r.statusMessage, endToEnd(r.rawHeaders).flat()))
    }
    // A service worker from a screen would outlive the session on the hub's origin.
    if (req.headers['service-worker']) return reply(res, 403)
    const auth = authorize(req, env, req.method !== 'GET' && req.method !== 'HEAD')
    if (auth.status) return reply(res, auth.status)
    if (!to.id) return reply(res, 400)
    const upstream = screens.get(to.id)
    if (!upstream) return reply(res, 404)
    forward(req, res, {
      method: req.method,
      path: to.path,
      headers: upstreamRequestHeaders(req, upstream),
      createConnection: () => connectUpstream(upstream),
    }, (r) => res.writeHead(r.statusCode, upstreamResponseHeaders(endToEnd(r.rawHeaders), to.id, upstream).flat()))
  })

  const sockets = new Set()
  server.on('connection', (s) => { sockets.add(s); s.once('close', () => sockets.delete(s)) })
  server.destroyAll = () => sockets.forEach((s) => s.destroy())

  server.on('upgrade', (req, socket, clientHead) => {
    socket.on('error', () => socket.destroy())
    const to = route(req.url)
    if (!to) {
      const peer = net.connect(inner)
      peer.on('error', () => socket.destroy())
      socket.on('close', () => peer.destroy())
      return peer.once('connect', () => {
        const pairs = []
        for (let i = 0; i < req.rawHeaders.length; i += 2) pairs.push([req.rawHeaders[i], req.rawHeaders[i + 1]])
        peer.write(head(`${req.method} ${req.url} HTTP/1.1`, pairs), 'latin1')
        if (clientHead.length) peer.write(clientHead)
        join(socket, peer)
      })
    }
    const auth = authorize(req, env, true)
    if (auth.status) return refuse(socket, auth.status)
    if (!to.id) return refuse(socket, 400)
    const upstream = screens.get(to.id)
    if (!upstream) return refuse(socket, 404)
    if (req.method !== 'GET' || String(req.headers.upgrade).toLowerCase() !== 'websocket') return refuse(socket, 400)
    tunnelScreen(req, socket, clientHead, to.id, upstream, to.path, auth.expires)
  })
  return server
}

// ---------------------------------------------------------------- the process

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().on('error', reject)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) })
})

const accepts = (port) => new Promise((resolve) => {
  const s = net.connect({ host: '127.0.0.1', port })
  s.once('connect', () => { s.destroy(); resolve(true) }).once('error', () => resolve(false))
})

/** Start Next.js on a loopback port, then the front door on HOSTNAME:PORT. */
export async function main(nextServer = fileURLToPath(new URL('./next-server.js', import.meta.url)), env = process.env) {
  const port = Number(env.PORT) || 3000
  const host = env.HOSTNAME || '0.0.0.0'
  // A free port, not PORT+1: a second instance on PORT+1 would otherwise collide with this one.
  const innerPort = Number(env.HUB_INNER_PORT) || (await freePort())
  // HUB_BIND_HOST keeps the app's loopback-none guard judging the public address, not the inner 127.0.0.1.
  const child = spawn(process.execPath, [nextServer], {
    stdio: 'inherit',
    env: { ...env, PORT: String(innerPort), HOSTNAME: '127.0.0.1', HUB_BIND_HOST: env.HUB_BIND_HOST || host },
  })
  let server
  let stopping = false
  const stop = (signal) => {
    if (stopping) return
    stopping = true
    server?.close()
    server?.destroyAll()
    child.kill(signal)
    setTimeout(() => child.kill('SIGKILL'), 10_000).unref()
  }
  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))
  process.on('exit', () => child.kill())
  child.on('exit', (code) => process.exit(stopping ? 0 : code || 1))

  while (!(await accepts(innerPort))) {
    if (stopping) return
    await new Promise((r) => setTimeout(r, 50))
  }
  server = createFrontDoor({ inner: { host: '127.0.0.1', port: innerPort }, env })
  server.on('error', (error) => {
    console.error(`live-screens front door: ${error.message}`)
    process.exitCode = 1
    child.kill('SIGTERM')
  })
  server.listen(port, host, () => console.log(`live-screens front door on ${host}:${port}`))
}
