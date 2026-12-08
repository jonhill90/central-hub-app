'use client'
// Spec 0076: the studio's nine data widgets (studio.ts computes what each draws). Each takes the page's data, already cut
// by the page's slicer, and draws only that; a list the page could not read is said so, never drawn as zero. SVG and the
// theme's tokens only.
import Link from 'next/link'
import { useId, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react'
import {
  WINDOWS, WINDOW_LABELS, barModel, kpiModel, layoutDiagram, miniGraph, parseDiagram, renderMarkdown, slicerOptions, sortSearch, tableModel,
  type SlicerState, type StudioSet,
} from '@/lib/studio'

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const label = (s: string) => s.replace(/_/g, ' ')
const Unreadable = ({ what }: { what: string }) => <p className="needs st-none"><strong>{what} cannot be read.</strong> This card fills in once the page can read it.</p>

/** The slicer's pills; a pick is passed up and the page's other data widgets redraw with it. */
export function SlicerBar({ data, value, onChange, readOnly = false }: { data: StudioSet; value: SlicerState; onChange: (s: SlicerState) => void; readOnly?: boolean }) {
  const opts = useMemo(() => slicerOptions(data), [data])
  const group = (k: keyof SlicerState, title: string, choices: readonly string[], name: (x: string) => string = label) => (
    <div className="st-slice-group" role="group" aria-label={title}>
      <span className="st-slice-head">{title}</span>
      {['all', ...choices.filter((c) => c !== 'all')].map((c) => (
        <button key={c} type="button" className="st-pill" aria-pressed={value[k] === c} disabled={readOnly && value[k] !== c}
          onClick={() => onChange({ ...value, [k]: c })}>{c === 'all' ? 'All' : name(c)}</button>
      ))}
    </div>
  )
  const active = (Object.keys(value) as (keyof SlicerState)[]).filter((k) => value[k] !== 'all').length
  return (
    <div className="st-slicer" data-testid="studio-slicer" data-active={active}>
      {group('window', 'Time window', WINDOWS.filter((w) => w !== 'all'), (w) => WINDOW_LABELS[w as keyof typeof WINDOW_LABELS])}
      {opts.status.length > 0 && group('status', 'Status', opts.status)}
      {opts.grade.length > 0 && group('grade', 'Evidence grade', opts.grade)}
      {opts.agent.length > 0 && group('agent', 'Agent', opts.agent)}
      {active > 0 && <button type="button" className="st-pill st-clear" onClick={() => onChange({ window: 'all', status: 'all', grade: 'all', agent: 'all' })}>Clear {active}</button>}
    </div>
  )
}

export function KpiSpark({ metric, data, now }: { metric: string; data: StudioSet; now: number }) {
  const k = kpiModel(metric, data, now)
  const max = Math.max(1, ...k.series)
  const pts = k.series.map((v, i) => `${(i / Math.max(1, k.series.length - 1)) * 100},${28 - (v / max) * 26}`).join(' ')
  return (
    <div className={`st-kpi-spark tone-${k.tone}`} data-metric={metric}>
      <small>{k.label}</small>
      <strong>{k.value === null ? 'Unavailable' : k.value.toLocaleString('en-US')}</strong>
      {k.series.length > 0 && (
        <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="st-spark" role="img" aria-label={`${k.label}, the last ${k.series.length} days: ${k.series.join(', ')}`}>
          <polyline points={`0,30 ${pts} 100,30`} className="st-spark-area" />
          <polyline points={pts} className="st-spark-line" />
        </svg>
      )}
      <small className="muted">{k.detail}</small>
    </div>
  )
}

export function BarChart({ source, data }: { source: string; data: StudioSet }) {
  const bars = barModel(source, data)
  if (!bars) return <Unreadable what={source === 'grades' ? 'The fact graph' : source === 'task_status' ? 'The work board' : 'The runs list'} />
  if (!bars.length) return <p className="muted small st-none">Nothing to count in this slice.</p>
  const max = Math.max(...bars.map((b) => b.value))
  const total = bars.reduce((a, b) => a + b.value, 0)
  return (
    <ul className="st-bars" aria-label={`${total} in all`}>
      {bars.map((b) => (
        <li key={b.label} className={`tone-${b.tone}`}>
          <span className="st-bar-label" title={b.label}>{label(b.label)}</span>
          <span className="st-bar-track"><span className="st-bar-fill" style={{ width: `${(b.value / max) * 100}%` }} /></span>
          <strong>{b.value}</strong>
        </li>
      ))}
    </ul>
  )
}

export function DataTable({ source, data }: { source: string; data: StudioSet }) {
  const t = tableModel(source, data)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<{ col: number | null; dir: 'asc' | 'desc' }>({ col: null, dir: 'asc' })
  const rows = useMemo(() => (t ? sortSearch(t.rows, q, sort.col, sort.dir) : []), [t, q, sort])
  if (!t) return <Unreadable what={{ facts: 'The fact graph', tasks: 'The work board', agents: 'The agent list' }[source] ?? 'The runs list'} />
  const by = (i: number) => setSort((s) => (s.col === i ? { col: i, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { col: i, dir: 'asc' }))
  return (
    <div className="st-table">
      <label className="st-table-search"><Search size={14} aria-hidden="true" /><input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${t.rows.length} rows`} aria-label="Search the table" /></label>
      <div className="st-table-scroll">
        <table className="sys-table">
          <thead><tr>{t.columns.map((c, i) => (
            <th key={c} aria-sort={sort.col === i ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={t.numeric[i] ? 'num' : undefined}>
              <button type="button" className="st-sort" onClick={() => by(i)}>{c}{sort.col === i ? (sort.dir === 'asc' ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />) : <ArrowUpDown size={12} aria-hidden="true" />}</button>
            </th>
          ))}</tr></thead>
          <tbody>
            {rows.slice(0, 100).map((r) => (
              <tr key={r.key}>{r.cells.map((c, i) => (
                <td key={i} className={t.numeric[i] ? 'num' : undefined}>{i === 0 && r.href ? <Link href={r.href}>{clip(String(c), 48)}</Link> : typeof c === 'number' ? c.toLocaleString('en-US') : clip(String(c), 48)}</td>
              ))}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="muted small st-none">{t.rows.length ? `Nothing matches “${q}”.` : 'Nothing in this slice.'}</p>}
    </div>
  )
}

export function FleetStrip({ data, now }: { data: StudioSet; now: number }) {
  if (!data.agents) return <Unreadable what="The agent list" />
  if (!data.agents.length) return <p className="muted small st-none">No agent in this slice.</p>
  const last = new Map<string, string>()
  for (const e of data.events) if (!last.has(e.agent) || last.get(e.agent)! < e.at) last.set(e.agent, e.at)
  const ago = (iso?: string) => { if (!iso) return 'no activity read'; const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)); return m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago` }
  return (
    <ul className="st-fleet">
      {data.agents.map((a) => (
        <li key={a.id} className={`st-agent s-${a.status}`}>
          <Link href={`/agents/${encodeURIComponent(a.id)}`} className="st-agent-name">{a.name}</Link>
          <span className={`st-status s-${a.status}`}>{label(a.status)}</span>
          <span className="st-badges">
            {a.model && <span className="badge" title="Primary model">{clip(a.model, 22)}</span>}
            {a.box && <span className="badge" title="Agent box">{a.box}</span>}
            {a.from === 'sheet' && <span className="badge" title="From the agent sheets: no live status">sheet</span>}
          </span>
          <small className="muted">{ago(last.get(a.id))}</small>
        </li>
      ))}
    </ul>
  )
}

export function MiniFactGraph({ data }: { data: StudioSet }) {
  const id = useId().replace(/:/g, '')
  if (!data.facts) return <Unreadable what="The fact graph" />
  if (!data.facts.length) return <p className="muted small st-none">No fact in this slice.</p>
  const g = miniGraph(data.facts)
  const at = new Map(g.nodes.map((n) => [n.id, n]))
  return (
    <Link href="/facts" className="st-mini-graph" aria-label={`The newest ${Math.min(14, data.facts.length)} facts as a graph; open the fact graph`}>
      <svg viewBox={`0 0 ${g.width} ${g.height}`} role="img" aria-labelledby={`${id}-t`}>
        <title id={`${id}-t`}>{`${g.nodes.filter((n) => n.hub).length} subjects, ${g.edges.length} facts`}</title>
        {g.edges.map((e, i) => { const a = at.get(e.from)!, b = at.get(e.to)!; return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`st-mg-edge g-${e.grade}`}><title>{e.label}</title></line> })}
        {g.nodes.map((n) => (
          <g key={n.id} transform={`translate(${n.x},${n.y})`} className={n.hub ? 'st-mg-hub' : `st-mg-leaf g-${n.grade}`}>
            <circle r={n.hub ? 9 : 5} />
            <text y={n.hub ? -13 : 15} textAnchor="middle">{n.label}</text>
          </g>
        ))}
      </svg>
    </Link>
  )
}

export function ActivityFeed({ data, now }: { data: StudioSet; now: number }) {
  const list = [...data.events].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 14)
  if (!list.length) return <p className="muted small st-none">No activity in this slice.</p>
  const ago = (iso: string) => { const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000)); return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d` }
  return (
    <ol className="st-feed">
      {list.map((e) => (
        <li key={e.id}>
          <time dateTime={e.at}>{ago(e.at)}</time>
          <span className="st-feed-text"><strong>{e.agent}</strong> {e.verb}{e.target ? <> <code>{clip(e.target, 32)}</code></> : null}</span>
          {(e.verdict || e.status) && <span className={`st-status v-${e.verdict ?? e.status}`}>{e.verdict ?? e.status}</span>}
          {e.runId && <Link href={`/runs/${encodeURIComponent(e.runId)}`} className="small">run</Link>}
        </li>
      ))}
    </ol>
  )
}

export function DiagramView({ source }: { source: string }) {
  const id = useId().replace(/:/g, '')
  const d = useMemo(() => parseDiagram(source), [source])
  const l = useMemo(() => layoutDiagram(d), [d])
  return (
    <div className="st-diagram">
      {d.nodes.length ? (
        <svg viewBox={`0 0 ${l.width} ${l.height}`} role="img" aria-labelledby={`${id}-t`} data-nodes={l.nodes.length} data-edges={l.edges.length}>
          <title id={`${id}-t`}>{`A diagram of ${l.nodes.length} boxes and ${l.edges.length} arrows`}</title>
          <defs><marker id={`${id}-a`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="st-dg-arrow" /></marker></defs>
          {l.edges.map((e) => <path key={e.key} d={e.path} className={`st-dg-edge${e.dashed ? ' dashed' : ''}${e.back ? ' back' : ''}`} markerEnd={`url(#${id}-a)`} />)}
          {l.nodes.map((n) => (
            <g key={n.id} transform={`translate(${n.x},${n.y})`} className="st-dg-node">
              <rect width={n.w} height={n.h} rx={8} />
              <text x={n.w / 2} y={n.h / 2 + 4} textAnchor="middle">{n.label}</text>
            </g>
          ))}
          {l.edges.filter((e) => e.label).map((e) => (
            <g key={`${e.key}-l`} transform={`translate(${e.lx},${e.ly})`} className="st-dg-label">
              <rect x={-(e.label.length * 3.3 + 6)} y={-8} width={e.label.length * 6.6 + 12} height={16} rx={8} />
              <text textAnchor="middle" y={4}>{e.label}</text>
            </g>
          ))}
        </svg>
      ) : <p className="muted small st-none">Nothing to draw yet: write a line like <code>plan --&gt; work</code>.</p>}
      {d.errors.length > 0 && <p className="small st-dg-errors" role="status">{d.errors.slice(0, 3).join('; ')}</p>}
    </div>
  )
}

export function MarkdownCallout({ text, tone }: { text: string; tone: string }) {
  return <div className={`st-callout tone-${tone}`} data-tone={tone} dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
}
