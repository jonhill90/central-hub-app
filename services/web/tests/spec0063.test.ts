import { describe, expect, it } from 'vitest'
import { accessSync, constants, readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { EntityMeta, Fact } from '@/lib/hub'
import { NODE_CAP, TOP_HUBS, buildLivingGraph, topHubs, type LivingGraph } from '@/lib/living-graph'
import { bodyRadius, groupsOf, layoutFacts3D, linkPairs, placeLabels3D, spriteSize } from '@/lib/facts-graph-3d'
import {
  FOV, Graph3DRenderer, Layout3D, buildOctree, cssRgb, curvePoint, eyeOf, fitDistance, gridFloor, luminance, pickRay, pixelScale, project, readTheme,
  rng, screenRay, seedOf, starfield, viewProjection, THEME_TOKENS, type Camera, type Frame, type ThemeToken,
} from '@/lib/webgl-graph-3d'
import { HomeHero } from '@/components/HomeHero'
import { CORE_MAX, SHELL_DOTS, SHELLS, corePoints, shellDots, shellPoint } from '@/components/HomeBrain3D'
import { LivingKnowledgeGraph } from '@/components/LivingKnowledgeGraph'
import { dumpToFacts, parseFactsDump } from './facts-sql'

// Spec 0063: the real WebGL 1 3D graph on /facts and the 3D orbital brain on the Command Center. The engine's math, its
// seeded Barnes-Hut layout, ray picking, label placement on the desktop and phone stages, the WebGL fallback, and the
// theme's colours read from the tokens only.

/** The stages the 3D canvas gets on /facts: 1440 by 900 and 390 by 844 (spec 0063's acceptance numbers). */
const STAGES = [['desktop', 1142, 556], ['mobile', 356, 438]] as const

const T = '2026-11-18T00:00:00Z'
const EV = { evidence_id: 'evidence:x', source_kind: 'notebook_note', source_ref: 'x.md', content_sha256: null, observed_at: T, notes: null }
/** A made-up graph shaped like the notebook's export: 224 entities of six kinds and 317 relationships, one project the
 *  hub of 30 research batches (the shape that drew a flat dandelion in 2D), long labels like the real ones. */
function synthetic(): { facts: Fact[]; meta: Record<string, EntityMeta> } {
  const meta: Record<string, EntityMeta> = {}
  const AREAS = ['Platform engineering', 'Graph engineering', 'Loop engineering', 'Agent coordination', 'Knowledge architecture lab', 'Kubernetes platform', 'Observability', 'Identity and access', 'Dashboards and views', 'Backup and restore', 'Networking', 'Documentation research']
  AREAS.forEach((l, i) => { meta[`area:a${i}`] = { kind: 'area', label: l } })
  for (let i = 12; i < 42; i++) meta[`area:a${i}`] = { kind: 'area', label: `Area number ${i} of the made-up lab` }
  for (let i = 0; i < 38; i++) meta[`project:p${i}`] = { kind: 'project', label: i === 0 ? 'Made-up debate project' : `Made-up project ${i}` }
  for (let i = 0; i < 63; i++) meta[`research_batch:RB-${i}`] = { kind: 'research_batch', label: `RB-${i} A made-up research batch title` }
  for (let i = 0; i < 41; i++) meta[`handbook_page:h${i}`] = { kind: 'handbook_page', label: `Handbook page ${i}` }
  for (let i = 0; i < 24; i++) meta[`note:n${i}`] = { kind: 'note', label: `Note ${i}` }
  for (let i = 0; i < 16; i++) meta[`repository:o/r${i}`] = { kind: 'repository', label: `o/r${i}` }
  const facts: Fact[] = []
  const f = (s: string, p: string, o: string) => facts.push({ fact_id: `fact:${facts.length}`, subject_id: s, predicate: p, object_value: o, trust_grade: 'sourced', evidence_id: EV.evidence_id, valid_from: T, valid_to: null, recorded_at: T, superseded_at: null, superseded_by: null, evidence: EV })
  for (let i = 0; i < 63; i++) { f(`research_batch:RB-${i}`, 'in_project', `project:p${i < 30 ? 0 : 1 + (i % 7)}`); f(`research_batch:RB-${i}`, 'in_area', `area:a${i % 12}`) }
  for (let i = 0; i < 24; i++) { f(`note:n${i}`, 'in_project', `project:p${1 + (i % 5)}`); f(`note:n${i}`, 'in_area', `area:a${i % 9}`) }
  for (let i = 0; i < 41; i++) { f(`handbook_page:h${i}`, 'in_area', `area:a${(i * 5) % 12}`); if (i % 4 === 0) f(`handbook_page:h${i}`, 'cites_repository', `repository:o/r${i % 16}`) }
  for (let i = 1; i < 38; i++) f(`project:p${i}`, 'in_area', `area:a${12 + (i % 30)}`)
  for (let i = 12; i < 42; i++) f(`area:a${i}`, 'part_of', `area:a${i % 12}`)
  for (let i = 0; i < 16; i++) f(`repository:o/r${i}`, 'used_by', `project:p${i % 4}`)
  for (let i = 0; i < 8; i++) f(`project:p${30 + i}`, 'depends_on', `project:p${1 + i}`)
  for (const e of Object.keys(meta)) f(e, 'description', `What ${e} is about.`)
  return { facts, meta }
}
const SYN = synthetic()
const SYN_GRAPH = buildLivingGraph(SYN.facts, NODE_CAP, { meta: SYN.meta })

/** The fitted camera the stage starts with: the median centre, the distance that holds 86% of the nodes. */
function fitted(L: Layout3D, w: number, h: number, yaw = 0.62): Camera {
  const { c, r } = L.extent(0.86)
  return { yaw, pitch: 0.32, dist: fitDistance(r + 12, w, h, 0.96), tx: c[0], ty: c[1], tz: c[2] }
}
const overlapping = (ls: readonly { x: number; y: number; w: number; h: number }[]) =>
  ls.filter((a, i) => ls.some((b, j) => i !== j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)).length
const finite = (L: Layout3D) => Array.from({ length: L.n }, (_, i) => [L.x[i], L.y[i], L.z[i]]).flat().every(Number.isFinite)

describe('the Barnes-Hut octree (spec 0063)', () => {
  it('holds every body once, each cell\'s mass and centre of mass its bodies\', with coincident points kept apart in one deep leaf', () => {
    const r = rng(7)
    const X = Float64Array.from({ length: 300 }, () => r() * 400 - 200), Y = Float64Array.from({ length: 300 }, () => r() * 400 - 200), Z = Float64Array.from({ length: 300 }, () => r() * 400 - 200)
    X[1] = X[0]; Y[1] = Y[0]; Z[1] = Z[0]
    const root = buildOctree(300, X, Y, Z)
    expect(root.mass).toBe(300)
    expect(root.cx).toBeCloseTo(X.reduce((s, v) => s + v, 0) / 300, 6)
    const seen: number[] = []
    const walk = (c: typeof root): void => { if (c.kids) c.kids.forEach((k) => k && walk(k)); else seen.push(...c.bodies) }
    walk(root)
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 300 }, (_, i) => i))
  })
  it('approximates the brute-force many-body push within a few per cent at theta² = 1, and equals it as theta → 0', () => {
    const n = 200, r = rng(11)
    const make = (theta2: number) => {
      const L = new Layout3D(n, new Int32Array(0), new Int32Array(n), 1, { seed: 'bh', theta2, clusterStrength: 0 })
      for (let i = 0; i < n; i++) { L.x[i] = r() * 500; L.y[i] = r() * 500; L.z[i] = r() * 500 }
      return L
    }
    const exact = make(1e-9), approx = make(1)
    for (let i = 0; i < n; i++) { approx.x[i] = exact.x[i]; approx.y[i] = exact.y[i]; approx.z[i] = exact.z[i] }
    exact.tick(); approx.tick()
    let err = 0, mag = 0
    for (let i = 0; i < n; i++) { err += Math.hypot(exact.vx[i] - approx.vx[i], exact.vy[i] - approx.vy[i], exact.vz[i] - approx.vz[i]); mag += Math.hypot(exact.vx[i], exact.vy[i], exact.vz[i]) }
    expect(err / mag).toBeLessThan(0.08)
  })
})

