'use client'
// /developer/api: the Hub's REST contract and the hub-mcp tool list on one calm page. Both lists are this app's checked
// copies (api-surface.ts mirrors the OpenAPI file; workbench-catalog.ts mirrors hub-mcp's server), passed in by the
// page, so nothing here reads a file or calls a service. The view bar switches `?view=rest` (default) and `?view=mcp`.
// Design spec fnv1a-7e19f85e 7A (Stripe feel): two more tabs. `?view=webhooks` is the run triggers' request contract,
// the operations picked from the same checked REST list, and says plainly that the Hub neither sends nor receives a
// webhook (no delivery log, no signing secret). `?view=architecture` is a compact control-plane summary that links to
// /harness for the full C4 system view.
import Link from 'next/link'
import { useMemo, useState } from 'react'
import { ArrowUpRight, Search } from 'lucide-react'
import type { ApiOperation } from '@/lib/harness-catalog'
import type { ToolEntry } from '@/lib/workbench-catalog'
import { PageViewSwitcher, usePageView, type PageViewTab } from './PageViewSwitcher'
import { parseDeveloperView, type DeveloperView } from '@/lib/page-views'

export type ApiMethodFilter = 'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type ApiTierFilter = 'all' | 'signed-in' | 'admin'
export type McpAccessFilter = 'all' | 'read' | 'admin'

