import Link from 'next/link'
import { notFound } from 'next/navigation'
import { DoorOpen } from 'lucide-react'
import { hub } from '@/lib/hub'
import { StatusBadge } from '@/components/StatusBadge'
import { EmptyStateVisual } from '@/components/EmptyStateVisual'

export const dynamic = 'force-dynamic'

export default async function RoomPage({ params }: { params: Promise<{ room: string }> }) {
  const { room: id } = await params
  const { areas, rooms } = await hub().getCatalog()
  const room = rooms.find((r) => r.id === id)
  if (!room) notFound()
  const area = areas.find((a) => a.id === room.area)!
  const connected = rooms.filter((r) => room.links.includes(r.id) || r.links.includes(room.id))
  return (
    <>
      {/* Spec 0053: the shell's breadcrumb (Central Hub / Catalog / area / room) is the page's only one. */}
      <div className="wb-page-head">
        <h1><DoorOpen size={24} aria-hidden="true" /> {room.name}</h1>
        <p className="muted">{room.summary} In <Link href={`/areas/${area.id}`}>{area.name}</Link>.</p>
      </div>
      <dl>
        <dt>Status</dt><dd><StatusBadge status={room.status} /></dd>
        <dt>Owner</dt><dd>{room.owner}</dd>
        <dt>Docs</dt><dd><a href={room.docs}>{room.docs}</a></dd>
        <dt>Exit path</dt><dd>{room.exit_path}</dd>
      </dl>
      <h2>Connected to</h2>
      {connected.length === 0 ? (
        <EmptyStateVisual compact art="branch" title="Not connected to another room yet"
          text="Neither this room's record nor any other room's lists a link between them." action={{ href: `/areas/${area.id}`, label: `Back to ${area.name}` }} />
      ) : (
        <ul>{connected.map((r) => <li key={r.id}><Link href={`/rooms/${r.id}`}>{r.name}</Link></li>)}</ul>
      )}
    </>
  )
}