describe('the 3D force layout on a 224-entity, 317-relationship graph (spec 0063)', () => {
  it('has the real export\'s shape: 224 entities, 317 relationships, no value drawn as a leaf', () => {
    expect(SYN_GRAPH.nodes.filter((n) => n.kind === 'entity')).toHaveLength(224)
    expect(SYN_GRAPH.edges).toHaveLength(317)
    expect(SYN_GRAPH.nodes.filter((n) => n.kind === 'literal')).toHaveLength(0)
    expect(linkPairs(SYN_GRAPH.nodes, SYN_GRAPH.edges)).toHaveLength(634)
  })
  it('converges in 300 ticks with no NaN, and is deterministic: the same ids, the same picture', () => {
    const a = layoutFacts3D(SYN_GRAPH), b = layoutFacts3D(SYN_GRAPH)
    expect(a.run()).toBe(300)
    b.run()
    expect(a.settled).toBe(true)
    expect(finite(a)).toBe(true)
    expect(Array.from(a.x)).toEqual(Array.from(b.x))
    expect(Array.from(a.z)).toEqual(Array.from(b.z))
    // Settled: one more tick moves the nodes almost nowhere.
    const before = Float64Array.from(a.x)
    a.tick()
    expect(Math.max(...Array.from(a.x, (v, i) => Math.abs(v - before[i])))).toBeLessThan(0.5)
  })
  it('draws a hub\'s many members as a volumetric 3D cluster, not a flat ring', () => {
    const L = layoutFacts3D(SYN_GRAPH)
    L.run()
    const hub = SYN_GRAPH.nodes.findIndex((n) => n.id === 'project:p0')
    const members = SYN_GRAPH.edges.filter((e) => e.to === 'project:p0').map((e) => SYN_GRAPH.nodes.findIndex((n) => n.id === e.from))
    expect(members.length).toBeGreaterThanOrEqual(30)
    // The members' spread about the hub along each axis: no axis collapsed (a flat 2D ring would leave one near zero).
    const sd = (a: Float64Array) => Math.sqrt(members.reduce((s, i) => s + (a[i] - a[hub]) ** 2, 0) / members.length)
    const spread = [sd(L.x), sd(L.y), sd(L.z)]
    expect(Math.min(...spread) / Math.max(...spread)).toBeGreaterThan(0.3)
  })
  it('groups each constellation round its root hub, the isolated entities sharing one loose group', () => {
    const { groupOf, count } = groupsOf(SYN_GRAPH.nodes)
    expect(count).toBeGreaterThan(1)
    expect(count).toBeLessThan(SYN_GRAPH.nodes.length / 4)
    expect(groupOf).toHaveLength(SYN_GRAPH.nodes.length)
    const lone = groupsOf([{ id: 'a', parent: null }, { id: 'b', parent: null }, { id: 'c', parent: 'd' }, { id: 'd', parent: null }])
    expect(lone.groupOf[0]).toBe(lone.groupOf[1])
    expect(lone.groupOf[2]).toBe(lone.groupOf[3])
    expect(lone.count).toBe(2)
  })
  it('starts a filtered graph from where its nodes were drawn', () => {
    const L = layoutFacts3D(SYN_GRAPH)
    L.run()
    const prev = new Map(SYN_GRAPH.nodes.map((n, i) => [n.id, [L.x[i], L.y[i], L.z[i]] as [number, number, number]]))
    const fewer: LivingGraph = buildLivingGraph(SYN.facts.filter((f) => !f.subject_id.startsWith('note:')), NODE_CAP, { meta: SYN.meta })
    const M = layoutFacts3D(fewer, prev)
    const i = fewer.nodes.findIndex((n) => n.id === 'project:p0'), j = SYN_GRAPH.nodes.findIndex((n) => n.id === 'project:p0')
    expect([M.x[i], M.y[i], M.z[i]]).toEqual([L.x[j], L.y[j], L.z[j]])
  })
  it('seeds from a string: the same seed, the same numbers', () => {
    const a = rng(seedOf('hub')), b = rng(seedOf('hub'))
    expect([a(), a(), a()]).toEqual([b(), b(), b()])
    expect(seedOf('a')).not.toBe(seedOf('b'))
  })
})

