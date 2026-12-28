import { NextResponse } from 'next/server'
import { call, callDeps, configured } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

export async function GET() {
  const headers = { 'cache-control': 'no-store' }
  if (configured()) {
    try {
      const a = await call('/api/v1/packs/probe-status', null, callDeps(process.env, {}))
      const probes = (a.body.result as { probes?: unknown[] })?.probes
      if (a.status === 200 && Array.isArray(probes)) return NextResponse.json({ probes }, { headers })
    } catch {
      // An unavailable publisher cannot establish health.
    }
  }
  return NextResponse.json({ probes: [] }, { headers, status: 503 })
}
