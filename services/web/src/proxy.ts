import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { loadConfig } from '@/lib/auth/config'
import { deriveKey } from '@/lib/auth/crypto'
import { SESSION_COOKIE, decide, pickOrigin } from '@/lib/auth/guard'
import { configured, isControlPost, isGraphGet, isGraphsGet } from '@/lib/loop-control'
import { isWorkbenchPath } from '@/lib/workbench-control'

// Runs before every page and API route (Next 16 proxy, Node runtime). With HUB_AUTH off it lets everything
// through; with oidc it needs a valid session or sends the visitor to sign in. Spec 0007.
export function proxy(req: NextRequest) {
  // Spec 0025: while loop control is off its four POSTs answer 503 from the route, reading no cookie or body. Once it
  // is on they need a session here as well as in the route. Spec 0026: the graph list's GET likewise, spec 0029 one
  // graph's GET, and spec 0035 every workbench path.
  const path = req.nextUrl.pathname
  if ((isControlPost(req.method, path) || isGraphsGet(req.method, path) || isGraphGet(req.method, path) || isWorkbenchPath(path)) && !configured()) return NextResponse.next()
  const cfg = loadConfig()
  const key = cfg.mode === 'oidc' ? deriveKey(cfg.secret, 'session') : null
  const d = decide(cfg, key, req.nextUrl.pathname, req.nextUrl.search, req.cookies.get(SESSION_COOKIE)?.value)
  if (d.action === 'allow') return NextResponse.next()
  if (d.action === 'deny') return NextResponse.json({ error: d.message }, { status: d.status })
  const origin = cfg.mode === 'oidc' ? pickOrigin(cfg.origins, req.headers.get('x-forwarded-host') ?? req.headers.get('host')) : ''
  return NextResponse.redirect(`${origin}/auth/login?next=${encodeURIComponent(d.next)}`)
}

export const config = { matcher: ['/((?!_next/static|_next/image).*)'] }
