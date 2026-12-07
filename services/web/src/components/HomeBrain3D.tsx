'use client'
// Spec 0063: the Command Center hero's orbital brain in real 3D (webgl-graph-3d.ts, WebGL 1). A glowing core, a Fibonacci
// lattice of points for the fact graph's facts, its points linked to their nearest neighbours, breathes gently; three
// tilted orbital shells carry one glowing dot per count (at most 64: one then stands for several, as the legend says)
// for the loop graphs, hub-mcp's tools and the entities, each turning at its own speed, a faint spoke from each dot to
// the core. A count that could not be read is a dashed, empty shell. Drag to orbit; idle, it turns slowly by itself.
// Linked brushing both ways (spec 0062, HomeBrush.tsx): when a stat the page brushes names a shell's key, that shell
// lights and the rest dim; pointing at a shell (or the core) brushes its key on the page, as pointing at its stat does.
//
// The server, a page with no script and a browser with no WebGL show the hero's SVG (its children here), at the same size:
// the canvas only takes its place once a WebGL context is made, so the first screen's layout never moves.
// prefers-reduced-motion (or Reduced motion on /profile) draws one still frame, redrawn only on a drag or a brush.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { PREFS_EVENT, THEME_EVENT, loadPrefs } from '@/lib/profile-prefs'
import {
  Graph3DRenderer, PITCH_MAX, fibonacciSphere, fitDistance, mix, project, readTheme, rgba, scale, starfield, viewProjection, type Camera, type Frame,
  type GlTheme, type LineBatch, type PointBatch, type Rgb, type Vec3,
} from '@/lib/webgl-graph-3d'

export interface BrainCount { value: number | null; brush?: string; label: string }

/** At most this many dots on a shell, and points in the core. */
export const SHELL_DOTS = 64
export const CORE_MAX = 180
/** Each shell's radius and tilt (about x, then y), inner first. */
export const SHELLS = [{ r: 84, tx: 0.42, ty: 0.3 }, { r: 116, tx: 1.12, ty: 0.95 }, { r: 150, tx: -0.62, ty: -0.55 }] as const
const CORE_R = 46
const GOLDEN = Math.PI * (3 - Math.sqrt(5))

/** A point on shell `s` at angle `a`, in world units. */
export function shellPoint(s: number, a: number): Vec3 {
  const { r, tx, ty } = SHELLS[s]
  const x = Math.cos(a) * r, z0 = Math.sin(a) * r
  // Tilt about x (the ring's plane leans), then turn about y.
  const y = -z0 * Math.sin(tx), z = z0 * Math.cos(tx)
  return [x * Math.cos(ty) + z * Math.sin(ty), y, -x * Math.sin(ty) + z * Math.cos(ty)]
}
/** How many dots a count gets on its shell. */
export const shellDots = (n: number | null) => (n == null ? 0 : Math.min(Math.max(0, Math.round(n)), SHELL_DOTS))
/** How many points the core's lattice gets for `facts` facts. */
export const corePoints = (facts: number | null) => (facts == null ? 48 : Math.max(48, Math.min(CORE_MAX, Math.round(facts / 10))))

type Win = { __HOME_BRAIN_STATE__?: { renderer: 'webgl-3d'; ready: boolean; lit_pixel_ratio: number | null; core_points: number; shell_dots: number[]; brushed: string | null } }

