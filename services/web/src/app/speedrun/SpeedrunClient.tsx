'use client'

import { useCallback, useEffect, useState } from 'react'

type SplitItem = {
  id: string
  title: string
  status: string
  elapsed_seconds: number
  hit_count: number
  created_at: string
}

type DedupeStats = {
  queued: number
  merged: number
  dropped: number
}

type StageTimingEntry = {
  category?: string
  duration_ms: number | null
  share_pct: number | null
  span_count: number
  open_span_count?: number
  started_at?: string | null
  ended_at?: string | null
  bottleneck?: boolean
}

type StageTimingSummary = {
  total_measured_ms: number | null
  measured?: boolean
  measured_spans?: number
  open_spans?: number
  unmeasured_spans?: number
  bottlenecks?: string[]
  by_stage?: Record<string, StageTimingEntry>
  by_category?: Record<string, StageTimingEntry>
}

type SpeedrunPayload = {
  active_splits: SplitItem[]
  needs_you: SplitItem[]
  dedupe_stats: DedupeStats
  timing_summary?: StageTimingSummary
}

type RotiPayload = {
  stage_timing?: StageTimingSummary
}

type IntakeResponse = {
  disposition?: 'queued' | 'merged_duplicate' | 'dropped_already_shipped'
  matched_id?: string | null
  similarity_score?: number
  hit_count?: number
  error?: string
}

