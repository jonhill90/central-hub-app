import { NextResponse } from 'next/server'
import { FactsError, localHub } from '@/lib/hub'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    return NextResponse.json(await localHub.facts.stats())
  } catch (e) {
    if (e instanceof FactsError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
