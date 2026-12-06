'use client'
// Spec 0054 (#38 Harness flow atlas, #1 / #20 Ray hub): the hub's parts round one core, each a panel on a spoke with its
// live count: the loop graphs, hub-mcp's tools, the Hub API's operations, the fact graph, the notebook, the agent boxes,
// the agents and the rooms. Fine rays fan from the core; a spoke an agent used lately (its activity events name that
// part) is lit and its dashes flow. Hovering or focusing a panel highlights its spoke and its row; clicking one filters
// the catalog below to it (or opens its page). A count that could not be read says so, never 0.
import Link from 'next/link'
import { useState } from 'react'
import type { ActivityKind, HubActivityEvent } from '@/lib/hub-activity-stream'
import { IdleNote } from './parts'

export interface AtlasSpoke {
  id: 'graphs' | 'mcp' | 'api' | 'facts' | 'notebook' | 'boxes' | 'agents' | 'rooms'
  label: string; count: number | null; detail: string
  /** The catalog filter a click applies, or the page it opens. */
  filter?: string; href?: string
}
/** Which activity lights which spoke. */
const LIT_BY: Record<AtlasSpoke['id'], readonly ActivityKind[]> = {
  graphs: ['step_started', 'step_completed', 'verdict_recorded', 'paused_ask', 'escalated', 'run_completed', 'search_fan', 'entropy_sample'],
  mcp: ['notebook_read', 'fact_read'], api: ['agent_coordination', 'task_moved'], facts: ['fact_asserted', 'fact_verified', 'fact_contradicted', 'fact_read'],
  notebook: ['notebook_read'], boxes: ['box_started', 'box_command', 'box_stopped'], agents: ['task_claimed', 'task_handoff', 'task_completed', 'agent_coordination'], rooms: [],
}
export const litSpokes = (events: readonly HubActivityEvent[]) => new Set((Object.keys(LIT_BY) as AtlasSpoke['id'][]).filter((id) => events.some((e) => LIT_BY[id].includes(e.kind))))

const W = 620, H = 300, CX = W / 2, CY = H / 2
const rnd = (i: number) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x) }

export function HarnessFlowAtlas({ spokes, events, onFilter, active = null }: { spokes: readonly AtlasSpoke[]; events: readonly HubActivityEvent[]; onFilter?: (filter: string) => void; active?: string | null }) {
  const [hover, setHover] = useState<string | null>(null)
  const lit = litSpokes(events)
  const at = (i: number) => { const a = (i / spokes.length) * Math.PI * 2 - Math.PI / 2; return { x: CX + Math.cos(a) * 236, y: CY + Math.sin(a) * 112 } }
  const focus = hover ?? active
  const pick = (s: AtlasSpoke) => { if (s.filter && onFilter) onFilter(s.filter) }
  return (
    <section className="xr-card" aria-labelledby="xr-atlas-title" data-atlas-lit={lit.size}>
      <div className="xr-head"><h2 id="xr-atlas-title">Harness flow atlas</h2><span className="xr-sub">the hub core and its parts, live counts; a lit spoke had agent activity in this read</span></div>
      <div className="xr-atlas">
        <svg viewBox={`0 0 ${W} ${H}`} className="xr-svg xr-atlas-svg" role="group" aria-label={spokes.map((s) => `${s.label} ${s.count ?? 'not read'}`).join(', ')}>
          {Array.from({ length: 120 }, (_, i) => { const a = rnd(i) * Math.PI * 2, r = 40 + rnd(i + 7) * 210; return <line key={i} x1={CX + Math.cos(a) * 30} y1={CY + Math.sin(a) * 30} x2={CX + Math.cos(a) * r} y2={CY + Math.sin(a) * r * 0.48} className="xr-ray" /> })}
          {spokes.map((s, i) => { const p = at(i), on = lit.has(s.id) || focus === s.id; return <path key={`sp-${s.id}`} d={`M${CX},${CY} Q${(CX + p.x) / 2},${(CY + p.y) / 2 - 18} ${p.x},${p.y}`} className={`xr-spoke${on ? ' on' : ''}${lit.has(s.id) ? ' hub-dash-flow' : ''}${focus && focus !== s.id ? ' xr-dim' : ''}`} data-spoke={s.id} data-lit={lit.has(s.id) || undefined} /> })}
          <circle cx={CX} cy={CY} r={34} className="xr-hubcore" />
          <text x={CX} y={CY - 2} textAnchor="middle" fontWeight="700">Hub</text>
          <text x={CX} y={CY + 13} textAnchor="middle" fontSize="10.5" fill="var(--muted)">core</text>
          {spokes.map((s, i) => {
            const p = at(i), w = 124, h = 42
            const body = (
              <>
                <rect x={p.x - w / 2} y={p.y - h / 2} width={w} height={h} rx={7} className="xr-panel" />
                <text x={p.x - w / 2 + 9} y={p.y - 3} className="xr-n">{s.count === null ? '—' : s.count.toLocaleString('en-US')}</text>
                <text x={p.x - w / 2 + 9} y={p.y + 13} fontSize="11">{s.label}</text>
                {lit.has(s.id) && <circle cx={p.x + w / 2 - 9} cy={p.y - h / 2 + 9} r={3.5} fill="var(--cat-1)" className="hub-beacon" />}
              </>
            )
            const common = { className: `xr-panel-g${focus === s.id ? ' on' : ''}${focus && focus !== s.id ? ' xr-dim' : ''}`, onMouseEnter: () => setHover(s.id), onMouseLeave: () => setHover(null), onFocus: () => setHover(s.id), onBlur: () => setHover(null), 'data-panel': s.id }
            return s.filter && onFilter
              ? <g key={s.id} {...common} role="button" tabIndex={0} aria-pressed={active === s.filter} aria-label={`${s.label}: ${s.count ?? 'not read'}. Filter the catalog`} onClick={() => pick(s)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(s) } }}>{body}</g>
              : s.href ? <a key={s.id} href={s.href} {...common} aria-label={`${s.label}: ${s.count ?? 'not read'}`}>{body}</a> : <g key={s.id} {...common}>{body}</g>
          })}
        </svg>
        <div className="xr-atlas-side">
          <ul className="xr-list">
            {spokes.map((s) => (
              <li key={s.id} onMouseEnter={() => setHover(s.id)} onMouseLeave={() => setHover(null)}>
                {s.filter && onFilter
                  ? <button type="button" aria-pressed={active === s.filter} onClick={() => pick(s)} onFocus={() => setHover(s.id)} onBlur={() => setHover(null)}><strong>{s.count === null ? '—' : s.count.toLocaleString('en-US')}</strong> {s.label} <span className="muted small">{s.detail}</span></button>
                  : s.href ? <Link href={s.href}><strong>{s.count === null ? '—' : s.count.toLocaleString('en-US')}</strong> {s.label} <span className="muted small">{s.detail}</span></Link>
                  : <span><strong>{s.count ?? '—'}</strong> {s.label} <span className="muted small">{s.detail}</span></span>}
              </li>
            ))}
          </ul>
          {!lit.size && <IdleNote>No spoke is lit: no agent ran a loop, read a note, asserted a fact or opened a box in this read.</IdleNote>}
        </div>
      </div>
    </section>
  )
}
