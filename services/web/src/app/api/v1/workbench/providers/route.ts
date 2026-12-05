import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

// Spec 0035: every model provider, each with a secret_ref and a masked key_hint and never a key (any signed-in caller),
// and a new one (admins only, from this site).
export async function GET(req: Request) {
  return respondWorkbench(req, 'providers.list')
}

export async function POST(req: Request) {
  return respondWorkbench(req, 'providers.create')
}
