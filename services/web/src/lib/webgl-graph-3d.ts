// Spec 0063: a dependency-free 3D graph engine for /facts and the Command Center, ported from the notebook's own Graph 3D
// view (raw WebGL 1, additive-glow point sprites, a 3D force layout over a Barnes-Hut octree, an orbiting camera). Three
// parts, each usable alone:
//
// - the math: perspective, look-at, a spherical orbit camera, projection to stage pixels and a camera ray through a stage
//   point, for picking (the nearest node sphere the ray passes through);
// - the layout: d3-force-style links, many-body repulsion over an octree (Barnes-Hut, theta² = 1) and a pull toward each
//   group's anchor on a Fibonacci sphere, so a hub's members gather round it as a 3D cluster instead of a flat ring. It is
//   seeded from the node ids, never from Math.random, so the server, the browser and a test get the same picture;
// - the renderer: one WebGL 1 context drawing a background gradient, lines (edges, rings, a grid floor) and point sprites
//   (nodes, stars, comets) with depth fog; additive glow round a glossy sphere on a dark theme (spec 0072),
//   alpha-blended lit spheres with a dark rim on a light one. `Graph3DRenderer.create` returns null when the browser gives no WebGL context (or a shader fails), and the
//   caller draws its 2D picture instead.
//
// Colours are never written here: they are the theme's tokens (tokens.css), read with getComputedStyle and turned into
// [r, g, b] floats by cssRgb.

export type Vec3 = [number, number, number]
export type Rgb = [number, number, number]

// --- math ---------------------------------------------------------------------------------------------------------------

/** The vertical field of view, in radians. */
export const FOV = 0.9

/** A column-major perspective matrix. */
export function perspective(fovy: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far)
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0])
}

/** A column-major view matrix looking from `eye` at `target`. */
export function lookAt(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Float32Array {
  let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2]
  let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l
  let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx
  l = Math.hypot(xx, xy, xz) || 1; xx /= l; xy /= l; xz /= l
  const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx
  return new Float32Array([
    xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]), -(yx * eye[0] + yy * eye[1] + yz * eye[2]), -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1,
  ])
}

/** a × b, column-major. */
export function mat4mul(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(16)
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]
    o[c * 4 + r] = s
  }
  return o
}

/** A spherical orbit camera: yaw round the vertical axis, pitch above the horizon, distance from the target. */
export interface Camera { yaw: number; pitch: number; dist: number; tx: number; ty: number; tz: number }

export const PITCH_MAX = 1.45

export function eyeOf(c: Camera): Vec3 {
  return [c.tx + c.dist * Math.cos(c.pitch) * Math.sin(c.yaw), c.ty + c.dist * Math.sin(c.pitch), c.tz + c.dist * Math.cos(c.pitch) * Math.cos(c.yaw)]
}

/** The camera's view-projection for a `w` by `h` stage. */
export function viewProjection(c: Camera, w: number, h: number): Float32Array {
  const near = Math.max(1, c.dist * 0.01), far = c.dist * 40 + 20000
  return mat4mul(perspective(FOV, w / Math.max(h, 1), near, far), lookAt(eyeOf(c), [c.tx, c.ty, c.tz]))
}

/** Stage pixels per world unit at distance 1: a world length L at depth d is L * pixelScale(h) / d pixels. */
export const pixelScale = (h: number) => h / (2 * Math.tan(FOV / 2))

export interface Projected { x: number; y: number; w: number }
/** A world point in stage pixels (y down) and its depth (clip w); null when it is behind the camera. */
export function project(vp: Float32Array, x: number, y: number, z: number, w: number, h: number): Projected | null {
  const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15]
  if (cw <= 1e-3) return null
  const cx = (vp[0] * x + vp[4] * y + vp[8] * z + vp[12]) / cw
  const cy = (vp[1] * x + vp[5] * y + vp[9] * z + vp[13]) / cw
  return { x: (cx * 0.5 + 0.5) * w, y: (1 - (cy * 0.5 + 0.5)) * h, w: cw }
}

/** The camera's ray through stage point (sx, sy): its origin (the eye) and unit direction. */
export function screenRay(c: Camera, w: number, h: number, sx: number, sy: number): { o: Vec3; d: Vec3 } {
  const o = eyeOf(c)
  let fx = c.tx - o[0], fy = c.ty - o[1], fz = c.tz - o[2]
  let l = Math.hypot(fx, fy, fz) || 1; fx /= l; fy /= l; fz /= l
  // right = forward × up(0,1,0); up' = right × forward
  let rx = -fz, rz = fx
  l = Math.hypot(rx, rz) || 1; rx /= l; rz /= l
  const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy
  const t = Math.tan(FOV / 2), nx = (sx / w) * 2 - 1, ny = 1 - (sy / h) * 2
  const ax = nx * t * (w / Math.max(h, 1)), ay = ny * t
  let dx = fx + rx * ax + ux * ay, dy = fy + uy * ay, dz = fz + rz * ax + uz * ay
  l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l
  return { o, d: [dx, dy, dz] }
}

