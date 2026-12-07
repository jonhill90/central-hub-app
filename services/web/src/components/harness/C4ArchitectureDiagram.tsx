'use client'
// Spec 0064, XR-MI6 (C4 architecture diagram): Central Hub at three C4 levels, picked with three pressed-state buttons.
// Context: a person and an MCP client use the hub, which signs people in at Keycloak, takes its deploy secrets from
// OpenBao, calls GitHub and would reach OmniRoute and Paperclip on the VPS only through the gated vps-egress lane (off
// while vpsEgressEnabled is false). Containers: central-hub-app (Next.js), hub-mcp (its tools, read-only and admin-gated
// writes), loop-engine (its bundled loop graphs) and facts-db (PostgreSQL 16), as docs/architecture.md draws them.
// Components: the parts inside each container. The counts are passed in (the page's HUB_MCP_TOOL_COUNT and
// BUNDLED_GRAPHS), never written here. The layout is a fixed grid (c4Model, pure and tested): no randomness, no overlap.
// Hovering or focusing a box lights it, its relationships and its neighbours, dims the rest and says what it is;
// Enter or a click on the system or a container zooms one level in. Zero dependencies: SVG and the theme's tokens.
// Spec 0068: each box that is a known product carries its CC0 or MIT mark (BrandIcon, spec 0065's marks), and each box
// says whether the hub needs it (required: a solid outline) or runs without it (optional: a dashed outline), with a
// legend under the drawing.
import { useId, useMemo, useState } from 'react'
import { BRAND_MARKS, type BrandSlug } from '@/lib/brand-icons'
import { BrandIcon } from '../BrandIcon'

export type C4Level = 'context' | 'containers' | 'components'
export const C4_LEVELS: readonly C4Level[] = ['context', 'containers', 'components']
const LEVEL_LABEL: Record<C4Level, string> = { context: 'Context', containers: 'Containers', components: 'Components' }

/** The numbers the boxes quote, from the code that owns them. */
export interface C4Facts { mcpTools: number; mcpAdminTools: number; loopGraphs: number }

export type C4Kind = 'person' | 'system' | 'container' | 'component' | 'store' | 'external' | 'gated'
/** Spec 0068: whether the hub needs a part to serve its pages (required) or runs without it, a page saying so
 *  (optional); people and agents are neither. */
export type C4Need = 'required' | 'optional'
export interface C4Node { id: string; label: string; tech: string; desc: string; kind: C4Kind; x: number; y: number; w: number; h: number; zoom?: C4Level; boundary?: string; brand?: BrandSlug; need?: C4Need }
export interface C4Boundary { id: string; label: string; x: number; y: number; w: number; h: number }
export interface C4Edge { id: string; from: string; to: string; label: string; dashed?: boolean }
export interface C4Model { level: C4Level; width: number; height: number; nodes: C4Node[]; edges: C4Edge[]; boundaries: C4Boundary[] }

const W = 1000

/** Spec 0068: each box's brand mark (a CC0 Simple Icons or MIT Lobe mark, or the hub's own drawing) and whether the
 *  hub needs it. central-hub-app and facts-db (and the parts inside them that every page reads through) are required;
 *  hub-mcp, loop-engine, Keycloak (sign-in may be off), OpenBao, GitHub and the gated VPS lane are optional. */
export const C4_PARTS: Record<string, { brand?: BrandSlug; need: C4Need }> = {
  hub: { need: 'required' },
  web: { brand: 'nextjs', need: 'required' }, pages: { brand: 'nextjs', need: 'required' }, client: { need: 'required' }, readers: { need: 'required' }, control: { need: 'optional' },
  db: { brand: 'postgres', need: 'required' }, facts: { brand: 'postgres', need: 'required' }, loopschema: { brand: 'postgres', need: 'optional' },
  mcp: { brand: 'mcp', need: 'optional' }, reads: { brand: 'mcp', need: 'optional' }, writes: { brand: 'mcp', need: 'optional' },
  le: { brand: 'python', need: 'optional' }, board: { need: 'optional' }, sched: { need: 'optional' }, api: { brand: 'python', need: 'optional' },
  vault: { brand: 'openbao', need: 'optional' }, runner: { brand: 'python', need: 'optional' }, graphs: { need: 'optional' },
  keycloak: { brand: 'keycloak', need: 'optional' }, openbao: { brand: 'openbao', need: 'optional' }, github: { brand: 'github', need: 'optional' },
  vps: { brand: 'omniroute', need: 'optional' },
}

