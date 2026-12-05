import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ agentId: string }> }

// Spec 0035: one agent (any signed-in caller); a change to it or its deletion (admins only, from this site).
export async function GET(req: Request, { params }: Params) {
  return respondWorkbench(req, 'agents.get', (await params).agentId)
}

export async function PUT(req: Request, { params }: Params) {
  return respondWorkbench(req, 'agents.update', (await params).agentId)
}

export async function DELETE(req: Request, { params }: Params) {
  return respondWorkbench(req, 'agents.delete', (await params).agentId)
}