describe('the camera: perspective projection, orbit and ray picking (spec 0063)', () => {
  const cam: Camera = { yaw: 0.6, pitch: 0.3, dist: 500, tx: 10, ty: -5, tz: 3 }
  it('projects the target to the stage centre at the camera\'s distance, and a point behind the camera to nothing', () => {
    const vp = viewProjection(cam, 800, 600)
    const p = project(vp, cam.tx, cam.ty, cam.tz, 800, 600)!
    expect(p.x).toBeCloseTo(400, 3); expect(p.y).toBeCloseTo(300, 3); expect(p.w).toBeCloseTo(500, 2)
    const e = eyeOf(cam), behind = [2 * e[0] - cam.tx, 2 * e[1] - cam.ty, 2 * e[2] - cam.tz]
    expect(project(vp, behind[0], behind[1], behind[2], 800, 600)).toBeNull()
    // A world length L at depth d is L * pixelScale(h) / d stage pixels.
    expect(pixelScale(600)).toBeCloseTo(600 / (2 * Math.tan(FOV / 2)), 6)
  })
  it('orbits on a sphere: the eye keeps its distance at any yaw and pitch', () => {
    for (const yaw of [0, 1, 2.5, -2]) for (const pitch of [-1.2, 0, 0.9]) {
      const e = eyeOf({ ...cam, yaw, pitch })
      expect(Math.hypot(e[0] - cam.tx, e[1] - cam.ty, e[2] - cam.tz)).toBeCloseTo(500, 6)
    }
  })
  it('picks the nearest node the ray through a stage point passes through, and none through empty space', () => {
    const pos = Float64Array.from([10, -5, 3, 10, -5, 3 - 200, 400, 300, 0])
    const radii = Float32Array.from([8, 8, 8])
    const vp = viewProjection(cam, 800, 600)
    const s = project(vp, 10, -5, 3, 800, 600)!
    // Nodes 0 and 1 overlap on screen when the camera looks along z; turn it so and pick the nearer one.
    const along: Camera = { ...cam, yaw: 0, pitch: 0 }
    const sa = project(viewProjection(along, 800, 600), 10, -5, 3, 800, 600)!
    expect(pickRay(screenRay(along, 800, 600, sa.x, sa.y), pos, radii, 600)).toBe(0)
    expect(pickRay(screenRay(cam, 800, 600, s.x + 3, s.y - 2), pos, radii, 600)).toBe(0)
    expect(pickRay(screenRay(cam, 800, 600, 5, 5), pos, radii, 600)).toBe(-1)
    // Every node is picked through its own projected centre.
    for (let i = 0; i < 3; i++) {
      const q = project(vp, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], 800, 600)
      if (q && q.x > 0 && q.x < 800 && q.y > 0 && q.y < 600) expect(pickRay(screenRay(cam, 800, 600, q.x, q.y), pos, radii, 600, 4, (k) => k !== i)).toBe(i)
    }
  })
  it('fits a sphere in the narrower field of view: a tall phone stage sits further back than a wide desktop one', () => {
    expect(fitDistance(300, 356, 438)).toBeGreaterThan(fitDistance(300, 1142, 556))
    expect(fitDistance(300, 1142, 556)).toBeCloseTo((300 / Math.sin(FOV / 2)) * 1.08, 6)
  })
  it('bows an edge toward the centre and keeps its ends', () => {
    expect(curvePoint([0, 0, 0], [10, 0, 0], [5, 10, 0], 0.5, 0)).toEqual([0, 0, 0])
    expect(curvePoint([0, 0, 0], [10, 0, 0], [5, 10, 0], 0.5, 1)).toEqual([10, 0, 0])
    expect(curvePoint([0, 0, 0], [10, 0, 0], [5, 10, 0], 0.5, 0.5)[1]).toBeCloseTo(2.5, 6)
  })
})

