import { respondFacts } from '@/lib/facts-control'

export const dynamic = 'force-dynamic'

// Spec 0041: loop-engine's versioned ontology (any signed-in caller). Off (503, no call) while LOOP_ENGINE_API_URL is
// unset.
export async function GET(req: Request) {
  return respondFacts(req, 'facts.ontology')
}
