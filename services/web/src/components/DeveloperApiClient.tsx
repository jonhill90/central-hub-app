'use client'
// /developer/api: the Hub's REST contract and the hub-mcp tool list on one calm page. Both lists are this app's checked
// copies (api-surface.ts mirrors the OpenAPI file; workbench-catalog.ts mirrors hub-mcp's server), passed in by the
// page, so nothing here reads a file or calls a service. The view bar switches `?view=rest` (default) and `?view=mcp`.
import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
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

  const tabs: readonly PageViewTab<DeveloperView>[] = useMemo(
    () => [
      { id: 'rest', label: 'REST API', badge: apiSurface.length },
      { id: 'mcp', label: 'MCP Tools', badge: mcpTools.length },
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
    </div>
  )
}