describe('labels in 3D: the top 12 hubs always, none overlapping (spec 0063)', () => {
  const L = layoutFacts3D(SYN_GRAPH)
  L.run()
  for (const [name, w, h] of STAGES) for (const yaw of [0.62, 1.9, 3.6, 5.2]) {
    it(`labels all ${TOP_HUBS} top hubs on the ${name} stage (${w} by ${h}) at yaw ${yaw}, with no two labels overlapping, all on the stage`, () => {
      const { labels, depth } = placeLabels3D(SYN_GRAPH.nodes, L, fitted(L, w, h, yaw), w, h)
      const drawn = new Set(labels.map((l) => l.id))
      expect(topHubs(SYN_GRAPH.nodes).filter((n) => !drawn.has(n.id)).map((n) => n.label)).toEqual([])
      expect(overlapping(labels)).toBe(0)
      expect(labels.every((l) => l.x >= 0 && l.y >= 0 && l.x + l.w <= w && l.y + l.h <= h)).toBe(true)
      expect([...depth.values()].every((d) => d >= 0 && d <= 1)).toBe(true)
      expect(labels.some((l) => l.text === 'Platform engineering')).toBe(true)
      expect(labels.some((l) => l.text === 'Graph engineering')).toBe(true)
    })
  }
  it('labels the spotlit node and its neighbours first, and hides the dimmed ones', () => {
    const [w, h] = [1142, 556]
    const focus = 'area:a5'
    const near = new Set([focus, ...SYN_GRAPH.edges.filter((e) => e.from === focus || e.to === focus).map((e) => (e.from === focus ? e.to : e.from))])
    const { labels } = placeLabels3D(SYN_GRAPH.nodes, L, fitted(L, w, h), w, h, { near, hidden: (id) => !near.has(id) })
    expect(labels.some((l) => l.id === focus)).toBe(true)
    // A dimmed node is not labelled, not even a top hub: only the spotlight is.
    expect(labels.every((l) => near.has(l.id))).toBe(true)
    expect(overlapping(labels)).toBe(0)
  })
  it('sizes a node\'s sprite by its degree, and its lit body inside it', () => {
    expect(spriteSize(0)).toBeLessThan(spriteSize(9))
    expect(spriteSize(4, true)).toBeLessThan(spriteSize(4))
    expect(bodyRadius(100)).toBeCloseTo(21, 6)
  })
})

