'use client'
// Spec 0077 + Systems v2: /systems' Infrastructure Command Center. Platform health strip (c1, the VPS app host, the
// hypervisor, the edge's DNS and TLS) grouped into Home Lab vs VPS & Edge pillars, each tile with its honesty tag and
// click-to-filter control, and a sortable, filterable fleet table. Everything shown was read on the server
// (systems-command.ts); this component only filters, sorts and opens detail panels, and changes nothing. Spec 0079: the
// c1 tile and the agent rows (agent boxes, acpx workers) carry the live agent sprite while a box runs or a worker is on
// a job; read and idle, it is parked; not read, it is not drawn.
// Design spec fnv1a-7e19f85e 8A (GitHub / Linear feel): a 4-KPI host ribbon across the top (hostKpis: counted from these
// same tiles and rows, never a number of its own), the host tiles folded into one line below it, and the fleet table
// taking the rest of the viewport and scrolling inside.
import Link from 'next/link'
import { useState } from 'react'
import { Activity, ArrowDown, ArrowUp, ArrowUpDown, ArrowUpRight, Filter, Globe, Lock, RotateCcw, Search, X } from 'lucide-react'
import { fleetFacets, type FleetRow, type FleetStatus, type FleetType, type HealthBar, type HealthTile } from '@/lib/systems-command'
import {
  DEFAULT_FLEET_SORT,
  EMPTY_FLEET_VIEW_FILTER,
  INFRA_PILLARS,
  PILLAR_LABEL,
  ariaSortFor,
  countFleetStatuses,
  countPillars,
  hostKpis,
  filterFleetView,
  filterRowsByPillar,
  filterTilesByPillar,
  isFilterActive,
  pillarOfRow,
  rollupTileStates,
  serviceFilterSelection,
  sortFleetNodes,
  tileFilterSelection,
  toggleFleetSort,
  type FleetSort,
  type FleetSortKey,
  type FleetViewFilter,
  type InfraPillar,
} from '@/lib/systems-view-helpers'
import { BrandTile } from './BrandIcon'
import { LiveAgentSprite } from './LiveAgentSprite'
import type { FleetLive } from '@/lib/live-agents'

const STATUS_LABEL: Record<FleetStatus, string> = { up: 'Up', down: 'Down', configured: 'Configured', unknown: 'Unknown' }
const STATUS_ORDER: readonly FleetStatus[] = ['up', 'down', 'configured', 'unknown']

const FLEET_COLUMNS: readonly { key: FleetSortKey; label: string; sticky?: boolean }[] = [
  { key: 'name', label: 'Name', sticky: true },
  { key: 'type', label: 'Type' },
  { key: 'pillar', label: 'Pillar' },
  { key: 'host', label: 'Host' },
  { key: 'status', label: 'Status' },
  { key: 'cpu', label: 'CPU' },
  { key: 'mem', label: 'RAM' },
  { key: 'disk', label: 'Disk' },
  { key: 'source', label: 'Source' },
]

function SortGlyph({ dir }: { dir: 'asc' | 'desc' | null }) {
  if (dir === 'asc') return <ArrowUp size={12} aria-hidden="true" />
  if (dir === 'desc') return <ArrowDown size={12} aria-hidden="true" />
  return <ArrowUpDown size={11} aria-hidden="true" />
}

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

