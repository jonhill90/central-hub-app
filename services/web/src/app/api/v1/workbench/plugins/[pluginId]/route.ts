import { respondWorkbench } from '@/lib/workbench-control'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ pluginId: string }> }

// Spec 0042: switch an installed skill or plugin on or off (or change its pin), or uninstall it. Admins only, from this
// site. Its id has a ':' (skill:tdd), sent as %3A.
export async function PATCH(req: Request, { params }: Params) {
  return respondWorkbench(req, 'plugins.update', (await params).pluginId)
}

export async function DELETE(req: Request, { params }: Params) {
  return respondWorkbench(req, 'plugins.delete', (await params).pluginId)
}
