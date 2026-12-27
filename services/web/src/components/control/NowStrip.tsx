'use client'
import { useEffect, useState } from 'react'
import { Activity, ArrowRight, CheckCircle2, Layers, ShieldAlert } from 'lucide-react'
import { DevMockBadge, useDevMock } from './DevMockContext'

export interface NowStripProps {
  activeWave?: string
  prodParityLabel?: string
  onJump?: (target: 'decisions' | 'taste') => void
}

export interface ControlPipelineSummary {
  liveHealthy: boolean
  liveLabel: string
  waveLabel: string
  parityLabel: string
  pendingDecisions: number
  ownerUnblockLabel: string
}

export function extractWaveLabel(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const rec = payload as Record<string, unknown>
  const direct = rec.active_wave ?? rec.wave_label ?? rec.wave
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  if (rec.brief && typeof rec.brief === 'object') {
    const brief = rec.brief as Record<string, unknown>
    const nested = brief.active_wave ?? brief.wave_label ?? brief.wave
    if (typeof nested === 'string' && nested.trim()) return nested.trim()
  }
  if (Array.isArray(rec.active_splits) && rec.active_splits.length > 0) {
    const first = rec.active_splits[0]
    if (first && typeof first === 'object') {
      const splitWave = (first as Record<string, unknown>).wave
      if (typeof splitWave === 'string' && splitWave.trim()) return splitWave.trim()
    }
  }
  return null
}

export function summarizeControlPipeline(input: {
  activeWave?: string | null
  prodParityLabel?: string
  healthOk: boolean
  healthStatus?: string | null
  pendingDecisions: number
  decisionsAvailable: boolean
}): ControlPipelineSummary {
  const waveLabel = input.activeWave?.trim() || (input.healthOk ? 'Live' : 'Idle')
  const parityLabel = input.prodParityLabel || (input.healthOk ? 'Live · Synced' : 'Standby')
  const ownerUnblockLabel = !input.decisionsAvailable
    ? 'Backend standby'
    : input.pendingDecisions > 0
      ? `${input.pendingDecisions} pending`
      : 'Clear'
  return {
    liveHealthy: input.healthOk,
    liveLabel: input.healthStatus === 'ok' ? 'Live' : 'Standby',
    waveLabel,
    parityLabel,
    pendingDecisions: Math.max(0, input.pendingDecisions),
    ownerUnblockLabel,
  }
}

function countPendingCards(payload: unknown): number {
  if (!payload || typeof payload !== 'object') return 0
  const rec = payload as Record<string, unknown>
  const cards = Array.isArray(rec.cards)
    ? rec.cards
    : Array.isArray(rec.items)
      ? rec.items
      : []
  return cards.filter((c) => {
    if (!c || typeof c !== 'object') return false
    const status = String((c as Record<string, unknown>).status ?? (c as Record<string, unknown>).decision ?? 'pending').toLowerCase()
    return status === 'pending' || status === 'open' || status === ''
  }).length
}

