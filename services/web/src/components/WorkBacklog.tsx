'use client'
// Spec 0067: /work's Program Backlog panel. The page reads the notebook's backlog file on the server (hub().notebook
// .backlog(), parsed by backlog.ts) and hands it here; the KPI bar, the wave pills, the filters and the table work in the
// browser on that one read. At most BACKLOG_PAGE rows are drawn at a time, with Show more, so the DOM stays small. With
// no backlog file mounted it says so and why.
import { useMemo, useState } from 'react'
import { ClipboardList, Search } from 'lucide-react'
import { BACKLOG_BUCKETS, BACKLOG_PAGE, NO_FILTER, backlogSummary, filterBacklog, type BacklogBucket, type BacklogFilter, type BacklogItem, type BacklogRead } from '@/lib/backlog'

const NONE: BacklogItem[] = []
const BUCKET_LABEL: Record<BacklogBucket, string> = { open: 'Open', owner: 'Waiting on owner', done: 'Done' }

export function WorkBacklog({ read }: { read: BacklogRead }) {
  const [f, setF] = useState<BacklogFilter>(NO_FILTER)
  const [shown, setShown] = useState(BACKLOG_PAGE)
  const items = read.connected ? read.items : NONE
  const all = useMemo(() => backlogSummary(items), [items])
  const rows = useMemo(() => filterBacklog(items, f), [items, f])
  const repos = useMemo(() => [...new Set(items.map((i) => i.repo).filter(Boolean))].sort(), [items])
  const set = (patch: Partial<BacklogFilter>) => { setF((x) => ({ ...x, ...patch })); setShown(BACKLOG_PAGE) }

  return (
    <section className="bl" data-testid="work-backlog" aria-labelledby="bl-title">
      <div className="bl-head">
        <h2 id="bl-title"><ClipboardList size={20} aria-hidden="true" /> Program Backlog</h2>
        {read.connected && <small className="muted">from the notebook&apos;s backlog file{read.updatedAt ? `, updated ${read.updatedAt.replace('T', ' ').slice(0, 16)}` : ''}</small>}
      </div>
      {!read.connected ? (
        <p className="needs"><strong>No program backlog.</strong> {read.reason}. The panel fills once the notebook&apos;s backlog file is mounted with the notebook.</p>
      ) : (
        <>
          <dl className="bl-kpis" aria-label="Backlog summary">
            <div><dt>Total items</dt><dd>{all.total}</dd></div>
            <div><dt>Verified / Done</dt><dd>{all.done}</dd></div>
            <div><dt>Open</dt><dd>{all.open}</dd></div>
            <div><dt>Waiting on owner</dt><dd>{all.owner}</dd></div>
            <div className="bl-pct"><dt>Complete</dt><dd>{all.percent}%</dd>
              <span className="use-track" role="img" aria-label={`${all.percent}% complete`}><i style={{ width: `${all.percent}%` }} /></span></div>
          </dl>
          {read.waves.length > 0 && (
            <div className="bl-waves" role="group" aria-label="Waves">
              {read.waves.map((w) => {
                const p = Math.floor((w.done * 100) / w.total)
                return (
                  <button key={w.id} type="button" className="bl-wave" aria-pressed={f.wave === w.id} title={w.title || `Wave ${w.id}`} onClick={() => set({ wave: f.wave === w.id ? '' : w.id })}>
                    <b>W{w.id}</b><span className="bl-wave-n">{w.done}/{w.total}</span>
                    <span className="bl-wave-bar" aria-hidden="true"><i style={{ width: `${p}%` }} /></span>
                  </button>
                )
              })}
            </div>
          )}
          <div className="bl-filters">
            <div className="bl-seg" role="radiogroup" aria-label="Status">
              {([{ id: 'all', label: 'All' }, ...BACKLOG_BUCKETS] as const).map((b) => (
                <button key={b.id} type="button" role="radio" aria-checked={f.bucket === b.id} onClick={() => set({ bucket: b.id })}>{b.label}</button>
              ))}
            </div>
            <label>Wave <select value={f.wave} onChange={(e) => set({ wave: e.target.value })}><option value="">All</option>{read.waves.map((w) => <option key={w.id} value={w.id}>W{w.id}{w.title ? ` · ${w.title}` : ''}</option>)}</select></label>
            <label>Repo <select value={f.repo} onChange={(e) => set({ repo: e.target.value })}><option value="">All</option>{repos.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
            <label className="bl-q"><Search size={14} aria-hidden="true" /><input type="search" value={f.q} onChange={(e) => set({ q: e.target.value })} placeholder="Search id, title, note…" aria-label="Search the backlog" /></label>
            <span className="muted small" aria-live="polite">{rows.length} of {all.total}</span>
          </div>
          {rows.length === 0 ? <p className="muted">No item matches these filters.</p> : (
            <div className="bl-scroll">
              <table className="sys-table bl-table">
                <thead><tr><th>Item</th><th>Wave</th><th>Status</th><th>Repo</th><th>Gate</th><th>Depends on</th></tr></thead>
                <tbody>
                  {rows.slice(0, shown).map((i) => (
                    <tr key={i.id} className={`b-${i.bucket}`}>
                      <td><span className="bl-title">{i.title}</span><small className="muted">{i.id}{i.pr ? ` · ${i.pr}` : ''}</small>{i.note && <small className="bl-note">{i.note}</small>}</td>
                      <td>{i.wave ? `W${i.wave}` : ''}</td>
                      <td><span className={`pill bl-st b-${i.bucket}`} title={BUCKET_LABEL[i.bucket]}>{i.status}</span></td>
                      <td>{i.repo}</td>
                      <td>{i.gate}{i.ownerGated && <small className="muted">owner-gated</small>}</td>
                      <td className="bl-deps">{i.dependsOn.length ? i.dependsOn.slice(0, 4).join(', ') + (i.dependsOn.length > 4 ? ` +${i.dependsOn.length - 4}` : '') : <span className="muted">none</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > shown && <button type="button" className="btn sm bl-more" onClick={() => setShown(shown + BACKLOG_PAGE)}>Show more ({rows.length - shown} left)</button>}
          {read.truncated && <p className="muted small">The file lists more items than this panel keeps; the first ones are shown.</p>}
        </>
      )}
    </section>
  )
}