/** Ray picking: the index of the nearest node whose sphere (radius `radius[i]` world units, never less than `minPx` stage
 *  pixels at its depth) the ray passes through, or -1. `skip(i)` leaves a node out. */
export function pickRay(ray: { o: Vec3; d: Vec3 }, pos: ArrayLike<number>, radius: ArrayLike<number>, h: number, minPx = 6, skip: (i: number) => boolean = () => false): number {
  const { o, d } = ray, k = pixelScale(h)
  let best = -1, bt = Infinity
  for (let i = 0; i < radius.length; i++) {
    if (skip(i)) continue
    const px = pos[i * 3] - o[0], py = pos[i * 3 + 1] - o[1], pz = pos[i * 3 + 2] - o[2]
    const t = px * d[0] + py * d[1] + pz * d[2]
    if (t <= 0) continue
    const miss2 = px * px + py * py + pz * pz - t * t
    const r = Math.max(radius[i], (minPx * t) / k)
    if (miss2 <= r * r && t < bt) { bt = t; best = i }
  }
  return best
}

/** Smooth step toward a goal: the share of the way to go after `dtMs` with a per-second remaining share of `rest`. */
export const ease = (dtMs: number, rest = 0.004) => 1 - Math.pow(rest, dtMs / 1000)

// --- seeded numbers -----------------------------------------------------------------------------------------------------

