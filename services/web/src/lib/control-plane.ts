// Spec 0076: /harness' Platform Architecture & Control-Plane overview, its pure half (PlatformControlPlane.tsx draws it).
// It replaces spec 0054's radial flow atlas, whose spokes said only "this part exists, with this count". The map is a C4
// container view across six lanes, left to right as a request travels: the clients (a browser, a phone, an agent's MCP
// client), the edge (the ingress gateway and Keycloak), the hub's own services (central-hub-app, hub-mcp), the runtime
// (loop-engine and OpenBao), the stores (facts-db, the notebook checkout), and where work runs or leaves (the agent
// boxes and their acpx worker on the jump host, GitHub, and the VPS behind its gated egress lane). Every edge is a runtime
// seam, and the matrix under the map lists each with its protocol, contract, auth, direction, gate and live state.
//
// The layout is fixed and checked: each lane a column, each part a card in a row, an edge to the next lane an S-curve
// in the gutter between them, an edge that skips lanes an orthogonal route through the free channel under its source's
// row (so no edge runs behind a card), and an edge within a lane a short vertical line. Each edge's label pill is placed
// and then pushed along its own segment until it overlaps no other pill and no card (tests/spec0076.test.ts proves it).
// Every count is passed in (the page reads them: API_SURFACE, HUB_MCP_TOOL_COUNT, the facts and notebook state, the
// boxes); a count that could not be read is null and the card says "not read", never a guess. Hostnames are never named:
// this repository is public (AGENTS.md rule 3). Data and geometry only; nothing here touches the page.

export type CpLaneId = 'clients' | 'edge' | 'services' | 'runtime' | 'stores' | 'exec'
export const CP_LANES: { id: CpLaneId; label: string }[] = [
  { id: 'clients', label: 'Clients' }, { id: 'edge', label: 'Edge & identity' }, { id: 'services', label: 'Hub services' },
  { id: 'runtime', label: 'Runtime & secrets' }, { id: 'stores', label: 'Stores' }, { id: 'exec', label: 'Execution & external' },
]

export type CpKind = 'client' | 'edge' | 'service' | 'runtime' | 'store' | 'exec' | 'external'
export type CpState = 'live' | 'off' | 'unread' | 'static'
export interface CpFacts {
  /** hub-mcp's tools and how many are admin-gated writes (workbench-catalog.ts). */
  mcpTools: number; mcpAdminTools: number
  /** The Hub API's operations and how many are admins only (api-surface.ts). */
  apiOps: number; apiAdminOps: number
  /** The loop graphs drawn, and whether loop-engine's own list answered (live) or the bundled copy stands in. */
  loopGraphs: number; graphSource: 'live' | 'bundled'
  /** Whether loop control is on for this visitor (the app's admin routes and hub-mcp's writes call loop-engine). */
  loopControl: boolean
  facts: number | null; notes: number | null; boxes: number | null; agents: number | null
}

export interface CpNode {
  id: string; label: string; tech: string; role: string; lane: CpLaneId; row: number; kind: CpKind
  /** Whether the hub needs it to serve its pages (spec 0068's rule). */
  need: 'required' | 'optional'
  state: CpState; stat: string | null; href: string | null
  x: number; y: number; w: number; h: number
}
export interface CpSeam {
  id: string; from: string; to: string; label: string; protocol: string; contract: string; auth: string
  direction: 'read' | 'write' | 'read/write'; gate: string; state: CpState; ops: string; dashed: boolean
}
export interface CpEdge extends CpSeam { path: string; lx: number; ly: number; lw: number; lh: number; route: 'gutter' | 'channel' | 'vertical' }
export interface CpModel { width: number; height: number; lanes: { id: CpLaneId; label: string; x: number; w: number }[]; nodes: CpNode[]; edges: CpEdge[]; seams: CpSeam[] }

export const CP_NODE_W = 196
export const CP_NODE_H = 84
const GAP = 96
const ROW_GAP = 72
const PAD = 20
const HEAD = 34
const PILL_H = 20
/** A pill's width for its label in 11.5px monospace. */
export const pillWidth = (s: string) => Math.round(s.length * 7 + 14)

const n = (v: number | null, unit: string) => (v === null ? 'not read' : `${v.toLocaleString('en-US')} ${unit}`)