const API_METHODS: readonly ApiMethodFilter[] = ['ALL', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const PILL = 'cursor-pointer rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors'
const pill = (on: boolean) => `${PILL} ${on
  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
  : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]'}`

function SearchBox({ value, onChange, label, testId }: { value: string; onChange: (v: string) => void; label: string; testId: string }) {
  return (
    <label className="relative flex min-w-[220px] flex-1 items-center sm:max-w-sm">
      <Search size={14} className="pointer-events-none absolute left-2.5 text-[var(--muted)]" aria-hidden="true" />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Search…"
        aria-label={label}
        data-testid={testId}
        className="h-9 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] pl-8 pr-2.5 text-[13px] text-[var(--text)]"
      />
    </label>
  )
}

const words = (q: string) => q.trim().toLowerCase().split(/\s+/).filter(Boolean)

/** The REST operations that start or move a run: a run started, steered, answered, resumed or forked, and the schedules
 *  that start runs on an interval (made, changed, deleted or run now). Reads (GET) are left out. */
export const TRIGGER_PATH = /^\/api\/v1\/(runs(\/\{runId\}\/(steer|approve|resume|fork))?|workbench\/schedules(\/\{scheduleId\}(\/trigger)?)?)$/
export function triggerOperations(ops: readonly ApiOperation[]): ApiOperation[] {
  return ops.filter((o) => o.method !== 'GET' && TRIGGER_PATH.test(o.path))
}

/** The request contract every trigger above goes through, in the order the app's routes check it (loop-control.ts,
 *  schedules-control.ts). */
export const TRIGGER_CONTRACT: readonly { step: string; rule: string; refusal: string }[] = [
  { step: 'Switched on', rule: 'Loop control is on: LOOP_ENGINE_API_URL is set. Off, every trigger makes no call.', refusal: '503 loop_control_not_configured' },
  { step: 'From this site', rule: 'The X-Central-Hub-Action: 1 header, an Origin naming this site and Sec-Fetch-Site same-origin (when sent).', refusal: '403 forbidden_cross_origin' },
  { step: 'Signed in', rule: 'A valid hub_session cookie.', refusal: '401 sign_in_required' },
  { step: 'Admin', rule: 'A group in LOOP_ENGINE_ADMIN_GROUPS (default lab-admins).', refusal: '403 forbidden_admin_required' },
  { step: 'Checked body', rule: 'Ids and body fields checked before loop-engine is called; the refusal names the field, never its value.', refusal: '400 bad_request' },
]

/** The control plane in brief: this repository's services (CLAUDE.md), each with where to read more. */
const CONTROL_PLANE: readonly { name: string; role: string; href: string; link: string }[] = [
  { name: 'Web app', role: 'This Next.js app: the pages, and the /api/v1 REST surface listed under REST API. Reads the catalog through one module.', href: '/developer/api?view=rest', link: 'REST API' },
  { name: 'hub-mcp', role: 'The MCP server agents call: read-only tools, and admin-gated write tools that act only when loop control is on.', href: '/developer/api?view=mcp', link: 'MCP Tools' },
  { name: 'loop-engine', role: 'The agents\' declarative loop graphs, their validator and runner; runs, schedules, the workbench and approvals live here.', href: '/loops', link: 'Workflows' },
  { name: 'agent-box', role: 'The image an agent\'s box runs in, with its watch sidecar; launched as a hardened Job with a default-deny NetworkPolicy.', href: '/systems/sandboxes', link: 'Sandboxes' },
]

export function DeveloperApiClient({
  initialView = 'rest',
  apiSurface,
  mcpTools,
}: {
  initialView?: DeveloperView
  apiSurface: readonly ApiOperation[]
  mcpTools: readonly ToolEntry[]
}) {
  const [activeView, selectView] = usePageView<DeveloperView>(initialView, parseDeveloperView, 'rest')
  const [query, setQuery] = useState('')
  const [methodFilter, setMethodFilter] = useState<ApiMethodFilter>('ALL')
  const [tierFilter, setTierFilter] = useState<ApiTierFilter>('all')
  const [mcpQuery, setMcpQuery] = useState('')
  const [mcpAccess, setMcpAccess] = useState<McpAccessFilter>('all')

  const adminOps = apiSurface.filter((o) => o.tier === 'admin').length
  const mcpAdmin = mcpTools.filter((t) => t.writes).length
  const mcpRead = mcpTools.length - mcpAdmin

  const triggers = useMemo(() => triggerOperations(apiSurface), [apiSurface])

  const tabs: readonly PageViewTab<DeveloperView>[] = useMemo(
    () => [
      { id: 'rest', label: 'REST API', badge: apiSurface.length },
      { id: 'mcp', label: 'MCP Tools', badge: mcpTools.length },
      { id: 'webhooks', label: 'Webhooks' },
      { id: 'architecture', label: 'Architecture' },
    ],
    [apiSurface.length, mcpTools.length],
  )

  const methodCounts = useMemo(() => {
    const counts: Record<ApiMethodFilter, number> = { ALL: apiSurface.length, GET: 0, POST: 0, PUT: 0, PATCH: 0, DELETE: 0 }
    for (const op of apiSurface) {
      const m = op.method.toUpperCase() as ApiMethodFilter
      if (m in counts) counts[m] += 1
    }
    return counts
  }, [apiSurface])

  const filteredApi = useMemo(() => {
    const w = words(query)
    return apiSurface.filter((op) => {
      if (methodFilter !== 'ALL' && op.method.toUpperCase() !== methodFilter) return false
      if (tierFilter !== 'all' && op.tier !== tierFilter) return false
      if (w.length === 0) return true
      const hay = `${op.method} ${op.path} ${op.tier} ${op.summary}`.toLowerCase()
      return w.every((x) => hay.includes(x))
    })
  }, [apiSurface, methodFilter, tierFilter, query])

  const filteredMcp = useMemo(() => {
    const w = words(mcpQuery)
    return mcpTools.filter((t) => {
      if (mcpAccess === 'read' && t.writes) return false
      if (mcpAccess === 'admin' && !t.writes) return false
      if (w.length === 0) return true
      const hay = `${t.id} ${t.summary} ${t.writes ? 'admin' : 'read'}`.toLowerCase()
      return w.every((x) => hay.includes(x))
    })
  }, [mcpTools, mcpAccess, mcpQuery])

  return (
    <div className="hub-sf-fill" data-testid="developer-api-views">
      <PageViewSwitcher tabs={tabs} active={activeView} onSelect={selectView} ariaLabel="API & Developer views" idPrefix="dev" testId="developer-view-switcher" />

      {activeView === 'rest' && (
        <section role="tabpanel" id="dev-panel-rest" aria-labelledby="dev-tab-rest" data-testid="developer-api-contract" className="card hub-sf-fill hub-sf-panel flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="m-0 text-[12.5px] text-[var(--muted)]">
              Showing {filteredApi.length} of {apiSurface.length} checked operations ({adminOps} admin-gated). Contract: <code>/api/v1</code> OpenAPI 3.
            </p>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by access tier">
              {(['all', 'signed-in', 'admin'] as const).map((tier) => (
                <button key={tier} type="button" aria-pressed={tierFilter === tier} data-testid={`api-tier-${tier}`} onClick={() => setTierFilter(tier)} className={pill(tierFilter === tier)}>
                  {tier === 'all' ? 'All tiers' : tier === 'admin' ? 'Admin only' : 'Signed-in'}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by HTTP method">
              {API_METHODS.map((m) => (
                <button key={m} type="button" aria-pressed={methodFilter === m} data-testid={`api-method-${m.toLowerCase()}`} onClick={() => setMethodFilter(m)} className={pill(methodFilter === m)}>
                  {m} <span className="opacity-75">({methodCounts[m]})</span>
                </button>
              ))}
            </div>
            <SearchBox value={query} onChange={setQuery} label="Search Hub API operations" testId="developer-api-search" />
          </div>
          <div className="hub-sf-scroll rounded-[var(--radius)] border border-[var(--border-subtle)]" data-testid="developer-api-scroll">
            {filteredApi.length === 0 ? (
              <p className="m-0 p-4 text-[13px] text-[var(--muted)]">No API operation matches the active filters.</p>
            ) : (
              <table className="sys-table m-0 w-full">
                <thead>
                  <tr><th scope="col">Method</th><th scope="col">Path</th><th scope="col">Access</th><th scope="col">Summary</th></tr>
                </thead>
                <tbody>
                  {filteredApi.map((op) => (
                    <tr key={`${op.method} ${op.path}`} data-api-op={`${op.method} ${op.path}`}>
                      <td><span className={`badge ${op.method === 'GET' ? 'h-info' : op.method === 'DELETE' ? 'h-warn' : 'h-ok'}`}>{op.method}</span></td>
                      <td><code className="wrap">{op.path}</code></td>
                      <td><span className={`badge ${op.tier === 'admin' ? 'h-warn' : 'h-neutral'}`}>{op.tier}</span></td>
                      <td className="small">{op.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {activeView === 'mcp' && (
        <section role="tabpanel" id="dev-panel-mcp" aria-labelledby="dev-tab-mcp" data-testid="developer-mcp-tools" className="card hub-sf-fill hub-sf-panel flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="m-0 text-[12.5px] text-[var(--muted)]">
              <code>hub-mcp</code> serves {mcpTools.length} tools: {mcpRead} read-only and {mcpAdmin} admin-gated (off unless loop control is on; refused to a caller outside the admin groups).
            </p>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by access">
              {([['all', `All (${mcpTools.length})`], ['read', `Read-only (${mcpRead})`], ['admin', `Admin-gated (${mcpAdmin})`]] as const).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={mcpAccess === id} data-testid={`mcp-access-${id}`} onClick={() => setMcpAccess(id)} className={pill(mcpAccess === id)}>{label}</button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-[12.5px] text-[var(--muted)]">Showing {filteredMcp.length} of {mcpTools.length} tools.</span>
            <SearchBox value={mcpQuery} onChange={setMcpQuery} label="Search hub-mcp tools" testId="developer-mcp-search" />
          </div>
          <div className="hub-sf-scroll rounded-[var(--radius)] border border-[var(--border-subtle)]" data-testid="developer-mcp-scroll">
            {filteredMcp.length === 0 ? (
              <p className="m-0 p-4 text-[13px] text-[var(--muted)]">No hub-mcp tool matches the active filters.</p>
            ) : (
              <table className="sys-table m-0 w-full">
                <thead>
                  <tr><th scope="col">Tool</th><th scope="col">Access</th><th scope="col">What it does</th></tr>
                </thead>
                <tbody>
                  {filteredMcp.map((t) => (
                    <tr key={t.id} data-mcp-tool={t.id}>
                      <td><code className="wrap">{t.id}</code></td>
                      <td><span className={`badge ${t.writes ? 'h-warn' : 'h-neutral'}`}>{t.writes ? 'admin' : 'read'}</span></td>
                      <td className="small">{t.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      )}

      {activeView === 'webhooks' && (
        <section role="tabpanel" id="dev-panel-webhooks" aria-labelledby="dev-tab-webhooks" data-testid="developer-webhooks" className="card hub-sf-fill hub-sf-panel flex flex-col gap-3 p-4">
          <p className="m-0 text-[12.5px] text-[var(--muted)]" data-testid="developer-webhooks-honesty">
            <strong className="text-[var(--text)]">No webhooks are sent or received.</strong> The Hub posts no event to a URL you register and has no endpoint
            for a third party&apos;s signed callback, so there is no delivery log and no signing secret to rotate. Runs start from the {triggers.length} trigger
            operations below, each behind the same request contract.
          </p>
          <div className="hub-sf-scroll flex flex-col gap-3" data-testid="developer-webhooks-scroll">
            <div className="rounded-[var(--radius)] border border-[var(--border-subtle)]">
              <table className="sys-table m-0 w-full" data-testid="developer-trigger-contract">
                <thead><tr><th scope="col">Check</th><th scope="col">Rule</th><th scope="col">Else</th></tr></thead>
                <tbody>
                  {TRIGGER_CONTRACT.map((c) => (
                    <tr key={c.step}><td><b>{c.step}</b></td><td className="small">{c.rule}</td><td><code className="wrap">{c.refusal}</code></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="rounded-[var(--radius)] border border-[var(--border-subtle)]">
              <table className="sys-table m-0 w-full" data-testid="developer-trigger-ops">
                <thead><tr><th scope="col">Method</th><th scope="col">Trigger</th><th scope="col">Access</th><th scope="col">What it does</th></tr></thead>
                <tbody>
                  {triggers.map((op) => (
                    <tr key={`${op.method} ${op.path}`} data-trigger-op={`${op.method} ${op.path}`}>
                      <td><span className={`badge ${op.method === 'DELETE' ? 'h-warn' : 'h-ok'}`}>{op.method}</span></td>
                      <td><code className="wrap">{op.path}</code></td>
                      <td><span className={`badge ${op.tier === 'admin' ? 'h-warn' : 'h-neutral'}`}>{op.tier}</span></td>
                      <td className="small">{op.summary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}

      {activeView === 'architecture' && (
        <section role="tabpanel" id="dev-panel-architecture" aria-labelledby="dev-tab-architecture" data-testid="developer-architecture" className="card hub-sf-fill hub-sf-panel flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="m-0 text-[12.5px] text-[var(--muted)]">
              The control plane in brief: {apiSurface.length} REST operations ({adminOps} admin-gated) and {mcpTools.length} <code>hub-mcp</code> tools ({mcpAdmin} admin-gated) over four services, each replaceable.
            </p>
            <Link href="/harness" className="btn sm" data-testid="developer-architecture-harness"><ArrowUpRight size={14} aria-hidden="true" />Full C4 system view</Link>
          </div>
          <div className="hub-sf-scroll" data-testid="developer-architecture-scroll">
            <ul className="dev-arch m-0 grid list-none gap-2.5 p-0">
              {CONTROL_PLANE.map((c) => (
                <li key={c.name} className="rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3" data-control-plane={c.name}>
                  <b className="text-[13px]">{c.name}</b>
                  <p className="m-0 mt-1 text-[12.5px] text-[var(--muted)]">{c.role}</p>
                  <Link href={c.href} className="mt-1.5 inline-block text-[12.5px]">{c.link} →</Link>
                </li>
              ))}
            </ul>
            <p className="m-0 mt-3 text-[12.5px] text-[var(--muted)]">
              Components, containers and their seams are drawn on <Link href="/harness">System Architecture</Link> (<Link href="/harness?view=c4">C4 diagram</Link>).
            </p>
          </div>
        </section>
      )}
    </div>
  )
}
