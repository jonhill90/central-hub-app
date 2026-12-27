'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  Activity,
  BookOpen,
  GitBranch,
  MessageSquare,
  Monitor,
  RefreshCw,
  Timer,
} from 'lucide-react'
import { NowStrip } from '@/components/control/NowStrip'
import { TasteConstraintDeck } from '@/components/control/TasteConstraintDeck'
import { DecisionCards } from '@/components/control/DecisionCards'

type LoadState<T> = {
  loading: boolean
  data: T | null
  error: string | null
  status: number | null
}

function useJsonWidget<T>(url: string, reloadTick: number): LoadState<T> {
  const [state, setState] = useState<LoadState<T>>({
    loading: true,
    data: null,
    error: null,
    status: null,
  })

  useEffect(() => {
    let active = true
    setState((prev) => ({ ...prev, loading: true, error: null }))
    fetch(url, { cache: 'no-store' })
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as T | null
        if (!active) return
        if (res.ok && json) {
          setState({ loading: false, data: json, error: null, status: res.status })
        } else {
          const msg =
            json && typeof json === 'object' && 'error' in (json as Record<string, unknown>)
              ? String((json as Record<string, unknown>).error)
              : `HTTP ${res.status}`
          setState({ loading: false, data: json, error: msg, status: res.status })
        }
      })
      .catch(() => {
        if (!active) return
        setState({ loading: false, data: null, error: 'Network unavailable', status: null })
      })
    return () => {
      active = false
    }
  }, [url, reloadTick])

  return state
}

function WidgetHeader({
  title,
  icon,
  href,
  onReload,
}: {
  title: string
  icon: React.ReactNode
  href?: string
  onReload?: () => void
}) {
  return (
    <div className="hub-card-head">
      <span className="hub-card-title">
        {icon}
        <span>{title}</span>
      </span>
      <span className="flex items-center gap-2">
        {onReload && (
          <button
            type="button"
            className="hub-icon-btn"
            aria-label={`Refresh ${title}`}
            title={`Refresh ${title}`}
            onClick={onReload}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        )}
        {href && (
          <Link href={href} className="text-xs font-medium text-[var(--accent)] no-underline hover:underline">
            Open
          </Link>
        )}
      </span>
    </div>
  )
}

