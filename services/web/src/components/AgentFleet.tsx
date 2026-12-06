// /agents' Agent Fleet Studio (spec 0051, bookmarks #6 one scene per agent and #26 fleet cards): one card per workbench
// agent with a small live scene of its status in SVG (a radar sweep while it runs, a heartbeat while paused, an orbit as
// a draft, still rings when idle), its model's brand mark, its box, connectors and skills, and its status pill. The
// starter blueprints fill the New Agent drawer or the box builder and save nothing. StatSheet20 is /agents/[agent]'s
// 20-segment stat sheet (1451). Every animation is CSS, so prefers-reduced-motion stops it (x-agents.css).
import { Box, FileCode2, Plug, Sparkles, Wrench } from 'lucide-react'
import { BrandIcon } from './BrandIcon'
import { SCENE_LABEL, SEGMENTS, fleetCounts, type AgentBlueprint, type BoxBlueprint, type FleetCard, type FleetScene, type StatLine } from '@/lib/agent-fleet'

const CHIP_ICON = { box: Box, connector: Plug, skill: Sparkles, tool: Wrench }

/** The card's scene: 96 by 64, drawn in the agent's status colour. */
export function FleetSceneSvg({ scene }: { scene: FleetScene }) {
  return (
    <svg className={`af-scene af-${scene}`} viewBox="0 0 96 64" role="img" aria-label={SCENE_LABEL[scene]} focusable="false">
      {scene === 'radar' && <>
        {[10, 20, 28].map((r) => <circle key={r} cx="48" cy="32" r={r} className="af-grid" />)}
        <path d="M48 32 L76 32 A28 28 0 0 0 67.8 12.2 Z" className="af-sweep" />
        <circle cx="61" cy="22" r="2" className="af-blip" /><circle cx="34" cy="40" r="1.6" className="af-blip af-b2" />
      </>}
      {scene === 'heartbeat' && <>
        <line x1="4" y1="34" x2="92" y2="34" className="af-grid" />
        <polyline points="4,34 30,34 36,26 42,46 50,14 56,40 62,34 92,34" className="af-ecg" />
        <circle cx="50" cy="14" r="3" className="af-beat" />
      </>}
      {scene === 'orbit' && <>
        <ellipse cx="48" cy="32" rx="30" ry="14" className="af-grid" />
        <circle cx="48" cy="32" r="5" className="af-core" />
        <g className="af-planet"><circle cx="78" cy="32" r="3" /></g>
      </>}
      {scene === 'rings' && <>
        {[6, 13, 20, 27].map((r, i) => <circle key={r} cx="48" cy="32" r={r} className={`af-ring af-r${i}`} />)}
      </>}
    </svg>
  )
}

