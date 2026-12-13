'use client'
// /agents, the A1 Agents Studio (spec 0036): a roster of the workbench's agents on the left and the selected one's
// tabbed workbench on the right, read on the server through /api/v1/workbench/* and changed through it. Only an admin
// with loop control on may change anything; anyone else sees the same studio read-only. The agent sheets from the
// catalog are listed below the roster, each linking to its full page, so the page says something true with loop
// control off. Spec 0042: the Skills tab is jonhill90/skills at the pinned commit, and a saved slug outside it is marked
// unverified; the Box tab shows the agent's Job and NetworkPolicy as loop-engine builds them (GET .../box-spec).
// Spec 0043: a view switch above it, Roster & Studio | Coordination Graph (?view=graph, kept in the address with
// history.replaceState), the graph drawn by CoordinationGraphSvg.tsx from the same read and the /work board's tasks.
// Spec 0046: Tools & MCP binds saved connectors to the agent (connector_ids), and the Box tab adds the Live Box & Watch
// panel (AgentBoxWatch.tsx): launch, follow the event and log feed, send a command, stop.
// Spec 0047: each roster card badges its primary model's lane (Subscription · acpx, Open-Weight · fast or API).
// Spec 0050: a third view, Box Builder & Templates (?view=boxes, BoxTemplateBuilder.tsx), and the Live Coordination
// Timeline (CoordinationTimeline.tsx) beside the Coordination Graph and the Box Builder.
// Spec 0058: the page passes HUB_ENABLE_BOX_TTY down (boxTty), and the Box tab's panel adds the interactive terminal
// and watch view when it is on.
// Spec 0067: the Box Builder & Templates view moved to /systems (Infra); a link under the view switch points there, and
// New Agent opens as a centered modal.
// Roster default: full card grid (RosterGrid) with a 1-click Cards | Split Sheet toggle in the toolbar
// (design spec fnv1a-7e19f85e 6A's AgentRosterSheet remains 1 click away or via ?layout=sheet).
import Link from 'next/link'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, ArrowLeft, Bot, Box, Boxes, Check, Columns2, Copy, Cpu, FileText, LayoutGrid, Lock, LockOpen, MessageSquare, Pin, Plus, Save, Search, ShieldCheck, Sparkles, Trash2, Wrench, X } from 'lucide-react'
import {
  AGENT_STATUS_CHOICES, AGENT_TABS, BOX_RUNTIME_CHOICES, BOX_TARGET_CHOICES, MAX_DEPTH, SKILL_CATEGORIES, SKILLS_CATALOG, SKILLS_PINNED_REF, TEMPLATES, TOOLS,
  draftBody, filterSkills, formatRule, isPinnedSkill, money, newAgentBody, num, parseRule, toDraft, toggle,
  ACCESS_MODE_LABELS, CONNECTOR_KIND_LABELS, CONNECTOR_STATUS_LABELS,
  type AgentDraft, type AgentTab, type BoxSpec, type SkillCategory, type WbAgent, type WbConnector, type WbModel, type WbProvider, type WorkbenchView,
} from '@/lib/workbench-catalog'
import { agentPath, boxSpecPath, send, sentence } from './workbench-api'
import { CoordinationGraphView } from './CoordinationGraphSvg'
import { CoordinationTimeline } from './CoordinationTimeline'
import type { BoxTemplatesRead } from '@/lib/box-templates'
import type { RunSummary } from '@/lib/hub'
import { AgentBoxWatch } from './AgentBoxWatch'
import { LaneBadge } from './LaneBadge'
import { StarterBlueprints } from './StarterBlueprints'
import { RolePictogram } from './RolePictogram'
import { STARTER_BLUEPRINTS, STARTER_STATUS } from '@/lib/starter-blueprints'
import { BrandIcon } from './BrandIcon'
import { agentSlug } from '@/lib/brand-icons'
import { modelLane } from '@/lib/open-weight'
import { cgFilter, nodeId, type CgFilter, type CoordinationWork } from '@/lib/coordination-graph'
import { parseAgentsView, type AgentsRosterLayout, type AgentsView } from '@/lib/page-views'
import { PageViewSwitcher, usePageView, type PageViewTab } from './PageViewSwitcher'
import { AgentRosterSheet } from './AgentRosterSheet'
import { rosterEntries, type GraphAgents } from '@/lib/agent-roster'

/** An agent sheet from the catalog; its model, skills and tools when the page read them (the 6A sheet's Tools tab). */
export interface SheetRef { id: string; name: string; purpose: string; model?: string | null; skills?: string[]; tools?: string[] }

const TAB_ICONS: Record<AgentTab, typeof Bot> = { identity: FileText, skills: Sparkles, tools: Wrench, policy: Cpu, box: Box }

const READ_ONLY = 'Read-only: changes need loop control on and an admin (lab-admins)'
const TARGET_NOTES: Record<string, string> = { c1: 'The lab\'s C1 cluster', talos: 'The Talos cluster', azure: 'Azure, through OpenTofu' }
const RUNTIME_NOTES: Record<string, string> = { 'k8s-job': 'One Kubernetes Job per run', container: 'One container per run', none: 'No box: runs in the engine' }

type Feedback = { kind: 'ok' | 'error'; text: string } | null

export function StatusPill({ status }: { status: string }) {
  return <span className={`wb-pill st-${status}`}><span className="wb-dot" aria-hidden="true" />{status}</span>
}

export type { AgentsView, AgentsRosterLayout }

/** The address with one query value set, or dropped when null; the others kept. */
function remember(values: Record<string, string | null>) {
  const u = new URL(window.location.href)
  for (const [k, v] of Object.entries(values)) { if (v === null) u.searchParams.delete(k); else u.searchParams.set(k, v) }
  window.history.replaceState(window.history.state, '', u)
}

