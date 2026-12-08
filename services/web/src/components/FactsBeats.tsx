// Spec 0074: the beats of /facts' beat sheets that live under its graph on the default view, each from the page's own
// facts and events (facts-beats.ts), no read of its own and no hook:
//   CompiledWikiPreview (XR-H50) the Compiled Wiki's tangle → tree drawn whole, its "COMPILED WIKI · LINKED" tag, the
//                       sources fed into it and its entries counting up, and the entities the newest events touched lit
//                       with their verb; the wiki itself is one click (or /facts#wiki) away.
//   LiveLog             (XR-H12, XR-H45, XR-H47) the role row, then the newest agent events with their time; an agent box's
//                       terminal line is drawn as typed, with its agent as the line's tag. Spec 0079 (XR-H47): an agent
//                       message between runs is a message line, its sender as the tag and its receiver after the arrow.
//   AskYourBrain        (XR-H04) the way to ask this graph a question: /chat answers with the most relevant active runtime
//                       facts of this graph in the agent's context and keeps their fact ids with the reply.
//   CitationMatrixCard  (XR-H47) the busiest entities against the kinds of evidence their facts cite.
import Link from 'next/link'
import type { TangleTree } from '@/lib/facts-wiki'
import type { HubActivityEvent } from '@/lib/hub-activity-stream'
import { liveLog, roleRow, type CitationMatrix } from '@/lib/facts-beats'
import { CountUp } from './CountUp'
import { IdleNote, VerbPill } from './interactions/parts'

const short = (s: string, n = 28) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function CompiledWikiPreview({ tree, hubs, kinds, entities, sources, touched }: { tree: TangleTree; hubs: number; kinds: number; entities: number; sources: number
  /** The entities the newest events touched, newest first, with the verb. */
  touched: readonly { id: string; name: string; verb: HubActivityEvent['verb'] }[] }) {
  const tn = new Map(tree.tree.map((n) => [n.id, n]))
  const at = new Map(tree.tangle.map((n) => [n.id, n]))
  return (
    <section className="xr-card fb-wiki" aria-label="Compiled Wiki preview" data-testid="facts-wiki-preview" data-wiki-sources={sources} data-wiki-entries={entities}
      data-tree-nodes={tree.tree.length} data-wiki-touched={touched.length}>
      <div className="xr-head"><h3>Compiled Wiki</h3><span className="fb-tag" data-testid="facts-wiki-tag">COMPILED WIKI · LINKED</span></div>
      <p className="fb-fed small"><strong><CountUp value={sources} /></strong> evidence sources fed → <strong><CountUp value={entities} /></strong> entries in {hubs} hubs under {kinds} kinds</p>
      <svg viewBox="0 0 560 200" className="fb-tree-svg" role="img" aria-label={`Tangle to tree: ${tree.tangle.length} tangled nodes become ${tree.tree.length} in the outline`}>
        {tree.links.map(([a, b]) => <line key={`${a}>${b}`} x1={at.get(a)!.x} y1={at.get(a)!.y} x2={at.get(b)!.x} y2={at.get(b)!.y} className="fw-t-link" />)}
        {tree.tangle.map((n) => <circle key={n.id} cx={n.x} cy={n.y} r={6} className="fw-t-dot" />)}
        {tree.tree.filter((n) => n.parent).map((n) => { const p = tn.get(n.parent!)!; return <path key={`e-${n.id}`} d={`M${p.x},${p.y} C${(p.x + n.x) / 2},${p.y} ${(p.x + n.x) / 2},${n.y} ${n.x},${n.y}`} className={`fw-t-branch${n.touched ? ' on' : ''}`} /> })}
        {tree.tree.map((n) => <g key={`n-${n.id}`}><circle cx={n.x} cy={n.y} r={n.depth === 0 ? 11 : 8} className={`fw-t-node d${n.depth}${n.touched ? ' on' : ''}`} />{n.depth > 0 && <text x={n.x} y={n.y + 20} textAnchor="middle" className="fb-tree-label">{short(n.label, 14)}</text>}</g>)}
      </svg>
      {touched.length ? (
        <ul className="fb-touched" aria-label="Entries the newest events touched">
          {touched.slice(0, 3).map((t) => <li key={t.id}><VerbPill verb={t.verb} /> <span title={t.id}>{short(t.name, 32)}</span></li>)}
        </ul>
      ) : <p className="muted small">No agent event touched an entry yet: one it touches lights here with its verb.</p>}
      <a className="btn sm" href="#wiki" data-testid="facts-wiki-open">Open the Compiled Wiki →</a>
    </section>
  )
}