type Seed = Omit<CpNode, 'x' | 'y' | 'w' | 'h'>
type SeamSeed = Omit<CpSeam, 'dashed'> & { dashed?: boolean }

/** The parts and the seams between them, with the live counts and states the page read. */
export function controlPlaneParts(f: CpFacts): { nodes: Seed[]; seams: CpSeam[] } {
  const reads = f.mcpTools - f.mcpAdminTools
  const control: CpState = f.loopControl ? 'live' : 'off'
  const nodes: Seed[] = [
    { id: 'browser', label: 'Browser', tech: 'Desktop web cockpit', role: 'A person signed in reads work, agents, runs, loops, facts and the architecture; an admin may start and steer runs.', lane: 'clients', row: 0, kind: 'client', need: 'required', state: 'static', stat: null, href: null },
    { id: 'phone', label: 'Phone', tech: 'Mobile browser, 390px up', role: 'The same pages, laid out for a phone: the home ask card, runs and the facts dock.', lane: 'clients', row: 1, kind: 'client', need: 'optional', state: 'static', stat: null, href: null },
    { id: 'agent', label: 'Agent · MCP', tech: 'Claude Code, Codex, others', role: 'An agent that orients itself, reads the notebook, facts and runs, and (an admin\'s) starts or steers a loop.', lane: 'clients', row: 2, kind: 'client', need: 'optional', state: 'static', stat: null, href: '/agents' },
    { id: 'gateway', label: 'Ingress gateway', tech: 'TLS, routes by host', role: 'Terminates TLS and routes each host to its service; nothing is reachable around it.', lane: 'edge', row: 0, kind: 'edge', need: 'required', state: 'static', stat: null, href: null },
    { id: 'keycloak', label: 'Keycloak', tech: 'OIDC identity provider', role: 'Signs people in (OIDC code flow) and names their groups; the app reads the admin group from the token.', lane: 'edge', row: 1, kind: 'edge', need: 'optional', state: 'static', stat: null, href: '/connect/identity' },
    { id: 'web', label: 'central-hub-app', tech: 'Next.js, one data client', role: 'Every page reads through one client (hub.ts); loop control and the workbench are admin-only routes.', lane: 'services', row: 0, kind: 'service', need: 'required', state: 'live', stat: `${f.apiOps} API ops · ${f.apiAdminOps} admin`, href: '/harness' },
    { id: 'mcp', label: 'hub-mcp', tech: 'Python MCP server', role: `${reads} read-only tools for every agent and ${f.mcpAdminTools} admin-gated writes, each off until loop control (or, for gateway_invoke, the MCP gateway's policy) is set.`, lane: 'services', row: 1, kind: 'service', need: 'optional', state: 'live', stat: `${f.mcpTools} tools · ${reads} read`, href: '/connect' },
    { id: 'le', label: 'loop-engine', tech: 'Python, checkpointed runner', role: 'Validates and runs the declarative loop graphs, schedules them, and keeps the task board, harness queue and write-only vault.', lane: 'runtime', row: 0, kind: 'runtime', need: 'optional', state: f.graphSource === 'live' ? 'live' : 'off', stat: `${f.loopGraphs} loop graphs`, href: '/loops' },
    { id: 'openbao', label: 'OpenBao', tech: 'Secrets vault', role: 'Holds the deploy and agent secrets; loop-engine writes keys into it and never reads one back to a page.', lane: 'runtime', row: 1, kind: 'runtime', need: 'optional', state: 'static', stat: null, href: '/connect/guardrails' },
    { id: 'factsdb', label: 'facts-db', tech: 'PostgreSQL 16', role: 'The bi-temporal fact graph (each fact with its trust grade and evidence) and loop-engine\'s schema loop (runs, steps, tasks).', lane: 'stores', row: 0, kind: 'store', need: 'required', state: f.facts === null ? 'unread' : 'live', stat: n(f.facts, 'facts'), href: '/facts' },
    { id: 'notebook', label: 'Notebook', tech: 'Markdown checkout, read-only', role: 'The agents\' notes, their work graph and the program backlog, read from a checkout on disk.', lane: 'stores', row: 1, kind: 'store', need: 'optional', state: f.notes === null ? 'unread' : 'live', stat: n(f.notes, 'notes'), href: '/notebook' },
    { id: 'boxes', label: 'Agent boxes', tech: 'acpx worker on the jump host', role: 'Live boxes (one Job each) where an agent runs; the acpx worker on the jump host claims harness work from loop-engine.', lane: 'exec', row: 0, kind: 'exec', need: 'optional', state: f.boxes === null ? 'unread' : 'live', stat: n(f.boxes, f.boxes === 1 ? 'box' : 'boxes'), href: '/systems#systems-box-builder' },
    { id: 'github', label: 'GitHub', tech: 'REST API, read', role: 'Pull requests, checks and files an agent reads through hub-mcp; nothing here merges.', lane: 'exec', row: 1, kind: 'external', need: 'optional', state: 'static', stat: null, href: null },
    { id: 'vps', label: 'VPS (gated)', tech: 'OmniRoute, Paperclip', role: 'The model router and Paperclip, reached only through the gated vps-egress lane, off unless the platform opens it.', lane: 'exec', row: 2, kind: 'external', need: 'optional', state: 'off', stat: 'egress gated', href: '/connect' },
  ]
  const s = (x: SeamSeed): CpSeam => ({ dashed: false, ...x })
  const seams: CpSeam[] = [
    s({ id: 'browser>gateway', from: 'browser', to: 'gateway', label: 'HTTPS', protocol: 'HTTPS', contract: 'Pages and /api/v1', auth: 'Session cookie (OIDC)', direction: 'read/write', gate: 'Signed in', state: 'static', ops: 'Every page' }),
    s({ id: 'phone>gateway', from: 'phone', to: 'gateway', label: 'HTTPS', protocol: 'HTTPS', contract: 'Pages and /api/v1', auth: 'Session cookie (OIDC)', direction: 'read/write', gate: 'Signed in', state: 'static', ops: 'Every page' }),
    s({ id: 'agent>gateway', from: 'agent', to: 'gateway', label: 'MCP', protocol: 'MCP over HTTPS', contract: 'hub-mcp tool list', auth: 'Bearer token', direction: 'read/write', gate: 'Token', state: 'static', ops: `${f.mcpTools} tools` }),
    s({ id: 'gateway>keycloak', from: 'gateway', to: 'keycloak', label: 'OIDC', protocol: 'OIDC code flow', contract: 'OpenID Connect', auth: 'Client secret', direction: 'read', gate: 'Sign-in on', state: 'static', ops: 'Sign-in, groups' }),
    s({ id: 'gateway>web', from: 'gateway', to: 'web', label: 'HTTPS', protocol: 'HTTP', contract: 'Hub API (OpenAPI 3)', auth: 'Session; admin group for writes', direction: 'read/write', gate: 'Signed in', state: 'live', ops: `${f.apiOps} ops (${f.apiAdminOps} admin)` }),
    s({ id: 'gateway>mcp', from: 'gateway', to: 'mcp', label: 'MCP', protocol: 'MCP (streamable HTTP)', contract: 'Tool schemas', auth: 'Bearer token', direction: 'read/write', gate: 'Token', state: 'live', ops: `${reads} read · ${f.mcpAdminTools} write` }),
    s({ id: 'web>le', from: 'web', to: 'le', label: 'REST · admin', protocol: 'HTTP JSON', contract: 'loop-engine /api/v1', auth: 'API token', direction: 'read/write', gate: 'Loop control on, admin', state: control, ops: 'Start, steer, answer, resume' }),
    s({ id: 'mcp>le', from: 'mcp', to: 'le', label: 'REST · token', protocol: 'HTTP JSON', contract: 'loop-engine /api/v1', auth: 'API token', direction: 'write', gate: 'Loop control on, admin', state: control, ops: `${f.mcpAdminTools} write tools` }),
    s({ id: 'web>factsdb', from: 'web', to: 'factsdb', label: 'SQL · read', protocol: 'PostgreSQL', contract: 'Fact graph and schema loop', auth: 'Read-only role', direction: 'read', gate: 'Always', state: f.facts === null ? 'unread' : 'live', ops: n(f.facts, 'facts') }),
    s({ id: 'mcp>factsdb', from: 'mcp', to: 'factsdb', label: 'SQL · read', protocol: 'PostgreSQL', contract: 'Fact graph and schema loop', auth: 'Read-only role', direction: 'read', gate: 'Always', state: 'static', ops: 'graph_query, facts_neighbors, loop_runs' }),
    s({ id: 'web>notebook', from: 'web', to: 'notebook', label: 'Files · read', protocol: 'File system', contract: 'Markdown, work graph JSON', auth: 'Read-only mount', direction: 'read', gate: 'Notebook connected', state: f.notes === null ? 'unread' : 'live', ops: n(f.notes, 'notes') }),
    s({ id: 'le>factsdb', from: 'le', to: 'factsdb', label: 'SQL · runs', protocol: 'PostgreSQL', contract: 'Schema loop migrations', auth: 'Owner role', direction: 'read/write', gate: 'Always', state: 'static', ops: 'Runs, steps, tasks, events' }),
    s({ id: 'le>openbao', from: 'le', to: 'openbao', label: 'Vault · write', protocol: 'Vault HTTP API', contract: 'KV v2', auth: 'AppRole', direction: 'write', gate: 'Admin', state: 'static', ops: 'Write-only keys' }),
    s({ id: 'le>boxes', from: 'le', to: 'boxes', label: 'acpx · claim', protocol: 'HTTP + acpx', contract: 'Harness queue', auth: 'Worker token', direction: 'read/write', gate: 'Loop control on', state: control, ops: n(f.boxes, f.boxes === 1 ? 'box' : 'boxes') }),
    s({ id: 'mcp>github', from: 'mcp', to: 'github', label: 'REST · read', protocol: 'HTTPS', contract: 'GitHub REST', auth: 'Read token', direction: 'read', gate: 'Token set', state: 'static', ops: 'github_read' }),
    s({ id: 'le>vps', from: 'le', to: 'vps', label: 'Gated egress', protocol: 'HTTPS', contract: 'OmniRoute, Paperclip', auth: 'Per-lane token', direction: 'read/write', gate: 'vps-egress lane open', state: 'off', ops: 'Off by default', dashed: true }),
  ]
  return { nodes, seams }
}

