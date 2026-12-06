import Link from 'next/link'
import { NotebookPen } from 'lucide-react'
import { hub } from '@/lib/hub'
import { buildNotebookOrbit } from '@/lib/notebook-orbit'
import { NotebookSearch } from '@/components/NotebookSearch'
import { FolderBody } from '@/components/NotebookList'
import { NotebookOrbitCard } from '@/components/NotebookOrbitCard'
import { EmptyStateVisual } from '@/components/EmptyStateVisual'
import { NotebookActivityDeck } from '@/components/interactions/decks'
import { activityView } from '../activity-view'

export const dynamic = 'force-dynamic'

/** Spec 0053: the orbit card's read, the fact graph's graph answer with its default bound; null and why when it fails. */
async function orbitRead() {
  try {
    const g = await hub().facts.queryGraph({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: null })
    if (!g.available) return { orbit: null, note: g.reason, facts: [] }
    return { orbit: buildNotebookOrbit(g.facts, g.entities, g.truncated), note: null, facts: g.facts }
  } catch (e) {
    return { orbit: null, note: e instanceof Error ? e.message : 'the fact graph cannot be read', facts: [] }
  }
}

// Spec 0010: the notebook's own files. Spec 0053: one header with its icon (the shell's breadcrumb is the only one), and
// the orbit card: what of the notebook the fact graph has indexed, by kind, read live.
export default async function Notebook() {
  const [st, read] = await Promise.all([hub().notebook.state(), orbitRead()])
  // Spec 0054: the notes agents read lately: runtime facts citing a note, and run events naming one.
  const activity = await activityView({ facts: read.facts, details: 3 })
  const reads = <NotebookActivityDeck initial={activity.events.filter((e) => e.kind === 'notebook_read' || e.kind === 'fact_asserted')} poll={false} now={activity.now} />
  const head = (
    <div className="wb-page-head">
      <h1><NotebookPen size={24} aria-hidden="true" /> Notebook</h1>
      <p className="muted">The agents&apos; notebook, read from its own files, and what of it the fact graph has indexed.</p>
    </div>
  )
  if (!st.connected) {
    return (
      <>
        {head}
        <NotebookOrbitCard orbit={read.orbit} note={read.note} />
        {reads}
        <EmptyStateVisual art="notebook" title="No notebook is connected"
          text={<>{st.reason}. The platform puts a checkout of the agents&apos; notebook where the app can read it; until then its files are not listed here, and this page shows no link to GitHub instead.</>}
          action={{ href: '/facts', label: 'Explore the fact graph' }} />
      </>
    )
  }
  const root = await hub().notebook.folder('')
  return (
    <>
      {head}
      <NotebookOrbitCard orbit={read.orbit} note={read.note} />
      {reads}
      <p>{st.notes.toLocaleString('en-US')} notes, read from the notebook&apos;s own files.{root.index && <> Start at the <Link href={`/notebook/${root.index}`}>README</Link>.</>}</p>
      <NotebookSearch />
      <FolderBody f={root} />
    </>
  )
}
