'use client'
// Spec 0066: /notebook's whole vault in 3D. Every markdown note is a glowing point and every [[wikilink]] or relative .md
// link a line (notebook-graph.ts parsed them on the server), laid out by the same seeded Barnes-Hut force layout and drawn
// by the same WebGL 1 renderer as /facts (webgl-graph-3d.ts; notebook-graph-3d.ts is the pure half). Each top-level folder
// is a cluster in its own colour, and its chip filters it in or out. Search names a note and the camera flies to it;
// pointing at a note lights it and its neighbours and dims the rest; a click picks it (its card says what it is and links
// to it) and a double-click opens it at /notebook/<path>. Drag to orbit, wheel to zoom; idle, the camera turns slowly.
// prefers-reduced-motion (or Reduced motion on /profile) settles the layout before the first frame and draws only on a
// change. With no notebook connected, or no WebGL, it says so plainly; nothing is made up.
import Link from 'next/link'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Network, Search } from 'lucide-react'
import type { NotebookGraph } from '@/lib/notebook-graph'
import { FOLDER_TONES, adjacency, filterGraph, folderLabel, layoutNotebook3D, noteHref, noteSize, searchNotes, toneSlot } from '@/lib/notebook-graph-3d'
import { PREFS_EVENT, THEME_EVENT, loadPrefs } from '@/lib/profile-prefs'
import {
  Graph3DRenderer, PITCH_MAX, ease, fitDistance, mix, pickRay, project, readTheme, rgba, scale, screenRay, starfield, viewProjection,
  type Camera, type Frame, type GlTheme, type LineBatch, type PointBatch, type Rgb,
} from '@/lib/webgl-graph-3d'

/** What the real-data harness reads: which renderer drew, whether the layout settled, and how much of the stage it lit. */
export interface NotebookGraphState {
  renderer: 'webgl-3d' | 'none'; ready: boolean; settled: boolean; nodes: number; edges: number; folders: number
  lit_pixel_ratio: number | null; nan_positions: number; selected: string | null
}
type Win = { __NOTEBOOK_GRAPH_STATE__?: NotebookGraphState }

const LABELS_MAX = 18

export function NotebookGraph3D({ graph, reason }: { graph: NotebookGraph | null; reason: string | null }) {
  if (!graph) {
    return (
      <section className="card nbg nbg-empty" data-testid="notebook-graph" data-state="empty" aria-labelledby="nbg-title">
        <h2 id="nbg-title"><Network size={18} aria-hidden="true" /> Notebook graph</h2>
        <p className="needs"><strong>No notebook is connected.</strong> {reason ?? 'The notebook cannot be read'}. Once a checkout of the notebook is
          where the app reads it (HUB_NOTEBOOK_DIR), every note and every link between notes is drawn here in 3D.</p>
      </section>
    )
  }
  if (!graph.nodes.length) {
    return (
      <section className="card nbg nbg-empty" data-testid="notebook-graph" data-state="empty" aria-labelledby="nbg-title">
        <h2 id="nbg-title"><Network size={18} aria-hidden="true" /> Notebook graph</h2>
        <p className="needs"><strong>The notebook holds no note yet.</strong> Each markdown note it gains is drawn here, linked by its wikilinks.</p>
      </section>
    )
  }
  return <NotebookGraphStage graph={graph} />
}

