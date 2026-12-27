'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, ChevronLeft, ChevronRight, Inbox, MessageSquarePlus, RefreshCw, Send } from 'lucide-react'

export type HarnessEventItem = {
  event_id: string
  harness: string
  session_id: string | null
  event_type: string
  tool_name: string | null
  summary: string | null
  message: string | null
  metadata?: Record<string, unknown> | null
  actor?: string | null
  occurred_at: string
  recorded_at?: string
}

export type ThreadAckRecord = {
  thread_id: string
  action: 'ack' | 'reply' | 'spawn_fresh'
  note: string | null
  actor: string | null
  acked_at: string
  last_event_id: string | null
}

export type HarnessThread = {
  thread_id: string
  harness: string
  event_count: number
  last_event_at: string
  last_event_type: string
  last_summary: string
  needs_ack: boolean
  ack: ThreadAckRecord | null
  events: HarnessEventItem[]
}

type EventsApiResponse = {
  available?: boolean
  events?: HarnessEventItem[]
  threads?: HarnessThread[]
  needs_ack_count?: number
  reason?: string
}

function groupEventsIntoThreads(events: HarnessEventItem[]): HarnessThread[] {
  const buckets = new Map<string, HarnessEventItem[]>()
  for (const ev of events) {
    const tid = ev.session_id || ev.event_id
    const list = buckets.get(tid) ?? []
    list.push(ev)
    buckets.set(tid, list)
  }
  const threads: HarnessThread[] = []
  for (const [threadId, list] of buckets.entries()) {
    const ordered = [...list].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
    const last = ordered[ordered.length - 1]
    threads.push({
      thread_id: threadId,
      harness: last.harness,
      event_count: ordered.length,
      last_event_at: last.occurred_at,
      last_event_type: last.event_type,
      last_summary: last.summary || last.message || last.tool_name || last.event_type,
      needs_ack: true,
      ack: null,
      events: ordered,
    })
  }
  threads.sort((a, b) => b.last_event_at.localeCompare(a.last_event_at))
  return threads
}

