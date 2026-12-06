'use client'
// /agents?view=graph, the Agent Coordination & Capability Graph (spec 0043, after arXiv:2608.21156v2 section 4.3,
// fig. 7 and section 6.2): the workbench's agents, the capabilities each may use, the models, providers and boxes each
// runs on, and the handoffs and collaborations between them that /work records, as one pure-SVG layered graph
// (coordination-graph.ts lays it out). A filter keeps it uncluttered; a click, Enter or Space on a node lights its
// neighbourhood and opens the Node Inspector beside it; Escape clears. Everything shown was read on the server for
// this request: nothing is sampled or made up, and what could not be read is said. Spec 0046: an agent's bound
// connectors are real Agent -> Connector edges, and the Node Inspector lists them.
import { EmptyStateVisual } from './EmptyStateVisual'
import Link from 'next/link'
import { useMemo, useState, type KeyboardEvent } from 'react'
import { AlertTriangle, Check, ExternalLink, Pencil, X } from 'lucide-react'
import {
  AGENT_EDGE_KINDS, CG_FILTERS, activeTasks, buildCoordinationGraph, clip, filterCount, filterGraph, graphNotes, layoutCoordinationGraph, neighborhood, nodeId,
  type CgEdgeKind, type CgFilter, type CgNode, type CoordinationGraph, type CoordinationWork,
} from '@/lib/coordination-graph'
import { STATUS_LABELS as TASK_STATUS_LABELS } from '@/lib/work-board-catalog'
import { ACCESS_MODE_LABELS, CONNECTOR_KIND_LABELS, isPinnedSkill, type WbAgent, type WorkbenchView } from '@/lib/workbench-catalog'
import { agentSlug } from '@/lib/brand-icons'
import { BrandIcon } from './BrandIcon'

const KIND_LABELS: Record<CgNode['kind'], string> = { agent: 'Agent', skill: 'Skill', tool: 'Tool', connector: 'Connector', model: 'Model', box: 'Box', provider: 'Provider' }
const EDGE_ORDER: CgEdgeKind[] = ['handoff', 'depends', 'claim', 'delegates', 'bound', 'primary', 'fallback', 'box', 'served_by', 'uses']
const lead = (kinds: CgEdgeKind[]) => EDGE_ORDER.find((k) => kinds.includes(k)) ?? 'uses'
const RUNTIME_NOTES: Record<string, string> = { 'k8s-job': 'one Kubernetes Job per run', container: 'one container per run', none: 'no box: runs in the engine' }