export function HomeBrain3D({ core, shells, label, children }: { core: BrainCount; shells: [BrainCount, BrainCount, BrainCount]; label: string; children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null)
  const glc = useRef<HTMLCanvasElement>(null)
  const lc = useRef<HTMLCanvasElement>(null)
  const [renderer, setRenderer] = useState<'svg' | 'webgl-3d'>('svg')
  const data = useRef({ core, shells })
  data.current = { core, shells }

  useEffect(() => {
    const c = glc.current, el = stage.current
    if (!c || !el) return
    const r = Graph3DRenderer.create(c)
    if (!r) return
    setRenderer('webgl-3d')
    let theme: GlTheme = readTheme(el)
    let reduced = false
    const readMotion = () => { reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || loadPrefs().motion === 'reduced'; dirty = true }
    const readTheme_ = () => { theme = readTheme(el); stars = null; lit = null; dirty = true }
    const cam: Camera = { yaw: 0.5, pitch: 0.36, dist: 520, tx: 0, ty: 0, tz: 0 }
    const vel = { yaw: 0 }
    let drag: { x: number; y: number; moved: boolean; t: number } | null = null
    let lastInput = -1e9, dirty = true, raf = 0, last = 0, t0 = performance.now()
    let brushed: string | null = null, hovered: string | null = null
    let stars: PointBatch | null = null
    let lit: number | null = null
    readMotion()

    // The core's lattice and its links to each point's three nearest neighbours, made once for its point count.
    const n = corePoints(data.current.core.value)
    const lattice = fibonacciSphere(n).map(([x, y, z], i): Vec3 => { const k = CORE_R * (0.55 + 0.45 * (((i * 7919) % 101) / 100)); return [x * k, y * k, z * k] })
    const coreLinks: [number, number][] = []
    lattice.forEach((p, i) => {
      lattice.map((q, j) => [j, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])] as const).filter(([j]) => j > i).sort((a, b) => a[1] - b[1]).slice(0, 3).forEach(([j]) => coreLinks.push([i, j]))
    })
    const pts: PointBatch = { pos: new Float32Array((n + 1 + 3 * SHELL_DOTS) * 3), col: new Float32Array((n + 1 + 3 * SHELL_DOTS) * 3), size: new Float32Array(n + 1 + 3 * SHELL_DOTS), alpha: new Float32Array(n + 1 + 3 * SHELL_DOTS), count: 0 }
    const RING = 144
    const maxSeg = coreLinks.length + 3 * RING + 3 * SHELL_DOTS
    const lines: LineBatch = { pos: new Float32Array(maxSeg * 6), col: new Float32Array(maxSeg * 8), count: 0 }

    const keyOf = (i: number | 'core') => (i === 'core' ? data.current.core.brush : data.current.shells[i].brush) ?? null
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      const dt = last ? Math.min(100, now - last) : 16
      last = now
      let moving = false
      if (!drag && Math.abs(vel.yaw) > 1e-5) { cam.yaw += vel.yaw * dt; vel.yaw *= Math.pow(0.05, dt / 1000); moving = true }
      if (!reduced && !drag && now - lastInput > 2000) { cam.yaw += dt * 0.00012; moving = true }
      if (!moving && !dirty && reduced) return
      dirty = false
      const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight)
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      cam.dist = fitDistance(156, w, h, 0.97)
      const t = reduced ? 0 : (now - t0) / 1000
      const dark = theme.dark
      const tone: Rgb[] = [theme.c['--cat-1'], theme.c['--cat-2'], theme.c['--cat-3']]
      const coreCol = mix(theme.c['--cat-3'], theme.c['--gl-cyan'], 0.35)
      const { core: cc, shells: ss } = data.current
      const focus = hovered ?? brushed
      const on = (k: string | undefined | null) => !focus || k === focus
      let p = 0, v = 0, cv = 0
      const put = (q: Vec3, col: Rgb, size: number, a: number) => { pts.pos.set(q, p * 3); pts.col.set(col, p * 3); pts.size[p] = size; pts.alpha[p] = a; p++ }
      const seg = (a: Vec3, b: Vec3, ca: Rgb, cb: Rgb, al: number, bl = al) => { lines.pos.set(a, v); lines.pos.set(b, v + 3); v += 6; lines.col.set([...ca, al, ...cb, bl], cv); cv += 8 }
      // The core: a breathing lattice and its glow.
      const coreOn = on(cc.brush), breathe = 1 + 0.06 * Math.sin(t * 1.6)
      const spin = t * 0.25
      const at = lattice.map(([x, y, z]): Vec3 => [(x * Math.cos(spin) + z * Math.sin(spin)) * breathe, y * breathe, (-x * Math.sin(spin) + z * Math.cos(spin)) * breathe])
      put([0, 0, 0], coreCol, dark ? 150 : 70, cc.value == null ? 0.25 : dark ? (coreOn ? 0.5 : 0.18) : coreOn ? 0.35 : 0.12)
      const dotCol = dark ? coreCol : mix(coreCol, theme.c['--surface'], 0.2)
      for (const q of at) put(q, dotCol, dark ? 13 : 8, cc.value == null ? 0.3 : coreOn ? (dark ? 1 : 0.85) : 0.2)
      for (const [i, j] of coreLinks) seg(at[i], at[j], coreCol, coreCol, cc.value == null ? 0.08 : coreOn ? (dark ? 0.32 : 0.35) : 0.06)
      // The shells: a ring each (dashed when its count is unavailable), its dots turning on it, a spoke from each to the core.
      ss.forEach((s, i) => {
        const lit1 = on(s.brush), col = s.value == null ? theme.c['--muted'] : tone[i]
        const ringA = s.value == null ? 0.35 : lit1 ? (focus ? 0.95 : 0.55) : 0.1
        for (let k = 0; k < RING; k++) {
          if (s.value == null && k % 2) continue
          seg(shellPoint(i, (k / RING) * Math.PI * 2), shellPoint(i, ((k + 1) / RING) * Math.PI * 2), col, col, ringA * (dark ? 1 : 0.9))
        }
        const dots = shellDots(s.value), turn = t * (i % 2 ? -0.16 : 0.12) * (1 - i * 0.18)
        for (let k = 0; k < dots; k++) {
          const q = shellPoint(i, k * GOLDEN + i * 0.7 + turn)
          put(q, col, (dark ? 16 : 12) * (lit1 && focus ? 1.35 : 1), lit1 ? (dark ? 1.1 : 1) : 0.18)
          if (k % 2 === 0) { const d = Math.hypot(...q) || 1, inner: Vec3 = [(q[0] / d) * CORE_R, (q[1] / d) * CORE_R, (q[2] / d) * CORE_R]; seg(q, inner, col, coreCol, lit1 ? 0.16 : 0.03, 0) }
        }
      })
      pts.count = p; lines.count = v / 3
      if (dark && !stars) { stars = starfield(260, 1400, 3200, [theme.c['--gl-cyan'], theme.c['--gl-violet']], 'home'); for (let i = 0; i < stars.count; i++) stars.alpha[i] *= 2.4 }
      const f: Frame = {
        camera: cam, width: w, height: h, dpr, light: !dark, fog: [cam.dist - 170, cam.dist + 220],
        bg: dark ? { inner: mix(theme.c['--gl-space'], theme.c['--surface'], 0.75), outer: mix(theme.c['--gl-space'], theme.c['--surface'], 0.25), tint: scale(theme.c['--gl-violet'], 0.08) }
          : { inner: theme.c['--surface'], outer: mix(theme.c['--surface'], theme.c['--bg'], 0.8), tint: [0, 0, 0] },
        lines: [lines], points: [...(stars ? [stars] : []), { ...pts, sort: !dark }],
      }
      if (lit === null) lit = r.litRatio({ ...f, points: [{ ...pts, sort: !dark }] })
      r.render(f)
      // The overlay: the core's count, crisp.
      const o = lc.current, ctx = o?.getContext('2d')
      if (o && ctx) {
        if (o.width !== Math.round(w * dpr) || o.height !== Math.round(h * dpr)) { o.width = Math.round(w * dpr); o.height = Math.round(h * dpr) }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h)
        const vp = viewProjection(cam, w, h), q = project(vp, 0, 0, 0, w, h)
        if (q) {
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'
          ctx.font = '700 15px system-ui, -apple-system, "Segoe UI", sans-serif'
          const txt = cc.value == null ? '—' : cc.value.toLocaleString('en-US')
          ctx.lineWidth = 5; ctx.strokeStyle = rgba(dark ? theme.c['--gl-space'] : theme.c['--surface'], 0.92); ctx.strokeText(txt, q.x, q.y)
          ctx.fillStyle = rgba(theme.c['--text']); ctx.fillText(txt, q.x, q.y)
        }
      }
      ;(window as unknown as Win).__HOME_BRAIN_STATE__ = Object.freeze({ renderer: 'webgl-3d' as const, ready: true, lit_pixel_ratio: lit, core_points: n, shell_dots: data.current.shells.map((s) => shellDots(s.value)), brushed: focus })
    }
    raf = requestAnimationFrame(frame)

    // Brushing in: the page's brushed key (HomeBrush sets data-brush on its wrapper).
    const host = el.closest('.home-brush')
    const mo = host && typeof MutationObserver !== 'undefined' ? new MutationObserver(() => { brushed = host.getAttribute('data-brush'); dirty = true }) : null
    if (host) mo?.observe(host, { attributes: true, attributeFilter: ['data-brush'] })
    // Brushing out: the shell (or the core) under the pointer names its key, and the page brushes it.
    const shellAt = (x: number, y: number): number | 'core' | null => {
      const w = el.clientWidth, h = el.clientHeight, vp = viewProjection(cam, w, h)
      const o = project(vp, 0, 0, 0, w, h)
      let best: number | 'core' | null = null, bd = 9
      for (let i = 0; i < 3; i++) for (let k = 0; k < 72; k++) {
        const q = shellPoint(i, (k / 72) * Math.PI * 2), s = project(vp, q[0], q[1], q[2], w, h)
        if (s) { const d = Math.hypot(s.x - x, s.y - y); if (d < bd) { bd = d; best = i } }
      }
      if (best === null && o && Math.hypot(o.x - x, o.y - y) < (CORE_R * h) / (2 * Math.tan(0.45) * cam.dist) + 6) best = 'core'
      return best
    }
    const brushOut = (key: string | null) => {
      if (key === hovered) return
      hovered = key; dirty = true
      if (key) c.setAttribute('data-brush-for', key); else c.removeAttribute('data-brush-for')
      c.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    }
    const local = (e: PointerEvent) => { const b = c.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top } }
    const down = (e: PointerEvent) => { const q = local(e); drag = { ...q, moved: false, t: performance.now() }; vel.yaw = 0; lastInput = performance.now(); c.setPointerCapture?.(e.pointerId) }
    const move = (e: PointerEvent) => {
      const q = local(e)
      if (!drag) { const s = shellAt(q.x, q.y); brushOut(s === null ? null : keyOf(s)); c.style.cursor = s === null ? 'grab' : 'pointer'; return }
      const dx = q.x - drag.x, dy = q.y - drag.y
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
      if (!drag.moved) return
      cam.yaw -= dx * 0.008; cam.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, cam.pitch + dy * 0.006))
      vel.yaw = (-dx * 0.008) / Math.max(8, performance.now() - drag.t)
      drag.x = q.x; drag.y = q.y; drag.t = performance.now(); lastInput = performance.now(); dirty = true
    }
    const up = (e: PointerEvent) => { if (drag && performance.now() - drag.t > 80) vel.yaw = 0; drag = null; lastInput = performance.now(); c.releasePointerCapture?.(e.pointerId) }
    const leave = () => brushOut(null)
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up); c.addEventListener('pointerleave', leave)
    const lost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(raf); setRenderer('svg') }
    c.addEventListener('webglcontextlost', lost)
    const mqR = window.matchMedia?.('(prefers-reduced-motion: reduce)'), mqT = window.matchMedia?.('(prefers-color-scheme: light)')
    mqR?.addEventListener?.('change', readMotion); mqT?.addEventListener?.('change', readTheme_)
    document.addEventListener(PREFS_EVENT, readMotion); document.addEventListener(THEME_EVENT, readTheme_)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { dirty = true })
    ro?.observe(el)
    return () => {
      cancelAnimationFrame(raf); mo?.disconnect(); ro?.disconnect()
      c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up); c.removeEventListener('pointerleave', leave)
      c.removeEventListener('webglcontextlost', lost)
      mqR?.removeEventListener?.('change', readMotion); mqT?.removeEventListener?.('change', readTheme_)
      document.removeEventListener(PREFS_EVENT, readMotion); document.removeEventListener(THEME_EVENT, readTheme_)
      r.dispose()
    }
  }, [])

  return (
    <div className="hh-stage" ref={stage} data-renderer={renderer}>
      {children}
      <canvas ref={glc} className="hh-gl" role="img" aria-label={`${label}. Drag to turn the orbital brain.`} aria-hidden={renderer === 'webgl-3d' ? undefined : true} />
      <canvas ref={lc} className="hh-gl-labels" aria-hidden="true" />
    </div>
  )
}
