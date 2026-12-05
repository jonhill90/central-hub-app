import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0035: every agent (any signed-in caller), and a new one (admins only, from this site). Off (503, no call) while
// LOOP_ENGINE_API_URL is unset.
export async function GET(req: Request) {
  return respondWorkbench(req, 'agents.list')
}

export async function POST(req: Request) {
  return respondWorkbench(req, 'agents.create')
}