/** A 32-bit seed from a string (FNV-1a). */
export function seedOf(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

/** mulberry32: a small, fast, seeded generator in [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** A standard normal number from a uniform generator (Box-Muller). */
export function gauss(r: () => number): number {
  let u = 0, v = 0
  while (u === 0) u = r()
  while (v === 0) v = r()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** `n` points evenly over a unit sphere (the Fibonacci lattice), the first at the top. */
export function fibonacciSphere(n: number): Vec3[] {
  const out: Vec3[] = []
  const golden = Math.PI * (3 - Math.sqrt(5))
  for (let i = 0; i < n; i++) {
    const y = n === 1 ? 0 : 1 - (2 * i) / (n - 1), r = Math.sqrt(Math.max(0, 1 - y * y))
    out.push([Math.cos(i * golden) * r, y, Math.sin(i * golden) * r])
  }
  return out
}

// --- the layout: a 3D force simulation over a Barnes-Hut octree ---------------------------------------------------------

/** One octree cell: its centre and half width, its bodies' count and centre of mass, and either its eight children or
 *  (a leaf) its bodies. */
export class Cell {
  mass = 0; cx = 0; cy = 0; cz = 0
  kids: (Cell | null)[] | null = null
  bodies: number[] = []
  constructor(readonly x: number, readonly y: number, readonly z: number, readonly h: number) {}

  insert(i: number, X: ArrayLike<number>, Y: ArrayLike<number>, Z: ArrayLike<number>, depth: number): void {
    const px = X[i], py = Y[i], pz = Z[i]
    this.mass++; this.cx += px; this.cy += py; this.cz += pz
    if (this.kids === null) {
      // A leaf takes its first body, and every body once it is this deep (two bodies at one point never split apart).
      if (this.bodies.length === 0 || depth > 18) { this.bodies.push(i); return }
      this.kids = [null, null, null, null, null, null, null, null]
      const old = this.bodies
      this.bodies = []
      for (const j of old) this.child(X[j], Y[j], Z[j]).insert(j, X, Y, Z, depth + 1)
    }
    this.child(px, py, pz).insert(i, X, Y, Z, depth + 1)
  }

  private child(px: number, py: number, pz: number): Cell {
    const k = (px >= this.x ? 1 : 0) | (py >= this.y ? 2 : 0) | (pz >= this.z ? 4 : 0)
    const kids = this.kids!
    if (!kids[k]) { const h = this.h / 2; kids[k] = new Cell(this.x + (k & 1 ? h : -h), this.y + (k & 2 ? h : -h), this.z + (k & 4 ? h : -h), h) }
    return kids[k]!
  }

  /** Turns the sums into centres of mass, all the way down. */
  finish(): void {
    if (this.mass) { this.cx /= this.mass; this.cy /= this.mass; this.cz /= this.mass }
    if (this.kids) for (const k of this.kids) k?.finish()
  }
}

/** The octree over the bodies' positions. */
export function buildOctree(n: number, X: ArrayLike<number>, Y: ArrayLike<number>, Z: ArrayLike<number>): Cell {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
  for (let i = 0; i < n; i++) {
    if (X[i] < x0) x0 = X[i]; if (X[i] > x1) x1 = X[i]
    if (Y[i] < y0) y0 = Y[i]; if (Y[i] > y1) y1 = Y[i]
    if (Z[i] < z0) z0 = Z[i]; if (Z[i] > z1) z1 = Z[i]
  }
  if (!n) { x0 = y0 = z0 = -1; x1 = y1 = z1 = 1 }
  const root = new Cell((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, Math.max(x1 - x0, y1 - y0, z1 - z0) / 2 + 1)
  for (let i = 0; i < n; i++) root.insert(i, X, Y, Z, 0)
  root.finish()
  return root
}

export interface Layout3DOptions {
  /** The seed's text (the node ids, joined, by default): the same text, the same picture. */
  seed?: string
  /** Many-body strength (negative repels), the links' rest length, the pull toward each group's anchor. */
  charge?: number; linkDistance?: number; clusterStrength?: number
  /** Barnes-Hut's opening criterion, squared: a cell whose width² over distance² is under it acts as one body. */
  theta2?: number
  /** The groups' anchor sphere's radius; by default it grows with the cube root of the node count. */
  radius?: number
  /** Where each node starts, when it was drawn before (a filter changed the graph); else near its group's anchor. */
  start?: (i: number) => Vec3 | null
  /** Ticks to settle in: the temperature falls from 1 to alphaMin over this many. */
  ticks?: number
}

/** The 3D force layout: links (degree-biased, as d3-force), many-body over the octree, and each group pulled toward its
 *  anchor on a Fibonacci sphere. Positions are Float64Arrays; `tick()` steps once and `settled` says when to stop. */
export class Layout3D {
  readonly x: Float64Array; readonly y: Float64Array; readonly z: Float64Array
  readonly vx: Float64Array; readonly vy: Float64Array; readonly vz: Float64Array
  readonly deg: Float64Array
  readonly ax: Float64Array; readonly ay: Float64Array; readonly az: Float64Array
  alpha = 1
  readonly alphaMin = 0.001
  readonly alphaDecay: number
  readonly velocityDecay = 0.4
  readonly charge: number; readonly linkDistance: number; readonly clusterStrength: number; readonly theta2: number
  ticks = 0
  /** A node held still (dragged, or pinned). */
  readonly fixed: Uint8Array

  constructor(readonly n: number, readonly links: Int32Array, readonly groupOf: Int32Array, groupCount: number, o: Layout3DOptions = {}) {
    this.x = new Float64Array(n); this.y = new Float64Array(n); this.z = new Float64Array(n)
    this.vx = new Float64Array(n); this.vy = new Float64Array(n); this.vz = new Float64Array(n)
    this.fixed = new Uint8Array(n)
    this.deg = new Float64Array(n)
    for (let k = 0; k < links.length; k += 2) { this.deg[links[k]]++; this.deg[links[k + 1]]++ }
    this.charge = o.charge ?? -35
    this.linkDistance = o.linkDistance ?? 24
    this.clusterStrength = o.clusterStrength ?? 0.1
    this.theta2 = o.theta2 ?? 1
    this.alphaDecay = 1 - Math.pow(this.alphaMin, 1 / (o.ticks ?? 300))
    const R = o.radius ?? 20 * Math.cbrt(Math.max(n, 1))
    const g = Math.max(groupCount, 1)
    this.ax = new Float64Array(g); this.ay = new Float64Array(g); this.az = new Float64Array(g)
    fibonacciSphere(g).forEach(([px, py, pz], i) => { this.ax[i] = g === 1 ? 0 : px * R; this.ay[i] = g === 1 ? 0 : py * R * 0.7; this.az[i] = g === 1 ? 0 : pz * R })
    const r = rng(seedOf(o.seed ?? `n${n}`))
    const spread = Math.max(24, R * 0.25)
    for (let i = 0; i < n; i++) {
      const s = o.start?.(i)
      const a = groupOf[i] ?? 0
      if (s) { this.x[i] = s[0]; this.y[i] = s[1]; this.z[i] = s[2]; gauss(r); gauss(r); gauss(r); continue }
      this.x[i] = this.ax[a] + gauss(r) * spread; this.y[i] = this.ay[a] + gauss(r) * spread; this.z[i] = this.az[a] + gauss(r) * spread
    }
  }

  get settled(): boolean { return this.alpha < this.alphaMin }

  reheat(a: number): void { this.alpha = Math.max(this.alpha, a) }

  /** One step at the current temperature. */
  tick(): void {
    const { n, x, y, z, vx, vy, vz, deg } = this
    const alpha = this.alpha
    this.manyBody(alpha)
    const L = this.links, dist = this.linkDistance
    for (let k = 0; k < L.length; k += 2) {
      const s = L[k], t = L[k + 1]
      if (s === t) continue
      let dx = x[t] + vx[t] - x[s] - vx[s], dy = y[t] + vy[t] - y[s] - vy[s], dz = z[t] + vz[t] - z[s] - vz[s]
      let l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-3
      l = ((l - dist) / l) * alpha / Math.min(deg[s], deg[t])
      dx *= l; dy *= l; dz *= l
      const b = deg[s] / (deg[s] + deg[t])
      vx[t] -= dx * b; vy[t] -= dy * b; vz[t] -= dz * b
      vx[s] += dx * (1 - b); vy[s] += dy * (1 - b); vz[s] += dz * (1 - b)
    }
    const cs = this.clusterStrength * alpha, g = this.groupOf
    for (let i = 0; i < n; i++) {
      const a = g[i] ?? 0
      vx[i] += (this.ax[a] - x[i]) * cs; vy[i] += (this.ay[a] - y[i]) * cs; vz[i] += (this.az[a] - z[i]) * cs
    }
    const keep = 1 - this.velocityDecay
    for (let i = 0; i < n; i++) {
      if (this.fixed[i]) { vx[i] = vy[i] = vz[i] = 0; continue }
      vx[i] *= keep; vy[i] *= keep; vz[i] *= keep
      x[i] += vx[i]; y[i] += vy[i]; z[i] += vz[i]
    }
    this.alpha += (0 - this.alpha) * this.alphaDecay
    this.ticks++
  }

  /** Steps until settled, at most `max` times; returns how many it took. */
  run(max = 2000): number {
    let k = 0
    while (!this.settled && k < max) { this.tick(); k++ }
    return k
  }

  private manyBody(alpha: number): void {
    const { n, x, y, z, vx, vy, vz } = this
    const root = buildOctree(n, x, y, z)
    const w0 = this.charge * alpha, th2 = this.theta2
    const stack: Cell[] = []
    for (let i = 0; i < n; i++) {
      const xi = x[i], yi = y[i], zi = z[i]
      let fx = 0, fy = 0, fz = 0
      stack.length = 0; stack.push(root)
      while (stack.length) {
        const c = stack.pop()!
        const dx = c.cx - xi, dy = c.cy - yi, dz = c.cz - zi
        let d2 = dx * dx + dy * dy + dz * dz
        const width = c.h * 2
        if (c.kids === null) {
          for (const j of c.bodies) {
            if (j === i) continue
            let ex = x[j] - xi, ey = y[j] - yi, ez = z[j] - zi
            let e2 = ex * ex + ey * ey + ez * ez
            // Two bodies at one point are pushed apart along a direction their indices fix.
            if (e2 === 0) { ex = ((j - i) % 7) * 0.1 + 0.05; ey = ((i + j) % 5) * 0.1 - 0.2; ez = 0.1; e2 = ex * ex + ey * ey + ez * ez }
            if (e2 < 1) e2 = 1
            const w = w0 / e2
            fx += ex * w; fy += ey * w; fz += ez * w
          }
        } else if ((width * width) / Math.max(d2, 1e-9) < th2) {
          if (d2 < 1) d2 = 1
          const w = (w0 * c.mass) / d2
          fx += dx * w; fy += dy * w; fz += dz * w
        } else {
          for (const k of c.kids) if (k) stack.push(k)
        }
      }
      vx[i] += fx; vy[i] += fy; vz[i] += fz
    }
  }

  /** The median point (robust to far strays) and the distance that holds `share` of the nodes round it. */
  extent(share = 0.92): { c: Vec3; r: number } {
    const { n, x, y, z } = this
    if (!n) return { c: [0, 0, 0], r: 100 }
    const med = (a: Float64Array) => { const s = Array.from(a).sort((p, q) => p - q); return s[s.length >> 1] }
    const c: Vec3 = [med(x), med(y), med(z)]
    const d = Array.from({ length: n }, (_, i) => Math.hypot(x[i] - c[0], y[i] - c[1], z[i] - c[2])).sort((p, q) => p - q)
    return { c, r: Math.max(40, d[Math.min(n - 1, Math.floor(n * share))]) }
  }
}

/** The camera distance at which a sphere of radius `r` fills a `w` by `h` stage (the narrower field of view decides). */
export function fitDistance(r: number, w: number, h: number, margin = 1.08): number {
  const half = Math.min(FOV / 2, Math.atan(Math.tan(FOV / 2) * (w / Math.max(h, 1))))
  return (r / Math.sin(half)) * margin
}

/** A quadratic Bézier from a to b bowed toward `toward` by `bow` (0 straight), at `u`. */
export function curvePoint(a: Vec3, b: Vec3, toward: Vec3, bow: number, u: number): Vec3 {
  const cx = (a[0] + b[0]) / 2 + (toward[0] - (a[0] + b[0]) / 2) * bow
  const cy = (a[1] + b[1]) / 2 + (toward[1] - (a[1] + b[1]) / 2) * bow
  const cz = (a[2] + b[2]) / 2 + (toward[2] - (a[2] + b[2]) / 2) * bow
  const p = 1 - u
  return [p * p * a[0] + 2 * p * u * cx + u * u * b[0], p * p * a[1] + 2 * p * u * cy + u * u * b[1], p * p * a[2] + 2 * p * u * cz + u * u * b[2]]
}

/** The order to draw points back to front (farthest first) for the camera `vp`. */
export function depthOrder(vp: Float32Array, pos: ArrayLike<number>, count: number): Uint32Array {
  const w = new Float64Array(count)
  for (let i = 0; i < count; i++) w[i] = vp[3] * pos[i * 3] + vp[7] * pos[i * 3 + 1] + vp[11] * pos[i * 3 + 2] + vp[15]
  return Uint32Array.from({ length: count }, (_, i) => i).sort((a, b) => w[b] - w[a])
}

// --- colours from the theme ---------------------------------------------------------------------------------------------

/** A CSS colour as the browser computes it (`rgb(r, g, b)`, `rgba(...)`, `rgb(r g b / a)`, or `#rrggbb` / `#rgb`) as
 *  [r, g, b] in 0..1; `fallback` when it is none of those. */
export function cssRgb(css: string | null | undefined, fallback: Rgb = [0.6, 0.6, 0.6]): Rgb {
  const s = (css ?? '').trim()
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s)
  if (m) return [clamp01(+m[1] / 255), clamp01(+m[2] / 255), clamp01(+m[3] / 255)]
  const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)
  if (h) {
    const x = h[1].length === 3 ? h[1].split('').map((c) => c + c).join('') : h[1]
    const n = parseInt(x, 16)
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
  }
  return fallback
}
const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** Relative luminance of an [r, g, b] colour (WCAG). */
export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
export const scale = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k]
/** An [r, g, b] colour as CSS, for the 2D label canvas. */
export const rgba = (c: Rgb, a = 1) => `rgba(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)},${+a.toFixed(3)})`

