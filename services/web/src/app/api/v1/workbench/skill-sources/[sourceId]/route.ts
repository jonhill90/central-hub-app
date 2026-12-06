import { respondSkillSources } from '@/lib/skill-sources-control'

export const dynamic = 'force-dynamic'

// Spec 0049: change a skill source (its name, URL, ref, description, SKILL.md or whether it is on), or delete it. Admins
// only, from this site. Never cached.
export async function PATCH(req: Request, { params }: { params: Promise<{ sourceId: string }> }) {
  return respondSkillSources(req, 'update', (await params).sourceId)
}

export async function DELETE(req: Request, { params }: { params: Promise<{ sourceId: string }> }) {
  return respondSkillSources(req, 'delete', (await params).sourceId)
}
