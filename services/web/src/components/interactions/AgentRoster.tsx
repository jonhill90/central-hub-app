'use client'

// Spec 0071: the agents' roster and sheet interactions, each drawn from real reads and replayed HubActivityEvents.
//   RosterGrid (ROUTE-AGENTS)     /agents' first screen: one ghost-node card per agent (a sheet, a workbench agent, or a
//                                 starter blueprint not yet activated, dashed): its role picture in a status aura, its
//                                 bot head, model, box, skills, tools and loops, its live activity and its sessions,
//                                 and the jump to its page
//   AgentCursorMark (731, #26)    the agent cursor: an arrow and the agent's name tag that lands on the card or fleet
//                                 row of the agent acting most recently; parked, and saying so, when none is
//   StatSheetI1 (I1, 1451)        I1's layout: a heading with a one-line meaning, the rules, then six rows between two
//                                 rules, each a bold heading over its meaning and 20 squares filling row by row; a row
//                                 the replayed events touched pulses (data-lit)
//   SessionsList (572, XR-M24)    the agent's own runs: status, its node, the verdict badge and the link to the run
//   FleetCards (#26)              the fleet as cards with bot heads, the cursor on the one acting, its sessions
// No hook here: the decks (decks.tsx) pass the live events' projections in.
import Link from 'next/link'
import type { ReactNode } from 'react'
import { ArrowRight, Box, Cpu, Hammer, Repeat, Wrench } from 'lucide-react'
import { SEGMENTS, ago, type AgentScene } from '@/lib/hub-activity-stream'
import { rosterState, type AgentSession, type I1Row, type RosterCard, type RosterState } from '@/lib/agent-roster'
import { AgentAvatar } from '../agent-profiles/AgentAvatar'
import { DataModeToggle, useLiveTelemetry } from '../agent-profiles/useLiveTelemetry'
import { BotHead, IdleNote, VerbPill } from './parts'

const KIND_TEXT: Record<RosterCard['kind'], string> = { sheet: 'agent sheet', workbench: 'workbench agent', blueprint: 'blueprint · not yet activated' }
const STATE_TEXT: Record<RosterState, string> = { working: 'working', waiting: 'waiting on you', asleep: 'asleep', ghost: 'ghost node' }

/** 731: the agent cursor, an arrow with the agent's name tag; `parked` when no agent is acting. */
export function AgentCursorMark({ agent, parked = false }: { agent: string | null; parked?: boolean }) {
  return (
    <span className={`ar-cursor${parked ? ' parked' : ' hub-cursor-glide'}`} data-testid="agent-cursor" data-cursor-on={agent ?? undefined} data-cursor-state={parked ? 'parked' : 'landed'}>
      <svg viewBox="0 0 16 18" aria-hidden="true"><path d="M1 1 L1 15 L5 11 L8 17 L10.5 16 L7.6 10 L13 10 Z" /></svg>
      <span className="ar-cursor-tag">{parked ? 'cursor parked · no agent acting' : agent}</span>
    </span>
  )
}

function Chip({ Icon, children, title }: { Icon: typeof Cpu; children: ReactNode; title?: string }) {
  return <li className="ar-chip" title={title}><Icon size={12} aria-hidden="true" />{children}</li>
}

/** ROUTE-AGENTS: the roster's cards. `scenes` are the replayed events' scenes (attributed to agents), `sessions` each
 *  agent's run count, `cursor` the agent the cursor lands on. */
