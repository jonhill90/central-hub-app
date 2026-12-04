// /harness, the capability catalog (spec 0030): the loop graphs loop-engine lists, the Hub API's operations, the
// runtime seams, and the agents, areas and rooms, as one searchable list. Pure: the page passes in what it read. The API
// operations come from src/lib/api-surface.ts, this app's checked copy of the OpenAPI file's paths
// (tests/harness.test.ts fails on any difference); nothing here reads loop-engine's or hub-mcp's files (AGENTS.md rule 9).
import type { AgentView } from './sheet'
import type { Catalog, Status } from './types'
import type { GraphEntry } from './loop-control'

export const HARNESS_KINDS = ['graph', 'endpoint', 'seam', 'agent', 'room'] as const
export type HarnessKind = (typeof HARNESS_KINDS)[number]
export const HARNESS_FILTERS = [
  { id: 'all', label: 'All', kinds: HARNESS_KINDS },
  { id: 'graphs', label: 'Graphs', kinds: ['graph'] },
  { id: 'api', label: 'API Endpoints', kinds: ['endpoint', 'seam'] },
  { id: 'agents', label: 'Agents', kinds: ['agent'] },
  { id: 'rooms', label: 'Rooms', kinds: ['room'] },
] as const satisfies readonly { id: string; label: string; kinds: readonly HarnessKind[] }[]
export type HarnessFilter = (typeof HARNESS_FILTERS)[number]['id']

export type AuthTier = 'signed-in' | 'admin'
export interface ApiOperation { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; summary: string; tier: AuthTier }

/** The OpenAPI document's operations, in file order: an operation whose summary says "admins only" is admin; any other
 *  needs a signed-in session while sign-in is on. */
export function deriveApiSurface(doc: unknown): ApiOperation[] {
  const paths = (doc as { paths?: Record<string, Record<string, { summary?: unknown }>> })?.paths ?? {}
  const out: ApiOperation[] = []
  for (const [path, ops] of Object.entries(paths)) {
    for (const [m, op] of Object.entries(ops ?? {})) {
      const method = m.toUpperCase()
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) continue
      const summary = typeof op?.summary === 'string' ? op.summary.trim() : ''
      out.push({ method: method as ApiOperation['method'], path, summary, tier: /admins only/i.test(summary) ? 'admin' : 'signed-in' })
    }
  }
  return out
}

/** The runtime seams, as docs/architecture.md describes them. Static: the app calls none of them from here. */
export const SEAMS: { id: string; name: string; summary: string; boundary: string }[] = [
  { id: 'web-data-client', name: 'Web data client', summary: 'src/lib/hub.ts: every page reads through one client, local readers or an HTTP backend that passes the contract tests.', boundary: 'read-only, but for the four opt-in loop-control POSTs' },
  { id: 'hub-mcp', name: 'hub-mcp', summary: 'The read-only MCP server: orient, notebook, facts and loop reads; loop control tools behind their own opt-in.', boundary: 'reads; loop control only with its setting on' },
  { id: 'loop-engine', name: 'loop-engine', summary: 'The declarative loop graphs, their validator and runner, and serve\'s GET /graphs and GET /graphs/<name>.', boundary: 'runs graphs; the app reaches it only through LOOP_ENGINE_API_URL' },
  { id: 'facts-db', name: 'Fact graph', summary: 'The bi-temporal facts store (SQLite or PostgreSQL 16): each fact with its trust grade, valid and recorded times and evidence.', boundary: 'read-only from the app' },
]

export interface HarnessItem {
  kind: HarnessKind; id: string; title: string; summary: string
  badges: { text: string; tone: 'ok' | 'warn' | 'muted' | 'info' }[]
  href: string | null; hrefLabel: string | null
  /** The text a search matches. */
  text: string
}

const statusTone = (s: Status) => (s === 'ok' ? 'ok' : s === 'parked' ? 'warn' : 'muted') as HarnessItem['badges'][number]['tone']

export interface HarnessInput {
  graphs: { graphs: GraphEntry[] | null; note: string | null }
  /** Each valid graph's entry node, from its topology, when it could be read. */
  entries?: Record<string, string>
  api: ApiOperation[]
  agents: AgentView[] | null
  catalog: Catalog | null
}

