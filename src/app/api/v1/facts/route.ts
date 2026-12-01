import { NextResponse } from 'next/server'
import { FactsError, localHub, parseFactQuery } from '@/lib/hub'

export const dynamic = 'force-dynamic'

// Spec 0014: parameters are checked before the graph is looked at; a refused one answers 400, an unreadable graph 500.
export async function GET(req: Request) {
  try {
    return NextResponse.json(await localHub.facts.query(parseFactQuery(new URL(req.url).searchParams)))
  } catch (e) {
    if (e instanceof FactsError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