/** A WebGL 1 context that does nothing but count draws and answer what the renderer asks. */
function fakeGl(): { gl: WebGLRenderingContext; draws: [number, number, number][] } {
  const draws: [number, number, number][] = []
  const consts = new Map<string, number>()
  const gl = new Proxy({}, {
    get(_, k: string) {
      if (/^[A-Z][A-Z0-9_]*$/.test(k)) { if (!consts.has(k)) consts.set(k, consts.size + 1); return consts.get(k) }
      switch (k) {
        case 'getParameter': return () => new Float32Array([1, 1023])
        case 'getShaderParameter': return () => true
        case 'getProgramParameter': return (_p: unknown, q: number) => (q === consts.get('ACTIVE_ATTRIBUTES') || q === consts.get('ACTIVE_UNIFORMS') ? 0 : true)
        case 'isContextLost': return () => false
        case 'getExtension': return () => null
        case 'drawArrays': return (mode: number, first: number, count: number) => draws.push([mode, first, count])
        case 'readPixels': return (_x: number, _y: number, _w: number, _h: number, _f: number, _t: number, px: Uint8Array) => { for (let i = 0; i < px.length / 4; i += 10) px[i * 4] = 200 }
        default: return () => ({})
      }
    },
  }) as unknown as WebGLRenderingContext
  return { gl, draws }
}
const canvasWith = (getContext: () => unknown) => ({ width: 0, height: 0, getContext }) as unknown as HTMLCanvasElement