export function AgentsStudioClient({ view, sheets, sheetsNote, initialAgent, initialTab, initialNew, work, initialView = 'roster', initialFilter, initialLayout = 'cards', runs = null, boxTty = false, roster = null, builder = null, agentGraphs = [] }: {
  view: WorkbenchView; sheets: SheetRef[]; sheetsNote: string | null; initialAgent?: string; initialTab?: AgentTab; initialNew?: boolean
  work?: CoordinationWork; initialView?: AgentsView; initialFilter?: string; initialLayout?: AgentsRosterLayout
  /** The roster's live card grid (server-rendered) and the Profile Builder; each fills its top-bar tab. With no `roster`,
   *  the Roster tab is the studio itself (the workbench agents' list and editor). */
  roster?: ReactNode; builder?: ReactNode
  /** Spec 0050: the recent loop runs for the timeline. The box templates are /systems' since spec 0067 (unused here). */
  templates?: BoxTemplatesRead; runs?: RunSummary[] | null
  /** Spec 0058: HUB_ENABLE_BOX_TTY, read by the page on this request: the Box tab's terminal and watch view. */
  boxTty?: boolean
  /** 6A: the graphs' node → agent maps, for the sheet's Runs tab. */
  agentGraphs?: readonly GraphAgents[]
}) {
  const [mode, selectMode] = usePageView<AgentsView>(initialView, parseAgentsView, 'roster')
  const [rosterLayout, setRosterLayout] = useState<AgentsRosterLayout>(initialLayout)
  const pickLayout = (next: AgentsRosterLayout) => { setRosterLayout(next); remember({ layout: next === 'cards' ? null : next }) }
  // The Roster tab shows the card grid; a card's edit link (?agent=, ?new=1) or the button below opens the studio editor.
  const [editing, setEditing] = useState(Boolean(initialAgent) || Boolean(initialNew))
  useEffect(() => { if (initialAgent || initialNew) setEditing(true) }, [initialAgent, initialNew])
  const studio = editing || !roster
  const live = view.state === 'on' && view.agents !== null
  const [agents, setAgents] = useState<WbAgent[]>(view.agents ?? [])
  const [selected, setSelected] = useState<string | null>(() => (view.agents?.find((a) => a.agent_id === initialAgent) ?? view.agents?.[0])?.agent_id ?? null)
  const [tab, setTab] = useState<AgentTab>(initialTab ?? 'identity')
  const [q, setQ] = useState('')
  const [drawer, setDrawer] = useState(Boolean(initialNew) && view.canWrite)
  const [notice, setNotice] = useState<string | null>(null)
  const agent = agents.find((a) => a.agent_id === selected) ?? null
  const shown = agents.filter((a) => `${a.display_name} ${a.handle} ${a.agent_id} ${a.primary_model ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()))
  const sheetIds = new Set(sheets.map((s) => s.id))
  const boxes = agents.filter((a) => a.box_runtime !== 'none').length
  const usage = view.usage

  const added = (a: WbAgent) => { setAgents((xs) => [...xs, a].sort((x, y) => x.agent_id.localeCompare(y.agent_id))); setSelected(a.agent_id); setTab('identity'); setDrawer(false); setNotice(`Created ${a.agent_id}.`) }
  const replaced = (a: WbAgent) => { setAgents((xs) => xs.map((x) => (x.agent_id === a.agent_id ? a : x))); setNotice(`Saved ${a.agent_id} as v${a.version}.`) }
  const removed = (id: string) => {
    const rest = agents.filter((x) => x.agent_id !== id)
    setAgents(rest); setSelected(rest[0]?.agent_id ?? null); setNotice(`Deleted ${id}.`)
  }
  const pick = (id: string) => { setSelected(id); setNotice(null) }
  const timeline = <CoordinationTimeline initial={{ tasks: work?.tasks ?? null, events: work?.events ?? [], runs, boxes: null }} agents={agents} models={view.models} providers={view.providers} live={view.state === 'on'} />
  const tabs: readonly PageViewTab<AgentsView>[] = [
    { id: 'roster', label: 'Roster', badge: roster || live ? agents.length || undefined : undefined },
    { id: 'graph', label: 'Coordination Graph' },
    ...(builder ? [{ id: 'builder' as const, label: 'Profile Builder' }] : []),
  ]
  const entries = useMemo(() => rosterEntries(live ? agents : null, sheets), [live, agents, sheets])
  const editInStudio = (id: string) => { setSelected(id); setTab('identity'); setNotice(null); setEditing(true); selectMode('roster'); remember({ agent: id, filter: null }) }

  return (
    <>
    <div className="hub-sf-fill" data-testid="agents-views">
    <PageViewSwitcher tabs={tabs} active={mode} onSelect={selectMode} ariaLabel="Agents views" idPrefix="agents" testId="agents-view-switcher"
      trailing={<Link className="ag-boxes-link" href="/systems/sandboxes" data-testid="agents-boxes-link"><Boxes size={15} aria-hidden="true" />Sandboxes &amp; Boxes →</Link>} />
    {mode === 'graph' ? (
      <div role="tabpanel" id="agents-panel-graph" aria-labelledby="agents-tab-graph" className="hub-sf-scroll">
        <div className="ag-with-timeline">
          <CoordinationGraphView view={view} agents={agents} work={work} initialFilter={cgFilter(initialFilter)}
            initialSelected={initialAgent && agents.some((a) => a.agent_id === initialAgent) ? nodeId('agent', initialAgent) : null}
            onEdit={editInStudio} onFilter={(f: CgFilter) => remember({ filter: f === 'all' ? null : f })} />
          {timeline}
        </div>
      </div>
    ) : mode === 'builder' && builder ? (
      <div role="tabpanel" id="agents-panel-builder" aria-labelledby="agents-tab-builder" className="hub-sf-scroll" data-testid="agents-profile-builder">{builder}</div>
    ) : !studio ? (
      <div role="tabpanel" id="agents-panel-roster" aria-labelledby="agents-tab-roster" className="hub-sf-fill ag-md-pane" data-testid="agents-roster-pane" data-layout={rosterLayout}>
        <div className="ag-roster-bar">
          <button type="button" className="btn sm" data-testid="agents-open-studio" onClick={() => setEditing(true)}><Wrench size={15} aria-hidden="true" />Edit workbench agents</button>
          <button type="button" className="btn primary sm" disabled={!view.canWrite} title={view.canWrite ? 'Create a workbench agent' : READ_ONLY} onClick={() => { setEditing(true); setDrawer(true) }}><Plus size={15} aria-hidden="true" />New Agent</button>
          {!live && <span className="muted small">{absenceText(view)}</span>}
          <div className="ag-layout-switch" role="group" aria-label="Roster layout" data-testid="agents-roster-layout">
            <button type="button" className={`ag-layout-btn${rosterLayout === 'cards' ? ' on' : ''}`} aria-pressed={rosterLayout === 'cards'} data-testid="agents-layout-cards" onClick={() => pickLayout('cards')}>
              <LayoutGrid size={14} aria-hidden="true" />Cards
            </button>
            <button type="button" className={`ag-layout-btn${rosterLayout === 'sheet' ? ' on' : ''}`} aria-pressed={rosterLayout === 'sheet'} data-testid="agents-layout-sheet" onClick={() => pickLayout('sheet')}>
              <Columns2 size={14} aria-hidden="true" />Split Sheet
            </button>
          </div>
        </div>
        {rosterLayout === 'cards' ? (
          <div className="hub-sf-scroll ag-cards-pane" data-testid="agents-cards-pane">{roster}</div>
        ) : (
          <AgentRosterSheet entries={entries} workbench={live ? agents : null} runs={runs} map={agentGraphs} note={sheetsNote} onEdit={editInStudio} />
        )}
      </div>
    ) : (
    <div role="tabpanel" id="agents-panel-roster" aria-labelledby="agents-tab-roster" className="hub-sf-scroll">
    {roster && <div className="ag-roster-bar"><button type="button" className="btn sm" data-testid="agents-back-to-roster" onClick={() => setEditing(false)}><ArrowLeft size={15} aria-hidden="true" />Roster</button></div>}
    <div className="wb-studio">
      <aside className="wb-roster" aria-label="Agents">
        <div className="wb-ro-head">
          <div className="wb-ro-r1">
            <strong>Agents</strong><span className="wb-count">{live ? agents.length : '—'}</span>
            <button type="button" className="btn primary sm wb-new" disabled={!view.canWrite} title={view.canWrite ? 'Create a workbench agent' : READ_ONLY} onClick={() => setDrawer(true)}>
              <Plus size={15} aria-hidden="true" />New Agent
            </button>
          </div>
          <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter agents…" aria-label="Filter agents" /></label>
        </div>
        <div className="wb-ro-list">
          {live && shown.map((a) => (
            <div key={a.agent_id} className={`wb-ag${a.agent_id === selected ? ' on' : ''}`}>
              <button type="button" className="wb-ag-pick" aria-pressed={a.agent_id === selected} onClick={() => pick(a.agent_id)}>
                <span className={`wb-mono st-${a.status}`} aria-hidden="true"><BrandIcon slug={agentSlug(a, view.models, view.providers)} size={18} /></span>
                <span className="wb-ag-t"><b>{a.display_name}</b><small>{a.handle} · {a.primary_model ?? 'no model'}</small>
                  {(() => {
                    const model = (view.models ?? []).find((m) => m.model_id === a.primary_model) ?? null
                    const lane = modelLane(model, view.providers)
                    return lane && <LaneBadge lane={lane} latency_ms={model?.latency_ms} tokens_per_sec={model?.tokens_per_sec} />
                  })()}</span>
                <span className={`wb-sdot st-${a.status}`} title={a.status} aria-label={a.status} />
              </button>
              {sheetIds.has(a.agent_id) && <Link className="wb-ag-sheet" href={`/agents/${encodeURIComponent(a.agent_id)}`} aria-label={`${a.display_name}'s full sheet`} title="Open the full sheet"><FileText size={14} aria-hidden="true" /></Link>}
            </div>
          ))}
          {live && agents.length > 0 && shown.length === 0 && <p className="wb-empty-s">Nothing matches.</p>}
          {(!live || agents.length === 0) && (
            <>
              <p className="wb-ro-sec">Starter blueprints <span className="muted">not yet activated</span></p>
              {STARTER_BLUEPRINTS.map((b) => (
                <div key={b.id} className="wb-ag wb-blueprint" title={STARTER_STATUS}>
                  <span className="wb-mono blueprint" aria-hidden="true"><RolePictogram role={b.role} size={22} /></span>
                  <span className="wb-ag-t"><b>{b.name}</b><small>{b.handle} · blueprint</small></span>
                </div>
              ))}
            </>
          )}
          {sheets.length > 0 && (
            <>
              <p className="wb-ro-sec">Agent sheets <span className="muted">read-only</span></p>
              {sheets.map((s) => (
                <Link key={s.id} className="wb-ag wb-sheet" href={`/agents/${encodeURIComponent(s.id)}`}>
                  <span className="wb-mono sheet" aria-hidden="true"><FileText size={16} /></span>
                  <span className="wb-ag-t"><b>{s.name}</b><small>{s.purpose}</small></span>
                </Link>
              ))}
            </>
          )}
          {sheetsNote && <p className="wb-empty-s">Agent sheets: {sheetsNote}</p>}
        </div>
        <dl className="wb-ro-foot" aria-label="Fleet summary">
          <div><dt>Spend today</dt><dd>{usage ? (usage.calls === 0 ? 'No calls yet' : money(usage.cost_usd)) : 'Unavailable'}</dd></div>
          <div><dt>Calls today</dt><dd>{usage ? num(usage.calls) : 'Unavailable'}</dd></div>
          <div><dt>Configured boxes</dt><dd>{live ? boxes : 'Unavailable'}</dd></div>
        </dl>
      </aside>

      <section className="wb-editor" aria-label="Agent workbench">
        {notice && <p className="wb-note ok wb-notice" role="status">{notice}</p>}
        {!live ? (
          <StarterBlueprints why={<><strong>Not connected.</strong> {absenceText(view)} These are the starter agents the bundled loop graphs name.</>} />
        )
          : agent ? <AgentEditor key={`${agent.agent_id}:${agent.version}`} agent={agent} models={view.models ?? []} providers={view.providers ?? []} modelsNote={view.notes.models ?? null} connectors={view.connectors ?? null} connectorsNote={view.notes.connectors ?? null} canWrite={view.canWrite} boxTty={boxTty} tab={tab} setTab={setTab} onSaved={replaced} onDeleted={removed} />
          : (
            <StarterBlueprints why="No workbench agent yet. An agent here is a row in loop-engine's workbench: its identity, skills, tools, model, ceilings and box. These three are what the bundled loop graphs expect."
              action={<button type="button" className="btn primary sm" disabled={!view.canWrite} title={view.canWrite ? undefined : READ_ONLY} onClick={() => setDrawer(true)}><Plus size={16} aria-hidden="true" />New Agent</button>} />
          )}
      </section>
      {drawer && <NewAgentModal taken={agents.map((a) => a.agent_id)} onClose={() => setDrawer(false)} onCreated={added} />}
    </div>
    </div>
    )}
    </div>
    </>
  )
}

