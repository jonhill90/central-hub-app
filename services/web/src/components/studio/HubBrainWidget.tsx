'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Brain,
  CheckCircle2,
  GitCommit,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react'

export interface BrainSearchHit {
  doc_id: string
  source_repo: string
  rel_path: string
  title: string
  doc_type: string
  snippet: string
  score: number
}

export interface BrainStats {
  total_docs: number
  embedded_docs: number
  mode: string
  last_indexed_at: string | null
}

interface RadarExpiredItem {
  doc_id?: string
  source?: string
  rel_path?: string
  field?: string
  date?: string
  days_overdue?: number
}

interface RadarStaleSha {
  doc_id?: string
  source?: string
  rel_path?: string
  repo?: string
  mentioned_sha?: string
  live_head?: string
}

interface RadarProposedAdr {
  doc_id?: string
  source?: string
  rel_path?: string
  title?: string
  status?: string
}

interface RadarContradiction {
  id?: string
  statuses?: Record<string, string[]>
}

interface NormalizedRadar {
  expired: RadarExpiredItem[]
  staleShas: RadarStaleSha[]
  proposedAdrs: RadarProposedAdr[]
  contradictions: RadarContradiction[]
  totalIssues: number
  totalScanned: number | null
}

const STARTER_CHIPS = ['Trust Ledger', 'MCP routes', 'D-0037'] as const

export function brainHitHref(hit: Pick<BrainSearchHit, 'doc_type' | 'title' | 'rel_path'>): string {
  const t = (hit.doc_type || '').toLowerCase()
  if (t === 'adr' || t === 'spec' || t === 'note' || t === 'doc' || t === 'handbook') {
    return '/facts'
  }
  if (t === 'ledger' || t === 'config' || t === 'infra') {
    return '/systems'
  }
  const q = encodeURIComponent(hit.title || hit.rel_path || '')
  return q ? `/studio?q=${q}` : '/studio'
}

export function normalizeBrainHits(payload: unknown): {
  hits: BrainSearchHit[]
  mode: string
  elapsedMs: number
} {
  if (!payload || typeof payload !== 'object') {
    return { hits: [], mode: 'fts5', elapsedMs: 0 }
  }
  const rec = payload as Record<string, unknown>
  const rawList = Array.isArray(rec.hits)
    ? rec.hits
    : Array.isArray(rec.results)
      ? rec.results
      : []
  const hits: BrainSearchHit[] = rawList
    .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
    .map((x, idx) => ({
      doc_id: String(x.doc_id ?? `hit-${idx}`),
      source_repo: String(x.source_repo ?? x.source ?? 'hub'),
      rel_path: String(x.rel_path ?? ''),
      title: String(x.title ?? x.rel_path ?? 'Untitled'),
      doc_type: String(x.doc_type ?? 'doc'),
      snippet: String(x.snippet ?? ''),
      score: typeof x.score === 'number' && Number.isFinite(x.score) ? x.score : 0,
    }))
  const mode = typeof rec.mode === 'string' && rec.mode.trim() ? rec.mode.trim() : 'fts5'
  const rawElapsed =
    typeof rec.elapsed_ms === 'number'
      ? rec.elapsed_ms
      : typeof rec.latency_ms === 'number'
        ? rec.latency_ms
        : 0
  return { hits, mode, elapsedMs: Number.isFinite(rawElapsed) ? rawElapsed : 0 }
}

