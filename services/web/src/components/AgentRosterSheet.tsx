'use client'
// Design spec fnv1a-7e19f85e 6A (Linear feel): /agents' default Roster view as a master-detail split. A compact roster
// on the left (rosterEntries: the workbench agents and the agent sheets, one row per id) and the picked agent's tabbed
// sheet on the right: Overview | Tools | Memory | Runs, with a link to its full page (/agents/<id>) when it has a sheet,
// or to the studio editor when it is a workbench row only. Everything shown was read by the page; nothing is fetched and
// nothing changes here. What was not read says so.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { ExternalLink, FileText, Search, Wrench } from 'lucide-react'
import { agentRuns, type GraphAgents, type RosterEntry } from '@/lib/agent-roster'
import type { RunSummary } from '@/lib/hub'
import type { WbAgent } from '@/lib/workbench-catalog'
import { RunPill, when } from './RunParts'

export const SHEET_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'tools', label: 'Tools' },
  { id: 'memory', label: 'Memory' },
  { id: 'runs', label: 'Runs' },
] as const
export type SheetTab = (typeof SHEET_TABS)[number]['id']

const Chips = ({ items, empty }: { items: readonly string[]; empty: string }) =>
  items.length ? <ul className="ag-md-chips">{items.map((x) => <li key={x}><code>{x}</code></li>)}</ul> : <p className="muted small">{empty}</p>

