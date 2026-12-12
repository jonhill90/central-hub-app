'use client'
// <LiveLoopOverlay>: one run's graph drawn in place (IA v3): inside /work's task inspector and /chat's Loop stage tab, so
// nobody has to leave for /loops. It reads GET /api/v1/runs/<id>, finds the run's graph (the listed graph file, else the
// copy this build ships with), and hands GraphTopologySvg the run's marks and current step. With no run attached, or one
// that cannot be read, it says so and links to /loops and /runs; it never draws a stand-in. Colours are theme tokens.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { GraphEntry, GraphTopology } from '@/lib/loop-control'
import { BUNDLED_ENTRIES, bundledTopology } from '@/lib/bundled-graphs'
import {
  OVERLAY_EMPTY_TEXT, OVERLAY_LOOPS_HREF, OVERLAY_RUNS_HREF, cleanRunId, graphFileForRun, loopPillText, overlayView, readRunAnswer, type RunRead,
} from '@/lib/live-loop-overlay'
import { GraphTopologySvg } from './GraphTopologySvg'
import { RunPill } from './RunParts'

type Drawn = { read: Extract<RunRead, { kind: 'ready' }>; topology: GraphTopology | null; source: 'live' | 'bundled' }
type State = { runId: string; phase: 'loading' } | { runId: string; phase: 'unavailable'; note: string } | { runId: string; phase: 'ready'; drawn: Drawn }

const json = async (res: Response): Promise<unknown> => res.json().catch(() => null)

async function readRun(runId: string): Promise<RunRead> {
  try {
    const res = await fetch(`/api/v1/runs/${encodeURIComponent(runId)}`, { credentials: 'same-origin', cache: 'no-store' })
    return readRunAnswer(res.ok, res.status, await json(res))
  } catch {
    return { kind: 'unavailable', note: 'The app could not be reached.' }
  }
}

async function readTopology(graphId: string): Promise<{ topology: GraphTopology | null; source: 'live' | 'bundled' }> {
  let entries: GraphEntry[] = []
  try {
    const res = await fetch('/api/v1/runs/graphs', { credentials: 'same-origin', cache: 'no-store' })
    const data = (await json(res)) as { result?: { graphs?: GraphEntry[] } } | null
    if (res.ok && Array.isArray(data?.result?.graphs)) entries = data!.result!.graphs!
  } catch { /* fall back to the bundled list */ }
  const liveName = graphFileForRun(graphId, entries)
  if (liveName) {
    try {
      const res = await fetch(`/api/v1/runs/graphs/${encodeURIComponent(liveName)}`, { credentials: 'same-origin', cache: 'no-store' })
      const data = (await json(res)) as { result?: GraphTopology & { valid?: boolean } } | null
      if (res.ok && data?.result?.valid) return { topology: data.result as GraphTopology, source: 'live' }
    } catch { /* fall back to the bundled copy */ }
  }
  const bundledName = graphFileForRun(graphId, BUNDLED_ENTRIES)
  const bundled = bundledName ? bundledTopology(bundledName) : null
  return { topology: bundled, source: 'bundled' }
}

