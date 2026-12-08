'use client'
// Spec 0076: /harness' Platform Architecture & Control-Plane overview, in place of spec 0054's radial flow atlas. The C4
// container map runs full width across six lanes (control-plane.ts lays it out), each part a card with its brand mark,
// its technology, whether the hub needs it and its live count; each edge a runtime seam with its protocol on a pill.
// Hovering or focusing a part lights its seams and dims the rest; a click (or Enter) pins it, and the side panel says
// what it does and lists its seams. Beside it on wide screens, under it on narrow ones, the Runtime Seams & API Contract
// Matrix lists every seam (caller, callee, protocol, contract, auth, direction, gate, live state); picking a row lights
// that edge. Tokens only, no dependency: SVG and the theme.
import Link from 'next/link'
import { useMemo, useState, type KeyboardEvent } from 'react'
import { Network, X } from 'lucide-react'
import { controlPlaneModel, litSeams, type CpFacts, type CpState } from '@/lib/control-plane'
import type { BrandSlug } from '@/lib/brand-icons'
import { BrandIcon } from '../BrandIcon'

const BRAND: Partial<Record<string, BrandSlug>> = {
  web: 'nextjs', mcp: 'mcp', le: 'python', openbao: 'openbao', keycloak: 'keycloak', factsdb: 'postgres', github: 'github', vps: 'omniroute',
}
const STATE_LABEL: Record<CpState, string> = { live: 'live', off: 'off', unread: 'not read', static: 'by design' }
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export function PlatformControlPlane({ facts }: { facts: CpFacts }) {
  const m = useMemo(() => controlPlaneModel(facts), [facts])
  const [hover, setHover] = useState<string | null>(null)
  const [node, setNode] = useState<string | null>(null)
  const [seam, setSeam] = useState<string | null>(null)
  const focusNode = hover ?? node
  const lit = litSeams(m, { node: seam ? null : focusNode, seam })
  const near = new Set(m.seams.filter((s) => lit.has(s.id)).flatMap((s) => [s.from, s.to]))
  const active = lit.size > 0
  const picked = node ? m.nodes.find((x) => x.id === node) ?? null : null
  const pickNode = (id: string) => { setSeam(null); setNode((cur) => (cur === id ? null : id)) }
  const keys = (id: string) => (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickNode(id) } else if (e.key === 'Escape') setNode(null) }
  const label = (id: string) => m.nodes.find((x) => x.id === id)?.label ?? id
  return (
    <section className="cp card" aria-labelledby="cp-title" data-testid="harness-control-plane" data-parts={m.nodes.length} data-seams={m.seams.length}>
      <div className="cp-head">
        <h2 id="cp-title"><Network size={20} aria-hidden="true" /> Platform architecture &amp; control plane</h2>
        <p className="muted small">How a request travels: clients, the edge, the hub&apos;s services, the runtime, the stores, and where work runs. Each line is a seam the matrix lists; pick a part or a row to trace it.</p>
        <ul className="cp-legend small" aria-label="Legend">
          <li><span className="cp-sw live" aria-hidden="true" />live in this read</li>
          <li><span className="cp-sw off" aria-hidden="true" />off or gated</li>
          <li><span className="cp-sw unread" aria-hidden="true" />could not be read</li>
          <li><span className="cp-sw opt" aria-hidden="true" />optional (dashed)</li>
        </ul>
      </div>
      <div className="cp-body">
        <div className="cp-stage">
          <svg className={`cp-svg${active ? ' cp-focus' : ''}`} viewBox={`0 0 ${m.width} ${m.height}`} role="group" aria-label="Platform container map" onClick={() => { setNode(null); setSeam(null) }}>
            <defs>
              <marker id="cp-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="cp-arrowhead" /></marker>
            </defs>
            {m.lanes.map((l) => (
              <g key={l.id} className="cp-lane">
                <rect x={l.x} y={6} width={l.w} height={m.height - 12} rx={12} />
                <text x={l.x + l.w / 2} y={26} textAnchor="middle">{l.label}</text>
              </g>
            ))}
            <g className="cp-edges">
              {m.edges.map((e) => (
                <path key={e.id} d={e.path} markerEnd="url(#cp-arrow)" data-seam={e.id}
                  className={`cp-edge s-${e.state}${e.dashed ? ' dashed' : ''}${active ? (lit.has(e.id) ? ' lit' : ' dim') : ''}`} />
              ))}
            </g>
            <g className="cp-nodes">
              {m.nodes.map((x) => {
                const brand = BRAND[x.id]
                return (
                  <g key={x.id} transform={`translate(${x.x},${x.y})`} role="button" tabIndex={0} aria-pressed={node === x.id} data-part={x.id}
                    aria-label={`${x.label}, ${x.tech}${x.stat ? `, ${x.stat}` : ''}, ${x.need}`}
                    className={`cp-node k-${x.kind} n-${x.need} s-${x.state}${node === x.id ? ' sel' : ''}${active && !near.has(x.id) && focusNode !== x.id ? ' dim' : ''}`}
                    onMouseEnter={() => setHover(x.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(x.id)} onBlur={() => setHover(null)}
                    onClick={(ev) => { ev.stopPropagation(); pickNode(x.id) }} onKeyDown={keys(x.id)}>
                    <title>{`${x.label} (${x.tech}). ${x.role}`}</title>
                    <rect width={x.w} height={x.h} rx={10} className="cp-card" />
                    <rect width={4} height={x.h - 16} x={0} y={8} rx={2} className="cp-rail" />
                    {brand ? <g transform="translate(14,12)"><BrandIcon slug={brand} size={20} /></g> : <circle cx={24} cy={22} r={7} className="cp-dot" />}
                    <text x={42} y={27} className="cp-label">{clip(x.label, 17)}</text>
                    <text x={14} y={51} className="cp-tech">{clip(x.tech, 28)}</text>
                    {x.stat && <text x={14} y={71} className="cp-stat">{clip(x.stat, 24)}</text>}
                    <circle cx={x.w - 14} cy={16} r={5} className={`cp-state s-${x.state}`}><title>{STATE_LABEL[x.state]}</title></circle>
                  </g>
                )
              })}
            </g>
            <g className="cp-pills">
              {m.edges.map((e) => (
                <g key={e.id} transform={`translate(${e.lx},${e.ly})`} className={`cp-pill s-${e.state}${active ? (lit.has(e.id) ? ' lit' : ' dim') : ''}`}
                  onClick={(ev) => { ev.stopPropagation(); setNode(null); setSeam((cur) => (cur === e.id ? null : e.id)) }}>
                  <rect x={-e.lw / 2} y={-e.lh / 2} width={e.lw} height={e.lh} rx={9} />
                  <text textAnchor="middle" y={4.5}>{e.label}</text>
                </g>
              ))}
            </g>
          </svg>
        </div>
        <aside className="cp-side" aria-live="polite" aria-label="Part details">
          {picked ? (
            <>
              <div className="cp-side-head">
                <strong>{picked.label}</strong>
                <span className={`pill cp-need n-${picked.need}`}>{picked.need}</span>
                <button type="button" className="tool" aria-label="Close the details" onClick={() => setNode(null)}><X size={15} aria-hidden="true" /></button>
              </div>
              <p className="muted small">{picked.tech}</p>
              <p className="small">{picked.role}</p>
              {picked.stat && <p className="cp-side-stat"><span className={`cp-sw ${picked.state === 'live' ? 'live' : picked.state}`} aria-hidden="true" />{picked.stat}</p>}
              <h3>Seams</h3>
              <ul className="cp-side-seams small">
                {m.seams.filter((s) => s.from === picked.id || s.to === picked.id).map((s) => (
                  <li key={s.id}><button type="button" className="g-jump" onClick={() => setSeam(s.id)}>{label(s.from)} → {label(s.to)}</button> <span className="muted">{s.protocol}</span></li>
                ))}
              </ul>
              {picked.href && <Link className="btn sm" href={picked.href}>Open</Link>}
            </>
          ) : (
            <dl className="cp-kpis">
              <div><dt>Parts</dt><dd>{m.nodes.length}</dd></div>
              <div><dt>Seams</dt><dd>{m.seams.length}</dd></div>
              <div><dt>API ops</dt><dd>{facts.apiOps}</dd></div>
              <div><dt>MCP tools</dt><dd>{facts.mcpTools}</dd></div>
              <div><dt>Loop graphs</dt><dd>{facts.loopGraphs}</dd></div>
              <div><dt>Loop control</dt><dd className={facts.loopControl ? 'ok' : 'muted'}>{facts.loopControl ? 'on' : 'off'}</dd></div>
            </dl>
          )}
        </aside>
      </div>
      <div className="cp-matrix-wrap" data-testid="harness-seam-matrix">
        <h3>Runtime seams &amp; API contract matrix</h3>
        <div className="cp-matrix-scroll">
          <table className="cp-matrix">
            <thead><tr><th scope="col">Seam</th><th scope="col">Protocol</th><th scope="col">Contract</th><th scope="col">Auth</th><th scope="col">Direction</th><th scope="col">Gate</th><th scope="col">Carries</th><th scope="col">State</th></tr></thead>
            <tbody>
              {m.seams.map((s) => (
                <tr key={s.id} data-seam={s.id} className={lit.has(s.id) ? 'lit' : undefined} aria-selected={seam === s.id}
                  onClick={() => { setNode(null); setSeam((cur) => (cur === s.id ? null : s.id)) }}>
                  <th scope="row"><button type="button" className="g-jump" onClick={(e) => { e.stopPropagation(); setNode(null); setSeam((cur) => (cur === s.id ? null : s.id)) }}>{label(s.from)} <span aria-hidden="true">→</span><span className="sr-only"> to </span> {label(s.to)}</button></th>
                  <td>{s.protocol}</td><td>{s.contract}</td><td>{s.auth}</td>
                  <td><span className={`cp-dir d-${s.direction.replace('/', '-')}`}>{s.direction}</span></td>
                  <td>{s.gate}</td><td className="cp-ops">{s.ops}</td>
                  <td><span className={`pill cp-st s-${s.state}`}>{STATE_LABEL[s.state]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

