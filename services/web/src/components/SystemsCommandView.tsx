'use client'
// Spec 0077: /systems' Infrastructure Command Center. The platform health strip (c1, the VPS app host, the hypervisor,
// the edge's DNS and TLS), each tile with its honesty tag, and the fleet table, filtered by host, status and type or by
// words; a row opens a detail card with its source and quick links to /runs, /connect and /facts. Everything shown was
// read on the server (systems-command.ts); this component only filters and opens, and changes nothing. Spec 0079: the c1
// tile and the agent rows (agent boxes, acpx workers) carry the live agent sprite while a box runs or a worker is on a job;
// read and idle, it is parked; not read, it is not drawn.
import Link from 'next/link'
import { useState } from 'react'
import { Activity, Globe, Lock, Search, X } from 'lucide-react'
import { FLEET_ALL, filterFleet, fleetFacets, type FleetFilter, type FleetRow, type FleetStatus, type FleetType, type HealthBar, type HealthTile } from '@/lib/systems-command'
import { BrandTile } from './BrandIcon'
import { LiveAgentSprite } from './LiveAgentSprite'
import type { FleetLive } from '@/lib/live-agents'

const STATUS_LABEL: Record<FleetStatus, string> = { up: 'Up', down: 'Down', configured: 'Configured', unknown: 'Unknown' }

function Bar({ b }: { b: HealthBar }) {
  const p = b.value == null ? null : Math.round(b.value * 100)
  return (
    <div className={`scc-bar${p == null ? ' unknown' : p >= 85 ? ' hot' : ''}`}>
      <span className="scc-bar-l">{b.label}</span>
      <span className="scc-bar-t" role="img" aria-label={`${b.label} ${p == null ? 'unknown' : `${p}%`}`}><i style={{ width: `${p ?? 0}%` }} /></span>
      <span className="scc-bar-v">{b.text}</span>
    </div>
  )
}

