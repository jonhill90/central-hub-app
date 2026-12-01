import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Waypoints } from 'lucide-react'
import { FactsError, TRUST_GRADES, hub, parseFactQuery, type Fact } from '@/lib/hub'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
type Failed = { failed: true; status: 400 | 500; error: string }

async function attempt<T>(f: () => Promise<T>): Promise<T | Failed> {
  try { return await f() } catch (e) {
    if (e instanceof FactsError) return { failed: true, status: e.status, error: e.message }
    throw e
  }
}
const failed = (x: object): x is Failed => 'failed' in x
const when = (t: string | null, open: string) => (t ? t.replace('T', ' ').replace('Z', ' UTC') : open)

function Table({ rows }: { rows: Fact[] }) {
  return (
    <table className="sys-table">
      <thead><tr><th>Grade</th><th>Fact</th><th>Valid</th><th>Recorded</th><th>Evidence</th></tr></thead>
      <tbody>
        {rows.map((f) => (
          <tr key={f.fact_id}>
            <td><span className={`pill grade grade-${f.trust_grade}`}>{f.trust_grade}</span></td>
            <td>{f.subject_id}<br /><small>{f.predicate} = {f.object_value}</small></td>
            <td>{when(f.valid_from, '')}<br /><small>to {when(f.valid_to, 'now')}</small></td>
            <td>{when(f.recorded_at, '')}<br /><small>{f.superseded_at ? `superseded ${when(f.superseded_at, '')}${f.superseded_by ? ` by ${f.superseded_by}` : ''}` : 'current'}</small></td>
            <td>{f.evidence.source_kind}: <code>{f.evidence.source_ref}</code><br />
              <small>{f.evidence.content_sha256 ? `sha256 ${f.evidence.content_sha256.slice(0, 12)} · ` : ''}observed {when(f.evidence.observed_at, '')}{f.evidence.notes ? ` · ${f.evidence.notes}` : ''}</small></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default async function Facts({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  // A plain GET form (no script) submits its empty fields too; the page sends the browser to the same query without them,
  // so an empty field is left out of the query and the API itself stays strict (spec 0014).
  const all = Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x): [string, string] => [k, x]))
  const pairs = all.filter(([, x]) => x !== '')
  if (pairs.length < all.length) redirect(pairs.length ? `/facts?${new URLSearchParams(pairs)}` : '/facts')
  const value = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? '' }
  const h = hub()
  const stats = await attempt(() => h.facts.stats())
  const answer = await attempt(() => h.facts.query(parseFactQuery(pairs)))
  return (
    <>
      <p><Link href="/">Hub</Link></p>
      <h1><Waypoints size={24} aria-hidden="true" /> Facts</h1>
      <p className="needs">The agents&apos; fact graph: what was true at a time, as known at a time, with each fact&apos;s trust grade and the evidence it came from. It shows and never changes anything.</p>
      {failed(stats) ? <p className="needs"><strong>The fact graph cannot be read.</strong> {stats.error}.</p>
        : !stats.available ? <p className="needs"><strong>Not connected.</strong> {stats.reason}.</p>
        : <p>{stats.entities} entities, {stats.evidence} evidence rows, {stats.facts} facts ({stats.active_facts} active, {stats.superseded_facts} superseded).</p>}
      <form method="get" action="/facts" className="facts-filter">
        <label>Subject <input name="subject" defaultValue={value('subject')} maxLength={256} /></label>
        <label>Predicate <input name="predicate" defaultValue={value('predicate')} maxLength={256} /></label>
        <label>Valid at <input name="valid_at" defaultValue={value('valid_at')} placeholder="2026-12-01T00:00:00Z" /></label>
        <label>Recorded at <input name="recorded_at" defaultValue={value('recorded_at')} placeholder="now" /></label>
        <label>Lowest grade <select name="min_trust" defaultValue={value('min_trust')}><option value="">any</option>{TRUST_GRADES.map((g) => (<option key={g} value={g}>{g}</option>))}</select></label>
        <label>Limit <input name="limit" type="number" min={1} max={200} defaultValue={value('limit')} placeholder="50" /></label>
        <button type="submit">Show</button>
      </form>
      {failed(answer) ? (answer.status === 400 ? <p className="needs"><strong>This filter is not allowed.</strong> {answer.error}.</p> : failed(stats) ? null : <p className="needs"><strong>The fact graph cannot be read.</strong> {answer.error}.</p>)
        : !answer.available ? null
        : (
          <>
            <p>{answer.count} {answer.count === 1 ? 'fact' : 'facts'}{answer.filters.valid_at ? `, valid at ${when(answer.filters.valid_at, '')}` : ''}{answer.filters.recorded_at ? `, as recorded at ${when(answer.filters.recorded_at, '')}` : ''}.{answer.truncated && <strong> More facts match than the limit of {answer.limit}.</strong>}</p>
            {answer.count ? <Table rows={answer.facts} /> : <p>No fact matches these filters.</p>}
          </>
        )}
    </>
  )
}
