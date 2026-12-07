import Link from 'next/link'
import { FolderTree, Network, NotebookPen } from 'lucide-react'
import { hub } from '@/lib/hub'
import { NotebookSearch } from '@/components/NotebookSearch'
import { FolderBody } from '@/components/NotebookList'
import { NotebookGraph3D } from '@/components/NotebookGraph3D'
import { EmptyStateVisual } from '@/components/EmptyStateVisual'
import { NotebookActivityDeck } from '@/components/interactions/decks'
import { activityView } from '../activity-view'

export const dynamic = 'force-dynamic'

/** Spec 0054: the facts the activity deck reads (runtime facts citing a note); none when the fact graph cannot be read. */
async function factsRead() {
  try {
    const g = await hub().facts.queryGraph({ subject: null, predicate: null, valid_at: null, recorded_at: null, min_trust: null, limit: null })
    return g.available ? g.facts : []
  } catch { return [] }
}

/** Spec 0066: the vault graph, or why there is none. */
async function graphRead() {
  try { return await hub().notebook.graph() } catch (e) { return { connected: false as const, reason: e instanceof Error ? e.message : 'the notebook cannot be read' } }
}

type View = 'graph' | 'folders'
const VIEWS: { id: View; label: string; Icon: typeof Network }[] = [{ id: 'graph', label: '3D graph', Icon: Network }, { id: 'folders', label: 'Folders', Icon: FolderTree }]

// Spec 0010: the notebook's own files. Spec 0053: one header with its icon (the shell's breadcrumb is the only one).
// Spec 0066: two views, as links (no script needed): the whole vault as a 3D graph of its notes and their links (the
// default, in place of spec 0053's orbit card), and the folders.
export default async function Notebook({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const view: View = (await searchParams).view === 'folders' ? 'folders' : 'graph'
  const [st, facts, graph] = await Promise.all([hub().notebook.state(), factsRead(), view === 'graph' ? graphRead() : Promise.resolve(null)])
  // Spec 0054: the notes agents read lately: runtime facts citing a note, and run events naming one.
  const activity = await activityView({ facts, details: 3 })
  const reads = <NotebookActivityDeck initial={activity.events.filter((e) => e.kind === 'notebook_read' || e.kind === 'fact_asserted')} poll={false} now={activity.now} />
  const head = (
    <div className="wb-page-head">
      <h1><NotebookPen size={24} aria-hidden="true" /> Notebook</h1>
      <p className="muted">The agents&apos; notebook, read from its own files: every note and the links between them, and its folders.</p>
    </div>
  )
  const tabs = (
    <nav className="nb-tabs" aria-label="Notebook views">
      {VIEWS.map(({ id, label, Icon }) => (
        <Link key={id} href={id === 'graph' ? '/notebook' : `/notebook?view=${id}`} className="nb-tab" aria-current={view === id ? 'page' : undefined}>
          <Icon size={15} aria-hidden="true" />{label}
        </Link>
      ))}
    </nav>
  )
  const drawing = graph && <NotebookGraph3D graph={graph.connected ? graph : null} reason={graph.connected ? null : graph.reason} />
  if (!st.connected) {
    return (
      <>
        {head}
        {tabs}
        {drawing}
        {reads}
        {view === 'folders' && (
          <EmptyStateVisual art="notebook" title="No notebook is connected"
            text={<>{st.reason}. The platform puts a checkout of the agents&apos; notebook where the app can read it; until then its files are not listed here, and this page shows no link to GitHub instead.</>}
            action={{ href: '/facts', label: 'Explore the fact graph' }} />
        )}
      </>
    )
  }
  const root = view === 'folders' ? await hub().notebook.folder('') : null
  return (
    <>
      {head}
      {tabs}
      {drawing}
      {reads}
      <p>{st.notes.toLocaleString('en-US')} notes, read from the notebook&apos;s own files.{root?.index && <> Start at the <Link href={`/notebook/${root.index}`}>README</Link>.</>}</p>
      <NotebookSearch />
      {root && <FolderBody f={root} />}
      {!root && <p className="muted small"><Link href="/notebook?view=folders">Browse the folders</Link> to read the notes as files.</p>}
    </>
  )
}