export function buildHarnessCatalog(i: HarnessInput): HarnessItem[] {
  const item = (x: Omit<HarnessItem, 'text'>): HarnessItem => ({ ...x, text: [x.kind, x.id, x.title, x.summary, ...x.badges.map((b) => b.text)].join(' ').toLowerCase() })
  return [
    ...(i.graphs.graphs ?? []).map((g) => item({
      kind: 'graph', id: g.name, title: g.id ?? g.name, summary: g.description ?? (g.valid ? 'No description.' : `Invalid: ${(g.error_codes ?? []).join(', ') || 'no codes'}`),
      badges: [{ text: g.valid ? 'valid' : 'invalid', tone: g.valid ? 'ok' : 'warn' }, ...(i.entries?.[g.name] ? [{ text: `entry ${i.entries[g.name]}`, tone: 'info' as const }] : []), ...(g.node_count !== undefined ? [{ text: `${g.node_count} nodes`, tone: 'muted' as const }] : []), ...(g.max_rounds !== undefined ? [{ text: `max ${g.max_rounds} rounds`, tone: 'muted' as const }] : []), { text: g.name, tone: 'muted' }],
      href: g.valid ? `/runs?${new URLSearchParams({ view: 'graph', graph: g.name })}` : null, hrefLabel: g.valid ? 'Inspect topology' : null,
    })),
    ...i.api.map((o) => item({
      kind: 'endpoint', id: `${o.method} ${o.path}`, title: `${o.method} ${o.path}`, summary: o.summary,
      badges: [{ text: o.method, tone: o.method === 'GET' ? 'info' : 'warn' }, { text: o.tier === 'admin' ? 'admins only' : 'signed-in', tone: o.tier === 'admin' ? 'warn' : 'muted' }],
      href: null, hrefLabel: null,
    })),
    ...SEAMS.map((s) => item({ kind: 'seam', id: s.id, title: s.name, summary: s.summary, badges: [{ text: s.boundary, tone: 'muted' }], href: null, hrefLabel: null })),
    ...(i.agents ?? []).map((a) => item({
      kind: 'agent', id: a.id, title: a.name, summary: a.purpose,
      badges: [{ text: `revision ${a.revision}`, tone: 'muted' }], href: `/agents/${encodeURIComponent(a.id)}`, hrefLabel: 'Open character spec',
    })),
    ...(i.catalog ? [
      ...i.catalog.areas.map((a) => item({ kind: 'room', id: `area:${a.id}`, title: a.name, summary: a.summary, badges: [{ text: 'area', tone: 'info' }, { text: a.status, tone: statusTone(a.status) }, { text: `exit: ${a.exit_path}`, tone: 'muted' }], href: `/areas/${a.id}`, hrefLabel: 'Open area' })),
      ...i.catalog.rooms.map((r) => item({ kind: 'room', id: `room:${r.id}`, title: r.name, summary: r.summary, badges: [{ text: `room in ${r.area}`, tone: 'muted' }, { text: r.status, tone: statusTone(r.status) }, { text: `exit: ${r.exit_path}`, tone: 'muted' }], href: `/rooms/${r.id}`, hrefLabel: 'Open room' })),
    ] : []),
  ]
}

/** The items of one filter whose text has every word of the query. */
export function filterHarness(items: HarnessItem[], filter: HarnessFilter, query: string): HarnessItem[] {
  const kinds = (HARNESS_FILTERS.find((f) => f.id === filter)?.kinds ?? HARNESS_KINDS) as readonly HarnessKind[]
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((x) => kinds.includes(x.kind) && words.every((w) => x.text.includes(w)))
}

/** How many items each filter holds. */
export function harnessCounts(items: HarnessItem[]): Record<HarnessFilter, number> {
  return Object.fromEntries(HARNESS_FILTERS.map((f) => [f.id, items.filter((x) => (f.kinds as readonly HarnessKind[]).includes(x.kind)).length])) as Record<HarnessFilter, number>
}
