'use client'
// A loop graph drawn as SVG (spec 0029, spec 0037): each step a card with its kind's badge and accent bar, each panel a
// card listing its judges, each edge a line or, for a retry, an arc, labelled with the verdict that takes it. Marks put a
// run's latest verdict on each step with a glyph; a step a live run is at, or paused on, wears a glowing ring. A step is
// picked by a click, or by Enter or Space on it: its edges light, the rest dim, and the inspector under the drawing says
// what the graph file holds for it, where it goes next and, on a run's page, what the run recorded there. ReceiptStamp
// marks a delivered run. The layout and the inspector's contents come from src/lib/graph-layout.ts, colours from the theme.
// Spec 0040: a run's recovery frontier, the node fault localization says to resume from, wears a dashed accent ring.
import { Fragment, useMemo, useState, type KeyboardEvent } from 'react'
import { X } from 'lucide-react'
import { KIND_LABEL, LABEL_LINE, inspectNode, layoutGraph, stepsAt, touchingEdges, type MarkTone, type NodeMark, type Topology } from '@/lib/graph-layout'

export interface InspectStep { step_index: number; node_id: string; round_num: number; status: string; verdict: string | null; tokens_in: number; tokens_out: number; receipt_sha256: string }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const GLYPH: Record<MarkTone, string> = { pass: '✓', done: '✓', fail: '✗', blocked: '⊘', paused: '‖' }
const TONE: Record<string, MarkTone> = { PASS: 'pass', FAIL: 'fail', BLOCKED: 'blocked', ESCALATE: 'blocked' }
const stepTone = (s: InspectStep): MarkTone => (s.status !== 'ok' ? 'fail' : s.verdict ? TONE[s.verdict] ?? 'done' : 'done')
/** A badge's width for its upper-case monospace label. */
const badgeW = (s: string) => Math.round(s.length * 6 + 12)

