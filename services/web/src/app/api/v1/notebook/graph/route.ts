import { NextResponse } from 'next/server'
import { localHub } from '@/lib/hub'

export const dynamic = 'force-dynamic'

// Spec 0066: every note of the notebook and the links between them; 503 with the reason when it is closed or not connected.
export async function GET() {
  const g = await localHub.notebook.graph()
  if (!g.connected) return NextResponse.json({ error: g.reason }, { status: 503 })
  const { connected: _connected, ...graph } = g
  return NextResponse.json(graph)
}
