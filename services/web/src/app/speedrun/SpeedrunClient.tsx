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

type SpeedrunPayload = {
  active_splits: SplitItem[]
  needs_you: SplitItem[]
  dedupe_stats: DedupeStats
}

type IntakeResponse = {
  disposition?: 'queued' | 'merged_duplicate' | 'dropped_already_shipped'
  matched_id?: string | null
  similarity_score?: number
  hit_count?: number
  error?: string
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
  const [draft, setDraft] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/speedrun', { cache: 'no-store' })
      if (!res.ok) return
      const json = (await res.json()) as SpeedrunPayload
      setData({
        active_splits: Array.isArray(json.active_splits) ? json.active_splits.slice(0, 5) : [],
        needs_you: Array.isArray(json.needs_you) ? json.needs_you : [],
        dedupe_stats: json.dedupe_stats ?? { queued: 0, merged: 0, dropped: 0 },
      })
    } catch {
      // Keep previous view on transient network failure.
    }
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
    </main>
  )
}
