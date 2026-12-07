'use client'
// Spec 0066: the Command Center's first card, in place of spec 0053's orbital hologram: the Systems × Agents live map. The
// six agents in the middle, the hub's core services on the left and the outside world on the right, joined by directed
// flows (systems-map.ts works them out from the loop graphs). Each system carries its live count (loop graphs, hub-mcp's
// tools, the fact graph's facts, the notebook's notes) or how many agents reach it; one that could not be read says
// "Unavailable". Pointing at (or focusing) a node lights it, its flows and its neighbours, dims the rest and says why
// each flow exists. The activity events of this read and the live stream pulse the systems they touched, and the flows
// from the agents that touched them, for PULSE_WINDOW_MS; with no event the map says it is quiet. Plain SVG; the flows
// stop moving under reduced motion (motion.css). Each system links to its page; the three with a brushing key brush it.
// Spec 0070: the line under the map wraps rather than cutting a word, and a phone (640px or narrower, app.css) gets the
// systems and agents as a touch list under the map (sam-touch), each system's count and link a tap target.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { Waypoints } from 'lucide-react'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { MAP_H, MAP_W, NODE_H, NODE_W, edgePath, mapLayout, mapPulse, type SystemsMapModel } from '@/lib/systems-map'
import { CountUp } from './CountUp'

export interface MapStat { label: string; value: number | null; href: string; brush?: string; detail: string }