export function CoordinationGraphView({ view, agents, work, initialFilter = 'all', initialSelected = null, onEdit, onFilter }: {
  view: WorkbenchView; agents: WbAgent[]; work?: CoordinationWork; initialFilter?: CgFilter; initialSelected?: string | null
  onEdit: (agentId: string) => void; onFilter?: (f: CgFilter) => void
}) {
  const live = view.state === 'on' && view.agents !== null
  const full = useMemo(() => buildCoordinationGraph({
    agents: live ? agents : [], models: view.models, providers: view.providers, connectors: view.connectors ?? null,
    tasks: work?.tasks ?? null, events: work?.events ?? null, isPinned: isPinnedSkill,
  }), [live, agents, view.models, view.providers, view.connectors, work])
  const [filter, setFilter] = useState<CgFilter>(initialFilter)
  const shown = useMemo(() => filterGraph(full, filter), [full, filter])
  const l = useMemo(() => layoutCoordinationGraph(shown), [shown])
  const [sel, setSel] = useState<string | null>(() => (initialSelected && full.nodes.some((n) => n.id === initialSelected) ? initialSelected : null))
  const selected = sel && shown.nodes.some((n) => n.id === sel) ? sel : null
  const near = useMemo(() => (selected ? neighborhood(shown, selected) : null), [shown, selected])
  const notes = graphNotes(view, live ? agents : [], work, full)
  const choose = (f: CgFilter) => { setFilter(f); onFilter?.(f) }
  const pick = (id: string) => setSel((s) => (s === id ? null : id))
  const keys = (id: string) => (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(id) }
  }
  const node = selected ? full.nodes.find((n) => n.id === selected) ?? null : null
  const c = full.counts

  return (
    <section className="cg" aria-label="Agent coordination and capability graph" onKeyDown={(e) => { if (e.key === 'Escape') setSel(null) }}>
      <div className="cg-bar">
        <div className="cg-filters" role="group" aria-label="Show">
          {CG_FILTERS.map((f) => (
            <button key={f.id} type="button" className="cg-filter" aria-pressed={filter === f.id} onClick={() => choose(f.id)}>
              {f.label}<span className="cg-n">{filterCount(full, f.id)}</span>
            </button>
          ))}
        </div>
        <p className="cg-sum">
          <b>{c.agents}</b> agent{c.agents === 1 ? '' : 's'} · <b>{c.skills}</b> skill{c.skills === 1 ? '' : 's'} · <b>{c.tools}</b> tool{c.tools === 1 ? '' : 's'} · <b>{c.connectors}</b> connector{c.connectors === 1 ? '' : 's'} (<b>{c.bindings}</b> bound) · <b>{c.models}</b> model{c.models === 1 ? '' : 's'} · <b>{c.providers}</b> provider{c.providers === 1 ? '' : 's'} · <b>{c.boxes}</b> box{c.boxes === 1 ? '' : 'es'} · <b>{c.agentEdges}</b> agent link{c.agentEdges === 1 ? '' : 's'}{work?.tasks ? <> from <b>{c.tasksRead}</b> task{c.tasksRead === 1 ? '' : 's'}</> : null}
        </p>
      </div>
      {notes.length > 0 && <ul className="cg-notes" role="status">{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      <div className="cg-body">
        <div className="cg-canvas" onClick={(e) => { if (e.target === e.currentTarget) setSel(null) }}>
          {shown.nodes.length === 0 ? (
            <EmptyStateVisual compact headingLevel={3} art="agents" title={live ? 'No workbench agent to draw yet' : 'Nothing to draw yet'}
              text={live ? 'The graph links agents, their tasks and handoffs. Activate the starter planner, reviewer and builder in Roster & Studio, and they appear here.' : 'No workbench agent could be read; the starter blueprints are in Roster & Studio.'}
              action={{ href: '/agents', label: 'Open Roster & Studio' }} />
          ) : (
            <svg className="cg-svg" viewBox={`0 0 ${l.width} ${l.height}`} width="100%" style={{ maxWidth: l.width, minWidth: Math.min(l.width, 640), aspectRatio: `${l.width} / ${l.height}` }}
              role="group" aria-labelledby="cg-title" onClick={(e) => { if ((e.target as Element).tagName === 'svg') setSel(null) }}>
              <title id="cg-title">{`Coordination graph: ${shown.nodes.length} nodes in ${l.columns.length} columns, ${shown.edges.length} links`}</title>
              <defs>
                {['m', 'h', 'd'].map((k) => (
                  <marker key={k} id={`cg-arr-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0,0 L10,5 L0,10 z" className={`cg-head ${k}`} />
                  </marker>
                ))}
              </defs>
              <g aria-hidden="true">
                {l.columns.map((col) => <text key={col.label} x={col.x} y={30} className="cg-col-h">{col.label}</text>)}
              </g>
              <g>
                {l.edges.map((e) => {
                  const k = lead(e.kinds)
                  const between = e.kinds.some((x) => AGENT_EDGE_KINDS.includes(x))
                  const state = near ? (near.edges.has(e.id) ? ' lit' : ' dim') : ''
                  return (
                    <path key={e.id} d={e.path} className={`cg-edge k-${k}${between ? ' between' : ''}${state}`}
                      markerEnd={between ? `url(#cg-arr-${k === 'handoff' ? 'h' : k === 'depends' ? 'd' : 'm'})` : undefined}>
                      <title>{`${labelOf(full, e.from)} ${e.label} ${labelOf(full, e.to)}${e.tasks.length ? ` (task${e.tasks.length === 1 ? '' : 's'} ${e.tasks.join(', ')})` : ''}`}</title>
                    </path>
                  )
                })}
              </g>
              <g>
                {l.nodes.map((n) => {
                  const state = near ? (n.id === selected ? ' sel' : near.nodes.has(n.id) ? ' near' : ' dim') : ''
                  const agent = n.kind === 'agent' ? agents.find((a) => nodeId('agent', a.agent_id) === n.id) : undefined
                  return (
                    <g key={n.id} className={`cg-node k-${n.kind}${n.warn ? ' warn' : ''}${state}`} transform={`translate(${n.x},${n.y})`}
                      role="button" tabIndex={0} aria-pressed={n.id === selected} data-node={n.id}
                      aria-label={`${KIND_LABELS[n.kind]} ${n.title}, ${n.sub}. ${n.id === selected ? 'Selected' : 'Select to inspect'}`}
                      onClick={() => pick(n.id)} onKeyDown={keys(n.id)}>
                      <title>{n.title}</title>
                      <rect width={n.w} height={n.h} rx={8} className="cg-box" />
                      <rect x={0} y={6} width={4} height={n.h - 12} rx={2} className="cg-rail" />
                      {agent ? (
                        <>
                          <circle cx={26} cy={n.h / 2} r={15} className={`cg-mono st-${agent.status}`} />
                          <g transform={`translate(${26 - 9},${n.h / 2 - 9})`} className="cg-mono-t"><BrandIcon slug={agentSlug(agent, view.models, view.providers)} size={18} /></g>
                          <text x={48} y={23} className="cg-label">{clip(n.label, 15)}</text>
                          <text x={48} y={40} className="cg-sub">{clip(n.sub, 19)}</text>
                          <circle cx={n.w - 11} cy={11} r={4} className={`cg-sdot st-${agent.status}`} />
                        </>
                      ) : (
                        <>
                          <text x={14} y={17} className="cg-label">{clip(n.label, 20)}</text>
                          <text x={14} y={32} className="cg-sub">{clip(n.sub, 26)}</text>
                        </>
                      )}
                    </g>
                  )
                })}
              </g>
            </svg>
          )}
        </div>
        <Inspector node={node} graph={full} agents={agents} view={view} work={work} onPick={(id) => setSel(id)} onClear={() => setSel(null)} onEdit={onEdit} />
      </div>
      <ul className="cg-legend" aria-label="Legend">
        <li><span className="cg-line h" aria-hidden="true" />handoff (a /work handoff event)</li>
        <li><span className="cg-line d" aria-hidden="true" />dependency between their tasks</li>
        <li><span className="cg-line c" aria-hidden="true" />assigned to one, claimed or created by another</li>
        <li><span className="cg-line b" aria-hidden="true" />bound connector (the agent&apos;s connector_ids)</li>
        <li><span className="cg-line u" aria-hidden="true" />uses, runs on or is served by</li>
        <li><span className="wb-tag warn">unverified</span>not in the pinned catalog, not saved or switched off</li>
      </ul>
    </section>
  )
}

const labelOf = (g: CoordinationGraph, id: string) => g.nodes.find((n) => n.id === id)?.label ?? id

function Inspector({ node, graph, agents, view, work, onPick, onClear, onEdit }: {
  node: CgNode | null; graph: CoordinationGraph; agents: WbAgent[]; view: WorkbenchView; work?: CoordinationWork
  onPick: (id: string) => void; onClear: () => void; onEdit: (agentId: string) => void
}) {
  if (!node) {
    return (
      <aside className="cg-insp" aria-label="Node inspector">
        <h3>Node Inspector</h3>
        <p className="wb-hint">Select a node (click, or Tab to it and press Enter) to light its neighbourhood and read what it is. Escape clears.</p>
        <dl className="wb-kv">
          {graph.lanes.map((l) => <div key={l.id}><dt>{l.label}</dt><dd>{l.count}</dd></div>)}
          <div><dt>Links between agents</dt><dd>{graph.counts.agentEdges}</dd></div>
          <div><dt>Open tasks read</dt><dd>{work?.tasks ? graph.counts.openTasks : 'Unavailable'}</dd></div>
        </dl>
      </aside>
    )
  }
  const head = (
    <header className="cg-insp-h">
      <span className={`cg-kind k-${node.kind}`}>{KIND_LABELS[node.kind]}</span>
      <h3 title={node.title}>{node.label}</h3>
      <button type="button" className="wb-ibtn" aria-label="Clear the selection" onClick={onClear}><X size={15} aria-hidden="true" /></button>
    </header>
  )
  const agent = node.kind === 'agent' ? agents.find((a) => nodeId('agent', a.agent_id) === node.id) ?? null : null
  if (agent) {
    const tasks = activeTasks(work?.tasks, agent.agent_id)
    const links = graph.edges.filter((e) => (e.from === node.id || e.to === node.id) && e.kinds.some((k) => AGENT_EDGE_KINDS.includes(k)))
    const model = (id: string | null) => {
      if (!id) return 'None'
      const m = view.models?.find((x) => x.model_id === id)
      const p = m ? view.providers?.find((x) => x.provider_id === m.provider_id) : undefined
      return m ? `${id} · ${p?.display_name ?? m.provider_id}${m.enabled ? '' : ' (switched off)'}` : `${id}${view.models ? ' (not in the workbench)' : ''}`
    }
    const connectors = view.connectors ?? null
    const bound = agent.connector_ids ?? []
    return (
      <aside className="cg-insp" aria-label="Node inspector">
        {head}
        <p className="cg-insp-sub"><span className={`wb-pill st-${agent.status}`}><span className="wb-dot" aria-hidden="true" />{agent.status}</span> <code>{agent.handle}</code> <span className="muted">{agent.agent_id}</span></p>
        <dl className="wb-kv">
          <div><dt>Role</dt><dd>{agent.role || 'Not set'}</dd></div>
          <div><dt>Primary model</dt><dd>{model(agent.primary_model)}</dd></div>
          <div><dt>Fallback model</dt><dd>{model(agent.fallback_model)}</dd></div>
          <div><dt>Box</dt><dd>{agent.box_runtime === 'none' ? 'No box: runs in the engine' : `${agent.box_target} · ${agent.box_runtime} (${RUNTIME_NOTES[agent.box_runtime]})`}</dd></div>
        </dl>
        <h4>Skills <span className="muted">{agent.skills.length}</span></h4>
        {agent.skills.length ? (
          <ul className="cg-tags">
            {agent.skills.map((s) => isPinnedSkill(s)
              ? <li key={s} className="wb-tag ok" title="At the pinned commit"><Check size={11} aria-hidden="true" /> {s}</li>
              : <li key={s} className="wb-tag warn" title="Not a skill at the pinned commit"><AlertTriangle size={11} aria-hidden="true" /> unverified slug {s}</li>)}
          </ul>
        ) : <p className="wb-hint">No skill.</p>}
        <h4>Tools <span className="muted">{agent.tools.length}</span></h4>
        {agent.tools.length ? <ul className="cg-tags">{agent.tools.map((t) => <li key={t} className="wb-tag">{t}</li>)}</ul> : <p className="wb-hint">No tool granted.</p>}
        <h4>Connectors <span className="muted">{bound.length}</span></h4>
        {bound.length ? (
          <ul className="cg-tasks">
            {bound.map((id) => {
              const c = connectors?.find((x) => x.id === id)
              return <li key={id}><button type="button" className="cg-link" onClick={() => onPick(nodeId('connector', id))}>{c?.name ?? id}</button> <span className="muted">{c ? `${CONNECTOR_KIND_LABELS[c.kind]} · ${ACCESS_MODE_LABELS[c.access_mode]}` : 'not saved on /connect'}</span></li>
            })}
          </ul>
        ) : <p className="wb-hint">{connectors === null ? `Connectors cannot be read${view.notes.connectors ? `: ${view.notes.connectors}` : ''}.`
          : connectors.length ? `No connector bound to this agent; ${connectors.length} saved on /connect. Bind one in Tools & MCP.` : 'No connector saved on /connect.'}</p>}
        <h4>Active tasks <span className="muted">{work?.tasks ? tasks.length : '—'}</span></h4>
        {!work?.tasks ? <p className="wb-hint">Tasks unavailable: {work?.note ?? 'the board was not read'}.</p>
          : tasks.length ? (
            <ul className="cg-tasks">
              {tasks.map((t) => <li key={t.id}><Link href={`/work?task=${encodeURIComponent(t.id)}`}>{t.title}</Link> <span className="wb-tag">{TASK_STATUS_LABELS[t.status]}</span>{t.claimed_by === agent.agent_id && <span className="wb-tag">claimed</span>}</li>)}
            </ul>
          ) : <p className="wb-hint">No open task assigned to or claimed by this agent.</p>}
        {links.length > 0 && (
          <>
            <h4>Links with agents</h4>
            <ul className="cg-tasks">
              {links.map((e) => {
                const other = e.from === node.id ? e.to : e.from
                return <li key={e.id}>{e.from === node.id ? 'to' : 'from'} <button type="button" className="cg-link" onClick={() => onPick(other)}>{labelOf(graph, other)}</button> <span className="muted">{e.label}</span></li>
              })}
            </ul>
          </>
        )}
        <div className="cg-insp-acts">
          <button type="button" className="btn primary sm" onClick={() => onEdit(agent.agent_id)}><Pencil size={14} aria-hidden="true" />Edit in Studio</button>
          <Link className="btn sm" href="/work"><ExternalLink size={14} aria-hidden="true" />Open /work</Link>
        </div>
      </aside>
    )
  }
  const connector = node.kind === 'connector' ? view.connectors?.find((x) => nodeId('connector', x.id) === node.id) ?? null : null
  const what: Record<CgNode['kind'], string> = {
    agent: '', skill: node.warn ? 'A skill slug an agent names that is not a skill of jonhill90/skills at the pinned commit: unverified.' : 'A skill of jonhill90/skills at the pinned commit.',
    tool: 'A hub-mcp or worker tool the agents below are granted.', connector: 'A system saved on /connect; the agents below are bound to it, and their prompts list it and its actions.',
    model: 'A model the agents below name, as primary or fallback.', box: 'Where the agents below run: a compute target and its runtime.',
    provider: 'The provider that serves the models these agents name.',
  }
  const served = node.kind === 'provider' ? graph.edges.filter((e) => e.to === node.id).map((e) => labelOf(graph, e.from)) : []
  return (
    <aside className="cg-insp" aria-label="Node inspector">
      {head}
      <p className="cg-insp-sub muted">{node.sub}</p>
      <p>{what[node.kind]}</p>
      {connector && (
        <dl className="wb-kv">
          <div><dt>Kind</dt><dd>{CONNECTOR_KIND_LABELS[connector.kind]}</dd></div>
          <div><dt>Access</dt><dd>{ACCESS_MODE_LABELS[connector.access_mode]}</dd></div>
          <div><dt>Enabled</dt><dd>{connector.enabled ? 'yes' : 'no'}</dd></div>
        </dl>
      )}
      {served.length > 0 && <><h4>Serves</h4><ul className="cg-tags">{served.map((s) => <li key={s} className="wb-tag">{s}</li>)}</ul></>}
      <h4>Used by <span className="muted">{node.agents.length}</span></h4>
      {node.agents.length ? (
        <ul className="cg-tasks">
          {node.agents.map((id) => <li key={id}><button type="button" className="cg-link" onClick={() => onPick(nodeId('agent', id))}>{labelOf(graph, nodeId('agent', id))}</button> <span className="muted">{id}</span></li>)}
        </ul>
      ) : <p className="wb-hint">{node.kind === 'connector' ? 'No agent is bound to this connector yet: bind it on /agents, in Tools & MCP.' : 'No agent.'}</p>}
    </aside>
  )
}
