import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Waypoints } from 'lucide-react'
import { FactsError, TRUST_GRADES, hub, parseFactQuery, type Fact } from '@/lib/hub'
import { FACTS_VIEWS, type FactsView } from '@/lib/profile-prefs'
import { deriveFactsDisclosure } from '@/lib/facts-graph-layout'
import { FactsCockpit, FactsDisclosureStrip } from '@/components/FactsCockpit'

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
// Spec 0030: the page's own parameter, which chooses the view; the rest is the facts query.
const OWN = ['view']

export default async function Facts({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = await searchParams
  // A plain GET form (no script) submits its empty fields too; the page sends the browser to the same query without them,
  // so an empty field is left out of the query and the API itself stays strict (spec 0014).
  const all = Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x): [string, string] => [k, x]))
  const pairs = all.filter(([, x]) => x !== '')
  if (pairs.length < all.length) redirect(pairs.length ? `/facts?${new URLSearchParams(pairs)}` : '/facts')
  const value = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? '' }
  const asked = value('view')
  const view: FactsView = (FACTS_VIEWS as readonly string[]).includes(asked) ? (asked as FactsView) : 'table'
  const factQuery = pairs.filter(([k]) => !OWN.includes(k))
  const h = hub()
  const stats = await attempt(() => h.facts.stats())
  const answer = await attempt(() => h.facts.query(parseFactQuery(factQuery)))
  const disclosure = (a: { facts: Fact[]; truncated: boolean; limit: number }) => deriveFactsDisclosure(failed(stats) ? null : stats, a.facts, a)
  return (
    <>
      <p><Link href="/">Hub</Link></p>
      <h1><Waypoints size={24} aria-hidden="true" /> Facts</h1>
      <p className="needs">The agents&apos; fact graph: what was true at a time, as known at a time, with each fact&apos;s trust grade and the evidence it came from. Show it as a knowledge graph, as evidence-grade cells with each fact&apos;s proof trail, or as a table. It shows and never changes anything.</p>
      {failed(stats) ? <p className="needs"><strong>The fact graph cannot be read.</strong> {stats.error}.</p>
        : !stats.available ? <p className="needs"><strong>Not connected.</strong> {stats.reason}.</p>
        : <p>{stats.entities} entities, {stats.evidence} evidence rows, {stats.facts} facts ({stats.active_facts} active, {stats.superseded_facts} superseded).</p>}
      <form method="get" action="/facts" className="facts-filter">
        {asked && view === asked && <input type="hidden" name="view" value={view} />}
        {/* FactsCockpit keeps this field to the view shown, so a filter keeps the view picked in the browser. */}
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
            {answer.count ? <FactsCockpit facts={answer.facts} view={view} explicit={view === asked} query={Object.fromEntries(factQuery)} disclosure={disclosure(answer)} />
              : <><FactsDisclosureStrip d={disclosure(answer)} /><p>No fact matches these filters.</p></>}
          </>
        )}
    </>
  )
}
