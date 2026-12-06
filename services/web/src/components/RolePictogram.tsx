// Spec 0053: an agent's role as a small picture, for its identity header on /agents/<id> and the starter blueprint cards
// on /agents: a planner's branching plan, a reviewer's scales, a builder's stacked blocks, any other agent a bot head.
// Plain SVG in the theme's tokens, decoration only (aria-hidden): the name and role are always written beside it. No hook.
import type { AgentRole } from '@/lib/starter-blueprints'

export type { AgentRole }

/** The role a name or id points to, by its words; anything else is a plain agent. */
export function roleOf(...words: (string | null | undefined)[]): AgentRole {
  const w = words.filter(Boolean).join(' ').toLowerCase()
  if (/\bplan/.test(w)) return 'planner'
  if (/\breview|\bjudge|\baudit/.test(w)) return 'reviewer'
  if (/\bbuild|\bcoder|\bdevelop/.test(w)) return 'builder'
  return 'agent'
}

export function RolePictogram({ role, size = 64 }: { role: AgentRole; size?: number }) {
  return (
    <svg className={`role-pic r-${role}`} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="30" className="rp-disc" />
      <circle cx="32" cy="32" r="30" className="rp-ring" />
      {role === 'planner' && (
        <g className="rp-ink">
          <circle cx="16" cy="32" r="5" className="rp-fill" />
          <path d="M21 32 H30 M30 32 C36 32 36 20 42 20 M30 32 H42 M30 32 C36 32 36 44 42 44" />
          <rect x="42" y="15" width="9" height="9" rx="2" /><rect x="42" y="27.5" width="9" height="9" rx="2" className="rp-fill" /><rect x="42" y="40" width="9" height="9" rx="2" />
        </g>
      )}
      {role === 'reviewer' && (
        <g className="rp-ink">
          <path d="M32 14 V48 M22 50 H42 M16 22 H48" />
          <path d="M16 22 L10 36 H22 Z M48 22 L42 36 H54 Z" className="rp-fill" />
          <circle cx="32" cy="14" r="3" className="rp-fill" />
        </g>
      )}
      {role === 'builder' && (
        <g className="rp-ink">
          <rect x="14" y="38" width="16" height="11" rx="2" className="rp-fill" /><rect x="34" y="38" width="16" height="11" rx="2" />
          <rect x="24" y="25" width="16" height="11" rx="2" />
          <path d="M40 14 L50 24 M45 13 l6 6 -4 4 -6 -6 z" />
        </g>
      )}
      {role === 'agent' && (
        <g className="rp-ink">
          <rect x="17" y="20" width="30" height="24" rx="8" />
          <circle cx="26" cy="32" r="3" className="rp-fill" /><circle cx="38" cy="32" r="3" className="rp-fill" />
          <path d="M32 20 V13 M28 13 H36" />
        </g>
      )}
    </svg>
  )
}
