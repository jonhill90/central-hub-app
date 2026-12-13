'use client'
// An agent's page as four tabs (spec 0030): the character spec (who it is meant to be, in five sections, each "Not yet
// defined in sheet" when the sheet does not say), the stat sheet (counts and coverage from the sheet, the catalog and the
// live runs and facts, never a level or score), its activity (facts about it and the runs they link, newest first) and
// the raw sheet, as the page showed it before. ?tab= picks the tab, so each works with no script too. Spec 0053: the page
// opens on the agent's identity header (its one h1, a role pictogram, capability tags and a status pill) above the tabs,
// in place of the page's own h1 and the monogram that repeated the name.
import Link from 'next/link'
import type { ReactNode } from 'react'
import { Compass, Fingerprint, Hammer, Scale, Sparkles, UserRound, Wrench } from 'lucide-react'
import type { Section } from '@/lib/sheet'
import type { AgentCharacter, CharacterKey } from '@/lib/agent-character'
import { parseAgentTabView, type AgentTabView } from '@/lib/page-views'
import { PageViewSwitcher, usePageView, type PageViewTab } from './PageViewSwitcher'
import type { Metric } from '@/lib/command-center'
import { RolePictogram, roleOf } from './RolePictogram'
import { RunPill, when } from './RunParts'

const SECTION_ICONS: Record<CharacterKey, typeof Sparkles> = { soul: UserRound, rules: Scale, skills: Hammer, tools: Wrench, autonomy: Compass }

/** Which character sections each tab shows, and which raw sheet sections the Model & Limits tab adds. */
const TAB_SECTIONS: Record<'overview' | 'model' | 'skills', readonly CharacterKey[]> = { overview: ['soul', 'rules'], model: ['autonomy'], skills: ['skills', 'tools'] }
const MODEL_SHEET_SECTIONS = ['Runtime', 'Authority (ceiling)', 'Budgets']

