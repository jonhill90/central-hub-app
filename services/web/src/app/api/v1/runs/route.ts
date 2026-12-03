import { NextResponse } from 'next/server'
import { RunsError, localHub, parseRunQuery } from '@/lib/hub'
import { respond } from '@/lib/loop-control'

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

// Spec 0025: start a run. Opt-in and admin-only; off (503), cross-site (403), signed out (401) and a viewer (403) make no call.
export async function POST(req: Request) {
  return respond(req, 'start', null)
}
