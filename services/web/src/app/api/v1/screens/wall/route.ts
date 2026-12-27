import { NextResponse } from 'next/server'
import { probeScreenWall } from '@/lib/screen-wall'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const source = searchParams.get('source')
  const mode = searchParams.get('mode')
  const agent = searchParams.get('agent')
  const payload = await probeScreenWall({ source, mode, agent })
  return NextResponse.json(payload, { status: 200 })
}
