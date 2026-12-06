'use client'
// /runs' X-research views (spec 0051), drawn from runs-visuals.ts: the terminal agent tree (1444) with its escalation bar
// (1452) and verified stamp (1445) on the tree view, the night-shift grid (1443) on the grid view, and the verdict
// sorter's fan (1447) on the verdict & table view. Inline SVG and CSS only; every motion is a CSS animation, so
// prefers-reduced-motion and Reduced motion on /profile stop it (app.css). Nothing here changes a run.
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { RunSummary } from '@/lib/hub'
import type { GraphTopology } from '@/lib/loop-control'
import { agentTree, clockOf, nightShift, verdictFan, type Escalation, type Mark, type TreeWorker } from '@/lib/runs-visuals'

const MARK: Record<Mark, string> = { pass: '✓', fail: '✗', pending: '…' }
const STATE: Record<TreeWorker['state'], string> = { done: '✓', active: '●', waiting: '○', failed: '✗' }

/** A little dotted wire with dots travelling along it toward the row it hands work to. */
function Wire({ live }: { live: boolean }) {
  return (
    <svg className={`xr-wire${live ? ' live' : ''}`} width="34" height="10" viewBox="0 0 34 10" aria-hidden="true">
      <line x1="1" y1="5" x2="33" y2="5" className="xr-wire-track" />
      {live && <line x1="1" y1="5" x2="33" y2="5" className="xr-wire-dots" />}
    </svg>
  )
}

function Check({ k, tone }: { k: number; tone: string }) {
  return <span className={`xr-check ${tone}`} aria-hidden="true"><span className="xr-check-fill" style={{ width: `${Math.round(k * 100)}%` }} /></span>
}

/** The escalation bar: the runs that need a person (paused, blocked, unknown) against the rest, hatched where it is a person's call. */
export function EscalationStrip({ e }: { e: Escalation }) {
  const parts = [['needs', 'Owner-gated (paused on an ask)', e.needs], ['blocked', 'Blocked / failed', e.blocked], ['unknown', 'Unknown', e.unknown], ['running', 'Running', e.running], ['delivered', 'Delivered', e.delivered]] as const
  return (
    <div className="xr-escalate" role="img" aria-label={`Escalation: ${e.attention} of ${e.total} need a person; ${parts.map(([, l, n]) => `${l} ${n}`).join(', ')}`}>
      <span className="xr-esc-label">ESCALATION <strong>{e.attention}/{e.total}</strong></span>
      <span className="xr-esc-bar">{parts.filter(([, , n]) => n).map(([id, l, n]) => <span key={id} className={`xr-esc-seg x-${id}`} style={{ flexGrow: n }} title={`${l}: ${n}`} />)}</span>
    </div>
  )
}

export function TerminalAgentTree({ runs, topology }: { runs: RunSummary[]; topology: GraphTopology | null }) {
  const t = agentTree(runs, topology)
  return (
    <section className="xr-tree" aria-label="Terminal agent tree">
      <div className="xr-term">
        <div className="xr-line"><span className="xr-glyph">◆</span> <strong>{t.coordinator.label}</strong> <span className="muted">coordinator · {t.coordinator.detail}</span></div>
        <div className="xr-line"><span className="xr-pre">├─┬ </span><span className="muted">workers ({t.workers.length})</span></div>
        {t.workers.map((w, i) => (
          <div key={w.id} className={`xr-line xr-w-${w.state}`}>
            <span className="xr-pre">│ {i === t.workers.length - 1 ? '└──' : '├──'}</span><Wire live={w.state === 'active'} />
            <span className={`xr-glyph s-${w.state}`} aria-hidden="true">{STATE[w.state]}</span> <span className="xr-name">{w.label}</span>
            <Check k={w.progress} tone={`s-${w.state}`} /> <span className="muted small">{w.state} · {w.detail}</span>
          </div>
        ))}
        {!t.workers.length && <div className="xr-line"><span className="xr-pre">│ └── </span><span className="muted">no worker</span></div>}
        <div className="xr-line"><span className="xr-pre">└─┬ </span><span className="muted">blind judge panel ({t.passed}/{t.judges.length} pass)</span></div>
        {t.judges.map((j, i) => (
          <div key={j.id} className={`xr-line xr-j-${j.mark}`}>
            <span className="xr-pre">  {i === t.judges.length - 1 ? '└──' : '├──'}</span><Wire live={j.mark === 'pending' && t.escalation.running > 0} />
            <span className={`xr-glyph m-${j.mark}`} aria-hidden="true">{MARK[j.mark]}</span> <span className="xr-name">{j.label}</span>
            <Check k={j.mark === 'pending' ? 0.35 : 1} tone={`m-${j.mark}`} /> <span className="muted small">{j.mark}{t.source === 'topology' ? ` · panel ${j.panel}` : ''}</span>
          </div>
        ))}
        {!t.judges.length && <div className="xr-line"><span className="xr-pre">  └── </span><span className="muted">no judge in this graph</span></div>}
        {t.run && <div className="xr-line muted small">marks from <Link href={`/runs/${encodeURIComponent(t.run.run_id)}`}>{t.run.run_id}</Link> ({t.run.status}{t.run.final_node ? ` at ${t.run.final_node}` : ''}); a judge&apos;s mark is its run&apos;s outcome.</div>}
      </div>
      <EscalationStrip e={t.escalation} />
      {t.allPass
        ? <div className="xr-stamp" role="status" aria-label={`Verified: all ${t.judges.length} judges pass`}><span>VERIFIED ✓</span><small>{t.judges.length}/{t.judges.length} judges{t.run?.receipt_sha256 ? ` · rcpt ${t.run.receipt_sha256.slice(0, 8)}` : ''}</small></div>
        : <p className="muted small xr-nostamp">No stamp yet: {t.judges.length - t.passed} of {t.judges.length} {t.judges.length === 1 ? 'judge has' : 'judges have'} not passed.</p>}
    </section>
  )
}

