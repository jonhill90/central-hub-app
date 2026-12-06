'use client'
// /harness' Flow Atlas (spec 0051): Harnesses → Loops → Skills → Connectors as an SVG, its edges curved bundles that
// glow when lit. Linked brushing (332): hovering, focusing or picking any node, or a row of the list beside it, lights
// its whole path upstream and downstream and dims the rest; a pick holds until it is picked again or Escape. The model
// and what each column means are flow-atlas.ts's. The motion is CSS only and stops under prefers-reduced-motion.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { ATLAS_COLUMNS, COL_W, NODE_W, ROW_H, atlasPath, type FlowAtlas as Atlas } from '@/lib/flow-atlas'

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export function FlowAtlas({ atlas }: { atlas: Atlas }) {
  const [hover, setHover] = useState<string | null>(null)
  const [pinned, setPinned] = useState<string | null>(null)
  const focus = hover ?? pinned
  const lit = useMemo(() => (focus ? atlasPath(atlas, focus) : null), [atlas, focus])
  const byId = useMemo(() => new Map(atlas.nodes.map((n) => [n.id, n])), [atlas])
  const pick = (id: string) => setPinned((p) => (p === id ? null : id))
  const chosen = pinned ? byId.get(pinned) ?? null : null
  return (
    <section className="card fa" aria-labelledby="fa-h" onKeyDown={(e) => { if (e.key === 'Escape') { setPinned(null); setHover(null) } }}>
      <div className="hx-head">
        <h2 id="fa-h">Harness flow atlas</h2>
        <span className="muted small">{atlas.nodes.length} nodes · {atlas.edges.length} links · hover or pick any node to light its path</span>
      </div>
      <div className="fa-scroll">
        <svg className={`fa-svg${lit ? ' fa-lit' : ''}`} viewBox={`0 0 ${atlas.width} ${atlas.height}`} style={{ minWidth: Math.min(atlas.width, 760) }} role="group" aria-label="Harnesses to loops to skills to connectors">
          {ATLAS_COLUMNS.map((c, i) => (
            <g key={c.id} transform={`translate(${12 + i * COL_W},14)`} className="fa-col">
              <text className="fa-col-h">{c.label}</text>
              <text x={NODE_W} textAnchor="end" className="fa-col-n">{atlas.nodes.filter((n) => n.col === c.id).length}{atlas.hidden[c.id] ? `+${atlas.hidden[c.id]}` : ''}</text>
            </g>
          ))}
          <g className="fa-edges">
            {atlas.edges.map((e) => {
              const on = lit?.edges.has(e.id) ?? false
              return <path key={e.id} d={e.path} className={`fa-edge fa-from-${byId.get(e.from)?.col}${on ? ' on' : ''}${lit && !on ? ' dim' : ''}`}><title>{`${byId.get(e.from)?.label} → ${byId.get(e.to)?.label} (via ${e.via.join(', ')})`}</title></path>
            })}
          </g>
          <g className="fa-nodes">
            {atlas.nodes.map((n) => {
              const on = lit?.nodes.has(n.id) ?? false
              return (
                <g key={n.id} transform={`translate(${n.x},${n.y})`} className={`fa-node fa-${n.col}${on ? ' on' : ''}${lit && !on ? ' dim' : ''}${pinned === n.id ? ' pinned' : ''}`}
                  role="button" tabIndex={0} aria-pressed={pinned === n.id} aria-label={`${n.col} ${n.label}: ${n.detail}, ${n.degree} ${n.degree === 1 ? 'link' : 'links'}`}
                  onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(n.id)} onBlur={() => setHover(null)}
                  onClick={() => pick(n.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(n.id) } }}>
                  <title>{n.detail}</title>
                  <rect width={NODE_W} height={ROW_H - 8} rx={6} className="fa-box" />
                  <circle cx={12} cy={(ROW_H - 8) / 2} r={4} className="fa-pip" />
                  <text x={22} y={(ROW_H - 8) / 2 + 4} className="fa-text">{clip(n.label, 24)}</text>
                </g>
              )
            })}
          </g>
          {ATLAS_COLUMNS.map((c, i) => atlas.empty[c.id] && (
            <foreignObject key={c.id} x={12 + i * COL_W} y={30} width={NODE_W} height={110}>
              <p className="fa-empty">{atlas.empty[c.id]}</p>
            </foreignObject>
          ))}
        </svg>
      </div>
      <div className="fa-lists" aria-label="Atlas nodes by column">
        {ATLAS_COLUMNS.map((c) => (
          <div key={c.id} className="fa-list">
            <h3 className="small">{c.label} <span className="muted">{c.note}</span></h3>
            <ul>
              {atlas.nodes.filter((n) => n.col === c.id).map((n) => (
                <li key={n.id}><button type="button" className={`chip fa-chip${lit?.nodes.has(n.id) ? ' on' : ''}`} aria-pressed={pinned === n.id}
                  onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onClick={() => pick(n.id)}>{n.label}</button></li>
              ))}
              {atlas.empty[c.id] && <li className="muted small">{atlas.empty[c.id]}</li>}
            </ul>
          </div>
        ))}
      </div>
      {chosen && lit && (
        <p className="small fa-pick" role="status"><strong>{chosen.label}</strong> <span className="muted">({chosen.detail})</span>: {lit.nodes.size - 1} linked {lit.nodes.size - 1 === 1 ? 'node' : 'nodes'} on its path.{chosen.href && <> <Link href={chosen.href}>Open</Link></>}</p>
      )}
    </section>
  )
}
