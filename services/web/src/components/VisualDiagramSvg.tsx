// One small picture per Visual Dictionary entry (spec 0050), drawn here as plain SVG on a 240 by 120 grid in the
// theme's tokens (app.css's .vd-* classes), so it is crisp at any size, in both themes, with no image file and no
// package. The rule the pictures keep (from the canonical dictionary): a circular arrow always means a Loop or a Run, a
// network of circles always means a Graph of many things, a DAG of cards always means the Task Graph. Each picture is
// an img with its name; its parts are decoration. Pure: no state.
import { useId, type ReactNode } from 'react'
import type { DiagramKind } from '@/lib/visual-dictionary'

type P = { m: string }
const T = ({ x, y, children, a = 'middle', c = 'vd-t' }: { x: number; y: number; children: ReactNode; a?: 'start' | 'middle' | 'end'; c?: string }) => <text x={x} y={y} textAnchor={a} className={c}>{children}</text>
const Box = ({ x, y, w = 44, h = 22, c = 'vd-node', r = 5, label }: { x: number; y: number; w?: number; h?: number; c?: string; r?: number; label?: string }) => (
  <g><rect x={x} y={y} width={w} height={h} rx={r} className={c} />{label && <T x={x + w / 2} y={y + h / 2 + 3.5}>{label}</T>}</g>
)
const Dot = ({ x, y, r = 8, c = 'vd-node', label }: { x: number; y: number; r?: number; c?: string; label?: string }) => (
  <g><circle cx={x} cy={y} r={r} className={c} />{label && <T x={x} y={y + 3.2}>{label}</T>}</g>
)
const Arrow = ({ d, m, c = 'vd-line' }: { d: string; m: string; c?: string }) => <path d={d} className={c} markerEnd={`url(#${m})`} />
const Shield = ({ x, y, c = 'vd-info-f' }: { x: number; y: number; c?: string }) => <path d={`M${x} ${y - 10} l9 3.5 v6 c0 6 -4 9.5 -9 11.5 c-5 -2 -9 -5.5 -9 -11.5 v-6 z`} className={c} />
const Person = ({ x, y }: { x: number; y: number }) => <g className="vd-acc-s"><circle cx={x} cy={y - 6} r={4.5} /><path d={`M${x - 8} ${y + 9} c0 -7 4 -9 8 -9 s8 2 8 9`} /></g>

