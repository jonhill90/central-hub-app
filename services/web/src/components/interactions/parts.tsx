// Spec 0054: the small parts every X-research interaction component shares: the verb pill (1436's tag), the live badge
// that says whether the stream is live or recorded, the honest idle note, an agent's cursor (731) and its bot head
// (#26). No hook: each renders on the server and in the browser alike.
import type { ReactNode } from 'react'
import { agentMark, agentTone, verbClass, type ActivityVerb } from '@/lib/hub-activity-stream'
import type { StreamStatus } from '../useHubActivityStream'

export function VerbPill({ verb, children }: { verb: ActivityVerb | 'standing by'; children?: ReactNode }) {
  return <span className={`xr-verb ${verbClass(verb)}`} data-verb={verb}>{verb}{children}</span>
}

const STATUS_TEXT: Record<StreamStatus, string> = { live: 'live', recorded: 'as read', paused: 'paused', error: 'last read kept' }
/** Whether the events shown are polled live, as the server read them, paused (tab hidden) or the last good read. */
export function LiveBadge({ status, count }: { status: StreamStatus; count: number }) {
  return <span className={`xr-live${status === 'live' && count > 0 ? ' on' : ''}`} data-stream={status}><i aria-hidden="true" />{STATUS_TEXT[status]} · {count} {count === 1 ? 'event' : 'events'}</span>
}

/** The honest idle state: what would show here and that nothing has happened yet. */
export function IdleNote({ children }: { children: ReactNode }) {
  return <p className="xr-idle" data-idle="true">{children}</p>
}

/** A small bot head for an agent: its two-letter mark, eyes lit while it works, closed while it sleeps. Spec 0073
 *  (XR-H26): in its agent's own tone (agentTone), its face edged in it even asleep, so no two catalog agents look alike. */
export function BotHead({ agent, awake }: { agent: string; awake: boolean }) {
  const tone = agentTone(agent)
  return (
    <svg viewBox="0 0 26 26" aria-hidden="true" className="xr-bothead" data-agent-tone={tone}>
      <line x1="13" y1="2" x2="13" y2="6" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="13" cy="2.5" r="1.6" fill={awake ? tone : 'var(--muted)'} />
      <rect x="3" y="6" width="20" height="16" rx="5" fill="var(--raised)" stroke={tone} strokeOpacity={awake ? 1 : 0.45} strokeWidth="1.4" />
      {awake ? <><circle cx="9.5" cy="13" r="2" fill="var(--text)" /><circle cx="16.5" cy="13" r="2" fill="var(--text)" /></>
        : <><line x1="7.5" y1="13" x2="11.5" y2="13" stroke="var(--muted)" strokeWidth="1.4" /><line x1="14.5" y1="13" x2="18.5" y2="13" stroke="var(--muted)" strokeWidth="1.4" /></>}
      <text x="13" y="20.5" textAnchor="middle" fontSize="5.5" fontFamily="ui-monospace, monospace" fill="var(--muted)">{agentMark(agent)}</text>
    </svg>
  )
}

/** 731: an agent's cursor: its mark, its name and what it is doing now. */
export function AgentCursor({ agent, verb, target }: { agent: string; verb: ActivityVerb; target: string | null }) {
  return (
    <span className="xr-cursor" data-agent={agent}>
      <span className="xr-cursor-dot" aria-hidden="true">{agentMark(agent)}</span>
      <strong title={agent}>{agent}</strong>
      <VerbPill verb={verb} />
      {target && <code className="small" title={target}>{target.length > 32 ? `${target.slice(0, 31)}…` : target}</code>}
    </span>
  )
}
