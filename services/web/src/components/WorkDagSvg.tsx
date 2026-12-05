'use client'
// /work's Task DAG view (spec 0040, after arXiv:2608.21156v2 section 4.2, fig. 6): the board's tasks as a task
// organization graph, laid out in layers by what each waits on (work-board-catalog.ts's dagLayout) on the slate's dotted
// canvas. Each task is a card with its status's accent bar, its priority, a green "Ready" dot when nothing blocks it or an
// amber "Blocked by N", and a lock when an agent holds it; an arrow runs from a task to each task waiting on it, solid
// once the first is done and dashed while it still blocks. Parallel tracks sit side by side. A click (or Enter or Space)
// opens the same Task Inspector as the board. Left to right on a wide screen, top to bottom on a narrow one.
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { STATUS_LABELS, dagLayout, type WorkTask } from '@/lib/work-board-catalog'

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

export function WorkDagSvg({ tasks, onInspect }: { tasks: WorkTask[]; onInspect: (id: string) => void }) {
  const [vertical, setVertical] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 720px)')
    const set = () => setVertical(mq.matches)
    set()
    mq.addEventListener('change', set)
    return () => mq.removeEventListener('change', set)
  }, [])
  const shown = useMemo(() => tasks.filter((t) => t.status !== 'cancelled'), [tasks])
  const w = vertical ? 160 : 232
  const h = 86
  const l = useMemo(() => dagLayout(shown, { vertical, w, h }), [shown, vertical, w])
  const keys = (id: string) => (ev: KeyboardEvent) => {
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onInspect(id) }
  }
  if (!shown.length) return <p className="wb-empty-s">No task to draw.</p>
  const ready = shown.filter((t) => t.dag_ready).length
  const blocked = shown.filter((t) => t.blocked_by.length > 0 && t.status !== 'done').length
  return (
    <div className="wk-dag-wrap">
      <p className="wk-dag-sum">
        <strong>{l.layers}</strong> layer{l.layers === 1 ? '' : 's'} · <span className="wk-dag-k ready"><span className="wk-dag-dot" aria-hidden="true" />{ready} ready now</span> · <span className="wk-dag-k blocked">{blocked} blocked</span> · {l.edges.length} dependenc{l.edges.length === 1 ? 'y' : 'ies'}
      </p>
      <div className="wk-dag">
        <svg className="wk-dag-svg" viewBox={`0 0 ${l.width} ${l.height}`} width="100%" style={{ maxWidth: l.width, minWidth: vertical ? undefined : Math.min(l.width, 760), aspectRatio: `${l.width} / ${l.height}` }}
          role="group" aria-labelledby="wk-dag-title">
          <title id="wk-dag-title">{`Task organization graph: ${shown.length} tasks in ${l.layers} layers, ${ready} ready, ${blocked} blocked`}</title>
          <defs>
            <marker id="wk-dag-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="wk-dag-head" />
            </marker>
            <marker id="wk-dag-arrow-open" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" className="wk-dag-head open" />
            </marker>
          </defs>
          <g>
            {l.edges.map((e) => (
              <path key={`${e.from}>${e.to}`} d={e.path} className={`wk-dag-edge${e.satisfied ? ' done' : ' open'}`}
                markerEnd={`url(#${e.satisfied ? 'wk-dag-arrow' : 'wk-dag-arrow-open'})`}>
                <title>{`${e.to} waits on ${e.from}${e.satisfied ? ' (done)' : ' (not done yet)'}`}</title>
              </path>
            ))}
          </g>
          <g>
            {l.nodes.map(({ task: t, x, y }) => {
              const blockedBy = t.status === 'done' ? 0 : t.blocked_by.length
              const outside = l.outside[t.id] ?? 0
              const state = t.dag_ready ? 'ready' : blockedBy ? 'blocked' : 'other'
              const badge = t.dag_ready ? 'Ready' : blockedBy ? `Blocked by ${blockedBy}` : STATUS_LABELS[t.status]
              const badgeW = badge.length * 6.6 + (t.dag_ready ? 26 : 16)
              return (
                <g key={t.id} className={`wk-dag-node s-${t.status} d-${state}${t.claimed_by ? ' held' : ''}`} transform={`translate(${x},${y})`}
                  role="button" tabIndex={0} aria-label={`${t.title}, ${STATUS_LABELS[t.status]}, ${badge}${t.claimed_by ? `, claimed by ${t.claimed_by}` : ''}. Open the inspector`}
                  onClick={() => onInspect(t.id)} onKeyDown={keys(t.id)}>
                  <title>{`${t.title} (${t.id})${t.depends_on.length ? ` · waits on ${t.depends_on.join(', ')}` : ''}${outside ? ` · ${outside} not shown` : ''}`}</title>
                  <rect width={w} height={h} rx={9} className="wk-dag-box" />
                  <rect width={4} height={h - 14} x={0} y={7} rx={2} className="wk-dag-rail" />
                  <g transform="translate(12,10)">
                    <rect width={26} height={16} rx={8} className={`wk-dag-pri ${t.priority}`} />
                    <text x={13} y={12} textAnchor="middle" className="wk-dag-pri-t">{t.priority.toUpperCase()}</text>
                  </g>
                  <text x={44} y={23} className="wk-dag-title">{clip(t.title, vertical ? 14 : 22)}</text>
                  <text x={12} y={45} className="wk-dag-id">{clip(t.id, vertical ? 22 : 34)}</text>
                  <g transform={`translate(12,${h - 28})`}>
                    <rect width={badgeW} height={18} rx={9} className={`wk-dag-badge ${state}`} />
                    {t.dag_ready && <circle cx={11} cy={9} r={4} className="wk-dag-ready-dot" />}
                    <text x={t.dag_ready ? 20 : 8} y={13} className={`wk-dag-badge-t ${state}`}>{badge}</text>
                  </g>
                  {t.claimed_by && (
                    <g transform={`translate(${w - 12},${h - 28})`} className="wk-dag-lock">
                      <rect x={-(Math.min(t.claimed_by.length, vertical ? 6 : 12) * 6.4 + 26)} width={Math.min(t.claimed_by.length, vertical ? 6 : 12) * 6.4 + 26} height={18} rx={9} className="wk-dag-lock-bg" />
                      <g transform={`translate(${-(Math.min(t.claimed_by.length, vertical ? 6 : 12) * 6.4 + 18)},4)`}>
                        <rect x={0} y={4} width={8} height={6} rx={1.5} className="wk-dag-lock-body" />
                        <path d="M1.8,4 V2.6 a2.2,2.2 0 0 1 4.4,0 V4" className="wk-dag-lock-shackle" />
                      </g>
                      <text x={-6} y={13} textAnchor="end" className="wk-dag-lock-t">{clip(t.claimed_by, vertical ? 6 : 12)}</text>
                    </g>
                  )}
                </g>
              )
            })}
          </g>
        </svg>
      </div>
      <ul className="wk-dag-legend" aria-label="Legend">
        <li><span className="wk-dag-dot" aria-hidden="true" />Ready: in backlog or ready, nothing to wait on</li>
        <li><span className="wk-dag-chip blocked" aria-hidden="true">Blocked by N</span>waits on N tasks not done</li>
        <li><span className="wk-dag-line done" aria-hidden="true" />done dependency</li>
        <li><span className="wk-dag-line open" aria-hidden="true" />still blocking</li>
        <li><span className="wk-dag-chip held" aria-hidden="true">claimed</span>an agent holds it</li>
      </ul>
    </div>
  )
}