export interface Rect { x: number; y: number; w: number; h: number }
export const overlaps = (a: Rect, b: Rect, pad = 0) => a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad
const r1 = (v: number) => Math.round(v * 10) / 10

/** An orthogonal path through `pts` with each corner rounded. */
function rounded(pts: [number, number][], radius = 10): string {
  let d = `M${r1(pts[0][0])},${r1(pts[0][1])}`
  for (let i = 1; i < pts.length - 1; i++) {
    const [px, py] = pts[i - 1], [x, y] = pts[i], [nx, ny] = pts[i + 1]
    const a = Math.min(radius, Math.hypot(x - px, y - py) / 2), b = Math.min(radius, Math.hypot(nx - x, ny - y) / 2)
    const ux = Math.sign(x - px), uy = Math.sign(y - py), vx = Math.sign(nx - x), vy = Math.sign(ny - y)
    d += ` L${r1(x - ux * a)},${r1(y - uy * a)} Q${r1(x)},${r1(y)} ${r1(x + vx * b)},${r1(y + vy * b)}`
  }
  const last = pts[pts.length - 1]
  return `${d} L${r1(last[0])},${r1(last[1])}`
}

/** The whole map: the parts on their lanes and rows, and each seam's route and label. */
export function controlPlaneModel(f: CpFacts): CpModel {
  const { nodes: seeds, seams } = controlPlaneParts(f)
  const laneX = (i: number) => PAD + i * (CP_NODE_W + GAP)
  const rowY = (r: number) => PAD + HEAD + r * (CP_NODE_H + ROW_GAP)
  const laneIdx = new Map(CP_LANES.map((l, i) => [l.id, i]))
  const nodes: CpNode[] = seeds.map((s) => ({ ...s, x: laneX(laneIdx.get(s.lane)!), y: rowY(s.row), w: CP_NODE_W, h: CP_NODE_H }))
  const byId = new Map(nodes.map((x) => [x.id, x]))
  const rows = Math.max(...nodes.map((x) => x.row)) + 1
  // How many edges already use each gutter's vertical tracks and each row's channel, so parallel routes never coincide.
  const tracks = new Map<string, number>()
  const take = (key: string) => { const k = tracks.get(key) ?? 0; tracks.set(key, k + 1); return k }
  const edges: CpEdge[] = seams.map((s) => {
    const a = byId.get(s.from)!, b = byId.get(s.to)!
    const la = laneIdx.get(a.lane)!, lb = laneIdx.get(b.lane)!
    const lw = pillWidth(s.label)
    if (la === lb) {
      const x = a.x + a.w / 2
      const path = rounded([[x, a.y + a.h], [x, b.y]])
      return { ...s, path, lx: x, ly: (a.y + a.h + b.y) / 2, lw, lh: PILL_H, route: 'vertical' as const }
    }
    const y1 = a.y + a.h / 2, y2 = b.y + b.h / 2
    const outs = seams.filter((x) => x.from === a.id).length, ins = seams.filter((x) => x.to === b.id).length
    const oi = seams.filter((x) => x.from === a.id).findIndex((x) => x.id === s.id), ii = seams.filter((x) => x.to === b.id).findIndex((x) => x.id === s.id)
    // Spread several edges leaving (or entering) one card over its side, so their ends do not share a point.
    const ya = y1 + (outs > 1 ? (oi - (outs - 1) / 2) * 16 : 0), yb = y2 + (ins > 1 ? (ii - (ins - 1) / 2) * 14 : 0)
    const x1 = a.x + a.w, x2 = b.x
    if (lb === la + 1) {
      const dx = (x2 - x1) / 2
      const path = `M${r1(x1)},${r1(ya)} C${r1(x1 + dx)},${r1(ya)} ${r1(x2 - dx)},${r1(yb)} ${r1(x2)},${r1(yb)}`
      return { ...s, path, lx: r1((x1 + x2) / 2), ly: r1((ya + yb) / 2), lw, lh: PILL_H, route: 'gutter' as const }
    }
    // Skips a lane or more: out along the source's gutter, down into the channel under the source's row, across under
    // every card, and up the target's gutter. Each route takes its own track in each gutter and in the channel.
    const ga = x1 + GAP / 2 - 18 + take(`g:${la}`) * 12
    const gb = x2 - GAP / 2 + 18 - take(`g:${lb - 1}:in`) * 12
    const row = Math.max(a.row, b.row)
    const cy = rowY(row) + CP_NODE_H + 18 + take(`c:${row}`) * 14
    const path = rounded([[x1, ya], [ga, ya], [ga, cy], [gb, cy], [gb, yb], [x2, yb]])
    return { ...s, path, lx: r1((ga + gb) / 2), ly: r1(cy), lw, lh: PILL_H, route: 'channel' as const }
  })
  // Each pill is pushed along its own segment (across a channel, down a gutter) until it hits no card and no pill before it.
  const cards: Rect[] = nodes.map((x) => ({ x: x.x, y: x.y, w: x.w, h: x.h }))
  const placed: Rect[] = []
  const rect = (e: CpEdge): Rect => ({ x: e.lx - e.lw / 2, y: e.ly - e.lh / 2, w: e.lw, h: e.lh })
  for (const e of edges) {
    const step: [number, number] = e.route === 'channel' ? [16, 0] : [0, 11]
    const start = { x: e.lx, y: e.ly }
    for (let k = 0; k < 80; k++) {
      const off = k === 0 ? 0 : Math.ceil(k / 2) * (k % 2 ? 1 : -1)
      e.lx = r1(start.x + step[0] * off); e.ly = r1(start.y + step[1] * off)
      const r = rect(e)
      if (!cards.some((c) => overlaps(r, c, 3)) && !placed.some((p) => overlaps(r, p, 2))) break
    }
    placed.push(rect(e))
  }
  const width = PAD * 2 + CP_LANES.length * CP_NODE_W + (CP_LANES.length - 1) * GAP
  const bottom = Math.max(rowY(rows - 1) + CP_NODE_H, ...edges.map((e) => e.ly + e.lh / 2), ...edges.filter((e) => e.route === 'channel').map((e) => e.ly))
  return {
    width, height: Math.ceil(bottom + PAD + 8),
    lanes: CP_LANES.map((l, i) => ({ ...l, x: laneX(i) - GAP / 2 + 8, w: CP_NODE_W + GAP - 16 })),
    nodes, edges, seams,
  }
}

/** The seams a picked part touches, or the one picked seam. */
export function litSeams(m: Pick<CpModel, 'seams'>, pick: { node?: string | null; seam?: string | null }): Set<string> {
  if (pick.seam) return new Set([pick.seam])
  if (pick.node) return new Set(m.seams.filter((s) => s.from === pick.node || s.to === pick.node).map((s) => s.id))
  return new Set()
}
