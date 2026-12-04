// A loop graph drawn as SVG (spec 0029): each step a box with its kind, each panel a box listing its judges, each edge a
// line or, for a retry, an arc, labelled with the verdict that takes it. Marks put a run's latest verdict on each step;
// ReceiptStamp marks a delivered run. Pure: the layout comes from src/lib/graph-layout.ts, colours from the theme.
import { LABEL_LINE, layoutGraph, type NodeMark, type Topology } from '@/lib/graph-layout'

const KIND_LABEL: Record<string, string> = { worker: 'worker', judge: 'judge', script: 'script', diamond: 'branch', ask: 'ask', deliver: 'deliver', abort: 'abort', panel: 'judge panel' }
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export function GraphTopologySvg({ topology, marks = {}, highlight = null, idPrefix, label }: {
  topology: Topology; marks?: Record<string, NodeMark>; highlight?: string | null; idPrefix: string; label: string
}) {
  const l = layoutGraph(topology)
  const arrow = `${idPrefix}-arrow`
  const desc = new Map(topology.nodes.map((n) => [n.id, n.description ?? '']))
  for (const p of topology.panels) desc.set(p.id, p.description ?? '')
  return (
    <div className="graph-scroll">
      <svg className="graph-svg" viewBox={`0 0 ${l.width} ${l.height}`} style={{ aspectRatio: `${l.width} / ${l.height}`, minWidth: Math.round(Math.min(l.width, Math.max(980, l.width * 0.64))) }} role="img" aria-labelledby={`${idPrefix}-title`}>
        <title id={`${idPrefix}-title`}>{label}</title>
        <defs>
          <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="g-arrow" />
          </marker>
        </defs>
        <g className="g-edges">
          {l.edges.map((e) => (
            <g key={e.key} className={`g-edge g-${e.route}${e.exhausted ? ' g-exhausted' : ''}${e.on ? ` on-${e.on}` : ''}`}>
              <path d={e.path} markerEnd={`url(#${arrow})`} />
            </g>
          ))}
        </g>
        <g className="g-nodes">
          {l.nodes.map((n) => {
            const m = marks[n.id]
            const cls = `g-node k-${n.kind}${m ? ` m-${m.tone}` : ''}${n.id === highlight ? ' g-hi' : ''}${n.entry ? ' g-entry' : ''}`
            return (
              <g key={n.id} className={cls} transform={`translate(${n.x},${n.y})`}>
                <title>{`${n.id} (${KIND_LABEL[n.kind]})${m ? `: ${m.text}, round ${m.round}` : ''}${desc.get(n.id) ? `. ${desc.get(n.id)}` : ''}`}</title>
                <rect width={n.w} height={n.h} rx={8} className="g-box" />
                <rect width={5} height={n.h} rx={2} className="g-rail" />
                <text x={14} y={20} className="g-kind">{n.entry ? '▶ ' : ''}{KIND_LABEL[n.kind]}</text>
                <text x={14} y={40} className="g-id">{clip(n.id, 21)}</text>
                {m && (
                  <g transform={`translate(${n.w - 8},8)`}>
                    <rect x={-(m.text.length * 6.6 + 12)} width={m.text.length * 6.6 + 12} height={18} rx={9} className="g-mark" />
                    <text x={-(m.text.length * 3.3 + 6)} y={13} textAnchor="middle" className="g-mark-text">{m.text}</text>
                  </g>
                )}
                {n.judges.map((j, i) => {
                  const jm = marks[j]
                  return (
                    <g key={j} transform={`translate(14,${50 + i * 22})`} className={`g-judge${jm ? ` m-${jm.tone}` : ''}`}>
                      <title>{`${j} (judge)${jm ? `: ${jm.text}` : ''}${desc.get(j) ? `. ${desc.get(j)}` : ''}`}</title>
                      <rect width={n.w - 28} height={18} rx={9} className="g-judge-box" />
                      <text x={10} y={13} className="g-judge-text">{jm ? `${clip(j, Math.max(6, 17 - jm.text.length))} · ${jm.text}` : clip(j, 19)}</text>
                    </g>
                  )
                })}
              </g>
            )
          })}
        </g>
        <g className="g-labels">
          {l.edges.filter((e) => e.label).map((e) => {
            const lines = e.label.split(' · ')
            const w = Math.max(...lines.map((x) => x.length)) * 6.6 + 12
            const h = lines.length * LABEL_LINE + 5
            return (
              <g key={e.key} className={`g-edge-label${e.on ? ` on-${e.on}` : ''}`} transform={`translate(${e.lx},${e.ly})`}>
                <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={8} className="g-label-bg" />
                <text textAnchor="middle" className="g-label">
                  {lines.map((x, i) => <tspan key={i} x={0} y={-h / 2 + LABEL_LINE * (i + 1) - 1}>{x}</tspan>)}
                </text>
              </g>
            )
          })}
        </g>
      </svg>
    </div>
  )
}

/** The stamp a delivered run with a receipt gets: its receipt's sha256, whole in the title and the first 12 shown. */
export function ReceiptStamp({ sha }: { sha: string }) {
  return (
    <div className="receipt-stamp" title={`sha256 ${sha}`}>
      <span className="stamp-head">✓ Verified receipt</span>
      <code>sha256 {sha.slice(0, 12)}</code>
    </div>
  )
}
