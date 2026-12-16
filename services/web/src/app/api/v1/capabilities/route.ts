import { NextResponse } from 'next/server'
import { queryCapabilities } from '@/lib/capability-registry'

export const dynamic = 'force-dynamic'

// Read-only ASK-25 Grounded Capability Registry endpoint. Filters by optional ?family=, ?status=, ?std0006=, and ?q=.
// Serves the build-bundled sanitized registry with zero per-request filesystem or network I/O.
export function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  const body = queryCapabilities({
    q: sp.get('q'),
    family: sp.get('family'),
    status: sp.get('status'),
    std0006: sp.get('std0006'),
  })
  return NextResponse.json(body, { headers: { 'cache-control': 'private, max-age=300' } })
}
