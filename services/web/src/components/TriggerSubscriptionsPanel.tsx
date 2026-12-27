'use client'

import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Zap } from 'lucide-react'

const CANONICAL_EVENTS = [
  'pr.merged',
  'signal.created',
  'pack.degraded',
  'trust.expired',
  'brain.contradiction',
] as const

interface TriggerSubscription {
  subscription_id: string
  event_type: string
  graph: string
  description?: string
  registered?: boolean
  enabled?: boolean
  dispatched_count?: number
  deduplicated_count?: number
  failed_count?: number
  last_status?: string
  last_run_id?: string | null
}

interface DispatchReceipt {
  subscription_id?: string
  event_id?: string
  event_type?: string
  graph?: string
  status?: string
  run_id?: string | null
  duration_ms?: number
  error?: string | null
}

interface SubscriptionsResponse {
  status: 'ok' | 'offline'
  reason?: string
  expected_events?: string[]
  subscriptions: TriggerSubscription[]
  count: number
  recent_dispatches: DispatchReceipt[]
}

export function TriggerSubscriptionsPanel() {
  const [data, setData] = useState<SubscriptionsResponse>({
    status: 'offline',
    expected_events: [...CANONICAL_EVENTS],
    subscriptions: [],
    count: 0,
    recent_dispatches: [],
  })
  const [loading, setLoading] = useState(false)
  const [selectedEvent, setSelectedEvent] = useState<string>(CANONICAL_EVENTS[0])
  const [firing, setFiring] = useState(false)
  const [fireReceipt, setFireReceipt] = useState<Record<string, unknown> | null>(null)

  const loadSubscriptions = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/v1/triggers/subscriptions', {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
      })
      if (res.ok) {
        const next = (await res.json()) as SubscriptionsResponse
        setData({
          status: next.status === 'ok' ? 'ok' : 'offline',
          reason: next.reason,
          expected_events: next.expected_events ?? [...CANONICAL_EVENTS],
          subscriptions: Array.isArray(next.subscriptions) ? next.subscriptions : [],
          count: typeof next.count === 'number' ? next.count : 0,
          recent_dispatches: Array.isArray(next.recent_dispatches) ? next.recent_dispatches : [],
        })
      }
    } catch {
      // Keep honest offline state without console errors.
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadSubscriptions()
  }, [loadSubscriptions])

  async function handleTestFire() {
    if (firing) return
    setFiring(true)
    setFireReceipt(null)
    try {
      const res = await fetch('/api/v1/triggers/test-fire', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-central-hub-action': '1',
        },
        body: JSON.stringify({
          event_type: selectedEvent,
          payload: { source: 'graphs-trigger-panel' },
        }),
      })
      const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
      setFireReceipt(payload)
      if (payload.status === 'ok') {
        void loadSubscriptions()
      }
    } catch {
      setFireReceipt({ ok: false, status: 'offline', reason: 'network_error', event_type: selectedEvent })
    } finally {
      setFiring(false)
    }
  }

  const eventsList = data.expected_events && data.expected_events.length > 0 ? data.expected_events : [...CANONICAL_EVENTS]

  return (
    <section
      className="apg-panel is-static"
      data-testid="trigger-subscriptions-panel"
      aria-label="Trigger Subscriptions"
      style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0, marginTop: 12 }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 16, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Zap size={16} aria-hidden="true" />
            Trigger Subscriptions
          </h2>
          <p className="apg-muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
            Live event-to-graph subscribers on <code>trigger_bus</code> and recent dispatch receipts.
          </p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <span
            data-testid="trigger-panel-status"
            className="apg-state"
            style={{
              padding: '3px 9px',
              borderRadius: 999,
              border: `1px solid ${data.status === 'ok' ? 'var(--accent)' : 'var(--warn)'}`,
              background: data.status === 'ok' ? 'var(--accent-soft)' : 'var(--warn-bg)',
              color: data.status === 'ok' ? 'var(--accent)' : 'var(--warn)',
              fontSize: 11.5,
              fontWeight: 600,
            }}
          >
            {data.status === 'ok' ? `${data.count} registered` : 'Offline / Unreachable'}
          </span>
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              void loadSubscriptions()
            }}
            disabled={loading}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>{loading ? 'Refreshing…' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Subscribers grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 240px), 1fr))',
          gap: 8,
        }}
      >
        {eventsList.map((evt) => {
          const match = data.subscriptions.find((s) => s.event_type === evt)
          return (
            <div
              key={evt}
              data-testid={`trigger-event-${evt}`}
              style={{
                padding: 10,
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                <code style={{ fontSize: 12, fontWeight: 600 }}>{evt}</code>
                <span
                  style={{
                    fontSize: 10.5,
                    padding: '1px 6px',
                    borderRadius: 999,
                    border: `1px solid ${match ? 'var(--accent)' : 'var(--border)'}`,
                    color: match ? 'var(--accent)' : 'var(--muted)',
                  }}
                >
                  {match ? 'registered' : 'offline'}
                </span>
              </div>
              {match ? (
                <div className="apg-muted" style={{ fontSize: 11.5 }}>
                  → <code>{match.graph}</code> · dispatched {match.dispatched_count ?? 0}
                </div>
              ) : (
                <div className="apg-muted" style={{ fontSize: 11.5 }}>
                  Waiting for live <code>loop-engine</code> trigger bus.
                </div>
              )}
            </div>
          )
        })}
      </div>

      {/* Test Fire control */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
          alignItems: 'center',
          paddingTop: 4,
          borderTop: '1px solid var(--border)',
        }}
      >
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          <span className="apg-muted">Event</span>
          <select
            aria-label="Trigger event to test fire"
            data-testid="trigger-test-fire-select"
            value={selectedEvent}
            onChange={(e) => setSelectedEvent(e.target.value)}
            style={{
              padding: '5px 8px',
              borderRadius: 6,
              border: '1px solid var(--border)',
              background: 'var(--bg)',
              color: 'var(--text)',
              font: 'inherit',
            }}
          >
            {eventsList.map((evt) => (
              <option key={evt} value={evt}>
                {evt}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn sm primary"
          data-testid="trigger-test-fire-btn"
          onClick={() => {
            void handleTestFire()
          }}
          disabled={firing}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
        >
          <Zap size={12} aria-hidden="true" />
          <span>{firing ? 'Firing…' : 'Test Fire'}</span>
        </button>
      </div>

      {fireReceipt && (
        <pre
          data-testid="trigger-test-fire-receipt"
          style={{
            margin: 0,
            padding: 10,
            borderRadius: 6,
            border: '1px solid var(--border)',
            background: 'var(--bg)',
            fontSize: 11.5,
            lineHeight: 1.45,
            overflowX: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
          }}
        >
          {JSON.stringify(fireReceipt, null, 2)}
        </pre>
      )}

      {/* Recent dispatches */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <h3 style={{ margin: 0, fontSize: 13 }}>Recent Event→Graph Runs ({data.recent_dispatches.length})</h3>
        {data.recent_dispatches.length === 0 ? (
          <p className="apg-muted" style={{ margin: 0, fontSize: 12 }}>
            No trigger dispatches recorded yet.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            {data.recent_dispatches.slice(0, 8).map((item, idx) => (
              <div
                key={`${item.event_id ?? 'evt'}-${idx}`}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 8,
                  padding: '6px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  fontSize: 11.5,
                }}
              >
                <code>{item.event_type ?? 'unknown'}</code>
                <span>→</span>
                <code>{item.graph ?? 'n/a'}</code>
                <span className="apg-muted">{item.status ?? 'unknown'}</span>
                {item.run_id && <code>{item.run_id}</code>}
                {typeof item.duration_ms === 'number' && <span className="apg-muted">{item.duration_ms}ms</span>}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
