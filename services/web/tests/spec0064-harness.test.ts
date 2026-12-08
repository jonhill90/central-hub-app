// Spec 0064 (XR-MI6, XR-M42): /harness' C4 architecture diagram and its loop/agent/tool force topology. c4Model's three
// levels name the real containers with the counts their owners hold, and place every box inside the stage with none
// overlapping; the topology is built from the 19 bundled graphs, settles deterministically and finitely; both
// components and the page's section server-render their test ids; and the new files hold no hex colour or randomness.
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { HUB_MCP_ADMIN_TOOL_COUNT, HUB_MCP_TOOL_COUNT } from '@/lib/workbench-catalog'
import { C4_LEVELS, C4ArchitectureDiagram, c4Model, c4Routes, exitPoint, type C4Facts, type C4Node } from '@/components/harness/C4ArchitectureDiagram'
import { LoopTopologyGraph } from '@/components/harness/LoopTopologyGraph'
import { TOPO_H, TOPO_W, neighbours, topologyLayout, topologyModel } from '@/lib/loop-topology'
import Harness from '@/app/harness/page'

const FACTS: C4Facts = { mcpTools: HUB_MCP_TOOL_COUNT, mcpAdminTools: HUB_MCP_ADMIN_TOOL_COUNT, loopGraphs: BUNDLED_GRAPHS.length }
const G = [...BUNDLED_GRAPHS]
const overlap = (a: C4Node, b: C4Node) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

