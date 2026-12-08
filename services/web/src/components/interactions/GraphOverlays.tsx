// Spec 0054: the fact graph showing its work, as SVG overlays any node-link drawing can lay over itself (the /facts
// static graph draws them; the living graph paints the same projections on its canvas with ./canvas.ts):
//   VerbTagOverlay (1436)   a ring pulse and an AGENT / VERB pill on each node an event touched
//   NeighbourSpotlight (1437) the focus and its 1-hop neighbours stay lit, the rest dims, a lens streak through it
//   AgentOrbLayer (1438)    each agent an orb at its newest node, its dashed route through the nodes it touched
//   LinkPulse (759)         a pulse flowing along an edge an agent just travelled or asserted
//   ContradictionArc (1046) a red dashed arc on a node whose facts disagree, with its CONFLICT tag
//   ActivityStepper (214)   TRIGGER -> ACT -> VERIFY -> REPORT, lit at an agent's stage
// Every part is driven by the HubActivityEvent projections in src/lib/hub-activity-stream.ts and draws nothing for an
// empty one. `still` (reduced motion) drops the animated classes; what is drawn stays. No hook.
import { STEPPER, agentMark, type ContradictionArc as Arc, type LinkPulse as Pulse, type OrbPath, type StepperStage, type VerbTag } from '@/lib/hub-activity-stream'

export interface OverlayNode { id: string; x: number; y: number; r: number }
type Nodes = ReadonlyMap<string, OverlayNode>
const VERB_TONE: Record<string, string> = {
  reading: 'var(--xr-read)', asserting: 'var(--xr-assert)', verifying: 'var(--xr-verify)', contradicting: 'var(--xr-contra)', claiming: 'var(--xr-claim)',
  'handing off': 'var(--xr-handoff)', coordinating: 'var(--cat-1)', searching: 'var(--info)', escalating: 'var(--xr-escalate)', running: 'var(--info)', judging: 'var(--cat-2)', delivering: 'var(--accent)',
}
export const verbTone = (verb: string) => VERB_TONE[verb] ?? 'var(--muted)'
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function VerbTagOverlay({ nodes, tags, still = false }: { nodes: Nodes; tags: readonly VerbTag[]; still?: boolean }) {
  if (!tags.length) return null
  return (
    <g className="xr-verb-tags" aria-label={`${tags.length} nodes an agent touched`}>
      {tags.map((t) => {
        const n = nodes.get(t.node)
        if (!n) return null
        const text = `${clip(t.agent, 18)} / ${t.verb.toUpperCase()}`
        const w = text.length * 6.6 + 14
        return (
          <g key={t.node} transform={`translate(${n.x},${n.y})`} style={{ color: verbTone(t.verb) }} data-verb-tag={t.verb} data-node={t.node}>
            <title>{t.label}</title>
            <circle r={n.r + 6} className={`xr-vt-ring${still ? '' : ' hub-pulse-ring'}`} />
            <circle r={n.r + 3} className="xr-vt-ring" />
            <g transform={`translate(${n.r + 6},${-n.r - 22})`}>
              <rect width={w} height={18} rx={9} className="xr-vt-pill" />
              <text x={7} y={12.5} className="xr-vt-text">{text}</text>
            </g>
          </g>
        )
      })}
    </g>
  )
}

