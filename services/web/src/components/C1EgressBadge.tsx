// Spec 0059: a connector's c1 egress verdict as a badge: `Unreachable from c1` (danger) for a system loop-engine's c1
// NetworkPolicy blocks, `Needs egress switch` (warn) for one a chart switch that is still off would let through, and
// nothing for a reachable one, so only the honest bad news takes room. The reason is its title and screen-reader text.
// Spec 0075: `showReachable` (an openai_compatible provider's card) also shows `Reachable from c1`, so a VPS provider
// wired through the vps-egress proxy says so.
import { ShieldCheck, ShieldOff, ToggleLeft } from 'lucide-react'
import { C1_EGRESS_LABELS, type C1Egress } from '@/lib/c1-egress'

export function C1EgressBadge({ egress, showReachable = false }: { egress: C1Egress | undefined; showReachable?: boolean }) {
  if (!egress || (egress.status === 'reachable' && !showReachable)) return null
  const Icon = egress.status === 'unreachable_from_c1' ? ShieldOff : egress.status === 'reachable' ? ShieldCheck : ToggleLeft
  return (
    <span className={`c1-egress ${egress.status}`} title={egress.reason} data-c1-egress={egress.status}>
      <Icon size={12} aria-hidden="true" />{C1_EGRESS_LABELS[egress.status]}<span className="sr-only">: {egress.reason}</span>
    </span>
  )
}
