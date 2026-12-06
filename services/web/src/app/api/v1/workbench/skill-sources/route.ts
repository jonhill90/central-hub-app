import { respondSkillSources } from '@/lib/skill-sources-control'

export const dynamic = 'force-dynamic'

// Spec 0049: the custom marketplace and skill source registry, and a new source (a git marketplace, a plugin repository
// or a custom skill's SKILL.md): admins only (a change also from this site). Never cached.
export async function GET(req: Request) {
  return respondSkillSources(req, 'list')
}

export async function POST(req: Request) {
  return respondSkillSources(req, 'create')
}
