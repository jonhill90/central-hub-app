import { NextResponse } from 'next/server'
import { probeSubagentChatFeed } from '@/lib/screen-wall'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url)
  const agent = searchParams.get('agent')
  const payload = await probeSubagentChatFeed({ agent })
  return NextResponse.json(payload, { status: 200 })
}
