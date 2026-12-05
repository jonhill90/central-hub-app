import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0035: today's (UTC) calls, tokens and reported cost from loop-engine's usage ledger, in all and by principal; a
// cost is null when no call reported one, never 0. Any signed-in caller.
export async function GET(req: Request) {
  return respondWorkbench(req, 'usage')
}