function normalizeRadar(payload: unknown): NormalizedRadar {
  if (!payload || typeof payload !== 'object') {
    return { expired: [], staleShas: [], proposedAdrs: [], contradictions: [], totalIssues: 0, totalScanned: null }
  }
  const rec = payload as Record<string, unknown>
  const expired = Array.isArray(rec.expired_ledger_items)
    ? (rec.expired_ledger_items as RadarExpiredItem[])
    : []
  const staleShas = Array.isArray(rec.stale_shas) ? (rec.stale_shas as RadarStaleSha[]) : []
  const proposedAdrs = Array.isArray(rec.proposed_adrs)
    ? (rec.proposed_adrs as RadarProposedAdr[])
    : []
  const contradictions = Array.isArray(rec.contradictions)
    ? (rec.contradictions as RadarContradiction[])
    : []
  const summary =
    rec.summary && typeof rec.summary === 'object' ? (rec.summary as Record<string, unknown>) : null
  const totalScanned =
    summary && typeof summary.total_docs_scanned === 'number' ? summary.total_docs_scanned : null
  const totalIssues = expired.length + staleShas.length + contradictions.length
  return { expired, staleShas, proposedAdrs, contradictions, totalIssues, totalScanned }
}

export function HubBrainWidget({ title = 'Hub-Brain Recall & Radar' }: { title?: string }) {
  const [tab, setTab] = useState<'recall' | 'radar'>('recall')
  const [stats, setStats] = useState<BrainStats | null>(null)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<BrainSearchHit[]>([])
  const [searchMode, setSearchMode] = useState<string>('fts5')
  const [elapsedMs, setElapsedMs] = useState<number>(0)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)

  const [radar, setRadar] = useState<NormalizedRadar | null>(null)
  const [radarLoading, setRadarLoading] = useState(false)
  const [radarError, setRadarError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const loadStats = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/brain/stats', { cache: 'no-store' })
      if (!res.ok) return
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!body) return
      setStats({
        total_docs: typeof body.total_docs === 'number' ? body.total_docs : 0,
        embedded_docs: typeof body.embedded_docs === 'number' ? body.embedded_docs : 0,
        mode: typeof body.mode === 'string' && body.mode.trim() ? body.mode : 'fts5',
        last_indexed_at: typeof body.last_indexed_at === 'string' ? body.last_indexed_at : null,
      })
    } catch {
      /* keep silent fallback when brain index is unconfigured */
    }
  }, [])

  const loadRadar = useCallback(async () => {
    setRadarLoading(true)
    setRadarError(null)
    try {
      const res = await fetch('/api/v1/brain/radar', { cache: 'no-store' })
      if (!res.ok) {
        setRadarError(`Radar unavailable (HTTP ${res.status})`)
        setRadar(null)
        return
      }
      const body = await res.json().catch(() => null)
      setRadar(normalizeRadar(body))
    } catch {
      setRadarError('Unable to reach /api/v1/brain/radar')
      setRadar(null)
    } finally {
      setRadarLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadStats()
  }, [loadStats])

  useEffect(() => {
    if (tab === 'radar' && !radar && !radarLoading) {
      void loadRadar()
    }
  }, [tab, radar, radarLoading, loadRadar])

  useEffect(() => {
    const trimmed = query.trim()
    abortRef.current?.abort()
    if (trimmed.length < 2) {
      setHits([])
      setSearchError(null)
      setSearching(false)
      return
    }
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const timer = window.setTimeout(async () => {
      setSearching(true)
      setSearchError(null)
      try {
        const res = await fetch(
          `/api/v1/brain/search?q=${encodeURIComponent(trimmed)}&limit=8`,
          { cache: 'no-store', signal: ctrl.signal },
        )
        if (!res.ok) {
          setHits([])
          setSearchError(`Search unavailable (HTTP ${res.status})`)
          return
        }
        const body = await res.json().catch(() => null)
        const parsed = normalizeBrainHits(body)
        setHits(parsed.hits)
        setSearchMode(parsed.mode)
        setElapsedMs(parsed.elapsedMs)
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return
        setHits([])
        setSearchError('Unable to reach /api/v1/brain/search')
      } finally {
        if (!ctrl.signal.aborted) setSearching(false)
      }
    }, 180)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [query])

  return (
    <section
      className="hub-card"
      data-testid="hub-brain-widget"
      aria-label={title}
    >
      <div className="hub-card-head flex-wrap gap-2">
        <span className="hub-card-title">
          <Brain size={14} className="text-[var(--accent)]" aria-hidden="true" />
          <span>{title}</span>
          <span
            className="rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted)]"
            data-testid="hub-brain-stats-badge"
          >
            {stats ? `${stats.total_docs.toLocaleString()} docs · ${stats.mode}` : 'brain · standby'}
          </span>
        </span>
        <div className="flex items-center gap-1" role="tablist" aria-label="Hub-Brain views">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'recall'}
            data-testid="hub-brain-tab-recall"
            className={`hub-chip-btn${tab === 'recall' ? ' active' : ''}`}
            onClick={() => setTab('recall')}
          >
            Semantic Recall
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'radar'}
            data-testid="hub-brain-tab-radar"
            className={`hub-chip-btn${tab === 'radar' ? ' active' : ''}`}
            onClick={() => setTab('radar')}
          >
            Staleness Radar
          </button>
        </div>
      </div>

      {tab === 'recall' ? (
        <div className="flex flex-col gap-3 p-3.5" data-testid="hub-brain-recall-panel">
          <div className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-2.5 py-1.5">
            <Search size={13} className="shrink-0 text-[var(--muted)]" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search specs, ADRs, ledger, runbooks…"
              aria-label="Search Hub-Brain"
              data-testid="hub-brain-search-input"
              className="w-full border-0 bg-transparent text-xs text-[var(--text)] outline-none placeholder:text-[var(--muted)]"
            />
            {searching && (
              <RefreshCw size={12} className="shrink-0 animate-spin text-[var(--muted)]" aria-hidden="true" />
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-[var(--muted)]">Try:</span>
            {STARTER_CHIPS.map((chip) => (
              <button
                key={chip}
                type="button"
                className="hub-chip-btn"
                data-testid={`hub-brain-chip-${chip.toLowerCase().replace(/\s+/g, '-')}`}
                onClick={() => setQuery(chip)}
              >
                {chip}
              </button>
            ))}
            {query.trim().length >= 2 && !searching && !searchError && (
              <span className="ml-auto font-mono text-[10px] text-[var(--muted)]">
                {hits.length} hits · {searchMode} · {elapsedMs.toFixed(1)}ms
              </span>
            )}
          </div>

          {searchError && (
            <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--warn)]" role="status">
              {searchError}
            </div>
          )}

          {!searchError && query.trim().length >= 2 && !searching && hits.length === 0 && (
            <div className="py-4 text-center text-xs text-[var(--muted)]">
              No matching documents in Hub-Brain for &ldquo;{query.trim()}&rdquo;.
            </div>
          )}

          {hits.length > 0 && (
            <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="hub-brain-hit-list">
              {hits.map((hit) => (
                <li key={hit.doc_id}>
                  <Link
                    href={brainHitHref(hit)}
                    className="block rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 no-underline transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--raised)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate text-xs font-semibold text-[var(--text)]">
                        {hit.title}
                      </span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="rounded-full border border-[var(--border)] bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] uppercase text-[var(--muted)]">
                          {hit.doc_type}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--accent)]">
                          {hit.score.toFixed(4)}
                        </span>
                      </div>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[10.5px] text-[var(--muted)]">
                      {hit.source_repo} / {hit.rel_path}
                    </div>
                    {hit.snippet && (
                      <p className="mb-0 mt-1 line-clamp-2 text-[11px] leading-snug text-[var(--muted)]">
                        {hit.snippet}
                      </p>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3 p-3.5" data-testid="hub-brain-radar-panel">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-[var(--muted)]">
              {radar && radar.totalScanned !== null
                ? `Scanned ${radar.totalScanned.toLocaleString()} indexed docs`
                : 'Checks stale SHAs, expired ledger entries, and ADR conflicts'}
            </span>
            <button
              type="button"
              className="hub-chip-btn"
              onClick={() => void loadRadar()}
              disabled={radarLoading}
              data-testid="hub-brain-radar-refresh"
            >
              <RefreshCw size={11} className={radarLoading ? 'animate-spin' : undefined} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>

          {radarError && (
            <div className="rounded-md border border-[var(--border)] bg-[var(--bg-subtle)] px-3 py-2 text-xs text-[var(--warn)]" role="status">
              {radarError}
            </div>
          )}

          {radarLoading && !radar && (
            <div className="py-4 text-center text-xs text-[var(--muted)]" role="status">
              Scanning index for staleness and contradictions…
            </div>
          )}

          {radar && radar.totalIssues === 0 && radar.proposedAdrs.length === 0 && (
            radar.totalScanned === 0 ? (
              <div
                className="flex items-center gap-2 rounded-md border border-[var(--border)] bg-[var(--warn-bg)] px-3 py-2.5 text-xs font-medium text-[var(--warn)]"
                data-testid="hub-brain-radar-not-indexed"
              >
                <AlertTriangle size={14} aria-hidden="true" />
                <span>Not indexed yet</span>
              </div>
            ) : (
              <div
                className="flex items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--accent-soft)] px-3 py-2.5 text-xs font-medium text-[var(--accent)]"
                data-testid="hub-brain-radar-clean"
              >
                <CheckCircle2 size={14} aria-hidden="true" />
                <span>No staleness or contradictions detected</span>
              </div>
            )
          )}

          {radar && radar.contradictions.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--danger)]">
                <ShieldAlert size={12} aria-hidden="true" />
                <span>Conflicting ADRs / Specs ({radar.contradictions.length})</span>
              </div>
              {radar.contradictions.map((c, idx) => (
                <div
                  key={`${c.id ?? 'conflict'}-${idx}`}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-2 text-xs"
                >
                  <div className="font-mono font-semibold text-[var(--text)]">{c.id ?? 'Unknown ID'}</div>
                  <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                    {c.statuses ? Object.keys(c.statuses).join(' vs ') : 'Multiple conflicting statuses'}
                  </div>
                </div>
              ))}
            </div>
          )}

          {radar && radar.expired.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--warn)]">
                <AlertTriangle size={12} aria-hidden="true" />
                <span>Expired Ledger Entries ({radar.expired.length})</span>
              </div>
              {radar.expired.slice(0, 8).map((item, idx) => (
                <div
                  key={`${item.doc_id ?? 'exp'}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px]"
                >
                  <span className="truncate font-mono text-[var(--text)]">{item.rel_path ?? item.doc_id}</span>
                  <span className="shrink-0 font-mono text-[var(--warn)]">
                    {item.date ?? 'expired'}{typeof item.days_overdue === 'number' ? ` (${item.days_overdue}d)` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}

          {radar && radar.staleShas.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-[var(--warn)]">
                <GitCommit size={12} aria-hidden="true" />
                <span>Stale SHAs ({radar.staleShas.length})</span>
              </div>
              {radar.staleShas.slice(0, 8).map((item, idx) => (
                <div
                  key={`${item.doc_id ?? 'sha'}-${idx}`}
                  className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px]"
                >
                  <div className="truncate font-mono text-[var(--text)]">{item.rel_path ?? item.doc_id}</div>
                  <div className="font-mono text-[10px] text-[var(--muted)]">
                    {item.repo}: {item.mentioned_sha} → live {item.live_head}
                  </div>
                </div>
              ))}
            </div>
          )}

          {radar && radar.proposedAdrs.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
                Proposed ADRs ({radar.proposedAdrs.length})
              </div>
              {radar.proposedAdrs.slice(0, 6).map((item, idx) => (
                <div
                  key={`${item.doc_id ?? 'adr'}-${idx}`}
                  className="flex items-center justify-between gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px]"
                >
                  <span className="truncate text-[var(--text)]">{item.title ?? item.rel_path}</span>
                  <span className="shrink-0 rounded-full border border-[var(--border)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--muted)]">
                    {item.status ?? 'proposed'}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
