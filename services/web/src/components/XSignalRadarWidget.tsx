'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  ClipboardCopy,
  ExternalLink,
  GitBranch,
  Radar,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react'

export type XRadarBucket = 'signal' | 'overlap' | 'noise'
export type XRadarFilter = 'all' | XRadarBucket
export type XRadarAction = 'promote_signal' | 'dismiss_noise' | 'export_markdown'

export interface XRadarRepo {
  repo: string
  spdx?: string | null
  license_status: 'allowed' | 'blocked' | 'unknown'
  stars?: number
  description?: string
  url?: string
}

export interface XRadarSanitizerAudit {
  sanitized: boolean
  stripped_directives: number
  stripped_tags: number
  stripped_zero_width: number
  risk_score?: number
  findings?: string[]
}

export interface XRadarItem {
  item_id: string
  bucket: XRadarBucket
  score: number
  title: string
  summary: string
  text: string
  author: string
  handle: string
  url: string
  github_repos: XRadarRepo[]
  license_status: 'allowed' | 'blocked' | 'unknown'
  overlap_matches: string[]
  reasons: string[]
  sanitizer_audit: XRadarSanitizerAudit
  action: XRadarAction | null
  created_at: string
  markdown?: string
}

const BUCKET_META: Record<XRadarBucket, { label: string; className: string }> = {
  signal: {
    label: 'Signal',
    className:
      'border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-[var(--accent)]',
  },
  overlap: {
    label: 'Already Built',
    className:
      'border-[color-mix(in_srgb,var(--info)_45%,transparent)] bg-[color-mix(in_srgb,var(--info)_14%,transparent)] text-[var(--info)]',
  },
  noise: {
    label: 'Noise',
    className: 'border-[var(--border)] bg-[var(--raised)] text-[var(--muted)]',
  },
}

const FILTER_TABS: ReadonlyArray<{ id: XRadarFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'signal', label: 'Signal' },
  { id: 'overlap', label: 'Already Built' },
  { id: 'noise', label: 'Noise' },
]

export function formatLicensePill(repo: Pick<XRadarRepo, 'spdx' | 'license_status'>): {
  label: string
  tone: 'ok' | 'blocked' | 'unknown'
} {
  const spdx = repo.spdx?.trim()
  if (repo.license_status === 'allowed') {
    return { label: `${spdx || 'FOSS'} · STD-0006 OK`, tone: 'ok' }
  }
  if (repo.license_status === 'blocked') {
    return { label: `${spdx || 'Blocked'} · STD-0006 Blocked`, tone: 'blocked' }
  }
  return { label: `${spdx || 'Unknown'} · STD-0006 Unknown`, tone: 'unknown' }
}

export function countStrippedSanitizerItems(audit?: Partial<XRadarSanitizerAudit> | null): number {
  if (!audit) return 0
  return (
    Math.max(0, Number(audit.stripped_directives ?? 0)) +
    Math.max(0, Number(audit.stripped_tags ?? 0)) +
    Math.max(0, Number(audit.stripped_zero_width ?? 0))
  )
}

