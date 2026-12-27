'use client'
// IA v4 Infrastructure -> Fleet & Hosts (/systems). Single-screen URL-synced ConnectViewSwitcher (?view=fleet|proxmox)
// separating Command Center & Fleet Table from Proxmox Racks & Storage, with client hash-anchor forwarding for legacy
// #sys-boxes-title / #systems-box-builder links -> /systems/sandboxes.
import Link from 'next/link'
import { useEffect } from 'react'
import { ArrowUpRight } from 'lucide-react'
import type { CapabilityQueryResponse } from '@/lib/capability-registry'
import { SYSTEMS_PAGE_VIEWS, parseSystemsPageView, type SystemsPageView } from '@/lib/connect-views'
import type { ProxmoxResource, ProxmoxSnapshot, SnapshotState } from '@/lib/hub'
import type { FleetLive } from '@/lib/live-agents'
import type { FleetRow, HealthTile } from '@/lib/systems-command'
import { BrandIcon } from './BrandIcon'
import { CapabilityRegistryPanel } from './CapabilityRegistryPanel'
import { ConnectViewSwitcher, useUrlSyncedView } from './ConnectViewSwitcher'
import { EmptyStateVisual } from './EmptyStateVisual'
import { SystemsCommandView } from './SystemsCommandView'
import { TrustLedgerCard } from './TrustLedgerCard'

const gib = (b: number | null) => (b == null ? 'unknown' : `${(b / 2 ** 30).toFixed(1)} GiB`)
const pct = (a: number | null, b: number | null) => (a == null || !b ? 'unknown' : `${Math.round((a / b) * 100)}%`)
const cpu = (r: ProxmoxResource) => (r.cpu == null ? 'unknown' : `${Math.round(r.cpu * 100)}%${r.maxcpu ? ` of ${r.maxcpu}` : ''}`)
const up = (s: number | null) => (s == null ? 'unknown' : s >= 86400 ? `${Math.floor(s / 86400)} d` : s >= 3600 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 60)} min`)
const age = (s: number) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`)
const running = (r: ProxmoxResource) => r.status === 'running' || r.status === 'online' || r.status === 'available'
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

export function SystemsPageClient({
  initialView = 'fleet',
  tiles,
  rows,
  live = null,
  proxmox,
  capabilityCount,
  initialCapabilities = null,
}: {
  initialView?: SystemsPageView
  tiles: HealthTile[]
  rows: FleetRow[]
  live?: FleetLive | null
  proxmox: SnapshotState<{ snapshot: ProxmoxSnapshot }>
  capabilityCount?: number
  initialCapabilities?: CapabilityQueryResponse | null
}) {
  const [activeView, setActiveView] = useUrlSyncedView<SystemsPageView>(
    initialView,
    parseSystemsPageView,
    'fleet',
  )

  useEffect(() => {
    if (typeof window === 'undefined') return
    const checkHash = () => {
      const h = window.location.hash.toLowerCase()
      if (h === '#sys-boxes-title' || h === '#systems-box-builder') {
        window.location.replace('/systems/sandboxes')
      } else if (h === '#proxmox') {
        setActiveView('proxmox')
      }
    }
    checkHash()
    window.addEventListener('hashchange', checkHash)
    return () => window.removeEventListener('hashchange', checkHash)
  }, [setActiveView])

  const nodeCount = proxmox.connected
    ? proxmox.snapshot.resources.filter((r) => r.type === 'node').length
    : undefined

  const tabs = SYSTEMS_PAGE_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge: v.id === 'fleet' ? rows.length : v.id === 'proxmox' ? nodeCount : capabilityCount,
  }))

  return (
    <>
      <ConnectViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={setActiveView}
        ariaLabel="Fleet and hosts views"
        idPrefix="sys-pg"
        testId="systems-page-view-switcher"
        trailing={
          <>
            <Link className="btn sm" href="/architecture" data-testid="systems-architecture-link">
              Architecture Map <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
            <Link className="btn sm" href="/systems/sandboxes" data-testid="systems-sandboxes-link">
              Sandboxes &amp; Boxes <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
            <Link className="btn sm" href="/connect/systems" data-testid="systems-integrations-link">
              Service Integrations <ArrowUpRight size={13} aria-hidden="true" />
            </Link>
          </>
        }
      />

      <div
        role="tabpanel"
        id={`sys-pg-panel-${activeView}`}
        aria-labelledby={`sys-pg-tab-${activeView}`}
        className={`cx-view-panel ${activeView === 'fleet' ? 'hub-sf-fill' : 'hub-sf-scroll'}`}
        data-view-panel={activeView}
      >
        {activeView === 'fleet' && (
          <>
            <div style={{ marginBottom: '0.75rem' }}>
              <TrustLedgerCard />
            </div>
            <SystemsCommandView tiles={tiles} rows={rows} live={live} />
          </>
        )}

        {activeView === 'proxmox' && (
          <section id="proxmox" data-testid="systems-proxmox-view" aria-labelledby="sys-proxmox-title">
            <h2 className="sys-h" id="sys-proxmox-title"><BrandIcon slug="proxmox" size={20} /> Proxmox Racks &amp; Storage</h2>
            {!proxmox.connected ? (
              <EmptyStateVisual
                art="rack"
                title="Awaiting live host probe"
                text={<>No Proxmox snapshot has been delivered to this app yet ({proxmox.reason}). Once the platform&apos;s feed writes one, each node shows here as a rack with its guests&apos; CPU, memory and disk.</>}
                action={{ href: '/connect/systems', label: 'Open Service Integrations' }}
              />
            ) : (() => {
              const s = proxmox.snapshot
              const vms = s.resources.filter((r) => r.type === 'qemu' || r.type === 'lxc').sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
              const nodes = s.resources.filter((r) => r.type === 'node')
              const stores = s.resources.filter((r) => r.type === 'storage')
              const rackNames = [...new Set([...nodes.map((n) => n.node || n.name), ...vms.map((v) => v.node)])].filter(Boolean).sort()
              return (
                <>
                  <p>
                    As of <time dateTime={s.generatedAt}>{s.generatedAt.replace('T', ' ').slice(0, 16)} UTC</time> ({age(s.ageSeconds)} ago).
                    {s.stale && <strong> This snapshot is old: the feed may have stopped.</strong>}{' '}
                    {vms.filter(running).length} of {vms.length} guests running.
                    {s.partial && <strong> Partial list (dev token): the feed fell back to a token that sees only the dev VMs.</strong>}
                  </p>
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
          </section>
        )}
        {activeView === 'capabilities' && (
          <CapabilityRegistryPanel initial={initialCapabilities} />
        )}
      </div>
    </>
  )
}