/** Why there is no live workbench: loop control off, no session, or the agents' read failed. */
function absenceText(view: WorkbenchView): string {
  return view.state === 'off' ? 'Loop control is off: LOOP_ENGINE_API_URL is not set, so the app keeps no workbench agents. The agent sheets on the left still open.'
    : view.state === 'signed_out' ? 'Sign in to read the workbench.'
    : `The workbench agents cannot be read: ${view.notes.agents ?? 'loop-engine could not be reached'}.`
}

function AgentEditor({ agent, models, providers = [], modelsNote, connectors, connectorsNote, canWrite, boxTty = false, tab, setTab, onSaved, onDeleted }: {
  agent: WbAgent; models: WbModel[]; providers?: WbProvider[]; modelsNote: string | null; connectors: WbConnector[] | null; connectorsNote: string | null
  canWrite: boolean; boxTty?: boolean; tab: AgentTab; setTab: (t: AgentTab) => void
  onSaved: (a: WbAgent) => void; onDeleted: (id: string) => void
}) {
  const base = useMemo(() => toDraft(agent), [agent])
  const [d, setD] = useState<AgentDraft>(base)
  const [busy, setBusy] = useState(false)
  const [fb, setFb] = useState<Feedback>(null)
  const [confirm, setConfirm] = useState(false)
  const dirty = JSON.stringify(d) !== JSON.stringify(base)
  const set = <K extends keyof AgentDraft>(k: K, v: AgentDraft[K]) => { setD((x) => ({ ...x, [k]: v })); setFb(null) }

  async function save() {
    const b = draftBody(d, agent.version)
    if ('error' in b) { setFb({ kind: 'error', text: b.error }); return }
    setBusy(true)
    const r = await send<{ agent: WbAgent }>('PUT', agentPath(agent.agent_id), b.body)
    setBusy(false)
    if (r.ok) { onSaved(r.result.agent); return }
    setFb({ kind: 'error', text: r.status === 409 ? 'This agent changed since it was read; reload the page to see the new version.' : sentence(r.error) })
  }
  async function remove() {
    setBusy(true)
    const r = await send('DELETE', agentPath(agent.agent_id))
    setBusy(false)
    if (r.ok) onDeleted(agent.agent_id)
    else { setConfirm(false); setFb({ kind: 'error', text: sentence(r.error) }) }
  }

  return (
    <>
      <header className="wb-ed-head">
        <span className={`wb-mono lg st-${d.status}`} aria-hidden="true"><BrandIcon slug={agentSlug({ primary_model: d.primary_model || null }, models, providers)} size={24} /></span>
        <div className="wb-ed-t">
          <div className="wb-ed-nm"><h2>{d.display_name || agent.display_name}</h2><StatusPill status={d.status} /><span className="wb-ver">v{agent.version}</span></div>
          <small className="muted">{d.handle} · {agent.agent_id} · owner {d.owner}</small>
        </div>
        <div className="wb-ed-acts">
          {dirty && canWrite && <span className="wb-dirty">Unsaved changes</span>}
          <Link className="btn sm" href={`/chat?agent=${encodeURIComponent(agent.agent_id)}`} title="Talk to this agent on /chat"><MessageSquare size={15} aria-hidden="true" />Open in Chat</Link>
          {confirm ? (
            <span className="wb-confirm" role="group" aria-label="Confirm delete">
              <span>Delete {agent.agent_id}?</span>
              <button type="button" className="btn sm danger" disabled={busy} onClick={remove}>Delete</button>
              <button type="button" className="btn sm" onClick={() => setConfirm(false)}>Keep</button>
            </span>
          ) : (
            <button type="button" className="btn sm" disabled={!canWrite || busy} title={canWrite ? 'Delete this agent' : READ_ONLY} onClick={() => setConfirm(true)}><Trash2 size={15} aria-hidden="true" />Delete</button>
          )}
          <button type="button" className="btn primary sm" disabled={!canWrite || busy || !dirty} title={canWrite ? (dirty ? 'Save to loop-engine' : 'Nothing to save') : READ_ONLY} onClick={save}><Save size={15} aria-hidden="true" />{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </header>
      {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}
      <div className="wb-tabs" role="tablist" aria-label="Agent workbench">
        {AGENT_TABS.map((t) => {
          const Icon = TAB_ICONS[t.id]
          return (
          <button key={t.id} type="button" role="tab" id={`wb-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="wb-panel" onClick={() => setTab(t.id)}>
            <Icon size={15} aria-hidden="true" />{t.label}
            {t.id === 'skills' && <span className="wb-n">{d.skills.length}</span>}
            {t.id === 'tools' && <span className="wb-n">{d.tools.length + d.connector_ids.length}</span>}
          </button>
          )
        })}
      </div>
      <div className="wb-panel" id="wb-panel" role="tabpanel" aria-labelledby={`wb-tab-${tab}`}>
        {tab === 'skills' ? <SkillsTab chosen={d.skills} onChange={(v) => set('skills', v)} ro={!canWrite} />
          : (
            <fieldset className="wb-fs" disabled={!canWrite}>
              {tab === 'identity' && <IdentityTab d={d} set={set} />}
              {tab === 'tools' && <ToolsTab chosen={d.tools} onChange={(v) => set('tools', v)} />}
              {tab === 'tools' && <ConnectorsBind bound={d.connector_ids} connectors={connectors} note={connectorsNote} onChange={(v) => set('connector_ids', v)} />}
              {tab === 'policy' && <PolicyTab d={d} set={set} models={models} modelsNote={modelsNote} />}
              {tab === 'box' && <BoxTab d={d} set={set} />}
            </fieldset>
          )}
        {tab === 'box' && <BoxSpecCard agent={agent} dirty={d.box_runtime !== agent.box_runtime || d.box_target !== agent.box_target || d.box_gui_vnc !== agent.box_gui_vnc || d.skills.length !== agent.skills.length} />}
        {tab === 'box' && <AgentBoxWatch agent={agent} canWrite={canWrite} ttyEnabled={boxTty} />}
      </div>
    </>
  )
}

type Setter = <K extends keyof AgentDraft>(k: K, v: AgentDraft[K]) => void

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`wb-fld${wide ? ' wide' : ''}`}><span>{label}</span>{children}</label>
}

function IdentityTab({ d, set }: { d: AgentDraft; set: Setter }) {
  const [rule, setRule] = useState('')
  const rules = d.rules.map(parseRule)
  const addRule = () => { const t = rule.trim(); if (!t) return; set('rules', [...d.rules, t]); setRule('') }
  return (
    <div className="wb-idgrid">
      <section className="wb-box">
        <h3>Identity</h3>
        <div className="wb-frow">
          <Field label="Display Name"><input value={d.display_name} maxLength={128} onChange={(e) => set('display_name', e.target.value)} /></Field>
          <Field label="Handle"><input value={d.handle} maxLength={65} onChange={(e) => set('handle', e.target.value)} spellCheck={false} /></Field>
        </div>
        <div className="wb-frow">
          <Field label="Role" wide><input value={d.role} maxLength={500} onChange={(e) => set('role', e.target.value)} placeholder="What this agent is for" /></Field>
        </div>
        <div className="wb-frow">
          <Field label="Status"><select value={d.status} onChange={(e) => set('status', e.target.value as AgentDraft['status'])}>{AGENT_STATUS_CHOICES.map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
          <Field label="Owner"><input value={d.owner} maxLength={128} onChange={(e) => set('owner', e.target.value)} /></Field>
        </div>
      </section>
      <section className="wb-box wb-soul">
        <h3>SOUL.md <small>persona, voice and judgment</small></h3>
        <textarea aria-label="SOUL.md" value={d.soul_md} maxLength={16000} onChange={(e) => set('soul_md', e.target.value)} spellCheck={false} placeholder="Who this agent is, in its own words." />
        <p className="wb-hint">{[...d.soul_md].length.toLocaleString('en-US')} / 16,000 characters</p>
      </section>
      <section className="wb-box">
        <h3>RULES.md <small>hard constraints</small><span className="wb-hint r"><Lock size={12} aria-hidden="true" /> locked = kept as policy</span></h3>
        {rules.length ? (
          <ol className="wb-rules">
            {rules.map((r, i) => (
              <li key={i} className={r.locked ? 'locked' : undefined}>
                <span className="wb-rule-t">{r.text}</span>
                <button type="button" className="wb-ibtn" aria-pressed={r.locked} aria-label={r.locked ? `Unlock rule ${i + 1}` : `Lock rule ${i + 1}`} title={r.locked ? 'Locked: unlock to remove' : 'Lock as policy'}
                  onClick={() => set('rules', d.rules.map((x, j) => (j === i ? formatRule(r.text, !r.locked) : x)))}>
                  {r.locked ? <Lock size={13} aria-hidden="true" /> : <LockOpen size={13} aria-hidden="true" />}
                </button>
                <button type="button" className="wb-ibtn x" disabled={r.locked} aria-label={`Remove rule ${i + 1}`} title={r.locked ? 'Unlock before removing' : 'Remove'} onClick={() => set('rules', d.rules.filter((_, j) => j !== i))}><X size={13} aria-hidden="true" /></button>
              </li>
            ))}
          </ol>
        ) : <p className="wb-hint">No rule yet.</p>}
        <div className="wb-addrule">
          <input value={rule} maxLength={500} onChange={(e) => setRule(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRule() } }} placeholder="Add a rule…" aria-label="New rule" />
          <button type="button" className="btn sm" disabled={!rule.trim() || d.rules.length >= 64} onClick={addRule}><Plus size={14} aria-hidden="true" />Add</button>
        </div>
      </section>
    </div>
  )
}

function SkillsTab({ chosen, onChange, ro }: { chosen: string[]; onChange: (v: string[]) => void; ro: boolean }) {
  const [q, setQ] = useState('')
  const [cat, setCat] = useState<SkillCategory>('all')
  const [only, setOnly] = useState(false)
  const shown = filterSkills(q, cat, chosen, only)
  const unverified = chosen.filter((s) => !isPinnedSkill(s))
  return (
    <>
      <p className="wb-pinrow">
        <span className="wb-pin" title={SKILLS_CATALOG.pinned_commit}><Pin size={13} aria-hidden="true" />pinned @ <code>{SKILLS_PINNED_REF}</code></span>
        <span className="muted">{SKILLS_CATALOG.skills.length} skills of {SKILLS_CATALOG.source_repo}, each with the sha256 of its SKILL.md</span>
      </p>
      {unverified.length > 0 && (
        <p className="wb-unv" role="status"><AlertTriangle size={14} aria-hidden="true" /><span>Saved, but not a skill at the pinned commit:</span>
          {unverified.map((s) => <button key={s} type="button" className="wb-tag warn wb-unv-x" disabled={ro} title="Remove this slug" onClick={() => onChange(toggle(chosen, s))}><span className="wb-unv-l">unverified slug</span> {s} <X size={11} aria-hidden="true" /></button>)}
        </p>
      )}
      <div className="wb-tools-bar">
        <label className="wb-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search skills…" aria-label="Search skills" /></label>
        <div className="wb-chips" role="group" aria-label="Category">
          {[{ id: 'all', label: 'All' }, ...SKILL_CATEGORIES].map((c) => <button key={c.id} type="button" className="wb-chip" aria-pressed={cat === c.id} onClick={() => setCat(c.id)}>{c.label}</button>)}
        </div>
        <button type="button" className="wb-chip" aria-pressed={only} onClick={() => setOnly(!only)}>Selected only</button>
        <span className="wb-cnt"><b>{chosen.length}</b> selected</span>
      </div>
      <fieldset className="wb-fs wb-skgrid" disabled={ro}>
        {shown.map((s) => {
          const on = chosen.includes(s.slug)
          return (
            <button key={s.slug} type="button" className={`wb-sk${on ? ' on' : ''}`} aria-pressed={on} title={s.summary} onClick={() => onChange(toggle(chosen, s.slug))}>
              <span className="wb-ck" aria-hidden="true" />
              <span className="wb-sk-t"><b>{s.slug}</b><small>{s.summary}</small></span>
              <span className="wb-sk-pin" title={`Verified: sha256 ${s.sha256.slice(0, 12)}… at ${SKILLS_PINNED_REF}`}><Check size={11} aria-hidden="true" />{SKILLS_PINNED_REF}</span>
            </button>
          )
        })}
      </fieldset>
      {shown.length === 0 && <p className="wb-hint">No skill matches.</p>}
    </>
  )
}

function Switch({ on, label, onClick }: { on: boolean; label: string; onClick: () => void }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="wb-switch" onClick={onClick} />
}

function ToolsTab({ chosen, onChange }: { chosen: string[]; onChange: (v: string[]) => void }) {
  const groups = [
    { id: 'hub-mcp', title: 'hub-mcp', note: 'the Central Hub\'s MCP server; the four loop tools are opt-in and change state' },
    { id: 'worker', title: 'Worker tools', note: 'what the agent\'s box runs itself' },
  ] as const
  return (
    <>
      {groups.map((g) => {
        const tools = TOOLS.filter((t) => t.group === g.id)
        return (
          <section key={g.id} className="wb-tgroup">
            <h3>{g.title} <small>{tools.filter((t) => chosen.includes(t.id)).length} / {tools.length} granted · {g.note}</small></h3>
            <div className="wb-tgrid">
              {tools.map((t) => (
                <div key={t.id} className={`wb-trow${chosen.includes(t.id) ? ' on' : ''}`}>
                  <span className="wb-sk-t"><b>{t.id}</b><small>{t.summary}</small></span>
                  {t.writes && <span className="wb-tag warn">writes</span>}
                  <Switch on={chosen.includes(t.id)} label={`Grant ${t.id}`} onClick={() => onChange(toggle(chosen, t.id))} />
                </div>
              ))}
            </div>
          </section>
        )
      })}
    </>
  )
}

/** Spec 0046: the saved connectors bound to the agent; its prompts list each with the actions loop-engine runs on it. */
function ConnectorsBind({ bound, connectors, note, onChange }: { bound: string[]; connectors: WbConnector[] | null; note: string | null; onChange: (v: string[]) => void }) {
  const missing = bound.filter((id) => connectors !== null && !connectors.some((c) => c.id === id))
  return (
    <section className="wb-tgroup" aria-labelledby="wb-cnb-title">
      <h3 id="wb-cnb-title">Connectors <small>{bound.length} bound · saved on <Link href="/connect?tab=connectors">/connect</Link>; the agent&apos;s prompts list each and its actions</small></h3>
      {connectors === null ? <p className="wb-hint">The connectors cannot be read{note ? `: ${note}` : ''}.</p>
        : connectors.length === 0 ? <p className="wb-hint">No connector saved yet: connect a system on /connect first.</p> : (
          <div className="wb-cnbind">
            {connectors.map((c) => (
              <div key={c.id} className={`wb-trow${bound.includes(c.id) ? ' on' : ''}`}>
                <span className="wb-sk-t"><b>{c.name}</b><small>{CONNECTOR_KIND_LABELS[c.kind]} · {ACCESS_MODE_LABELS[c.access_mode]} · {c.enabled ? CONNECTOR_STATUS_LABELS[c.status] : 'switched off'}</small></span>
                <Switch on={bound.includes(c.id)} label={`Bind ${c.id}`} onClick={() => onChange(toggle(bound, c.id))} />
              </div>
            ))}
          </div>
        )}
      {missing.length > 0 && <p className="wb-unv" role="status"><AlertTriangle size={14} aria-hidden="true" /><span>Bound but not saved on /connect: {missing.join(', ')}</span></p>}
    </section>
  )
}

const CUSTOM = '__custom__'

function ModelPick({ label, value, models, onChange }: { label: string; value: string; models: WbModel[]; onChange: (v: string) => void }) {
  const known = value === '' || models.some((m) => m.model_id === value)
  const [custom, setCustom] = useState(!known)
  return (
    <Field label={label}>
      <select value={custom ? CUSTOM : value} onChange={(e) => { if (e.target.value === CUSTOM) { setCustom(true) } else { setCustom(false); onChange(e.target.value) } }}>
        <option value="">None</option>
        {models.map((m) => <option key={m.model_id} value={m.model_id}>{m.model_id} · {m.provider_id}{m.enabled ? '' : ' (off)'}</option>)}
        <option value={CUSTOM}>Custom model id…</option>
      </select>
      {custom && <input aria-label={`${label}: custom model id`} value={value} maxLength={256} onChange={(e) => onChange(e.target.value)} placeholder="provider/model-id" spellCheck={false} />}
    </Field>
  )
}

function PolicyTab({ d, set, models, modelsNote }: { d: AgentDraft; set: Setter; models: WbModel[]; modelsNote: string | null }) {
  return (
    <div className="wb-pgrid">
      <section className="wb-box">
        <h3>Model <small>routing and fallback</small></h3>
        <div className="wb-frow"><ModelPick label="Primary Model" value={d.primary_model} models={models} onChange={(v) => set('primary_model', v)} /></div>
        <div className="wb-frow"><ModelPick label="Fallback Model" value={d.fallback_model} models={models} onChange={(v) => set('fallback_model', v)} /></div>
        <p className="wb-hint">{modelsNote ? `The models cannot be read: ${modelsNote}.` : models.length ? `${models.filter((m) => m.enabled).length} of ${models.length} models switched on, from /connect.` : 'No model yet: add one on /connect.'}</p>
      </section>
      <section className="wb-box">
        <h3>Policy ceiling <small>enforced by the policy gate</small></h3>
        <div className="wb-frow">
          <Field label="Requests / min"><input inputMode="numeric" value={d.rpm_limit} onChange={(e) => set('rpm_limit', e.target.value)} /></Field>
          <Field label="Daily tokens"><input inputMode="numeric" value={d.daily_tokens_limit} onChange={(e) => set('daily_tokens_limit', e.target.value)} /></Field>
        </div>
        <div className="wb-frow">
          <Field label="Daily USD cap"><input inputMode="decimal" value={d.daily_cost_usd_limit} onChange={(e) => set('daily_cost_usd_limit', e.target.value)} placeholder="Unset" /></Field>
          <Field label="Max delegation depth"><select value={d.max_delegation_depth} onChange={(e) => set('max_delegation_depth', e.target.value)}>{Array.from({ length: MAX_DEPTH + 1 }, (_, i) => <option key={i} value={String(i)}>{i}</option>)}</select></Field>
        </div>
        <p className="wb-hint">An empty USD cap is unset, not zero: only the token and request ceilings apply. A delegate never gets more than its parent.</p>
      </section>
    </div>
  )
}

function BoxTab({ d, set }: { d: AgentDraft; set: Setter }) {
  return (
    <div className="wb-pgrid">
      <section className="wb-box">
        <h3>Runtime</h3>
        <div className="wb-tgts" role="radiogroup" aria-label="Runtime">
          {BOX_RUNTIME_CHOICES.map((r) => <button key={r} type="button" role="radio" aria-checked={d.box_runtime === r} className="wb-tgt" onClick={() => set('box_runtime', r)}><b>{r}</b><small>{RUNTIME_NOTES[r]}</small></button>)}
        </div>
        <h3 className="wb-sub">Compute Target</h3>
        <div className="wb-tgts" role="radiogroup" aria-label="Compute target">
          {BOX_TARGET_CHOICES.map((t) => <button key={t} type="button" role="radio" aria-checked={d.box_target === t} className="wb-tgt" onClick={() => set('box_target', t)}><b>{t}</b><small>{TARGET_NOTES[t]}</small></button>)}
        </div>
        <label className={`wb-gui${d.box_gui_vnc ? ' on' : ''}`}>
          <input type="checkbox" checked={d.box_gui_vnc} onChange={(e) => set('box_gui_vnc', e.target.checked)} />
          <span><b>GUI / VNC profile</b><small>Opt-in: a desktop beside the box, for a browser or a GUI test.</small></span>
        </label>
      </section>
      <section className="wb-box">
        <h3>Status</h3>
        <dl className="wb-kv">
          <div><dt>Runtime</dt><dd>{d.box_runtime}</dd></div>
          <div><dt>Target</dt><dd>{d.box_target}</dd></div>
          <div><dt>GUI / VNC</dt><dd>{d.box_gui_vnc ? 'on' : 'off'}</dd></div>
          <div><dt>Dispatch</dt><dd>Live Box &amp; Watch, below</dd></div>
        </dl>
        <p className="wb-note info">Saving keeps this agent&apos;s execution spec in PostgreSQL (loop.workbench_agents). Launch Box, below, applies the manifest as a Kubernetes Job when loop-engine runs with live boxes on (serve --allow-live-boxes); otherwise a launch is a dry run that builds it and applies nothing.</p>
      </section>
    </div>
  )
}

const HEADLINE_CHECKS = ['non_root', 'read_only_rootfs', 'no_service_account_token', 'default_deny_netpol']
const READY_TONE: Record<BoxSpec['target_status'], string> = {
  manifest_ready_manual_apply: 'ok', target_cluster_not_attached: 'warn', tofu_provider_not_attached: 'warn', no_box_configured: '',
}

/** The saved agent's box as loop-engine builds it: readiness, the security chips read back from the manifests, and the
 *  YAML with a copy button. Fetched when the tab opens; the agent's version is in the editor's key, so a save fetches it
 *  again. */
function BoxSpecCard({ agent, dirty }: { agent: WbAgent; dirty: boolean }) {
  const [spec, setSpec] = useState<BoxSpec | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let on = true
    send<BoxSpec>('GET', boxSpecPath(agent.agent_id)).then((r) => { if (!on) return; if (r.ok) setSpec(r.result); else setErr(sentence(r.error)) })
    return () => { on = false }
  }, [agent.agent_id, agent.version])
  async function copy() {
    if (!spec?.manifest_yaml) return
    try { await navigator.clipboard.writeText(spec.manifest_yaml); setCopied(true); setTimeout(() => setCopied(false), 1600) } catch { setErr('The browser refused the clipboard; select the YAML instead.') }
  }
  const head = spec ? spec.checklist.filter((c) => HEADLINE_CHECKS.includes(c.id)) : []
  const rest = spec ? spec.checklist.filter((c) => !HEADLINE_CHECKS.includes(c.id)) : []
  return (
    <section className="wb-box wb-bx" aria-labelledby="wb-bx-title">
      <h3 id="wb-bx-title"><ShieldCheck size={14} aria-hidden="true" />K8s Job &amp; NetworkPolicy Spec <small>built by loop-engine from v{agent.version}; nothing is applied from here</small></h3>
      {err && <p className="wb-note error" role="alert">The box spec cannot be read: {err}</p>}
      {!spec && !err && <p className="wb-hint">Building the manifest…</p>}
      {spec && (
        <>
          <div className="wb-bx-r1">
            <span className={`wb-tag wb-bx-ready ${READY_TONE[spec.target_status]}`}>{spec.readiness.label}</span>
            <span className="wb-bx-detail">{spec.readiness.detail}</span>
            {dirty && <span className="wb-dirty">Unsaved box changes: save to rebuild</span>}
          </div>
          {spec.manifests && (
            <>
              <div className="wb-bx-chips" aria-label="Security posture">
                {head.map((c) => <span key={c.id} className={`wb-bx-chip${c.ok ? ' ok' : ' bad'}`}>{c.ok ? <Check size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />}{c.label}</span>)}
                <span className="wb-bx-score" title={rest.filter((c) => !c.ok).map((c) => c.label).join(', ') || 'every check passes'}>{spec.checks_passed} / {spec.checks_total} checks</span>
              </div>
              <ul className="wb-bx-list">{rest.map((c) => <li key={c.id} className={c.ok ? 'ok' : 'bad'}>{c.ok ? <Check size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />}{c.label}</li>)}</ul>
              {spec.vnc && <p className="wb-hint">GUI / VNC: <code>{spec.vnc.vncProfile}</code>, bound to {spec.vnc.bind}:{spec.vnc.port}; {spec.vnc.access}.</p>}
              <div className="wb-bx-yaml">
                <div className="wb-bx-bar"><code>{spec.namespace} · {spec.image_pinned ? 'image pinned by digest' : 'image not pinned'}</code><button type="button" className="btn sm" onClick={copy}>{copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied ? 'Copied' : 'Copy YAML'}</button></div>
                <pre tabIndex={0} aria-label="Job and NetworkPolicy YAML">{spec.manifest_yaml}</pre>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}

/** Spec 0067: the Agent Builder as a centered modal dialog (it was a right-hand drawer): a dimmed backdrop, Escape, a
 *  click on the backdrop or the close button shuts it, and its body scrolls inside the dialog. */
function NewAgentModal({ taken, onClose, onCreated }: { taken: string[]; onClose: () => void; onCreated: (a: WbAgent) => void }) {
  const [tpl, setTpl] = useState(TEMPLATES[0])
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  const [handle, setHandle] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const first = useRef<HTMLInputElement>(null)
  useEffect(() => {
    first.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  async function create() {
    const b = newAgentBody(tpl, id, name, handle)
    if ('error' in b) { setErr(b.error); return }
    if (taken.includes(id)) { setErr(`An agent ${id} already exists`); return }
    setBusy(true)
    const r = await send<{ agent: WbAgent }>('POST', '/api/v1/workbench/agents', b.body)
    setBusy(false)
    if (r.ok) onCreated(r.result.agent)
    else setErr(sentence(r.status === 409 ? `an agent ${id} already exists` : r.error))
  }
  return (
    <>
      <div className="wb-scrim" onClick={onClose} />
      <div className="wb-center" data-testid="agent-builder-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
        <section className="wb-dialog" role="dialog" aria-modal="true" aria-labelledby="wb-new-title">
          <header className="wb-sh">
            <span className="icon-box"><Bot size={20} aria-hidden="true" /></span>
            <div><h2 id="wb-new-title">New Agent</h2><small className="muted">Saved in loop-engine&apos;s workbench; loop-engine fills what a template leaves out.</small></div>
            <button type="button" className="wb-ibtn" aria-label="Close" onClick={onClose}><X size={18} aria-hidden="true" /></button>
          </header>
          <form className="wb-sb" onSubmit={(e) => { e.preventDefault(); create() }}>
            <h3>Start from</h3>
            <div className="wb-tpls" role="radiogroup" aria-label="Template">
              {TEMPLATES.map((t) => <button key={t.id} type="button" role="radio" aria-checked={tpl.id === t.id} className="wb-tgt" onClick={() => setTpl(t)}><b>{t.label}</b><small>{t.summary}</small></button>)}
            </div>
            <Field label="Agent id"><input ref={first} value={id} maxLength={64} onChange={(e) => { setId(e.target.value); setErr(null) }} placeholder="builder-2" spellCheck={false} autoCapitalize="none" /></Field>
            <Field label="Display Name"><input value={name} maxLength={128} onChange={(e) => { setName(e.target.value); setErr(null) }} placeholder="Builder Two" /></Field>
            <Field label="Handle"><input value={handle} maxLength={65} onChange={(e) => { setHandle(e.target.value); setErr(null) }} placeholder={id ? `@${id}` : '@builder-2'} spellCheck={false} autoCapitalize="none" /></Field>
            {tpl.id !== 'blank' && (
              <dl className="wb-kv">
                <div><dt>Skills</dt><dd>{(tpl.fields.skills as string[]).join(', ')}</dd></div>
                <div><dt>Tools</dt><dd>{(tpl.fields.tools as string[]).join(', ')}</dd></div>
                <div><dt>Rules</dt><dd>{(tpl.fields.rules as string[]).length}</dd></div>
              </dl>
            )}
            {err && <p className="wb-note error" role="alert">{err}</p>}
            <footer className="wb-sf">
              <span className="wb-hint">Starts as draft.</span>
              <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn primary sm" disabled={busy}><Plus size={15} aria-hidden="true" />{busy ? 'Creating…' : 'Create agent'}</button>
            </footer>
          </form>
        </section>
      </div>
    </>
  )
}