function formatDurationMs(durationMs: number | null | undefined): string {
  if (durationMs === null || durationMs === undefined || !Number.isFinite(durationMs)) {
    return 'Unmeasured'
  }
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`
  const sec = durationMs / 1000
  if (sec < 60) return `${sec.toFixed(1)}s`
  return formatElapsed(sec)
}

function formatElapsed(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds))
  const m = Math.floor(s / 60)
  const h = Math.floor(m / 60)
  const remS = s % 60
  const remM = m % 60
  if (h > 0) return `${h}:${String(remM).padStart(2, '0')}:${String(remS).padStart(2, '0')}`
  return `${remM}:${String(remS).padStart(2, '0')}`
}

export function SpeedrunClient() {
  const [data, setData] = useState<SpeedrunPayload | null>(null)
  const [stageTiming, setStageTiming] = useState<StageTimingSummary | null>(null)
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const load = useCallback(async () => {
    const [speedrunRes, spansRes, rotiRes] = await Promise.allSettled([
      fetch('/api/v1/speedrun', { cache: 'no-store' }),
      fetch('/api/v1/telemetry/spans', { cache: 'no-store' }),
      fetch('/api/v1/telemetry/roti', { cache: 'no-store' }),
    ])

    let speedrunTiming: StageTimingSummary | null = null
    if (speedrunRes.status === 'fulfilled' && speedrunRes.value.ok) {
      try {
        const json = (await speedrunRes.value.json()) as SpeedrunPayload
        setData({
          active_splits: Array.isArray(json.active_splits) ? json.active_splits.slice(0, 5) : [],
          needs_you: Array.isArray(json.needs_you) ? json.needs_you : [],
          dedupe_stats: json.dedupe_stats ?? { queued: 0, merged: 0, dropped: 0 },
          timing_summary: json.timing_summary,
        })
        speedrunTiming = json.timing_summary ?? null
      } catch {
        // Keep previous view on malformed JSON.
      }
    }

    let nextTiming: StageTimingSummary | null = null
    if (spansRes.status === 'fulfilled' && spansRes.value.ok) {
      try {
        nextTiming = (await spansRes.value.json()) as StageTimingSummary
      } catch {
        // Fallback to ROTI or speedrun summary.
      }
    }
    if (!nextTiming && rotiRes.status === 'fulfilled' && rotiRes.value.ok) {
      try {
        const roti = (await rotiRes.value.json()) as RotiPayload
        nextTiming = roti.stage_timing ?? null
      } catch {
        // Fallback to speedrun summary.
      }
    }
    setStageTiming(nextTiming ?? speedrunTiming)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const submitDrop = async () => {
    const text = draft.trim()
    if (!text || submitting) return
    setSubmitting(true)
    try {
      const res = await fetch('/api/v1/intake', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: text.slice(0, 120),
          prompt: text,
          source_harness: 'speedrun-ui',
        }),
      })
      const body = (await res.json().catch(() => ({}))) as IntakeResponse
      if (!res.ok) {
        setToast(body.error ?? 'Drop failed')
        return
      }
      if (body.disposition === 'merged_duplicate') {
        setToast(`Merged w/ #${body.matched_id ?? 'existing'}`)
      } else if (body.disposition === 'dropped_already_shipped') {
        setToast('Already shipped')
      } else {
        setToast('Queued')
      }
      setDraft('')
      await load()
    } finally {
      setSubmitting(false)
    }
  }

  const activeSplits = data?.active_splits ?? []
  const needsYou = data?.needs_you ?? []
  const stats = data?.dedupe_stats ?? { queued: 0, merged: 0, dropped: 0 }
  const stageEntries = Object.entries(stageTiming?.by_stage ?? stageTiming?.by_category ?? {})
  const totalMeasuredMs =
    stageTiming?.total_measured_ms !== null &&
    stageTiming?.total_measured_ms !== undefined &&
    stageTiming.total_measured_ms > 0
      ? stageTiming.total_measured_ms
      : null
  const hasMeasuredStages = stageEntries.some(
    ([, info]) => info.duration_ms !== null && info.duration_ms !== undefined,
  )

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
      <section className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h1 className="text-lg font-semibold tracking-tight">Speedrun</h1>
          <span className="font-mono text-xs opacity-70">
            {stats.queued} queued · {stats.merged} merged · {stats.dropped} shipped
          </span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void submitDrop()
          }}
          className="flex gap-2"
        >
          <input
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Quick-drop idea, bug, or task and press Enter"
            aria-label="Quick-drop brain dump"
            disabled={submitting}
            className="flex-1 rounded-md border border-current/20 bg-transparent px-3 py-2 text-sm outline-none focus:border-current/50"
          />
          <button
            type="submit"
            disabled={submitting || !draft.trim()}
            className="rounded-md border border-current/25 px-4 py-2 text-sm font-medium disabled:opacity-40"
          >
            Drop
          </button>
        </form>
        {toast ? (
          <p role="status" className="font-mono text-xs opacity-80">
            {toast}
          </p>
        ) : null}
      </section>

      <section aria-label="Active splits" className="flex flex-col gap-2">
        <h2 className="text-xs font-medium uppercase tracking-wider opacity-70">
          Active Splits ({activeSplits.length}/5)
        </h2>
        {activeSplits.length === 0 ? (
          <p className="rounded-md border border-current/15 px-3 py-4 text-sm opacity-60">
            No active splits.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-current/10 rounded-md border border-current/15">
            {activeSplits.map((split) => (
              <li key={split.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{split.title}</div>
                  <div className="font-mono text-xs opacity-60">
                    {split.status}
                    {split.hit_count > 1 ? ` · x${split.hit_count}` : ''}
                  </div>
                </div>
                <span className="shrink-0 font-mono text-xs tabular-nums opacity-80">
                  {formatElapsed(split.elapsed_seconds)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {needsYou.length > 0 ? (
        <section aria-label="Needs You" className="flex flex-col gap-2">
          <h2 className="text-xs font-medium uppercase tracking-wider opacity-80">
            Needs You ({needsYou.length})
          </h2>
          <ul className="flex flex-col divide-y divide-current/10 rounded-md border border-current/25">
            {needsYou.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                <span className="truncate font-medium">{item.title}</span>
                <span className="shrink-0 font-mono text-xs opacity-70">{item.id}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Stage Timing" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h2 className="text-xs font-medium uppercase tracking-wider opacity-70">
            Measured Stage Timing &amp; Bottlenecks
          </h2>
          <span className="font-mono text-xs tabular-nums opacity-70">
            Total: {formatDurationMs(totalMeasuredMs)}
          </span>
        </div>
        {!hasMeasuredStages ? (
          <p className="rounded-md border border-current/15 px-3 py-4 text-sm opacity-60">
            Unmeasured — no completed stage timing spans recorded yet.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-current/10 rounded-md border border-current/15">
            {stageEntries.map(([stage, info]) => {
              const pct = info.share_pct ?? 0
              return (
                <li key={stage} className="flex flex-col gap-1 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-medium">
                      {stage}
                      {info.category && info.category !== stage ? (
                        <span className="ml-1.5 opacity-60">({info.category})</span>
                      ) : null}
                      {info.bottleneck ? (
                        <span className="ml-2 rounded border border-[var(--accent)] px-1.5 py-0.5 text-[10px] uppercase">
                          Bottleneck
                        </span>
                      ) : null}
                    </span>
                    <span className="font-mono tabular-nums opacity-80">
                      {formatDurationMs(info.duration_ms)}
                      {info.share_pct !== null && info.share_pct !== undefined
                        ? ` · ${info.share_pct.toFixed(1)}%`
                        : ''}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded bg-[var(--surface-2)]">
                    <div
                      className="h-full bg-[var(--accent)]"
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </main>
  )
}