export function RosterGrid({ cards, scenes, sessions, cursor, now = null }: { cards: readonly RosterCard[]; scenes: readonly AgentScene[]
  sessions: Readonly<Record<string, number>>; cursor: string | null; now?: number | null }) {
  const { mode, setMode, telemetry, loading } = useLiveTelemetry()
  if (!cards.length) return <IdleNote>No agent is known yet: a sheet, a workbench agent or a starter blueprint each gets a card here.</IdleNote>
  const sceneOf = new Map(scenes.map((s) => [s.agent.toLowerCase(), s]))
  const summary = telemetry?.summary
  const isLive = mode === 'live'
  return (
    <>
      <div className="ar-telemetry-bar flex flex-wrap items-center justify-between gap-3" data-testid="roster-telemetry-bar" data-mode={mode}>
        <div className="ar-telemetry-pills flex flex-wrap items-center gap-2.5">
          {isLive ? (
            <>
              <span className={`ar-telemetry-pill px-2.5 py-1${summary?.quotaHeadroomPct != null ? ' is-live' : ' is-unmeasured'}`}>
                Quota headroom: <strong>{summary?.quotaHeadroomPct != null ? `${summary.quotaHeadroomPct}%` : loading ? 'loading' : 'unmeasured'}</strong>
              </span>
              <span className={`ar-telemetry-pill px-2.5 py-1${summary?.activeRexWindows != null ? ' is-live' : ' is-unmeasured'}`}>
                Rex lanes: <strong>{summary?.activeRexWindows != null ? summary.activeRexWindows : loading ? 'loading' : 'unmeasured'}</strong>
              </span>
              <span className={`ar-telemetry-pill px-2.5 py-1${summary?.loopEngineStatus === 'connected' ? ' is-live' : ' is-unmeasured'}`}>
                Loop engine: <strong>{summary?.loopEngineStatus ?? (loading ? 'loading' : 'not connected')}</strong>
              </span>
              <span className="ar-telemetry-pill is-unmeasured px-2.5 py-1">
                Live sources: <strong>{summary ? `${summary.connectedSources}/3` : 'unmeasured'}</strong>
              </span>
            </>
          ) : (
            <span className="ar-telemetry-pill px-2.5 py-1">
              <strong>Dev Mock</strong> · sample preview data
            </span>
          )}
        </div>
        <DataModeToggle mode={mode} onChange={setMode} compact />
      </div>
      <ul className="ar-grid" aria-label="Agent roster">
      {cards.map((c) => {
        const s = sceneOf.get(c.id.toLowerCase()) ?? null
        const state = rosterState(c, s)
        const landed = cursor !== null && cursor.toLowerCase() === c.id.toLowerCase()
        const n = sessions[c.id.toLowerCase()] ?? 0
        const awake = state === 'working' || state === 'waiting'
        return (
          <li key={`${c.kind}:${c.id}`} className={`ar-card s-${state} k-${c.kind} r-${c.role}${landed ? ' landed' : ''}`} data-roster={c.id} data-state={state} data-kind={c.kind} data-sessions={n}>
            <div className="ar-top">
              <span className="ar-node" aria-hidden="true">
                <span className={`ar-aura${awake ? ' hub-beacon' : ''}`} />
                <AgentAvatar agentId={c.id} name={c.name} defaultRole={c.role} size={52} />
                <span className={`ar-bot${awake ? ' hub-step' : ''}`}><BotHead agent={c.id} awake={awake} /></span>
              </span>
              <div className="ar-id">
                <h3><Link href={c.href}>{c.name}</Link></h3>
                <span className="ar-handle">{c.handle}</span>
                <span className={`ar-kind k-${c.kind}`}>{KIND_TEXT[c.kind]}</span>
              </div>
            </div>
            {c.purpose && <p className="ar-purpose">{c.purpose}</p>}
            <ul className="ar-chips" aria-label={`${c.name}: model, box, skills, tools and loops`}>
              <Chip Icon={Cpu} title="Model">{c.model ?? 'no model set'}</Chip>
              <Chip Icon={Box} title="Box">{c.box ?? 'no box'}</Chip>
              <Chip Icon={Hammer} title={c.skills.join(', ')}>{c.skills.length} skill{c.skills.length === 1 ? '' : 's'}</Chip>
              <Chip Icon={Wrench} title={c.tools.join(', ')}>{c.tools.length} tool{c.tools.length === 1 ? '' : 's'}</Chip>
              <Chip Icon={Repeat} title="Loop graphs with a node that runs as it">{c.loops} loop{c.loops === 1 ? '' : 's'}</Chip>
            </ul>
            <div className="ar-pulse" data-pulse={awake ? 'on' : 'off'}>
              <span className={`ar-pulse-dot${awake ? ' hub-beacon' : ''}`} aria-hidden="true" />
              {s && s.count ? <><VerbPill verb={s.verb} /><span className="ar-what">{s.what}{s.at ? ` · ${ago(s.at, now) || s.at.slice(0, 10)}` : ''}</span></>
                : <span className="ar-what muted">{state === 'ghost' ? 'not yet activated: seed it or make it with New Agent' : 'asleep: no activity read yet'}</span>}
            </div>
            <div className="ar-foot">
              <span className="ar-state">{STATE_TEXT[state]} · <b>{n}</b> session{n === 1 ? '' : 's'}</span>
              <Link className="ar-open" href={c.href} aria-label={`Open ${c.name}`}>{c.kind === 'blueprint' ? 'Activate' : 'Open sheet'} <ArrowRight size={14} aria-hidden="true" /></Link>
            </div>
            {landed && <AgentCursorMark agent={c.id} />}
          </li>
        )
      })}
      </ul>
    </>
  )
}

