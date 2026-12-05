import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0042: the installed skills and plugins (any signed-in caller), and an install (admins only, from this site).
export async function GET(req: Request) {
  return respondWorkbench(req, 'plugins.list')
}

export async function POST(req: Request) {
  return respondWorkbench(req, 'plugins.create')
}