/** The sheet's ten sections and its notes, as the page showed them before spec 0030. */
export function RawSheet({ sections, notes }: { sections: Section[]; notes: string }) {
  return (
    <>
      {sections.map((s) => (
        <section key={s.title}>
          <h2>{s.title}</h2>
          <dl>
            {s.fields.map((f) => (
              <div key={f.label} style={{ display: 'contents' }}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {notes && <section><h2>Notes</h2><pre style={{ whiteSpace: 'pre-wrap', font: 'inherit' }}>{notes}</pre></section>}
    </>
  )
}

/** The capability tags: the skills and tools the sheet names (at most 8), else the sections it defines. */
export function capabilityTags(c: AgentCharacter): string[] {
  const named = c.sections.filter((s) => s.key === 'skills' || s.key === 'tools')
    .flatMap((s) => s.fields.filter((f) => f.value && f.value !== 'unknown' && f.value !== 'none listed').flatMap((f) => f.value.split(/[,;]\s*/)))
    .map((x) => x.trim()).filter((x) => x && x.length <= 40)
  const tags = [...new Set(named)].slice(0, 8)
  return tags.length ? tags : c.sections.filter((s) => s.present).map((s) => s.title)
}

/** Spec 0053: the agent's identity header, the page's only h1. */
export function AgentIdentity({ c }: { c: AgentCharacter }) {
  const role = roleOf(c.id, c.name)
  const tags = capabilityTags(c)
  return (
    <section className="card agent-hero agent-id" aria-labelledby="agent-id-name">
      <RolePictogram role={role} size={76} />
      <div className="hero-main">
        <div className="agent-id-top">
          <h1 id="agent-id-name">{c.name}</h1>
          <span className="pill agent-role">{role === 'agent' ? 'agent' : role}</span>
          <span className="pill parked" title="This page reads the agent's sheet; a live workbench agent is kept on /agents">sheet · meant to be</span>
        </div>
        <p>{c.purpose}</p>
        {tags.length > 0 && <ul className="cap-chips" aria-label="Capabilities">{tags.map((t) => <li key={t} className="chip">{t}</li>)}</ul>}
        <div className="hero-chips">
          <span className="badge">revision {c.revision}</span>
          <span className="badge">owner {c.owner}</span>
          <span className={`badge${c.stats.coverage.defined === c.stats.coverage.total ? '' : ' parked'}`}>{c.stats.coverage.defined}/{c.stats.coverage.total} character sections defined</span>
          {c.fingerprint
            ? <code className="chip" title={`sha256 of the sheet as served: ${c.fingerprint}`}><Fingerprint size={12} aria-hidden="true" /> sheet sha256 {c.fingerprint.slice(0, 12)}</code>
            : <span className="chip muted">no fingerprint</span>}
        </div>
      </div>
    </section>
  )
}

function CharacterCards({ c, keys }: { c: AgentCharacter; keys: readonly CharacterKey[] }) {
  return (
    <div className="char-grid">
      {c.sections.filter((s) => keys.includes(s.key)).map((s) => {
        const Icon = SECTION_ICONS[s.key]
        return (
          <section key={s.key} className={`card char-card${s.present ? '' : ' absent'}`} aria-labelledby={`char-${s.key}`}>
            <div className="head"><span className="icon-box"><Icon size={18} aria-hidden="true" /></span><h3 id={`char-${s.key}`}>{s.title}</h3></div>
            {s.present ? (
              <>
                <dl className="kv small">{s.fields.map((f) => <div key={f.label} style={{ display: 'contents' }}><dt>{f.label}</dt><dd className={f.value === 'unknown' ? 'muted' : undefined}>{f.value}</dd></div>)}</dl>
                {s.note && <p className="small char-note">{s.note}</p>}
              </>
            ) : <p className="muted">Not yet defined in sheet.</p>}
          </section>
        )
      })}
    </div>
  )
}

function Bar({ label, value, of, note }: { label: string; value: number; of: number; note: string }) {
  const pct = of ? Math.round((value / of) * 100) : 0
  return (
    <div className="stat-bar">
      <div className="stat-top"><span>{label}</span><strong>{value}/{of}</strong></div>
      <div className="meter" role="img" aria-label={`${label}: ${value} of ${of}`}><span style={{ width: `${pct}%` }} /></div>
      <small className="muted">{note}</small>
    </div>
  )
}

function Counter({ label, m, href }: { label: string; m: Metric; href?: string }) {
  const body = <><span className="muted small">{label}</span><span className="n">{m.known ? m.value : 'Unavailable'}</span><small className="muted">{m.known ? m.detail : `Not connected: ${m.detail}`}</small></>
  return href ? <Link href={href} className={`tile stat-counter${m.known ? '' : ' absent'}`}>{body}</Link> : <div className={`tile stat-counter${m.known ? '' : ' absent'}`}>{body}</div>
}

function StatsTab({ c }: { c: AgentCharacter }) {
  const s = c.stats
  return (
    <>
      <p className="needs">Every number comes from the sheet, the catalog or a live read on this request. A source that cannot be read says so; none is a level, a rating or a score.</p>
      <div className="stat-grid">
        <section className="card" aria-label="From the sheet">
          <h3>From the sheet</h3>
          <Bar label="Character sections defined" value={s.coverage.defined} of={s.coverage.total} note="soul, rules, skills, tools, autonomy" />
          <Bar label="Sheet fields known" value={s.fieldsKnown.known} of={s.fieldsKnown.total} note="the rest say unknown or none listed" />
          <dl className="kv stat-kv">
            <dt>Tools equipped</dt><dd><strong>{s.tools}</strong></dd>
            <dt>Methods and skills</dt><dd><strong>{s.methods}</strong></dd>
            <dt>Approval gates</dt><dd><strong>{s.approvalGates}</strong> <span className="muted small">actions that need a person first</span></dd>
          </dl>
        </section>
        <section className="card" aria-label="Live">
          <h3>Live</h3>
          <div className="stat-counters">
            <Counter label="Facts about this agent" m={s.facts} href={`/facts?view=graph`} />
            <Counter label="Runs linked by facts" m={s.linkedRuns} />
            <Counter label="loop-engine runs readable" m={s.runs} href="/runs" />
          </div>
        </section>
        <section className="card" aria-label="Areas and rooms">
          <h3>Areas and rooms it owns</h3>
          {!s.rooms.known ? <p className="muted">Unavailable: {s.rooms.detail}.</p>
            : s.rooms.list.length ? <ul className="plain">{s.rooms.list.map((r) => <li key={r.href}><Link href={r.href}>{r.name}</Link></li>)}</ul>
            : <p className="muted">None: no area or room in the catalog names it as owner.</p>}
        </section>
      </div>
    </>
  )
}

function ActivityTab({ c }: { c: AgentCharacter }) {
  const s = c.stats
  if (!s.facts.known && !s.runs.known) return <p className="needs"><strong>Not connected.</strong> The facts ({s.facts.detail}) and the runs ({s.runs.detail}) cannot be read, so there is no activity to show.</p>
  if (!c.activity.length) return <p className="needs calm">No fact names this agent yet{s.facts.known ? ` (${s.facts.detail})` : ''}, so no run is linked to it.</p>
  return (
    <ol className="timeline activity-timeline">
      {c.activity.map((a, i) => (
        <li key={`${a.kind}-${i}`} className={`tl-item act-${a.kind}${a.grade ? ` tg-${a.grade}` : ''}`}>
          <span className="tl-dot" aria-hidden="true" />
          <div className="tl-body">
            <div className="tl-head">
              {a.kind === 'fact' ? <span className={`pill grade grade-${a.grade}`}>{a.grade}</span> : a.status && <RunPill status={a.status} />}
              {a.href ? <Link href={a.href}>{a.title}</Link> : <strong>{a.title}</strong>}
              <span className="muted small">{a.kind === 'fact' ? 'recorded' : 'updated'} {when(a.at, '')}</span>
            </div>
            <small className="muted">{a.detail}</small>
          </div>
        </li>
      ))}
    </ol>
  )
}

export function AgentCharacterView({ c, tab, raw, sections = [], live = null, footnote = null }: { c: AgentCharacter; tab: AgentTabView; raw: ReactNode
  /** The sheet's sections: the Model & Limits tab shows its Runtime, Authority and Budgets. */
  sections?: Section[]
  /** Spec 0054: the agent's live deck (its holo card and 20-segment stat sheet), on the Activity tab. */
  live?: ReactNode
  /** The honesty note about what a sheet is, at the foot of the Overview. */
  footnote?: ReactNode }) {
  const [shown, select] = usePageView<AgentTabView>(tab, parseAgentTabView, 'overview', 'tab')
  const tabs: readonly PageViewTab<AgentTabView>[] = [
    { id: 'overview', label: 'Overview & Instructions' },
    { id: 'model', label: 'Model & Limits' },
    { id: 'skills', label: 'Skills & Tools' },
    { id: 'activity', label: 'Activity', badge: c.activity.length || undefined },
  ]
  return (
    <>
      <AgentIdentity c={c} />
      <div className="hub-sf-fill" data-testid="agent-sheet-views">
        <PageViewSwitcher tabs={tabs} active={shown} onSelect={select} ariaLabel="Agent tabs" idPrefix="agent" testId="agent-view-switcher"
          trailing={<Link className="ag-boxes-link" href={`/agents?agent=${encodeURIComponent(c.id)}`}>All agents →</Link>} />
        <div role="tabpanel" id={`agent-panel-${shown}`} aria-labelledby={`agent-tab-${shown}`} className="hub-sf-scroll">
          {shown === 'overview' ? (
            <>
              <CharacterCards c={c} keys={TAB_SECTIONS.overview} />
              <h2>The whole sheet</h2>
              {raw}
              {footnote}
            </>
          ) : shown === 'model' ? (
            <>
              <CharacterCards c={c} keys={TAB_SECTIONS.model} />
              <RawSheet sections={sections.filter((x) => MODEL_SHEET_SECTIONS.includes(x.title))} notes="" />
            </>
          ) : shown === 'skills' ? (
            <CharacterCards c={c} keys={TAB_SECTIONS.skills} />
          ) : (
            <>
              {live}
              <StatsTab c={c} />
              <ActivityTab c={c} />
            </>
          )}
        </div>
      </div>
    </>
  )
}
