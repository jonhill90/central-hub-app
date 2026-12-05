import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0042: jonhill90/skills at the pinned commit and the plugins beside it, each with whether it is installed and
// enabled. Any signed-in caller.
export async function GET(req: Request) {
  return respondWorkbench(req, 'marketplace')
}
