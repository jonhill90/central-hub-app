'use client'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Check, Pencil, Plus, RotateCcw, Trash2, X } from 'lucide-react'

export type PreferenceBucket = 'like' | 'dislike' | 'constraint'
export type CanonicalPreferenceBucket = 'likes' | 'dislikes' | 'active_constraints' | 'retired_constraints'
export type TasteTab = 'likes' | 'dislikes' | 'rules' | 'stale' | 'retired'

export function serializePreferenceBucket(
  bucket: PreferenceBucket | CanonicalPreferenceBucket,
  status?: 'active' | 'retired',
): CanonicalPreferenceBucket {
  if (status === 'retired' || bucket === 'retired_constraints') return 'retired_constraints'
  if (bucket === 'like' || bucket === 'likes') return 'likes'
  if (bucket === 'dislike' || bucket === 'dislikes') return 'dislikes'
  return 'active_constraints'
}

export interface PreferenceItem {
  id: string
  bucket: PreferenceBucket
  text: string
  scope?: string | null
  element?: string | null
  route?: string | null
  status?: 'active' | 'retired'
  stale?: boolean
  age_days?: number
  ttl_days?: number
  updated_at?: string
}

export interface PreferencesResponse {
  items: PreferenceItem[]
  compiled_slice_bytes: number
  compiled_slice_limit_bytes: number
  stale_count: number
}

export const PREFERENCES_UPDATED_EVENT = 'hub:preferences-updated'
export const DEFAULT_SLICE_LIMIT_BYTES = 2048

const TABS: Array<{ id: TasteTab; label: string }> = [
  { id: 'likes', label: 'Likes' },
  { id: 'dislikes', label: 'Dislikes' },
  { id: 'rules', label: 'Active Rules' },
  { id: 'stale', label: 'Stale (>30d)' },
  { id: 'retired', label: 'Retired' },
]

function normalizeBucket(raw: unknown): PreferenceBucket {
  const s = String(raw ?? '').toLowerCase()
  if (s === 'like' || s === 'keep') return 'like'
  if (s === 'dislike' || s === 'never_again') return 'dislike'
  return 'constraint'
}

export function normalizePreferenceItem(raw: unknown): PreferenceItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = String(r.id ?? '').trim()
  const text = String(r.text ?? r.rule ?? '').trim()
  if (!id || !text) return null
  const status: 'active' | 'retired' = String(r.status ?? (r.retired ? 'retired' : 'active')).toLowerCase() === 'retired'
    ? 'retired'
    : 'active'
  const ageDays = typeof r.age_days === 'number' && Number.isFinite(r.age_days) ? r.age_days : undefined
  const stale = Boolean(r.stale) || (ageDays !== undefined && ageDays > 30)
  return {
    id,
    bucket: normalizeBucket(r.bucket ?? r.vote ?? r.kind),
    text,
    scope: typeof r.scope === 'string' && r.scope.trim() ? r.scope.trim() : null,
    element: typeof r.element === 'string' && r.element.trim() ? r.element.trim() : null,
    route: typeof r.route === 'string' && r.route.trim() ? r.route.trim() : null,
    status,
    stale,
    age_days: ageDays,
    updated_at: typeof r.updated_at === 'string' ? r.updated_at : undefined,
  }
}

export function filterPreferences(items: readonly PreferenceItem[], tab: TasteTab): PreferenceItem[] {
  if (tab === 'retired') return items.filter((i) => i.status === 'retired')
  const active = items.filter((i) => i.status !== 'retired')
  if (tab === 'stale') return active.filter((i) => Boolean(i.stale))
  if (tab === 'likes') return active.filter((i) => i.bucket === 'like')
  if (tab === 'dislikes') return active.filter((i) => i.bucket === 'dislike')
  return active.filter((i) => i.bucket === 'constraint')
}

export function formatSliceBytes(bytes: number, limit = DEFAULT_SLICE_LIMIT_BYTES): {
  label: string
  pct: number
  overLimit: boolean
} {
  const safeBytes = Math.max(0, Math.round(Number.isFinite(bytes) ? bytes : 0))
  const safeLimit = Math.max(1, Math.round(Number.isFinite(limit) ? limit : DEFAULT_SLICE_LIMIT_BYTES))
  const pct = Math.min(100, Math.round((safeBytes / safeLimit) * 100))
  return {
    label: `${safeBytes} / ${safeLimit} B`,
    pct,
    overLimit: safeBytes > safeLimit,
  }
}