export function LiveLog({ events }: { events: readonly HubActivityEvent[] }) {
  const lines = liveLog(events, 6)
  const roles = roleRow(events)
  return (
    <section className="xr-card fb-log" aria-label="Live log" data-testid="facts-live-log" data-log-lines={lines.length} data-log-terminal={lines.filter((l) => l.terminal).length}
      data-log-messages={lines.filter((l) => l.message).length}>
      <div className="xr-head"><h3>Live log</h3><span className="xr-sub">the newest agent events, UTC</span></div>
      <ul className="fb-roles" aria-label="Roles on this graph" data-roles={roles.length} data-roles-lit={roles.filter((r) => r.count > 0).length}>
        {roles.map((r) => <li key={r.id} className={r.count ? 'on' : undefined} data-role={r.id} title={r.agents.length ? r.agents.join(', ') : 'none yet'}>{r.text} <b>{r.count}</b></li>)}
      </ul>
      {!lines.length ? <IdleNote>No agent event yet: each read, assertion, check, contradiction and box terminal line is logged here with its time.</IdleNote> : (
        <ol className="fb-lines">
          {lines.map((l) => (
            <li key={l.id} className={l.terminal ? 'fb-term' : l.message ? 'fb-msg' : undefined} data-log-line={l.terminal ? 'terminal' : l.message ? 'message' : 'event'}>
              <time dateTime={l.at}>{l.time}</time>
              <span className="fb-role-tag" title={l.tag}>{short(l.tag, 14).toUpperCase()}</span>
              {l.terminal ? <code className="fb-cmd" title={l.text}>{l.text}</code>
                // Spec 0079 (XR-H47): a message line names who it went to, then what the run recorded of it.
                : l.message ? <><span className="fb-msg-to" title={l.peer ?? ''}>→ {short(l.peer ?? '?', 14).toUpperCase()}</span> <span className="fb-text" title={l.text}>{l.text}</span></>
                : <><VerbPill verb={l.verb} /> <span className="fb-text" title={l.text}>{l.text}</span></>}
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

export function AskYourBrain() {
  return (
    <section className="xr-card fb-ask" aria-label="Ask your brain" data-testid="facts-ask-brain">
      <div className="xr-head"><h3>Ask your brain</h3></div>
      <p className="small">Ask this graph a question on /chat: the agent answers with the most relevant active runtime facts of this graph in its context, and keeps their fact ids with the reply.</p>
      <Link className="btn sm" href="/chat" data-testid="facts-ask-brain-link">Ask on /chat →</Link>
    </section>
  )
}

export function CitationMatrixCard({ m, name }: { m: CitationMatrix; name: (id: string) => string }) {
  return (
    <section className="xr-card fb-cite" aria-label="Citation matrix" data-testid="facts-citation-matrix" data-cite-rows={m.rows.length} data-cite-cols={m.cols.length}
      data-cite-cells={m.rows.reduce((n, r) => n + r.cells.filter((c) => c > 0).length, 0)}>
      <div className="xr-head"><h3>Citation matrix</h3><span className="xr-sub">the busiest entities × the evidence their active facts cite</span></div>
      {!m.rows.length ? <IdleNote>No active fact yet: each entity&apos;s facts by the kind of evidence they cite fill this grid.</IdleNote> : (
        <div className="fb-cite-grid" role="table" aria-label="Active facts by entity and evidence kind" style={{ ['--fb-cols' as string]: m.cols.length }}>
          <div role="row" className="fb-cite-row fb-cite-head"><span role="columnheader"><span className="sr-only">Entity</span></span>{m.cols.map((c) => <span key={c} role="columnheader" title={c}>{short(c.replaceAll('_', ' '), 10)}</span>)}</div>
          {m.rows.map((r) => (
            <div key={r.id} role="row" className="fb-cite-row">
              <span role="rowheader" title={r.id}>{short(name(r.id), 22)}</span>
              {r.cells.map((c, i) => <span key={m.cols[i]} role="cell" className={`fb-cite-cell${c ? ' on' : ''}`} style={{ ['--fb-a' as string]: m.max ? (0.12 + (0.78 * c) / m.max).toFixed(2) : '0' }}>{c || ''}</span>)}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
