'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AlertTriangle, ChevronDown, ChevronRight, Inbox, Radar, RefreshCw, Sparkles } from 'lucide-react'
import { DevMockBadge, useDevMock, type DevMockSignal, type SignalCategory } from './DevMockContext'
import { XSignalRadarWidget } from '../XSignalRadarWidget'

export const MAX_TOP_SIGNALS = 5

export type CockpitSignal = DevMockSignal

export function partitionSignals(
  items: readonly CockpitSignal[],
  limit = MAX_TOP_SIGNALS,
): { signals: CockpitSignal[]; noise: CockpitSignal[] } {
  const safeLimit = Math.max(0, Math.min(limit, MAX_TOP_SIGNALS))
  const sorted = [...items].sort((a, b) => {
    const aNeeds = a.status === 'needs_you' ? 0 : 1
    const bNeeds = b.status === 'needs_you' ? 0 : 1
    if (aNeeds !== bNeeds) return aNeeds - bNeeds
    return a.priority - b.priority
  })
  return {
    signals: sorted.slice(0, safeLimit),
    noise: sorted.slice(safeLimit),
  }
}

const CATEGORY_LABELS: Record<SignalCategory, string> = {
  decision: 'Decision',
  live: 'Live',
  agent: 'Agent',
  pack: 'Pack',
  route: 'Route',
}

function normalizeSignalCategory(raw: unknown): SignalCategory {
  const s = String(raw ?? '').toLowerCase()
  if (s === 'decision' || s === 'approval' || s === 'ask') return 'decision'
  if (s === 'agent' || s === 'worker') return 'agent'
  if (s === 'pack' || s === 'connector' || s === 'integration') return 'pack'
  if (s === 'route' || s === 'page') return 'route'
  return 'live'
}

export function mapLivePayloadsToSignals(input: {
  workbenchSignalsPayload?: unknown
  cardsPayload: unknown
  briefPayload: unknown
  speedrunPayload: unknown
}): CockpitSignal[] {
  const out: CockpitSignal[] = []

  if (input.workbenchSignalsPayload && typeof input.workbenchSignalsPayload === 'object') {
    const rec = input.workbenchSignalsPayload as Record<string, unknown>
    const resultRec = rec.result && typeof rec.result === 'object' ? (rec.result as Record<string, unknown>) : null
    const wbSignals = Array.isArray(rec.signals)
      ? rec.signals
      : Array.isArray(rec.items)
        ? rec.items
        : resultRec && Array.isArray(resultRec.signals)
          ? resultRec.signals
          : resultRec && Array.isArray(resultRec.items)
            ? resultRec.items
            : []
    wbSignals.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return
      const s = raw as Record<string, unknown>
      const statusRaw = String(s.status ?? 'active').toLowerCase()
      const status: CockpitSignal['status'] =
        statusRaw === 'needs_you' || statusRaw === 'blocked' || statusRaw === 'pending'
          ? 'needs_you'
          : statusRaw === 'backlog' || statusRaw === 'triaged' || statusRaw === 'archived'
            ? 'backlog'
            : 'active'
      const prioRaw = typeof s.priority === 'number' && Number.isFinite(s.priority)
        ? s.priority
        : status === 'needs_you'
          ? 5 + idx
          : 12 + idx
      const hrefRaw = typeof s.href === 'string' && s.href.startsWith('/') ? s.href : '/signals'
      out.push({
        id: `wb-${String(s.id ?? s.signal_id ?? idx)}`,
        title: String(s.title ?? s.name ?? s.label ?? `Signal ${idx + 1}`),
        summary: String(s.summary ?? s.detail ?? s.description ?? 'Workbench signal'),
        category: normalizeSignalCategory(s.category ?? s.kind),
        status,
        priority: prioRaw,
        href: hrefRaw,
        source: 'live',
      })
    })
  }

  if (input.cardsPayload && typeof input.cardsPayload === 'object') {
    const rec = input.cardsPayload as Record<string, unknown>
    const cards = Array.isArray(rec.cards)
      ? rec.cards
      : Array.isArray(rec.items)
        ? rec.items
        : []
    cards.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return
      const c = raw as Record<string, unknown>
      const status = String(c.status ?? c.decision ?? 'pending').toLowerCase()
      const isPending = status === 'pending' || status === 'open' || status === ''
      out.push({
        id: `card-${String(c.id ?? idx)}`,
        title: String(c.title ?? c.prompt ?? `Decision Card ${idx + 1}`),
        summary: String(c.summary ?? c.context ?? (isPending ? 'Waiting for owner decision' : `Status: ${status}`)),
        category: 'decision',
        status: isPending ? 'needs_you' : 'backlog',
        priority: isPending ? idx : 50 + idx,
        href: '#decision-cards',
        source: 'live',
      })
    })
  }

  if (input.briefPayload && typeof input.briefPayload === 'object') {
    const rec = input.briefPayload as Record<string, unknown>
    if (typeof rec.decision_needed === 'string' && rec.decision_needed.trim()) {
      out.push({
        id: 'brief-decision',
        title: 'Ops brief decision requested',
        summary: rec.decision_needed.trim(),
        category: 'decision',
        status: 'needs_you',
        priority: 10,
        href: '/operations/approvals',
        source: 'live',
      })
    }
    const items = Array.isArray(rec.items) ? rec.items : []
    items.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return
      const item = raw as Record<string, unknown>
      out.push({
        id: `brief-item-${String(item.id ?? idx)}`,
        title: String(item.title ?? item.label ?? item.name ?? `Ops item ${idx + 1}`),
        summary: String(item.summary ?? item.detail ?? 'Live ops brief item'),
        category: 'live',
        status: 'active',
        priority: 20 + idx,
        href: '/operations/approvals',
        source: 'live',
      })
    })
  }

  if (input.speedrunPayload && typeof input.speedrunPayload === 'object') {
    const rec = input.speedrunPayload as Record<string, unknown>
    const splits = Array.isArray(rec.active_splits) ? rec.active_splits : []
    splits.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return
      const s = raw as Record<string, unknown>
      out.push({
        id: `split-${String(s.id ?? idx)}`,
        title: String(s.title ?? s.name ?? `Active split ${idx + 1}`),
        summary: String(s.status ?? s.summary ?? 'In-flight live track'),
        category: 'live',
        status: 'active',
        priority: 15 + idx,
        href: '/speedrun',
        source: 'live',
      })
    })
  }

  return out
}

