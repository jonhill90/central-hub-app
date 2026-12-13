import { respondReveal } from '@/lib/secret-vault'

export const dynamic = 'force-dynamic'

type Params = { params: Promise<{ namespace: string; slug: string }> }

// Spec 0084: the vault's human-only reveal. A signed-in admin, from this site's own Vault page (a same-origin Origin,
// X-Central-Hub-Action: 1 and X-Central-Hub-Reveal: human), gets one stored value; loop-engine records who and which on
// its change trail. The answer is never cached and nothing here is logged; hub-mcp has no tool that reaches it.
export async function POST(req: Request, { params }: Params) {
  const p = await params
  return respondReveal(req, p.namespace, p.slug)
}
