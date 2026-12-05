import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0035: every model (any signed-in caller), and a new one of a provider that exists (admins only, from this site).
export async function GET(req: Request) {
  return respondWorkbench(req, 'models.list')
}

export async function POST(req: Request) {
  return respondWorkbench(req, 'models.create')
}
