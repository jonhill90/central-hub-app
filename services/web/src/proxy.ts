import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { isLoopbackHost, loadConfig, loadPluggableAuthConfig } from '@/lib/auth/config'
import { deriveKey } from '@/lib/auth/crypto'
import { localSessionKey } from '@/lib/auth/local'
import { SESSION_COOKIE, decide, pickOrigin } from '@/lib/auth/guard'
import { configured, isControlPost, isGraphGet, isGraphsGet } from '@/lib/loop-control'
import { isWorkbenchPath } from '@/lib/workbench-control'

function hostsWithoutPorts(raw: string | null | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((entry) => {
      if (entry.startsWith('[')) {
        const end = entry.indexOf(']')
        return end >= 0 ? entry.slice(0, end + 1) : entry
      }
      if (entry.indexOf(':') !== entry.lastIndexOf(':')) return entry
      return entry.split(':')[0]
    })
}

// Runs before every page and API route (Next 16 proxy, Node runtime). With HUB_AUTH off it lets everything
// through; with oidc/local it needs a valid session or sends the visitor to sign in; loopback-none fails closed
// on non-loopback hosts unless HUB_ALLOW_INSECURE_NON_LOOPBACK=1. Spec 0007.
export function proxy(req: NextRequest) {
  // Spec 0025: while loop control is off its four POSTs answer 503 from the route, reading no cookie or body. Once it
  // is on they need a session here as well as in the route. Spec 0026: the graph list's GET likewise, spec 0029 one
  // graph's GET, and spec 0035 every workbench path.
  const path = req.nextUrl.pathname
  if ((isControlPost(req.method, path) || isGraphsGet(req.method, path) || isGraphGet(req.method, path) || isWorkbenchPath(path)) && !configured()) return NextResponse.next()
  const cfg = process.env.HUB_AUTH_MODE ? loadPluggableAuthConfig() : loadConfig()
  if (cfg.mode === 'loopback-none' && process.env.HUB_ALLOW_INSECURE_NON_LOOPBACK !== '1') {
    const candidateHosts = [
      ...hostsWithoutPorts(req.headers.get('host')),
      ...hostsWithoutPorts(req.headers.get('x-forwarded-host')),
    ]
    const badHost = candidateHosts.find((h) => !isLoopbackHost(h))
    if (badHost !== undefined) {
      return NextResponse.json(
        { error: `HUB_AUTH_MODE=loopback-none is refused on non-loopback host "${badHost}"` },
        { status: 503 },
      )
    }
  }
  const key = cfg.mode === 'oidc' ? deriveKey(cfg, 'session') : cfg.mode === 'local' ? localSessionKey(cfg) : null
  const d = decide(cfg, key, req.nextUrl.pathname, req.nextUrl.search, req.cookies.get(SESSION_COOKIE)?.value)
  if (d.action === 'allow') return NextResponse.next()
  if (d.action === 'deny') return NextResponse.json({ error: d.message }, { status: d.status })
  const origin = cfg.mode === 'oidc' ? pickOrigin(cfg.origins, req.headers.get('x-forwarded-host') ?? req.headers.get('host')) : req.nextUrl.origin
  return NextResponse.redirect(`${origin}/auth/login?next=${encodeURIComponent(d.next)}`)
}

export const config = { matcher: ['/((?!_next/static|_next/image).*)'] }
