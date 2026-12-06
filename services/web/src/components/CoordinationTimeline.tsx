'use client'
// /agents' Live Coordination Timeline (spec 0050, coordination-timeline.ts): handoffs, claims, loop runs and box
// launches, newest first, each with the agent's brand mark when its model names one. Auto-refresh (off until turned on)
// reads the board, the runs and the boxes again every 5 seconds through the app's own routes; a read that fails keeps
// the last list and says so. Nothing here changes anything.
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Activity, ArrowRightLeft, Box, Hand, RefreshCw } from 'lucide-react'
import { buildTimeline, timelineCounts, type TimelineInput, type TimelineKind } from '@/lib/coordination-timeline'
import type { RunList } from '@/lib/hub'
import type { WbBoxList } from '@/lib/boxes'
import type { WorkTaskList } from '@/lib/work-board-catalog'
import type { WbAgent, WbModel, WbProvider } from '@/lib/workbench-catalog'
import { agentSlug } from '@/lib/brand-icons'
import { BrandIcon } from './BrandIcon'
import { send } from './workbench-api'

const KIND_ICON = { handoff: ArrowRightLeft, claim: Hand, run: Activity, box: Box } as const
const KIND_LABEL: Record<TimelineKind, string> = { handoff: 'Handoff', claim: 'Claim', run: 'Run', box: 'Box' }
const REFRESH_MS = 5000
/** Any ISO time (loop-engine's `+00:00`, PostgreSQL's `Z`) as `YYYY-MM-DD HH:MM:SS UTC`. */
const when = (t: string) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? t : d.toISOString().slice(0, 19).replace('T', ' ') + ' UTC' }

export function CoordinationTimeline({ initial, agents, models, providers, live }: {
  initial: TimelineInput; agents: readonly WbAgent[]; models?: readonly WbModel[] | null; providers?: readonly WbProvider[] | null
  /** Whether loop control is on, so the board and boxes can be read again. */
  live: boolean
}) {
  const [data, setData] = useState<TimelineInput>(initial)
  const [auto, setAuto] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [readAt, setReadAt] = useState<string | null>(null)
  const items = useMemo(() => buildTimeline(data), [data])
  const counts = timelineCounts(items)
  const slugOf = (id: string) => { const a = agents.find((x) => x.agent_id === id); return a ? agentSlug(a, models ?? null, providers ?? null) : null }

  const refresh = useCallback(async () => {
    const runs = await fetch('/api/v1/runs?limit=20', { credentials: 'same-origin', cache: 'no-store' }).then((r) => (r.ok ? r.json() as Promise<RunList> : null)).catch(() => null)
    const [tasks, boxes] = live
      ? await Promise.all([send<WorkTaskList>('GET', '/api/v1/workbench/tasks?limit=50'), send<WbBoxList>('GET', '/api/v1/workbench/boxes?limit=20')])
      : [null, null]
    setData((d) => ({
      ...d,
      runs: runs && runs.available ? runs.runs : d.runs,
      tasks: tasks?.ok ? tasks.result.tasks : d.tasks,
      boxes: boxes?.ok ? boxes.result.boxes : d.boxes,
    }))
    const failed = [runs === null && 'runs', tasks && !tasks.ok && 'board', boxes && !boxes.ok && 'boxes'].filter(Boolean)
    setNote(failed.length ? `The ${failed.join(' and ')} could not be read again; the last list is kept.` : null)
    setReadAt(new Date().toISOString().slice(11, 19))
  }, [live])

  useEffect(() => { if (live) void refresh() }, [live, refresh])
  useEffect(() => {
    if (!auto) return
    const t = setInterval(() => { void refresh() }, REFRESH_MS)
    return () => clearInterval(t)
  }, [auto, refresh])

  return (
    <section className="card ct" aria-label="Live coordination timeline">
      <div className="ct-head">
        <h2><Activity size={16} aria-hidden="true" /> Live Coordination Timeline</h2>
        <button type="button" className="btn sm ghost wk-auto" aria-pressed={auto} onClick={() => setAuto(!auto)} title="Read the board, runs and boxes again every 5 seconds">
          <RefreshCw size={14} aria-hidden="true" className={auto ? 'spin-slow' : undefined} /> Auto-refresh (5s)
        </button>
      </div>
      <p className="muted small ct-sum">
        <strong>{counts.active}</strong> active · {counts.handoff} handoffs · {counts.claim} claims · {counts.run} runs · {counts.box} box launches
        {readAt && <span className="wk-read-at"> · read {readAt}</span>}
      </p>
      {note && <p className="needs small">{note}</p>}
      {items.length ? (
        <ol className="ct-list">
          {items.map((i) => {
            const Icon = KIND_ICON[i.kind]
            const slug = i.kind === 'run' ? null : slugOf(i.actor)
            return (
              <li key={i.id} className={`ct-item ct-${i.kind}${i.active ? ' on' : ''}`}>
                <span className="ct-mark" aria-hidden="true">{slug ? <BrandIcon slug={slug} size={16} /> : i.kind === 'box' ? <BrandIcon slug="kubernetes" size={16} /> : <Icon size={15} />}</span>
                <div className="ct-body">
                  <p className="ct-line"><span className="ct-kind">{KIND_LABEL[i.kind]}</span> <strong>{i.actor}</strong> <Link href={i.href}>{i.title}</Link>{i.active && <span className="ct-live">live</span>}</p>
                  <small className="muted">{when(i.at)}{i.detail ? ` · ${i.detail}` : ''}</small>
                </div>
              </li>
            )
          })}
        </ol>
      ) : <p className="muted small">No handoff, claim, run or box launch has been recorded yet{live ? '' : ' (loop control is off: the board and boxes are not read)'}.</p>}
    </section>
  )
}
