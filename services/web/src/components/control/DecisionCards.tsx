'use client'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { CheckCircle2, X, XCircle } from 'lucide-react'

export type DecisionOutcome = 'approve_a' | 'approve_b' | 'reject'

export interface DecisionOption {
  label: string
  summary: string
  cost: string
  risk: string
  speed: string
}

export interface DecisionCardItem {
  id: string
  title: string
  question: string
  option_a: DecisionOption
  option_b: DecisionOption
  status: 'pending' | 'approved_a' | 'approved_b' | 'rejected'
  rationale?: string | null
}

function normalizeOption(raw: unknown, fallbackLabel: string): DecisionOption {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const tradeoffs = r.tradeoffs && typeof r.tradeoffs === 'object' ? (r.tradeoffs as Record<string, unknown>) : {}
  return {
    label: String(r.label ?? fallbackLabel),
    summary: String(r.summary ?? r.description ?? ''),
    cost: String(tradeoffs.cost ?? r.cost ?? '—'),
    risk: String(tradeoffs.risk ?? r.risk ?? '—'),
    speed: String(tradeoffs.speed ?? r.speed ?? '—'),
  }
}

export function normalizeDecisionCard(raw: unknown): DecisionCardItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const id = String(r.id ?? r.card_id ?? '').trim()
  if (!id) return null
  const rawStatus = String(r.status ?? r.decision ?? 'pending').toLowerCase()
  const status: DecisionCardItem['status'] =
    rawStatus === 'approved_a' || rawStatus === 'approve_a'
      ? 'approved_a'
      : rawStatus === 'approved_b' || rawStatus === 'approve_b'
        ? 'approved_b'
        : rawStatus === 'rejected' || rawStatus === 'reject'
          ? 'rejected'
          : 'pending'
  return {
    id,
    title: String(r.title ?? id),
    question: String(r.context ?? r.question ?? r.summary ?? ''),
    option_a: normalizeOption(r.option_a ?? r.a, 'Option A'),
    option_b: normalizeOption(r.option_b ?? r.b, 'Option B'),
    status,
    rationale: typeof r.rationale === 'string' && r.rationale.trim() ? r.rationale.trim() : null,
  }
}

export function decisionBadgeLabel(status: DecisionCardItem['status']): string | null {
  if (status === 'approved_a') return 'Approved A'
  if (status === 'approved_b') return 'Approved B'
  if (status === 'rejected') return 'Rejected'
  return null
}

