'use client'
// SPEC-0132: the delivery pipeline drawn top to bottom, parallel steps side by side, with an inspector for the picked
// step or hand-off. A filter dims what does not match, so the shape stays readable.
import { useState } from 'react'
import {
  PIPELINE_EDGES, PIPELINE_FILTERS, PIPELINE_NODES, criticalSteps, longestChain, matchesFilter,
  type PipelineFilter, type PipelineNode,
} from '@/lib/speed-pipeline-graph'

const WIDTH = 540
const BOX_W = 250
const BOX_H = 46
const ROW = 78
const x = (n: PipelineNode) => WIDTH / 2 + n.column * 137
const y = (n: PipelineNode) => 12 + n.row * ROW
const STATUS_ORDER = ['observed', 'slow', 'missing', 'unmeasured'] as const

export function SpeedPipelineView({ filter, selected, onFilter, onSelect }: {
  filter: PipelineFilter
  selected: string
  onFilter: (f: PipelineFilter) => void
  onSelect: (id: string) => void
}) {
  const byId = new Map(PIPELINE_NODES.map((n) => [n.id, n]))
  const item = byId.get(selected) ?? PIPELINE_EDGES.find((e) => e.id === selected) ?? PIPELINE_NODES[0]
  const chain = longestChain()
  const timed = PIPELINE_NODES.filter((n) => n.time.provenance === 'measured live').length
  const press = (id: string) => ({
    role: 'button',
    tabIndex: 0,
    'aria-pressed': selected === id,
    onClick: () => onSelect(id),
    onKeyDown: (e: { key: string; preventDefault: () => void }) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      onSelect(id)
    },
  })
  const height = 12 + (Math.max(...PIPELINE_NODES.map((n) => n.row)) + 1) * ROW

  return (
    <section className="spg" data-testid="speed-pipeline" aria-label="Delivery pipeline speed graph">
      <div className="spg-bar">
        <div role="group" aria-label="Filter steps" className="spg-filters">
          {PIPELINE_FILTERS.map((f) => (
            <button key={f.id} type="button" data-filter={f.id} className={`hub-chip-btn${filter === f.id ? ' active' : ''}`} aria-pressed={filter === f.id} onClick={() => onFilter(f.id)}>
              {f.label} ({PIPELINE_NODES.filter((n) => matchesFilter(n, f.id)).length})
            </button>
          ))}
        </div>
        <ul className="spg-legend" aria-label="Status legend">
          {STATUS_ORDER.map((s) => (
            <li key={s} data-status={s}><span aria-hidden="true" />{s} ({PIPELINE_NODES.filter((n) => n.status === s).length})</li>
          ))}
        </ul>
      </div>

      <p className="spg-critical hub-card" data-testid="speed-critical-path">
        <strong>Critical path:</strong> longest chain is {chain.length} of {PIPELINE_NODES.length} steps ({chain[0]} to {chain[chain.length - 1]}).
        {' '}{timed} steps have a live timing, so no end-to-end duration is given. P0 on a longest chain:{' '}
        {criticalSteps().filter((id) => byId.get(id)!.severity === 'P0').join(', ') || 'none'}.
      </p>

      <div className="spg-body">
        <div className="hub-card spg-canvas">
          <svg viewBox={`0 0 ${WIDTH} ${height}`} role="group" aria-label="Pipeline steps and hand-offs">
            {PIPELINE_EDGES.map((e) => {
              const a = byId.get(e.from)!
              const b = byId.get(e.to)!
              const mid = (y(a) + BOX_H + y(b)) / 2
              const d = `M ${x(a)} ${y(a) + BOX_H} C ${x(a)} ${mid}, ${x(b)} ${mid}, ${x(b)} ${y(b)}`
              return (
                <g key={e.id} {...press(e.id)} className="spg-edge" data-edge={e.id} data-status={e.status} data-dim={!matchesFilter(e, filter)} aria-label={`${e.id} ${e.label}, ${e.status}, ${e.severity}`}>
                  <path className="spg-hit" d={d} />
                  <path className="spg-line" d={d} />
                  <text x={(x(a) + x(b)) / 2 + 6} y={mid + 3}>{e.id}</text>
                </g>
              )
            })}
            {PIPELINE_NODES.map((n) => (
              <g key={n.id} {...press(n.id)} className="spg-node" data-node={n.id} data-status={n.status} data-dim={!matchesFilter(n, filter)} aria-label={`${n.id} ${n.label}, ${n.status}, ${n.severity}`}>
                <title>{n.label}</title>
                <rect x={x(n) - BOX_W / 2} y={y(n)} width={BOX_W} height={BOX_H} rx={8} />
                <text x={x(n)} y={y(n) + 19} textAnchor="middle">{n.label}</text>
                <text className="spg-sub" x={x(n)} y={y(n) + 35} textAnchor="middle">{n.id}, {n.severity}, {n.status}</text>
              </g>
            ))}
          </svg>
        </div>

        <aside className="hub-card spg-inspector" data-testid="speed-inspector" aria-live="polite">
          <h3>{item.id} {item.label}</h3>
          <dl>
            {'from' in item && <><dt>Hand-off</dt><dd>{item.from} to {item.to}</dd></>}
            <dt>Owner or tool</dt><dd>{item.owner}</dd>
            <dt>Status</dt><dd>{item.status}</dd>
            <dt>Severity (assessment)</dt><dd>{item.severity}</dd>
            <dt>Measured time or budget</dt>
            <dd>{item.time.value ?? 'None'} <span className="spg-badge" data-testid="speed-provenance">{item.time.provenance}</span></dd>
            <dt>Concrete fix</dt><dd>{item.fix}</dd>
            <dt>Evidence</dt><dd>{item.evidence}</dd>
          </dl>
        </aside>
      </div>
    </section>
  )
}

export function SpeedPipelineGraph() {
  const [filter, setFilter] = useState<PipelineFilter>('all')
  const [selected, setSelected] = useState('N01')
  return <SpeedPipelineView filter={filter} selected={selected} onFilter={setFilter} onSelect={setSelected} />
}