describe('the WebGL renderer and its 2D fallback (spec 0063)', () => {
  it('gives no renderer when getContext(\'webgl\') returns null or throws, so the stage falls back to the 2D canvas', () => {
    expect(Graph3DRenderer.create(canvasWith(() => null))).toBeNull()
    expect(Graph3DRenderer.create(canvasWith(() => { throw new Error('blocked') }))).toBeNull()
    // The stage calls onFallback when it gets none, and the graph view then draws 2D Flat.
    const stage = readFileSync('src/components/Graph3DStage.tsx', 'utf8'), view = readFileSync('src/components/LivingKnowledgeGraph.tsx', 'utf8')
    expect(stage).toMatch(/const r = Graph3DRenderer\.create\(c\)\s+if \(!r\) \{ onFallback\(\); return \}/)
    expect(stage).toContain("addEventListener('webglcontextlost', lost)")
    expect(view).toContain('const show3d = mode === \'3d\' && !noGl')
    expect(view).toContain('onFallback={() => setNoGl(true)}')
    expect(stage).toContain('data-renderer="webgl-3d"')
    expect(view).toContain('data-renderer="canvas-2d"')
  })
  it('draws a frame: the background, then the lines and the points it was given, and reads how much the graph lit', () => {
    const { gl, draws } = fakeGl()
    const r = Graph3DRenderer.create(canvasWith(() => gl))!
    expect(r).not.toBeNull()
    const stars = starfield(50, 1000, 2000, [[1, 0, 0]])
    const floor = gridFloor(0, 0, -100, 20, 4, [0.5, 0.5, 0.5], 0.5)
    const f: Frame = { camera: { yaw: 0, pitch: 0.3, dist: 400, tx: 0, ty: 0, tz: 0 }, width: 300, height: 200, dpr: 1, light: false, fog: [100, 700],
      bg: { inner: [0.1, 0.1, 0.1], outer: [0, 0, 0], tint: [0, 0, 0] }, lines: [floor], points: [stars, { ...stars, count: 10, sort: true }] }
    r.render(f)
    expect(draws.map((d) => d[2])).toEqual([3, floor.count, 50, 10])
    expect(floor.count).toBe(2 * 5 * 4 * 2)
    expect(r.litRatio(f)).toBeGreaterThan(0)
  })
  it('the server and a page with no script draw the 2D pictures: /facts\' SVG and the hero\'s, with 3D WebGL the default view', () => {
    const facts = SYN.facts.slice(0, 40)
    const h = renderToStaticMarkup(createElement(LivingKnowledgeGraph, { facts, query: {}, entityMeta: SYN.meta }))
    expect(h).toContain('class="graph-svg facts-svg"')
    expect(h).toMatch(/role="group" aria-label="Graph view" data-graph-mode="3d"/)
    expect(h).toMatch(/class="btn sm lkg-mode-3d" aria-pressed="true"[^>]*>.*?3D WebGL/)
    for (const t of ['Fibonacci Brain', '2D Flat', 'Compiled Wiki']) expect(h).toContain(t)
    const hero = renderToStaticMarkup(createElement(HomeHero, { compact: true, facts: { label: 'facts', value: 858, href: '/facts', brush: 'facts', detail: '' },
      rings: [{ label: 'loop graphs', value: 19, href: '/harness', brush: 'graphs', detail: '' }, { label: 'hub-mcp tools', value: 29, href: '/connect', brush: 'tools', detail: '' }, { label: 'entities', value: null, href: '/facts', brush: 'facts', detail: '' }] }))
    expect(hero).toContain('<div class="hh-stage" data-renderer="svg">')
    expect(hero).toContain('class="hh-svg"')
    expect(hero).toMatch(/<canvas class="hh-gl" role="img" aria-label="facts 858, loop graphs 19, hub-mcp tools 29, entities Unavailable\. Drag to turn the orbital brain\." aria-hidden="true">/)
    const css = readFileSync('src/styles/app.css', 'utf8')
    expect(css).toContain('.hh-stage[data-renderer="webgl-3d"] .hh-svg { visibility: hidden; }')
  })
})

describe('the orbital brain on the Command Center (spec 0063)', () => {
  it('puts one dot per count on its shell (at most 64), none for a count it could not read, and a lattice for the facts', () => {
    expect([shellDots(19), shellDots(29), shellDots(224), shellDots(null), shellDots(0)]).toEqual([19, 29, SHELL_DOTS, 0, 0])
    expect([corePoints(900), corePoints(1858), corePoints(null)]).toEqual([90, CORE_MAX, 48])
  })
  it('lays each shell on its own tilted circle round the core', () => {
    SHELLS.forEach((s, i) => {
      for (const a of [0, 1, 2, 4]) expect(Math.hypot(...shellPoint(i, a))).toBeCloseTo(s.r, 6)
      const ys = [0, 1, 2, 3, 4, 5].map((a) => shellPoint(i, a)[1])
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(10)
    })
  })
})