function NotebookGraphStage({ graph }: { graph: NotebookGraph }) {
  const stage = useRef<HTMLDivElement>(null)
  const glc = useRef<HTMLCanvasElement>(null)
  const lc = useRef<HTMLCanvasElement>(null)
  const [renderer, setRenderer] = useState<'pending' | 'webgl-3d' | 'none'>('pending')
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null)
  const folderIds = useMemo(() => graph.folders.map((f) => f.id), [graph])
  const tone = useMemo(() => new Map(folderIds.map((f, i) => [f, toneSlot(i)])), [folderIds])
  const keep = useMemo(() => (hidden.size ? new Set(folderIds.filter((f) => !hidden.has(f))) : null), [hidden, folderIds])
  const view = useMemo(() => filterGraph(graph, keep), [graph, keep])
  const hits = useMemo(() => searchNotes(view.nodes, q), [view, q])
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph])
  // What the drawing loop reads without restarting: the pick, and a note to fly to.
  const live = useRef<{ selected: string | null; fly: string | null }>({ selected: null, fly: null })
  live.current.selected = selected
  const fly = (id: string) => { setSelected(id); live.current.fly = id }

  useEffect(() => {
    const c = glc.current, el = stage.current
    if (!c || !el) return
    const r = Graph3DRenderer.create(c)
    if (!r) { setRenderer('none'); (window as unknown as Win).__NOTEBOOK_GRAPH_STATE__ = Object.freeze({ renderer: 'none' as const, ready: true, settled: false, nodes: view.nodes.length, edges: view.edges.length, folders: folderIds.length, lit_pixel_ratio: null, nan_positions: 0, selected: null }); return }
    setRenderer('webgl-3d')
    const nodes = view.nodes, n = nodes.length
    const index = new Map(nodes.map((x, i) => [x.id, i]))
    const pairs = view.edges.map((e) => [index.get(e.source)!, index.get(e.target)!] as const).filter(([a, b]) => a !== undefined && b !== undefined)
    const adj = adjacency(view.edges)
    const layout = layoutNotebook3D(nodes, view.edges, folderIds)
    const size = Float32Array.from(nodes.map((x) => noteSize(x.degree)))
    const radius = Float32Array.from(size, (s) => s * 0.3)
    // The labels: the busiest notes, always tried first.
    const busiest = nodes.map((x, i) => [i, x.degree] as const).sort((a, b) => b[1] - a[1]).slice(0, LABELS_MAX).map(([i]) => i)
    let theme: GlTheme = readTheme(el)
    let reduced = false
    let dirty = true, raf = 0, last = 0, lastInput = -1e9, lit: number | null = null, litSettled = false, stars: PointBatch | null = null
    let hovered = -1
    const readMotion = () => { reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || loadPrefs().motion === 'reduced'; if (reduced) layout.run(); dirty = true }
    const readTheme_ = () => { theme = readTheme(el); stars = null; dirty = true }
    readMotion()
    const cam: Camera = { yaw: 0.6, pitch: 0.32, dist: 900, tx: 0, ty: 0, tz: 0 }
    const goal = { tx: 0, ty: 0, tz: 0, dist: 0, zoom: 1 }
    let fitted = false
    const vel = { yaw: 0 }
    let drag: { x: number; y: number; moved: boolean; t: number } | null = null
    const pos = new Float32Array(n * 3)
    const pts: PointBatch = { pos: new Float32Array(n * 3), col: new Float32Array(n * 3), size: new Float32Array(n), alpha: new Float32Array(n), count: 0 }
    const lines: LineBatch = { pos: new Float32Array(pairs.length * 6), col: new Float32Array(pairs.length * 8), count: 0 }
    const refit = () => {
      const { c: cc, r: rr } = layout.extent(0.94)
      goal.tx = cc[0]; goal.ty = cc[1]; goal.tz = cc[2]
      goal.dist = fitDistance(rr, Math.max(1, el.clientWidth), Math.max(1, el.clientHeight), 1.04)
      if (!fitted) { cam.tx = goal.tx; cam.ty = goal.ty; cam.tz = goal.tz; cam.dist = goal.dist; fitted = true }
    }

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      const dt = last ? Math.min(100, now - last) : 16
      last = now
      let moving = false
      if (!layout.settled) {
        for (let k = 0; k < (n > 1200 ? 2 : 4) && !layout.settled; k++) layout.tick()
        if (layout.ticks % 20 === 0 || layout.settled) refit()
        moving = true
      } else if (!fitted) refit()
      const want = live.current.fly
      if (want !== null) {
        const i = index.get(want)
        live.current.fly = null
        if (i !== undefined) { goal.tx = layout.x[i]; goal.ty = layout.y[i]; goal.tz = layout.z[i]; goal.zoom = 0.38; lastInput = now }
      }
      const k = reduced ? 1 : ease(dt, 0.02)
      for (const key of ['tx', 'ty', 'tz'] as const) { const d = goal[key] - cam[key]; if (Math.abs(d) > 0.05) { cam[key] += d * k; moving = true } }
      const wantDist = goal.dist * goal.zoom
      if (Math.abs(wantDist - cam.dist) > 0.5) { cam.dist += (wantDist - cam.dist) * k; moving = true }
      if (!drag && Math.abs(vel.yaw) > 1e-5) { cam.yaw += vel.yaw * dt; vel.yaw *= Math.pow(0.05, dt / 1000); moving = true }
      if (!reduced && !drag && hovered < 0 && now - lastInput > 2500) { cam.yaw += dt * 0.00008; moving = true }
      if (!moving && !dirty) return
      dirty = false
      const w = Math.max(1, el.clientWidth), h = Math.max(1, el.clientHeight)
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const dark = theme.dark
      const sel = live.current.selected !== null ? index.get(live.current.selected) ?? -1 : -1
      const focus = hovered >= 0 ? hovered : sel
      const near = focus >= 0 ? adj.get(nodes[focus].id) ?? new Set<string>() : null
      const tones: Rgb[] = FOLDER_TONES.map((t) => (t === '--muted' ? theme.c['--muted'] : theme.c[t]))
      let nan = 0
      for (let i = 0; i < n; i++) {
        const x = layout.x[i], y = layout.y[i], z = layout.z[i]
        if (!Number.isFinite(x + y + z)) nan++
        pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z
        const on = !near || i === focus || near.has(nodes[i].id)
        const col = tones[tone.get(nodes[i].folder) ?? 0]
        pts.pos.set([x, y, z], i * 3)
        pts.col.set(dark ? col : mix(col, theme.c['--text'], 0.15), i * 3)
        pts.size[i] = size[i] * (i === focus ? 1.7 : 1) * (dark ? 1 : 0.85)
        pts.alpha[i] = on ? (dark ? 1 : 0.95) : 0.12
      }
      pts.count = n
      let v = 0, cv = 0
      for (const [a, b] of pairs) {
        const on = !near || a === focus || b === focus
        const ca = tones[tone.get(nodes[a].folder) ?? 0], cb = tones[tone.get(nodes[b].folder) ?? 0]
        const al = near ? (on ? 0.85 : 0.03) : dark ? 0.22 : 0.3
        lines.pos.set([pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]], v); v += 6
        lines.col.set([...ca, al, ...cb, al], cv); cv += 8
      }
      lines.count = v / 3
      if (dark && !stars) stars = starfield(220, 2400, 5200, [theme.c['--gl-cyan'], theme.c['--gl-violet']], 'notebook')
      const f: Frame = {
        camera: cam, width: w, height: h, dpr, light: !dark, fog: [cam.dist * 0.6, cam.dist * 2.2],
        bg: dark ? { inner: mix(theme.c['--gl-space'], theme.c['--surface'], 0.7), outer: mix(theme.c['--gl-space'], theme.c['--surface'], 0.2), tint: scale(theme.c['--gl-violet'], 0.07) }
          : { inner: theme.c['--surface'], outer: mix(theme.c['--surface'], theme.c['--bg'], 0.8), tint: [0, 0, 0] },
        lines: [lines], points: [...(stars ? [stars] : []), { ...pts, sort: !dark }],
      }
      if (lit === null || (!litSettled && layout.settled)) { lit = r.litRatio({ ...f, points: [{ ...pts, sort: !dark }] }); litSettled = layout.settled }
      r.render(f)
      // The labels, crisp on the 2D canvas over the stage: the focus, its neighbours and the busiest notes, never overlapping.
      const o = lc.current, ctx = o?.getContext('2d')
      if (o && ctx) {
        if (o.width !== Math.round(w * dpr) || o.height !== Math.round(h * dpr)) { o.width = Math.round(w * dpr); o.height = Math.round(h * dpr) }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h)
        const vp = viewProjection(cam, w, h)
        const want: number[] = []
        if (focus >= 0) { want.push(focus); for (const id of near ?? []) { const j = index.get(id); if (j !== undefined) want.push(j) } }
        for (const i of busiest) if (!near) want.push(i)
        const boxes: [number, number, number, number][] = []
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'
        for (const i of want.slice(0, LABELS_MAX + 8)) {
          const p = project(vp, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2], w, h)
          if (!p || p.x < 0 || p.y < 0 || p.x > w || p.y > h) continue
          const big = i === focus
          ctx.font = `${big ? 700 : 600} ${big ? 13 : 11.5}px system-ui, -apple-system, "Segoe UI", sans-serif`
          const t = nodes[i].label.length > 42 ? `${nodes[i].label.slice(0, 41)}…` : nodes[i].label
          const tw = ctx.measureText(t).width, y = p.y - 14
          const box: [number, number, number, number] = [p.x - tw / 2 - 3, y - 8, p.x + tw / 2 + 3, y + 8]
          if (!big && boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue
          boxes.push(box)
          ctx.lineWidth = 4; ctx.strokeStyle = rgba(dark ? theme.c['--gl-space'] : theme.c['--surface'], 0.9); ctx.strokeText(t, p.x, y)
          ctx.fillStyle = rgba(theme.c['--text'], big || !near ? 1 : 0.85); ctx.fillText(t, p.x, y)
        }
      }
      ;(window as unknown as Win).__NOTEBOOK_GRAPH_STATE__ = Object.freeze({ renderer: 'webgl-3d' as const, ready: true, settled: layout.settled, nodes: n, edges: pairs.length, folders: folderIds.length, lit_pixel_ratio: lit, nan_positions: nan, selected: live.current.selected })
    }
    raf = requestAnimationFrame(frame)

    const local = (e: PointerEvent | MouseEvent) => { const b = c.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top } }
    const pick = (x: number, y: number) => pickRay(screenRay(cam, el.clientWidth, el.clientHeight, x, y), pos, radius, el.clientHeight, 5)
    const down = (e: PointerEvent) => { const q_ = local(e); drag = { ...q_, moved: false, t: performance.now() }; vel.yaw = 0; lastInput = performance.now(); c.setPointerCapture?.(e.pointerId) }
    const move = (e: PointerEvent) => {
      const p = local(e)
      if (!drag) {
        const i = pick(p.x, p.y)
        if (i !== hovered) { hovered = i; dirty = true; c.style.cursor = i >= 0 ? 'pointer' : 'grab'; setHover(i >= 0 ? { id: nodes[i].id, x: p.x, y: p.y } : null) }
        return
      }
      const dx = p.x - drag.x, dy = p.y - drag.y
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
      if (!drag.moved) return
      cam.yaw -= dx * 0.007; cam.pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, cam.pitch + dy * 0.005))
      vel.yaw = (-dx * 0.007) / Math.max(8, performance.now() - drag.t)
      drag.x = p.x; drag.y = p.y; drag.t = performance.now(); lastInput = performance.now(); dirty = true
    }
    const up = (e: PointerEvent) => {
      if (drag && !drag.moved) { const p = local(e), i = pick(p.x, p.y); setSelected(i >= 0 ? nodes[i].id : null); dirty = true }
      if (drag && performance.now() - drag.t > 80) vel.yaw = 0
      drag = null; lastInput = performance.now(); c.releasePointerCapture?.(e.pointerId)
    }
    const dbl = (e: MouseEvent) => { const p = local(e), i = pick(p.x, p.y); if (i >= 0) window.location.assign(noteHref(nodes[i].path)) }
    const leave = () => { if (hovered >= 0) { hovered = -1; dirty = true; setHover(null) } }
    const wheel = (e: WheelEvent) => { e.preventDefault(); goal.zoom = Math.max(0.12, Math.min(3, goal.zoom * Math.exp(e.deltaY * 0.0012))); lastInput = performance.now(); dirty = true }
    c.addEventListener('pointerdown', down); c.addEventListener('pointermove', move); c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up)
    c.addEventListener('pointerleave', leave); c.addEventListener('dblclick', dbl); c.addEventListener('wheel', wheel, { passive: false })
    const lost = (e: Event) => { e.preventDefault(); cancelAnimationFrame(raf); setRenderer('none') }
    c.addEventListener('webglcontextlost', lost)
    const mqR = window.matchMedia?.('(prefers-reduced-motion: reduce)'), mqT = window.matchMedia?.('(prefers-color-scheme: light)')
    mqR?.addEventListener?.('change', readMotion); mqT?.addEventListener?.('change', readTheme_)
    document.addEventListener(PREFS_EVENT, readMotion); document.addEventListener(THEME_EVENT, readTheme_)
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { dirty = true })
    ro?.observe(el)
    return () => {
      cancelAnimationFrame(raf); ro?.disconnect()
      c.removeEventListener('pointerdown', down); c.removeEventListener('pointermove', move); c.removeEventListener('pointerup', up); c.removeEventListener('pointercancel', up)
      c.removeEventListener('pointerleave', leave); c.removeEventListener('dblclick', dbl); c.removeEventListener('wheel', wheel); c.removeEventListener('webglcontextlost', lost)
      mqR?.removeEventListener?.('change', readMotion); mqT?.removeEventListener?.('change', readTheme_)
      document.removeEventListener(PREFS_EVENT, readMotion); document.removeEventListener(THEME_EVENT, readTheme_)
      r.dispose()
    }
  }, [view, folderIds, tone])

  const sel = selected ? byId.get(selected) ?? null : null
  const hov = hover ? byId.get(hover.id) ?? null : null
  const toggle = (f: string) => setHidden((h) => { const s = new Set(h); if (s.has(f)) s.delete(f); else s.add(f); return s.size >= folderIds.length ? new Set() : s })
  return (
    <section className="card nbg" data-testid="notebook-graph" data-state="graph" data-renderer={renderer === 'pending' ? 'svg' : renderer}
      data-nodes={graph.nodes.length} data-edges={graph.edges.length} aria-labelledby="nbg-title">
      <div className="nbg-head">
        <h2 id="nbg-title"><Network size={18} aria-hidden="true" /> Notebook graph</h2>
        <p className="muted small">
          <strong>{graph.nodes.length.toLocaleString('en-US')}</strong> notes{graph.truncated ? ' (the first read; more exist)' : ''},{' '}
          <strong>{graph.edges.length.toLocaleString('en-US')}</strong> links between them{graph.unresolved ? `, ${graph.unresolved.toLocaleString('en-US')} links to no note` : ''}.
          Drag to turn, wheel to zoom, double-click a note to open it.
        </p>
      </div>
      <div className="nbg-tools">
        <div className="nbg-search" role="search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={q} placeholder="Find a note and fly to it" aria-label="Find a note in the graph" aria-controls="nbg-hits"
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) { fly(hits[0].id); setQ('') } if (e.key === 'Escape') setQ('') }} />
          {q && (
            <ul id="nbg-hits" className="nbg-hits" role="listbox" aria-label="Matching notes">
              {hits.map((h) => (
                <li key={h.id} role="option" aria-selected={false}>
                  <button type="button" onClick={() => { fly(h.id); setQ('') }}><span className={`nbg-sw t${tone.get(h.folder) ?? 0}`} aria-hidden="true" />{h.label}<small className="muted">{h.path}</small></button>
                </li>
              ))}
              {!hits.length && <li className="muted small">No note matches.</li>}
            </ul>
          )}
        </div>
        <div className="nbg-chips" role="group" aria-label="Folders shown">
          {graph.folders.map((f) => (
            <button key={f.id} type="button" className="nbg-chip" aria-pressed={!hidden.has(f.id)} onClick={() => toggle(f.id)} title={`${folderLabel(f.id)}: ${f.notes} notes`}>
              <span className={`nbg-sw t${tone.get(f.id) ?? 0}`} aria-hidden="true" />{folderLabel(f.id)} <small>{f.notes}</small>
            </button>
          ))}
        </div>
      </div>
      <div className="nbg-body">
        <div className="nbg-stage" ref={stage} data-renderer={renderer === 'pending' ? 'svg' : renderer}>
          <canvas ref={glc} className="nbg-gl" role="img" aria-label={`${view.nodes.length} notes and ${view.edges.length} links in 3D, coloured by folder`} />
          <canvas ref={lc} className="nbg-labels" aria-hidden="true" />
          {renderer === 'none' && <p className="needs nbg-nogl"><strong>This browser gives no WebGL.</strong> The notes are listed in the folders below.</p>}
          {hov && hover && <div className="nbg-tip" style={{ left: hover.x + 12, top: hover.y + 12 }} role="status"><strong>{hov.label}</strong><small>{hov.path} · {hov.degree} links</small></div>}
        </div>
        <aside className="nbg-card" aria-live="polite" aria-label="Picked note">
          {sel ? (
            <>
              <span className="muted small"><span className={`nbg-sw t${tone.get(sel.folder) ?? 0}`} aria-hidden="true" />{folderLabel(sel.folder)}</span>
              <h3>{sel.label}</h3>
              <p className="muted small nbg-path">{sel.path}</p>
              <p className="small"><strong>{sel.degree}</strong> links</p>
              {sel.tags.length > 0 && <p className="nbg-tags">{sel.tags.map((t) => <span key={t} className="pill">{t}</span>)}</p>}
              <Link className="btn primary sm" href={noteHref(sel.path)}>Open note</Link>
            </>
          ) : <p className="muted small">Point at a note to light its links; click one to pick it, or find it by name.</p>}
        </aside>
      </div>
    </section>
  )
}
