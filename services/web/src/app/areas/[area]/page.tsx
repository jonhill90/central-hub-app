import Link from 'next/link'
import { notFound } from 'next/navigation'
import { DoorOpen, MapPinned } from 'lucide-react'
import { hub } from '@/lib/hub'
import { StatusBadge } from '@/components/StatusBadge'
import { EmptyStateVisual } from '@/components/EmptyStateVisual'

export const dynamic = 'force-dynamic'

export default async function AreaPage({ params }: { params: Promise<{ area: string }> }) {
  const { area: id } = await params
  const { areas, rooms } = await hub().getCatalog()
  const area = areas.find((a) => a.id === id)
  if (!area) notFound()
  const mine = rooms.filter((r) => r.area === id)
  // Spec 0053: the shell's breadcrumb (Central Hub / Catalog / area) is the page's only one; an area with no room says so.
  return (
    <>
      <div className="wb-page-head">
        <h1><MapPinned size={24} aria-hidden="true" /> {area.name}</h1>
        <p className="muted">{area.summary}</p>
      </div>
      <dl>
        <dt>Status</dt><dd><StatusBadge status={area.status} /></dd>
        <dt>Owner</dt><dd>{area.owner}</dd>
        <dt>Docs</dt><dd><a href={area.docs}>{area.docs}</a></dd>
        <dt>Exit path</dt><dd>{area.exit_path}</dd>
      </dl>
      <h2>Rooms</h2>
      {mine.length === 0 ? (
        <EmptyStateVisual compact art="branch" title="No room in this area yet"
          text="The catalog names this area but no room under it. A room appears here once its record lists this area." action={{ href: '/harness', label: 'See the whole catalog' }} />
      ) : (
      <div className="grid">
        {mine.map((r) => (
          <article className="card" key={r.id}>
            <div className="head"><span className="icon-box"><DoorOpen size={20} aria-hidden="true" /></span><h3><Link href={`/rooms/${r.id}`}>{r.name}</Link></h3></div>
            <p>{r.summary}</p>
            <StatusBadge status={r.status} />
          </article>
        ))}
      </div>
      )}
    </>
  )
}
