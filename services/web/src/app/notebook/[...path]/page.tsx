import { notFound } from 'next/navigation'
import { FileText, FolderOpen } from 'lucide-react'
import { hub, NotebookError } from '@/lib/hub'
import { NotebookSearch } from '@/components/NotebookSearch'
import { FolderBody } from '@/components/NotebookList'

export const dynamic = 'force-dynamic'

// Spec 0068 (UI-LAYOUT): the shell's breadcrumb names every folder above a note (lib/nav.ts), so the page has no
// trail of its own; its one h1 carries an icon, laid out as flex like every other page's.
export default async function NotebookPath({ params }: { params: Promise<{ path: string[] }> }) {
  const rel = (await params).path.map(decodeURIComponent).join('/')
  const st = await hub().notebook.state()
  if (!st.connected) notFound()
  try {
    if (rel.endsWith('.md')) {
      const n = await hub().notebook.note(rel)
      return (
        <>
          <div className="wb-page-head"><h1><FileText size={24} aria-hidden="true" /> {n.title}</h1></div>
          {n.description && <p className="needs">{n.description}</p>}
          {n.properties.length > 0 && (
            <details className="nb-props"><summary>Properties</summary>
              <dl>{n.properties.map((p) => (<div key={p.key} style={{ display: 'contents' }}><dt>{p.key}</dt><dd>{p.value}</dd></div>))}</dl>
            </details>
          )}
          <article className="nb-note" dangerouslySetInnerHTML={{ __html: n.html }} />
          <p><small>{n.path}</small></p>
        </>
      )
    }
    const f = await hub().notebook.folder(rel)
    return (<><div className="wb-page-head"><h1><FolderOpen size={24} aria-hidden="true" /> {rel.split('/').pop()}/</h1></div><NotebookSearch /><FolderBody f={f} /></>)
  } catch (e) {
    if (e instanceof NotebookError && (e.status === 404 || e.status === 400)) notFound()
    throw e
  }
}