export function normalizeRadarItem(raw: unknown): XRadarItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = typeof r.item_id === 'string' && r.item_id.trim() ? r.item_id.trim() : ''
  if (!id) return null
  const rawBucket = String(r.bucket ?? 'noise').toLowerCase()
  const bucket: XRadarBucket =
    rawBucket === 'signal' || rawBucket === 'overlap' || rawBucket === 'noise' ? rawBucket : 'noise'
  const rawRepos = Array.isArray(r.github_repos) ? r.github_repos : []
  const github_repos: XRadarRepo[] = rawRepos
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => {
      const lic = String(entry.license_status ?? 'unknown').toLowerCase()
      const license_status: XRadarRepo['license_status'] =
        lic === 'allowed' || lic === 'blocked' ? lic : 'unknown'
      return {
        repo: String(entry.repo ?? ''),
        spdx: typeof entry.spdx === 'string' ? entry.spdx : null,
        license_status,
        stars: typeof entry.stars === 'number' ? entry.stars : undefined,
        description: typeof entry.description === 'string' ? entry.description : undefined,
        url: typeof entry.url === 'string' ? entry.url : undefined,
      }
    })
    .filter((entry) => entry.repo.length > 0)

  const auditRaw =
    r.sanitizer_audit && typeof r.sanitizer_audit === 'object'
      ? (r.sanitizer_audit as Record<string, unknown>)
      : {}
  const licStatusRaw = String(r.license_status ?? 'unknown').toLowerCase()
  const license_status: XRadarItem['license_status'] =
    licStatusRaw === 'allowed' || licStatusRaw === 'blocked' ? licStatusRaw : 'unknown'

  const actionRaw = typeof r.action === 'string' ? r.action : null
  const action: XRadarAction | null =
    actionRaw === 'promote_signal' || actionRaw === 'dismiss_noise' || actionRaw === 'export_markdown'
      ? actionRaw
      : null

  return {
    item_id: id,
    bucket,
    score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : 0,
    title: String(r.title ?? 'X post'),
    summary: String(r.summary ?? r.text ?? ''),
    text: String(r.text ?? ''),
    author: String(r.author ?? r.handle ?? 'unknown'),
    handle: String(r.handle ?? ''),
    url: String(r.url ?? ''),
    github_repos,
    license_status,
    overlap_matches: Array.isArray(r.overlap_matches) ? r.overlap_matches.map(String) : [],
    reasons: Array.isArray(r.reasons) ? r.reasons.map(String) : [],
    sanitizer_audit: {
      sanitized: Boolean(auditRaw.sanitized ?? true),
      stripped_directives: Number(auditRaw.stripped_directives ?? 0) || 0,
      stripped_tags: Number(auditRaw.stripped_tags ?? 0) || 0,
      stripped_zero_width: Number(auditRaw.stripped_zero_width ?? 0) || 0,
      risk_score: typeof auditRaw.risk_score === 'number' ? auditRaw.risk_score : undefined,
      findings: Array.isArray(auditRaw.findings) ? auditRaw.findings.map(String) : [],
    },
    action,
    created_at: String(r.created_at ?? ''),
    markdown: typeof r.markdown === 'string' ? r.markdown : undefined,
  }
}

export function buildIngestPayload(rawInput: string): Record<string, unknown> {
  const trimmed = rawInput.trim()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (Array.isArray(parsed)) return { bookmarks: parsed }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>
        if (Array.isArray(obj.bookmarks)) return { bookmarks: obj.bookmarks }
        if (typeof obj.url === 'string' || typeof obj.text === 'string') return obj
      }
    } catch {
      // Fall through to raw text ingestion.
    }
  }
  if (/^https?:\/\/(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\//i.test(trimmed)) {
    return { url: trimmed, fetch_remote: true }
  }
  return { text: trimmed }
}

