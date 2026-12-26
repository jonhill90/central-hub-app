import { NextResponse } from 'next/server'
import { loadPackWidgets } from '@/lib/hub'
import type { PackWidgetGroup, PackWidgetsResponse } from '@/lib/studio-presets'

export const dynamic = 'force-dynamic'

/**
 * GET /api/v1/packs/widgets (SPEC-0092 / SPEC-0097)
 * Proxies to loop-engine's GET /api/v1/packs/widgets when LOOP_ENGINE_API_URL is set.
 * Falls back cleanly to reading local packs/<id>/pack.json manifests via hub.ts/catalog.ts
 * with honest status='manifest_ready' and measured=false metadata when the backend is unavailable.
 */
export async function GET(): Promise<Response> {
  const baseUrl = (process.env.LOOP_ENGINE_API_URL || '').trim().replace(/\/+$/, '')
  const token = (process.env.LOOP_ENGINE_API_TOKEN || '').trim()

  if (baseUrl) {
    try {
      const headers: Record<string, string> = { Accept: 'application/json' }
      if (token) headers.Authorization = `Bearer ${token}`
      const res = await fetch(`${baseUrl}/api/v1/packs/widgets`, {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(4000),
      })
      if (res.ok) {
        const data = (await res.json()) as { packs?: PackWidgetGroup[]; count?: number; widget_count?: number }
        if (Array.isArray(data.packs)) {
          const payload: PackWidgetsResponse = {
            available: true,
            source: 'loop-engine',
            packs: data.packs,
            count: typeof data.count === 'number' ? data.count : data.packs.length,
            widget_count:
              typeof data.widget_count === 'number'
                ? data.widget_count
                : data.packs.reduce((sum, p) => sum + (p.widget_count || 0), 0),
          }
          return NextResponse.json(payload, { headers: { 'cache-control': 'no-store' } })
        }
      }
    } catch {
      /* fall through to pack manifests fallback */
    }
  }

  const localPacks = loadPackWidgets()
  if (localPacks) {
    const payload: PackWidgetsResponse = {
      available: true,
      source: 'pack-manifests',
      packs: localPacks,
      count: localPacks.length,
      widget_count: localPacks.reduce((sum, p) => sum + p.widget_count, 0),
    }
    return NextResponse.json(payload, { headers: { 'cache-control': 'no-store' } })
  }

  const empty: PackWidgetsResponse = {
    available: false,
    source: 'unavailable',
    packs: [],
    count: 0,
    widget_count: 0,
  }
  return NextResponse.json(empty, { headers: { 'cache-control': 'no-store' } })
}
