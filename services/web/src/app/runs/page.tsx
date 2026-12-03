import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Activity } from 'lucide-react'
import { RUN_STATUSES, RunsError, hub, parseRunQuery, type RunSummary } from '@/lib/hub'
import { RunPill, short, when } from '@/components/RunParts'
import { StartRun } from '@/components/RunControls'
import { controlAllowed, startGraphs } from './control'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>
type Failed = { failed: true; status: 400 | 404 | 500; error: string }

const failed = (x: object): x is Failed => 'failed' in x

function Table({ rows }: { rows: RunSummary[] }) {
  return (
    <table className="sys-table">
      <thead><tr><th>Status</th><th>Run</th><th>Final node</th><th>Tokens</th><th>Started</th><th>Receipt</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.run_id}>
            <td><RunPill status={r.status} /></td>
            <td><Link href={`/runs/${encodeURIComponent(r.run_id)}`}>{r.run_id}</Link><br /><small>{r.graph_id}</small></td>
            <td>{r.final_node ?? <span className="muted">none yet</span>}</td>
            <td>{r.total_tokens_in} in<br /><small>{r.total_tokens_out} out</small></td>
            <td>{when(r.created_at, '')}<br /><small>{r.finished_at ? `finished ${when(r.finished_at, '')}` : `updated ${when(r.updated_at, '')}`}</small></td>
            <td>{r.receipt_sha256 ? <code title={r.receipt_sha256}>sha256 {short(r.receipt_sha256)}</code> : <span className="muted">none yet</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

export default async function Runs({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  // A plain GET form (no script) submits its empty fields too; the page sends the browser to the same query without
  // them, so the API itself stays strict (as /facts does, spec 0014).
  const all = Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x): [string, string] => [k, x]))
  const pairs = all.filter(([, x]) => x !== '')
  if (pairs.length < all.length) redirect(pairs.length ? `/runs?${new URLSearchParams(pairs)}` : '/runs')
  const value = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? '' }
  let answer
  try { answer = await hub().runs.list(parseRunQuery(pairs)) } catch (e) {
    if (!(e instanceof RunsError)) throw e
    answer = { failed: true, status: e.status, error: e.message } as Failed
  }
  const control = await controlAllowed()
  const graphs = control ? await startGraphs() : null
  return (
    <>
      <p><Link href="/">Hub</Link></p>
      <h1><Activity size={24} aria-hidden="true" /> Runs</h1>
      <p className="needs">loop-engine&apos;s runs: each run&apos;s status, the node it ended on, its tokens and its receipt&apos;s sha256, newest change first. Open a run for its steps, verdicts and events.{control ? ' As an admin you can also start a run here, and steer, answer or resume one from its page.' : ' It shows and never changes anything.'}</p>
      {control && <StartRun graphs={graphs} />}
      <form method="get" action="/runs" className="facts-filter">
        <label>Status <select name="status" defaultValue={value('status')}><option value="">any</option>{RUN_STATUSES.map((s) => (<option key={s} value={s}>{s}</option>))}</select></label>
        <label>Limit <input name="limit" type="number" min={1} max={200} defaultValue={value('limit')} placeholder="50" /></label>
        <button type="submit">Show</button>
      </form>
      {failed(answer) ? (answer.status === 400 ? <p className="needs"><strong>This filter is not allowed.</strong> {answer.error}.</p> : <p className="needs"><strong>The runs cannot be read.</strong> {answer.error}.</p>)
        : !answer.available ? <p className="needs"><strong>Not connected.</strong> {answer.detail}{answer.reason === 'loop_schema_unavailable' ? '; the runs appear here once loop-engine’s schema loop is migrated and readable' : ''}.</p>
        : (
          <>
            <p>{answer.count} {answer.count === 1 ? 'run' : 'runs'}{answer.filters.status ? ` with status ${answer.filters.status}` : ''}.{answer.truncated && <strong> More runs match than the limit of {answer.limit}.</strong>}</p>
            {answer.count ? <Table rows={answer.runs} /> : <p>No run matches{answer.filters.status ? ' this status' : ' yet'}.</p>}
          </>
        )}
    </>
  )
}