export interface SignalSourceError {
  source: string
  url: string
  reason: string
}

export function formatSourceErrorSummary(errors: readonly SignalSourceError[]): string {
  return errors.map((e) => `${e.source}: ${e.reason}`).join(' · ')
}

export function SignalFirstHome({
  initialSignals,
  initialErrors,
}: {
  initialSignals?: readonly CockpitSignal[]
  initialErrors?: readonly SignalSourceError[]
}) {
  const { devMock, fixtures } = useDevMock()
  const [liveSignals, setLiveSignals] = useState<CockpitSignal[]>(initialSignals ? [...initialSignals] : [])
  const [sourceErrors, setSourceErrors] = useState<SignalSourceError[]>(initialErrors ? [...initialErrors] : [])
  const [loading, setLoading] = useState(!initialSignals)
  const [refreshing, setRefreshing] = useState(false)
  const [noiseOpen, setNoiseOpen] = useState(false)
  const [radarOpen, setRadarOpen] = useState(false)

  const loadSignals = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true)
    const errors: SignalSourceError[] = []
    const fetchJson = async (source: string, url: string) => {
      try {
        const r = await fetch(url, { cache: 'no-store' })
        if (!r.ok) {
          errors.push({ source, url, reason: `HTTP ${r.status}` })
          return null
        }
        return await r.json().catch(() => {
          errors.push({ source, url, reason: 'invalid JSON' })
          return null
        })
      } catch {
        errors.push({ source, url, reason: 'network unreachable' })
        return null
      }
    }
    const [workbenchSignalsPayload, cardsPayload, briefPayload, speedrunPayload] = await Promise.all([
      fetchJson('workbench signals', '/api/v1/workbench/signals'),
      fetchJson('decision cards', '/api/v1/decisions/cards'),
      fetchJson('ops brief', '/api/v1/ops/brief'),
      fetchJson('speedrun', '/api/v1/speedrun'),
    ])
    setLiveSignals(
      mapLivePayloadsToSignals({
        workbenchSignalsPayload,
        cardsPayload,
        briefPayload,
        speedrunPayload,
      }),
    )
    setSourceErrors(errors)
    setLoading(false)
    setRefreshing(false)
  }, [])

  useEffect(() => {
    if (devMock || initialSignals) {
      setLoading(false)
      return
    }
    let active = true
    const run = async () => {
      if (!active) return
      await loadSignals(false)
    }
    void run()
    const onUpdated = () => {
      if (active) void loadSignals(false)
    }
    window.addEventListener('hub:decisions-updated', onUpdated)
    return () => {
      active = false
      window.removeEventListener('hub:decisions-updated', onUpdated)
    }
  }, [devMock, initialSignals, loadSignals])

  const allItems = devMock ? fixtures.signals : liveSignals
  const { signals, noise } = partitionSignals(allItems, MAX_TOP_SIGNALS)

  return (
    <section
      id="signal-first-home"
      aria-label="Where We Are — Signal-First Cockpit"
      data-testid="signal-first-home"
      className="sfh-panel"
    >
      <div className="sfh-head">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Sparkles size={14} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <h2 className="m-0 text-sm font-semibold tracking-tight text-[var(--text)]">Where We Are</h2>
          <span className="sfh-count" data-testid="signal-count-badge">
            {signals.length} / {MAX_TOP_SIGNALS} Signals
          </span>
          {devMock && <DevMockBadge />}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!devMock && (
            <button
              type="button"
              className="sfh-quick-link inline-flex cursor-pointer items-center gap-1 border border-[var(--border)] bg-transparent disabled:opacity-50"
              data-testid="signal-refresh-btn"
              aria-label="Refresh signals"
              disabled={refreshing || loading}
              onClick={() => void loadSignals(true)}
            >
              <RefreshCw
                size={11}
                className={refreshing ? 'animate-spin' : undefined}
                aria-hidden="true"
              />
              <span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
            </button>
          )}
          <Link href="/studio" className="sfh-quick-link">Studio</Link>
          <Link href="/agents" className="sfh-quick-link">Agents</Link>
          <Link href="/connect/systems" className="sfh-quick-link">Integrations</Link>
          <Link href="/chat" className="sfh-quick-link">Chat</Link>
          <button
            type="button"
            className="sfh-quick-link inline-flex cursor-pointer items-center gap-1 border border-[var(--border)] bg-transparent"
            aria-expanded={radarOpen}
            data-testid="sfh-x-radar-toggle"
            onClick={() => setRadarOpen((prev) => !prev)}
          >
            <Radar size={11} aria-hidden="true" />
            <span>X Radar</span>
          </button>
        </div>
      </div>

      {!devMock && sourceErrors.length > 0 && (
        <div
          role="alert"
          data-testid="signal-source-errors"
          className="flex items-start gap-2 rounded-md border border-[var(--warn)] bg-[var(--warn-bg)] px-3 py-2 text-xs text-[var(--text)]"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[var(--warn)]" aria-hidden="true" />
          <span>
            <strong>Source fetch issue:</strong> {formatSourceErrorSummary(sourceErrors)}
          </span>
        </div>
      )}

      {loading && !devMock ? (
        <div className="sfh-empty">Loading live signals…</div>
      ) : signals.length === 0 ? (
        <div className="sfh-empty" data-testid="signal-empty-state">
          <span>No active signals reported by live endpoints right now.</span>
          <span className="text-[var(--muted)]">Toggle <strong>Dev Mock</strong> in the top bar to preview sample signals.</span>
        </div>
      ) : (
        <div className="sfh-grid" data-testid="signal-first-list">
          {signals.map((sig) => (
            <Link
              key={sig.id}
              href={sig.href}
              data-testid="signal-card"
              className={`sfh-card${sig.status === 'needs_you' ? ' is-needs-you' : ''}`}
            >
              <div className="sfh-card-top">
                <span className={`sfh-cat sfh-cat-${sig.category}`}>
                  {CATEGORY_LABELS[sig.category]}
                </span>
                <span className={`sfh-status sfh-status-${sig.status}`}>
                  {sig.status === 'needs_you' ? 'Needs You' : sig.status}
                </span>
              </div>
              <div className="sfh-card-title">{sig.title}</div>
              <div className="sfh-card-summary">{sig.summary}</div>
            </Link>
          ))}
        </div>
      )}

      {radarOpen && (
        <div id="x-signal-radar" className="mt-2">
          <XSignalRadarWidget title="X Signal Radar" compact />
        </div>
      )}

      {noise.length > 0 && (
        <div id="noise-backlog" className="sfh-noise" data-testid="noise-backlog-drawer">
          <button
            type="button"
            className="sfh-noise-toggle"
            aria-expanded={noiseOpen}
            onClick={() => setNoiseOpen((prev) => !prev)}
            data-testid="noise-drawer-toggle"
          >
            {noiseOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
            <Inbox size={13} aria-hidden="true" />
            <span>Noise / Backlog ({noise.length})</span>
          </button>
          {noiseOpen && (
            <ul className="sfh-noise-list" data-testid="noise-drawer-list">
              {noise.map((item) => (
                <li key={item.id}>
                  <Link href={item.href} className="sfh-noise-item">
                    <span className="sfh-noise-title">{item.title}</span>
                    <span className="sfh-noise-meta">{CATEGORY_LABELS[item.category]}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