export function NeighbourSpotlight({ nodes, focus, near, width, height, id = 'xr-spot', dim = true }: { nodes: Nodes; focus: string | null; near: ReadonlySet<string>; width: number; height: number; id?: string
  /** Whether to lay the dimming mask (off where the drawing dims its own unrelated nodes). */
  dim?: boolean }) {
  const f = focus ? nodes.get(focus) : null
  if (!f) return null
  const lit = [f, ...[...near].map((x) => nodes.get(x)).filter((n): n is OverlayNode => !!n)]
  return (
    <g className="xr-spotlight" data-spotlight={focus} aria-hidden="true">
      <defs>
        <mask id={`${id}-mask`}>
          <rect width={width} height={height} fill="white" />
          {lit.map((n) => <circle key={n.id} cx={n.x} cy={n.y} r={n.r + 10} fill="black" />)}
        </mask>
        <linearGradient id={`${id}-streak`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="var(--info)" stopOpacity="0" />
          <stop offset={Math.max(0, Math.min(1, f.x / Math.max(1, width)))} stopColor="var(--info)" stopOpacity=".85" />
          <stop offset="1" stopColor="var(--info)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {dim && <rect width={width} height={height} className="xr-spot-dim" mask={`url(#${id}-mask)`} />}
      <rect x={0} y={f.y - 0.8} width={width} height={1.6} fill={`url(#${id}-streak)`} className="xr-spot-streak" />
    </g>
  )
}

export function LinkPulse({ from, to, still = false, tone = 'var(--info)' }: { from: OverlayNode; to: OverlayNode; still?: boolean; tone?: string }) {
  return <path d={`M${from.x},${from.y} L${to.x},${to.y}`} className={`xr-pulse${still ? '' : ' hub-dash-flow'}`} style={{ stroke: tone }} strokeDasharray="6 6" data-pulse={`${from.id}>${to.id}`} />
}

export function AgentOrbLayer({ nodes, paths, pulses = [], still = false }: { nodes: Nodes; paths: readonly OrbPath[]; pulses?: readonly Pulse[]; still?: boolean }) {
  if (!paths.length && !pulses.length) return null
  return (
    <g className="xr-orbs" aria-label={`${paths.length} agents moving through the graph`}>
      {pulses.map((p) => { const a = nodes.get(p.from), b = nodes.get(p.to); return a && b ? <LinkPulse key={`${p.from}>${p.to}`} from={a} to={b} still={still} tone={verbTone(p.verb)} /> : null })}
      {paths.map((p) => {
        const pts = p.nodes.map((id) => nodes.get(id)).filter((n): n is OverlayNode => !!n)
        if (!pts.length) return null
        const last = pts[pts.length - 1]
        const d = pts.map((n, i) => `${i ? 'L' : 'M'}${n.x},${n.y}`).join(' ')
        return (
          <g key={p.agent} data-orb={p.agent}>
            <title>{`${p.agent}: ${p.verb}, ${p.nodes.length} ${p.nodes.length === 1 ? 'stop' : 'stops'}`}</title>
            {pts.length > 1 && <path d={d} className="xr-orb-trail" />}
            <circle cx={last.x} cy={last.y - last.r - 9} r={9} className={`xr-vt-ring${still ? '' : ' hub-pulse-ring'}`} style={{ color: 'var(--cat-2)' }} />
            <circle cx={last.x} cy={last.y - last.r - 9} r={7} className="xr-orb" />
            <text x={last.x} y={last.y - last.r - 6} textAnchor="middle" fontSize="7" fontWeight="700" fill="var(--bg)" fontFamily="ui-monospace, monospace">{agentMark(p.agent)}</text>
          </g>
        )
      })}
    </g>
  )
}

export function ContradictionArc({ nodes, arcs }: { nodes: Nodes; arcs: readonly Arc[] }) {
  if (!arcs.length) return null
  return (
    <g className="xr-contras" aria-label={`${arcs.length} contradicted nodes`}>
      {arcs.map((c) => {
        const n = nodes.get(c.node)
        if (!n) return null
        const r = n.r + 12
        return (
          <g key={c.node} data-contradiction={c.node}>
            <title>{c.label}</title>
            <path d={`M${n.x - r},${n.y} A${r},${r} 0 1 1 ${n.x + r},${n.y}`} className="xr-contra" />
            {/* Spec 0073 (XR-H12): the CONTRA pill. */}
            <rect x={n.x + r + 2} y={n.y - 7} width={58 + String(c.values).length * 6} height={15} rx={7.5} className="xr-contra-pill" />
            <text x={n.x + r + 7} y={n.y + 4} className="xr-contra-tag">CONTRA · {c.values}</text>
          </g>
        )
      })}
    </g>
  )
}

export function ActivityStepper({ stage }: { stage: StepperStage | null }) {
  const at = stage ? STEPPER.indexOf(stage) : -1
  return (
    <ol className="xr-stepper" aria-label={stage ? `Stage: ${stage}` : 'No agent is active'} data-stage={stage ?? 'idle'}>
      {STEPPER.map((s, i) => <li key={s} className={i < at ? 'done' : i === at ? 'now' : undefined}>{s}</li>)}
    </ol>
  )
}