/** The tokens the 3D views draw with. */
export const THEME_TOKENS = ['--bg', '--surface', '--text', '--muted', '--border', '--canvas-dot', '--info', '--warn', '--danger', '--cat-1', '--cat-2', '--cat-3', '--gl-violet', '--gl-cyan', '--gl-space'] as const
export type ThemeToken = (typeof THEME_TOKENS)[number]
export interface GlTheme { dark: boolean; c: Record<ThemeToken, Rgb> }

/** The theme's tokens as [r, g, b], resolved through the browser (a probe element's computed colour, so a token that is a
 *  var() of another resolves too), and whether the theme is dark. `read` is getComputedStyle's for a token, for a test. */
export function readTheme(el: Element | null, read?: (token: ThemeToken) => string): GlTheme {
  let probe: HTMLElement | null = null
  if (!read && el && typeof document !== 'undefined') {
    probe = document.createElement('span')
    probe.style.display = 'none'
    el.appendChild(probe)
  }
  const get = read ?? ((t: ThemeToken) => { if (!probe) return ''; probe.style.color = `var(${t})`; return getComputedStyle(probe).color })
  const c = Object.fromEntries(THEME_TOKENS.map((t) => [t, cssRgb(get(t))])) as Record<ThemeToken, Rgb>
  probe?.remove()
  return { dark: luminance(c['--bg']) < 0.25, c }
}