function Tile({
  t,
  live = null,
  focused = false,
  selectedRowId = null,
  onFocusTile,
  onSelectService,
}: {
  t: HealthTile
  live?: FleetLive | null
  focused?: boolean
  selectedRowId?: string | null
  onFocusTile: (id: HealthTile['id']) => void
  onSelectService: (serviceId: string, serviceName: string) => void
}) {
  const agents = t.id === 'c1' && live && live.label !== 'not read' ? live : null
  return (
    <article className={`scc-tile s-${t.state}${focused ? ' focused' : ''}`} data-health={t.id} data-state={t.state}>
      <header className="scc-tile-h">
        {t.brand ? <BrandTile slug={t.brand} /> : <span className="wb-pmono brand-tile" aria-hidden="true"><Globe size={20} /></span>}
        <Link href={t.href} className="scc-tile-name">{t.label}</Link>
        {agents && <span className="scc-live" data-testid="c1-live-agents" data-live={agents.state ? 'true' : 'false'}><LiveAgentSprite state={agents.state} label={`c1 agents: ${agents.label}`} parked size={24} />{agents.label}</span>}
        <span className={`so-badge s-${t.state === 'design' ? 'configured' : t.state}`}><i aria-hidden="true" />{t.badge}</span>
      </header>
      <div className="scc-tile-meta">
        <p className="scc-honesty" data-honesty><Lock size={11} aria-hidden="true" />{t.honesty}</p>
        <button
          type="button"
          className={`scc-tile-focus${focused ? ' on' : ''}`}
          data-tile-filter={t.id}
          aria-pressed={focused}
          aria-label={focused ? `Clear fleet filter for ${t.label}` : `Filter fleet by ${t.label}`}
          onClick={() => onFocusTile(t.id)}
        >
          <Filter size={11} aria-hidden="true" />
          {focused ? 'Focused' : 'Filter fleet'}
        </button>
      </div>
      <p className="scc-sum">{t.summary}</p>
      {t.bars.length > 0 && <div className="scc-bars">{t.bars.map((b) => <Bar key={b.label} b={b} />)}</div>}
      {t.services.length > 0 && (
        <ul className="scc-svcs" aria-label={`${t.label} services`}>
          {t.services.map((s) => {
            const activeSvc = selectedRowId === `vps:${s.id}`
            return (
              <li key={s.id} className={`s-${s.state}${activeSvc ? ' on' : ''}`} data-service={s.id}>
                <button
                  type="button"
                  className="scc-svc-btn"
                  data-service-btn={s.id}
                  aria-pressed={activeSvc}
                  onClick={() => onSelectService(s.id, s.name)}
                >
                  <i aria-hidden="true" />
                  <b>{s.name}</b>
                  <small>{s.role}</small>
                  <span>{s.status}</span>
                </button>
              </li>
            )
          })}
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
  const [f, setF] = useState<FleetViewFilter>(EMPTY_FLEET_VIEW_FILTER)
  const [sort, setSort] = useState<FleetSort>(DEFAULT_FLEET_SORT)
  const [open, setOpen] = useState<string | null>(null)

  const pillarCounts = countPillars(rows)
  const visibleTiles = filterTilesByPillar(tiles, f.pillar)
  const rollup = rollupTileStates(visibleTiles)
  const pillarRows = filterRowsByPillar(rows, f.pillar)
  const facets = fleetFacets(pillarRows)
  const statusCounts = countFleetStatuses(pillarRows)
  const shown = sortFleetNodes(filterFleetView(rows, f), sort)
  const row = shown.find((r) => r.id === open) ?? null
  const active = isFilterActive(f)
  const kpis = hostKpis(tiles, rows)

  const set = (patch: Partial<FleetViewFilter>) => setF((x) => ({ ...x, ...patch }))

  const selectPillar = (pillar: InfraPillar) => {
    setF((x) => ({ ...x, pillar, host: 'all', focusTile: null }))
  }

  const handleFocusTile = (tileId: HealthTile['id']) => {
    if (f.focusTile === tileId) {
      setF(EMPTY_FLEET_VIEW_FILTER)
      return
    }
    const action = tileFilterSelection(tileId, rows)
    setF(action.filter)
    if (action.openRowId) setOpen(action.openRowId)
  }

  const handleSelectService = (serviceId: string, serviceName: string) => {
    const targetId = `vps:${serviceId.toLowerCase()}`
    if (open === targetId && f.focusTile === 'vps') {
      setOpen(null)
      setF(EMPTY_FLEET_VIEW_FILTER)
      return
    }
    const action = serviceFilterSelection(serviceId, rows, serviceName)
    setF(action.filter)
    setOpen(action.openRowId)
  }

  const clearFilters = () => {
    setF(EMPTY_FLEET_VIEW_FILTER)
    setOpen(null)
  }

  return (
    <section id="command-center" className="scc hub-sf-fill" data-testid="systems-command" aria-labelledby="scc-title">
      <div className="scc-head">
        <h2 id="scc-title"><Activity size={18} aria-hidden="true" /> Infrastructure Command Center</h2>
        <span className="muted small">Real reads only: each tile says where its state came from. Nothing here changes a system.</span>
      </div>

      <dl className="scc-kpis" data-testid="systems-kpi-ribbon" aria-label="Host summary">
        {kpis.map((k) => (
          <div key={k.id} className={`scc-kpi s-${k.state}`} data-kpi={k.id} data-state={k.state}>
            <dt><i aria-hidden="true" />{k.label}</dt>
            <dd><b>{k.value}</b><small title={k.detail}>{k.detail}</small></dd>
          </div>
        ))}
      </dl>

      <div className="scc-toolbar">
        <div className="scc-pillars" role="group" aria-label="Infrastructure pillar">
          {INFRA_PILLARS.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`scc-pillar${f.pillar === p.id ? ' on' : ''}`}
              data-pillar-filter={p.id}
              aria-pressed={f.pillar === p.id}
              title={p.description}
              onClick={() => selectPillar(p.id)}
            >
              {p.label} <small>{pillarCounts[p.id]}</small>
            </button>
          ))}
        </div>

        <div className="scc-toolbar-right">
          <div className="scc-rollup" data-testid="systems-rollup" aria-label="Tile status rollup">
            <span className="scc-rollup-item s-live"><i aria-hidden="true" />{rollup.live} live</span>
            <span className="scc-rollup-item s-configured"><i aria-hidden="true" />{rollup.configured} configured</span>
            <span className="scc-rollup-item s-degraded"><i aria-hidden="true" />{rollup.degraded} degraded</span>
            {rollup.design > 0 && <span className="scc-rollup-item s-design"><i aria-hidden="true" />{rollup.design} design</span>}
          </div>
          <Link href="/connect" className="scc-connect-link" data-testid="systems-connect-link">
            Connect Pillars <ArrowUpRight size={13} aria-hidden="true" />
          </Link>
        </div>
      </div>

      <details className="scc-hosts" data-testid="systems-host-tiles">
        <summary>Host tiles <span className="muted small">{visibleTiles.map((t) => t.label).join(' · ')}: honesty tags, services and fleet filters</span></summary>
      <div className="scc-strip" data-testid="platform-health">
        {visibleTiles.map((t) => (
          <Tile
            key={t.id}
            t={t}
            live={live}
            focused={f.focusTile === t.id}
            selectedRowId={open}
            onFocusTile={handleFocusTile}
            onSelectService={handleSelectService}
          />
        ))}
      </div>
      </details>

      <div className="scc-fleet" data-testid="fleet-table">
        <div className="scc-fleet-h">
          <div className="scc-fleet-title">
            <h3>Fleet <span className="wb-count">{shown.length === rows.length ? rows.length : `${shown.length} / ${rows.length}`}</span></h3>
            {f.focusTile && (
              <span className="scc-focus-chip" data-testid="active-tile-focus">
                Tile: {tiles.find((t) => t.id === f.focusTile)?.label ?? f.focusTile}
              </span>
            )}
            {active && (
              <button type="button" className="btn sm scc-clear" data-testid="clear-fleet-filters" onClick={clearFilters}>
                <RotateCcw size={12} aria-hidden="true" /> Clear filters
              </button>
            )}
          </div>
          <div className="scc-filters" role="group" aria-label="Filter the fleet">
            <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Find a guest, node or service…" aria-label="Find in the fleet" /></label>
            <label><span>Host</span><select value={f.host} onChange={(e) => set({ host: e.target.value, focusTile: null })} aria-label="Host">
              <option value="all">All hosts</option>{facets.hosts.map(([h, k]) => <option key={h} value={h}>{h} ({k})</option>)}
            </select></label>
            <label><span>Status</span><select value={f.status} onChange={(e) => set({ status: e.target.value as FleetViewFilter['status'] })} aria-label="Status">
              <option value="all">Any status</option>{facets.statuses.map(([s, k]) => <option key={s} value={s}>{STATUS_LABEL[s]} ({k})</option>)}
            </select></label>
            <div className="scc-types" role="group" aria-label="Type">
              <button type="button" className={`scc-type${f.type === 'all' ? ' on' : ''}`} aria-pressed={f.type === 'all'} onClick={() => set({ type: 'all' })}>All</button>
              {facets.types.map(([t, k]) => <button key={t} type="button" className={`scc-type${f.type === t ? ' on' : ''}`} aria-pressed={f.type === t} data-type={t} onClick={() => set({ type: t as FleetType })}>{t} <small>{k}</small></button>)}
            </div>
          </div>
        </div>

        <div className="scc-status-bar" role="group" aria-label="Quick status filters">
          <button
            type="button"
            className={`scc-status-pill${f.status === 'all' ? ' on' : ''}`}
            data-status-pill="all"
            aria-pressed={f.status === 'all'}
            onClick={() => set({ status: 'all' })}
          >
            All <small>{statusCounts.all}</small>
          </button>
          {STATUS_ORDER.filter((st) => statusCounts[st] > 0 || f.status === st).map((st) => (
            <button
              key={st}
              type="button"
              className={`scc-status-pill st-${st}${f.status === st ? ' on' : ''}`}
              data-status-pill={st}
              aria-pressed={f.status === st}
              onClick={() => set({ status: f.status === st ? 'all' : st })}
            >
              <i aria-hidden="true" />
              {STATUS_LABEL[st]} <small>{statusCounts[st]}</small>
            </button>
          ))}
        </div>

        <div className="scc-fleet-body">
          <div className="scc-table-wrap">
            <table className="scc-table">
              <thead>
                <tr>
                  {FLEET_COLUMNS.map((col) => {
                    const isSorted = sort.key === col.key
                    return (
                      <th
                        key={col.key}
                        scope="col"
                        aria-sort={ariaSortFor(sort, col.key)}
                        className={col.sticky ? 'scc-col-sticky' : undefined}
                      >
                        <button
                          type="button"
                          className={`scc-sort-btn${isSorted ? ' active' : ''}`}
                          data-sort-col={col.key}
                          onClick={() => setSort((cur) => toggleFleetSort(cur, col.key))}
                        >
                          <span>{col.label}</span>
                          <SortGlyph dir={isSorted ? sort.dir : null} />
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const rowPillar = pillarOfRow(r)
                  return (
                    <tr key={r.id} className={`st-${r.status}${open === r.id ? ' on' : ''}`} data-row={r.id}>
                      <td className="scc-col-sticky">
                        <button type="button" className="scc-row-btn" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>{r.name}</button>
                        {r.live !== undefined && <LiveAgentSprite state={r.live ?? null} label={`${r.name}: ${r.live ? 'an agent at work' : 'no agent at work'}`} parked size={20} />}
                      </td>
                      <td><span className="badge">{r.type}</span></td>
                      <td><span className={`scc-pillar-tag p-${rowPillar}`}>{PILLAR_LABEL[rowPillar]}</span></td>
                      <td>{r.host}</td>
                      <td><span className={`scc-st st-${r.status}`}><i aria-hidden="true" />{r.statusLabel}</span></td>
                      <td><Meter v={r.cpu} /></td><td><Meter v={r.mem} /></td><td><Meter v={r.disk} /></td>
                      <td className="muted small">{r.source}</td>
                    </tr>
                  )
                })}
                {shown.length === 0 && <tr><td colSpan={FLEET_COLUMNS.length} className="muted">{rows.length ? 'Nothing matches these filters.' : 'Nothing was read: no feed and no connector.'}</td></tr>}
              </tbody>
            </table>
          </div>
          {row && (
            <aside className="scc-detail" aria-label={`${row.name} details`} data-testid="fleet-detail">
              <header><b>{row.name}</b><span className="badge">{row.type}</span><button type="button" className="tool" aria-label="Close details" onClick={() => setOpen(null)}><X size={14} aria-hidden="true" /></button></header>
              <p>{row.detail}</p>
              <dl>
                <div><dt>Pillar</dt><dd>{PILLAR_LABEL[pillarOfRow(row)]}</dd></div>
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