function Loop({ m }: P) {
  return <>
    <Box x={18} y={18} label="Plan" /><Box x={98} y={18} label="Act" /><Box x={98} y={78} label="Check" c="vd-node vd-info-s" />
    <Arrow d="M62 29 H96" m={m} /><Arrow d="M120 40 V76" m={m} />
    <Arrow d="M96 89 H52 Q40 89 40 70 V42" m={m} c="vd-line vd-acc-s" />
    <T x={30} y={66} c="vd-t vd-acc">×N</T>
    <circle cx={64} cy={64} r={13} className="vd-loop" /><path d="M75 58 l2 7 -7 -1" className="vd-loop" />
    <Arrow d="M142 89 H178" m={m} c="vd-line vd-acc-s" /><Dot x={192} y={89} r={11} c="vd-acc-f" /><T x={192} y={93} c="vd-t vd-on">✓</T>
    <T x={200} y={30} c="vd-t vd-muted">bounded</T><T x={200} y={42} c="vd-t vd-muted">cycle</T>
  </>
}
function Run(_: P) {
  return <>
    <path d="M22 50 l14 9 -14 9 z" className="vd-acc-f" />
    <line x1={46} y1={59} x2={200} y2={59} className="vd-line vd-thick" />
    {[60, 88, 116, 144, 172].map((x, i) => <circle key={x} cx={x} cy={59} r={6} className={i === 3 ? 'vd-warn-f' : 'vd-info-f'} />)}
    <T x={60} y={84} c="vd-t vd-muted">step 0</T><T x={144} y={84} c="vd-t vd-muted">judge</T>
    <circle cx={214} cy={59} r={13} className="vd-node vd-acc-s" /><T x={214} y={63} c="vd-t vd-acc">sha</T>
    <circle cx={120} cy={26} r={11} className="vd-loop" /><path d="M129 20 l2 7 -7 -1" className="vd-loop" /><T x={140} y={30} a="start" c="vd-t vd-muted">one walk of a loop</T>
  </>
}
function TaskDag({ m }: P) {
  const card = (x: number, y: number, k: string, label: string) => <Box key={k} x={x} y={y} w={46} h={20} r={3} label={label} />
  return <>
    {['wave 1', 'wave 2', 'wave 3'].map((w, i) => <g key={w}><rect x={10 + i * 78} y={8} width={64} height={104} rx={6} className="vd-lane" /><T x={42 + i * 78} y={22} c="vd-t vd-muted">{w}</T></g>)}
    {card(19, 34, 'a', 'spec')}{card(19, 70, 'b', 'schema')}{card(97, 34, 'c', 'api')}{card(97, 70, 'd', 'ui')}{card(175, 52, 'e', 'ship')}
    <Arrow d="M65 44 H95" m={m} /><Arrow d="M65 80 H95" m={m} /><Arrow d="M65 80 L95 46" m={m} />
    <Arrow d="M143 44 L173 60" m={m} /><Arrow d="M143 80 L173 64" m={m} />
  </>
}
function JudgePanel({ m }: P) {
  return <>
    <Box x={8} y={49} w={40} label="work" />
    {[30, 60, 90].map((y) => <g key={y}><Arrow d={`M48 60 L80 ${y}`} m={m} /><Shield x={92} y={y + 2} /><Arrow d={`M104 ${y} L134 60`} m={m} /></g>)}
    <circle cx={142} cy={60} r={8} className="vd-node" /><T x={142} y={63.5}>Q</T>
    <Arrow d="M150 60 H170" m={m} /><Person x={184} y={60} />
    <Arrow d="M196 60 H212" m={m} c="vd-line vd-acc-s" /><Dot x={224} y={60} r={9} c="vd-acc-f" /><T x={224} y={63.5} c="vd-t vd-on">✓</T>
    <T x={92} y={114} c="vd-t vd-muted">blind judges</T><T x={184} y={86} c="vd-t vd-muted">approve</T>
  </>
}
function RecoveryFrontier(_: P) {
  return <>
    <line x1={14} y1={60} x2={226} y2={60} className="vd-line vd-thick" />
    {[30, 60, 90].map((x) => <circle key={x} cx={x} cy={60} r={7} className="vd-acc-f" />)}
    <circle cx={128} cy={60} r={8} className="vd-danger-f" />
    {[160, 190, 218].map((x) => <circle key={x} cx={x} cy={60} r={7} className="vd-node vd-danger-s" />)}
    <line x1={112} y1={18} x2={112} y2={102} className="vd-frontier" />
    <T x={58} y={34} c="vd-t vd-acc">trusted · kept</T><T x={180} y={34} c="vd-t vd-danger">affected · redo</T><T x={112} y={114} c="vd-t vd-muted">frontier</T>
  </>
}
function GoalDecomposition({ m }: P) {
  return <>
    <Box x={92} y={6} w={56} label="goal" c="vd-node vd-acc-s" />
    {[34, 120, 206].map((x, i) => <g key={x}><Arrow d={`M120 28 L${x} 46`} m={m} /><Box x={x - 24} y={48} w={48} h={20} label={`sub ${i + 1}`} /></g>)}
    {[[20, 34], [48, 34], [106, 120], [134, 120], [206, 206]].map(([x, from], i) => <g key={i}><line x1={from} y1={68} x2={x} y2={88} className="vd-line" /><circle cx={x} cy={96} r={7} className="vd-node" /></g>)}
    <Arrow d="M58 58 H94" m={m} c="vd-line vd-dash" /><T x={76} y={52} c="vd-t vd-muted">before</T>
  </>
}
function Workflow({ m }: P) {
  return <>
    <Box x={6} y={46} w={48} label="LLM" c="vd-node vd-info-s" /><Arrow d="M54 57 H64" m={m} />
    <path d="M66 46 h40 l6 11 -6 11 h-40 z" className="vd-node" /><T x={86} y={61}>tool</T><Arrow d="M112 57 H122" m={m} />
    <Shield x={136} y={59} /><T x={136} y={88} c="vd-t vd-muted">verify</T><Arrow d="M146 57 H164" m={m} />
    <path d="M166 46 h44 l-8 22 h-28 z" className="vd-node vd-acc-s" /><T x={188} y={61}>merge</T>
    <T x={120} y={22} c="vd-t vd-muted">concrete operators</T>
  </>
}
function Capability(_: P) {
  const agents = [30, 60, 90], caps = [[160, 20], [160, 44], [160, 68], [160, 92]]
  const links = [[0, 0], [0, 1], [1, 1], [1, 2], [2, 2], [2, 3]]
  return <>
    {links.map(([a, c], i) => <line key={i} x1={50} y1={agents[a]} x2={150} y2={caps[c][1] + 7} className="vd-line" />)}
    {agents.map((y, i) => <Dot key={y} x={42} y={y} r={10} c="vd-cat1" label={`A${i + 1}`} />)}
    {['skill', 'tool', 'connector', 'model'].map((l, i) => <Box key={l} x={150} y={caps[i][1]} w={60} h={15} r={2} label={l} />)}
    <T x={226} y={60} c="vd-t vd-muted">·</T>
  </>
}
function Team({ m }: P) {
  return <>
    <Dot x={120} y={20} r={11} c="vd-acc-f" /><T x={120} y={24} c="vd-t vd-on">S</T>
    {[50, 120, 190].map((x, i) => <g key={x}><Arrow d={`M120 31 L${x} 70`} m={m} /><Dot x={x} y={82} r={10} c="vd-cat1" label={`A${i + 1}`} /></g>)}
    <Arrow d="M62 82 H106" m={m} c="vd-line vd-dash" /><T x={84} y={102} c="vd-t vd-muted">handoff</T>
    <Shield x={160} y={58} /><T x={180} y={46} c="vd-t vd-muted" a="start">verify</T>
    <T x={60} y={44} c="vd-t vd-muted">delegate</T>
  </>
}
function Communication(_: P) {
  const pts = [0, 1, 2, 3, 4].map((i) => [120 + Math.round(Math.cos((i / 5) * 2 * Math.PI - Math.PI / 2) * 42), 60 + Math.round(Math.sin((i / 5) * 2 * Math.PI - Math.PI / 2) * 42)])
  const live = [[0, 1], [1, 3], [3, 4], [4, 0], [2, 4]], pruned = [[0, 2], [1, 2]]
  return <>
    {live.map(([a, b], i) => <line key={`l${i}`} x1={pts[a][0]} y1={pts[a][1]} x2={pts[b][0]} y2={pts[b][1]} className="vd-line vd-info-s" />)}
    {pruned.map(([a, b], i) => <line key={`p${i}`} x1={pts[a][0]} y1={pts[a][1]} x2={pts[b][0]} y2={pts[b][1]} className="vd-line vd-dash" />)}
    {pts.map(([x, y], i) => i === 2 ? <g key={i}><circle cx={x} cy={y} r={11} className="vd-node" /><Person x={x} y={y + 2} /></g> : <Dot key={i} x={x} y={y} r={9} c="vd-cat1" />)}
    <T x={20} y={20} a="start" c="vd-t vd-muted">messages</T><T x={20} y={110} a="start" c="vd-t vd-muted">- - pruned</T>
  </>
}
function StateEvolution({ m }: P) {
  return <>
    {[['S0', 22], ['S1', 72], ['S2', 122]].map(([l, x]) => <Dot key={l} x={Number(x)} y={44} r={12} c="vd-node" label={String(l)} />)}
    <Arrow d="M34 44 H58" m={m} /><Arrow d="M84 44 H108" m={m} />
    <Arrow d="M134 44 L170 44" m={m} c="vd-line vd-danger-s" /><Dot x={184} y={44} r={12} c="vd-danger-f" /><T x={184} y={48} c="vd-t vd-on">!</T>
    <Arrow d="M184 58 Q160 100 84 84" m={m} c="vd-line vd-acc-s" /><T x={150} y={106} c="vd-t vd-acc">resume from frontier</T>
    <line x1={97} y1={20} x2={97} y2={70} className="vd-frontier" />
  </>
}
function KnowledgeGraph(_: P) {
  const ring = [[120, 22, 'agent'], [186, 44, 'svc'], [176, 96, 'host'], [64, 96, 'db'], [52, 44, 'run']] as const
  const cls = { agent: 'vd-cat1', svc: 'vd-cat2', host: 'vd-cat3', db: 'vd-node', run: 'vd-node vd-dash-s' } as const
  return <>
    <circle cx={120} cy={62} r={50} className="vd-orbit" />
    {ring.map(([x, y], i) => <line key={i} x1={120} y1={62} x2={x} y2={y} className="vd-line vd-info-s" />)}
    <line x1={186} y1={44} x2={176} y2={96} className="vd-line" />
    <Dot x={120} y={62} r={12} c="vd-acc-f" /><T x={120} y={66} c="vd-t vd-on">e</T>
    {ring.map(([x, y, k]) => <Dot key={k} x={x} y={y} r={9} c={cls[k]} />)}
    <circle cx={120} cy={62} r={18} className="vd-touch" />
    <T x={6} y={14} a="start" c="vd-t vd-muted">A —p→ B</T>
    <circle cx={222} cy={16} r={9} className="vd-node" /><path d="M222 10 v6 h5" className="vd-line" /><T x={234} y={112} a="end" c="vd-t vd-muted">valid · known</T>
  </>
}
function Coordination(_: P) {
  const col = (x: number, n: number, c: string, sq = false) => Array.from({ length: n }, (_, i) => {
    const y = 18 + i * (84 / Math.max(n - 1, 1))
    return sq ? <rect key={i} x={x - 8} y={y - 8} width={16} height={16} rx={2} className={c} /> : <circle key={i} cx={x} cy={y} r={9} className={c} />
  })
  return <>
    {[[36, 18, 120, 18], [36, 18, 120, 46], [36, 60, 120, 74], [36, 102, 120, 102], [120, 46, 204, 30], [120, 74, 204, 90]].map(([a, b, c, d], i) => <line key={i} x1={a} y1={b} x2={c} y2={d} className="vd-line" />)}
    <path d="M28 18 Q8 39 28 60" className="vd-line vd-acc-s" />
    {col(36, 3, 'vd-cat1')}{col(120, 4, 'vd-node', true)}{col(204, 2, 'vd-cat3', true)}
    <T x={36} y={116} c="vd-t vd-muted">agents</T><T x={120} y={116} c="vd-t vd-muted">capabilities</T><T x={204} y={116} c="vd-t vd-muted">runtime</T>
  </>
}
function Harness(_: P) {
  const parts = [['tools', 120, 14], ['memory', 196, 40], ['skills', 196, 84], ['sandbox', 120, 106], ['perms', 44, 84], ['context', 44, 40]] as const
  return <>
    {parts.map(([l, x, y]) => <g key={l}><line x1={120} y1={60} x2={x} y2={y} className="vd-line" /><Box x={x - 24} y={y - 9} w={48} h={18} r={9} label={l} /></g>)}
    <rect x={98} y={46} width={44} height={28} rx={6} className="vd-acc-f" /><T x={120} y={64} c="vd-t vd-on">LLM</T>
  </>
}
function AgentBox(_: P) {
  return <>
    <path d="M60 34 L120 14 L180 34 L120 54 Z" className="vd-node" /><path d="M60 34 V86 L120 106 V54" className="vd-node" /><path d="M180 34 V86 L120 106" className="vd-node" />
    <path d="M72 50 L108 62 V82 L72 70 Z" className="vd-term" />
    <T x={88} y={71} c="vd-t vd-acc">&gt;_</T>
    <Shield x={206} y={42} /><T x={206} y={72} c="vd-t vd-muted">deny</T><T x={206} y={84} c="vd-t vd-muted">all</T>
    <T x={150} y={72} c="vd-t vd-muted">Job</T><T x={22} y={112} a="start" c="vd-t vd-muted">non-root · read-only · no token</T>
  </>
}
function BoxTemplate({ m }: P) {
  return <>
    <path d="M14 10 h58 l12 12 v88 h-70 z" className="vd-node" /><path d="M72 10 v12 h12" className="vd-line" />
    {[[34, 'cpu', 0.6], [56, 'mem', 0.4], [78, 'disk', 0.75]].map(([y, l, f]) => <g key={String(l)}><T x={20} y={Number(y) + 3} a="start" c="vd-t vd-muted">{String(l)}</T><line x1={44} y1={Number(y)} x2={76} y2={Number(y)} className="vd-line" /><circle cx={44 + 32 * Number(f)} cy={Number(y)} r={3.5} className="vd-acc-f" /></g>)}
    <T x={20} y={100} a="start" c="vd-t vd-info">@sha256</T>
    <Arrow d="M92 60 H130" m={m} c="vd-line vd-acc-s" />
    <path d="M150 40 L186 28 L222 40 L186 52 Z" className="vd-node" /><path d="M150 40 V80 L186 92 V52" className="vd-node" /><path d="M222 40 V80 L186 92" className="vd-node" />
    <T x={186} y={112} c="vd-t vd-muted">[&quot;sleep&quot;,&quot;1800&quot;]</T>
  </>
}
function ConnectorVault({ m }: P) {
  return <>
    <rect x={12} y={44} width={40} height={32} rx={5} className="vd-node" /><T x={32} y={64}>key</T>
    <Arrow d="M52 60 H94" m={m} c="vd-line vd-acc-s" /><T x={73} y={52} c="vd-t vd-acc">in</T>
    <rect x={96} y={36} width={48} height={48} rx={6} className="vd-node vd-info-s" /><circle cx={120} cy={58} r={9} className="vd-line" /><rect x={116} y={62} width={8} height={10} className="vd-info-f" />
    <line x1={86} y1={96} x2={70} y2={110} className="vd-line vd-danger-s" /><T x={60} y={108} c="vd-t vd-danger" a="end">never out</T>
    <Arrow d="M144 60 H176" m={m} c="vd-line vd-dash" />
    <path d="M178 50 h14 v-6 h6 v6 h4 v20 h-24 z" className="vd-node" /><T x={198} y={96} c="vd-t vd-muted">action</T>
  </>
}
function PolicyGate({ m }: P) {
  return <>
    <rect x={104} y={16} width={10} height={88} className="vd-node" /><rect x={126} y={16} width={10} height={88} className="vd-node" />
    <line x1={114} y1={40} x2={126} y2={40} className="vd-line vd-thick" /><line x1={114} y1={80} x2={126} y2={80} className="vd-line vd-thick" />
    <Arrow d="M20 40 H100" m={m} c="vd-line vd-acc-s" /><T x={60} y={32} c="vd-t vd-acc">named</T><Arrow d="M140 40 H220" m={m} c="vd-line vd-acc-s" />
    <Arrow d="M20 80 H96" m={m} c="vd-line vd-danger-s" /><T x={60} y={98} c="vd-t vd-danger">unnamed ✕</T>
    <T x={180} y={80} c="vd-t vd-muted">budget cap</T>
  </>
}

const DRAW: Record<DiagramKind, (p: P) => ReactNode> = {
  loop: Loop, run: Run, 'task-dag': TaskDag, 'judge-panel': JudgePanel, 'recovery-frontier': RecoveryFrontier,
  'goal-decomposition': GoalDecomposition, workflow: Workflow, capability: Capability, team: Team, communication: Communication,
  'state-evolution': StateEvolution, 'knowledge-graph': KnowledgeGraph, coordination: Coordination, harness: Harness,
  'agent-box': AgentBox, 'box-template': BoxTemplate, 'connector-vault': ConnectorVault, 'policy-gate': PolicyGate,
}

export function VisualDiagramSvg({ kind, label, className }: { kind: DiagramKind; label: string; className?: string }) {
  const m = `vd-arrow-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`
  const Draw = DRAW[kind]
  return (
    <svg viewBox="0 0 240 120" className={`vd-svg${className ? ` ${className}` : ''}`} role="img" aria-label={label} data-diagram={kind} focusable="false">
      <defs><marker id={m} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L8 4 L0 8 z" className="vd-arrowhead" /></marker></defs>
      <Draw m={m} />
    </svg>
  )
}