/** I1: the stat sheet. `name` heads it, `meaning` is its one line, `rules` the guardrails under it. */
export function StatSheetI1({ name, meaning, rules, rows, still = false }: { name: string; meaning: string; rules: readonly string[]; rows: readonly I1Row[]; still?: boolean }) {
  const lit = rows.filter((r) => r.lit).length
  return (
    <section className="xr-card i1-sheet" data-testid="agent-stat-sheet" aria-labelledby="i1-title" data-rows={rows.length} data-lit-rows={lit}>
      <header className="i1-head">
        <h2 id="i1-title">Stat sheet · {name}</h2>
        <p className="i1-meaning">{meaning}</p>
        <ul className="i1-rules" aria-label="Rules" data-testid="agent-stat-rules">
          {rules.length ? rules.map((r) => <li key={r}>{r}</li>) : <li className="muted">No rule stated: its sheet leaves the ceiling unknown.</li>}
        </ul>
      </header>
      <dl className="i1-rows">
        {rows.map((r, i) => (
          <div key={r.key} className={`i1-row${r.lit ? ' lit' : ''}`} data-stat={r.key} data-filled={r.filled} data-known={r.known ? 'true' : 'false'} data-lit={r.lit ? 'true' : 'false'}>
            <dt><b>{r.title}</b><small>{r.meaning}</small></dt>
            <dd>
              <span className={`i1-seg${r.known ? '' : ' absent'}${still ? '' : ' fill'}`} role="img" aria-label={`${r.title}: ${r.known ? `${r.filled} of ${SEGMENTS}` : r.value}`} style={{ ['--r' as string]: i }}>
                {Array.from({ length: SEGMENTS }, (_, k) => <i key={k} className={k < r.filled ? 'on' : undefined} style={{ ['--i' as string]: k }} />)}
              </span>
              <span className="i1-val">{r.value}{r.lit && <span className="i1-live">live</span>}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

const VERDICT_TONE: Record<string, string> = { PASS: 'ok', YES: 'ok', FAIL: 'bad', NO: 'bad', BLOCKED: 'warn', ESCALATE: 'warn' }
/** 572 / XR-M24: the agent's sessions, newest first; with none, why. */
export function SessionsList({ sessions, note, now = null }: { sessions: readonly AgentSession[]; note: string; now?: number | null }) {
  return (
    <section className="xr-card ad-sessions" data-testid="agent-sessions" aria-labelledby="ad-sessions-title" data-sessions={sessions.length}>
      <div className="xr-head"><h3 id="ad-sessions-title">Sessions</h3><span className="xr-sub">runs where a node that runs as it settled</span></div>
      {!sessions.length ? <IdleNote>{note}</IdleNote> : (
        <ol className="ad-session-list">
          {sessions.map((s) => (
            <li key={s.runId} data-session={s.runId} data-status={s.status}>
              <span className={`ad-st st-${String(s.status).toLowerCase()}`} aria-hidden="true" />
              <span className="ad-session-main">
                <Link href={s.href}><code>{s.runId}</code></Link>
                <span className="muted small">{s.graphId.replace(/\/v[0-9]+$/, '')} · at <code>{s.node}</code>{s.round > 1 ? ` · round ${s.round}` : ''}</span>
              </span>
              <span className="ad-session-tags">
                <span className={`pill run run-${s.status}`}>{s.status}</span>
                <span className={`ad-verdict v-${VERDICT_TONE[s.verdict ?? ''] ?? 'none'}`} data-verdict={s.verdict ?? 'none'}>{s.verdict ?? 'no verdict'}</span>
                {s.verified && <span className="ad-verdict v-ok" title="Delivered with a receipt">receipt</span>}
                <span className="xr-when">{ago(s.at, now) || s.at.slice(0, 10)}</span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

/** #26: the fleet as cards with bot heads and their sessions; the cursor lands on the one acting most recently. */
export function FleetCards({ scenes, sessions, cursor, self, now = null }: { scenes: readonly AgentScene[]; sessions: Readonly<Record<string, number>>; cursor: string | null; self: string; now?: number | null }) {
  if (!scenes.length) return <IdleNote>No agent in the fleet yet.</IdleNote>
  return (
    <div className="ad-fleet-wrap" data-testid="agent-fleet" data-cursor={cursor ?? 'parked'}>
      <ul className="ad-fleet" aria-label="Fleet">
        {scenes.slice(0, 8).map((s) => {
          const landed = cursor !== null && cursor.toLowerCase() === s.agent.toLowerCase()
          const n = sessions[s.agent.toLowerCase()] ?? 0
          return (
            <li key={s.agent} className={`ad-fleet-card${s.active ? ' on' : ''}${landed ? ' landed' : ''}${s.agent.toLowerCase() === self.toLowerCase() ? ' self' : ''}`} data-fleet={s.agent} data-awake={s.active ? 'true' : 'false'}>
              <span className={s.active ? 'hub-step' : undefined}><BotHead agent={s.agent} awake={s.active} /></span>
              <span className="ad-fleet-name"><strong>{s.agent}</strong><small className="muted">{s.active ? s.what : s.at ? `asleep · ${ago(s.at, now) || s.at.slice(0, 10)}` : 'asleep'}</small></span>
              <span className="ad-fleet-tags">{s.active ? <span className="xr-verb xr-v-running hub-beacon">{s.verb}</span> : <span className="xr-verb xr-v-standing-by">idle</span>}<small className="muted">{n} session{n === 1 ? '' : 's'}</small></span>
              {landed && <AgentCursorMark agent={s.agent} />}
            </li>
          )
        })}
      </ul>
      {cursor === null && <AgentCursorMark agent={null} parked />}
    </div>
  )
}
