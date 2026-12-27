'use client'

import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, RefreshCw, ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react'

export type TrustStatus = 'TRUSTED' | 'STALE' | 'UNVERIFIED'

export interface TrustLedgerSubsystem {
  id: string
  recorded_status: string
  status: TrustStatus
  audited_at_utc: string | null
  ttl_hours: number
  proof_cmd: string
  last_exit_code: number | null
  provenance: string
  age_hours: number | null
  is_expired: boolean
  stale_reason: string | null
}

export interface TrustLedgerPayload {
  evaluated_at_utc: string
  subsystems: TrustLedgerSubsystem[]
  counts: {
    TRUSTED: number
    STALE: number
    UNVERIFIED: number
  }
  stale_ids: string[]
  unverified_ids: string[]
  trusted_ids: string[]
  has_stale: boolean
}

function formatUtc(iso: string | null | undefined): string {
  if (!iso) return 'unknown'
  return iso.replace('T', ' ').slice(0, 19) + ' UTC'
}

function formatAge(ageHours: number | null, ttlHours: number): string {
  if (ageHours == null || Number.isNaN(ageHours)) return `— / ${ttlHours}h`
  return `${ageHours.toFixed(1)}h / ${ttlHours}h`
}

function statusPillClass(status: TrustStatus): string {
  if (status === 'TRUSTED') return 'pill ok'
  if (status === 'STALE') return 'pill warn'
  return 'pill'
}

function StatusIcon({ status }: { status: TrustStatus }) {
  if (status === 'TRUSTED') return <ShieldCheck size={14} aria-hidden="true" />
  if (status === 'STALE') return <ShieldAlert size={14} aria-hidden="true" />
  return <ShieldQuestion size={14} aria-hidden="true" />
}

export function TrustLedgerCard({
  title = 'Trust Ledger',
  compact = false,
}: {
  title?: string
  compact?: boolean
}) {
  const [data, setData] = useState<TrustLedgerPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/v1/trust/ledger', { cache: 'no-store' })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        const msg =
          body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
            ? (body as { error: string }).error
            : `Trust ledger request failed (HTTP ${res.status})`
        setError(msg)
        setData(null)
        return
      }
      if (!body || typeof body !== 'object' || !Array.isArray((body as TrustLedgerPayload).subsystems)) {
        setError('Unexpected trust ledger response format')
        setData(null)
        return
      }
      setData(body as TrustLedgerPayload)
    } catch {
      setError('Unable to reach /api/v1/trust/ledger')
      setData(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const counts = data?.counts ?? { TRUSTED: 0, STALE: 0, UNVERIFIED: 0 }

  return (
    <section
      className="card"
      data-testid="trust-ledger-card"
      aria-label={title}
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: compact ? '0.5rem' : '0.75rem',
        padding: compact ? '0.75rem' : '1rem',
        minWidth: 0,
      }}
    >
      <header
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '0.5rem',
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: compact ? '0.9rem' : '1rem', fontWeight: 600 }}>
            {title}
          </h2>
          {data && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.375rem' }} aria-label="Trust ledger counts">
              <span className="pill ok" data-testid="trust-count-trusted">
                TRUSTED {counts.TRUSTED}
              </span>
              <span className={counts.STALE > 0 ? 'pill warn' : 'pill'} data-testid="trust-count-stale">
                STALE {counts.STALE}
              </span>
              <span className="pill" data-testid="trust-count-unverified">
                UNVERIFIED {counts.UNVERIFIED}
              </span>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {data && (
            <span className="muted small" data-testid="trust-evaluated-at">
              Evaluated {formatUtc(data.evaluated_at_utc)}
            </span>
          )}
          <button
            type="button"
            className="btn sm"
            aria-label="Refresh trust ledger"
            data-testid="trust-ledger-refresh"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw size={13} aria-hidden="true" className={loading ? 'animate-spin' : undefined} />
            <span>Refresh</span>
          </button>
        </div>
      </header>

      {loading && !data && (
        <p className="muted small" role="status" data-testid="trust-ledger-loading" style={{ margin: 0 }}>
          Loading trust ledger…
        </p>
      )}

      {error && (
        <p
          className="muted small"
          role="alert"
          data-testid="trust-ledger-error"
          style={{ margin: 0 }}
        >
          {error}
        </p>
      )}

      {data && data.subsystems.length === 0 && !loading && (
        <p className="muted small" style={{ margin: 0 }}>
          No subsystems recorded in trust ledger.
        </p>
      )}

      {data && data.subsystems.length > 0 && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fill, minmax(240px, 1fr))',
            gap: '0.5rem',
            minWidth: 0,
          }}
          data-testid="trust-ledger-list"
        >
          {data.subsystems.map((sub) => {
            const expanded = expandedId === sub.id
            return (
              <article
                key={sub.id}
                data-testid={`trust-subsystem-${sub.id}`}
                style={{
                  border: '1px solid var(--border, currentColor)',
                  borderRadius: '0.5rem',
                  padding: '0.5rem 0.625rem',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '0.35rem',
                  minWidth: 0,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    minWidth: 0,
                  }}
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setExpandedId(expanded ? null : sub.id)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.25rem',
                      background: 'none',
                      border: 'none',
                      padding: 0,
                      color: 'inherit',
                      fontWeight: 600,
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                      minWidth: 0,
                      textAlign: 'left',
                    }}
                  >
                    {expanded ? (
                      <ChevronDown size={13} aria-hidden="true" />
                    ) : (
                      <ChevronRight size={13} aria-hidden="true" />
                    )}
                    <span className="truncate">{sub.id}</span>
                  </button>
                  <span className={statusPillClass(sub.status)} style={{ flexShrink: 0 }}>
                    <StatusIcon status={sub.status} />
                    <span>{sub.status}</span>
                  </span>
                </div>

                <div
                  className="muted small"
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    fontSize: '0.75rem',
                  }}
                >
                  <span>Age / TTL: {formatAge(sub.age_hours, sub.ttl_hours)}</span>
                  {sub.last_exit_code != null && <span>exit {sub.last_exit_code}</span>}
                </div>

                {sub.stale_reason && (
                  <div className="muted small" style={{ fontSize: '0.72rem' }}>
                    Reason: {sub.stale_reason}
                  </div>
                )}

                {expanded && (
                  <dl
                    className="small"
                    style={{
                      margin: '0.25rem 0 0',
                      paddingTop: '0.35rem',
                      borderTop: '1px solid var(--border, currentColor)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.25rem',
                      fontSize: '0.74rem',
                      minWidth: 0,
                    }}
                  >
                    <div>
                      <dt className="muted" style={{ display: 'inline', fontWeight: 600 }}>Proof: </dt>
                      <dd style={{ display: 'inline', margin: 0, wordBreak: 'break-word' }}>
                        <code>{sub.proof_cmd || '—'}</code>
                      </dd>
                    </div>
                    <div>
                      <dt className="muted" style={{ display: 'inline', fontWeight: 600 }}>Provenance: </dt>
                      <dd style={{ display: 'inline', margin: 0, wordBreak: 'break-word' }}>
                        {sub.provenance || '—'}
                      </dd>
                    </div>
                  </dl>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