export function XSignalRadarWidget({
  title = 'X Signal Radar',
  compact = false,
  initialItems,
}: {
  title?: string
  compact?: boolean
  initialItems?: readonly XRadarItem[]
}) {
  const [items, setItems] = useState<XRadarItem[]>(initialItems ? [...initialItems] : [])
  const [filter, setFilter] = useState<XRadarFilter>('all')
  const [input, setInput] = useState('')
  const [loading, setLoading] = useState(!initialItems)
  const [submitting, setSubmitting] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [markdownPreview, setMarkdownPreview] = useState<{ itemId: string; text: string } | null>(null)

  const loadItems = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/v1/radar/x?bucket=all&limit=50', { cache: 'no-store' })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
        setError(typeof body?.error === 'string' ? body.error : `HTTP ${res.status}`)
        setLoading(false)
        return
      }
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      const rawList = Array.isArray(body.items) ? body.items : Array.isArray(body) ? body : []
      setItems(rawList.map(normalizeRadarItem).filter((x): x is XRadarItem => x !== null))
    } catch {
      setError('X Radar endpoint unreachable')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (initialItems) {
      setLoading(false)
      return
    }
    void loadItems()
  }, [initialItems, loadItems])

  const handleIngest = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = input.trim()
    if (!trimmed) return
    setSubmitting(true)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch('/api/v1/radar/x/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify(buildIngestPayload(trimmed)),
      })
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        setError(typeof body.error === 'string' ? body.error : `Ingest failed (HTTP ${res.status})`)
        return
      }
      const added: XRadarItem[] = []
      if (Array.isArray(body.items)) {
        for (const entry of body.items) {
          const norm = normalizeRadarItem(entry)
          if (norm) added.push(norm)
        }
      } else {
        const single = normalizeRadarItem(body.item ?? body)
        if (single) added.push(single)
      }
      if (added.length > 0) {
        setItems((prev) => {
          const map = new Map<string, XRadarItem>()
          for (const a of added) map.set(a.item_id, a)
          for (const p of prev) if (!map.has(p.item_id)) map.set(p.item_id, p)
          return [...map.values()]
        })
        setNotice(`Ingested ${added.length} item${added.length === 1 ? '' : 's'}`)
      } else {
        setNotice('Ingest completed')
      }
      setInput('')
    } catch {
      setError('Failed to reach /api/v1/radar/x/ingest')
    } finally {
      setSubmitting(false)
    }
  }

  const handleAction = async (item: XRadarItem, action: XRadarAction) => {
    setBusyId(item.item_id)
    setError(null)
    setNotice(null)
    try {
      const res = await fetch(`/api/v1/radar/x/${encodeURIComponent(item.item_id)}/action`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({ action }),
      })
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) {
        setError(typeof body.error === 'string' ? body.error : `Action failed (HTTP ${res.status})`)
        return
      }
      const updated = normalizeRadarItem(body.item ?? body)
      if (updated) {
        setItems((prev) => prev.map((it) => (it.item_id === updated.item_id ? updated : it)))
      }
      if (action === 'export_markdown') {
        const md =
          typeof body.markdown === 'string'
            ? body.markdown
            : updated?.markdown ?? `# ${item.title}\n\n${item.summary}\n`
        setMarkdownPreview({ itemId: item.item_id, text: md })
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(md).catch(() => undefined)
        }
        setNotice('Notebook markdown ready (copied if clipboard available)')
      } else if (action === 'promote_signal') {
        setNotice('Promoted to Signal')
      } else {
        setNotice('Dismissed as Noise')
      }
    } catch {
      setError('Failed to execute radar action')
    } finally {
      setBusyId(null)
    }
  }

  const counts = useMemo(() => {
    const out = { all: items.length, signal: 0, overlap: 0, noise: 0 }
    for (const item of items) out[item.bucket] += 1
    return out
  }, [items])

  const visibleItems = useMemo(
    () => (filter === 'all' ? items : items.filter((item) => item.bucket === filter)),
    [filter, items],
  )

  return (
    <section
      className={`rounded-lg border border-[var(--border)] bg-[var(--surface)] ${compact ? 'p-3' : 'p-4'}`}
      data-testid="x-signal-radar-widget"
      aria-label={title}
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Radar size={15} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <h3 className="m-0 text-sm font-semibold text-[var(--text)]">{title}</h3>
          <span className="rounded-full border border-[var(--border)] bg-[var(--raised)] px-2 py-0.5 font-mono text-[10px] text-[var(--muted)]">
            {counts.signal} signal · {counts.overlap} built · {counts.noise} noise
          </span>
        </div>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-transparent px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
          onClick={() => void loadItems()}
          disabled={loading}
          data-testid="x-radar-refresh-btn"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : undefined} aria-hidden="true" />
          <span>Refresh</span>
        </button>
      </div>

      <form className="mb-3 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => void handleIngest(e)}>
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Paste x.com status URL, raw text, or bookmark JSON…"
          aria-label="Paste X URL, raw text, or bookmark JSON"
          data-testid="x-radar-input"
          className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--muted)]"
        />
        <button
          type="submit"
          disabled={submitting || !input.trim()}
          data-testid="x-radar-submit-btn"
          className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded border border-[var(--accent)] bg-[var(--accent-fill)] px-3 py-1.5 text-xs font-medium text-[var(--bg)] disabled:opacity-50"
        >
          <Sparkles size={12} aria-hidden="true" />
          <span>{submitting ? 'Distilling…' : 'Distill'}</span>
        </button>
      </form>

      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="tablist" aria-label="X Radar buckets">
        {FILTER_TABS.map((tab) => {
          const active = filter === tab.id
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`x-radar-tab-${tab.id}`}
              onClick={() => setFilter(tab.id)}
              className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                active
                  ? 'border-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-transparent text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              {tab.label} ({counts[tab.id]})
            </button>
          )
        })}
      </div>

      {error && (
        <div
          role="alert"
          data-testid="x-radar-error"
          className="mb-2 flex items-center gap-2 rounded border border-[var(--warn)] bg-[var(--warn-bg)] px-2.5 py-1.5 text-[11px] text-[var(--text)]"
        >
          <ShieldAlert size={13} className="shrink-0 text-[var(--warn)]" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div
          role="status"
          data-testid="x-radar-notice"
          className="mb-2 flex items-center gap-2 rounded border border-[color-mix(in_srgb,var(--accent)_40%,transparent)] bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] px-2.5 py-1.5 text-[11px] text-[var(--text)]"
        >
          <CheckCircle2 size={13} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {loading ? (
        <div className="py-4 text-center text-xs text-[var(--muted)]">Loading X Signal Radar…</div>
      ) : visibleItems.length === 0 ? (
        <div
          className="rounded border border-dashed border-[var(--border)] px-3 py-4 text-center text-xs text-[var(--muted)]"
          data-testid="x-radar-empty"
        >
          No items in {filter === 'all' ? 'radar' : filter}. Paste an x.com URL or bookmark JSON above to distill.
        </div>
      ) : (
        <div className="flex flex-col gap-2.5" data-testid="x-radar-list">
          {visibleItems.map((item) => {
            const meta = BUCKET_META[item.bucket]
            const stripped = countStrippedSanitizerItems(item.sanitizer_audit)
            const busy = busyId === item.item_id
            return (
              <article
                key={item.item_id}
                data-testid={`x-radar-card-${item.item_id}`}
                className="rounded-md border border-[var(--border)] bg-[var(--bg)] p-3"
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${meta.className}`}>
                      {meta.label}
                    </span>
                    <span className="font-mono text-[10px] text-[var(--muted)]">score {item.score}</span>
                    <span
                      data-testid="x-radar-sanitizer-badge"
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${
                        stripped > 0
                          ? 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--warn)]'
                          : 'border-[var(--border)] bg-[var(--raised)] text-[var(--muted)]'
                      }`}
                    >
                      {stripped > 0 ? (
                        <ShieldAlert size={10} aria-hidden="true" />
                      ) : (
                        <ShieldCheck size={10} aria-hidden="true" />
                      )}
                      <span>Sanitized · {stripped} stripped</span>
                    </span>
                  </div>
                  {item.url && /^https?:\/\//i.test(item.url) && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 text-[10.5px] text-[var(--muted)] hover:text-[var(--text)]"
                    >
                      <span>@{item.handle || item.author || 'post'}</span>
                      <ExternalLink size={10} aria-hidden="true" />
                    </a>
                  )}
                </div>

                <h4 className="m-0 text-xs font-semibold text-[var(--text)]">{item.title}</h4>
                {item.summary && (
                  <p className="mb-2 mt-1 line-clamp-3 text-[11.5px] leading-snug text-[var(--muted)]">
                    {item.summary}
                  </p>
                )}

                {item.github_repos.length > 0 && (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {item.github_repos.map((repo) => {
                      const pill = formatLicensePill(repo)
                      const pillCls =
                        pill.tone === 'ok'
                          ? 'border-[color-mix(in_srgb,var(--accent)_45%,transparent)] text-[var(--accent)]'
                          : pill.tone === 'blocked'
                            ? 'border-[color-mix(in_srgb,var(--danger)_55%,transparent)] text-[var(--danger)]'
                            : 'border-[var(--border)] text-[var(--muted)]'
                      return (
                        <span
                          key={repo.repo}
                          data-testid="x-radar-license-pill"
                          className={`inline-flex items-center gap-1 rounded border bg-[var(--raised)] px-2 py-0.5 font-mono text-[10px] ${pillCls}`}
                        >
                          <GitBranch size={10} aria-hidden="true" />
                          <span>{repo.repo}</span>
                          <span>· {pill.label}</span>
                          {typeof repo.stars === 'number' && <span>· {repo.stars}★</span>}
                        </span>
                      )
                    })}
                  </div>
                )}

                {item.overlap_matches.length > 0 && (
                  <div className="mb-2 text-[10.5px] text-[var(--info)]">
                    Overlap: {item.overlap_matches.join(', ')}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy || item.action === 'promote_signal'}
                    onClick={() => void handleAction(item, 'promote_signal')}
                    data-testid="x-radar-action-promote"
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-[color-mix(in_srgb,var(--accent)_45%,transparent)] bg-transparent px-2 py-1 text-[11px] font-medium text-[var(--accent)] disabled:opacity-45"
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    <span>Promote to Signal</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAction(item, 'export_markdown')}
                    data-testid="x-radar-action-export"
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-transparent px-2 py-1 text-[11px] text-[var(--text)] hover:bg-[var(--raised)] disabled:opacity-45"
                  >
                    <ClipboardCopy size={11} aria-hidden="true" />
                    <span>Copy Notebook Note</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy || item.action === 'dismiss_noise'}
                    onClick={() => void handleAction(item, 'dismiss_noise')}
                    data-testid="x-radar-action-dismiss"
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-transparent px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--danger)] disabled:opacity-45"
                  >
                    <Trash2 size={11} aria-hidden="true" />
                    <span>Dismiss as Noise</span>
                  </button>
                </div>

                {markdownPreview?.itemId === item.item_id && (
                  <pre
                    data-testid="x-radar-markdown-preview"
                    className="mt-2 max-h-40 overflow-auto rounded border border-[var(--border)] bg-[var(--raised)] p-2 font-mono text-[10.5px] text-[var(--text)]"
                  >
                    {markdownPreview.text}
                  </pre>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