const AT = mapLayout()
const fmt = (n: number | null) => (n === null ? 'Unavailable' : n.toLocaleString('en-US'))
const ago = (ms: number) => (ms < 60_000 ? 'just now' : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min ago` : ms < 86_400_000 ? `${Math.round(ms / 3_600_000)} h ago` : `${Math.round(ms / 86_400_000)} d ago`)

export function SystemsAgentsMap({ model, events, now, stats = [] }: { model: SystemsMapModel; events: readonly HubActivityEvent[]; now: number; stats?: MapStat[] }) {
  const [spot, setSpot] = useState<string | null>(null)
  const pulse = useMemo(() => mapPulse(events, now, model.nodeAgents), [events, now, model.nodeAgents])
  const live = pulse.recent > 0
  const near = useMemo(() => {
    if (!spot) return null
    const s = new Set<string>([spot])
    for (const e of model.edges) if (e.from === spot || e.to === spot) { s.add(e.from); s.add(e.to) }
    return s
  }, [spot, model.edges])
  const why = spot ? model.edges.filter((e) => e.from === spot || e.to === spot) : []
  const spotLabel = spot ? (model.agents.find((a) => a.id === spot)?.label ?? model.systems.find((s) => s.id === spot)?.label ?? spot) : null
  const label = `${model.agents.length} agents and ${model.systems.length} systems, ${model.edges.length} flows: ${model.systems.map((s) => `${s.label} ${fmt(s.value)} ${s.unit}`).join(', ')}`
  const enter = (id: string) => () => setSpot(id)
  const leave = () => setSpot(null)
  return (
    <section className="card sam" data-testid="home-systems-map" aria-labelledby="sam-title"
      data-agents={model.agents.length} data-systems={model.systems.length} data-edges={model.edges.length} data-pulse={live ? 'live' : pulse.total ? 'read' : 'quiet'}>
      <div className="sam-head">
        <h2 id="sam-title" className="sam-title">Systems × Agents</h2>
        <p className={`sam-status small${live ? ' live' : ''}`} role="status">
          <span className="sam-dot" aria-hidden="true" />
          {live ? <><strong>Live:</strong> {pulse.recent} event{pulse.recent === 1 ? '' : 's'} in the last 15 min</>
            : pulse.total ? <>{pulse.total} event{pulse.total === 1 ? '' : 's'} in this read; none in the last 15 min</>
            : <><strong>Quiet.</strong> No agent touched a system in this read</>}
          {pulse.latest && <span className="muted"> · {pulse.latest.label} ({ago(now - Date.parse(pulse.latest.at))})</span>}
        </p>
      </div>
      <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} className="sam-svg" role="img" aria-label={label} data-spot={spot ?? undefined} onMouseLeave={leave}>
        <defs>
          <marker id="sam-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse" className="sam-arrow">
            <path d="M0 0 L8 4 L0 8 Z" />
          </marker>
          <marker id="sam-arrow-hot" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse" className="sam-arrow hot">
            <path d="M0 0 L8 4 L0 8 Z" />
          </marker>
        </defs>
        <g className="sam-cols" aria-hidden="true">
          <text x={AT['hub-mcp'].x} y={12} textAnchor="middle" className="sam-col">CORE SERVICES</text>
          <text x={AT.builder.x} y={8} textAnchor="middle" className="sam-col">AGENTS</text>
          <text x={AT.github.x} y={12} textAnchor="middle" className="sam-col">OUTSIDE</text>
        </g>
        <g className="sam-edges">
          {model.edges.map((e) => {
            const a = AT[e.from], b = AT[e.to]
            if (!a || !b) return null
            const hot = (pulse.edges.get(e.id) ?? 0) > 0 && live
            const on = !near || e.from === spot || e.to === spot
            return (
              <path key={e.id} d={edgePath(a, b)} className={`sam-edge k-${e.kind}${hot ? ' hot' : ''}${on ? '' : ' dim'}${near && on ? ' lit' : ''}`}
                strokeWidth={+(1 + Math.log2(1 + e.weight) * 0.45).toFixed(2)} markerEnd={`url(#${hot ? 'sam-arrow-hot' : 'sam-arrow'})`} data-edge={e.id}>
                <title>{e.why}</title>
              </path>
            )
          })}
        </g>
        <g className="sam-nodes">
          {model.agents.map((a) => {
            const p = AT[a.id], n = pulse.agents.get(a.id) ?? 0
            return (
              <g key={a.id} className={`sam-node agent${near && !near.has(a.id) ? ' dim' : ''}${n && live ? ' live' : ''}`} transform={`translate(${p.x - NODE_W / 2} ${p.y - NODE_H / 2})`}
                tabIndex={0} role="button" aria-label={`${a.label}: ${a.nodes} nodes in ${a.loops} loops${n ? `, ${n} events in this read` : ''}`} data-node={a.id}
                onMouseEnter={enter(a.id)} onFocus={enter(a.id)} onBlur={leave}>
                <rect width={NODE_W} height={NODE_H} rx="8" className="sam-box" />
                <circle cx="14" cy={NODE_H / 2} r="5" className="sam-pip" />
                <text x="26" y="14" className="sam-label">{a.label}</text>
                <text x="26" y="27" className="sam-sub">{a.nodes} nodes · {a.loops} loops{n ? ` · ${n} ev` : ''}</text>
              </g>
            )
          })}
          {model.systems.map((s) => {
            const p = AT[s.id], n = pulse.systems.get(s.id) ?? 0
            return (
              <Link key={s.id} href={s.href} aria-label={`${s.label}: ${fmt(s.value)} ${s.unit}, ${s.detail}${n ? `; ${n} events in this read` : ''}`}
                onMouseEnter={enter(s.id)} onFocus={enter(s.id)} onBlur={leave}>
                <g className={`sam-node sys s-${s.id}${near && !near.has(s.id) ? ' dim' : ''}${n && live ? ' live' : ''}${s.value === null ? ' absent' : ''}`}
                  transform={`translate(${p.x - NODE_W / 2} ${p.y - NODE_H / 2})`} data-node={s.id} data-brush-for={s.brush} data-brush-key={s.brush}>
                  {n > 0 && live && <rect x="-4" y="-4" width={NODE_W + 8} height={NODE_H + 8} rx="11" className="sam-ring" />}
                  <rect width={NODE_W} height={NODE_H} rx="6" className="sam-box" />
                  <text x="10" y="14" className="sam-label">{s.label}</text>
                  <text x="10" y="27" className="sam-sub">{s.value === null ? 'Unavailable' : <><tspan className="sam-n">{s.value.toLocaleString('en-US')}</tspan> {s.unit}</>}</text>
                  {n > 0 && <text x={NODE_W - 8} y="14" textAnchor="end" className="sam-badge">{n}</text>}
                </g>
              </Link>
            )
          })}
        </g>
      </svg>
      <p className="sam-why small muted" aria-live="polite">
        {spot ? <><strong>{spotLabel}</strong>: {why.slice(0, 4).map((e) => e.why).join(' · ') || 'no flow'}{why.length > 4 ? ` · and ${why.length - 4} more` : ''}</>
          : <>Point at an agent or a system to light its flows. Flows from the {model.graphs} loop graphs ({model.source === 'live' ? 'live from loop-engine' : 'bundled with this build'}).</>}
      </p>
      <div className="sam-touch" aria-label="Systems and agents, as a list">
        <ul className="sam-touch-sys">
          {model.systems.map((s) => (
            <li key={s.id} data-touch={s.id} className={(pulse.systems.get(s.id) ?? 0) > 0 && live ? 'live' : undefined}>
              <Link href={s.href}><b>{s.label}</b> <span className="muted">{s.value === null ? 'Unavailable' : `${s.value.toLocaleString('en-US')} ${s.unit}`}</span></Link>
            </li>
          ))}
        </ul>
        <p className="sam-touch-agents small muted"><strong>{model.agents.length} agents:</strong> {model.agents.map((a) => a.label).join(', ')} · {model.edges.length} flows</p>
      </div>
      {stats.length > 0 && (
        <ul className="sam-stats" aria-label="Live counts">
          {stats.map((c) => <li key={c.label} data-brush-for={c.brush} data-brush-key={c.brush}><Link href={c.href} title={c.detail}><strong>{c.value === null ? 'Unavailable' : <CountUp value={c.value} />}</strong> {c.label}</Link></li>)}
          <li><Link href="/facts" className="sam-explore"><Waypoints size={14} aria-hidden="true" />Explore facts</Link></li>
        </ul>
      )}
    </section>
  )
}