describe('C4 architecture diagram (XR-MI6)', () => {
  it('quotes the owners\' counts: hub-mcp 37 tools (23 read-only, 14 admin-gated), 19 bundled loop graphs', () => {
    expect(FACTS).toEqual({ mcpTools: 37, mcpAdminTools: 14, loopGraphs: 19 })  // spec 0080: was 35 and 13 (29 and 11 before spec 0078)
  })
  it('names the real parts at each level', () => {
    const text = (l: (typeof C4_LEVELS)[number]) => { const m = c4Model(l, FACTS); return JSON.stringify([m.nodes, m.boundaries]) }
    for (const l of C4_LEVELS) {
      const s = text(l)
      for (const name of ['Person', 'Agent', 'Keycloak', 'OpenBao', 'VPS lane', 'GitHub', 'OIDC']) expect(s, `${l} ${name}`).toContain(name)
      for (const name of ['hub-mcp', '37 tools', 'loop-engine', l === 'components' ? '19 loop graphs' : '19 bundled loop graphs', 'facts-db', 'PostgreSQL 16']) expect(s, `${l} ${name}`).toContain(name)
    }
    const ctr = c4Model('containers', FACTS)
    const node = (id: string) => ctr.nodes.find((n) => n.id === id)!
    expect(node('web').label).toBe('central-hub-app')
    expect(node('web').tech).toContain('Next.js')
    expect(node('mcp').tech).toBe('37 tools, 14 admin-gated')
    expect(node('mcp').desc).toContain('23 read-only')
    expect(node('le').tech).toBe('19 bundled loop graphs')
    expect(node('db').tech).toBe('PostgreSQL 16')
    expect(node('vps').kind).toBe('gated')
    expect(ctr.edges.find((e) => e.to === 'vps')!.dashed).toBe(true)
    const comp = c4Model('components', FACTS)
    expect(comp.boundaries.map((b) => b.label)).toEqual(['central-hub-app', 'hub-mcp · 37 tools', 'loop-engine', 'facts-db · PostgreSQL 16'])
    expect(comp.nodes.map((n) => n.label)).toEqual(expect.arrayContaining(['23 read tools', '14 write tools', '19 loop graphs', 'schema loop']))
    expect(c4Model('context', FACTS).nodes.find((n) => n.id === 'hub')!.desc).toMatch(/hub-mcp \(37 tools: 23 read-only, 14 admin-gated\)/)
  })
  it('follows its facts rather than fixed numbers', () => {
    const m = c4Model('containers', { mcpTools: 31, mcpAdminTools: 13, loopGraphs: 20 })
    expect(m.nodes.find((n) => n.id === 'mcp')!.tech).toBe('31 tools, 13 admin-gated')
    expect(m.nodes.find((n) => n.id === 'le')!.tech).toBe('20 bundled loop graphs')
  })
  it('places every box inside the stage and its boundary, none overlapping; every edge joins two boxes', () => {
    for (const l of C4_LEVELS) {
      const m = c4Model(l, FACTS)
      expect(new Set(m.nodes.map((n) => n.id)).size).toBe(m.nodes.length)
      for (const n of m.nodes) {
        expect(n.x >= 0 && n.y >= 0 && n.x + n.w <= m.width && n.y + n.h <= m.height, `${l} ${n.id} inside`).toBe(true)
        if (n.boundary) {
          const b = m.boundaries.find((x) => x.id === n.boundary)!
          expect(n.x >= b.x && n.y >= b.y + 20 && n.x + n.w <= b.x + b.w && n.y + n.h <= b.y + b.h, `${l} ${n.id} in ${b.id}`).toBe(true)
        }
      }
      for (const b of m.boundaries) expect(b.x >= 0 && b.y >= 0 && b.x + b.w <= m.width && b.y + b.h <= m.height).toBe(true)
      for (let i = 0; i < m.nodes.length; i++) for (let j = i + 1; j < m.nodes.length; j++) expect(overlap(m.nodes[i], m.nodes[j]), `${l} ${m.nodes[i].id} ${m.nodes[j].id}`).toBe(false)
      for (const e of m.edges) {
        expect(m.nodes.some((n) => n.id === e.from) && m.nodes.some((n) => n.id === e.to), `${l} ${e.id}`).toBe(true)
        expect(e.label.length).toBeGreaterThan(0)
      }
      expect(c4Model(l, FACTS)).toEqual(m)
    }
  })
  it('routes each relationship clear of the other boxes, its label covering no box and no other label', () => {
    const inside = (x: number, y: number, n: C4Node) => x > n.x + 1 && x < n.x + n.w - 1 && y > n.y + 1 && y < n.y + n.h - 1
    const cover = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    for (const l of C4_LEVELS) {
      const m = c4Model(l, FACTS), routes = c4Routes(m)
      expect(routes).toHaveLength(m.edges.length)
      for (const r of routes) {
        for (const n of m.nodes) {
          if (n.id === r.edge.from || n.id === r.edge.to) continue
          for (let k = 0; k <= 50; k++) expect(inside(r.x1 + ((r.x2 - r.x1) * k) / 50, r.y1 + ((r.y2 - r.y1) * k) / 50, n), `${l} ${r.edge.id} crosses ${n.id}`).toBe(false)
          expect(cover(r.pill, n), `${l} ${r.edge.id} label on ${n.id}`).toBe(false)
        }
        for (const o of routes) if (o !== r) expect(cover(r.pill, o.pill), `${l} ${r.edge.id} label on ${o.edge.id}`).toBe(false)
        expect(r.pill.x >= 0 && r.pill.x + r.pill.w <= m.width).toBe(true)
      }
    }
  })
  it('starts and ends a relationship on the boxes\' edges', () => {
    const n: C4Node = { id: 'a', label: 'a', tech: '', desc: '', kind: 'container', x: 0, y: 0, w: 100, h: 50 }
    expect(exitPoint(n, 250, 25)).toEqual({ x: 100, y: 25 })
    expect(exitPoint(n, 50, -100)).toEqual({ x: 50, y: 0 })
  })
  it('server-renders the containers level with level buttons, boxes and labelled relationships', () => {
    const h = renderToStaticMarkup(createElement(C4ArchitectureDiagram, { facts: FACTS }))
    expect(h).toContain('data-testid="harness-c4"')
    expect(h).toContain('data-level="containers"')
    expect(h.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(h.match(/aria-pressed="false"/g)).toHaveLength(2)
    for (const id of ['web', 'mcp', 'le', 'db', 'keycloak', 'openbao', 'vps']) expect(h).toContain(`data-c4-node="${id}"`)
    expect(h).toContain('read-only role')
    const ctx = renderToStaticMarkup(createElement(C4ArchitectureDiagram, { facts: FACTS, initial: 'context' }))
    expect(ctx).toContain('data-c4-node="hub"')
  })
})

describe('loop, agent and tool topology (XR-M42)', () => {
  const t = topologyLayout(G)
  it('has every bundled loop, the agents its nodes run as and the tools its nodes name', () => {
    expect(t.loops).toBe(19)
    expect(t.nodes.filter((n) => n.kind === 'loop').map((n) => n.label).sort()).toEqual(G.map((g) => g.name.replace(/\.json$/, '')).sort())
    const agents = new Set(G.flatMap((g) => g.nodes.flatMap((n) => (n.agent ? [n.agent] : []))))
    expect(t.agents).toBe(agents.size)
    expect(t.agents).toBeGreaterThan(0)
    expect(t.nodes.filter((n) => n.kind === 'agent').map((n) => n.label).sort()).toEqual([...agents].sort())
    const tools = new Set(G.flatMap((g) => g.nodes.flatMap((n) => (['check', 'criteria', 'engine', 'action'] as const).flatMap((k) => (n[k] ? [`${k}:${n[k]}`] : [])))))
    expect(t.tools).toBe(tools.size)
    expect(t.tools).toBeGreaterThan(0)
    expect(t.nodes.filter((n) => n.kind === 'tool').every((n) => tools.has(n.id))).toBe(true)
    expect(t.edges.some((e) => e.kind === 'loop-agent') && t.edges.some((e) => e.kind === 'loop-tool') && t.edges.some((e) => e.kind === 'agent-tool')).toBe(true)
    const ids = new Set(t.nodes.map((n) => n.id))
    for (const e of t.edges) expect(ids.has(e.source) && ids.has(e.target)).toBe(true)
  })
  it('settles inside the stage with finite positions, no two nodes on top of each other', () => {
    for (const n of t.nodes) {
      expect(Number.isFinite(n.x) && Number.isFinite(n.y), n.id).toBe(true)
      expect(n.x - n.r >= 0 && n.x + n.r <= TOPO_W && n.y - n.r >= 0 && n.y + n.r <= TOPO_H, n.id).toBe(true)
    }
    for (let i = 0; i < t.nodes.length; i++) for (let j = i + 1; j < t.nodes.length; j++) {
      const a = t.nodes[i], b = t.nodes[j]
      expect(Math.hypot(a.x - b.x, a.y - b.y), `${a.id} ${b.id}`).toBeGreaterThan(Math.max(a.r, b.r))
    }
  })
  it('is deterministic: the same picture twice, and from the model alone', () => {
    expect(topologyLayout(G)).toEqual(t)
    expect(topologyModel(G).edges).toEqual(t.edges)
    expect(topologyLayout([])).toEqual({ nodes: [], edges: [], loops: 0, agents: 0, tools: 0 })
  })
  it('spotlights a node and its 1-hop neighbours', () => {
    const builder = neighbours(t, 'agent:builder')
    expect(builder.has('agent:builder')).toBe(true)
    expect(builder.has('loop:bugfix-reproduce-loop.json')).toBe(true)
    expect(builder.has('loop:contradiction-resolve.json')).toBe(G.find((g) => g.name === 'contradiction-resolve.json')!.nodes.some((n) => n.agent === 'builder'))
  })
  it('server-renders every node, settled, with its counts', () => {
    const h = renderToStaticMarkup(createElement(LoopTopologyGraph, { graphs: G }))
    expect(h).toContain('data-testid="harness-topology"')
    expect(h).toContain(`data-loops="19" data-agents="${t.agents}" data-tools="${t.tools}"`)
    expect(h.match(/data-topo-node="/g)).toHaveLength(t.nodes.length)
    expect(h).not.toMatch(/NaN/)
    const idle = renderToStaticMarkup(createElement(LoopTopologyGraph, { graphs: [] }))
    expect(idle).toContain('data-loops="0"')
  })
})

describe('the page and the files (spec 0064)', () => {
  it('/harness mounts both, under its one h1, with loop control off', async () => {
    delete process.env.LOOP_ENGINE_API_URL
    const h = renderToStaticMarkup(await Harness())
    expect(h.match(/<h1/g)).toHaveLength(1)
    expect(h).toContain('data-testid="harness-c4"')
    expect(h).toMatch(/data-testid="harness-topology" data-loops="19" data-agents="\d+" data-tools="\d+"/)
    expect(h).toContain('data-testid="harness-loop-lab"')
  })
  it('the new files hold no hex colour, no random number and no timer', () => {
    for (const f of ['src/components/harness/C4ArchitectureDiagram.tsx', 'src/components/harness/LoopTopologyGraph.tsx', 'src/lib/loop-topology.ts']) {
      const s = readFileSync(f, 'utf8')
      expect(s, f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      // Spec 0068: the topology's hopping tag steps on one interval (HOP_MS), cleared when it unmounts, motion is
      // reduced or a node is pointed at; nothing else times or draws at random.
      const timers = f.endsWith('LoopTopologyGraph.tsx') ? s.replace('const id = setInterval(() => setHop((h) => (h + 1) % hops.length), HOP_MS)', '') : s
      expect(timers, f).not.toMatch(/Math\.random|setInterval|setTimeout|Date\.now\(\)/)
    }
    const css = readFileSync('src/styles/app.css', 'utf8')
    const block = css.slice(css.indexOf('/* spec 0064: /harness\' C4'), css.indexOf('/* end spec 0064: harness C4 and topology */'))
    expect(block.length).toBeGreaterThan(100)
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgb\(|var\(--accent\)/)
  })
})
