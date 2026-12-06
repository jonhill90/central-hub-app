import { respondBoxTemplates } from '@/lib/box-templates-control'

export const dynamic = 'force-dynamic'

// Spec 0050: change a box template (its name, image, command, bounds, egress or connectors), or delete it. Admins only,
// from this site. Never cached.
export async function PATCH(req: Request, { params }: { params: Promise<{ templateId: string }> }) {
  return respondBoxTemplates(req, 'update', (await params).templateId)
}

export async function DELETE(req: Request, { params }: { params: Promise<{ templateId: string }> }) {
  return respondBoxTemplates(req, 'delete', (await params).templateId)
}