function formatShortTime(iso: string): string {
  const dt = new Date(iso)
  if (Number.isNaN(dt.getTime())) return iso
  return dt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function AckInboxWidget({ title = 'Needs Your Ack' }: { title?: string }) {
  const [threads, setThreads] = useState<HarnessThread[]>([])
  const [loading, setLoading] = useState(true)
  const [available, setAvailable] = useState(true)
  const [filterUnacked, setFilterUnacked] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [stepIndex, setStepIndex] = useState(0)
  const [noteOpen, setNoteOpen] = useState<'reply' | 'spawn_fresh' | null>(null)
  const [noteText, setNoteText] = useState('')
  const [busy, setBusy] = useState(false)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)

  const loadThreads = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/v1/workbench/harness/events?include_threads=1', {
        cache: 'no-store',
      })
      if (!res.ok) {
        setAvailable(false)
        return
      }
      const data = (await res.json()) as EventsApiResponse
      setAvailable(data.available !== false)
      const nextThreads = Array.isArray(data.threads)
        ? data.threads
        : groupEventsIntoThreads(Array.isArray(data.events) ? data.events : [])
      setThreads(nextThreads)
      if (nextThreads.length > 0 && !selectedId) {
        setSelectedId(nextThreads[0].thread_id)
        setStepIndex(Math.max(0, nextThreads[0].events.length - 1))
      }
    } catch {
      setAvailable(false)
    } finally {
      setLoading(false)
    }
  }, [selectedId])

  useEffect(() => {
    void loadThreads()
  }, [loadThreads])

  const needsAckCount = useMemo(
    () => threads.filter((t) => t.needs_ack).length,
    [threads],
  )

  const visibleThreads = useMemo(
    () => (filterUnacked ? threads.filter((t) => t.needs_ack) : threads),
    [threads, filterUnacked],
  )

  const selectedThread = useMemo(
    () => threads.find((t) => t.thread_id === selectedId) ?? visibleThreads[0] ?? null,
    [threads, visibleThreads, selectedId],
  )

  const clampedIndex = selectedThread
    ? Math.min(Math.max(0, stepIndex), Math.max(0, selectedThread.events.length - 1))
    : 0
  const activeEvent = selectedThread?.events[clampedIndex] ?? null

  const selectThread = (thread: HarnessThread) => {
    setSelectedId(thread.thread_id)
    setStepIndex(Math.max(0, thread.events.length - 1))
    setNoteOpen(null)
    setNoteText('')
    setStatusMessage(null)
  }

  const submitAction = async (action: 'ack' | 'reply' | 'spawn_fresh', note?: string) => {
    if (!selectedThread || busy) return
    setBusy(true)
    setStatusMessage(null)
    try {
      const res = await fetch(
        `/api/v1/workbench/harness/threads/${encodeURIComponent(selectedThread.thread_id)}/ack`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            note: note && note.trim() ? note.trim() : null,
          }),
        },
      )
      if (!res.ok) {
        setStatusMessage(`Action failed (HTTP ${res.status})`)
        return
      }
      setStatusMessage(
        action === 'ack'
          ? 'Acknowledged'
          : action === 'reply'
            ? 'Reply recorded'
            : 'Spawn fresh queued',
      )
      setNoteOpen(null)
      setNoteText('')
      await loadThreads()
    } catch {
      setStatusMessage('Network error submitting action')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      data-testid="ack-inbox-widget"
      aria-label={title}
      className="flex flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-[var(--fg)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Inbox size={14} className="text-[var(--accent)]" aria-hidden="true" />
          <h3 className="text-sm font-semibold">{title}</h3>
          <span className="rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-2 py-0.5 font-mono text-[11px] tabular-nums">
            {needsAckCount}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFilterUnacked((prev) => !prev)}
            className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[11px] font-medium hover:border-[var(--accent)]"
          >
            {filterUnacked ? 'Showing Unacked' : 'All Threads'}
          </button>
          <button
            type="button"
            onClick={() => void loadThreads()}
            aria-label="Refresh inbox"
            className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-1 hover:border-[var(--accent)]"
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      {!available ? (
        <p className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-xs text-[var(--muted)]">
          Harness telemetry stream offline.
        </p>
      ) : null}

      {loading && threads.length === 0 ? (
        <p className="text-xs text-[var(--muted)]">Loading threads…</p>
      ) : null}

      {!loading && visibleThreads.length === 0 ? (
        <p className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-3 py-4 text-center text-xs text-[var(--muted)]">
          Inbox clear — no threads waiting.
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <ul className="flex max-h-64 flex-col gap-1.5 overflow-y-auto pr-1">
            {visibleThreads.map((thread) => {
              const active = selectedThread?.thread_id === thread.thread_id
              return (
                <li key={thread.thread_id}>
                  <button
                    type="button"
                    data-testid="ack-thread-item"
                    onClick={() => selectThread(thread)}
                    className={`flex w-full flex-col gap-1 rounded-md border px-2.5 py-2 text-left text-xs transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--surface-2)]'
                        : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 font-mono text-[10px]">
                        {thread.harness}
                      </span>
                      <span className="font-mono text-[10px] text-[var(--muted)]">
                        {formatShortTime(thread.last_event_at)}
                      </span>
                    </div>
                    <div className="truncate font-medium">{thread.last_summary}</div>
                    <div className="flex items-center justify-between font-mono text-[10px] text-[var(--muted)]">
                      <span>{thread.event_count} events</span>
                      <span>{thread.needs_ack ? 'needs ack' : thread.ack?.action ?? 'acked'}</span>
                    </div>
                  </button>
                </li>
              )
            })}
          </ul>

          {selectedThread ? (
            <div className="flex flex-col gap-2.5 rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-mono font-medium">{selectedThread.thread_id}</span>
                <span className="shrink-0 font-mono text-[10px] text-[var(--muted)]">
                  Step {selectedThread.events.length === 0 ? 0 : clampedIndex + 1} /{' '}
                  {selectedThread.events.length}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label="Previous turn"
                  disabled={clampedIndex <= 0}
                  onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                  className="rounded border border-[var(--border)] bg-[var(--surface)] p-1 disabled:opacity-40"
                >
                  <ChevronLeft size={12} aria-hidden="true" />
                </button>
                <input
                  data-testid="ack-replay-scrubber"
                  type="range"
                  min={0}
                  max={Math.max(0, selectedThread.events.length - 1)}
                  value={clampedIndex}
                  onChange={(e) => setStepIndex(Number(e.target.value))}
                  aria-label="Conversation replay scrubber"
                  className="flex-1 accent-[var(--accent)]"
                />
                <button
                  type="button"
                  aria-label="Next turn"
                  disabled={clampedIndex >= selectedThread.events.length - 1}
                  onClick={() =>
                    setStepIndex((i) => Math.min(Math.max(0, selectedThread.events.length - 1), i + 1))
                  }
                  className="rounded border border-[var(--border)] bg-[var(--surface)] p-1 disabled:opacity-40"
                >
                  <ChevronRight size={12} aria-hidden="true" />
                </button>
              </div>

              {activeEvent ? (
                <div className="flex flex-col gap-1 rounded border border-[var(--border)] bg-[var(--surface)] p-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[var(--muted)]">
                    <span>
                      {activeEvent.event_type}
                      {activeEvent.tool_name ? ` · ${activeEvent.tool_name}` : ''}
                    </span>
                    <span>{formatShortTime(activeEvent.occurred_at)}</span>
                  </div>
                  {activeEvent.summary ? <div className="font-medium">{activeEvent.summary}</div> : null}
                  {activeEvent.message ? (
                    <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-[var(--muted)]">
                      {activeEvent.message}
                    </pre>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="ack-btn-acknowledge"
                  disabled={busy}
                  onClick={() => void submitAction('ack')}
                  className="inline-flex items-center gap-1 rounded border border-[var(--accent)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                >
                  <CheckCircle2 size={12} aria-hidden="true" />
                  Acknowledge
                </button>
                <button
                  type="button"
                  data-testid="ack-btn-reply"
                  disabled={busy}
                  onClick={() => setNoteOpen((prev) => (prev === 'reply' ? null : 'reply'))}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium hover:border-[var(--accent)] disabled:opacity-50"
                >
                  <Send size={12} aria-hidden="true" />
                  Reply
                </button>
                <button
                  type="button"
                  data-testid="ack-btn-spawn-fresh"
                  disabled={busy}
                  onClick={() =>
                    setNoteOpen((prev) => (prev === 'spawn_fresh' ? null : 'spawn_fresh'))
                  }
                  className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium hover:border-[var(--accent)] disabled:opacity-50"
                >
                  <MessageSquarePlus size={12} aria-hidden="true" />
                  Spawn Fresh Thread
                </button>
              </div>

              {noteOpen ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submitAction(noteOpen, noteText)
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    type="text"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder={
                      noteOpen === 'reply'
                        ? 'Enter scrubbed reply note…'
                        : 'Optional seed prompt for fresh thread…'
                    }
                    className="flex-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-xs outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded border border-[var(--accent)] bg-[var(--surface)] px-2.5 py-1 text-[11px] font-medium disabled:opacity-50"
                  >
                    Send
                  </button>
                </form>
              ) : null}

              {statusMessage ? (
                <p role="status" className="font-mono text-[11px] text-[var(--muted)]">
                  {statusMessage}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  )
}
