// Spec 0054: the agents' X-research interactions.
//   AgentsAtWorkStrip       lanes, working, waiting on the owner, asleep, and a bot head per agent, awake or asleep
//   OneScenePerAgent (1448) one small scene per agent of what it is doing now: an open book for a note it read, a card
//                           moving column for a task, two heads and an arrow for a hand-off, a box for a container, a
//                           loop for a run, a fan for a search, scales for a verdict, a bell for an ask; a sleeping head
//                           when it has done nothing yet
//   StatSheet20 (1451)      five qualities as 20 squares each, every square a count from the sheet or a live read;
//                           "no runs yet" with no square lit where nothing can be counted (spec 0030: no grade)
//   FleetList (#26)         the fleet as rows with bot heads and what each is doing
//   AgentTurnCard (XR-M24)  spec 0062: the agent's newest real turn (a run's step at a node that runs as it: node,
//                           round, verdict, tokens in and out, time) and its diff preview: the run's changed files when
//                           its record carries them, else "no diff recorded for this turn"; no turn, the reason why;
//                           spec 0064: and a unified diff a step left (DiffPreview, + and - lines tinted)
// HoloAgentCard (#3 / #26), the holo-sheen card with a pointer tilt, is in HoloAgentCard.tsx (it needs a hook).
// No hook here.
import Link from 'next/link'
import { SEGMENTS, ago, atWork, type AgentScene, type SceneKind, type StatRow } from '@/lib/hub-activity-stream'
import type { DiffFile, TurnView } from '@/lib/harness-visuals'
import { BotHead, IdleNote, VerbPill } from './parts'

export function AgentsAtWorkStrip({ scenes }: { scenes: readonly AgentScene[] }) {
  const c = atWork(scenes)
  return (
    <section className="xr-card xr-atwork-card" aria-label="Agents at work" data-working={c.working} data-lanes={c.lanes}>
      <div className="xr-atwork">
        <span className="xr-atwork-stat"><b>{c.lanes}</b><small>lanes</small></span>
        <span className="xr-atwork-stat"><b>{c.working}</b><small>working</small></span>
        <span className="xr-atwork-stat"><b>{c.waiting}</b><small>waiting on the owner</small></span>
        <span className="xr-atwork-stat"><b>{c.asleep}</b><small>asleep</small></span>
        <div className="xr-bots" aria-label="Agents">
          {/* Spec 0068: an awake bot walks: it patrols to and fro along the strip (hub-walk), its name turned back to
              read (hub-walk-face) and its head bobbing a step at a time (hub-step), each a little out of step with the
              next; asleep, it stands still. Reduced motion holds all three still (motion.css). */}
          {scenes.slice(0, 16).map((s, i) => (
            <span key={s.agent} className={`xr-bot${s.active ? ' walking hub-walk' : ' asleep'}`} title={`${s.agent}: ${s.verb}`} data-bot={s.agent} data-awake={s.active || undefined}
              style={s.active ? { ['--walk-i' as string]: i } : undefined}>
              <span className={`xr-bot-head${s.active ? ' hub-step' : ''}`}><BotHead agent={s.agent} awake={s.active} /></span>
              <span className={`xr-bot-name${s.active ? ' hub-walk-face' : ''}`}>{s.agent.replace(/^[^:]*:/, '')}</span>
            </span>
          ))}
          {!scenes.length && <span className="muted small">No agent known yet.</span>}
        </div>
      </div>
      {c.working + c.waiting === 0 && <IdleNote>Every agent is asleep: none has read a note, claimed a task, run a loop or opened a box lately.</IdleNote>}
    </section>
  )
}

