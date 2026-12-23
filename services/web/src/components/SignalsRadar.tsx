'use client'
import { useCallback, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookmarkCheck,
  CheckCircle2,
  ExternalLink,
  Filter,
  Plus,
  Radar,
  RefreshCw,
  Rss,
  Search,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react'
import { ExecutionGraphView } from './ExecutionGraphView'
import { PageViewSwitcher, usePageView, type PageViewTab } from './PageViewSwitcher'
import { sentence } from './workbench-api'
import {
  MAX_ACTIVE_SIGNALS,
  canPromoteToActiveSignal,
  createPromotionSlotGuard,
  mapSignalItemsToGraph,
} from '@/lib/executionGraph'
import {
  DEFAULT_SIGNAL_CATALOG,
  SIGNALS_API,
  SIGNALS_FETCH_DEFAULT,
  SIGNALS_INGEST_API,
  SIGNALS_SOURCES_API,
  SIGNAL_FILTER_CATEGORIES,
  SIGNAL_FILTER_STATUSES,
  SIGNAL_SOURCE_KINDS,
  safeSignalHref,
  signalPath,
  signalSourcePath,
  type SignalFilterStatus,
  type SignalIngestResult,
  type SignalItem,
  type SignalSource,
  type SignalSourceKind,
  type SignalSourcesListResult,
  type SignalStatus,
  type SignalTriageResult,
  type SignalsListResult,
  type SignalsView,
} from '@/lib/signals'

import { parseSignalsTab, type SignalsTab } from '@/lib/page-views'
export { parseSignalsTab, type SignalsTab }

interface ActionResult<T> {
  ok: boolean
  status: number
  result?: T
  error?: string
}

async function requestJson<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<ActionResult<T>> {
  try {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (method !== 'GET') headers['X-Central-Hub-Action'] = '1'
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const payload = (await res.json().catch(() => ({}))) as Record<string, unknown>
    if (res.ok && payload.ok === true) {
      return { ok: true, status: res.status, result: payload.result as T }
    }
    return {
      ok: false,
      status: res.status,
      error: typeof payload.error === 'string' ? payload.error : 'the signals request could not be completed',
    }
  } catch {
    return { ok: false, status: 0, error: 'the app could not be reached' }
  }
}

function statusDisplayLabel(status: SignalStatus | SignalFilterStatus): string {
  if (status === 'all') return 'All'
  if (status === 'saved' || status === 'triaged') return 'Triaged'
  if (status === 'promoted') return 'Promoted'
  if (status === 'dismissed') return 'Dismissed'
  return 'New'
}

function matchesStatusFilter(itemStatus: SignalStatus, filter: SignalFilterStatus): boolean {
  if (filter === 'all') return true
  if (filter === 'triaged') return itemStatus === 'saved'
  return itemStatus === filter
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Unscheduled'
  return iso.replace('T', ' ').slice(0, 16) + (iso.endsWith('Z') ? ' UTC' : '')
}

export function SignalsRadar({
  initialView,
  initialTab = 'feed',
}: {
  initialView: SignalsView
  initialTab?: SignalsTab
}) {
  const [activeTab, selectTab] = usePageView<SignalsTab>(initialTab, parseSignalsTab, 'feed')
  const viewState = initialView.state
  const [signals, setSignals] = useState<SignalItem[]>(() => initialView.list?.signals ?? [])
  const [countsByStatus, setCountsByStatus] = useState<Record<SignalStatus, number>>(
    () => initialView.list?.counts_by_status ?? { new: 0, saved: 0, dismissed: 0, promoted: 0 },
  )
  const [sources, setSources] = useState<SignalSource[]>(() => initialView.sources?.sources ?? [])
  const [bannerNote, setBannerNote] = useState<string | null>(initialView.note)
  const [flashNotice, setFlashNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)

  const [categoryFilter, setCategoryFilter] = useState<string>('all')
  const [statusFilter, setStatusFilter] = useState<SignalFilterStatus>('all')
  const [sourceFilter, setSourceFilter] = useState<string>('all')
  const [queryInput, setQueryInput] = useState<string>('')

  const [indexRagOnIngest, setIndexRagOnIngest] = useState<boolean>(false)
  const [busyKeys, setBusyKeys] = useState<Record<string, boolean>>({})

  // Add Source form state
  const [newSourceId, setNewSourceId] = useState<string>('')
  const [newSourceName, setNewSourceName] = useState<string>('')
  const [newSourceKind, setNewSourceKind] = useState<SignalSourceKind>('rss')
  const [newSourceCategory, setNewSourceCategory] = useState<string>('ai-research')
  const [newSourceUrl, setNewSourceUrl] = useState<string>('')

  // Synchronous double-click / concurrent action lock + atomic WIP promotion slot reservation + coalesced refresh state
  const inFlightRef = useRef<Set<string>>(new Set())
  const promotionGuardRef = useRef(createPromotionSlotGuard(MAX_ACTIVE_SIGNALS))
  const countsByStatusRef = useRef<Record<SignalStatus, number>>(countsByStatus)
  countsByStatusRef.current = countsByStatus
  const signalsEpochRef = useRef<number>(0)
  const activeTriageCountRef = useRef<number>(0)
  const refreshQueuedRef = useRef<boolean>(false)
  const latestFilterRef = useRef<{
    category: string
    status: SignalFilterStatus
    sourceId: string
    q: string
  }>({ category: 'all', status: 'all', sourceId: 'all', q: '' })

  const lockKey = useCallback((key: string): boolean => {
    if (inFlightRef.current.has(key)) return false
    inFlightRef.current.add(key)
    setBusyKeys((prev) => ({ ...prev, [key]: true }))
    return true
  }, [])

  const unlockKey = useCallback((key: string) => {
    inFlightRef.current.delete(key)
    setBusyKeys((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const isLive = viewState === 'on'
  const canMutate = isLive && initialView.canWrite

  const liveGraph = useMemo(
    () => (isLive ? mapSignalItemsToGraph(signals, MAX_ACTIVE_SIGNALS, countsByStatus.promoted) : null),
    [isLive, signals, countsByStatus.promoted],
  )

  const tabs: readonly PageViewTab<SignalsTab>[] = useMemo(
    () => [
      { id: 'feed', label: 'Signal Feed & Triage', badge: isLive ? signals.length : 0 },
      {
        id: 'graph',
        label: 'Execution Graph',
        badge: `${isLive ? countsByStatus.promoted : 0}/${MAX_ACTIVE_SIGNALS}`,
      },
      { id: 'sources', label: 'Feed Sources', badge: isLive ? sources.length : DEFAULT_SIGNAL_CATALOG.length },
    ],
    [isLive, signals.length, countsByStatus.promoted, sources.length],
  )

  const categoryOptions = useMemo(() => {
    const ordered: string[] = [...SIGNAL_FILTER_CATEGORIES]
    const seen = new Set<string>(ordered)
    for (const s of sources) {
      if (s.category && !seen.has(s.category)) {
        seen.add(s.category)
        ordered.push(s.category)
      }
    }
    for (const item of signals) {
      if (item.category && !seen.has(item.category)) {
        seen.add(item.category)
        ordered.push(item.category)
      }
    }
    return ordered
  }, [sources, signals])

  const sourceMap = useMemo(() => {
    const map = new Map<string, SignalSource>()
    for (const s of sources) map.set(s.source_id, s)
    return map
  }, [sources])

  const visibleSignals = useMemo(() => {
    const qLow = queryInput.trim().toLowerCase()
    return signals.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false
      if (!matchesStatusFilter(item.status, statusFilter)) return false
      if (sourceFilter !== 'all' && item.source_id !== sourceFilter) return false
      if (qLow) {
        const hay = [
          item.title,
          item.summary,
          item.source_id,
          item.category,
          ...item.authors,
          ...item.topics,
          ...item.entities.map((e) => `${e.text} ${e.label}`),
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(qLow)) return false
      }
      return true
    })
  }, [signals, categoryFilter, statusFilter, sourceFilter, queryInput])

  const filteredDefaultCatalog = useMemo(
    () =>
      DEFAULT_SIGNAL_CATALOG.filter(
        (f) =>
          (categoryFilter === 'all' || f.category === categoryFilter) &&
          (sourceFilter === 'all' || f.source_id === sourceFilter) &&
          (!queryInput.trim() ||
            `${f.name} ${f.source_id} ${f.category} ${f.kind}`.toLowerCase().includes(queryInput.trim().toLowerCase())),
      ),
    [categoryFilter, sourceFilter, queryInput],
  )

  const refreshSignals = useCallback(
    async (overrides?: { category?: string; status?: SignalFilterStatus; sourceId?: string; q?: string }) => {
      if (!isLive) return
      if (overrides) {
        latestFilterRef.current = {
          category: overrides.category ?? latestFilterRef.current.category,
          status: overrides.status ?? latestFilterRef.current.status,
          sourceId: overrides.sourceId ?? latestFilterRef.current.sourceId,
          q: (overrides.q ?? latestFilterRef.current.q).trim(),
        }
      }
      if (activeTriageCountRef.current > 0) {
        refreshQueuedRef.current = true
        return
      }
      const key = 'refresh:signals'
      if (!lockKey(key)) {
        refreshQueuedRef.current = true
        return
      }
      const reqEpoch = ++signalsEpochRef.current
      try {
        const { category: cat, status: st, sourceId: src, q: qVal } = latestFilterRef.current
        const params = new URLSearchParams()
        if (cat && cat !== 'all') params.set('category', cat)
        if (st && st !== 'all') params.set('status', st)
        if (src && src !== 'all') params.set('source_id', src)
        if (qVal) params.set('q', qVal)
        params.set('limit', '50')
        const qs = params.toString()
        const res = await requestJson<SignalsListResult>('GET', qs ? `${SIGNALS_API}?${qs}` : SIGNALS_API)
        if (reqEpoch !== signalsEpochRef.current || activeTriageCountRef.current > 0) {
          refreshQueuedRef.current = true
          return
        }
        if (res.ok && res.result) {
          setSignals(res.result.signals)
          countsByStatusRef.current = res.result.counts_by_status
          setCountsByStatus(res.result.counts_by_status)
          setBannerNote(null)
        } else {
          setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'could not refresh signals') })
        }
      } finally {
        unlockKey(key)
        if (refreshQueuedRef.current && activeTriageCountRef.current === 0) {
          refreshQueuedRef.current = false
          void refreshSignals()
        }
      }
    },
    [isLive, lockKey, unlockKey],
  )

  const refreshSources = useCallback(async () => {
    if (!isLive) return
    const key = 'refresh:sources'
    if (!lockKey(key)) return
    try {
      const res = await requestJson<SignalSourcesListResult>('GET', SIGNALS_SOURCES_API)
      if (res.ok && res.result) {
        setSources(res.result.sources)
      } else {
        setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'could not refresh signal sources') })
      }
    } finally {
      unlockKey(key)
    }
  }, [isLive, lockKey, unlockKey])

  const handleTriage = useCallback(
    async (signalId: string, nextStatus: 'saved' | 'promoted' | 'dismissed'): Promise<boolean> => {
      if (!canMutate) return false
      const current = signals.find((s) => s.signal_id === signalId)
      const needsPromotionSlot = nextStatus === 'promoted' && current?.status !== 'promoted'
      if (needsPromotionSlot) {
        const currentGraph = mapSignalItemsToGraph(signals, MAX_ACTIVE_SIGNALS, countsByStatusRef.current.promoted)
        const promoGate = canPromoteToActiveSignal(currentGraph, signalId)
        if (!promoGate.allowed) {
          setFlashNotice({ tone: 'err', text: promoGate.reason })
          return false
        }
        const reserved = promotionGuardRef.current.tryReserve(signalId, countsByStatusRef.current.promoted)
        if (!reserved) {
          const totalProjected = countsByStatusRef.current.promoted + promotionGuardRef.current.pendingCount()
          setFlashNotice({
            tone: 'err',
            text: `Active Signal cap reached (${totalProjected} / ${MAX_ACTIVE_SIGNALS}). Move or finish an active signal before promoting another.`,
          })
          return false
        }
      }
      const key = `signal:${signalId}`
      if (!lockKey(key)) {
        if (needsPromotionSlot) promotionGuardRef.current.release(signalId)
        return false
      }
      signalsEpochRef.current += 1
      activeTriageCountRef.current += 1
      try {
        const res = await requestJson<SignalTriageResult>('PATCH', signalPath(signalId), { status: nextStatus })
        if (res.ok && res.result) {
          signalsEpochRef.current += 1
          const updated = res.result.signal
          if (current && current.status !== updated.status) {
            const nextCounts: Record<SignalStatus, number> = {
              ...countsByStatusRef.current,
              [current.status]: Math.max(0, (countsByStatusRef.current[current.status] ?? 0) - 1),
              [updated.status]: (countsByStatusRef.current[updated.status] ?? 0) + 1,
            }
            countsByStatusRef.current = nextCounts
            setCountsByStatus(nextCounts)
          }
          setSignals((prev) => prev.map((s) => (s.signal_id === signalId ? updated : s)))
          const ragText = res.result.rag_indexed ? ' (indexed into RAG)' : ''
          setFlashNotice({
            tone: 'ok',
            text: `Marked signal as ${statusDisplayLabel(updated.status)}${ragText}.`,
          })
          return true
        } else {
          setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'could not update signal status') })
          return false
        }
      } finally {
        activeTriageCountRef.current = Math.max(0, activeTriageCountRef.current - 1)
        if (needsPromotionSlot) promotionGuardRef.current.release(signalId)
        unlockKey(key)
        if (activeTriageCountRef.current === 0 && refreshQueuedRef.current && !inFlightRef.current.has('refresh:signals')) {
          refreshQueuedRef.current = false
          void refreshSignals()
        }
      }
    },
    [canMutate, lockKey, refreshSignals, signals, unlockKey],
  )

  const handleUpdateSignalDag = useCallback(
    async (
      signalId: string,
      patch: { depends_on?: string[]; done_gate?: string },
    ): Promise<boolean> => {
      if (!canMutate) return false
      const key = `signal:${signalId}`
      if (!lockKey(key)) return false
      signalsEpochRef.current += 1
      activeTriageCountRef.current += 1
      try {
        const res = await requestJson<SignalTriageResult>('PATCH', signalPath(signalId), patch)
        if (res.ok && res.result) {
          signalsEpochRef.current += 1
          const updated = res.result.signal
          setSignals((prev) => prev.map((s) => (s.signal_id === signalId ? updated : s)))
          setFlashNotice({
            tone: 'ok',
            text: `Updated DAG dependencies and Done Gate for ${updated.title}.`,
          })
          return true
        }
        setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'could not update signal dependencies') })
        return false
      } finally {
        activeTriageCountRef.current = Math.max(0, activeTriageCountRef.current - 1)
        unlockKey(key)
        if (activeTriageCountRef.current === 0 && refreshQueuedRef.current && !inFlightRef.current.has('refresh:signals')) {
          refreshQueuedRef.current = false
          void refreshSignals()
        }
      }
    },
    [canMutate, lockKey, refreshSignals, unlockKey],
  )

  const handleToggleSource = useCallback(
    async (source: SignalSource) => {
      if (!canMutate) return
      const key = `source:${source.source_id}`
      if (!lockKey(key)) return
      try {
        const res = await requestJson<{ source: SignalSource }>('PATCH', signalSourcePath(source.source_id), {
          enabled: !source.enabled,
        })
        if (res.ok && res.result) {
          const updated = res.result.source
          setSources((prev) => prev.map((s) => (s.source_id === updated.source_id ? updated : s)))
          setFlashNotice({
            tone: 'ok',
            text: `${updated.name} ${updated.enabled ? 'enabled' : 'disabled'}.`,
          })
        } else {
          setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'could not update source') })
        }
      } finally {
        unlockKey(key)
      }
    },
    [canMutate, countsByStatus.promoted, lockKey, signals, unlockKey],
  )

  const handleIngestSource = useCallback(
    async (sourceId: string) => {
      if (!canMutate) return
      const key = `ingest:${sourceId}`
      if (!lockKey(key)) return
      try {
        const res = await requestJson<SignalIngestResult>('POST', SIGNALS_INGEST_API, {
          source_id: sourceId,
          max_items: SIGNALS_FETCH_DEFAULT,
          index_rag: indexRagOnIngest,
        })
        if (res.ok && res.result) {
          const r = res.result
          const ragSuffix = r.rag_indexed > 0 ? `, ${r.rag_indexed} indexed to RAG` : ''
          const msg = r.not_modified
            ? `Feed ${sourceId} unchanged since last ETag (304 Not Modified).`
            : `Ingested ${r.ingested} new (${r.duplicates} duplicate${r.duplicates === 1 ? '' : 's'}${ragSuffix}) from ${sourceId}.`
          setFlashNotice({ tone: 'ok', text: msg })
          await Promise.all([refreshSignals(), refreshSources()])
        } else {
          setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'feed ingestion failed') })
        }
      } finally {
        unlockKey(key)
      }
    },
    [canMutate, indexRagOnIngest, lockKey, unlockKey, refreshSignals, refreshSources],
  )

  const handleDeleteSource = useCallback(
    async (sourceId: string) => {
      if (!canMutate) return
      const key = `delete:${sourceId}`
      if (!lockKey(key)) return
      try {
        const res = await requestJson<{ deleted: boolean; source_id: string }>('DELETE', signalSourcePath(sourceId))
        if (res.ok && res.result?.deleted) {
          setSources((prev) => prev.filter((s) => s.source_id !== sourceId))
          if (sourceFilter === sourceId) {
            setSourceFilter('all')
            latestFilterRef.current = { ...latestFilterRef.current, sourceId: 'all' }
          }
          setFlashNotice({ tone: 'ok', text: `Removed feed source ${sourceId}.` })
        } else {
          setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'could not delete source') })
        }
      } finally {
        unlockKey(key)
      }
    },
    [canMutate, lockKey, unlockKey, sourceFilter],
  )

  const handleCreateSource = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault()
      if (!canMutate) return
      const key = 'create:source'
      if (!lockKey(key)) return
      try {
        const payload = {
          source_id: newSourceId.trim(),
          name: newSourceName.trim(),
          kind: newSourceKind,
          category: newSourceCategory.trim(),
          url: newSourceUrl.trim(),
          enabled: true,
        }
        const res = await requestJson<{ source: SignalSource }>('POST', SIGNALS_SOURCES_API, payload)
        if (res.ok && res.result) {
          const created = res.result.source
          setSources((prev) => [...prev, created].sort((a, b) => a.source_id.localeCompare(b.source_id)))
          setNewSourceId('')
          setNewSourceName('')
          setNewSourceUrl('')
          setFlashNotice({ tone: 'ok', text: `Added feed source ${created.name} (${created.source_id}).` })
        } else {
          setFlashNotice({ tone: 'err', text: sentence(res.error ?? 'could not add feed source') })
        }
      } finally {
        unlockKey(key)
      }
    },
    [canMutate, lockKey, unlockKey, newSourceId, newSourceName, newSourceKind, newSourceCategory, newSourceUrl],
  )

  const degradedCopy = useMemo(() => {
    if (viewState === 'off') {
      return {
        badge: 'Offline · Unconfigured',
        title: 'Signals Radar backend is not configured (LOOP_ENGINE_API_URL unset)',
        body: 'No live signal store is connected, so zero live signals are shown. Once LOOP_ENGINE_API_URL points to loop-engine with a signal store enabled, loop-engine seeds the 17 strict-FOSS public feeds.',
      }
    }
    if (viewState === 'signed_out') {
      return {
        badge: 'Sign-In Required',
        title: 'Sign in to view and triage research signals',
        body: 'Signal items, triage state, and feed ingestion controls are restricted to authenticated administrators.',
      }
    }
    if (viewState === 'admin_only') {
      return {
        badge: 'Admin Guarded',
        title: 'Administrator group required',
        body: 'Only members of LOOP_ENGINE_ADMIN_GROUPS may read, ingest, or triage the Signals Radar store.',
      }
    }
    if (viewState === 'error') {
      return {
        badge: 'Store Unavailable',
        title: 'loop-engine signals store could not be read',
        body: `${sentence(bannerNote ?? 'loop-engine signals radar is unavailable')}. Showing zero live signals and the 17-feed default catalog reference.`,
      }
    }
    return null
  }, [viewState, bannerNote])

  return (
    <div className="flex flex-col gap-3.5" data-testid="signals-radar-console">
      <PageViewSwitcher
        tabs={tabs}
        active={activeTab}
        onSelect={selectTab}
        ariaLabel="Signals Radar views"
        idPrefix="signals"
        testId="signals-view-switcher"
        trailing={
          isLive ? (
            <button
              type="button"
              onClick={() => void (activeTab === 'sources' ? refreshSources() : refreshSignals())}
              disabled={Boolean(busyKeys['refresh:signals'] || busyKeys['refresh:sources'])}
              className="tkr-edit-btn"
              data-testid="signals-refresh-btn"
            >
              <RefreshCw size={14} aria-hidden="true" />
              {busyKeys['refresh:signals'] || busyKeys['refresh:sources'] ? 'Refreshing…' : 'Refresh'}
            </button>
          ) : null
        }
      />

      {/* Top KPI & controls summary strip */}
      <div className="card flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <span
            data-testid="signals-status-pill"
            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--raised)] px-2.5 py-1 text-[12px] font-medium text-[var(--text)]"
          >
            <Radar size={14} className={isLive ? 'text-[var(--accent)]' : 'text-[var(--warn)]'} aria-hidden="true" />
            {isLive ? 'Live loop-engine store' : (degradedCopy?.badge ?? 'Degraded')}
          </span>
          {isLive ? (
            <div className="flex flex-wrap items-center gap-3 text-[var(--muted)]" style={{ fontVariantNumeric: 'tabular-nums' }}>
              <span>
                <strong className="text-[var(--text)]">{countsByStatus.new}</strong> new
              </span>
              <span>·</span>
              <span>
                <strong className="text-[var(--text)]">{countsByStatus.saved}</strong> triaged
              </span>
              <span>·</span>
              <span>
                <strong className="text-[var(--text)]">{countsByStatus.promoted}</strong> promoted
              </span>
              <span>·</span>
              <span>
                <strong className="text-[var(--text)]">{countsByStatus.dismissed}</strong> dismissed
              </span>
              <span>·</span>
              <span>
                <strong className="text-[var(--text)]">{sources.filter((s) => s.enabled).length}</strong>/{sources.length} feeds enabled
              </span>
            </div>
          ) : (
            <span className="text-[var(--muted)]">
              Default catalog: {DEFAULT_SIGNAL_CATALOG.length} curated public FOSS feeds · 0 live signals loaded
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => selectTab(activeTab === 'sources' ? 'feed' : 'sources')}
          className={`tkr-edit-btn ${activeTab === 'sources' ? 'active' : ''}`}
          data-testid="signals-sources-toggle"
        >
          <Rss size={13} aria-hidden="true" />
          {activeTab === 'sources'
            ? 'Back to Signal Feed'
            : `Manage Sources (${isLive ? sources.length : DEFAULT_SIGNAL_CATALOG.length})`}
        </button>
      </div>

      {/* Honest degraded banner when loop-engine is unconfigured, offline, or auth-blocked */}
      {degradedCopy && (
        <section
          role="status"
          data-testid="signals-degraded-banner"
          className="rounded-[var(--radius)] border border-[var(--warn)] bg-[var(--warn-bg)] p-3.5 text-[var(--text)]"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle size={18} className="mt-0.5 shrink-0 text-[var(--warn)]" aria-hidden="true" />
            <div className="flex flex-col gap-1">
              <strong className="text-[14px] font-semibold">{degradedCopy.title}</strong>
              <p className="m-0 text-[13px] text-[var(--muted)]">{degradedCopy.body}</p>
            </div>
          </div>
        </section>
      )}

      {/* Non-fatal partial warning when signals loaded cleanly but sources returned a note */}
      {isLive && bannerNote && (
        <div
          role="status"
          className="rounded-[var(--radius)] border border-[var(--warn)] bg-[var(--warn-bg)] px-3.5 py-2.5 text-[13px] text-[var(--text)]"
        >
          {sentence(bannerNote)}
        </div>
      )}

      {/* Action feedback toast/banner */}
      {flashNotice && (
        <div
          role="status"
          data-testid="signals-flash-notice"
          className={`flex items-center justify-between gap-3 rounded-[var(--radius)] border px-3.5 py-2.5 text-[13px] ${
            flashNotice.tone === 'ok'
              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
              : 'border-[var(--danger)] bg-[var(--danger-bg)] text-[var(--text)]'
          }`}
        >
          <span>{flashNotice.text}</span>
          <button
            type="button"
            onClick={() => setFlashNotice(null)}
            className="cursor-pointer border-0 bg-transparent px-1.5 py-0.5 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
          >
            Dismiss
          </button>
        </div>
      )}

      {activeTab === 'feed' ? (
        <div role="tabpanel" id="signals-panel-feed" aria-labelledby="signals-tab-feed" className="flex flex-col gap-3.5">
          {/* Filter Bar */}
          <section className="card flex flex-col gap-3 p-4" aria-label="Signal filters" data-testid="signals-filter-bar">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-wider text-[var(--muted)]">
                <Filter size={13} aria-hidden="true" /> Status
              </span>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter by status">
                {SIGNAL_FILTER_STATUSES.map((st) => {
                  const active = statusFilter === st
                  return (
                    <button
                      key={st}
                      type="button"
                      aria-pressed={active}
                      data-testid={`filter-status-${st}`}
                      onClick={() => {
                        setStatusFilter(st)
                        if (isLive) void refreshSignals({ status: st })
                      }}
                      className={`cursor-pointer rounded-full border px-2.5 py-1 text-[12px] font-medium transition-colors ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted)] hover:bg-[var(--raised)] hover:text-[var(--text)]'
                      }`}
                    >
                      {statusDisplayLabel(st)}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
              <label className="flex flex-col gap-1 text-[12px] text-[var(--muted)]">
                <span>Category</span>
                <select
                  aria-label="Filter by category"
                  data-testid="filter-category-select"
                  value={categoryFilter}
                  onChange={(e) => {
                    const next = e.target.value
                    setCategoryFilter(next)
                    if (isLive) void refreshSignals({ category: next })
                  }}
                  className="h-9 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[13px] text-[var(--text)]"
                >
                  {categoryOptions.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat === 'all' ? 'All categories' : cat}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 text-[12px] text-[var(--muted)]">
                <span>Feed Source</span>
                <select
                  aria-label="Filter by source"
                  data-testid="filter-source-select"
                  value={sourceFilter}
                  onChange={(e) => {
                    const next = e.target.value
                    setSourceFilter(next)
                    if (isLive) void refreshSignals({ sourceId: next })
                  }}
                  className="h-9 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[13px] text-[var(--text)]"
                >
                  <option value="all">All feed sources</option>
                  {(isLive ? sources : DEFAULT_SIGNAL_CATALOG).map((src) => (
                    <option key={src.source_id} value={src.source_id}>
                      {src.name} ({src.source_id})
                    </option>
                  ))}
                </select>
              </label>

              <form
                className="flex flex-col gap-1 text-[12px] text-[var(--muted)]"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (isLive) void refreshSignals({ q: queryInput })
                }}
              >
                <span>Keyword Search</span>
                <div className="flex items-center gap-1.5">
                  <div className="relative flex flex-1 items-center">
                    <Search size={14} className="pointer-events-none absolute left-2.5 text-[var(--muted)]" aria-hidden="true" />
                    <input
                      type="search"
                      aria-label="Keyword search signals"
                      data-testid="filter-query-input"
                      value={queryInput}
                      onChange={(e) => {
                        const val = e.target.value
                        setQueryInput(val)
                        latestFilterRef.current = { ...latestFilterRef.current, q: val.trim() }
                      }}
                      placeholder="Search title, topic, entity, author…"
                      maxLength={200}
                      className="h-9 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] pl-8 pr-2.5 text-[13px] text-[var(--text)]"
                    />
                  </div>
                  {isLive && (
                    <button type="submit" className="tkr-edit-btn h-9">
                      Search
                    </button>
                  )}
                </div>
              </form>
            </div>
          </section>

          {/* Signal Cards Stream or Compact Offline Catalog Fold */}
          <div className="flex flex-col gap-3" data-testid="signals-stream">
            {!isLive ? (
              <details className="card p-4" data-testid="signals-default-catalog">
                <summary className="cursor-pointer select-none text-[14px] font-semibold text-[var(--text)]">
                  Default Curated FOSS Signal Catalog ({DEFAULT_SIGNAL_CATALOG.length} Feeds) — expand reference list
                </summary>
                <p className="m-0 mt-1.5 text-[12.5px] text-[var(--muted)]">
                  Read-only reference catalog seeded by loop-engine when Signals Radar is active. No signal items are fabricated while offline.
                </p>
                <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {filteredDefaultCatalog.map((feed) => {
                    const href = safeSignalHref(feed.url)
                    return (
                      <div
                        key={feed.source_id}
                        className="flex flex-col justify-between gap-1.5 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-[13px] font-medium text-[var(--text)]">{feed.name}</span>
                          <span className="shrink-0 rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                            {feed.kind}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--muted)]">
                          <code>{feed.source_id}</code>
                          <span className="rounded-full bg-[var(--raised)] px-2 py-0.5">{feed.category}</span>
                        </div>
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 truncate text-[11.5px] text-[var(--info)] no-underline hover:underline"
                          >
                            <ExternalLink size={11} aria-hidden="true" />
                            <span className="truncate">{feed.url}</span>
                          </a>
                        )}
                      </div>
                    )
                  })}
                </div>
              </details>
            ) : visibleSignals.length === 0 ? (
              <section className="card flex flex-col items-start gap-2 p-5" data-testid="signals-empty-state">
                <strong className="text-[14px] font-semibold text-[var(--text)]">
                  {signals.length === 0 ? 'No signals ingested yet' : 'No signals match the active filters'}
                </strong>
                <p className="m-0 text-[13px] text-[var(--muted)]">
                  {signals.length === 0
                    ? 'Open the Feed Sources tab and select "Ingest Now" on any enabled source to fetch, deduplicate, and triage items.'
                    : 'Clear or broaden your category, status, source, or keyword filter to see ingested items.'}
                </p>
              </section>
            ) : (
              visibleSignals.map((item) => {
                const safeHref = safeSignalHref(item.url)
                const srcMeta = sourceMap.get(item.source_id)
                const triageBusy = Boolean(busyKeys[`signal:${item.signal_id}`])
                const promoGate =
                  item.status !== 'promoted' && liveGraph
                    ? canPromoteToActiveSignal(liveGraph, item.signal_id)
                    : null
                const scorePct =
                  item.relevance_score !== null ? Math.max(0, Math.min(100, Math.round(item.relevance_score * 100))) : null

                return (
                  <article
                    key={item.signal_id}
                    data-testid="signal-card"
                    data-signal-id={item.signal_id}
                    data-signal-status={item.status}
                    className="card flex flex-col gap-3 p-4"
                  >
                    {/* Top metadata row: source badge, category chip, status badge, published timestamp */}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          data-testid="signal-source-badge"
                          className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--raised)] px-2 py-0.5 font-medium text-[var(--text)]"
                        >
                          <Rss size={11} className="text-[var(--accent)]" aria-hidden="true" />
                          {srcMeta?.name ?? item.source_id}
                        </span>
                        <span
                          data-testid="signal-category-chip"
                          className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-0.5 text-[var(--muted)]"
                        >
                          {item.category}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 font-medium ${
                            item.status === 'promoted'
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                              : item.status === 'saved'
                                ? 'bg-[var(--info-bg)] text-[var(--info)]'
                                : item.status === 'dismissed'
                                  ? 'bg-[var(--raised)] text-[var(--muted)]'
                                  : 'bg-[var(--warn-bg)] text-[var(--warn)]'
                          }`}
                        >
                          {statusDisplayLabel(item.status)}
                        </span>
                      </div>
                      <span className="text-[11.5px] text-[var(--muted)]" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatTimestamp(item.published_at ?? item.created_at)}
                      </span>
                    </div>

                    {/* Title (strictly safe-linked only for http:// or https://) */}
                    <h3 className="m-0 text-[15px] font-semibold leading-snug text-[var(--text)]">
                      {safeHref ? (
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid="signal-safe-link"
                          className="inline-flex items-baseline gap-1.5 text-[var(--text)] no-underline hover:text-[var(--accent)] hover:underline"
                        >
                          <span>{item.title}</span>
                          <ExternalLink size={13} className="shrink-0 opacity-75" aria-hidden="true" />
                        </a>
                      ) : (
                        <span data-testid="signal-unlinked-title">{item.title}</span>
                      )}
                    </h3>

                    {/* Relevance Score Bar */}
                    <div className="flex items-center gap-2.5 text-[12px]" data-testid="signal-relevance">
                      <span className="shrink-0 text-[var(--muted)]">Relevance</span>
                      {scorePct !== null ? (
                        <>
                          <div
                            className="h-2 flex-1 overflow-hidden rounded-full bg-[var(--raised)]"
                            role="progressbar"
                            aria-valuenow={scorePct}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-label={`Relevance score ${scorePct}%`}
                          >
                            <div
                              className="h-full rounded-full bg-[var(--accent)] transition-all"
                              style={{ width: `${scorePct}%` }}
                            />
                          </div>
                          <span
                            className="w-10 text-right font-medium text-[var(--text)]"
                            style={{ fontVariantNumeric: 'tabular-nums' }}
                          >
                            {scorePct}%
                          </span>
                        </>
                      ) : (
                        <span className="text-[var(--muted)]">Not scored (System-1 inactive)</span>
                      )}
                    </div>

                    {/* Summary */}
                    {item.summary && (
                      <p className="m-0 text-[13px] leading-relaxed text-[var(--muted)]">{item.summary}</p>
                    )}

                    {/* System-1 Topics & Typed Entities Tags */}
                    {(item.topics.length > 0 || item.entities.length > 0 || item.authors.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5" data-testid="signal-tags">
                        {item.topics.map((topic) => (
                          <span
                            key={`topic-${topic}`}
                            className="rounded border border-[var(--border-subtle)] bg-[var(--info-bg)] px-2 py-0.5 text-[11.5px] text-[var(--info)]"
                          >
                            {topic}
                          </span>
                        ))}
                        {item.entities.map((ent) => (
                          <span
                            key={`ent-${ent.label}-${ent.text}`}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--raised)] px-2 py-0.5 text-[11.5px] text-[var(--text)]"
                          >
                            <span className="text-[var(--muted)]">{ent.label}:</span>
                            <span>{ent.text}</span>
                          </span>
                        ))}
                        {item.authors.length > 0 && (
                          <span className="text-[11.5px] text-[var(--muted)]">
                            by {item.authors.slice(0, 3).join(', ')}
                            {item.authors.length > 3 ? ` +${item.authors.length - 3}` : ''}
                          </span>
                        )}
                      </div>
                    )}

                    {/* 1-Click Triage Action Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                      <code className="text-[11px] text-[var(--muted)]">{item.signal_id}</code>
                      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={`Triage ${item.title}`}>
                        <button
                          type="button"
                          disabled={!canMutate || triageBusy}
                          aria-pressed={item.status === 'saved'}
                          data-testid={`triage-btn-triaged-${item.signal_id}`}
                          onClick={() => void handleTriage(item.signal_id, 'saved')}
                          className={`tkr-edit-btn h-7 text-[12px] ${item.status === 'saved' ? 'active' : ''}`}
                        >
                          <BookmarkCheck size={13} aria-hidden="true" />
                          Triaged
                        </button>
                        <button
                          type="button"
                          disabled={
                            !canMutate ||
                            triageBusy ||
                            (item.status !== 'promoted' &&
                              (countsByStatus.promoted >= MAX_ACTIVE_SIGNALS || Boolean(promoGate && !promoGate.allowed)))
                          }
                          title={promoGate && !promoGate.allowed ? promoGate.reason : undefined}
                          aria-pressed={item.status === 'promoted'}
                          data-testid={`triage-btn-promote-${item.signal_id}`}
                          onClick={() => void handleTriage(item.signal_id, 'promoted')}
                          className={`tkr-edit-btn h-7 text-[12px] ${item.status === 'promoted' ? 'active' : ''}`}
                        >
                          <Sparkles size={13} aria-hidden="true" />
                          Promote
                        </button>
                        <button
                          type="button"
                          disabled={!canMutate || triageBusy}
                          aria-pressed={item.status === 'dismissed'}
                          data-testid={`triage-btn-dismiss-${item.signal_id}`}
                          onClick={() => void handleTriage(item.signal_id, 'dismissed')}
                          className={`tkr-edit-btn h-7 text-[12px] ${item.status === 'dismissed' ? 'active' : ''}`}
                        >
                          <XCircle size={13} aria-hidden="true" />
                          Dismiss
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })
            )}
          </div>
        </div>
      ) : activeTab === 'graph' ? (
        <div
          role="tabpanel"
          id="signals-panel-graph"
          aria-labelledby="signals-tab-graph"
          data-testid="signals-graph-panel"
          className="flex min-w-0 flex-col gap-3.5"
        >
          <ExecutionGraphView
            signals={isLive ? signals : []}
            globalActiveCount={isLive ? countsByStatus.promoted : undefined}
            isLive={isLive}
            canMutate={canMutate}
            onPromoteSignal={(signalId) => handleTriage(signalId, 'promoted')}
            onDemoteSignal={(signalId) => handleTriage(signalId, 'saved')}
            onUpdateSignalDag={handleUpdateSignalDag}
          />
        </div>
      ) : (
        <div
          role="tabpanel"
          id="signals-panel-sources"
          aria-labelledby="signals-tab-sources"
          className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12"
        >
          <section
            aria-label="Feed Sources Drawer"
            data-testid="signals-sources-panel"
            className="card flex flex-col gap-4 p-4 lg:col-span-7"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
              <div>
                <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">Feed Sources</h2>
                <p className="m-0 mt-0.5 text-[12px] text-[var(--muted)]">
                  Manage public RSS, Atom, arXiv, Hugging Face, and GitHub release feeds.
                </p>
              </div>
              {isLive && (
                <button
                  type="button"
                  onClick={() => void refreshSources()}
                  disabled={Boolean(busyKeys['refresh:sources'])}
                  className="tkr-edit-btn h-7 text-[12px]"
                >
                  <RefreshCw size={12} aria-hidden="true" />
                  Sync
                </button>
              )}
            </div>

            {/* Optional Index to RAG checkbox for Ingest Now */}
            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2 text-[12.5px]">
              <span className="text-[var(--text)]">
                <strong>Index to RAG</strong> on manual ingest
                <span className="block text-[11.5px] text-[var(--muted)]">
                  Chunk and embed fetched signal items into loop-engine RagStore
                </span>
              </span>
              <input
                type="checkbox"
                data-testid="ingest-index-rag-checkbox"
                checked={indexRagOnIngest}
                disabled={!canMutate}
                onChange={(e) => setIndexRagOnIngest(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent)]"
              />
            </label>

            {/* Configured Sources List */}
            <div className="flex max-h-[50vh] flex-col gap-2 overflow-y-auto pr-1" data-testid="signals-sources-list">
              {!isLive ? (
                <div className="flex flex-col gap-2.5">
                  <p className="m-0 text-[12.5px] text-[var(--muted)]">
                    Connect <code>LOOP_ENGINE_API_URL</code> with an active signal store to toggle feeds or trigger live ingestion. Default seeded catalog ({DEFAULT_SIGNAL_CATALOG.length} feeds):
                  </p>
                  {DEFAULT_SIGNAL_CATALOG.map((feed) => {
                    const href = safeSignalHref(feed.url)
                    return (
                      <div
                        key={feed.source_id}
                        className="flex flex-col gap-1 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <strong className="text-[12.5px] text-[var(--text)]">{feed.name}</strong>
                          <span className="rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                            {feed.kind} · {feed.category}
                          </span>
                        </div>
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 truncate text-[11px] text-[var(--info)] no-underline hover:underline"
                          >
                            <ExternalLink size={10} aria-hidden="true" />
                            <span className="truncate">{feed.url}</span>
                          </a>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : sources.length === 0 ? (
                <p className="m-0 text-[12.5px] text-[var(--muted)]">No feed sources registered yet. Add one on the right.</p>
              ) : (
                sources.map((src) => {
                  const toggleBusy = Boolean(busyKeys[`source:${src.source_id}`])
                  const ingestBusy = Boolean(busyKeys[`ingest:${src.source_id}`])
                  const deleteBusy = Boolean(busyKeys[`delete:${src.source_id}`])
                  const safeSrcUrl = safeSignalHref(src.url)
                  return (
                    <div
                      key={src.source_id}
                      data-testid={`source-row-${src.source_id}`}
                      className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="truncate text-[13px] text-[var(--text)]">{src.name}</strong>
                            <span className="rounded border border-[var(--border)] bg-[var(--raised)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                              {src.kind}
                            </span>
                            <span className="rounded-full bg-[var(--raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                              {src.category}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                            <code>{src.source_id}</code>
                            <span>·</span>
                            <span>
                              {src.last_fetched_at ? `Fetched ${formatTimestamp(src.last_fetched_at)}` : 'Never fetched'}
                            </span>
                          </div>
                          {safeSrcUrl && (
                            <a
                              href={safeSrcUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-1 inline-flex max-w-full items-center gap-1 truncate text-[11px] text-[var(--info)] no-underline hover:underline"
                            >
                              <ExternalLink size={10} aria-hidden="true" />
                              <span className="truncate">{src.url}</span>
                            </a>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-2">
                        <button
                          type="button"
                          disabled={!canMutate || toggleBusy}
                          aria-pressed={src.enabled}
                          data-testid={`source-toggle-${src.source_id}`}
                          onClick={() => void handleToggleSource(src)}
                          className={`tkr-edit-btn h-7 text-[11.5px] ${src.enabled ? 'active' : ''}`}
                        >
                          <CheckCircle2 size={12} aria-hidden="true" />
                          {src.enabled ? 'Enabled' : 'Disabled'}
                        </button>

                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!canMutate || !src.enabled || ingestBusy}
                            data-testid={`source-ingest-${src.source_id}`}
                            onClick={() => void handleIngestSource(src.source_id)}
                            className="tkr-edit-btn h-7 text-[11.5px]"
                          >
                            <RefreshCw size={12} aria-hidden="true" />
                            {ingestBusy ? 'Ingesting…' : 'Ingest Now'}
                          </button>
                          <button
                            type="button"
                            disabled={!canMutate || deleteBusy}
                            aria-label={`Delete source ${src.source_id}`}
                            data-testid={`source-delete-${src.source_id}`}
                            onClick={() => void handleDeleteSource(src.source_id)}
                            className="tkr-edit-btn h-7 px-2 text-[11.5px] text-[var(--danger)]"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </section>

          {/* Add Source Form */}
          <aside className="card flex flex-col gap-3 p-4 lg:col-span-5">
            <form
              onSubmit={(e) => void handleCreateSource(e)}
              data-testid="add-source-form"
              className="flex flex-col gap-2.5"
            >
              <div>
                <h2 className="m-0 text-[15px] font-semibold text-[var(--text)]">Add Source</h2>
                <p className="m-0 mt-0.5 text-[12px] text-[var(--muted)]">
                  Register a strict-FOSS public HTTPS RSS, Atom, arXiv, or GitHub feed.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-[11.5px] text-[var(--muted)]">
                  <span>Source ID (slug)</span>
                  <input
                    type="text"
                    required
                    disabled={!canMutate}
                    data-testid="add-source-id"
                    value={newSourceId}
                    onChange={(e) => setNewSourceId(e.target.value)}
                    placeholder="custom-sec-feed"
                    maxLength={64}
                    className="h-8 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--text)]"
                  />
                </label>
                <label className="flex flex-col gap-1 text-[11.5px] text-[var(--muted)]">
                  <span>Display Name</span>
                  <input
                    type="text"
                    required
                    disabled={!canMutate}
                    data-testid="add-source-name"
                    value={newSourceName}
                    onChange={(e) => setNewSourceName(e.target.value)}
                    placeholder="Security Advisories"
                    maxLength={120}
                    className="h-8 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--text)]"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-[11.5px] text-[var(--muted)]">
                  <span>Feed Kind</span>
                  <select
                    disabled={!canMutate}
                    data-testid="add-source-kind"
                    value={newSourceKind}
                    onChange={(e) => setNewSourceKind(e.target.value as SignalSourceKind)}
                    className="h-8 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2 text-[12.5px] text-[var(--text)]"
                  >
                    {SIGNAL_SOURCE_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-[11.5px] text-[var(--muted)]">
                  <span>Category</span>
                  <input
                    type="text"
                    required
                    disabled={!canMutate}
                    data-testid="add-source-category"
                    value={newSourceCategory}
                    onChange={(e) => setNewSourceCategory(e.target.value)}
                    placeholder="security"
                    maxLength={64}
                    className="h-8 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--text)]"
                  />
                </label>
              </div>

              <label className="flex flex-col gap-1 text-[11.5px] text-[var(--muted)]">
                <span>Public HTTPS Feed URL</span>
                <input
                  type="url"
                  required
                  disabled={!canMutate}
                  data-testid="add-source-url"
                  value={newSourceUrl}
                  onChange={(e) => setNewSourceUrl(e.target.value)}
                  placeholder="https://example.org/feed.xml"
                  maxLength={1024}
                  className="h-8 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--bg)] px-2.5 text-[12.5px] text-[var(--text)]"
                />
              </label>

              <button
                type="submit"
                disabled={!canMutate || Boolean(busyKeys['create:source'])}
                data-testid="add-source-submit"
                className="btn primary sm mt-1 inline-flex items-center justify-center gap-1.5"
              >
                <Plus size={14} aria-hidden="true" />
                {busyKeys['create:source'] ? 'Adding Source…' : 'Add Source'}
              </button>
            </form>
          </aside>
        </div>
      )}
    </div>
  )
}