/** The diagram at one level: its boxes (placed on a fixed grid), its boundaries and its labelled relationships. */
export function c4Model(level: C4Level, f: C4Facts): C4Model {
  const m = c4Layout(level, f)
  return { ...m, nodes: m.nodes.map((n) => (C4_PARTS[n.id] ? { ...n, ...C4_PARTS[n.id] } : n)) }
}

function c4Layout(level: C4Level, f: C4Facts): C4Model {
  const read = f.mcpTools - f.mcpAdminTools
  const box = (id: string, label: string, tech: string, desc: string, kind: C4Kind, x: number, y: number, w: number, h: number, more: Partial<C4Node> = {}): C4Node => ({ id, label, tech, desc, kind, x, y, w, h, ...more })
  const e = (from: string, to: string, label: string, dashed = false): C4Edge => ({ id: `${from}>${to}`, from, to, label, ...(dashed ? { dashed } : {}) })
  const person = (y: number, w: number, h: number, x: number) => box('person', 'Person', 'in a browser', 'Someone signed in to the web cockpit: reads work, agents, runs, facts and the harness; an admin may start and steer runs.', 'person', x, y, w, h)
  const agent = (y: number, w: number, h: number, x: number) => box('agent', 'Agent', 'an MCP client', 'An agent session calling hub-mcp over MCP with a bearer token from Keycloak.', 'person', x, y, w, h)
  const EXT: Record<string, [string, string, string, C4Kind]> = {
    keycloak: ['Keycloak', 'OIDC provider', 'Signs people in to the web app (HUB_AUTH=oidc) and issues the tokens hub-mcp checks over HTTP.', 'external'],
    openbao: ['OpenBao', 'the platform vault', 'The platform\'s secrets store; External Secrets give each app its deploy secrets (database passwords, API tokens).', 'external'],
    vps: ['VPS lane', 'gated: vps-egress', 'OmniRoute and Paperclip on the VPS, reachable only through the vps-egress proxy, which is not made while vpsEgressEnabled is false.', 'gated'],
    github: ['GitHub', 'git forge', 'Repositories, pull requests and issues: read by hub-mcp\'s github_read and written by loop-engine\'s git_forge connector.', 'external'],
  }
  const ext = (id: keyof typeof EXT & string, x: number, y: number, w: number, h: number) => box(id, ...EXT[id], x, y, w, h)
  const externals = (y: number, h: number): C4Node[] => [ext('keycloak', 20, y, 220, h), ext('openbao', 266, y, 220, h), ext('vps', 512, y, 220, h), ext('github', 758, y, 222, h)]
  const mcpTech = `${f.mcpTools} tools, ${f.mcpAdminTools} admin-gated`
  const leTech = `${f.loopGraphs} bundled loop graphs`
  if (level === 'context') {
    return {
      level, width: W, height: 480, boundaries: [],
      nodes: [
        person(24, 220, 76, 200), agent(24, 220, 76, 580),
        box('hub', 'Central Hub', 'the software system', `The agents' workbench and cockpit: central-hub-app (Next.js), hub-mcp (${f.mcpTools} tools: ${read} read-only, ${f.mcpAdminTools} admin-gated), loop-engine (${leTech}) on facts-db (PostgreSQL 16).`, 'system', 290, 190, 420, 110, { zoom: 'containers' }),
        ...externals(380, 80),
      ],
      edges: [
        e('person', 'hub', 'uses, HTTPS'), e('agent', 'hub', 'MCP over HTTP'), e('hub', 'keycloak', 'OIDC sign-in'), e('openbao', 'hub', 'deploy secrets'),
        e('hub', 'vps', 'models (off)', true), e('hub', 'github', 'reads, PRs'),
      ],
    }
  }
  if (level === 'containers') {
    return {
      level, width: W, height: 600,
      boundaries: [{ id: 'b-hub', label: 'Central Hub', x: 20, y: 112, w: 960, h: 360 }],
      nodes: [
        person(16, 200, 70, 30), agent(16, 200, 70, 400), ext('github', 760, 16, 220, 70),
        box('web', 'central-hub-app', 'Next.js, services/web', 'The web app: every page reads through one data client; loop control and the workbench routes are admin-only and call loop-engine\'s API.', 'container', 50, 200, 250, 96, { zoom: 'components', boundary: 'b-hub' }),
        box('mcp', 'hub-mcp', mcpTech, `The MCP server, services/mcp: ${read} read-only tools over the notebook, fact graph, c1 and GitHub; ${f.mcpAdminTools} admin-gated write tools that call loop-engine's API only when loop control is on.`, 'container', 375, 145, 250, 84, { zoom: 'components', boundary: 'b-hub' }),
        box('le', 'loop-engine', leTech, `Validates and runs the ${f.loopGraphs} bundled loop graphs with checkpoints; serves the runs, scheduler, task board, vault and box-template API.`, 'container', 700, 200, 250, 96, { zoom: 'components', boundary: 'b-hub' }),
        box('db', 'facts-db', 'PostgreSQL 16', 'The fact graph, read with a read-only role, and loop-engine\'s schema loop: checkpoints, the task board and runtime facts.', 'store', 375, 350, 250, 96, { zoom: 'components', boundary: 'b-hub' }),
        ext('keycloak', 20, 508, 220, 76), ext('vps', 520, 508, 220, 76), ext('openbao', 760, 508, 220, 76),
      ],
      edges: [
        e('person', 'web', 'HTTPS'), e('agent', 'mcp', 'MCP, bearer token'), e('web', 'keycloak', 'OIDC sign-in'), e('mcp', 'keycloak', 'token check'),
        e('web', 'le', 'loop control, API token'), e('web', 'db', 'read-only role'), e('mcp', 'db', 'read-only role'), e('le', 'db', 'schema loop'),
        e('openbao', 'le', 'deploy secrets'), e('le', 'vps', 'OmniRoute (off)', true), e('le', 'github', 'git_forge'),
      ],
    }
  }
  const C = { width: 1200, height: 710 }
  return {
    level, ...C,
    boundaries: [
      { id: 'b-web', label: 'central-hub-app', x: 20, y: 100, w: 310, h: 460 },
      { id: 'b-mcp', label: `hub-mcp · ${f.mcpTools} tools`, x: 370, y: 100, w: 320, h: 200 },
      { id: 'b-le', label: 'loop-engine', x: 730, y: 100, w: 450, h: 460 },
      { id: 'b-db', label: 'facts-db · PostgreSQL 16', x: 370, y: 340, w: 320, h: 220 },
    ],
    nodes: [
      person(14, 180, 60, 40), ext('keycloak', 250, 14, 180, 60), agent(14, 180, 60, 470), ext('openbao', 920, 14, 200, 60),
      box('pages', 'Pages', 'React server components', '/work, /agents, /chat, /runs, /loops, /facts, /connect, /dictionary, /harness and the rest.', 'component', 40, 136, 270, 64, { boundary: 'b-web' }),
      box('client', 'Data client', 'hub.ts', 'The one data client every page reads through, local or over the read-only /api/v1.', 'component', 40, 250, 125, 64, { boundary: 'b-web' }),
      box('control', 'Loop control', 'admin routes', 'POST /api/v1/runs and its steer, approve and resume routes, for admins from the app\'s own pages.', 'component', 185, 290, 125, 64, { boundary: 'b-web' }),
      box('readers', 'Readers', 'one per store', 'One reader module per store (catalog, agents, notebook, facts, runs); only catalog.ts reads the catalog.', 'component', 40, 380, 125, 64, { boundary: 'b-web' }),
      box('reads', `${read} read tools`, 'read-only', 'Read-only tools: the notebook, the fact graph, c1, GitHub, the runs, the task board and retrieval.', 'component', 390, 140, 130, 130, { boundary: 'b-mcp' }),
      box('writes', `${f.mcpAdminTools} write tools`, 'admin-gated', 'loop_start, loop_steer, loop_approve, loop_resume, the six task board changes and facts_assert; off unless loop control is set.', 'component', 540, 140, 130, 130, { boundary: 'b-mcp' }),
      box('board', 'Task board', 'work items', 'The shared task board the work_* tools change.', 'component', 750, 140, 140, 64, { boundary: 'b-le' }),
      box('sched', 'Scheduler', 'triggers', 'Starts the scheduled loops\' runs, dry unless a trigger says otherwise.', 'component', 1020, 140, 140, 64, { boundary: 'b-le' }),
      box('api', 'serve', 'HTTP API', 'loop-engine\'s HTTP API, called only by hub-mcp and central-hub-app with its token.', 'component', 750, 290, 140, 64, { boundary: 'b-le' }),
      box('vault', 'Vault', 'write-only', 'Keys saved on /connect, never read back; on c1 the k8s-secret backend, with an openbao backend in the code.', 'component', 1020, 290, 140, 64, { boundary: 'b-le' }),
      box('runner', 'Runner', 'checkpointed', 'Validates a graph, walks it, runs judge panels and script checks, and checkpoints every settled step.', 'component', 750, 440, 140, 64, { boundary: 'b-le' }),
      box('graphs', `${f.loopGraphs} loop graphs`, 'graphs/*.json', 'The bundled loop graphs, each validated before it runs.', 'component', 1020, 440, 140, 64, { boundary: 'b-le' }),
      box('facts', 'Fact graph', 'read-only role', 'The notebook\'s facts and the runtime facts, merged and labelled by source.', 'store', 390, 380, 130, 140, { boundary: 'b-db' }),
      box('loopschema', 'schema loop', 'loop-engine only', 'Checkpoints, runs, the task board and runtime facts, written by loop-engine alone.', 'store', 540, 380, 130, 140, { boundary: 'b-db' }),
      ext('github', 520, 620, 200, 72), ext('vps', 940, 620, 220, 72),
    ],
    edges: [
      e('person', 'pages', 'HTTPS'), e('pages', 'keycloak', 'OIDC sign-in'), e('pages', 'client', 'every read'), e('pages', 'control', 'admin forms'),
      e('client', 'readers', 'local or /api/v1'), e('readers', 'facts', 'read-only'), e('control', 'api', 'API token'), e('agent', 'reads', 'MCP'),
      e('agent', 'writes', 'MCP, admin'), e('reads', 'facts', 'read-only'), e('writes', 'api', 'API token'), e('api', 'board', 'changes'),
      e('api', 'vault', 'keys'), e('api', 'runner', 'starts runs'), e('runner', 'graphs', 'validates'), e('sched', 'runner', 'triggers'),
      e('runner', 'loopschema', 'checkpoints'), e('board', 'loopschema', 'rows'), e('openbao', 'api', 'deploy secrets'), e('runner', 'vps', 'judges (off)', true),
      e('runner', 'github', 'git_forge, PRs'),
    ],
  }
}

