import { respondFacts } from '@/lib/facts-control'

export const dynamic = 'force-dynamic'

// Spec 0041: loop-engine's runtime facts (any signed-in caller; filters subject, predicate, trust_grade,
// include_superseded, limit), and one new fact, checked against the ontology (admins only, from this site; the actor is
// the signed-in person). Off (503, no call) while LOOP_ENGINE_API_URL is unset.
export async function GET(req: Request) {
  return respondFacts(req, 'facts.list')
}

export async function POST(req: Request) {
  return respondFacts(req, 'facts.assert')
}
