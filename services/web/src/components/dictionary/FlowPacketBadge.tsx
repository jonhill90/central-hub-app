'use client'
// Spec 0098: LinkedIn-style compact animated SVG/CSS packet-flow visual badge for dictionary table rows
// and detail previews. Uses CSS variables only (zero hex literals) and respects prefers-reduced-motion.
import type { VisualFamily } from '@/lib/dictionary-visual-engine'

const ACCENT_CLASS: Record<string, string> = {
  network_packet: 'fpb-net',
  protocol_handshake: 'fpb-net',
  pipeline_flow: 'fpb-pipe',
  agent_orchestration: 'fpb-agent',
  x_research_motion: 'fpb-agent',
  graph_topology: 'fpb-graph',
  ontology_hierarchy: 'fpb-graph',
  memory_retrieval: 'fpb-mem',
  data_structure: 'fpb-mem',
  security_boundary: 'fpb-sec',
  consensus_vote: 'fpb-sec',
}

export function FlowPacketBadge({ family, label }: { family: VisualFamily; label: string }) {
  const tone = ACCENT_CLASS[family] ?? 'fpb-default'
  return (
    <span className={`fpb ${tone}`} aria-hidden="true" title={label}>
      <svg className="fpb-svg" viewBox="0 0 88 24" width="88" height="24" focusable="false">
        <line x1="12" y1="12" x2="76" y2="12" className="fpb-rail" />
        <path d="M12 12 C28 3, 44 3, 60 12" className="fpb-arc" />
        <circle cx="12" cy="12" r="4" className="fpb-node fpb-src" />
        <rect x="38" y="6" width="12" height="12" rx="3" className="fpb-hub" />
        <circle cx="76" cy="12" r="4" className="fpb-node fpb-dst" />
        <circle cx="12" cy="12" r="2.2" className="fpb-packet fpb-p1" />
        <circle cx="12" cy="12" r="2" className="fpb-packet fpb-p2" />
      </svg>
    </span>
  )
}