// --- the renderer -------------------------------------------------------------------------------------------------------

const BG_VS = `
attribute vec2 aPos; varying vec2 vUv;
void main() { vUv = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }`
const BG_FS = `
precision mediump float;
uniform vec3 uIn; uniform vec3 uOut; uniform vec3 uTint; uniform vec2 uAspect;
varying vec2 vUv;
void main() {
  vec2 p = vUv * uAspect;
  float r = length(p);
  vec3 c = mix(uIn, uOut, smoothstep(0.0, 1.35, r));
  c += uTint * exp(-dot(p - vec2(0.35, 0.25), p - vec2(0.35, 0.25)) * 2.2) * 0.6;
  c += uTint.zxy * exp(-dot(p + vec2(0.45, 0.3), p + vec2(0.45, 0.3)) * 2.6) * 0.45;
  gl_FragColor = vec4(c, 1.0);
}`

/** Spec 0072 (XR-H45, XR-H47): the point shader draws every node as a glossy sphere, in both themes. */
export const GLOSSY_SPHERES = true

const POINT_VS = `
attribute vec3 aPos; attribute vec3 aCol; attribute float aSize; attribute float aAlpha;
uniform mat4 uVP; uniform float uScale; uniform vec2 uFog; uniform float uMaxPt;
varying vec3 vCol; varying float vA; varying float vPx;
void main() {
  vec4 p = uVP * vec4(aPos, 1.0);
  gl_Position = p;
  float px = aSize * uScale / max(p.w, 1.0);
  gl_PointSize = clamp(px, 1.5, uMaxPt);
  float fog = clamp((p.w - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0);
  vCol = aCol; vA = aAlpha * mix(1.0, 0.3, fog); vPx = gl_PointSize;
}`
const POINT_FS = `
precision mediump float;
uniform float uLight;
varying vec3 vCol; varying float vA; varying float vPx;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(c, c);
  if (r2 > 1.0) discard;
  if (uLight < 0.5) {
    // Spec 0072 (XR-H45, XR-H47): a glossy sphere in the glow, its body shaded toward the rim and a crisp specular
    // highlight up and to the left, as the light theme's lit spheres have.
    float core = smoothstep(0.10, 0.0, r2);
    float body = smoothstep(0.16, 0.06, r2);
    float halo = exp(-r2 * 6.0) * 0.45;
    float shade = mix(1.0, 0.6, smoothstep(0.0, 0.16, r2));
    vec2 g = c - vec2(-0.13, -0.15);
    float gloss = exp(-dot(g, g) * 150.0) * body;
    vec3 col = vCol * (halo + body * 0.8 * shade) + vec3(core * 0.3 + gloss * 0.9);
    gl_FragColor = vec4(col * vA, 1.0);
  } else {
    float R = 0.42;
    float r = sqrt(r2);
    float px = 2.0 / max(vPx, 1.0);
    if (r < R + px) {
      vec2 q = c / R;
      float z = sqrt(max(0.0, 1.0 - dot(q, q)));
      vec3 n = vec3(q.x, -q.y, z);
      float l = max(dot(n, normalize(vec3(-0.45, 0.6, 0.7))), 0.0);
      vec3 col = vCol * (0.62 + 0.45 * l) + vec3(pow(l, 22.0) * 0.5);
      float rim = smoothstep(R - 2.2 * px, R - 0.6 * px, r);
      col = mix(col, vCol * 0.32, rim * 0.85);
      gl_FragColor = vec4(col, (1.0 - smoothstep(R, R + px, r)) * vA);
    } else {
      gl_FragColor = vec4(vCol * 0.55, exp(-(r - R) * 8.0) * 0.16 * vA);
    }
  }
}`