export function AgentFleetStudio({ cards, selected, onPick }: { cards: FleetCard[]; selected: string | null; onPick: (id: string) => void }) {
  const n = fleetCounts(cards)
  return (
    <section className="af-fleet" aria-label="Agent Fleet Studio">
      <div className="af-head">
        <h2>Agent Fleet Studio</h2>
        <p className="muted small">{cards.length} {cards.length === 1 ? 'agent' : 'agents'} · {n.radar} running · {n.heartbeat} paused · {n.orbit} draft · {n.rings} idle</p>
      </div>
      <ul className="af-grid-cards">
        {cards.map((c) => (
          <li key={c.id}>
            <button type="button" className={`af-card st-${c.status}${c.id === selected ? ' on' : ''}`} aria-pressed={c.id === selected} onClick={() => onPick(c.id)}>
              <FleetSceneSvg scene={c.scene} />
              <span className="af-id">
                <span className="af-mark" aria-hidden="true"><BrandIcon slug={c.slug} size={18} /></span>
                <span className="af-name"><b>{c.name}</b><small className="muted">{c.handle} · {c.model ?? 'no model'}</small></span>
                <span className={`wb-pill st-${c.status}`}><span className="wb-dot" aria-hidden="true" />{c.status}</span>
              </span>
              {c.role && <span className="af-role small muted">{c.role}</span>}
              <span className="af-chips">
                {c.chips.map((ch) => { const Icon = CHIP_ICON[ch.kind]; return <span key={`${ch.kind}:${ch.label}`} className={`af-chip af-c-${ch.kind}`}><Icon size={11} aria-hidden="true" />{ch.label}</span> })}
                {c.more > 0 && <span className="af-chip af-more">+{c.more}</span>}
                {!c.chips.length && <span className="af-chip af-more">nothing attached</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The agent blueprints: always readable; Use Blueprint opens the New Agent drawer filled in, an admin's only. */
export function StarterBlueprints({ blueprints, canWrite, readOnlyTitle, onUse, why }: {
  blueprints: readonly AgentBlueprint[]; canWrite: boolean; readOnlyTitle: string; onUse: (b: AgentBlueprint) => void; why: string
}) {
  return (
    <section className="af-blueprints" aria-label="Starter blueprints">
      <div className="af-head"><h2><FileCode2 size={16} aria-hidden="true" /> Starter blueprints</h2><p className="muted small">{why} A blueprint saves nothing: it fills the New Agent form, and Create is what saves.</p></div>
      <ul className="af-bp-list">
        {blueprints.map((b) => (
          <li key={b.template.id} className="card af-bp">
            <FleetSceneSvg scene="orbit" />
            <b>{b.template.label}</b>
            <small className="muted">{b.template.summary}</small>
            <dl className="af-bp-kv small">
              <div><dt>Skills</dt><dd>{b.skills.join(', ') || 'none'}</dd></div>
              <div><dt>Tools</dt><dd>{b.tools.join(', ') || 'none'}</dd></div>
              <div><dt>Rules</dt><dd>{b.rules}</dd></div>
            </dl>
            <button type="button" className="btn sm af-use" disabled={!canWrite} title={canWrite ? `Fill the New Agent form as ${b.prefill.agent_id}` : readOnlyTitle} onClick={() => onUse(b)}>Use Blueprint</button>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The box builder's built-in starters: Use Blueprint loads one as a new, unsaved template. */
export function BoxBlueprints({ blueprints, onUse }: { blueprints: readonly BoxBlueprint[]; onUse: (b: BoxBlueprint) => void }) {
  return (
    <div className="af-box-bps">
      <h3 className="small">Starter blueprints <span className="muted">built in, not saved</span></h3>
      <ul className="bb-list af-bb-list">
        {blueprints.map((b) => (
          <li key={b.id} className="af-bb-item">
            <span><b>{b.label}</b><small className="muted">{b.summary} · {b.draft.egress_policy.replace(/_/g, ' ')}</small></span>
            <button type="button" className="btn sm" onClick={() => onUse(b)}>Use Blueprint</button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Five measures as 20 segments each (5% a segment), each with the count it comes from, or "unmeasured". */
export function StatSheet20({ lines }: { lines: StatLine[] }) {
  return (
    <section className="card af-stat" aria-label="Stat sheet, 20 segments">
      <h3>Stat sheet <span className="muted small">20 segments, 5% each, from the rows read on this request</span></h3>
      <ul className="af-stat-list">
        {lines.map((l) => (
          <li key={l.key} className={`af-stat-row${l.measured ? '' : ' unmeasured'}`} data-key={l.key}>
            <span className="af-stat-label">{l.label}</span>
            <span className="af-segs" role="img" aria-label={l.measured ? `${l.label}: ${l.segments} of ${SEGMENTS} segments` : `${l.label}: unmeasured`}>
              {Array.from({ length: SEGMENTS }, (_, i) => <i key={i} className={i < l.segments ? 'on' : undefined} style={{ animationDelay: `${i * 35}ms` }} />)}
            </span>
            <strong className="af-stat-n">{l.measured ? `${l.segments}/${SEGMENTS}` : 'unmeasured'}</strong>
            <small className="muted af-stat-basis">{l.basis}</small>
          </li>
        ))}
      </ul>
    </section>
  )
}