export function LiveLoopOverlay({ runId, idPrefix = 'llo' }: { runId: string | null | undefined; idPrefix?: string }) {
  const id = cleanRunId(runId)
  const [state, setState] = useState<State | null>(null)

  useEffect(() => {
    if (!id) return
    let live = true
    setState({ runId: id, phase: 'loading' })
    readRun(id).then(async (read) => {
      if (!live) return
      if (read.kind === 'unavailable') { setState({ runId: id, phase: 'unavailable', note: read.note }); return }
      const { topology, source } = await readTopology(read.run.graph_id)
      if (live) setState({ runId: id, phase: 'ready', drawn: { read, topology, source } })
    })
    return () => { live = false }
  }, [id])

  if (!id) {
    return (
      <div className="llo" data-testid="live-loop-overlay" data-phase="empty" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <strong>{OVERLAY_EMPTY_TEXT}</strong>
        <span style={{ color: 'var(--muted)', fontSize: 13 }}>
          Runs started from this thread or task draw here. <Link href={OVERLAY_LOOPS_HREF}>Loop definitions</Link> · <Link href={OVERLAY_RUNS_HREF}>Runs</Link>
        </span>
      </div>
    )
  }
  const cur = state && state.runId === id ? state : null
  if (!cur || cur.phase === 'loading') {
    return <p className="llo" data-testid="live-loop-overlay" data-phase="loading" style={{ padding: 16, color: 'var(--muted)', margin: 0 }}>Reading run {id}…</p>
  }
  if (cur.phase === 'unavailable') {
    return (
      <div className="llo" data-testid="live-loop-overlay" data-phase="unavailable" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <strong>{cur.note}</strong>
        <span style={{ color: 'var(--muted)', fontSize: 13 }}>
          Run <code>{id}</code> · <Link href={`${OVERLAY_RUNS_HREF}/${encodeURIComponent(id)}`}>Open run</Link> · <Link href={OVERLAY_RUNS_HREF}>Runs</Link>
        </span>
      </div>
    )
  }
  const { read, topology, source } = cur.drawn
  const view = overlayView(read, topology)
  return (
    <div className="llo" data-testid="live-loop-overlay" data-phase="ready" data-status={read.run.status} data-graph-source={source} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
        <RunPill status={read.run.status} />
        <span>{view.headline}</span>
        <span style={{ color: 'var(--muted)' }}>{read.run.graph_id}{view.total > 0 ? ` · ${view.settled}/${view.total} steps settled` : ''}</span>
        <Link href={`${OVERLAY_RUNS_HREF}/${encodeURIComponent(read.run.run_id)}`} style={{ marginLeft: 'auto' }}>Open run</Link>
      </div>
      {topology ? (
        <GraphTopologySvg
          topology={topology}
          marks={view.marks}
          highlight={view.highlight}
          status={read.run.status}
          steps={read.steps}
          idPrefix={`${idPrefix}-${id.replace(/[^A-Za-z0-9]/g, '-')}`}
          label={`${read.run.graph_id}: run ${read.run.status}`}
        />
      ) : (
        <p style={{ margin: 0, color: 'var(--muted)', fontSize: 13 }}>
          The graph <code>{read.run.graph_id}</code> is not listed, so only the run&apos;s status is shown. <Link href={OVERLAY_LOOPS_HREF}>Loop definitions</Link>
        </p>
      )}
    </div>
  )
}

type PillState = { runId: string; text: string; status: string } | { runId: string; text: null }
const pillCache = new Map<string, Promise<PillState>>()

function pillFor(runId: string): Promise<PillState> {
  let p = pillCache.get(runId)
  if (!p) {
    p = readRun(runId).then((r): PillState => (r.kind === 'ready' ? { runId, text: loopPillText(r.run), status: r.run.status } : { runId, text: null }))
    pillCache.set(runId, p)
    // a settled read is kept for a short while so a board of cards reads each run once, then it can be read again
    setTimeout(() => pillCache.delete(runId), 15_000)
  }
  return p
}

/** A compact loop status pill for a task card: the run's status and step when the run can be read, else just the run id. */
export function LiveLoopPill({ runId }: { runId: string | null | undefined }) {
  const id = cleanRunId(runId)
  const [pill, setPill] = useState<PillState | null>(null)
  useEffect(() => {
    if (!id) return
    let live = true
    pillFor(id).then((p) => { if (live) setPill(p) })
    return () => { live = false }
  }, [id])
  if (!id) return null
  const mine = pill && pill.runId === id ? pill : null
  const read = mine && mine.text !== null ? mine : null
  return (
    <span
      className="llo-pill"
      data-testid="live-loop-pill"
      data-status={read ? read.status : 'unread'}
      title={read ? `Run ${id}: ${read.text}` : `Run ${id}`}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, maxWidth: '100%', padding: '1px 6px', border: '1px solid var(--border-subtle)', borderRadius: 999, fontSize: 10.5, color: 'var(--muted)' }}
    >
      <span aria-hidden="true">⟳</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{read ? read.text : `run ${id}`}</span>
    </span>
  )
}
