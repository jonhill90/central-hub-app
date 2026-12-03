import { NextResponse } from 'next/server'
import { RunsError, localHub, parseRunQuery } from '@/lib/hub'

export const dynamic = 'force-dynamic'

// Spec 0022: parameters are checked before the database is looked at; a refused one answers 400, an unreadable database 500.
export async function GET(req: Request) {
  try {
    return NextResponse.json(await localHub.runs.list(parseRunQuery(new URL(req.url).searchParams)))
  } catch (e) {
    if (e instanceof RunsError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
