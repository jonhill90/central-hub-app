'use client'
// /agents' Box & Sandbox tab, under the Job and NetworkPolicy card (spec 0046): whether loop-engine launches live
// Kubernetes boxes or only dry runs, a Launch Box button, the agent's recent boxes and, for the one selected, its live
// event and log feed (lifecycle, stdout, stderr and terminal lines, polled with ?after_seq while it runs) with a Stop
// Box button and a terminal bar that sends one allowlisted command (or a # note) to the box. Everything here is read
// through /api/v1/workbench/boxes*, admins only; a viewer is told so and nothing is called.
// Spec 0058: with HUB_ENABLE_BOX_TTY on (the page passes `ttyEnabled`), a running live box also offers an interactive
// terminal (BoxTerminal.tsx) and a read-only watch view (BoxWatchPanel.tsx); off, the panel says how to turn them on.
// The one-shot command bar stays either way.
import { useCallback, useEffect, useRef, useState } from 'react'
import { Play, RefreshCw, Square, TerminalSquare } from 'lucide-react'
import {
  BOXES_API, BOX_COMMANDS, COMMAND_MAX, TTY_OFF_SENTENCE, WATCH_INTERVAL_MS, WATCH_OFF_SENTENCE, boxModeLabel, boxPath, isFinal, mergeEvents, terminalBody,
  type WbBox, type WbBoxDetail, type WbBoxEvent, type WbBoxExec, type WbBoxList, type WbBoxStatus,
} from '@/lib/boxes'
import type { WbAgent } from '@/lib/workbench-catalog'
import { send, sentence } from './workbench-api'
import { BoxTerminal } from './BoxTerminal'
import { BoxWatchPanel } from './BoxWatchPanel'

const ADMIN_ONLY = 'A box\'s log and terminal are an admin\'s: sign in as one with loop control on'
type Feedback = { kind: 'ok' | 'error'; text: string } | null
const when = (t: string | null) => (t ? t.slice(11, 19) : '—')