/** The little picture of one scene: SVG, 160 x 72, in the theme's tokens; `hot` parts take the agent's colour. */
export function SceneArt({ scene, active }: { scene: SceneKind; active: boolean }) {
  const hot = active ? 'sc-hot' : 'sc-ink'
  const float = active ? 'hub-orbit-float' : undefined
  const head = <g className={float}><circle cx="80" cy="30" r="9" className="sc-soft" /><circle cx="77" cy="29" r="1.6" className="sc-face" /><circle cx="83" cy="29" r="1.6" className="sc-face" /></g>
  switch (scene) {
    case 'notebook': return <svg viewBox="0 0 160 72" aria-hidden="true"><path d="M40 20 L78 26 L78 62 L40 56 Z" className="sc-soft" /><path d="M120 20 L82 26 L82 62 L120 56 Z" className="sc-soft" />{[32, 40, 48].map((y) => <line key={y} x1="46" y1={y} x2="72" y2={y + 3} className={hot} />)}{[32, 40].map((y) => <line key={y} x1="88" y1={y + 3} x2="114" y2={y} className="sc-ink" />)}<rect x="44" y="0" width="72" height="3" className={active ? 'sc-fill hub-scan-line' : 'sc-soft'} /></svg>
    case 'facts': return <svg viewBox="0 0 160 72" aria-hidden="true">{[[40, 40], [80, 20], [120, 44], [92, 58], [58, 60]].map(([x, y], i, a) => <g key={i}><line x1={x} y1={y} x2={a[(i + 1) % a.length][0]} y2={a[(i + 1) % a.length][1]} className="sc-ink" /><circle cx={x} cy={y} r={i === 1 ? 6 : 4} className={i === 1 ? 'sc-fill' : 'sc-soft'} /></g>)}<circle cx="80" cy="20" r="11" className={`${hot}${active ? ' hub-pulse-ring' : ''}`} /></svg>
    case 'task': return <svg viewBox="0 0 160 72" aria-hidden="true">{[20, 64, 108].map((x) => <rect key={x} x={x} y="10" width="36" height="56" rx="4" className="sc-soft" />)}<rect x={active ? 70 : 26} y="22" width="24" height="14" rx="2" className={active ? 'sc-fill hub-orbit-float' : 'sc-soft'} /><line x1="50" y1="29" x2="68" y2="29" className={hot} /></svg>
    case 'coordination': return <svg viewBox="0 0 160 72" aria-hidden="true"><circle cx="42" cy="36" r="11" className="sc-soft" /><circle cx="118" cy="36" r="11" className="sc-soft" /><path d="M56 36 L102 36" className={`${hot}${active ? ' hub-dash-flow' : ''}`} strokeDasharray="5 4" /><path d="M98 31 L104 36 L98 41" className={hot} /><rect x="70" y="28" width="18" height="14" rx="2" className={active ? 'sc-fill' : 'sc-soft'} /></svg>
    case 'box': return <svg viewBox="0 0 160 72" aria-hidden="true"><path d="M50 22 L80 10 L110 22 L110 54 L80 66 L50 54 Z" className="sc-soft" /><path d="M50 22 L80 34 L110 22 M80 34 L80 66" className="sc-ink" />{active && <text x="64" y="50" fontSize="10" fill="var(--cat-2)" fontFamily="ui-monospace, monospace" className="hub-beacon">$_</text>}</svg>
    case 'run': return <svg viewBox="0 0 160 72" aria-hidden="true"><circle cx="80" cy="36" r="22" className="sc-ink" /><g className={active ? 'hub-sweep' : undefined} style={{ transformOrigin: '80px 36px' }}><circle cx="102" cy="36" r="4" className="sc-fill" /></g><circle cx="80" cy="36" r="6" className="sc-soft" /></svg>
    case 'search': return <svg viewBox="0 0 160 72" aria-hidden="true">{[-0.9, -0.45, 0, 0.45, 0.9].map((a, i) => <line key={i} x1="80" y1="66" x2={80 + Math.sin(a) * 50} y2={66 - Math.cos(a) * 54} className={i === 3 ? hot : 'sc-ink'} />)}<circle cx={80 + Math.sin(0.45) * 50} cy={66 - Math.cos(0.45) * 54} r="4" className={active ? 'sc-fill hub-beacon' : 'sc-soft'} /></svg>
    case 'judge': return <svg viewBox="0 0 160 72" aria-hidden="true"><line x1="80" y1="12" x2="80" y2="62" className="sc-ink" /><line x1="50" y1="22" x2="110" y2="22" className={hot} /><path d="M42 40 Q50 50 58 40 Z M102 40 Q110 50 118 40 Z" className="sc-soft" /><line x1="50" y1="22" x2="46" y2="40" className="sc-ink" /><line x1="110" y1="22" x2="114" y2="40" className="sc-ink" /></svg>
    case 'escalation': return <svg viewBox="0 0 160 72" aria-hidden="true"><path d="M66 50 Q66 22 80 20 Q94 22 94 50 Z" className={active ? 'sc-fill' : 'sc-soft'} /><line x1="60" y1="50" x2="100" y2="50" className="sc-ink" /><circle cx="80" cy="56" r="3" className="sc-soft" />{active && <circle cx="80" cy="34" r="22" className="sc-hot hub-pulse-ring" />}</svg>
    default: return <svg viewBox="0 0 160 72" aria-hidden="true">{head}<path d="M66 54 Q80 44 94 54" className="sc-ink" /><text x="96" y="22" fontSize="10" fill="var(--muted)" fontFamily="ui-monospace, monospace">z z</text></svg>
  }
}