/** A clock that starts at the server's time and ticks in the browser once it runs. */
function useClock(start: number | null) {
  const [now, setNow] = useState(start)
  useEffect(() => {
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  return now
}

const COLS = 6, TW = 74, TH = 40, GAP = 8, X0 = 200

export function NightShiftGrid({ runs, now = null }: { runs: RunSummary[]; now?: number | null }) {
  const s = nightShift(runs, now)
  const clock = clockOf(useClock(now))
  const rows = Math.max(1, Math.ceil(s.shown / COLS))
  const h = Math.max(110, 20 + rows * (TH + GAP))
  const w = X0 + COLS * (TW + GAP) + 10
  const inY = h / 2
  return (
    <section className="xr-night" aria-label="Night-shift grid">
      <div className="xr-night-head">
        <strong className="xr-counter">{s.delivered}/{s.total}</strong> <span className="muted">delivered</span>
        <span className="xr-clock" aria-label="Clock">{clock ?? '--:--:--'}</span>
        {s.total > s.shown && <span className="muted small">the newest {s.shown} drawn</span>}
      </div>
      <svg className="xr-night-svg" viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${s.delivered} of ${s.total} runs delivered; ${s.shown} tiles`}>
        <rect x="8" y={inY - 26} width="110" height="52" rx="6" className="xr-inbox" />
        <text x="63" y={inY - 6} textAnchor="middle" className="xr-inbox-t">INBOX</text>
        <text x="63" y={inY + 12} textAnchor="middle" className="xr-inbox-n">{s.total} runs</text>
        {s.tiles.map((t, i) => {
          const x = X0 + (i % COLS) * (TW + GAP), y = 10 + Math.floor(i / COLS) * (TH + GAP)
          return <path key={`th-${t.run_id}`} d={`M118,${inY} C160,${inY} ${X0 - 40},${y + TH / 2} ${x},${y + TH / 2}`} className={`xr-thread x-${t.state}`} />
        })}
        {s.tiles.map((t, i) => {
          const x = X0 + (i % COLS) * (TW + GAP), y = 10 + Math.floor(i / COLS) * (TH + GAP)
          return (
            <g key={t.run_id} className={`xr-tile x-${t.state}`} style={{ animationDelay: `${i * 60}ms` }}>
              <title>{`${t.run_id} · ${t.graph_id} · ${t.status}`}</title>
              <rect x={x} y={y} width={TW} height={TH} rx="4" className="xr-tile-bg" />
              <rect x={x} y={y + TH * (1 - t.fill)} width={TW} height={TH * t.fill} rx="4" className="xr-tile-fill" />
              <text x={x + 6} y={y + 14} className="xr-tile-id">{t.run_id.length > 10 ? `${t.run_id.slice(0, 9)}…` : t.run_id}</text>
              <text x={x + TW - 6} y={y + TH - 8} textAnchor="end" className="xr-tile-tick">{t.tick ? '✓' : t.state === 'failed' ? '✗' : t.state === 'asking' ? '‖' : t.state === 'running' ? '●' : '?'}</text>
            </g>
          )
        })}
      </svg>
    </section>
  )
}

export function VerdictFanView({ runs }: { runs: RunSummary[] }) {
  const v = verdictFan(runs)
  const H = 240, W = 640, jx = 70, bx = 440, slot = H / v.buckets.length
  return (
    <section className="xr-fan" aria-label="Verdict sorter">
      <svg viewBox={`0 0 ${W} ${H}`} className="xr-fan-svg" role="img" aria-label={`${v.total} runs sorted: ${v.buckets.map((b) => `${b.label} ${b.count}`).join(', ')}`}>
        <rect x="20" y="20" width={jx - 20} height={H - 40} rx="6" className="xr-judge" />
        <text x={(20 + jx) / 2} y={H / 2} textAnchor="middle" className="xr-judge-t" transform={`rotate(-90 ${(20 + jx) / 2} ${H / 2})`}>JUDGE · {v.total} runs</text>
        {v.buckets.map((b, i) => {
          const y = slot * i + slot / 2
          const d = `M${jx},${H / 2} C${(jx + bx) / 2},${H / 2} ${(jx + bx) / 2},${y} ${bx},${y}`
          const width = b.count ? 2 + (b.share / 100) * 26 : 1
          return (
            <g key={b.id} className={`xr-stream f-${b.id}${b.count ? '' : ' empty'}`}>
              <path d={d} className="xr-stream-band" style={{ strokeWidth: width }} />
              {b.count > 0 && <path d={d} className="xr-stream-dots" />}
              <rect x={bx} y={y - slot / 2 + 6} width={W - bx - 10} height={slot - 12} rx="6" className="xr-bucket" />
              <text x={bx + 12} y={y - 2} className="xr-bucket-l">{b.label}</text>
              <text x={bx + 12} y={y + 16} className="xr-bucket-n">{b.count} <tspan className="xr-bucket-p">· {b.share}%</tspan></text>
            </g>
          )
        })}
      </svg>
    </section>
  )
}