export function OpsBriefWidget({ title = 'Ops Brief' }: { title?: string }) {
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/ops/brief', tick)
  const items = Array.isArray(state.data?.items)
    ? (state.data.items as Array<Record<string, unknown>>)
    : Array.isArray(state.data?.sections)
      ? (state.data.sections as Array<Record<string, unknown>>)
      : []
  const summary =
    typeof state.data?.summary === 'string'
      ? state.data.summary
      : typeof state.data?.headline === 'string'
        ? state.data.headline
        : null

  return (
    <div className="hub-card" data-testid="widget-ops-brief">
      <WidgetHeader
        title={title}
        icon={<Activity size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/ops"
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {state.loading ? (
          <span className="text-[var(--muted)]">Loading live ops brief…</span>
        ) : state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : (
          <div className="flex flex-col gap-2">
            {summary && <p className="m-0 leading-relaxed text-[var(--text)]">{summary}</p>}
            {items.length > 0 ? (
              <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                {items.slice(0, 5).map((item, idx) => (
                  <li
                    key={String(item.id ?? idx)}
                    className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
                  >
                    <span className="font-medium text-[var(--text)]">
                      {String(item.title ?? item.label ?? item.name ?? `Brief item ${idx + 1}`)}
                    </span>
                    {item.detail ? (
                      <span className="ml-2 text-[var(--muted)]">{String(item.detail)}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              !summary && <span className="text-[var(--muted)]">Ops brief connected — no active alerts.</span>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

export function SpeedrunWidget({ title = 'Speedrun' }: { title?: string }) {
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/speedrun', tick)
  const splits = Array.isArray(state.data?.active_splits)
    ? (state.data.active_splits as Array<Record<string, unknown>>)
    : []
  const needsYou = Array.isArray(state.data?.needs_you)
    ? (state.data.needs_you as Array<Record<string, unknown>>)
    : []

  return (
    <div className="hub-card" data-testid="widget-speedrun">
      <WidgetHeader
        title={title}
        icon={<Timer size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/studio?view=speedrun"
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {state.loading ? (
          <span className="text-[var(--muted)]">Loading speedrun splits…</span>
        ) : state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
              <div className="text-[10.5px] uppercase text-[var(--muted)]">Active Splits</div>
              <div className="mt-0.5 text-lg font-semibold text-[var(--text)]">{splits.length}</div>
            </div>
            <div className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-2">
              <div className="text-[10.5px] uppercase text-[var(--muted)]">Needs You</div>
              <div className="mt-0.5 text-lg font-semibold text-[var(--text)]">{needsYou.length}</div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

export function TechTreeWidget({ title = 'Tech Tree' }: { title?: string }) {
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/tech-tree', tick)
  const nodes = Array.isArray(state.data?.nodes)
    ? (state.data.nodes as Array<Record<string, unknown>>)
    : Array.isArray(state.data?.tracks)
      ? (state.data.tracks as Array<Record<string, unknown>>)
      : []

  return (
    <div className="hub-card" data-testid="widget-tech-tree">
      <WidgetHeader
        title={title}
        icon={<GitBranch size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/tech-tree"
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {state.loading ? (
          <span className="text-[var(--muted)]">Loading tech tree…</span>
        ) : state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : nodes.length === 0 ? (
          <span className="text-[var(--muted)]">Tech tree connected — no unlocked milestones reported yet.</span>
        ) : (
          <div className="flex flex-col gap-1.5">
            {nodes.slice(0, 6).map((n, idx) => (
              <div
                key={String(n.id ?? idx)}
                className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
              >
                <span className="truncate font-medium text-[var(--text)]">
                  {String(n.title ?? n.name ?? n.label ?? `Node ${idx + 1}`)}
                </span>
                <span className="shrink-0 font-mono text-[10px] uppercase text-[var(--accent)]">
                  {String(n.status ?? n.tier ?? 'active')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function NowStripWidget() {
  return (
    <div data-testid="widget-now-strip">
      <NowStrip />
    </div>
  )
}

export function TasteConstraintDeckWidget() {
  return (
    <div data-testid="widget-taste-constraint-deck">
      <TasteConstraintDeck />
    </div>
  )
}

export function DecisionCardsWidget() {
  return (
    <div data-testid="widget-decision-cards">
      <DecisionCards />
    </div>
  )
}

export function SubagentChatWidget({ title = 'Subagent Chat' }: { title?: string }) {
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/chat/subagents', tick)
  const threads = Array.isArray(state.data?.threads)
    ? (state.data.threads as Array<Record<string, unknown>>)
    : Array.isArray(state.data?.messages)
      ? (state.data.messages as Array<Record<string, unknown>>)
      : Array.isArray(state.data?.items)
        ? (state.data.items as Array<Record<string, unknown>>)
        : []

  return (
    <div className="hub-card" data-testid="widget-subagent-chat">
      <WidgetHeader
        title={title}
        icon={<MessageSquare size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/chat"
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {state.loading ? (
          <span className="text-[var(--muted)]">Loading subagent feed…</span>
        ) : state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : threads.length === 0 ? (
          <span className="text-[var(--muted)]">Subagent feed live — no active subagent messages yet.</span>
        ) : (
          <div className="flex flex-col gap-1.5">
            {threads.slice(0, 5).map((m, idx) => (
              <div
                key={String(m.id ?? idx)}
                className="flex flex-col gap-0.5 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
              >
                <span className="font-mono text-[10.5px] font-semibold text-[var(--accent)]">
                  {String(m.agent ?? m.sender ?? m.title ?? `subagent-${idx + 1}`)}
                </span>
                <span className="truncate text-[var(--text)]">
                  {String(m.text ?? m.summary ?? m.preview ?? 'Connected')}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function ScreensWallWidget({ title = 'Screens Wall' }: { title?: string }) {
  const [tick, setTick] = useState(0)
  const state = useJsonWidget<Record<string, unknown>>('/api/v1/screens/wall', tick)
  const screens = Array.isArray(state.data?.screens)
    ? (state.data.screens as Array<Record<string, unknown>>)
    : Array.isArray(state.data?.tiles)
      ? (state.data.tiles as Array<Record<string, unknown>>)
      : []

  return (
    <div className="hub-card" data-testid="widget-screens-wall">
      <WidgetHeader
        title={title}
        icon={<Monitor size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/screens"
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="p-3 text-xs">
        {state.loading ? (
          <span className="text-[var(--muted)]">Probing screen wall…</span>
        ) : state.error ? (
          <span className="text-[var(--muted)]" data-status={state.status ?? 'offline'}>
            Standby ({state.error})
          </span>
        ) : screens.length === 0 ? (
          <span className="text-[var(--muted)]">Screen wall online — 0 active remote displays attached.</span>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {screens.slice(0, 6).map((s, idx) => (
              <div
                key={String(s.id ?? idx)}
                className="flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-2"
              >
                <span className="truncate font-medium text-[var(--text)]">
                  {String(s.title ?? s.label ?? s.id ?? `Screen ${idx + 1}`)}
                </span>
                <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--accent)]" />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export function DictionaryWidget({ title = 'Dictionary' }: { title?: string }) {
  const [query, setQuery] = useState('')
  const [tick, setTick] = useState(0)
  const url = `/api/v1/dictionary?page=1${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''}`
  const state = useJsonWidget<{ items?: Array<Record<string, unknown>>; total?: number }>(url, tick)
  const items = Array.isArray(state.data?.items) ? state.data.items : []

  return (
    <div className="hub-card" data-testid="widget-dictionary">
      <WidgetHeader
        title={title}
        icon={<BookOpen size={14} className="text-[var(--accent)]" aria-hidden="true" />}
        href="/dictionary"
        onReload={() => setTick((t) => t + 1)}
      />
      <div className="flex flex-col gap-2 p-3 text-xs">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search visual dictionary…"
          className="hub-studio-input w-full"
          aria-label="Search visual dictionary"
        />
        {state.loading ? (
          <span className="text-[var(--muted)]">Searching dictionary…</span>
        ) : state.error ? (
          <span className="text-[var(--muted)]">Standby ({state.error})</span>
        ) : items.length === 0 ? (
          <span className="text-[var(--muted)]">No matching entries.</span>
        ) : (
          <div className="flex flex-col gap-1.5">
            {items.slice(0, 5).map((item, idx) => (
              <div
                key={String(item.id ?? item.term ?? idx)}
                className="rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2.5 py-1.5"
              >
                <div className="font-medium text-[var(--text)]">
                  {String(item.term ?? item.title ?? item.name ?? `Entry ${idx + 1}`)}
                </div>
                {item.definition || item.summary ? (
                  <div className="mt-0.5 truncate text-[var(--muted)]">
                    {String(item.definition ?? item.summary)}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