const SCENE_TEXT: Record<SceneKind, string> = {
  notebook: 'reading a notebook note', facts: 'working the fact graph', task: 'on a task', coordination: 'coordinating with another agent', box: 'in its box',
  run: 'running a loop', search: 'searching', judge: 'judging a verdict', escalation: 'waiting on the owner', idle: 'standing by',
}

export function OneScenePerAgent({ scenes, now = null, max = 12 }: { scenes: readonly AgentScene[]; now?: number | null; max?: number }) {
  return (
    <section className="xr-card" aria-label="One scene per agent" data-scenes={scenes.length}>
      <div className="xr-head"><h3>One scene per agent</h3><span className="xr-sub">what each agent is doing now, from its newest event</span></div>
      {!scenes.length ? <IdleNote>No agent is known yet: each agent gets its own scene here once it has a sheet or a workbench entry.</IdleNote> : (
        <div className="xr-scenes">
          {scenes.slice(0, max).map((s) => (
            <article key={s.agent} className={`xr-scene${s.active ? ' on' : ''}`} data-scene={s.scene} data-agent={s.agent}>
              <SceneArt scene={s.scene} active={s.active} />
              <span className="xr-scene-name" title={s.agent}>{s.agent}</span>
              {/* Spec 0070: an idle agent's pill already says "standing by", so its scene text is not said twice. */}
              <span><VerbPill verb={s.verb} />{s.scene !== 'idle' && <> <span className="small">{SCENE_TEXT[s.scene]}{s.peer && s.scene === 'coordination' ? ` → ${s.peer}` : ''}</span></>}</span>
              <span className="xr-scene-what">{s.href ? <Link href={s.href}>{s.what}</Link> : s.what}{s.at ? ` · ${ago(s.at, now) || s.at.slice(0, 10)}` : ''}</span>
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

export function StatSheet20({ rows, title = 'Stat sheet', still = false }: { rows: readonly StatRow[]; title?: string; still?: boolean }) {
  return (
    <section className="xr-card xr-statsheet" aria-label={title}>
      <div className="xr-head"><h3>{title}</h3><span className="xr-sub">20 squares a row; each square a count from the sheet or a live read</span></div>
      <dl className="xr-stat20">
        {rows.map((r) => (
          <div key={r.label} className="xr-stat20-row" data-stat={r.label} data-filled={r.filled} data-known={r.known ? 'true' : 'false'}>
            <dt>{r.label}</dt>
            <span className={`xr-seg${r.known ? '' : ' absent'}${still ? '' : ' fill'}`} role="img" aria-label={`${r.label}: ${r.known ? `${r.filled} of ${SEGMENTS}` : r.value}`} title={r.note}>
              {Array.from({ length: SEGMENTS }, (_, i) => <i key={i} className={i < r.filled ? 'on' : undefined} style={{ ['--i' as string]: i }} />)}
            </span>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

export function FleetList({ scenes, now = null }: { scenes: readonly AgentScene[]; now?: number | null }) {
  if (!scenes.length) return <IdleNote>No agent in the fleet yet.</IdleNote>
  return (
    <ul className="xr-fleet" aria-label="Fleet">
      {scenes.slice(0, 10).map((s) => (
        <li key={s.agent} data-fleet={s.agent}>
          <BotHead agent={s.agent} awake={s.active} />
          <span title={s.what}><strong>{s.agent}</strong> <span className="muted small">{s.active ? s.what : 'asleep'}</span></span>
          <span>{s.active ? <span className="xr-verb xr-v-running hub-beacon">running</span> : <span className="xr-verb xr-v-standing-by">{s.at ? ago(s.at, now) || 'idle' : 'idle'}</span>}</span>
        </li>
      ))}
    </ul>
  )
}

/** Spec 0064 (XR-M24): a recorded unified diff, file by file: each hunk's header and its lines, + and - tinted. */
export function DiffPreview({ files }: { files: readonly DiffFile[] }) {
  return (
    <div className="hv-udiff" role="group" aria-label="Unified diff">
      {files.map((f) => (
        <details key={f.path} className="hv-udiff-file" open data-diff-file={f.path}>
          <summary><code>{f.path}</code> <span className="hv-udiff-n add">+{f.added}</span> <span className="hv-udiff-n del">−{f.removed}</span></summary>
          {f.hunks.map((h, i) => (
            <pre key={i} className="hv-udiff-hunk"><span className="hv-udiff-at">{h.header}</span>{'\n'}{h.lines.map((l, j) => (
              <span key={j} className={`hv-udiff-l${l.sign === '+' ? ' add' : l.sign === '-' ? ' del' : ''}`} data-sign={l.sign}>{l.sign}{l.text}{'\n'}</span>
            ))}</pre>
          ))}
          {f.omitted > 0 && <p className="muted small" style={{ margin: '4px 0 0' }}>{f.omitted} more line{f.omitted === 1 ? '' : 's'} not shown.</p>}
        </details>
      ))}
    </div>
  )
}

export function AgentTurnCard({ view, now = null }: { view: TurnView; now?: number | null }) {
  const t = view.turn
  return (
    <section className="xr-card hv-turn" data-testid="agent-turn-card" aria-label="Newest turn" data-turn={t ? `${t.runId}:${t.stepIndex}` : 'none'}>
      <div className="xr-head"><h3>Newest turn</h3><span className="xr-sub">{t ? 'a run\'s step at a node that runs as this agent' : `${view.nodes} loop node${view.nodes === 1 ? '' : 's'} run as this agent`}</span></div>
      {!t ? <IdleNote>{view.note}</IdleNote> : (
        <>
          <dl className="hv-turn-dl">
            <div><dt>Node</dt><dd><code>{t.node}</code>{t.kind ? <span className={`hv-kind hv-k-${t.kind}`}>{t.kind}</span> : null}</dd></div>
            <div><dt>Run</dt><dd><Link href={`/runs/${encodeURIComponent(t.runId)}`}><code>{t.runId}</code></Link> <span className="muted small">{t.graphId}</span></dd></div>
            <div><dt>Round</dt><dd>{t.round} <span className="muted small">step {t.stepIndex}</span></dd></div>
            <div><dt>Verdict</dt><dd>{t.verdict ?? <span className="muted">none</span>} <span className="muted small">{t.status}</span></dd></div>
            <div><dt>Tokens</dt><dd>{t.tokensIn.toLocaleString('en-US')} in · {t.tokensOut.toLocaleString('en-US')} out</dd></div>
            <div><dt>When</dt><dd>{ago(t.at, now) || t.at.slice(0, 16).replace('T', ' ')}</dd></div>
          </dl>
          <div className="hv-diff" data-testid="agent-turn-diff" data-files={t.changedFiles?.length ?? 0} data-hunks={t.diff?.reduce((n, f) => n + f.hunks.length, 0) ?? 0}>
            <h4 className="small muted">Diff preview{t.diffNode ? <span> · from <code>{t.diffNode}</code></span> : null}</h4>
            {t.diff ? <DiffPreview files={t.diff} /> : t.changedFiles?.length
              ? <><ul className="hv-diff-files">{t.changedFiles.map((f) => <li key={f}><code>{f}</code></li>)}</ul><p className="muted small" style={{ margin: '6px 0 0' }}>No hunk recorded: the run names these paths but no step left its diff.</p></>
              : <IdleNote>No diff recorded for this turn: the run&apos;s record as read here carries no changed files and no step left a diff.</IdleNote>}
          </div>
        </>
      )}
    </section>
  )
}
