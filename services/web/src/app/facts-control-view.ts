// What /facts reads on the server for its ontology and its Assert Fact button (spec 0041). With LOOP_ENGINE_API_URL
// unset no cookie is read and loop-engine is not called: the bundled ontology, and no button.
import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { configured } from '@/lib/loop-control'
import { loadFactsControl, type FactsControlView } from '@/lib/facts-control'

export async function factsControlView(): Promise<FactsControlView> {
  if (!configured()) return loadFactsControl(() => undefined)
  const jar = await cookies()
  return loadFactsControl(() => jar.get(SESSION_COOKIE)?.value)
}