export function GraphTopologySvg({ topology, marks = {}, highlight = null, frontier = null, status = null, steps, initialSelected = null, idPrefix, label }: {
  topology: Topology; marks?: Record<string, NodeMark>; highlight?: string | null
  /** Spec 0040: the node to resume or re-execute from, ringed. */
  frontier?: string | null
  /** The run's status: the highlighted step glows while the run is RUNNING or PAUSED_ASK. */
  status?: string | null
  /** A run's recorded steps, shown in the inspector for the picked step; leave out where no run is drawn. */
  steps?: InspectStep[]
  initialSelected?: string | null; idPrefix: string; label: string
}) {
  const l = useMemo(() => layoutGraph(topology), [topology])
  const [sel, setSel] = useState<string | null>(initialSelected)
  const ins = sel ? inspectNode(topology, sel) : null
  const lit = ins ? touchingEdges(l, topology, ins.id) : null
  const near = new Set(ins ? [ins.id, ...(ins.panel ? [ins.panel] : []), ...l.edges.filter((e) => lit!.has(e.key)).flatMap((e) => [e.from, e.to])] : [])
  const arrow = `${idPrefix}-arrow`
  const desc = new Map(topology.nodes.map((n) => [n.id, n.description ?? '']))
  for (const p of topology.panels) desc.set(p.id, p.description ?? '')
  const live = status === 'RUNNING' || status === 'PAUSED_ASK'
  const pick = (id: string) => setSel((cur) => (cur === id ? null : id))
  const keys = (id: string) => (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); pick(id) }
    else if (ev.key === 'Escape') setSel(null)
  }
  const edgeCls = (key: string) => (lit ? (lit.has(key) ? ' g-lit' : ' g-dim') : '')
  return (
    <div className="g-frame">
      <div className="graph-scroll">
        <svg className={`graph-svg${lit ? ' g-focus' : ''}`} viewBox={`0 0 ${l.width} ${l.height}`} style={{ aspectRatio: `${l.width} / ${l.height}`, minWidth: Math.round(Math.min(l.width, Math.max(980, l.width * 0.64))) }} role="group" aria-labelledby={`${idPrefix}-title`} onClick={() => setSel(null)}>
          <title id={`${idPrefix}-title`}>{label}</title>
          <defs>
            <marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="g-arrow" />
            </marker>
            <linearGradient id={`${idPrefix}-face`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="g-face-top" />
              <stop offset="1" className="g-face-bottom" />
            </linearGradient>
            <filter id={`${idPrefix}-depth`} x="-10%" y="-20%" width="120%" height="150%">
              <feDropShadow dx="0" dy="2" stdDeviation="2.4" className="g-depth" />
            </filter>
          </defs>
          <g className="g-edges">
            {l.edges.map((e) => (
              <g key={e.key} className={`g-edge g-${e.route}${e.exhausted ? ' g-exhausted' : ''}${e.on ? ` on-${e.on}` : ''}${edgeCls(e.key)}`}>
                <path d={e.path} markerEnd={`url(#${arrow})`} />
              </g>
            ))}
          </g>
          <g className="g-nodes">
            {l.nodes.map((n) => {
              const m = marks[n.id]
              const cls = `g-node k-${n.kind}${m ? ` m-${m.tone}` : ''}${n.id === highlight ? ' g-hi' : ''}${n.id === frontier ? ' g-frontier' : ''}${n.entry ? ' g-entry' : ''}${sel === n.id ? ' g-sel' : ''}${ins && !near.has(n.id) ? ' g-dim' : ''}`
              const ring = (live && n.id === highlight) || m?.tone === 'paused'
              const kind = KIND_LABEL[n.kind].toUpperCase()
              const mark = m ? `${GLYPH[m.tone]} ${m.text}` : ''
              return (
                <g key={n.id} className={cls} transform={`translate(${n.x},${n.y})`} role="button" tabIndex={0} aria-pressed={sel === n.id}
                  aria-label={`${n.id}, ${KIND_LABEL[n.kind]}${m ? `, ${m.text} in round ${m.round}` : ''}${n.id === frontier ? ', recovery frontier' : ''}`}
                  onClick={(ev) => { ev.stopPropagation(); pick(n.id) }} onKeyDown={keys(n.id)}>
                  <title>{`${n.id} (${KIND_LABEL[n.kind]})${m ? `: ${m.text}, round ${m.round}` : ''}${desc.get(n.id) ? `. ${desc.get(n.id)}` : ''}`}</title>
                  {n.id === frontier && <rect x={-9} y={-9} width={n.w + 18} height={n.h + 18} rx={14} className="g-frontier-ring" />}
                  {ring && <rect x={-5} y={-5} width={n.w + 10} height={n.h + 10} rx={12} className={`g-ring${m?.tone === 'paused' ? ' paused' : ''}`} />}
                  <rect width={n.w} height={n.h} rx={8} className="g-box" style={{ fill: `url(#${idPrefix}-face)` }} filter={`url(#${idPrefix}-depth)`} />
                  <rect width={4} height={n.h - 12} x={0} y={6} rx={2} className="g-rail" />
                  <g transform="translate(12,8)">
                    <rect width={badgeW(kind) + (n.entry ? 12 : 0)} height={16} rx={4} className="g-badge" />
                    <text x={6} y={11.5} className="g-kind">{n.entry ? '▶ ' : ''}{kind}</text>
                  </g>
                  <text x={14} y={44} className="g-id">{clip(n.id, 19)}</text>
                  {m && (
                    <g transform={`translate(${n.w - 8},8)`}>
                      <rect x={-(mark.length * 6.4 + 12)} width={mark.length * 6.4 + 12} height={16} rx={8} className="g-mark" />
                      <text x={-(mark.length * 3.2 + 6)} y={12} textAnchor="middle" className="g-mark-text">{mark}</text>
                    </g>
                  )}
                  {n.judges.map((j, i) => {
                    const jm = marks[j]
                    return (
                      <g key={j} transform={`translate(14,${52 + i * 22})`} className={`g-judge${jm ? ` m-${jm.tone}` : ''}${sel === j ? ' g-sel' : ''}`} role="button" tabIndex={0} aria-pressed={sel === j}
                        aria-label={`${j}, judge${jm ? `, ${jm.text}` : ''}`} onClick={(ev) => { ev.stopPropagation(); pick(j) }} onKeyDown={keys(j)}>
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
                <g key={e.key} className={`g-edge-label${e.on ? ` on-${e.on}` : ''}${edgeCls(e.key)}`} transform={`translate(${e.lx},${e.ly})`}>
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
      <section className="g-inspector" aria-label="Node inspector" aria-live="polite">
        {!ins ? (
          <p className="muted small g-insp-hint">Pick a step (click it, or focus it and press Enter) for what it does and where it goes next{steps ? ', and what this run recorded there' : ''}.</p>
        ) : (
          <>
            <div className="g-insp-head">
              <span className={`g-insp-kind k-${ins.kind}`}>{KIND_LABEL[ins.kind]}</span>
              <code className="g-insp-id">{ins.id}</code>
              {ins.entry && <span className="chip">entry</span>}
              {marks[ins.id] && <span className={`pill verdict m-${marks[ins.id].tone}`}>{GLYPH[marks[ins.id].tone]} {marks[ins.id].text}</span>}
              {ins.panel && <span className="muted small">in panel <button type="button" className="g-jump" onClick={() => setSel(ins.panel)}>{ins.panel}</button></span>}
              <button type="button" className="tool g-insp-close" aria-label="Close the inspector" onClick={() => setSel(null)}><X size={16} aria-hidden="true" /></button>
            </div>
            <div className="g-insp-body">
              <div className="g-insp-col">
                <h4>About</h4>
                {ins.facts.length ? <dl className="kv small">{ins.facts.map((f) => <Fragment key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></Fragment>)}</dl>
                  : <p className="muted small">The graph file gives no description for this step.</p>}
                {ins.join && (
                  <>
                    <p className="small"><strong>{ins.join}</strong></p>
                    <ul className="g-members">
                      {ins.members.map((j) => <li key={j}><button type="button" className="g-jump" onClick={() => setSel(j)}>{j}</button>{marks[j] && <span className={`pill verdict m-${marks[j].tone}`}>{GLYPH[marks[j].tone]} {marks[j].text}</span>}</li>)}
                    </ul>
                  </>
                )}
              </div>
              <div className="g-insp-col">
                <h4>Transitions</h4>
                {ins.outgoing.length ? <ul className="g-trans">{ins.outgoing.map((t, i) => <li key={i} className={t.on ? `on-${t.on}` : undefined}><span className="g-on">{t.text}</span> → <button type="button" className="g-jump" onClick={() => setSel(t.other)}>{t.other}</button></li>)}</ul>
                  : <p className="muted small">{ins.kind === 'deliver' || ins.kind === 'abort' ? 'None: the run ends here.' : ins.panel ? 'Its panel decides where the run goes next.' : 'None.'}</p>}
                {ins.incoming.length > 0 && <><h4>Comes from</h4><ul className="g-trans">{ins.incoming.map((t, i) => <li key={i} className={t.on ? `on-${t.on}` : undefined}><button type="button" className="g-jump" onClick={() => setSel(t.other)}>{t.other}</button> <span className="g-on">{t.text}</span></li>)}</ul></>}
              </div>
              {steps && (
                <div className="g-insp-col g-insp-steps">
                  <h4>Recorded in this run</h4>
                  {(() => {
                    const mine = stepsAt(steps, topology, ins.id)
                    if (!mine.length) return <p className="muted small">No step recorded here in this run.</p>
                    return (
                      <table className="sys-table g-steps">
                        <thead><tr><th>#</th><th>Step</th><th>Round</th><th>Result</th><th>Tokens in / out</th><th>Receipt</th></tr></thead>
                        <tbody>
                          {mine.map((s) => (
                            <tr key={s.step_index}>
                              <td>{s.step_index}</td><td><code>{s.node_id}</code></td><td>{s.round_num}</td>
                              <td><span className={`pill verdict m-${stepTone(s)}`}>{GLYPH[stepTone(s)]} {s.status !== 'ok' ? s.status : s.verdict ?? 'done'}</span></td>
                              <td>{s.tokens_in} / {s.tokens_out}</td>
                              <td><code title={`sha256 ${s.receipt_sha256}`}>{s.receipt_sha256.slice(0, 12)}</code></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )
                  })()}
                </div>
              )}
            </div>
          </>
        )}
      </section>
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
