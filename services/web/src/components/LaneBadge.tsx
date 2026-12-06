// Spec 0047: the Speed / Lane badge on /connect's provider cards and model rows and /agents' cards: the lane
// (Subscription · acpx, Open-Weight · fast, API) and, when a live call measured it, its latency and tokens a second.
import { Gauge, KeyRound, Zap } from 'lucide-react'
import { LANE_LABELS, LANE_TITLES, speedText, type Lane } from '@/lib/open-weight'

const ICONS: Record<Lane, typeof Zap> = { open_weight_fast: Zap, subscription: KeyRound, api: Gauge }

export function LaneBadge({ lane, latency_ms, tokens_per_sec, compact = false }: { lane: Lane; latency_ms?: number | null; tokens_per_sec?: number | null; compact?: boolean }) {
  const Icon = ICONS[lane]
  const speed = compact ? null : speedText({ latency_ms, tokens_per_sec })
  return (
    <span className={`lane-badge lane-${lane}`} title={LANE_TITLES[lane]} data-lane={lane}>
      <Icon size={12} aria-hidden="true" />{LANE_LABELS[lane]}{speed && <span className="lane-speed">{speed}</span>}
    </span>
  )
}