export function NowStrip({ activeWave, prodParityLabel, onJump }: NowStripProps) {
  const { devMock, fixtures } = useDevMock()
  const [healthOk, setHealthOk] = useState(false)
  const [healthStatus, setHealthStatus] = useState<string | null>(null)
  const [liveWave, setLiveWave] = useState<string | null>(null)
  const [liveParity, setLiveParity] = useState<string | null>(null)
  const [workerLabel, setWorkerLabel] = useState<string | null>(null)
  const [pendingDecisions, setPendingDecisions] = useState(0)
  const [decisionsAvailable, setDecisionsAvailable] = useState(false)

  useEffect(() => {
    if (devMock) return
    let active = true
    const load = () => {
      fetch('/api/v1/health', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!active || !data || typeof data !== 'object') return
          const status = String((data as Record<string, unknown>).status ?? '')
          setHealthOk(status === 'ok')
          setHealthStatus(status)
        })
        .catch(() => {
          if (!active) return
          setHealthOk(false)
          setHealthStatus('offline')
        })

      fetch('/api/v1/ops/brief', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!active || !data) return
          const w = extractWaveLabel(data)
          if (w) setLiveWave(w)
          const brief = (data as Record<string, unknown>).brief
          if (brief && typeof brief === 'object') {
            const h = (brief as Record<string, unknown>).health
            if (typeof h === 'string' && h.trim()) {
              setLiveParity(`Ops · ${h.trim()}`)
            }
          }
        })
        .catch(() => {
          /* keep graceful fallback */
        })

      fetch('/api/v1/speedrun', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!active || !data) return
          const w = extractWaveLabel(data)
          if (w) setLiveWave((prev) => prev || w)
        })
        .catch(() => {
          /* keep graceful fallback */
        })

      fetch('/api/v1/harnesses/agy/status', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!active || !data || typeof data !== 'object') return
          const st = String((data as Record<string, unknown>).status ?? '')
          if (st) setWorkerLabel(`agy: ${st}`)
        })
        .catch(() => {
          if (!active) return
          setWorkerLabel(null)
        })

      fetch('/api/v1/decisions/cards', { cache: 'no-store' })
        .then(async (r) => {
          if (!r.ok) return { ok: false, count: 0 }
          const data = await r.json().catch(() => null)
          return { ok: true, count: countPendingCards(data) }
        })
        .then((res) => {
          if (!active) return
          setDecisionsAvailable(res.ok)
          setPendingDecisions(res.count)
        })
        .catch(() => {
          if (!active) return
          setDecisionsAvailable(false)
          setPendingDecisions(0)
        })
    }

    load()
    const onUpdated = () => load()
    window.addEventListener('hub:decisions-updated', onUpdated)
    return () => {
      active = false
      window.removeEventListener('hub:decisions-updated', onUpdated)
    }
  }, [devMock])

  const summary = devMock
    ? {
        liveHealthy: fixtures.nowStrip.liveHealthy,
        liveLabel: fixtures.nowStrip.liveLabel,
        waveLabel: fixtures.nowStrip.waveLabel,
        parityLabel: fixtures.nowStrip.parityLabel,
        pendingDecisions: fixtures.nowStrip.pendingDecisions,
        ownerUnblockLabel: fixtures.nowStrip.ownerUnblockLabel,
      }
    : summarizeControlPipeline({
        activeWave: activeWave ?? liveWave,
        prodParityLabel: prodParityLabel ?? liveParity ?? undefined,
        healthOk,
        healthStatus,
        pendingDecisions,
        decisionsAvailable,
      })

  const effectiveWorkerLabel = devMock ? fixtures.nowStrip.workerLabel : workerLabel

  const jumpTo = (target: 'decisions' | 'taste') => {
    if (onJump) {
      onJump(target)
      return
    }
    const id = target === 'decisions' ? 'decision-cards' : 'taste-deck'
    const el = document.getElementById(id)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' })
      el.focus({ preventScroll: true })
    }
  }

  return (
    <div
      role="region"
      aria-label="Live Control Pipeline"
      data-testid="now-strip"
      className="flex w-full min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--text)]"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1 font-medium"
          data-testid="now-strip-live-pill"
        >
          <span
            className="inline-block h-2 w-2 rounded-full"
            style={{ backgroundColor: summary.liveHealthy ? 'var(--live)' : 'var(--warn)' }}
            aria-hidden="true"
          />
          <span>{summary.liveLabel}</span>
        </span>

        {devMock && <DevMockBadge />}

        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--raised)] px-2.5 py-1 font-medium">
          <Layers size={12} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="text-[var(--muted)]">Active</span>
          <span className="text-[var(--text)]" data-testid="now-strip-wave-label">{summary.waveLabel}</span>
        </span>

        <ArrowRight size={12} className="hidden shrink-0 text-[var(--muted)] sm:inline" aria-hidden="true" />

        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--raised)] px-2.5 py-1 font-medium">
          <Activity size={12} className="shrink-0 text-[var(--info)]" aria-hidden="true" />
          <span className="text-[var(--muted)]">Parity</span>
          <span className="text-[var(--text)]">{summary.parityLabel}</span>
        </span>

        {effectiveWorkerLabel && (
          <span className="hidden min-w-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--raised)] px-2 py-1 font-mono text-[10.5px] text-[var(--muted)] md:inline-flex">
            {effectiveWorkerLabel}
          </span>
        )}

        <ArrowRight size={12} className="hidden shrink-0 text-[var(--muted)] sm:inline" aria-hidden="true" />

        <button
          type="button"
          onClick={() => jumpTo('decisions')}
          data-testid="now-strip-unblock-pill"
          className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 font-medium transition-colors ${
            summary.pendingDecisions > 0
              ? 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--warn)]'
              : 'border-[var(--border-subtle)] bg-[var(--raised)] text-[var(--text)] hover:border-[var(--border)]'
          }`}
        >
          {summary.pendingDecisions > 0 ? (
            <ShieldAlert size={12} className="shrink-0" aria-hidden="true" />
          ) : (
            <CheckCircle2 size={12} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          )}
          <span>Owner Unblock</span>
          <span
            className="rounded-full bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--text)]"
            data-testid="now-strip-pending-count"
          >
            {summary.pendingDecisions}
          </span>
        </button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => jumpTo('taste')}
          className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
        >
          Taste Deck
        </button>
        <button
          type="button"
          onClick={() => jumpTo('decisions')}
          className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
        >
          Decision Cards
        </button>
      </div>
    </div>
  )
}
