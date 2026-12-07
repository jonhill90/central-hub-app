// Spec 0053: a loop graph as a small picture, for /harness' and /runs' catalog cards: the same layout GraphTopologySvg
// draws (src/lib/graph-layout.ts), scaled into its card, each step a box tinted by its kind and each edge its path, with
// no label, so nineteen fit on a screen. The card around it names the graph and links to the full drawing. No hook.
import { layoutGraph, type Topology } from '@/lib/graph-layout'

export function GraphThumb({ topology, label }: { topology: Topology; label: string }) {
  const l = layoutGraph(topology)
  return (
    <svg className="gthumb" viewBox={`0 0 ${l.width} ${l.height}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={label}>
      {l.edges.map((e) => <path key={e.key} d={e.path} className={`gt-edge${e.route === 'forward' || e.route === 'vertical' ? '' : ' gt-back'}`} />)}
      {l.nodes.map((n) => (
        n.kind === 'diamond'
          ? <path key={n.id} d={`M${n.x + n.w / 2} ${n.y} L${n.x + n.w} ${n.y + n.h / 2} L${n.x + n.w / 2} ${n.y + n.h} L${n.x} ${n.y + n.h / 2} Z`} className="gt-node k-diamond" />
          : <rect key={n.id} x={n.x} y={n.y} width={n.w} height={n.h} rx={n.kind === 'deliver' || n.kind === 'abort' ? n.h / 2 : 10} className={`gt-node k-${n.kind}${n.entry ? ' gt-entry' : ''}`} />
      ))}
    </svg>
  )
}