const LINE_VS = `
attribute vec3 aPos; attribute vec4 aCol;
uniform mat4 uVP; uniform vec2 uFog;
varying vec4 vCol;
void main() {
  vec4 p = uVP * vec4(aPos, 1.0);
  gl_Position = p;
  float fog = clamp((p.w - uFog.x) / max(uFog.y - uFog.x, 1.0), 0.0, 1.0);
  vCol = vec4(aCol.rgb, aCol.a * mix(1.0, 0.22, fog));
}`
const LINE_FS = `
precision mediump float;
uniform float uLight;
varying vec4 vCol;
void main() { gl_FragColor = uLight < 0.5 ? vec4(vCol.rgb * vCol.a, 1.0) : vCol; }`

interface Program { p: WebGLProgram; a: Record<string, number>; u: Record<string, WebGLUniformLocation | null> }

function compile(gl: WebGLRenderingContext, vs: string, fs: string): Program {
  const mk = (type: number, src: string) => {
    const s = gl.createShader(type)
    if (!s) throw new Error('no shader')
    gl.shaderSource(s, src); gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
      const msg = gl.getShaderInfoLog(s) ?? 'shader'
      gl.deleteShader(s)
      throw new Error(msg)
    }
    return s
  }
  const p = gl.createProgram()
  if (!p) throw new Error('no program')
  let vsh: WebGLShader | null = null, fsh: WebGLShader | null = null
  try {
    vsh = mk(gl.VERTEX_SHADER, vs); fsh = mk(gl.FRAGMENT_SHADER, fs)
    gl.attachShader(p, vsh); gl.attachShader(p, fsh)
    gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getProgramInfoLog(p) ?? 'link')
    }
  } catch (err) {
    gl.deleteProgram(p)
    throw err
  } finally {
    if (vsh) gl.deleteShader(vsh)
    if (fsh) gl.deleteShader(fsh)
  }
  const a: Record<string, number> = {}, u: Record<string, WebGLUniformLocation | null> = {}
  for (let i = 0; i < (gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES) as number); i++) { const x = gl.getActiveAttrib(p, i); if (x) a[x.name] = gl.getAttribLocation(p, x.name) }
  for (let i = 0; i < (gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number); i++) { const x = gl.getActiveUniform(p, i); if (x) u[x.name] = gl.getUniformLocation(p, x.name) }
  return { p, a, u }
}

/** Points to draw: positions (xyz), colours (rgb), sizes (world units across the sprite) and alphas, `count` of them;
 *  `sort` draws them back to front (the light theme's alpha-blended spheres need it). */
export interface PointBatch { pos: Float32Array; col: Float32Array; size: Float32Array; alpha: Float32Array; count: number; sort?: boolean }
/** Line segments: two vertices each, positions (xyz) and colours (rgba). */
export interface LineBatch { pos: Float32Array; col: Float32Array; count: number }
export interface Frame {
  camera: Camera; width: number; height: number; dpr: number
  /** The background gradient's centre and edge, a tint glow (dark only), and whether the theme is light. */
  bg: { inner: Rgb; outer: Rgb; tint: Rgb }; light: boolean
  /** Where the depth fog starts and is thickest, as distances from the eye. */
  fog: [number, number]
  lines: LineBatch[]; points: PointBatch[]
}

/** Grows a Float32Array pool to hold at least `n` numbers. */
export function grow(a: Float32Array, n: number): Float32Array {
  if (a.length >= n) return a
  const b = new Float32Array(Math.max(n, a.length * 2))
  b.set(a)
  return b
}

