'use client'
// Spec 0062, XR-M37 (explorable explanation): "how a loop runs", one station at a time. A slider and two buttons walk a
// real graph's nodes in order from its entry (harness-visuals.ts' walkthrough), and each says only what the graph file
// says: its kind, its description, the agent, model, check, criteria, engine, action, question or reason it names, and
// where each verdict leads. The station shown is brushed in the orrery and the pipeline. Its parent keys it by graph, so
// picking another graph starts its walk at the entry.
import { useMemo, useState } from 'react'
import { walkthrough } from '@/lib/harness-visuals'
import type { GraphTopology } from '@/lib/loop-control'

export function LoopExplorable({ graph, brushed, onBrush }: { graph: GraphTopology; brushed: string | null; onBrush: (node: string | null) => void }) {
  const steps = useMemo(() => walkthrough(graph), [graph])
  const [at, setAt] = useState(0)
  const i = Math.min(at, steps.length - 1), s = steps[i]
  const go = (n: number) => { const k = Math.max(0, Math.min(steps.length - 1, n)); setAt(k); onBrush(steps[k]?.kind === 'panel' ? graph.panels.find((p) => p.id === steps[k].id)?.judges[0] ?? null : steps[k]?.id ?? null) }
  if (!s) return null
  return (
    <section className="xr-card hv-explore" data-testid="harness-explorable" data-graph={graph.name} data-steps={steps.length} data-at={s.id}>
      <div className="xr-head"><h3>How a loop runs</h3><span className="xr-sub">{graph.name}, station {i + 1} of {steps.length}</span></div>
      <div className="hv-explore-bar">
        <button type="button" onClick={() => go(i - 1)} disabled={i === 0}>Back</button>
        <input type="range" min={0} max={steps.length - 1} value={i} onChange={(e) => go(Number(e.target.value))} aria-label={`Station of ${graph.name}`} />
        <button type="button" onClick={() => go(i + 1)} disabled={i === steps.length - 1}>Next</button>
      </div>
      <ol className="hv-explore-chips" aria-label="Stations">
        {steps.map((x, k) => <li key={x.id}><button type="button" aria-current={k === i ? 'step' : undefined} className={`hv-chip hv-k-${x.kind}${brushed === x.id ? ' brushed' : ''}`} onClick={() => go(k)}>{x.id}</button></li>)}
      </ol>
      <article className="hv-explore-card" aria-live="polite">
        <h4><span className={`hv-kind hv-k-${s.kind}`}>{s.kind}</span> <code>{s.title}</code></h4>
        {s.lines.map((l, k) => <p key={k} className="small">{l}</p>)}
        {s.verdicts.length
          ? <ul className="hv-verdicts">{s.verdicts.map((v, k) => <li key={k}><strong>{v.on}</strong> → <button type="button" className="hv-link" onClick={() => { const n = steps.findIndex((x) => x.id === v.to || (x.kind === 'panel' && x.id === v.to)); if (n >= 0) go(n) }}>{v.to}</button>{v.rounds ? <span className="muted small"> at most {v.rounds} rounds{v.exhausted ? `, then ${v.exhausted}` : ''}</span> : null}</li>)}</ul>
          : <p className="small muted">No edge leaves here: the run ends at this station.</p>}
      </article>
    </section>
  )
}
