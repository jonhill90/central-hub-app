// Spec 0053: the guardrails panel's two pictures. SpendGauge is today's spend as a ring against the sum of the agents'
// daily USD caps (an arc of an SVG circle); with no cap set or the usage unread, the ring is dashed and says so, never a
// made-up share. PolicyGatePictogram draws the policy gate: every call meets the gate, which is deny-all, and goes on
// only with a policy that allows it and budget left; otherwise it is refused. No hook.

/** The gauge's share 0..1 of the cap, or null when either side is unknown or the cap is not a positive number. */
export function spendShare(spent: string | null | undefined, cap: number | null): number | null {
  const s = spent == null ? NaN : Number(spent)
  if (!Number.isFinite(s) || cap == null || !(cap > 0)) return null
  return Math.min(1, Math.max(0, s / cap))
}

const C = 2 * Math.PI * 42

export function SpendGauge({ spent, cap, known }: { spent: string | null; cap: number | null; known: boolean }) {
  const share = known ? spendShare(spent, cap) : null
  const p = share == null ? null : Math.round(share * 100)
  const tone = p == null ? 'unknown' : p >= 90 ? 'hot' : p >= 60 ? 'warm' : 'ok'
  const centre = !known ? 'Unavailable' : spent == null ? 'Not reported' : `$${Number(spent).toFixed(2)}`
  const under = !known ? 'usage not read' : cap == null ? 'no daily cap set' : `of $${cap.toFixed(2)} cap`
  return (
    <figure className={`spend-gauge g-${tone}`} aria-label={`Spend today ${centre}, ${under}${p == null ? '' : `, ${p}%`}`}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="42" className="sg-track" />
        {p != null && <circle cx="50" cy="50" r="42" className="sg-arc" strokeDasharray={`${(C * share!).toFixed(1)} ${C.toFixed(1)}`} transform="rotate(-90 50 50)" />}
        <text x="50" y="49" textAnchor="middle" className="sg-n">{centre}</text>
        <text x="50" y="63" textAnchor="middle" className="sg-s">{p == null ? '—' : `${p}%`}</text>
      </svg>
      <figcaption className="muted small">{under}</figcaption>
    </figure>
  )
}

export function PolicyGatePictogram() {
  return (
    <svg viewBox="0 0 260 92" className="gate-pic" role="img" aria-label="A call meets the deny-all policy gate: with a policy that allows it and budget left it goes on, otherwise it is refused">
      <defs>
        <marker id="gate-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="gp-arrowhead" /></marker>
      </defs>
      <rect x="4" y="32" width="56" height="28" rx="6" className="gp-box" />
      <text x="32" y="50" textAnchor="middle" className="gp-t">call</text>
      <path d="M60 46 H96" className="gp-line" markerEnd="url(#gate-arrow)" />
      <path d="M100 14 h40 v20 a20 20 0 0 1 -20 50 a20 20 0 0 1 -20 -50 z" className="gp-shield" />
      <path d="M110 48 l7 7 l13 -15" className="gp-check" />
      <text x="120" y="12" textAnchor="middle" className="gp-t small">deny-all gate</text>
      <path d="M142 38 C170 38 170 22 196 22" className="gp-line ok" markerEnd="url(#gate-arrow)" />
      <path d="M142 56 C170 56 170 70 196 70" className="gp-line no" markerEnd="url(#gate-arrow)" />
      <rect x="198" y="10" width="58" height="24" rx="6" className="gp-box ok" /><text x="227" y="26" textAnchor="middle" className="gp-t">allowed</text>
      <rect x="198" y="58" width="58" height="24" rx="6" className="gp-box no" /><text x="227" y="74" textAnchor="middle" className="gp-t">refused</text>
    </svg>
  )
}