export function TasteConstraintDeck() {
  const [items, setItems] = useState<PreferenceItem[]>([])
  const [sliceBytes, setSliceBytes] = useState(0)
  const [sliceLimit, setSliceLimit] = useState(DEFAULT_SLICE_LIMIT_BYTES)
  const [staleCount, setStaleCount] = useState(0)
  const [tab, setTab] = useState<TasteTab>('rules')
  const [loading, setLoading] = useState(true)
  const [offlineNote, setOfflineNote] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const [newBucket, setNewBucket] = useState<PreferenceBucket>('constraint')
  const [newText, setNewText] = useState('')
  const [newScope, setNewScope] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [editScope, setEditScope] = useState('')

  const loadPreferences = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/preferences', { cache: 'no-store' })
      if (!res.ok) {
        setOfflineNote(
          res.status === 503
            ? 'Preferences backend is not configured (LOOP_ENGINE_API_URL unset).'
            : `Unable to load preferences (HTTP ${res.status}).`,
        )
        setLoading(false)
        return
      }
      const raw = (await res.json()) as Record<string, unknown>
      const bucketed: unknown[] = []
      if (Array.isArray(raw.likes)) {
        for (const item of raw.likes) {
          if (item && typeof item === 'object') bucketed.push({ ...(item as Record<string, unknown>), bucket: 'like', status: 'active' })
        }
      }
      if (Array.isArray(raw.dislikes)) {
        for (const item of raw.dislikes) {
          if (item && typeof item === 'object') bucketed.push({ ...(item as Record<string, unknown>), bucket: 'dislike', status: 'active' })
        }
      }
      if (Array.isArray(raw.active_constraints)) {
        for (const item of raw.active_constraints) {
          if (item && typeof item === 'object') bucketed.push({ ...(item as Record<string, unknown>), bucket: 'constraint', status: 'active' })
        }
      }
      if (Array.isArray(raw.retired_constraints)) {
        for (const item of raw.retired_constraints) {
          if (item && typeof item === 'object') bucketed.push({ ...(item as Record<string, unknown>), bucket: 'constraint', status: 'retired' })
        }
      }
      const rawList = bucketed.length > 0
        ? bucketed
        : Array.isArray(raw.items)
          ? raw.items
          : Array.isArray(raw.preferences)
            ? raw.preferences
            : []
      const normalized = rawList
        .map(normalizePreferenceItem)
        .filter((x): x is PreferenceItem => x !== null)
      setItems(normalized)
      const bytes = typeof raw.compiled_slice_bytes === 'number' ? raw.compiled_slice_bytes : 0
      const limit = typeof raw.compiled_slice_limit_bytes === 'number' && raw.compiled_slice_limit_bytes > 0
        ? raw.compiled_slice_limit_bytes
        : DEFAULT_SLICE_LIMIT_BYTES
      const stale = typeof raw.stale_count === 'number'
        ? raw.stale_count
        : normalized.filter((i) => i.status !== 'retired' && i.stale).length
      setSliceBytes(bytes)
      setSliceLimit(limit)
      setStaleCount(stale)
      setOfflineNote(null)
    } catch {
      setOfflineNote('Preferences endpoint unreachable.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    loadPreferences()
    const onUpdated = () => {
      void loadPreferences()
    }
    window.addEventListener(PREFERENCES_UPDATED_EVENT, onUpdated)
    return () => window.removeEventListener(PREFERENCES_UPDATED_EVENT, onUpdated)
  }, [loadPreferences])

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault()
    const text = newText.trim()
    if (!text) return
    setSubmitting(true)
    try {
      const res = await fetch('/api/v1/preferences', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({
          bucket: serializePreferenceBucket(newBucket),
          text,
          rule: text,
          scope: newScope.trim() || 'global',
        }),
      })
      if (!res.ok) {
        setOfflineNote(`Could not save preference (HTTP ${res.status}).`)
      } else {
        setNewText('')
        setNewScope('')
        await loadPreferences()
      }
    } catch {
      setOfflineNote('Preferences endpoint unreachable.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleRetire = async (id: string) => {
    setBusyId(id)
    try {
      const res = await fetch(`/api/v1/preferences/${encodeURIComponent(id)}/retire`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({}),
      })
      if (res.ok) {
        await loadPreferences()
      } else {
        setOfflineNote(`Could not retire item (HTTP ${res.status}).`)
      }
    } catch {
      setOfflineNote('Preferences endpoint unreachable.')
    } finally {
      setBusyId(null)
    }
  }

  const handleRestore = async (id: string) => {
    setBusyId(id)
    try {
      const res = await fetch(`/api/v1/preferences/${encodeURIComponent(id)}/restore`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({}),
      })
      if (res.ok) {
        await loadPreferences()
      } else {
        setOfflineNote(`Could not restore item (HTTP ${res.status}).`)
      }
    } catch {
      setOfflineNote('Preferences endpoint unreachable.')
    } finally {
      setBusyId(null)
    }
  }

  const startEdit = (item: PreferenceItem) => {
    setEditingId(item.id)
    setEditText(item.text)
    setEditScope(item.scope ?? '')
  }

  const handleSaveEdit = async (item: PreferenceItem) => {
    const text = editText.trim()
    if (!text) return
    setBusyId(item.id)
    try {
      const res = await fetch('/api/v1/preferences', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({
          id: item.id,
          bucket: serializePreferenceBucket(item.bucket, item.status),
          text,
          rule: text,
          scope: editScope.trim() || undefined,
          ...(typeof item.ttl_days === 'number' ? { ttl_days: item.ttl_days } : {}),
        }),
      })
      if (res.ok) {
        setEditingId(null)
        await loadPreferences()
        window.dispatchEvent(new CustomEvent(PREFERENCES_UPDATED_EVENT))
      } else {
        setOfflineNote(`Could not update preference (HTTP ${res.status}).`)
      }
    } catch {
      setOfflineNote('Preferences endpoint unreachable.')
    } finally {
      setBusyId(null)
    }
  }

  const visible = filterPreferences(items, tab)
  const meter = formatSliceBytes(sliceBytes, sliceLimit)

  return (
    <section
      id="taste-deck"
      tabIndex={-1}
      aria-label="Taste and Constraint Deck"
      data-testid="taste-constraint-deck"
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 text-sm font-semibold text-[var(--text)]">Taste &amp; Constraint Deck</h3>
          <span
            data-testid="taste-stale-badge"
            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums ${
              staleCount > 0
                ? 'border-[var(--warn)] bg-[var(--warn-bg)] text-[var(--warn)]'
                : 'border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--muted)]'
            }`}
          >
            {staleCount} stale
          </span>
        </div>

        <div className="flex min-w-0 items-center gap-2 text-[11px] text-[var(--muted)]">
          <span className="whitespace-nowrap">Compiled slice</span>
          <div className="h-2 w-24 overflow-hidden rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)]">
            <div
              className="h-full transition-all"
              style={{
                width: `${meter.pct}%`,
                backgroundColor: meter.overLimit ? 'var(--danger)' : 'var(--accent)',
              }}
            />
          </div>
          <span
            data-testid="taste-slice-meter"
            className={`whitespace-nowrap font-medium tabular-nums ${meter.overLimit ? 'text-[var(--danger)]' : 'text-[var(--text)]'}`}
          >
            {meter.label}
          </span>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Preference buckets">
        {TABS.map((t) => {
          const active = tab === t.id
          const count = filterPreferences(items, t.id).length
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(t.id)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                  : 'border-[var(--border)] bg-[var(--surface-subtle)] text-[var(--muted)] hover:text-[var(--text)]'
              }`}
            >
              <span>{t.label}</span>
              <span className="text-[10px] tabular-nums opacity-80">{count}</span>
            </button>
          )
        })}
      </div>

      <form
        onSubmit={handleAdd}
        data-testid="taste-nl-add-form"
        className="flex flex-col gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2.5 sm:flex-row sm:items-center"
      >
        <select
          aria-label="Preference bucket"
          value={newBucket}
          onChange={(e) => setNewBucket(e.target.value as PreferenceBucket)}
          className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs text-[var(--text)]"
        >
          <option value="like">Like</option>
          <option value="dislike">Dislike</option>
          <option value="constraint">Constraint</option>
        </select>
        <input
          type="text"
          aria-label="Add a natural-language preference or rule"
          placeholder="Add a rule or taste note (e.g. Keep tables compact, never add right drawers)…"
          value={newText}
          onChange={(e) => setNewText(e.target.value)}
          className="min-w-0 flex-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--muted)]"
        />
        <input
          type="text"
          aria-label="Optional scope"
          placeholder="Scope (optional)"
          value={newScope}
          onChange={(e) => setNewScope(e.target.value)}
          className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs text-[var(--text)] placeholder:text-[var(--muted)] sm:w-32"
        />
        <button
          type="submit"
          disabled={submitting || !newText.trim()}
          className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md border border-[var(--accent-fill)] bg-[var(--accent-fill)] px-3 py-1.5 text-xs font-medium text-[var(--on-accent)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus size={12} aria-hidden="true" />
          <span>{submitting ? 'Saving…' : 'Add'}</span>
        </button>
      </form>

      {offlineNote && (
        <div
          role="status"
          className="rounded-md border border-[var(--border-subtle)] bg-[var(--raised)] px-3 py-2 text-xs text-[var(--muted)]"
        >
          {offlineNote}
        </div>
      )}

      {loading ? (
        <p className="m-0 text-xs text-[var(--muted)]">Loading preferences…</p>
      ) : visible.length === 0 ? (
        <p className="m-0 rounded-md border border-dashed border-[var(--border)] px-3 py-4 text-center text-xs text-[var(--muted)]">
          No entries in this view yet. Add one above or vote Keep / Never Again from Studio Dock.
        </p>
      ) : (
        <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 md:grid-cols-2">
          {visible.map((item) => {
            const isEditing = editingId === item.id
            const isRetired = item.status === 'retired'
            return (
              <li
                key={item.id}
                data-testid={`taste-card-${item.id}`}
                className="flex flex-col justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--raised)] p-3"
              >
                {isEditing ? (
                  <div className="flex flex-col gap-2">
                    <input
                      type="text"
                      aria-label="Edit preference text"
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                      className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)]"
                    />
                    <input
                      type="text"
                      aria-label="Edit preference scope"
                      placeholder="Scope (optional)"
                      value={editScope}
                      onChange={(e) => setEditScope(e.target.value)}
                      className="w-full rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs text-[var(--text)]"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--muted)]"
                      >
                        <X size={11} aria-hidden="true" /> Cancel
                      </button>
                      <button
                        type="button"
                        disabled={busyId === item.id || !editText.trim()}
                        onClick={() => handleSaveEdit(item)}
                        className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--accent-fill)] bg-[var(--accent-fill)] px-2 py-1 text-[11px] font-medium text-[var(--on-accent)]"
                      >
                        <Check size={11} aria-hidden="true" /> Save
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide">
                        <span className="rounded border border-[var(--border-subtle)] bg-[var(--surface)] px-1.5 py-0.5 text-[var(--muted)]">
                          {item.bucket}
                        </span>
                        {item.scope && (
                          <span className="rounded border border-[var(--border-subtle)] bg-[var(--info-bg)] px-1.5 py-0.5 normal-case text-[var(--info)]">
                            {item.scope}
                          </span>
                        )}
                        {item.stale && !isRetired && (
                          <span className="rounded border border-[var(--warn)] bg-[var(--warn-bg)] px-1.5 py-0.5 normal-case text-[var(--warn)]">
                            Stale{item.age_days ? ` (${item.age_days}d)` : ''}
                          </span>
                        )}
                      </div>
                      <p className="m-0 text-xs leading-snug text-[var(--text)]">{item.text}</p>
                    </div>

                    <div className="flex items-center justify-end gap-1.5 pt-1">
                      {!isRetired && (
                        <button
                          type="button"
                          onClick={() => startEdit(item)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          <Pencil size={11} aria-hidden="true" /> Edit
                        </button>
                      )}
                      {isRetired ? (
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleRestore(item.id)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--accent)] bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--text)]"
                        >
                          <RotateCcw size={11} aria-hidden="true" /> Restore
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          onClick={() => handleRetire(item.id)}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--danger)] hover:border-[var(--danger)] hover:bg-[var(--danger-bg)]"
                        >
                          <Trash2 size={11} aria-hidden="true" /> Prune
                        </button>
                      )}
                    </div>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
