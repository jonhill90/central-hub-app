'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronRight, Inbox, Sparkles } from 'lucide-react'
import { DevMockBadge, useDevMock, type DevMockSignal, type SignalCategory } from './DevMockContext'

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

function mapLivePayloadsToSignals(input: {
  cardsPayload: unknown
  briefPayload: unknown
  speedrunPayload: unknown
}): CockpitSignal[] {
  const out: CockpitSignal[] = []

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
        href: '/studio',
        source: 'live',
      })
    })
  }

  return out
}

export function SignalFirstHome({ initialSignals }: { initialSignals?: readonly CockpitSignal[] }) {
  const { devMock, fixtures } = useDevMock()
  const [liveSignals, setLiveSignals] = useState<CockpitSignal[]>(initialSignals ? [...initialSignals] : [])
  const [loading, setLoading] = useState(!initialSignals)
  const [noiseOpen, setNoiseOpen] = useState(false)

  useEffect(() => {
    if (devMock || initialSignals) {
      setLoading(false)
      return
    }
    let active = true
    const load = async () => {
      const fetchJson = async (url: string) => {
        try {
          const r = await fetch(url, { cache: 'no-store' })
          return r.ok ? await r.json().catch(() => null) : null
        } catch {
          return null
        }
      }
      const [cardsPayload, briefPayload, speedrunPayload] = await Promise.all([
        fetchJson('/api/v1/decisions/cards'),
        fetchJson('/api/v1/ops/brief'),
        fetchJson('/api/v1/speedrun'),
      ])
      if (!active) return
      setLiveSignals(mapLivePayloadsToSignals({ cardsPayload, briefPayload, speedrunPayload }))
      setLoading(false)
    }

    void load()
    const onUpdated = () => void load()
    window.addEventListener('hub:decisions-updated', onUpdated)
    return () => {
      active = false
      window.removeEventListener('hub:decisions-updated', onUpdated)
    }
  }, [devMock, initialSignals])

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
          <Link href="/studio" className="sfh-quick-link">Studio</Link>
          <Link href="/agents" className="sfh-quick-link">Agents</Link>
          <Link href="/connect" className="sfh-quick-link">Packs</Link>
          <Link href="/chat" className="sfh-quick-link">Chat</Link>
        </div>
      </div>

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