export function AgentRosterSheet({ entries, workbench, runs, map, note = null, onEdit, initial = null }: {
  entries: readonly RosterEntry[]
  /** The workbench rows, for the Memory tab's SOUL.md and rules (null: not read). */
  workbench: readonly WbAgent[] | null
  runs: readonly RunSummary[] | null
  map: readonly GraphAgents[]
  note?: string | null
  onEdit: (id: string) => void
  initial?: string | null
}) {
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<string | null>(() => entries.find((e) => e.id === initial)?.id ?? entries[0]?.id ?? null)
  const [tab, setTab] = useState<SheetTab>('overview')
  const needle = q.trim().toLowerCase()
  const shown = entries.filter((e) => !needle || `${e.id} ${e.name} ${e.purpose} ${e.model ?? ''}`.toLowerCase().includes(needle))
  const cur = entries.find((e) => e.id === picked) ?? null
  const wb = cur && workbench ? workbench.find((a) => a.agent_id === cur.id) ?? null : null
  const mine = useMemo(() => (cur ? agentRuns(runs, map, cur.id) : []), [cur, runs, map])

  return (
    <div className="ag-md hub-sf-split" data-testid="agents-master-detail">
      <nav className="ag-md-list" aria-label="Agent roster" data-testid="agents-roster-list">
        <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter agents…" aria-label="Filter the roster" /></label>
        {entries.length === 0 ? <p className="muted small">{note ? `No agent read: ${note}.` : 'No agent sheet and no workbench agent yet.'}</p>
          : shown.length === 0 ? <p className="muted small">Nothing matches.</p> : (
            <ul>
              {shown.map((e) => (
                <li key={e.id}>
                  <button type="button" className="ag-md-row" aria-current={e.id === picked ? 'true' : undefined} data-roster-agent={e.id} onClick={() => { setPicked(e.id); setTab('overview') }}>
                    <span className={`wb-sdot${e.status ? ` st-${e.status}` : ''}`} aria-hidden="true" />
                    <span className="ag-md-row-t"><b>{e.name}</b><small>{e.id}{e.model ? ` · ${e.model}` : ''}</small></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
      </nav>

      <section className="ag-md-sheet" aria-label={cur ? `${cur.name}'s sheet` : 'Agent sheet'} data-testid="agents-sheet-panel">
        {!cur ? <p className="muted small">Pick an agent on the left.</p> : (
          <>
            <header className="ag-md-head">
              <div>
                <h2>{cur.name}</h2>
                <small className="muted">{cur.id}{cur.status ? ` · ${cur.status}` : ''} · {cur.workbench ? 'workbench agent' : 'sheet only'}{cur.sheet && cur.workbench ? ' · has a sheet' : ''}</small>
              </div>
              <div className="ag-md-acts">
                {cur.sheet
                  ? <Link className="btn sm" href={`/agents/${encodeURIComponent(cur.id)}`} data-testid="agents-sheet-link"><ExternalLink size={14} aria-hidden="true" />Open full sheet</Link>
                  : <span className="muted small" title="/agents/<id> opens only for an agent with a catalog sheet">No catalog sheet</span>}
                {cur.workbench && <button type="button" className="btn sm" onClick={() => onEdit(cur.id)}><Wrench size={14} aria-hidden="true" />Edit in studio</button>}
              </div>
            </header>
            <div className="ag-md-tabs" role="tablist" aria-label="Agent sheet">
              {SHEET_TABS.map((t) => (
                <button key={t.id} type="button" role="tab" id={`ag-md-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="ag-md-panel" data-sheet-tab={t.id} onClick={() => setTab(t.id)}>
                  {t.label}{t.id === 'tools' && <span className="wb-n">{cur.tools.length + cur.connectors.length}</span>}{t.id === 'runs' && <span className="wb-n">{mine.length}</span>}
                </button>
              ))}
            </div>
            <div className="ag-md-panel" id="ag-md-panel" role="tabpanel" aria-labelledby={`ag-md-tab-${tab}`} data-sheet-panel={tab}>
              {tab === 'overview' && (
                <>
                  <p className="small">{cur.purpose || <span className="muted">No purpose written.</span>}</p>
                  <dl className="wb-kv">
                    <div><dt>Status</dt><dd>{cur.status ?? 'not in the workbench'}</dd></div>
                    <div><dt>Model</dt><dd>{cur.model ?? 'none named'}</dd></div>
                    {wb && <div><dt>Handle</dt><dd>{wb.handle}</dd></div>}
                    {wb && <div><dt>Owner</dt><dd>{wb.owner}</dd></div>}
                    {wb && <div><dt>Ceilings</dt><dd>{wb.rpm_limit} req/min · {wb.daily_tokens_limit.toLocaleString('en-US')} tokens/day{wb.daily_cost_usd_limit ? ` · $${wb.daily_cost_usd_limit}/day` : ''}</dd></div>}
                    {wb && <div><dt>Box</dt><dd>{wb.box_runtime} on {wb.box_target}</dd></div>}
                    <div><dt>Skills</dt><dd>{cur.skills.length}</dd></div>
                  </dl>
                </>
              )}
              {tab === 'tools' && (
                <>
                  <h3>Tools</h3>
                  <Chips items={cur.tools} empty="No tool granted or listed." />
                  <h3>Connectors</h3>
                  <Chips items={cur.connectors} empty={cur.workbench ? 'No connector bound.' : 'Connectors are bound to workbench agents only.'} />
                  <h3>Skills</h3>
                  <Chips items={cur.skills} empty="No skill listed." />
                </>
              )}
              {tab === 'memory' && (
                wb ? (
                  <>
                    <h3>SOUL.md <small className="muted">persona and judgment, kept in the workbench</small></h3>
                    {wb.soul_md.trim() ? <pre className="ag-md-pre" tabIndex={0}>{wb.soul_md}</pre> : <p className="muted small">SOUL.md is empty.</p>}
                    <h3>Rules <small className="muted">{wb.rules.length}</small></h3>
                    {wb.rules.length ? <ol className="small">{wb.rules.map((r, i) => <li key={i}>{r}</li>)}</ol> : <p className="muted small">No rule yet.</p>}
                    <p className="muted small"><Link href="/knowledge/memories">Memories</Link> holds what agents learn across runs.</p>
                  </>
                ) : (
                  <p className="muted small" data-testid="agents-sheet-no-memory">
                    No workbench memory was read for {cur.id}{workbench === null ? ' (the workbench is not connected)' : ''}. <Link href="/knowledge/memories">Memories</Link>
                    {cur.sheet && <> and its <Link href={`/agents/${encodeURIComponent(cur.id)}`}>full sheet</Link></>} hold the rest.
                  </p>
                )
              )}
              {tab === 'runs' && (
                runs === null ? <p className="muted small">The runs cannot be read here.</p>
                  : mine.length === 0 ? <p className="muted small" data-testid="agents-sheet-no-runs">No recent run of a loop with a step run as {cur.id}.</p> : (
                    <ul className="ag-md-runs">
                      {mine.map((r) => (
                        <li key={r.run_id}><RunPill status={r.status} /> <Link href={`/runs/${encodeURIComponent(r.run_id)}`}>{r.graph_id}</Link> <small className="muted">{when(r.created_at, '')}</small></li>
                      ))}
                    </ul>
                  )
              )}
            </div>
            <p className="muted small ag-md-foot"><FileText size={12} aria-hidden="true" /> {[cur.sheet && 'Sheet: what the agent is meant to be.', cur.workbench && 'Workbench: what loop-engine runs.'].filter(Boolean).join(' ')}</p>
          </>
        )}
      </section>
    </div>
  )
}