export function AgentBoxWatch({ agent, canWrite, initialBoxId = null, ttyEnabled = false }: { agent: WbAgent; canWrite: boolean; initialBoxId?: string | null; ttyEnabled?: boolean }) {
  const [status, setStatus] = useState<WbBoxStatus | null>(null)
  const [boxes, setBoxes] = useState<WbBox[]>([])
  const [selected, setSelected] = useState<string | null>(initialBoxId)
  const [events, setEvents] = useState<WbBoxEvent[]>([])
  const [current, setCurrent] = useState<WbBox | null>(null)
  const [auto, setAuto] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [fb, setFb] = useState<Feedback>(null)
  const [line, setLine] = useState('')
  const [termOpen, setTermOpen] = useState(false)
  const lastSeq = useRef(0)
  const feed = useRef<HTMLOListElement>(null)
  const noBox = agent.box_runtime === 'none'

  const loadList = useCallback(async () => {
    const [s, l] = await Promise.all([
      send<WbBoxStatus>('GET', `${BOXES_API}/status`),
      send<WbBoxList>('GET', `${BOXES_API}?agent_id=${encodeURIComponent(agent.agent_id)}&limit=20`),
    ])
    if (s.ok) setStatus(s.result)
    if (l.ok) {
      setBoxes(l.result.boxes)
      setSelected((cur) => cur ?? l.result.boxes[0]?.box_id ?? null)
    } else setFb({ kind: 'error', text: `The boxes cannot be read: ${l.error}` })
  }, [agent.agent_id])

  useEffect(() => { if (canWrite) loadList() }, [canWrite, loadList])

  const follow = useCallback(async (id: string, fresh = false) => {
    const after = fresh ? 0 : lastSeq.current
    const r = await send<WbBoxDetail>('GET', `${boxPath(id)}?after_seq=${after}`)
    if (!r.ok) { setFb({ kind: 'error', text: `The box cannot be read: ${r.error}` }); return }
    lastSeq.current = r.result.last_seq
    setCurrent(r.result.box)
    setBoxes((bs) => bs.map((b) => (b.box_id === id ? r.result.box : b)))
    setEvents((old) => (fresh ? r.result.events : mergeEvents(old, r.result.events)))
  }, [])

  useEffect(() => {
    setTermOpen(false)
    if (!selected || !canWrite) return
    lastSeq.current = 0
    setEvents([])
    follow(selected, true)
  }, [selected, canWrite, follow])

  useEffect(() => {
    if (!selected || !auto || !current || isFinal(current.status)) return
    const t = setInterval(() => follow(selected), WATCH_INTERVAL_MS)
    return () => clearInterval(t)
  }, [selected, auto, current, follow])

  useEffect(() => { feed.current?.scrollTo({ top: feed.current.scrollHeight }) }, [events.length])

  async function launch() {
    const dry = !status?.live_enabled
    setBusy('launch'); setFb(null)
    const r = await send<WbBoxDetail>('POST', BOXES_API, { agent_id: agent.agent_id, ...(dry ? { dry_run: true } : {}) })
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setBoxes((bs) => [r.result.box, ...bs.filter((b) => b.box_id !== r.result.box.box_id)])
    lastSeq.current = r.result.last_seq
    setSelected(r.result.box.box_id); setCurrent(r.result.box); setEvents(r.result.events)
    setFb({ kind: r.result.box.status === 'failed' ? 'error' : 'ok', text: dry ? `Dry run ${r.result.box.box_id}: manifests built, nothing applied.` : `Launched ${r.result.box.box_id} (${r.result.box.status}).` })
  }
  async function stop() {
    if (!current) return
    setBusy('stop'); setFb(null)
    const r = await send<WbBoxDetail>('POST', `${boxPath(current.box_id)}/stop`, {})
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setCurrent(r.result.box)
    setBoxes((bs) => bs.map((b) => (b.box_id === r.result.box.box_id ? r.result.box : b)))
    setEvents((old) => mergeEvents(old, r.result.events))
    lastSeq.current = Math.max(lastSeq.current, r.result.last_seq)
  }
  async function run() {
    if (!current) return
    const body = terminalBody(line)
    if ('error' in body) { setFb({ kind: 'error', text: body.error }); return }
    setBusy('exec'); setFb(null)
    const r = await send<WbBoxExec>('POST', `${boxPath(current.box_id)}/exec`, body)
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: sentence(r.error) }); return }
    setLine('')
    setEvents((old) => mergeEvents(old, r.result.events))
    lastSeq.current = Math.max(lastSeq.current, ...r.result.events.map((e) => e.seq))
    setCurrent(r.result.box)
  }

  if (!canWrite) {
    return (
      <section className="wb-box bxw" aria-labelledby="bxw-title">
        <h3 id="bxw-title"><TerminalSquare size={14} aria-hidden="true" />Live Box &amp; Watch</h3>
        <p className="wb-hint">{ADMIN_ONLY}.</p>
      </section>
    )
  }
  const live = status?.live_enabled === true
  const running = current?.status === 'running' && !current.dry_run
  return (
    <section className="wb-box bxw" aria-labelledby="bxw-title">
      <h3 id="bxw-title"><TerminalSquare size={14} aria-hidden="true" />Live Box &amp; Watch <small>launched through loop-engine; every line redacted before it is kept</small></h3>
      <div className="bxw-bar">
        <span className={`bxw-mode${live ? ' live' : ''}`} role="status"><span className="wb-dot" aria-hidden="true" />{boxModeLabel(status)}</span>
        <div className="bxw-acts">
          <button type="button" className="btn sm" onClick={() => loadList()} title="Read the boxes again"><RefreshCw size={14} aria-hidden="true" />Refresh</button>
          <button type="button" className="btn primary sm" disabled={busy !== null || noBox || !status} onClick={launch}
            title={noBox ? 'box_runtime is none: this agent runs in the engine' : live ? 'Apply the Job and NetworkPolicy to the cluster' : 'Build the manifests and apply nothing'}>
            <Play size={14} aria-hidden="true" />{busy === 'launch' ? 'Launching…' : live ? 'Launch Box' : 'Launch Box (dry run)'}
          </button>
        </div>
      </div>
      {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}
      <div className="bxw-grid">
        <div>
          <p className="wb-hint">Recent boxes <b>{boxes.length}</b></p>
          {boxes.length ? (
            <ul className="bxw-list" aria-label="Recent boxes">
              {boxes.map((b) => (
                <li key={b.box_id}>
                  <button type="button" className="bxw-item" aria-pressed={b.box_id === selected} onClick={() => setSelected(b.box_id)}>
                    <span className={`bxw-st s-${b.status}`}>{b.status}{b.dry_run ? ' · dry run' : ''}</span>
                    <code>{b.box_id}</code>
                    <small>{b.target} · {b.k8s_namespace} · {when(b.created_at)}{b.exit_code !== null ? ` · exit ${b.exit_code}` : ''}</small>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="wb-empty-s">No box launched for this agent yet.</p>}
        </div>
        <div className="bxw-feedbox">
          {current ? (
            <>
              <div className="bxw-feedbar">
                <span className={`bxw-st s-${current.status}`}>{current.status}</span>
                <code>{current.k8s_job_name}</code>{current.pod_name && <span>pod <code>{current.pod_name}</code></span>}
                <span>{events.length} lines</span>
                <div className="bxw-acts">
                  <label className="bxw-auto"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Auto-refresh</label>
                  <button type="button" className="btn sm danger" disabled={busy !== null || isFinal(current.status)} onClick={stop}><Square size={13} aria-hidden="true" />{busy === 'stop' ? 'Stopping…' : 'Stop Box'}</button>
                </div>
              </div>
              <ol className="bxw-feed" ref={feed} aria-label="Live event and log feed" aria-live="polite">
                {events.map((e) => <li key={e.seq} className={`k-${e.kind}`}><span className="bxw-k">{e.kind}</span><span>{e.line}</span></li>)}
              </ol>
              <form className="bxw-term" onSubmit={(e) => { e.preventDefault(); run() }}>
                <span aria-hidden="true">$</span>
                <input value={line} maxLength={COMMAND_MAX} onChange={(e) => setLine(e.target.value)} spellCheck={false} autoCapitalize="none" autoComplete="off"
                  aria-label="Box terminal: a command or a # note" disabled={busy !== null}
                  placeholder={running ? `${BOX_COMMANDS.slice(0, 6).join(', ')}, git status… or # a note` : '# a note (commands run in a running live box)'} />
                <button type="submit" className="btn sm" disabled={busy !== null || !line.trim()}>{busy === 'exec' ? 'Running…' : 'Send'}</button>
              </form>
              {ttyEnabled && (
                <div className="bxw-tty">
                  {status?.tty_transport === 'off' && <p className="wb-hint">loop-engine reports its box terminal off (LOOP_ENGINE_BOX_TTY): opening a session will be refused.</p>}
                  {running ? (
                    <>
                      {termOpen ? <BoxTerminal key={current.box_id} boxId={current.box_id} onClose={() => setTermOpen(false)} />
                        : <button type="button" className="btn sm" onClick={() => setTermOpen(true)}><TerminalSquare size={13} aria-hidden="true" />Open interactive terminal</button>}
                      <BoxWatchPanel key={`w-${current.box_id}`} boxId={current.box_id} />
                    </>
                  ) : <p className="wb-hint">The interactive terminal and watch view open on a running live box.</p>}
                </div>
              )}
            </>
          ) : <p className="bxw-empty">Select a box, or launch one, to watch its lifecycle and log.</p>}
        </div>
      </div>
      {!ttyEnabled && (
        <div className="bxw-tty off" role="note" aria-label="Interactive terminal and watch view">
          <p className="wb-hint">{TTY_OFF_SENTENCE}</p>
          <p className="wb-hint">{WATCH_OFF_SENTENCE}</p>
        </div>
      )}
    </section>
  )
}
