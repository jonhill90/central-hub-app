import { NextResponse } from 'next/server'
import { RunsError, localHub } from '@/lib/hub'

export const dynamic = 'force-dynamic'

// Spec 0022: the runId is checked before the database is looked at (400); no such run is 404, an unreadable database 500.
export async function GET(req: Request, { params }: { params: Promise<{ runId: string }> }) {
  try {
    if (new URL(req.url).search !== '') throw new RunsError(400, 'this path takes no parameters')
    return NextResponse.json(await localHub.runs.get((await params).runId))
  } catch (e) {
    if (e instanceof RunsError) return NextResponse.json({ error: e.message }, { status: e.status })
    throw e
  }
}
