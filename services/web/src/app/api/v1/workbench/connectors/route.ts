import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0042: every connector, each with a secret_ref and a masked key_hint and never a key, and its secret_status (any
// signed-in caller); and a new one (admins only, from this site).
export async function GET(req: Request) {
  return respondWorkbench(req, 'connectors.list')
}

export async function POST(req: Request) {
  return respondWorkbench(req, 'connectors.create')
}
