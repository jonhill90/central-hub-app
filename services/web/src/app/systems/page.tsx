import { Server } from 'lucide-react'
import { hub, type ProxmoxResource } from '@/lib/hub'
import { BrandIcon } from '@/components/BrandIcon'
import { EmptyStateVisual } from '@/components/EmptyStateVisual'

export const dynamic = 'force-dynamic'

const gib = (b: number | null) => (b == null ? 'unknown' : `${(b / 2 ** 30).toFixed(1)} GiB`)
const pct = (a: number | null, b: number | null) => (a == null || !b ? 'unknown' : `${Math.round((a / b) * 100)}%`)
const cpu = (r: ProxmoxResource) => (r.cpu == null ? 'unknown' : `${Math.round(r.cpu * 100)}%${r.maxcpu ? ` of ${r.maxcpu}` : ''}`)
const up = (s: number | null) => (s == null ? 'unknown' : s >= 86400 ? `${Math.floor(s / 86400)} d` : s >= 3600 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 60)} min`)
const age = (s: number) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`)
const running = (r: ProxmoxResource) => r.status === 'running' || r.status === 'online' || r.status === 'available'
/** A share 0..1 for a bar, or null when the feed did not say. */
const share = (a: number | null, b: number | null) => (a == null || !b ? null : Math.min(1, Math.max(0, a / b)))

function Table({ rows }: { rows: ProxmoxResource[] }) {
  return (
    <table className="sys-table">
      <thead><tr><th>Name</th><th>Node</th><th>Status</th><th>CPU</th><th>Memory</th><th>Disk</th><th>Up</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td>{r.name}<br /><small>{r.id}</small></td><td>{r.node}</td>
            <td><span className={`pill ${running(r) ? 'ok' : ''}`}>{r.status}</span></td>
            <td>{cpu(r)}</td><td>{gib(r.mem)} of {gib(r.maxmem)} ({pct(r.mem, r.maxmem)})</td><td>{gib(r.disk)} of {gib(r.maxdisk)}</td><td>{up(r.uptime)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/** One utilisation bar: its share filled, or a hatched empty bar saying "unknown". */
function UseBar({ label, value, text }: { label: string; value: number | null; text: string }) {
  const p = value == null ? null : Math.round(value * 100)
  return (
    <div className={`use-bar${p == null ? ' unknown' : p >= 85 ? ' hot' : ''}`}>
      <span className="use-l">{label}</span>
      <span className="use-track" role="img" aria-label={`${label} ${p == null ? 'unknown' : `${p}%`}`}><i style={{ width: `${p ?? 0}%` }} /></span>
      <span className="use-v">{text}</span>
    </div>
  )
}

function HostTile({ r }: { r: ProxmoxResource }) {
  return (
    <article className={`host-tile t-${r.type}${running(r) ? ' up' : ''}`}>
      <div className="host-top">
        <span className={`host-led${running(r) ? ' on' : ''}`} aria-hidden="true" />
        <strong className="host-name" title={r.name}>{r.name}</strong>
        <span className="badge">{r.type === 'node' ? 'node' : r.type === 'lxc' ? 'container' : r.type === 'storage' ? 'storage' : 'VM'}</span>
      </div>
      {r.type !== 'storage' && <UseBar label="CPU" value={r.cpu == null ? null : Math.min(1, r.cpu)} text={cpu(r)} />}
      {r.type !== 'storage' && <UseBar label="RAM" value={share(r.mem, r.maxmem)} text={`${gib(r.mem)} / ${gib(r.maxmem)}`} />}
      <UseBar label="Disk" value={share(r.disk, r.maxdisk)} text={`${gib(r.disk)} / ${gib(r.maxdisk)}`} />
      <small className="muted">{r.status} · up {up(r.uptime)}</small>
    </article>
  )
}

// Spec 0011: what each system reported and when. Spec 0053: a rack per Proxmox node with a tile per guest, each with its
// CPU, memory and disk bars, the tables kept below; with no snapshot, a dashed rack that says it awaits the first probe.
export default async function Systems() {
  const px = await hub().systems.proxmox()
  return (
    <>
      <div className="wb-page-head">
        <h1><Server size={24} aria-hidden="true" /> Systems</h1>
        <p className="muted">A view of what each system reported, with the time it reported it. It shows and never changes anything.</p>
      </div>
      <h2 className="sys-h"><BrandIcon slug="proxmox" size={20} /> Proxmox</h2>
      {!px.connected ? (
        <EmptyStateVisual art="rack" title="Awaiting live host probe"
          text={<>No Proxmox snapshot has been delivered to this app yet ({px.reason}). Once the platform&apos;s feed writes one, each node shows here as a rack with its guests&apos; CPU, memory and disk.</>}
          action={{ href: '/connect/systems', label: 'See Systems & Infrastructure' }} />
      ) : (() => {
        const s = px.snapshot
        const vms = s.resources.filter((r) => r.type === 'qemu' || r.type === 'lxc').sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
        const nodes = s.resources.filter((r) => r.type === 'node')
        const stores = s.resources.filter((r) => r.type === 'storage')
        const rackNames = [...new Set([...nodes.map((n) => n.node || n.name), ...vms.map((v) => v.node)])].filter(Boolean).sort()
        return (
          <>
            <p>As of <time dateTime={s.generatedAt}>{s.generatedAt.replace('T', ' ').slice(0, 16)} UTC</time> ({age(s.ageSeconds)} ago).{s.stale && <strong> This snapshot is old: the feed may have stopped.</strong>}{' '}
              {vms.filter(running).length} of {vms.length} guests running.{s.partial && <strong> Partial list (dev token): the feed fell back to a token that sees only the dev VMs.</strong>}</p>
            <div className="racks">
              {rackNames.map((name) => {
                const node = nodes.find((n) => (n.node || n.name) === name)
                const guests = vms.filter((v) => v.node === name)
                return (
                  <section key={name} className="rack" aria-label={`Node ${name}`}>
                    <h3 className="rack-h">{name} <span className="muted small">{guests.filter(running).length}/{guests.length} running</span></h3>
                    {node && <HostTile r={node} />}
                    <div className="rack-slots">{guests.map((g) => <HostTile key={g.id} r={g} />)}</div>
                    {!guests.length && <p className="muted small">No guest on this node.</p>}
                  </section>
                )
              })}
            </div>
            <details className="sys-tables">
              <summary>Every row as a table</summary>
              {nodes.length > 0 && (<><h3>Nodes</h3><Table rows={nodes} /></>)}
              <h3>Guests</h3>{vms.length ? <Table rows={vms} /> : <p>The snapshot lists no guests.</p>}
              {stores.length > 0 && (<><h3>Storage</h3><Table rows={stores} /></>)}
            </details>
          </>
        )
      })()}
    </>
  )
}