export class Graph3DRenderer {
  private readonly bgProg: Program; private readonly pointProg: Program; private readonly lineProg: Program
  private readonly buf: Record<'quad' | 'pos' | 'col' | 'size' | 'alpha' | 'lpos' | 'lcol', WebGLBuffer>
  private readonly maxPoint: number
  private sorted: Pick<PointBatch, 'pos' | 'col' | 'size' | 'alpha'> = { pos: new Float32Array(0), col: new Float32Array(0), size: new Float32Array(0), alpha: new Float32Array(0) }
  /** The last frame's view-projection, for projecting and picking against what was drawn. */
  vp: Float32Array = new Float32Array(16)

  private constructor(readonly gl: WebGLRenderingContext, readonly canvas: HTMLCanvasElement) {
    const progs: Program[] = [], bufs: WebGLBuffer[] = []
    try {
      this.bgProg = compile(gl, BG_VS, BG_FS); progs.push(this.bgProg)
      this.pointProg = compile(gl, POINT_VS, POINT_FS); progs.push(this.pointProg)
      this.lineProg = compile(gl, LINE_VS, LINE_FS); progs.push(this.lineProg)
      const mk = () => { const b = gl.createBuffer(); if (!b) throw new Error('no buffer'); bufs.push(b); return b }
      this.buf = { quad: mk(), pos: mk(), col: mk(), size: mk(), alpha: mk(), lpos: mk(), lcol: mk() }
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buf.quad)
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
      const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array | null
      this.maxPoint = Math.max(8, Math.min(range ? range[1] : 64, 256))
    } catch (err) {
      for (const b of bufs) gl.deleteBuffer(b)
      for (const p of progs) gl.deleteProgram(p.p)
      throw err
    }
  }

  /** A renderer on `canvas`, or null when the browser gives no WebGL 1 context or a shader does not compile. */
  static create(canvas: HTMLCanvasElement): Graph3DRenderer | null {
    let gl: WebGLRenderingContext | null = null
    try {
      gl = canvas.getContext('webgl', { antialias: true, alpha: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'high-performance' }) as WebGLRenderingContext | null
    } catch { gl = null }
    if (!gl) return null
    try { return new Graph3DRenderer(gl, canvas) } catch { return null }
  }

  /** Sizes the drawing buffer to the canvas's CSS size times `dpr`. */
  resize(w: number, h: number, dpr: number): void {
    const W = Math.max(1, Math.round(w * dpr)), H = Math.max(1, Math.round(h * dpr))
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H }
  }

  /** Draws one frame. `only` draws just the graph's lines and points on black (for measuring how much of the stage the
   *  graph itself lights). */
  render(f: Frame, only = false): void {
    const gl = this.gl
    if (gl.isContextLost()) return
    this.resize(f.width, f.height, f.dpr)
    const W = this.canvas.width, H = this.canvas.height
    gl.viewport(0, 0, W, H)
    gl.disable(gl.DEPTH_TEST)
    this.vp = viewProjection(f.camera, f.width, f.height)
    if (only) { gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT) } else {
      const bg = this.bgProg
      gl.disable(gl.BLEND)
      gl.useProgram(bg.p)
      gl.uniform3fv(bg.u.uIn, f.bg.inner); gl.uniform3fv(bg.u.uOut, f.bg.outer); gl.uniform3fv(bg.u.uTint, f.light ? [0, 0, 0] : f.bg.tint)
      const asp = f.width / Math.max(f.height, 1)
      gl.uniform2f(bg.u.uAspect, asp >= 1 ? 1 : asp, asp >= 1 ? 1 / asp : 1)
      this.attr(bg, 'aPos', this.buf.quad, 2)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      this.off(bg)
    }
    gl.enable(gl.BLEND)
    if (f.light) gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE)
    else gl.blendFunc(gl.ONE, gl.ONE)
    const lp = this.lineProg
    gl.useProgram(lp.p)
    gl.uniformMatrix4fv(lp.u.uVP, false, this.vp)
    gl.uniform2f(lp.u.uFog, f.fog[0], f.fog[1])
    gl.uniform1f(lp.u.uLight, f.light ? 1 : 0)
    for (const l of f.lines) {
      if (!l.count) continue
      this.upload(this.buf.lpos, l.pos, l.count * 3); this.attr(lp, 'aPos', this.buf.lpos, 3)
      this.upload(this.buf.lcol, l.col, l.count * 4); this.attr(lp, 'aCol', this.buf.lcol, 4)
      gl.drawArrays(gl.LINES, 0, l.count)
    }
    this.off(lp)
    const pp = this.pointProg
    gl.useProgram(pp.p)
    gl.uniformMatrix4fv(pp.u.uVP, false, this.vp)
    gl.uniform1f(pp.u.uScale, pixelScale(f.height) * f.dpr)
    gl.uniform2f(pp.u.uFog, f.fog[0], f.fog[1])
    gl.uniform1f(pp.u.uMaxPt, this.maxPoint)
    gl.uniform1f(pp.u.uLight, f.light ? 1 : 0)
    for (const b of f.points) {
      if (!b.count) continue
      let { pos, col, size, alpha } = b
      if (b.sort) ({ pos, col, size, alpha } = this.sort(b))
      this.upload(this.buf.pos, pos, b.count * 3); this.attr(pp, 'aPos', this.buf.pos, 3)
      this.upload(this.buf.col, col, b.count * 3); this.attr(pp, 'aCol', this.buf.col, 3)
      this.upload(this.buf.size, size, b.count); this.attr(pp, 'aSize', this.buf.size, 1)
      this.upload(this.buf.alpha, alpha, b.count); this.attr(pp, 'aAlpha', this.buf.alpha, 1)
      gl.drawArrays(gl.POINTS, 0, b.count)
    }
    this.off(pp)
  }

  /** The share of the drawing buffer the graph's own lines and points light (any channel over 12 of 255), drawn alone on
   *  black and read back at once; the caller draws its real frame after. A blank canvas reads 0. */
  litRatio(f: Frame): number {
    const gl = this.gl
    this.render(f, true)
    const W = this.canvas.width, H = this.canvas.height
    const px = new Uint8Array(W * H * 4)
    gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px)
    let lit = 0
    for (let i = 0; i < px.length; i += 4) if (px[i] > 12 || px[i + 1] > 12 || px[i + 2] > 12) lit++
    return Math.round((lit / (W * H)) * 10000) / 10000
  }

  dispose(): void {
    const gl = this.gl
    for (const b of Object.values(this.buf)) gl.deleteBuffer(b)
    for (const p of [this.bgProg, this.pointProg, this.lineProg]) gl.deleteProgram(p.p)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private sort(b: PointBatch) {
    const order = depthOrder(this.vp, b.pos, b.count)
    const s = this.sorted
    s.pos = grow(s.pos, b.count * 3); s.col = grow(s.col, b.count * 3); s.size = grow(s.size, b.count); s.alpha = grow(s.alpha, b.count)
    for (let k = 0; k < b.count; k++) {
      const i = order[k]
      for (let c = 0; c < 3; c++) { s.pos[k * 3 + c] = b.pos[i * 3 + c]; s.col[k * 3 + c] = b.col[i * 3 + c] }
      s.size[k] = b.size[i]; s.alpha[k] = b.alpha[i]
    }
    return s
  }

  private upload(buf: WebGLBuffer, data: Float32Array, n: number): void {
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, data.length === n ? data : data.subarray(0, n), gl.DYNAMIC_DRAW)
  }

  private attr(p: Program, name: string, buf: WebGLBuffer, size: number): void {
    const loc = p.a[name]
    if (loc === undefined || loc < 0) return
    const gl = this.gl
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0)
  }

  private off(p: Program): void { for (const loc of Object.values(p.a)) if (loc >= 0) this.gl.disableVertexAttribArray(loc) }
}