/** Spec 0068: a box's brand mark, top left inside it. */
export const ICON = 16
const centre = (n: C4Node) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 })
/** Where the line from a box's centre toward (tx, ty) leaves the box. */
export function exitPoint(n: C4Node, tx: number, ty: number): { x: number; y: number } {
  const c = centre(n), dx = tx - c.x, dy = ty - c.y
  if (!dx && !dy) return c
  const s = Math.min(dx ? n.w / 2 / Math.abs(dx) : Infinity, dy ? n.h / 2 / Math.abs(dy) : Infinity)
  return { x: c.x + dx * s, y: c.y + dy * s }
}

export interface C4Rect { x: number; y: number; w: number; h: number }
export interface C4Route { edge: C4Edge; x1: number; y1: number; x2: number; y2: number; pill: C4Rect }
const PILL_H = 17
const pillW = (label: string) => label.length * 6.1 + 10
const hits = (a: C4Rect, b: C4Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
/** Each relationship's line, box edge to box edge, and its label's pill: placed at the first point along the line
 *  (the middle first, then outward) where it covers no box and no pill placed before it. Deterministic. */
export function c4Routes(m: C4Model): C4Route[] {
  const byId = new Map(m.nodes.map((n) => [n.id, n])), placed: C4Rect[] = []
  return m.edges.map((edge) => {
    const a = byId.get(edge.from)!, b = byId.get(edge.to)!, ca = centre(a), cb = centre(b)
    const p = exitPoint(a, cb.x, cb.y), q = exitPoint(b, ca.x, ca.y), w = pillW(edge.label)
    const at = (t: number): C4Rect => ({ x: p.x + (q.x - p.x) * t - w / 2, y: p.y + (q.y - p.y) * t - PILL_H / 2, w, h: PILL_H })
    const free = (r: C4Rect) => !m.nodes.some((n) => hits(r, n)) && !placed.some((o) => hits(r, o))
    const pill = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82].map(at).find(free) ?? at(0.5)
    placed.push(pill)
    return { edge, x1: p.x, y1: p.y, x2: q.x, y2: q.y, pill }
  })
}