function Tile({ t, live = null }: { t: HealthTile; live?: FleetLive | null }) {
  const agents = t.id === 'c1' && live && live.label !== 'not read' ? live : null
  return (
    <article className={`scc-tile s-${t.state}`} data-health={t.id} data-state={t.state}>
      <header className="scc-tile-h">
        {t.brand ? <BrandTile slug={t.brand} /> : <span className="wb-pmono brand-tile" aria-hidden="true"><Globe size={20} /></span>}
        <Link href={t.href} className="scc-tile-name">{t.label}</Link>
        {agents && <span className="scc-live" data-testid="c1-live-agents" data-live={agents.state ? 'true' : 'false'}><LiveAgentSprite state={agents.state} label={`c1 agents: ${agents.label}`} parked size={24} />{agents.label}</span>}
        <span className={`so-badge s-${t.state === 'design' ? 'configured' : t.state}`}><i aria-hidden="true" />{t.badge}</span>
      </header>
      <p className="scc-honesty" data-honesty><Lock size={11} aria-hidden="true" />{t.honesty}</p>
      <p className="scc-sum">{t.summary}</p>
      {t.bars.length > 0 && <div className="scc-bars">{t.bars.map((b) => <Bar key={b.label} b={b} />)}</div>}
      {t.services.length > 0 && (
        <ul className="scc-svcs" aria-label={`${t.label} services`}>
          {t.services.map((s) => <li key={s.id} className={`s-${s.state}`} data-service={s.id}><i aria-hidden="true" /><b>{s.name}</b><small>{s.role}</small><span>{s.status}</span></li>)}
        </ul>
      )}
      {t.facts.length > 0 && <dl className="scc-facts">{t.facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl>}
      {t.callout && <p className="scc-callout"><span>{t.callout.text}</span> <Link href={t.callout.href}>{t.callout.label} →</Link></p>}
    </article>
  )
}

function Meter({ v }: { v: number | null }) {
  if (v == null) return <span className="muted">—</span>
  const p = Math.round(v * 100)
  return <span className={`scc-meter${p >= 85 ? ' hot' : ''}`} title={`${p}%`}><i style={{ width: `${p}%` }} /><em>{p}%</em></span>
}

export function SystemsCommandView({ tiles, rows, live = null }: { tiles: HealthTile[]; rows: FleetRow[]; live?: FleetLive | null }) {
  const [f, setF] = useState<FleetFilter>(FLEET_ALL)
  const [open, setOpen] = useState<string | null>(null)
  const facets = fleetFacets(rows)
  const shown = filterFleet(rows, f)
  const row = rows.find((r) => r.id === open) ?? null
  const set = (patch: Partial<FleetFilter>) => setF((x) => ({ ...x, ...patch }))
  return (
    <section className="scc" data-testid="systems-command" aria-labelledby="scc-title">
      <div className="scc-head">
        <h2 id="scc-title"><Activity size={18} aria-hidden="true" /> Infrastructure Command Center</h2>
        <span className="muted small">Real reads only: each tile says where its state came from. Nothing here changes a system.</span>
      </div>
      <div className="scc-strip" data-testid="platform-health">{tiles.map((t) => <Tile key={t.id} t={t} live={live} />)}</div>

      <div className="scc-fleet" data-testid="fleet-table">
        <div className="scc-fleet-h">
          <h3>Fleet <span className="wb-count">{shown.length === rows.length ? rows.length : `${shown.length} / ${rows.length}`}</span></h3>
          <div className="scc-filters" role="group" aria-label="Filter the fleet">
            <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Find a guest, node or service…" aria-label="Find in the fleet" /></label>
            <label><span>Host</span><select value={f.host} onChange={(e) => set({ host: e.target.value })} aria-label="Host">
              <option value="all">All hosts</option>{facets.hosts.map(([h, k]) => <option key={h} value={h}>{h} ({k})</option>)}
            </select></label>
            <label><span>Status</span><select value={f.status} onChange={(e) => set({ status: e.target.value as FleetFilter['status'] })} aria-label="Status">
              <option value="all">Any status</option>{facets.statuses.map(([s, k]) => <option key={s} value={s}>{STATUS_LABEL[s]} ({k})</option>)}
            </select></label>
            <div className="scc-types" role="group" aria-label="Type">
              <button type="button" className={`scc-type${f.type === 'all' ? ' on' : ''}`} aria-pressed={f.type === 'all'} onClick={() => set({ type: 'all' })}>All</button>
              {facets.types.map(([t, k]) => <button key={t} type="button" className={`scc-type${f.type === t ? ' on' : ''}`} aria-pressed={f.type === t} data-type={t} onClick={() => set({ type: t as FleetType })}>{t} <small>{k}</small></button>)}
            </div>
          </div>
        </div>
        <div className="scc-fleet-body">
          <div className="scc-table-wrap">
            <table className="scc-table">
              <thead><tr><th>Name</th><th>Type</th><th>Host</th><th>Status</th><th>CPU</th><th>RAM</th><th>Disk</th><th>Source</th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className={`st-${r.status}${open === r.id ? ' on' : ''}`} data-row={r.id}>
                    <td><button type="button" className="scc-row-btn" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{r.name}</button>
                      {r.live !== undefined && <LiveAgentSprite state={r.live ?? null} label={`${r.name}: ${r.live ? 'an agent at work' : 'no agent at work'}`} parked size={20} />}</td>
                    <td><span className="badge">{r.type}</span></td><td>{r.host}</td>
                    <td><span className={`scc-st st-${r.status}`}><i aria-hidden="true" />{r.statusLabel}</span></td>
                    <td><Meter v={r.cpu} /></td><td><Meter v={r.mem} /></td><td><Meter v={r.disk} /></td>
                    <td className="muted small">{r.source}</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={8} className="muted">{rows.length ? 'Nothing matches these filters.' : 'Nothing was read: no feed and no connector.'}</td></tr>}
              </tbody>
            </table>
          </div>
          {row && (
            <aside className="scc-detail" aria-label={`${row.name} details`} data-testid="fleet-detail">
              <header><b>{row.name}</b><span className="badge">{row.type}</span><button type="button" className="tool" aria-label="Close details" onClick={() => setOpen(null)}><X size={14} aria-hidden="true" /></button></header>
              <p>{row.detail}</p>
              <dl>
                <div><dt>Host</dt><dd>{row.host}</dd></div>
                <div><dt>Status</dt><dd>{row.statusLabel}</dd></div>
                <div><dt>Metrics</dt><dd>{row.metrics}</dd></div>
                <div><dt>Source</dt><dd>{row.source}</dd></div>
              </dl>
              <nav className="scc-links" aria-label="Quick links">
                <Link className="btn sm" href={row.href}>Open</Link>
                <Link className="btn sm" href="/runs">Runs</Link>
                <Link className="btn sm" href="/connect/systems">Connect</Link>
                <Link className="btn sm" href="/facts">Facts</Link>
              </nav>
            </aside>
          )}
        </div>
      </div>
    </section>
  )
}