// --- scene helpers ------------------------------------------------------------------------------------------------------

/** A seeded starfield on a shell of radius `r0`..`r1`: positions, colours (each a mix of the `tints`), sizes, alphas. */
export function starfield(n: number, r0: number, r1: number, tints: Rgb[], seed = 'stars'): PointBatch {
  const r = rng(seedOf(seed))
  const pos = new Float32Array(n * 3), col = new Float32Array(n * 3), size = new Float32Array(n), alpha = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const u = r() * 2 - 1, th = r() * Math.PI * 2, d = r0 + r() * (r1 - r0), q = Math.sqrt(1 - u * u)
    pos[i * 3] = Math.cos(th) * q * d; pos[i * 3 + 1] = u * d; pos[i * 3 + 2] = Math.sin(th) * q * d
    const c = mix([0.85, 0.88, 0.95], tints[i % Math.max(tints.length, 1)] ?? [1, 1, 1], r() * 0.6)
    col.set(c, i * 3)
    size[i] = (0.004 + r() * 0.01) * d
    alpha[i] = 0.12 + r() * 0.3
  }
  return { pos, col, size, alpha, count: n }
}

/** A grid floor of `cells` by `cells` squares of side `step` at height `y` round (cx, cz), each line cut into cells so its
 *  alpha fades with distance from the centre. */
export function gridFloor(cx: number, cz: number, y: number, step: number, cells: number, color: Rgb, a: number): LineBatch {
  const half = (cells * step) / 2
  const segs: number[] = [], cols: number[] = []
  const fade = (x: number, z: number) => a * Math.max(0, 1 - Math.hypot(x - cx, z - cz) / half) ** 1.5
  for (let i = 0; i <= cells; i++) {
    const t = -half + i * step
    for (let j = 0; j < cells; j++) {
      const s0 = -half + j * step, s1 = s0 + step
      for (const [x0, z0, x1, z1] of [[cx + t, cz + s0, cx + t, cz + s1], [cx + s0, cz + t, cx + s1, cz + t]]) {
        segs.push(x0, y, z0, x1, y, z1)
        cols.push(...color, fade(x0, z0), ...color, fade(x1, z1))
      }
    }
  }
  return { pos: new Float32Array(segs), col: new Float32Array(cols), count: segs.length / 3 }
}