describe('colours come from the theme\'s tokens only (spec 0063)', () => {
  const tokens = readFileSync('src/styles/tokens.css', 'utf8')
  const blocks = [tokens.split('@media')[0], tokens.split('@media')[1], tokens.slice(tokens.lastIndexOf(':root[data-theme="light"]'))]
  it('defines the 3D glow tokens in the dark, the light and the forced-light theme', () => {
    for (const b of blocks) for (const t of ['--gl-violet', '--gl-cyan', '--gl-space']) expect(b, t).toMatch(new RegExp(`${t}: #[0-9a-f]{6};`))
  })
  it('turns a computed colour into WebGL floats', () => {
    expect(cssRgb('rgb(57, 135, 229)')).toEqual([57 / 255, 135 / 255, 229 / 255])
    expect(cssRgb('rgb(255 0 0 / 0.5)')).toEqual([1, 0, 0])
    expect(cssRgb('rgba(0, 255, 0, 0.2)')).toEqual([0, 1, 0])
    expect(cssRgb(`${'#'}3987e5`)).toEqual([57 / 255, 135 / 255, 229 / 255])
    expect(cssRgb('nonsense', [0.1, 0.2, 0.3])).toEqual([0.1, 0.2, 0.3])
  })
  it('reads the dark theme as dark and the light theme as light, from tokens.css\'s own values', () => {
    const val = (b: string, t: string) => b.match(new RegExp(`${t}:\\s*([^;]+);`))?.[1].trim() ?? ''
    const [dark, light] = blocks
    const read = (b: string) => readTheme(null, (t: ThemeToken) => val(b, t))
    expect(read(dark).dark).toBe(true)
    expect(read(light).dark).toBe(false)
    for (const t of THEME_TOKENS) expect(val(dark, t), t).not.toBe('')
    expect(luminance(read(dark).c['--gl-space'])).toBeLessThan(luminance(read(dark).c['--surface']))
  })
  it('names no hex colour in the 3D engine or its components (slate.test.ts checks all of src too)', () => {
    for (const f of ['src/lib/webgl-graph-3d.ts', 'src/lib/facts-graph-3d.ts', 'src/components/Graph3DStage.tsx', 'src/components/HomeBrain3D.tsx']) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
  it('uses no package beyond the ones already locked: WebGL 1 and Canvas 2D only', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(Object.keys(pkg.dependencies).sort()).toEqual(['@xterm/addon-fit', '@xterm/xterm', 'lucide-react', 'marked', 'next', 'pg', 'react', 'react-dom', 'yaml'])
    for (const f of ['src/lib/webgl-graph-3d.ts', 'src/lib/facts-graph-3d.ts', 'src/components/Graph3DStage.tsx', 'src/components/HomeBrain3D.tsx']) {
      const imports = [...readFileSync(f, 'utf8').matchAll(/from '([^']+)'/g)].map((m) => m[1])
      expect(imports.every((i) => i.startsWith('@/') || i.startsWith('./') || i === 'react'), `${f}: ${imports.join(', ')}`).toBe(true)
    }
  })
})

// --- the real export, when the run names it ----------------------------------------------------------------------------

const REAL = process.env.HUB_REALDATA_FACTS_SQL ?? ''
const readable = (() => { if (!REAL) return false; try { accessSync(REAL, constants.R_OK); return true } catch { return false } })()

describe('the real fact-graph export in 3D (spec 0063)', () => {
  it.skipIf(!readable)('[skipped unless HUB_REALDATA_FACTS_SQL names a readable facts-graph.sql] settles 224 entities and 317 relationships with no NaN, deterministically, its top 12 hubs labelled with no overlap on the desktop and phone stages', () => {
    const { facts, meta } = dumpToFacts(parseFactsDump(readFileSync(REAL, 'utf8')))
    const g = buildLivingGraph(facts, NODE_CAP, { meta })
    expect(g.nodes.filter((n) => n.kind === 'entity')).toHaveLength(224)
    expect(g.edges).toHaveLength(317)
    expect(g.nodes.filter((n) => n.kind === 'literal')).toHaveLength(0)
    const L = layoutFacts3D(g), M = layoutFacts3D(g)
    L.run(); M.run()
    expect(L.settled).toBe(true)
    expect(finite(L)).toBe(true)
    expect(Array.from(L.y)).toEqual(Array.from(M.y))
    for (const [name, w, h] of STAGES) for (const yaw of [0.62, 2.4, 4.4]) {
      const { labels } = placeLabels3D(g.nodes, L, fitted(L, w, h, yaw), w, h)
      const drawn = new Set(labels.map((l) => l.id))
      expect(topHubs(g.nodes).filter((n) => !drawn.has(n.id)).map((n) => n.label), `${name} at yaw ${yaw}`).toEqual([])
      expect(overlapping(labels), `${name} at yaw ${yaw}`).toBe(0)
      expect(['Platform engineering', 'Graph engineering'].every((t) => labels.some((l) => l.text === t)), `${name} at yaw ${yaw}`).toBe(true)
    }
  })
})