export function C4ArchitectureDiagram({ facts, initial = 'containers' }: { facts: C4Facts; initial?: C4Level }) {
  const [level, setLevel] = useState<C4Level>(initial)
  const [active, setActive] = useState<string | null>(null)
  const m = useMemo(() => c4Model(level, facts), [level, facts])
  const routes = useMemo(() => c4Routes(m), [m])
  const uid = useId().replace(/:/g, '')
  const byId = new Map(m.nodes.map((n) => [n.id, n]))
  const lit = active ? new Set([active, ...m.edges.flatMap((e) => (e.from === active ? [e.to] : e.to === active ? [e.from] : []))]) : null
  const on = active ? byId.get(active) ?? null : null
  const pick = (l: C4Level) => { setLevel(l); setActive(null) }
  return (
    <section className="xr-card c4" data-testid="harness-c4" data-level={level} data-boxes={m.nodes.length} data-relations={m.edges.length}>
      <div className="xr-head">
        <h3>Architecture, C4</h3>
        <div className="c4-levels" role="group" aria-label="C4 level">
          {C4_LEVELS.map((l, i) => <button key={l} type="button" aria-pressed={level === l} onClick={() => pick(l)}>{i + 1}. {LEVEL_LABEL[l]}</button>)}
        </div>
      </div>
      <svg viewBox={`0 0 ${m.width} ${m.height}`} className="xr-svg c4-svg" role="group" aria-label={`Central Hub, ${LEVEL_LABEL[level]} level: ${m.nodes.length} boxes, ${m.edges.length} relationships`}>
        <defs>
          <marker id={`${uid}-arrow`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="c4-arrow" /></marker>
        </defs>
        {m.boundaries.map((b) => (
          <g key={b.id} className={`c4-boundary${lit ? ' dim' : ''}`} data-c4-boundary={b.id}>
            <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={10} />
            <text x={b.x + 10} y={b.y + 18}>{b.label}</text>
          </g>
        ))}
        {routes.map(({ edge: e, x1, y1, x2, y2, pill }) => {
          const hot = active !== null && (e.from === active || e.to === active)
          return (
            <g key={e.id} className={`c4-edge${e.dashed ? ' dashed' : ''}${hot ? ' on' : lit ? ' dim' : ''}`} data-c4-edge={e.id}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} markerEnd={`url(#${uid}-arrow)`} />
              <rect x={pill.x} y={pill.y} width={pill.w} height={pill.h} rx={8} className="c4-edge-pill" />
              <text x={pill.x + pill.w / 2} y={pill.y + 13} textAnchor="middle">{e.label}</text>
            </g>
          )
        })}
        {m.nodes.map((n) => {
          const tall = n.h >= 90
          return (
            <g key={n.id} className={`c4-node k-${n.kind}${n.need ? ` n-${n.need}` : ''}${active === n.id ? ' on' : lit ? (lit.has(n.id) ? ' near' : ' dim') : ''}${n.zoom ? ' zoomable' : ''}`} data-c4-node={n.id}
              data-c4-need={n.need} data-c4-brand={n.brand}
              tabIndex={0} role="button" aria-label={`${n.label}, ${n.tech}${n.need ? `, ${n.need}` : ''}. ${n.desc}${n.zoom ? ` Press Enter for the ${LEVEL_LABEL[n.zoom]} level.` : ''}`}
              onMouseEnter={() => setActive(n.id)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(n.id)} onBlur={() => setActive(null)}
              onClick={() => n.zoom && pick(n.zoom)} onKeyDown={(ev) => { if (n.zoom && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); pick(n.zoom) } }}>
              {n.kind === 'store'
                ? <path d={`M${n.x},${n.y + 8} a${n.w / 2},8 0 0 1 ${n.w},0 v${n.h - 16} a${n.w / 2},8 0 0 1 ${-n.w},0 z M${n.x},${n.y + 8} a${n.w / 2},8 0 0 0 ${n.w},0`} className="c4-shape" />
                : <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={n.kind === 'person' ? 22 : 8} className="c4-shape" />}
              {n.brand && <svg x={n.x + 7} y={n.y + (n.kind === 'store' ? 19 : 7)} width={ICON} height={ICON} className="c4-brand" overflow="visible"><BrandIcon slug={n.brand} size={ICON} /></svg>}
              <text x={n.x + n.w / 2} y={n.y + n.h / 2 - (tall ? 8 : 3)} textAnchor="middle" className="c4-label">{n.label}</text>
              <text x={n.x + n.w / 2} y={n.y + n.h / 2 + (tall ? 12 : 14)} textAnchor="middle" className="c4-tech">[{n.tech}]</text>
              <title>{`${n.label}: ${n.desc}`}</title>
            </g>
          )
        })}
      </svg>
      <ul className="c4-legend" aria-label="Legend" data-testid="harness-c4-legend">
        <li data-c4-legend="required"><svg viewBox="0 0 22 14" aria-hidden="true"><rect x="1" y="1" width="20" height="12" rx="3" className="c4-key req" /></svg>Required: the hub needs it to serve its pages ({m.nodes.filter((n) => n.need === 'required').length})</li>
        <li data-c4-legend="optional"><svg viewBox="0 0 22 14" aria-hidden="true"><rect x="1" y="1" width="20" height="12" rx="3" className="c4-key opt" /></svg>Optional: the hub runs without it, and its pages say so ({m.nodes.filter((n) => n.need === 'optional').length})</li>
        <li data-c4-legend="off"><svg viewBox="0 0 22 14" aria-hidden="true"><line x1="1" y1="7" x2="21" y2="7" className="c4-key off" /></svg>Off or refused</li>
        {/* Spec 0070 (XR-MI6): honest about the marks: the products' own CC0 or MIT marks, and the hub's own drawings for
            the systems that have none it may use (each named, from the level's boxes). */}
        <li data-c4-legend="brand"><BrandIcon slug="postgres" size={14} />CC0/MIT brand marks &amp; custom system icons{(() => {
          const own = [...new Set(m.nodes.filter((n) => n.brand && BRAND_MARKS[n.brand].source === 'in-house').map((n) => n.label))]
          return own.length ? <span className="muted"> ({own.join(', ')} drawn in-house)</span> : null
        })()}</li>
      </ul>
      <p className="c4-detail small" aria-live="polite" data-c4-detail={on?.id ?? ''}>
        {on
          ? <><strong>{on.label}</strong> <span className="muted">[{on.tech}]{on.need ? ` · ${on.need}` : ''}</span> {on.desc}{' '}
            {m.edges.filter((e) => e.from === on.id || e.to === on.id).map((e) => `${e.from === on.id ? '→' : '←'} ${byId.get(e.from === on.id ? e.to : e.from)!.label}: ${e.label}`).join('; ')}</>
          : <span className="muted">Hover or focus a box to light its relationships; pick the system or a container to zoom in. Dashed lines are off or refused.</span>}
      </p>
    </section>
  )
}
