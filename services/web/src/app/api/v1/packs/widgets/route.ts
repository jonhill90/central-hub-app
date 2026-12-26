import { NextResponse } from 'next/server'
import { loadPackWidgets } from '@/lib/hub'
import { call, callDeps, configured } from '@/lib/loop-control'
import type { PackWidgetGroup, PackWidgetsResponse } from '@/lib/studio-presets'

export const dynamic = 'force-dynamic'

/**
 * GET /api/v1/packs/widgets (SPEC-0092 / SPEC-0097)
 * Uses lib/loop-control.ts (LOOP_ENGINE_API_URL + LOOP_ENGINE_API_TOKEN_FILE + redaction + redirect blocking).
 * Falls back cleanly to reading local packs/<id>/pack.json manifests via hub.ts/catalog.ts
 * with honest status='manifest_ready' and measured=false metadata when the backend is unavailable.
 */
export async function GET(): Promise<Response> {
  if (configured(process.env)) {
    try {
      const a = await call('/api/v1/packs/widgets', null, callDeps(process.env, {}), 'GET')
      if (a.body.ok === true && a.body.result && typeof a.body.result === 'object') {
        const data = a.body.result as { packs?: PackWidgetGroup[]; count?: number; widget_count?: number }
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
