'use client'

import { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Layers, RotateCcw, Search, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react'
import {
  CAPABILITIES_API,
  CAPABILITY_QUERY_MAX,
  buildCapabilityApiHref,
  formatMetricValue,
  isQuarantineBlocked,
  normalizeCapabilityQuery,
  statusBucket,
  statusLabel,
  type CapabilityQueryResponse,
  type CapabilityQuickVerdictFilter,
  type CapabilityRecord,
  type CapabilityStatusBucket,
} from '@/lib/capability-registry'

function bucketStyle(bucket: CapabilityStatusBucket): { background: string; borderColor: string; color: string } {
  switch (bucket) {
    case 'verified':
      return {
        background: 'var(--accent-soft)',
        borderColor: 'var(--accent)',
        color: 'var(--text)',
      }
    case 'quarantined':
      return {
        background: 'var(--raised)',
        borderColor: 'var(--border)',
        color: 'var(--text)',
      }
    case 'rejected':
      return {
        background: 'var(--surface-subtle)',
        borderColor: 'var(--border)',
        color: 'var(--muted)',
      }
    default:
      return {
        background: 'var(--surface)',
        borderColor: 'var(--border-subtle)',
        color: 'var(--text)',
      }
  }
}

function StatusIcon({ bucket }: { bucket: CapabilityStatusBucket }) {
  if (bucket === 'verified') return <CheckCircle2 size={12} aria-hidden="true" />
  if (bucket === 'quarantined') return <ShieldAlert size={12} aria-hidden="true" />
  if (bucket === 'rejected') return <XCircle size={12} aria-hidden="true" />
  return <Layers size={12} aria-hidden="true" />
}

function matchesClientFilter(
  cap: CapabilityRecord,
  family: string,
  status: string,
  verdict: CapabilityQuickVerdictFilter,
  query: string,
): boolean {
  if (family !== 'all' && cap.family !== family) return false
  if (status !== 'all' && cap.status !== status) return false
  if (verdict === 'foss' && !cap.std0006_compliant) return false
  if (verdict === 'rejected' && cap.std0006_compliant) return false
  if (verdict === 'quarantined' && !isQuarantineBlocked(cap.status)) return false
  const normalizedQuery = normalizeCapabilityQuery(query)
  const words = normalizedQuery ? normalizedQuery.toLowerCase().split(/\s+/).filter(Boolean) : []
  if (words.length > 0) {
    const hay = [
      cap.id,
      cap.name,
      cap.family,
      cap.status,
      statusLabel(cap.status),
      cap.ask_id,
      cap.license,
      cap.exit_path,
      cap.repo ?? '',
      ...cap.aliases,
      ...cap.tags,
    ]
      .join(' ')
      .toLowerCase()
    if (!words.every((w) => hay.includes(w))) return false
  }
  return true
}

/** Compact read-only cockpit panel surfacing the ASK-25 Grounded Capability Registry (51 capabilities across 11 families)
 *  with STD-0006 FOSS license badges, OPS-03 quarantine verdicts, and measured metrics. Uses theme CSS tokens only. */
export function CapabilityRegistryPanel({
  initial = null,
}: {
  initial?: CapabilityQueryResponse | null
}) {
  const [data, setData] = useState<CapabilityQueryResponse | null>(initial)
  const [loading, setLoading] = useState<boolean>(initial === null)
  const [error, setError] = useState<string | null>(null)
  const [family, setFamily] = useState<string>('all')
  const [status, setStatus] = useState<string>('all')
  const [verdict, setVerdict] = useState<CapabilityQuickVerdictFilter>('all')
  const [query, setQuery] = useState<string>('')

  useEffect(() => {
    if (initial !== null) return
    let alive = true
    setLoading(true)
    setError(null)
    fetch(CAPABILITIES_API, { credentials: 'same-origin', cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const body = (await res.json()) as CapabilityQueryResponse
        if (!body || !Array.isArray(body.capabilities)) throw new Error('Invalid registry payload')
        return body
      })
      .then((next) => {
        if (alive) {
          setData(next)
          setLoading(false)
        }
      })
      .catch((err: unknown) => {
        if (alive) {
          setError(err instanceof Error ? err.message : 'Unable to load capability registry')
          setLoading(false)
        }
      })
    return () => {
      alive = false
    }
  }, [initial])

  const filtered = useMemo(() => {
    if (!data) return []
    return data.capabilities.filter((cap) => matchesClientFilter(cap, family, status, verdict, query))
  }, [data, family, status, verdict, query])

  const statusEntries = useMemo(() => {
    if (!data) return []
    return Object.entries(data.status_counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [data])

  const hasActiveFilters = family !== 'all' || status !== 'all' || verdict !== 'all' || query.trim().length > 0

  const resetFilters = () => {
    setFamily('all')
    setStatus('all')
    setVerdict('all')
    setQuery('')
  }

  if (loading && !data) {
    return (
      <section
        aria-label="Grounded Capability Registry"
        data-testid="capability-registry-panel"
        style={{
          padding: '16px',
          background: 'var(--surface)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius)',
          color: 'var(--muted)',
          fontSize: '13px',
        }}
      >
        Loading ASK-25 Grounded Capability Registry…
      </section>
    )
  }

  if (error || !data) {
    return (
      <section
        aria-label="Grounded Capability Registry"
        data-testid="capability-registry-panel"
        style={{
          padding: '16px',
          background: 'var(--surface)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius)',
          color: 'var(--text)',
          fontSize: '13px',
        }}
      >
        <strong>Capability Registry unavailable</strong>
        <p className="muted" style={{ margin: '6px 0 0' }}>
          {error ?? 'No capability registry snapshot loaded.'}
        </p>
      </section>
    )
  }

  const stdFilterOptions: ReadonlyArray<{ id: CapabilityQuickVerdictFilter; label: string; count: number }> = [
    { id: 'all', label: 'All verdicts', count: data.total_capabilities },
    { id: 'foss', label: 'STD-0006 FOSS', count: data.std0006_summary.compliant },
    { id: 'rejected', label: 'STD-0006 Rejected', count: data.std0006_summary.rejected },
    { id: 'quarantined', label: 'OPS-03 Quarantined', count: data.quarantine_blocked_count },
  ]

  const selectStatus = (nextStatus: string) => {
    setStatus(nextStatus)
    if (verdict === 'quarantined' && nextStatus !== 'all' && !isQuarantineBlocked(nextStatus)) {
      setVerdict('all')
    }
  }

  const selectVerdict = (nextVerdict: CapabilityQuickVerdictFilter) => {
    setVerdict(nextVerdict)
    if (nextVerdict === 'quarantined' && status !== 'all' && !isQuarantineBlocked(status)) {
      setStatus('all')
    }
  }

  const jsonApiHref = buildCapabilityApiHref({ family, status, verdict, query })

  return (
    <section
      id="capability-registry"
      aria-labelledby="cap-registry-title"
      data-testid="capability-registry-panel"
      style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
    >
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '8px 12px',
          padding: '10px 14px',
          background: 'var(--surface-subtle)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius)',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px' }}>
          <h2 id="cap-registry-title" style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--text)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <Layers size={16} aria-hidden="true" />
            ASK-25 Grounded Capability Registry
          </h2>
          <span
            style={{
              padding: '2px 8px',
              fontSize: '12px',
              background: 'var(--surface)',
              border: '1px solid var(--border-subtle)',
              borderRadius: 'var(--radius)',
              color: 'var(--muted)',
            }}
          >
            {data.schema_version}
          </span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', fontSize: '12px', color: 'var(--muted)' }}>
          <span>
            {data.coverage_count}/{data.primitive_families.length} primitive families · {data.total_capabilities} capabilities
          </span>
          <a
            href={jsonApiHref}
            target="_blank"
            rel="noreferrer"
            data-testid="capability-registry-api-link"
            style={{ color: 'var(--accent)', textDecoration: 'none', fontWeight: 500 }}
          >
            JSON API →
          </a>
        </div>
      </header>

      <dl
        aria-label="Capability registry summary"
        data-testid="capability-registry-kpis"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
          gap: '10px',
          margin: 0,
        }}
      >
        <div
          data-cap-kpi="total"
          style={{
            padding: '10px 12px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
          }}
        >
          <dt style={{ fontSize: '11.5px', color: 'var(--muted)', marginBottom: '4px' }}>Capabilities</dt>
          <dd style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <strong style={{ fontSize: '18px', color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>
              {data.total_capabilities}
            </strong>
            <small className="muted">{data.coverage_count}/{data.primitive_families.length} primitive families covered</small>
          </dd>
        </div>

        <div
          data-cap-kpi="verified"
          style={{
            padding: '10px 12px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
          }}
        >
          <dt style={{ fontSize: '11.5px', color: 'var(--muted)', marginBottom: '4px' }}>Verified Active</dt>
          <dd style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <strong style={{ fontSize: '18px', color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>
              {data.verified_count}
            </strong>
            <small className="muted">{data.candidate_count} FOSS candidates evaluated</small>
          </dd>
        </div>

        <div
          data-cap-kpi="std0006"
          style={{
            padding: '10px 12px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
          }}
        >
          <dt style={{ fontSize: '11.5px', color: 'var(--muted)', marginBottom: '4px' }}>STD-0006 FOSS Gate</dt>
          <dd style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <strong style={{ fontSize: '18px', color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>
              {data.std0006_summary.compliant}/{data.total_capabilities}
            </strong>
            <small className="muted">{data.std0006_summary.rejected} rejected (non-FOSS / license)</small>
          </dd>
        </div>

        <div
          data-cap-kpi="quarantine"
          style={{
            padding: '10px 12px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
          }}
        >
          <dt style={{ fontSize: '11.5px', color: 'var(--muted)', marginBottom: '4px' }}>OPS-03 Quarantine</dt>
          <dd style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <strong style={{ fontSize: '18px', color: 'var(--text)', fontVariantNumeric: 'tabular-nums' }}>
              {data.quarantine_blocked_count} blocked
            </strong>
            <small className="muted">Quarantine verdicts enforced</small>
          </dd>
        </div>
      </dl>

      <div
        role="search"
        aria-label="Filter capability registry"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          padding: '10px 12px',
          background: 'var(--surface-subtle)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 'var(--radius)',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 10px' }}>
          <label
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              flex: '1 1 220px',
              minWidth: '180px',
              padding: '5px 9px',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius)',
              color: 'var(--muted)',
            }}
          >
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value.slice(0, CAPABILITY_QUERY_MAX))}
              maxLength={CAPABILITY_QUERY_MAX}
              placeholder="Filter by capability, license, tag, ASK ID…"
              aria-label="Search capabilities"
              data-testid="capability-search-input"
              style={{
                border: 0,
                outline: 'none',
                background: 'transparent',
                color: 'var(--text)',
                width: '100%',
                fontSize: '13px',
              }}
            />
          </label>

          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', color: 'var(--muted)' }}>
            <span>Status</span>
            <select
              value={status}
              onChange={(e) => selectStatus(e.target.value)}
              aria-label="Filter by status"
              data-testid="capability-status-select"
              style={{
                padding: '5px 8px',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius)',
                color: 'var(--text)',
                fontSize: '12.5px',
              }}
            >
              <option value="all">All statuses ({data.total_capabilities})</option>
              {statusEntries.map(([st, count]) => (
                <option key={st} value={st}>
                  {statusLabel(st)} ({count})
                </option>
              ))}
            </select>
          </label>

          <div role="group" aria-label="License and quarantine filters" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {stdFilterOptions.map((opt) => {
              const active = verdict === opt.id
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  data-verdict-filter={opt.id}
                  onClick={() => selectVerdict(opt.id)}
                  style={{
                    padding: '4px 9px',
                    fontSize: '12px',
                    borderRadius: 'var(--radius)',
                    border: `1px solid ${active ? 'var(--accent)' : 'var(--border-subtle)'}`,
                    background: active ? 'var(--accent-soft)' : 'var(--surface)',
                    color: 'var(--text)',
                    cursor: 'pointer',
                  }}
                >
                  {opt.label} <small className="muted">({opt.count})</small>
                </button>
              )
            })}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="btn sm"
              data-testid="capability-reset-filters"
              onClick={resetFilters}
            >
              <RotateCcw size={12} aria-hidden="true" /> Reset
            </button>
          )}
        </div>

        <div
          role="group"
          aria-label="Primitive family filter"
          data-testid="capability-family-pills"
          style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}
        >
          <button
            type="button"
            aria-pressed={family === 'all'}
            data-family-pill="all"
            onClick={() => setFamily('all')}
            style={{
              padding: '3px 9px',
              fontSize: '12px',
              borderRadius: 'var(--radius)',
              border: `1px solid ${family === 'all' ? 'var(--accent)' : 'var(--border-subtle)'}`,
              background: family === 'all' ? 'var(--accent-soft)' : 'var(--surface)',
              color: 'var(--text)',
              cursor: 'pointer',
            }}
          >
            All families <small className="muted">({data.total_capabilities})</small>
          </button>
          {data.primitive_families.map((fam) => {
            const active = family === fam
            const count = data.family_counts[fam] ?? 0
            return (
              <button
                key={fam}
                type="button"
                aria-pressed={active}
                data-family-pill={fam}
                onClick={() => setFamily(active ? 'all' : fam)}
                style={{
                  padding: '3px 9px',
                  fontSize: '12px',
                  borderRadius: 'var(--radius)',
                  border: `1px solid ${active ? 'var(--accent)' : 'var(--border-subtle)'}`,
                  background: active ? 'var(--accent-soft)' : 'var(--surface)',
                  color: 'var(--text)',
                  cursor: 'pointer',
                }}
              >
                {fam} <small className="muted">({count})</small>
              </button>
            )
          })}
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '12.5px', color: 'var(--muted)' }}>
        <span data-testid="capability-match-count">
          Showing <strong style={{ color: 'var(--text)' }}>{filtered.length}</strong> of {data.total_capabilities} grounded capabilities
        </span>
        <span>Updated {data.updated_at_utc.replace('T', ' ').slice(0, 16)} UTC</span>
      </div>

      {filtered.length === 0 ? (
        <div
          data-testid="capability-empty-state"
          style={{
            padding: '20px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
            color: 'var(--muted)',
            fontSize: '13px',
          }}
        >
          No capabilities match the active filters.
        </div>
      ) : (
        <div
          data-testid="capability-list"
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '10px' }}
        >
          {filtered.map((cap) => {
            const bucket = statusBucket(cap.status)
            const stStyle = bucketStyle(bucket)
            const quarantined = isQuarantineBlocked(cap.status)
            const metricEntries = Object.entries(cap.measured_metrics)
            return (
              <article
                key={cap.id}
                data-capability-id={cap.id}
                data-capability-family={cap.family}
                data-capability-status={cap.status}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  padding: '12px',
                  background: 'var(--surface)',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ minWidth: 0 }}>
                    <h3 style={{ margin: 0, fontSize: '13.5px', fontWeight: 600, color: 'var(--text)', lineHeight: 1.35 }}>
                      {cap.name}
                    </h3>
                    <div style={{ marginTop: '3px', display: 'flex', flexWrap: 'wrap', gap: '6px', fontSize: '11.5px', color: 'var(--muted)' }}>
                      <code>{cap.id}</code>
                      <span>·</span>
                      <span>{cap.family}</span>
                      <span>·</span>
                      <span>{cap.ask_id}</span>
                      <span>·</span>
                      <span>{cap.provenance}</span>
                    </div>
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' }}>
                  <span
                    data-status-badge={cap.status}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '2px 8px',
                      fontSize: '11.5px',
                      fontWeight: 500,
                      borderRadius: 'var(--radius)',
                      border: `1px solid ${stStyle.borderColor}`,
                      background: stStyle.background,
                      color: stStyle.color,
                    }}
                  >
                    <StatusIcon bucket={bucket} />
                    {statusLabel(cap.status)}
                  </span>

                  <span
                    data-std0006-badge={cap.std0006_compliant ? 'compliant' : 'rejected'}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '4px',
                      padding: '2px 8px',
                      fontSize: '11.5px',
                      borderRadius: 'var(--radius)',
                      border: `1px solid ${cap.std0006_compliant ? 'var(--border)' : 'var(--border-subtle)'}`,
                      background: cap.std0006_compliant ? 'var(--surface-subtle)' : 'var(--raised)',
                      color: cap.std0006_compliant ? 'var(--text)' : 'var(--muted)',
                    }}
                  >
                    {cap.std0006_compliant ? (
                      <ShieldCheck size={12} aria-hidden="true" />
                    ) : (
                      <XCircle size={12} aria-hidden="true" />
                    )}
                    {cap.std0006_compliant ? 'STD-0006 FOSS' : 'STD-0006 REJECT'}
                  </span>

                  {quarantined && (
                    <span
                      data-ops03-badge="quarantine-block"
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '2px 8px',
                        fontSize: '11.5px',
                        fontWeight: 600,
                        borderRadius: 'var(--radius)',
                        border: '1px solid var(--border)',
                        background: 'var(--raised)',
                        color: 'var(--text)',
                      }}
                    >
                      <ShieldAlert size={12} aria-hidden="true" />
                      OPS-03 Quarantine Verdict
                    </span>
                  )}
                </div>

                <div style={{ fontSize: '12px', color: 'var(--muted)', lineHeight: 1.4 }}>
                  <strong style={{ color: 'var(--text)', fontWeight: 500 }}>License:</strong> {cap.license}
                </div>

                {metricEntries.length > 0 && (
                  <div
                    aria-label="Measured metrics"
                    data-testid={`capability-metrics-${cap.id}`}
                    style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}
                  >
                    {metricEntries.slice(0, 5).map(([k, v]) => (
                      <span
                        key={k}
                        style={{
                          padding: '2px 7px',
                          fontSize: '11.5px',
                          background: 'var(--surface-subtle)',
                          border: '1px solid var(--border-subtle)',
                          borderRadius: 'var(--radius)',
                          color: 'var(--text)',
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        <span className="muted">{k}:</span> {formatMetricValue(v)}
                      </span>
                    ))}
                    {metricEntries.length > 5 && (
                      <span className="muted" style={{ fontSize: '11.5px', alignSelf: 'center' }}>
                        +{metricEntries.length - 5} more
                      </span>
                    )}
                  </div>
                )}

                <details style={{ fontSize: '12px', color: 'var(--muted)', borderTop: '1px solid var(--border-subtle)', paddingTop: '6px' }}>
                  <summary style={{ cursor: 'pointer', color: 'var(--text)', fontWeight: 500 }}>
                    Exit path, sharp edges &amp; provenance
                  </summary>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
                    <div>
                      <strong style={{ color: 'var(--text)' }}>Exit path:</strong> {cap.exit_path}
                    </div>
                    {cap.sharp_edges.length > 0 && (
                      <div>
                        <strong style={{ color: 'var(--text)' }}>Sharp edges:</strong>
                        <ul style={{ margin: '3px 0 0', paddingLeft: '16px' }}>
                          {cap.sharp_edges.map((edge, idx) => (
                            <li key={idx}>{edge}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {metricEntries.length > 5 && (
                      <div>
                        <strong style={{ color: 'var(--text)' }}>All measured metrics:</strong>{' '}
                        {metricEntries.map(([k, v]) => `${k}=${formatMetricValue(v)}`).join(' · ')}
                      </div>
                    )}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px' }}>
                      <span>Receipt: <code>{cap.receipt_path ?? '—'}</code></span>
                      <span>Evidence: <code>{cap.evidence_path}</code></span>
                      <span>Verified: <code>{cap.verified_at_utc}</code></span>
                    </div>
                    {cap.tags.length > 0 && (
                      <div>
                        <strong style={{ color: 'var(--text)' }}>Tags:</strong> {cap.tags.join(', ')}
                      </div>
                    )}
                  </div>
                </details>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
