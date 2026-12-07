// Spec 0070: the Command Center's Program Backlog card, one row under the first screen's grid: the notebook's backlog
// (hub().notebook.backlog(), read by the page) as Verified done of the total with its bar, and the open, waiting on the
// owner and merged (awaiting proof) counts, each linking to /work. With no backlog file mounted it says so and why. No
// hook, so the server draws it whole.
import Link from 'next/link'
import { ClipboardList } from 'lucide-react'
import { backlogSummary, type BacklogRead } from '@/lib/backlog'

export function BacklogSummaryCard({ read }: { read: BacklogRead | null }) {
  if (!read || !read.connected) {
    return (
      <section className="card cc-backlog" data-testid="home-backlog" data-connected="false" aria-labelledby="cc-backlog-title">
        <h2 id="cc-backlog-title"><ClipboardList size={18} aria-hidden="true" /> Program Backlog</h2>
        <p className="muted small cc-backlog-why">Not connected: {read ? read.reason : 'the program backlog cannot be read'}.</p>
        <Link className="btn sm" href="/work">Open Work</Link>
      </section>
    )
  }
  const s = backlogSummary(read.items)
  return (
    <section className="card cc-backlog" data-testid="home-backlog" data-connected="true" data-total={s.total} data-done={s.done} aria-labelledby="cc-backlog-title">
      <h2 id="cc-backlog-title"><ClipboardList size={18} aria-hidden="true" /> Program Backlog</h2>
      <div className="cc-backlog-bar">
        <span className="cc-backlog-n"><strong>{s.done}</strong> / {s.total} verified done <span className="muted">({s.percent}%)</span></span>
        <span className="use-track" role="img" aria-label={`${s.done} of ${s.total} verified done`}><i style={{ width: `${s.percent}%` }} /></span>
      </div>
      <ul className="cc-backlog-counts" aria-label="Backlog by state">
        <li><Link href="/work"><b>{s.open}</b> open</Link></li>
        <li className={s.owner ? 'warn' : undefined}><Link href="/work"><b>{s.owner}</b> waiting on owner</Link></li>
        <li><Link href="/work"><b>{s.merged}</b> merged, awaiting proof</Link></li>
      </ul>
      <Link className="btn sm primary" href="/work">Open the backlog</Link>
    </section>
  )
}
