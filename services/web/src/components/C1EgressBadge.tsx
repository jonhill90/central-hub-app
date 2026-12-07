// Spec 0059: a connector's c1 egress verdict as a badge: `Unreachable from c1` (danger) for a system loop-engine's c1
// NetworkPolicy blocks, `Needs egress switch` (warn) for one a chart switch that is still off would let through, and
// nothing for a reachable one, so only the honest bad news takes room. The reason is its title and screen-reader text.
import { ShieldOff, ToggleLeft } from 'lucide-react'
import { C1_EGRESS_LABELS, type C1Egress } from '@/lib/c1-egress'

export function C1EgressBadge({ egress }: { egress: C1Egress | undefined }) {
  if (!egress || egress.status === 'reachable') return null
  const Icon = egress.status === 'unreachable_from_c1' ? ShieldOff : ToggleLeft
  return (
    <span className={`c1-egress ${egress.status}`} title={egress.reason} data-c1-egress={egress.status}>
      <Icon size={12} aria-hidden="true" />{C1_EGRESS_LABELS[egress.status]}<span className="sr-only">: {egress.reason}</span>
    </span>
  )
}
