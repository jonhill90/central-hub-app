import { Compass } from 'lucide-react'
import { KnowledgeNavigator } from '@/components/KnowledgeNavigator'
import { loadNavigatorView } from '@/lib/knowledge-view'

export const dynamic = 'force-dynamic'

// Spec 0134: the Knowledge Navigator over the notebook's markdown notes.
export default async function KnowledgePage() {
  const view = await loadNavigatorView()
  return (
    <>
      <div className="wb-page-head">
        <h1><Compass size={24} aria-hidden="true" /> Knowledge Navigator</h1>
        <p className="muted">Find a note by category, words or tag, then open it, study it or ask about it.</p>
      </div>
      <KnowledgeNavigator {...view} />
    </>
  )
}
