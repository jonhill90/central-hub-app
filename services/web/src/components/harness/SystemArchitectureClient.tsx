'use client'
import { useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import type { ApiOperation } from '@/lib/harness-catalog'
import type { CpFacts } from '@/lib/control-plane'
import { PageViewSwitcher, usePageView, type PageViewTab } from '../PageViewSwitcher'
import { C4ArchitectureDiagram, type C4Facts } from './C4ArchitectureDiagram'
import { PlatformControlPlane } from './PlatformControlPlane'

export type ArchitectureView = 'overview' | 'c4' | 'api'
export type ApiMethodFilter = 'ALL' | 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type ApiTierFilter = 'all' | 'signed-in' | 'admin'

const API_METHODS: readonly ApiMethodFilter[] = ['ALL', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE']

export function parseArchitectureView(raw?: string | null): ArchitectureView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'c4' || k === 'diagram' || k === 'model') return 'c4'
  if (k === 'api' || k === 'openapi' || k === 'endpoints' || k === 'contract') return 'api'
  return 'overview'
}

export function SystemArchitectureClient({
  initialView = 'overview',
  plane,
  c4Facts,
  apiSurface,
}: {
  initialView?: ArchitectureView
  plane: CpFacts
  c4Facts: C4Facts
  apiSurface: readonly ApiOperation[]
}) {
  const [activeView, selectView] = usePageView<ArchitectureView>(initialView, parseArchitectureView, 'overview')
  const [query, setQuery] = useState('')
  const [methodFilter, setMethodFilter] = useState<ApiMethodFilter>('ALL')
  const [tierFilter, setTierFilter] = useState<ApiTierFilter>('all')

  const tabs: readonly PageViewTab<ArchitectureView>[] = useMemo(
    () => [
      { id: 'overview', label: 'Control-Plane & Seams', badge: 16 },
      { id: 'c4', label: 'C4 Model', badge: 3 },
      { id: 'api', label: 'Hub API Contract', badge: apiSurface.length },
    ],
    [apiSurface.length],
  )

  const methodCounts = useMemo(() => {
    const counts: Record<ApiMethodFilter, number> = {
      ALL: apiSurface.length,
      GET: 0,
      POST: 0,
      PUT: 0,
      PATCH: 0,
      DELETE: 0,
    }
    for (const op of apiSurface) {
      const m = op.method.toUpperCase() as ApiMethodFilter
      if (m in counts) counts[m] += 1
    }
    return counts
  }, [apiSurface])

  const filteredApi = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return apiSurface.filter((op) => {
      if (methodFilter !== 'ALL' && op.method.toUpperCase() !== methodFilter) return false
      if (tierFilter !== 'all' && op.tier !== tierFilter) return false
      if (words.length > 0) {
        const hay = `${op.method} ${op.path} ${op.tier} ${op.summary}`.toLowerCase()
        if (!words.every((w) => hay.includes(w))) return false
      }
      return true
    })
  }, [apiSurface, methodFilter, tierFilter, query])

  return (
    <div className="flex flex-col gap-3" data-testid="system-architecture-views">
      <PageViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={selectView}
        ariaLabel="System Architecture views"
        idPrefix="arch"
        testId="harness-view-switcher"
      />

      {activeView === 'overview' && (
        <div role="tabpanel" id="arch-panel-overview" aria-labelledby="arch-tab-overview">
          <PlatformControlPlane facts={plane} />
        </div>
      )}

      {activeView === 'c4' && (
        <div role="tabpanel" id="arch-panel-c4" aria-labelledby="arch-tab-c4">
          <C4ArchitectureDiagram facts={c4Facts} />
        </div>
      )}

      {activeView === 'api' && (
        <section
          role="tabpanel"
          id="arch-panel-api"
          aria-labelledby="arch-tab-api"
          data-testid="harness-api-contract"
          className="card flex flex-col gap-3 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">Hub API Contract (OpenAPI 3)</h2>
              <p className="m-0 mt-0.5 text-[12.5px] text-[var(--muted)]">
                Showing {filteredApi.length} of {apiSurface.length} checked operations ({plane.apiAdminOps} admin-gated).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by access tier">
              {(['all', 'signed-in', 'admin'] as const).map((tier) => {
                const on = tierFilter === tier
                return (
                  <button
                    key={tier}
                    type="button"
                    aria-pressed={on}
                    data-testid={`api-tier-${tier}`}
                    onClick={() => setTierFilter(tier)}
                    className={`cursor-pointer rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      on
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]'
                    }`}
                  >
                    {tier === 'all' ? 'All tiers' : tier === 'admin' ? 'Admin only' : 'Signed-in'}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by HTTP method">
              {API_METHODS.map((m) => {
                const on = methodFilter === m
                return (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={on}
                    data-testid={`api-method-${m.toLowerCase()}`}
                    onClick={() => setMethodFilter(m)}
                    className={`cursor-pointer rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                      on
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]'
                    }`}
                  >
                    {m} <span className="opacity-75">({methodCounts[m]})</span>
                  </button>
                )
              })}
            </div>

            <label className="relative flex min-w-[240px] flex-1 items-center sm:max-w-sm">
              <Search size={14} className="pointer-events-none absolute left-2.5 text-[var(--muted)]" aria-hidden="true" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search path, method, or summary…"
                aria-label="Search Hub API operations"
                data-testid="harness-api-search"
                className="h-9 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] pl-8 pr-2.5 text-[13px] text-[var(--text)]"
              />
            </label>
          </div>

          <div className="max-h-[58vh] overflow-y-auto rounded-[var(--radius)] border border-[var(--border-subtle)]" data-testid="harness-api-scroll">
            {filteredApi.length === 0 ? (
              <p className="m-0 p-4 text-[13px] text-[var(--muted)]">No API operation matches the active filters.</p>
            ) : (
              <table className="sys-table m-0 w-full">
                <thead>
                  <tr>
                    <th scope="col">Method</th>
                    <th scope="col">Path</th>
                    <th scope="col">Access</th>
                    <th scope="col">Summary</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredApi.map((op) => (
                    <tr key={`${op.method} ${op.path}`} data-api-op={`${op.method} ${op.path}`}>
                      <td>
                        <span className={`badge ${op.method === 'GET' ? 'h-info' : op.method === 'DELETE' ? 'h-warn' : 'h-ok'}`}>
                          {op.method}
                        </span>
                      </td>
                      <td>
                        <code className="wrap">{op.path}</code>
                      </td>
                      <td>
                        <span className={`badge ${op.tier === 'admin' ? 'h-warn' : 'h-neutral'}`}>{op.tier}</span>
                      </td>
                      <td className="small">{op.summary}</td>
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
