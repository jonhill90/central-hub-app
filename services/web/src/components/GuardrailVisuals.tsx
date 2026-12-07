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

const R = 42
const C = 2 * Math.PI * R
/** The ring's inner edge: its radius less half the widest stroke (the arc's 9). */
export const GAUGE_INNER = R - 4.5
/** A bold system-ui glyph's width as a share of its font size, a little over the widest lower-case average. */
export const GLYPH_EM = 0.62

/** Spec 0064: the centre label's lines, font size and baselines, so it never meets the ring's dashes. A label of two
 *  words over 8 characters breaks onto two lines; the font then shrinks (12 down to 8) until each line, centred, sits
 *  inside the ring's inner chord at its own height with 3 units to spare. The share's line goes under it. */
export function gaugeLabel(text: string): { lines: string[]; size: number; ys: number[]; shareY: number } {
  const cut = text.length > 8 ? text.lastIndexOf(' ') : -1
  const lines = cut > 0 ? [text.slice(0, cut), text.slice(cut + 1)] : [text]
  const fits = (size: number) => {
    const ys = lines.length === 1 ? [49] : [45 - size / 2, 45 + size / 2 + 1]
    return lines.every((l, i) => {
      const half = (GLYPH_EM * size * l.length) / 2 + 3
      // The line's top (its cap height above the baseline) is farther from the centre than its baseline when above it.
      const dy = Math.max(Math.abs(ys[i] - 50), Math.abs(ys[i] - 0.75 * size - 50))
      return half * half + dy * dy <= GAUGE_INNER * GAUGE_INNER
    }) ? ys : null
  }
  for (let size = 12; size >= 8; size -= 0.5) {
    const ys = fits(size)
    if (ys) return { lines, size, ys, shareY: Math.round(ys[ys.length - 1] + 13) }
  }
  return { lines, size: 8, ys: lines.length === 1 ? [49] : [41, 50], shareY: 63 }
}

export function SpendGauge({ spent, cap, known }: { spent: string | null; cap: number | null; known: boolean }) {
  const share = known ? spendShare(spent, cap) : null
  const p = share == null ? null : Math.round(share * 100)
  const tone = p == null ? 'unknown' : p >= 90 ? 'hot' : p >= 60 ? 'warm' : 'ok'
  const centre = !known ? 'Unavailable' : spent == null ? 'Not reported' : `$${Number(spent).toFixed(2)}`
  const under = !known ? 'usage not read' : cap == null ? 'no daily cap set' : `of $${cap.toFixed(2)} cap`
  const label = gaugeLabel(centre)
  return (
    <figure className={`spend-gauge g-${tone}`} aria-label={`Spend today ${centre}, ${under}${p == null ? '' : `, ${p}%`}`}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r={R} className="sg-track" />
        {p != null && <circle cx="50" cy="50" r={R} className="sg-arc" strokeDasharray={`${(C * share!).toFixed(1)} ${C.toFixed(1)}`} transform="rotate(-90 50 50)" />}
        <text textAnchor="middle" className="sg-n" style={{ fontSize: label.size }} data-gauge-label={centre}>
          {label.lines.map((l, i) => <tspan key={i} x="50" y={label.ys[i]}>{l}</tspan>)}
        </text>
        <text x="50" y={label.shareY} textAnchor="middle" className="sg-s">{p == null ? '—' : `${p}%`}</text>
      </svg>
      <figcaption className="muted small">{under}</figcaption>
    </figure>
  )
}

export function PolicyGatePictogram() {
  return (
    <svg viewBox="0 -4 260 96" className="gate-pic" role="img" aria-label="A call meets the deny-all policy gate: with a policy that allows it and budget left it goes on, otherwise it is refused">
      <defs>
        <marker id="gate-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="gp-arrowhead" /></marker>
      </defs>
      <rect x="4" y="32" width="56" height="28" rx="6" className="gp-box" />
      <text x="32" y="50" textAnchor="middle" className="gp-t">call</text>
      <path d="M60 46 H96" className="gp-line" markerEnd="url(#gate-arrow)" />
      <path d="M100 14 h40 v20 a20 20 0 0 1 -20 50 a20 20 0 0 1 -20 -50 z" className="gp-shield" />
      <path d="M110 48 l7 7 l13 -15" className="gp-check" />
      {/* Spec 0064: its baseline 6 above the shield's top (y 14), so the descenders of "deny-all gate" clear the line. */}
      <text x="120" y="8" textAnchor="middle" className="gp-t small">deny-all gate</text>
      <path d="M142 38 C170 38 170 22 196 22" className="gp-line ok" markerEnd="url(#gate-arrow)" />
      <path d="M142 56 C170 56 170 70 196 70" className="gp-line no" markerEnd="url(#gate-arrow)" />
      <rect x="198" y="10" width="58" height="24" rx="6" className="gp-box ok" /><text x="227" y="26" textAnchor="middle" className="gp-t">allowed</text>
      <rect x="198" y="58" width="58" height="24" rx="6" className="gp-box no" /><text x="227" y="74" textAnchor="middle" className="gp-t">refused</text>
    </svg>
  )
}
