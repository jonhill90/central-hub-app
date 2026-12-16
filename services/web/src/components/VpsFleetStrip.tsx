'use client'

import { useEffect, useState } from 'react'
import { PAPERCLIP_OVERVIEW_API, type PaperclipOverviewView } from '@/lib/paperclip'

export type VpsFleetSection = 'agents' | 'work' | 'loops' | 'chat'

const SECTION_TITLE: Record<VpsFleetSection, string> = {
  agents: 'Live VPS Agents (Paperclip)',
  work: 'Live VPS Tasks (Paperclip)',
  loops: 'Live VPS Bounded Loops & Routines (Paperclip)',
  chat: 'Live VPS Fleet Status (Paperclip)',
}

/** Compact read-only cockpit strip surfacing live VPS agents, tasks, and bounded loops across /agents, /work, /loops and /chat.
 *  Fetches /api/v1/workbench/paperclip/overview on mount when enabled so SSR never blocks on the gated egress proxy.
 *  Uses only theme CSS tokens (zero hex literals). */
export function VpsFleetStrip({
  section,
  enabled = true,
  initial = null,
}: {
  section: VpsFleetSection
  enabled?: boolean
  initial?: PaperclipOverviewView | null
}) {
  const [view, setView] = useState<PaperclipOverviewView | null>(initial)

  useEffect(() => {
    if (!enabled || initial !== null) return
    let alive = true
    fetch(`${PAPERCLIP_OVERVIEW_API}?limit=20`, { credentials: 'same-origin', cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) return null
        const body = await res.json().catch(() => null)
        if (!body || body.ok !== true || !body.result) return null
        return { state: 'on' as const, overview: body.result, note: body.result.note ?? null }
      })
      .then((next) => {
        if (alive && next) setView(next)
      })
      .catch(() => {})
    return () => { alive = false }
  }, [enabled, initial])

  if (!view || view.state !== 'on' || !view.overview) return null

  const ov = view.overview
  const hasItems = ov.agents.length > 0 || ov.tasks.length > 0 || ov.routines.length > 0
  if (!hasItems && !ov.note) return null

  return (
    <section
      aria-label={SECTION_TITLE[section]}
      data-testid={`vps-fleet-strip-${section}`}
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: '8px 12px',
        padding: '8px 12px',
        marginBottom: '12px',
        background: 'var(--surface-subtle)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius)',
        fontSize: '13px',
      }}
    >
      <strong style={{ color: 'var(--text)' }}>{SECTION_TITLE[section]}</strong>
      <span className="muted">
        {ov.agents.length} agents · {ov.tasks.length} tasks · {ov.routines.length} routines
      </span>
      {section === 'agents' && ov.agents.slice(0, 6).map((a) => (
        <span
          key={a.id}
          style={{
            padding: '2px 8px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
            color: 'var(--text)',
          }}
        >
          {a.name} <span className="muted">({a.status})</span>
        </span>
      ))}
      {section === 'work' && ov.tasks.slice(0, 5).map((t) => (
        <span
          key={t.id}
          style={{
            padding: '2px 8px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
            color: 'var(--text)',
          }}
        >
          {t.identifier ? `${t.identifier}: ` : ''}{t.title} <span className="muted">({t.status})</span>
        </span>
      ))}
      {section === 'loops' && ov.routines.slice(0, 5).map((r) => (
        <span
          key={r.id}
          style={{
            padding: '2px 8px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
            color: 'var(--text)',
          }}
        >
          {r.title} <span className="muted">({r.status}{r.cronExpression ? ` · ${r.cronExpression}` : ''})</span>
        </span>
      ))}
      {section === 'chat' && ov.agents.slice(0, 4).map((a) => (
        <span
          key={a.id}
          style={{
            padding: '2px 8px',
            background: 'var(--surface)',
            border: '1px solid var(--border-subtle)',
            borderRadius: 'var(--radius)',
            color: 'var(--text)',
          }}
        >
          {a.name} <span className="muted">({a.adapterType ?? a.role ?? a.status})</span>
        </span>
      ))}
      {ov.note && <span className="muted">{ov.note}</span>}
    </section>
  )
}