export function DecisionCards() {
  const [cards, setCards] = useState<DecisionCardItem[]>([])
  const [loading, setLoading] = useState(true)
  const [offlineNote, setOfflineNote] = useState<string | null>(null)
  const [busyCardId, setBusyCardId] = useState<string | null>(null)
  const [rejectingCard, setRejectingCard] = useState<DecisionCardItem | null>(null)
  const [rationale, setRationale] = useState('')

  const loadCards = useCallback(async () => {
    try {
      const res = await fetch('/api/v1/decisions/cards', { cache: 'no-store' })
      if (!res.ok) {
        setOfflineNote(
          res.status === 503
            ? 'Decision cards backend is not configured (LOOP_ENGINE_API_URL unset).'
            : `Unable to load decision cards (HTTP ${res.status}).`,
        )
        setLoading(false)
        return
      }
      const raw = (await res.json()) as Record<string, unknown>
      const rawList = Array.isArray(raw.cards)
        ? raw.cards
        : Array.isArray(raw.items)
          ? raw.items
          : []
      setCards(rawList.map(normalizeDecisionCard).filter((x): x is DecisionCardItem => x !== null))
      setOfflineNote(null)
    } catch {
      setOfflineNote('Decision cards endpoint unreachable.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadCards()
  }, [loadCards])

  // Escape closes the centered reject rationale modal
  useEffect(() => {
    if (!rejectingCard) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setRejectingCard(null)
        setRationale('')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rejectingCard])

  const submitDecision = async (
    cardId: string,
    decision: DecisionOutcome,
    reason?: string,
  ) => {
    setBusyCardId(cardId)
    try {
      const res = await fetch('/api/v1/decisions/cards', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Central-Hub-Action': '1',
        },
        body: JSON.stringify({
          card_id: cardId,
          decision,
          rationale: reason?.trim() || undefined,
        }),
      })
      if (!res.ok) {
        setOfflineNote(`Could not submit decision (HTTP ${res.status}).`)
        return
      }
      const nextStatus: DecisionCardItem['status'] =
        decision === 'approve_a'
          ? 'approved_a'
          : decision === 'approve_b'
            ? 'approved_b'
            : 'rejected'
      setCards((prev) =>
        prev.map((c) =>
          c.id === cardId
            ? { ...c, status: nextStatus, rationale: reason?.trim() || c.rationale }
            : c,
        ),
      )
      setRejectingCard(null)
      setRationale('')
      window.dispatchEvent(new CustomEvent('hub:decisions-updated'))
    } catch {
      setOfflineNote('Decision cards endpoint unreachable.')
    } finally {
      setBusyCardId(null)
    }
  }

  const handleRejectSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!rejectingCard || !rationale.trim()) return
    void submitDecision(rejectingCard.id, 'reject', rationale)
  }

  const renderOption = (opt: DecisionOption, heading: string) => (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-semibold uppercase tracking-wide text-[var(--accent)]">
          {heading}
        </span>
        <span className="truncate text-xs font-medium text-[var(--text)]">{opt.label}</span>
      </div>
      {opt.summary && <p className="m-0 text-xs leading-snug text-[var(--muted)]">{opt.summary}</p>}
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-[var(--border-subtle)] pt-2 text-[11px]">
        <dt className="text-[var(--muted)]">Cost</dt>
        <dd className="m-0 font-medium text-[var(--text)]">{opt.cost}</dd>
        <dt className="text-[var(--muted)]">Risk</dt>
        <dd className="m-0 font-medium text-[var(--text)]">{opt.risk}</dd>
        <dt className="text-[var(--muted)]">Speed</dt>
        <dd className="m-0 font-medium text-[var(--text)]">{opt.speed}</dd>
      </dl>
    </div>
  )

  return (
    <section
      id="decision-cards"
      tabIndex={-1}
      aria-label="Visual A/B Decision Cards"
      data-testid="decision-cards-section"
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="m-0 text-sm font-semibold text-[var(--text)]">Visual A/B Decision Cards</h3>
        <span className="text-[11px] text-[var(--muted)] tabular-nums">
          {cards.filter((c) => c.status === 'pending').length} pending
        </span>
      </div>

      {offlineNote && (
        <div
          role="status"
          className="rounded-md border border-[var(--border-subtle)] bg-[var(--raised)] px-3 py-2 text-xs text-[var(--muted)]"
        >
          {offlineNote}
        </div>
      )}

      {loading ? (
        <p className="m-0 text-xs text-[var(--muted)]">Loading decision cards…</p>
      ) : cards.length === 0 ? (
        <p className="m-0 rounded-md border border-dashed border-[var(--border)] px-3 py-4 text-center text-xs text-[var(--muted)]">
          No pending A/B decisions right now.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {cards.map((card) => {
            const badge = decisionBadgeLabel(card.status)
            const busy = busyCardId === card.id
            return (
              <article
                key={card.id}
                data-testid={`decision-card-${card.id}`}
                className="flex flex-col gap-3 rounded-md border border-[var(--border)] bg-[var(--raised)] p-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <h4 className="m-0 text-sm font-semibold text-[var(--text)]">{card.title}</h4>
                    {card.question && (
                      <p className="m-0 mt-0.5 text-xs text-[var(--muted)]">{card.question}</p>
                    )}
                  </div>
                  {badge && (
                    <span
                      data-testid={`decision-badge-${card.id}`}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                        card.status === 'rejected'
                          ? 'border-[var(--danger)] bg-[var(--danger-bg)] text-[var(--danger)]'
                          : 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                      }`}
                    >
                      {card.status === 'rejected' ? (
                        <XCircle size={12} aria-hidden="true" />
                      ) : (
                        <CheckCircle2 size={12} className="text-[var(--accent)]" aria-hidden="true" />
                      )}
                      {badge}
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {renderOption(card.option_a, 'Option A')}
                  {renderOption(card.option_b, 'Option B')}
                </div>

                {card.rationale && (
                  <p className="m-0 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--muted)]">
                    Rationale: <span className="text-[var(--text)]">{card.rationale}</span>
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submitDecision(card.id, 'approve_a')}
                    className="cursor-pointer rounded-md border border-[var(--accent-fill)] bg-[var(--accent-fill)] px-3 py-1.5 text-xs font-medium text-[var(--on-accent)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Approve A
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void submitDecision(card.id, 'approve_b')}
                    className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Approve B
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setRejectingCard(card)
                      setRationale(card.rationale ?? '')
                    }}
                    className="cursor-pointer rounded-md border border-[var(--danger)] bg-[var(--danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Reject + Why
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      )}

      {rejectingCard && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Reject decision rationale"
          data-testid="decision-reject-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg)]/70 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setRejectingCard(null)
              setRationale('')
            }
          }}
        >
          <form
            onSubmit={handleRejectSubmit}
            className="flex w-full max-w-md flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-4 text-[var(--text)] shadow-lg"
          >
            <div className="flex items-center justify-between gap-2">
              <h4 className="m-0 text-sm font-semibold text-[var(--text)]">
                Reject &ldquo;{rejectingCard.title}&rdquo;
              </h4>
              <button
                type="button"
                aria-label="Close reject dialog"
                onClick={() => {
                  setRejectingCard(null)
                  setRationale('')
                }}
                className="cursor-pointer rounded border-0 bg-transparent p-1 text-[var(--muted)] hover:text-[var(--text)]"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <textarea
              autoFocus
              rows={3}
              aria-label="Rejection rationale"
              placeholder="Explain why neither option fits and what should change…"
              value={rationale}
              onChange={(e) => setRationale(e.target.value)}
              className="w-full rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] p-2 text-xs text-[var(--text)] placeholder:text-[var(--muted)]"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setRejectingCard(null)
                  setRationale('')
                }}
                className="cursor-pointer rounded-md border border-[var(--border)] bg-[var(--surface-subtle)] px-3 py-1.5 text-xs text-[var(--text)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!rationale.trim() || busyCardId === rejectingCard.id}
                className="cursor-pointer rounded-md border border-[var(--danger)] bg-[var(--danger-bg)] px-3 py-1.5 text-xs font-medium text-[var(--danger)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Submit Rejection
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  )
}
