#!/usr/bin/env node
// The real-data harness's browser half (spec 0051), run by scripts/realdata_visual_harness.py with one argument, a JSON
// file naming the app's address, the sealed session cookie, the routes, the viewports, the output folder and where to
// write the results. For each viewport and route it opens the page signed in and does nothing else: no click (but spec
// 0064's brain switch, below), no tab switch, no scroll. It waits for the network to settle (and on /facts for the canvas's layout to settle), takes a
// PNG of the first screen and one of the whole page and reads what the page showed. Spec 0062: it also reads each
// page's layout (its breadcrumbs and h1), whether named elements (data-testid) are on the first screen, the c1 egress
// badges, and, given a baseline folder of an earlier run, how much of each first screen changed (first_screen_delta,
// measured in the browser's own canvas: no image library). Spec 0063: it also reads which renderer drew each page's
// [data-renderer] stages, and on /facts the 3D view's own state (window.__FACTS_GRAPH_STATE__: the renderer, and how
// much of the stage the graph's own WebGL pixels lit). Spec 0064: /runs'
// loop definition cards are counted by [data-loop-graph] (an older build without it falls back to `.gc-list > li`, and
// says so in loop_definition_cards_source); each page's [data-stamp] states and its org chart ([data-org-nodes],
// [data-org-node]) are read; with cfg.brain, one extra /facts capture per viewport (`<viewport>-facts-brain.png`, route
// key /facts#brain) clicks the toolbar's Fibonacci Brain switch, the only click the harness makes, and reads the view
// it shows ([data-graph-mode], the switch's aria-pressed, and the 2D stage's lit share); cfg.phase names the run
// ("empty-workbench", or "recorded-run" for /runs/<id> after the harness seeds one run) and cfg.shot_names a route's
// PNG name. Spec 0066: each page's Pin toggle, the Systems × Agents map's counts on /, the studio's cards on /studio and
// /notebook's graph card (its state, and when it draws the vault, window.__NOTEBOOK_GRAPH_STATE__ once its layout settles);
// / has no WebGL hero any more. Spec 0068: each page's page-level breadcrumb trails (page_trails) and sideways scroll
// (overflow_x); cfg.route_keys names a route's result by a key in place of its path (a real notebook folder or note).
// Spec 0070: read0070() reads each page's first-screen and backlog-item numbers, and on a desktop's /facts, after both
// PNGs, the pointer is moved onto the 3D stage's probe hub (no click) and the hovered page photographed (`-hover.png`).
// Spec 0071: read0071() reads /'s ask card, /agents' roster and /agents/[agent]'s stat sheet, sessions and fleet.
// Spec 0072: read0072() reads /runs' recorded beats, /facts' dock beats and the Compiled Wiki (counts and flags only);
// on /runs the pick-up sprite's tile is read twice, a hop apart, to see it move; /facts#wiki waits for the wiki to open;
// the brain capture also reads its clusters' bubbles and orreries (window.__FACTS_BRAIN_STATE__).
// Spec 0073: read0073() reads / 's first screen and ask questions, /facts' dock panels, /harness' hop pointer and /runs'
// night-shift footer; with cfg.dictionary_audit, /dictionary's capture ends with its seeded random-sample audit
// (dictionaryAudit: the API's 1:1 counts, every rendered card of each visited page, and each sampled card animating).
// Spec 0074: read0074() reads what each beat really shows, not whether it is in the DOM: an element counts as drawn only
// when it and every ancestor are displayed and visible, its box is not empty and it lies across the viewport's width,
// and as on the first screen only when its box is also within the viewport's height (/facts' dock beats, its beats under
// the graph, /runs' sorter costs, forks, search route, stepper and metric strip, box terminal lines and the night shift's
// footer). Counts and flags only.
// Spec 0079: readBeats79() reads /facts' dock local graph's dotted ring line and yellow active marker as drawn and the
// live log's agent message lines; /facts' 3D yaw is read twice, cfg.spin_wait_ms apart, to see the self-turn advance.
// Playwright is not a dependency of this repository: it is loaded from --playwright-module, or found under
// Node's global root (`npm root -g`), as a tool like psql is.
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'

const cfg = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const require = createRequire(import.meta.url)
const EMPTY = ['Nothing here.', 'No run yet.', 'None to show.', 'Not connected', 'No fact', 'No task', 'No agent']
const FACTS_SETTLE_MS = 30000

// --- IA v3 visual density QA gate (UX-01..UX-05) -----------------------------------------------------------------------
// ux-gate:begin
// Pure checks over raw numbers read in the browser (readUx, below), so they run in Node and in the unit tests alone.
//   UX-01 no wall of text: a prose block outside markdown and chat holds at most 45 words.
//   UX-02 first screen: the page's h1 and every element the route names are on the first screen.
//   UX-03 no sideways scroll: the page's horizontal overflow is 0.
//   UX-04 calm KPIs: at most 4 KPI tiles on a row, each subtitle at most 16 words.
//   UX-05 honest absence: a page that says it is not connected lists no record.
const UX_LIMITS = { prose_words: 45, kpi_per_row: 4, kpi_subtitle_words: 16, row_tolerance_px: 6 }

function uxWords(text) {
  const t = String(text ?? '').trim()
  return t === '' ? 0 : t.split(/\s+/).length
}

/** blocks: [{ words, sample?, markdown? }] -> the blocks over the limit; markdown and chat prose is exempt. */
function uxProse(blocks, max = UX_LIMITS.prose_words) {
  const violations = (blocks ?? []).filter((b) => !b.markdown && Number(b.words) > max)
    .map((b) => ({ words: Number(b.words), sample: String(b.sample ?? '').slice(0, 60) }))
  return { id: 'UX-01', ok: violations.length === 0, violations }
}

/** h1First: whether the h1 is on the first screen (null: the page has none); named: { id: bool|null }. */
function uxFirstScreen(h1First, named = {}) {
  const violations = []
  if (h1First !== true) violations.push({ what: 'h1', reason: h1First === null ? 'missing' : 'below the first screen' })
  for (const [id, on] of Object.entries(named ?? {})) if (on !== true) violations.push({ what: id, reason: on === null ? 'missing' : 'below the first screen' })
  return { id: 'UX-02', ok: violations.length === 0, violations }
}

function uxOverflow(overflowX) {
  const n = Number(overflowX)
  return { id: 'UX-03', ok: n === 0, violations: n === 0 ? [] : [{ overflow_x: n }] }
}

/** tiles: [{ top, subtitle_words }] -> rows are tiles whose tops are within the tolerance of the row's first tile. */
function uxKpis(tiles, o = UX_LIMITS) {
  const violations = []
  const rows = []
  for (const t of [...(tiles ?? [])].sort((a, b) => a.top - b.top)) {
    const row = rows.find((r) => Math.abs(r.top - t.top) <= o.row_tolerance_px)
    if (row) row.count += 1
    else rows.push({ top: t.top, count: 1 })
    if (Number(t.subtitle_words) > o.kpi_subtitle_words) violations.push({ what: 'subtitle', words: Number(t.subtitle_words), top: t.top })
  }
  for (const r of rows) if (r.count > o.kpi_per_row) violations.push({ what: 'row', tiles: r.count, top: r.top })
  return { id: 'UX-04', ok: violations.length === 0, violations }
}

/** degraded: the page says it is not connected / signed out; records: how many record rows it lists anyway. */
function uxAbsence(degraded, records) {
  const bad = degraded === true && Number(records) > 0
  return { id: 'UX-05', ok: !bad, violations: bad ? [{ records: Number(records) }] : [] }
}

/** raw is readUx's answer; the five checks and whether all pass. */
function uxGate(raw) {
  const checks = [
    uxProse(raw.prose), uxFirstScreen(raw.h1_first_screen, raw.named_first_screen), uxOverflow(raw.overflow_x),
    uxKpis(raw.kpis), uxAbsence(raw.degraded, raw.records),
  ]
  return { ok: checks.every((c) => c.ok), checks: Object.fromEntries(checks.map((c) => [c.id, { ok: c.ok, violations: c.violations }])) }
}
// ux-gate:end

/** In the browser: the raw numbers the gate judges. Prose is counted per paragraph or list item, never for markdown or chat. */
function readUx(named) {
  const all = (s) => [...document.querySelectorAll(s)]
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const onFirst = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 0 && r.height > 0 }
  const words = (t) => { const x = (t ?? '').trim(); return x === '' ? 0 : x.split(/\s+/).length }
  const exempt = '[data-markdown], [data-chat], .markdown, .md, .tkr-stream, .chw-stream, pre, code, nav, table, button, [role="tablist"]'
  const prose = all('main p, main li, main dd, main figcaption').filter(visible)
    .filter((el) => !el.querySelector('p, li, ul, ol, div'))
    .map((el) => ({ words: words(el.innerText), sample: (el.innerText ?? '').trim().slice(0, 60), markdown: !!el.closest(exempt) }))
  const h1 = all('main h1').find(visible)
  const kpis = all('[data-kpi]').filter(visible).map((el) => ({
    top: Math.round(el.getBoundingClientRect().top + scrollY),
    subtitle_words: words(el.querySelector('[data-kpi-subtitle]')?.innerText),
  }))
  const degraded = !!document.querySelector('[data-testid="knowledge-degraded"]') || all('main .needs').some((n) => /not connected|signed out/i.test(n.innerText))
  const records = all('main li').filter(visible).filter((li) => !li.closest('nav, [aria-label="Breadcrumb"]')).length
  return {
    prose, kpis, degraded, records,
    h1_first_screen: h1 ? onFirst(h1) : null,
    named_first_screen: Object.fromEntries(named.map((id) => { const el = document.querySelector(`[data-testid="${id}"]`); return [id, el ? onFirst(el) : null] })),
    overflow_x: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
  }
}

function loadPlaywright() {
  const tries = []
  if (cfg.playwright_module) tries.push(cfg.playwright_module)
  tries.push('playwright-core', 'playwright')
  let root = ''
  try { root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim() } catch { /* no npm */ }
  if (root) for (const p of ['playwright-core', 'playwright', '@playwright/cli/node_modules/playwright-core', '@playwright/test/node_modules/playwright-core']) tries.push(path.join(root, p))
  for (const t of tries) {
    try { return { pw: require(t), from: t.startsWith('/') ? path.basename(t) : t } } catch { /* next */ }
  }
  throw new Error('no playwright-core: pass --playwright-module, or `npm install -g playwright-core`')
}

/** Playwright's own browser if it is installed, else the newest chrome-headless-shell (or Chromium) in its cache. */
function chromiumPath(pw) {
  if (cfg.chromium) return cfg.chromium
  try { const p = pw.chromium.executablePath(); if (p && existsSync(p)) return undefined } catch { /* not installed */ }
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || (process.platform === 'darwin' ? path.join(homedir(), 'Library/Caches/ms-playwright') : path.join(homedir(), '.cache/ms-playwright'))
  if (!existsSync(cache)) return undefined
  const rev = (d) => Number(d.split('-').pop()) || 0
  for (const prefix of ['chromium_headless_shell-', 'chromium-']) {
    for (const dir of readdirSync(cache).filter((d) => d.startsWith(prefix)).sort((a, b) => rev(b) - rev(a))) {
      for (const sub of readdirSync(path.join(cache, dir))) {
        for (const exe of ['chrome-headless-shell', 'chrome', 'Chromium.app/Contents/MacOS/Chromium', 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing']) {
          const p = path.join(cache, dir, sub, exe)
          if (existsSync(p)) return p
        }
      }
    }
  }
  return undefined
}

/** What the page shows, read in the page; no click. `testids`: the data-testid values whose first-screen place is read. */
function readPage([empty, testids]) {
  const text = document.body?.innerText ?? ''
  const css = getComputedStyle(document.documentElement)
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const firstScreen = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 0 && r.height > 0 }
  const all = (s) => [...document.querySelectorAll(s)]
  // Spec 0064: a loop definition card is a [data-loop-graph]; a build from before it has only GraphCatalog's list items.
  const loopSel = document.querySelector('[data-loop-graph]') ? '[data-loop-graph]' : '.gc-list > li'
  const org = document.querySelector('[data-org-nodes]')
  return {
    title: document.title,
    h1: all('h1').map((h) => h.innerText.trim()).filter(Boolean).slice(0, 3),
    theme_bg: css.getPropertyValue('--bg').trim(),
    text_chars: text.length,
    doc_height: document.documentElement.scrollHeight,
    empty_states: empty.filter((p) => text.includes(p)),
    needs_notes: all('.needs').filter(visible).map((n) => n.innerText.trim().slice(0, 160)).slice(0, 12),
    canvases: all('canvas').filter(visible).length,
    first_canvas_top: (() => { const c = all('canvas').find(visible); return c ? Math.round(c.getBoundingClientRect().top) : null })(),
    svgs_first_screen: all('main svg, #main svg, [role="main"] svg').filter(firstScreen).filter((s) => s.getBoundingClientRect().width >= 48).length,
    images_first_screen: all('img').filter(firstScreen).length,
    table_rows: all('tbody tr').length,
    // Spec 0062: a card is a .card or one loop definition's card on /runs. Spec 0064: counted by [data-loop-graph].
    cards: all(`.card, ${loopSel}`).filter(visible).length,
    cards_first_screen: all(`.card, ${loopSel}`).filter(firstScreen).length,
    loop_definition_cards: all(loopSel).filter(visible).length,
    loop_definition_cards_source: loopSel === '[data-loop-graph]' ? 'data-loop-graph' : 'gc-list-fallback',
    loop_graphs: all('[data-loop-graph]').map((el) => el.getAttribute('data-loop-graph')),
    // Spec 0064: the verified stamps' states and the org chart (its node count, and the nodes it drew).
    stamps: all('[data-stamp]').map((el) => el.getAttribute('data-stamp')),
    org_chart: org ? { nodes: Number(org.getAttribute('data-org-nodes')), edges: Number(org.getAttribute('data-org-edges')), drawn_nodes: all('[data-org-node]').length } : null,
    // Spec 0062 (UI-LAYOUT): the shell's one breadcrumb and the page's one h1, laid out as flex.
    breadcrumbs: all('nav[aria-label="Breadcrumb"]').filter(visible).length,
    h1_count: all('main h1').filter(visible).length,
    h1_display: all('main h1').filter(visible).map((h) => getComputedStyle(h).display),
    // Spec 0068 (UI-LAYOUT): a page-level trail beside the shell's breadcrumb (a line in main that starts with a "Hub"
    // or "Central Hub" link followed by " / "), and how far the page scrolls sideways.
    page_trails: all('main p, main div, main nav, main ol').filter(visible).filter((el) => !el.closest('nav[aria-label="Breadcrumb"]')).filter((el) => {
      const a = el.querySelector(':scope > a, :scope > li > a, :scope > span > a')
      return !!a && /^(Central )?Hub$/.test(a.innerText.trim()) && /^\s*(Central )?Hub\s*\//.test(el.innerText)
    }).length,
    overflow_x: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    // Spec 0076 (screen-fit): how far main stops short of the window's right edge (a capped column leaves a blank band
    // on a wide screen) and its width; null when the page has no main.
    main_fit: (() => { const m = document.querySelector('main'); if (!m) return null; const b = m.getBoundingClientRect(); return { right_gap: Math.round(document.documentElement.clientWidth - b.right), width: Math.round(b.width) } })(),
    testids_first_screen: Object.fromEntries(testids.map((id) => {
      const el = document.querySelector(`[data-testid="${id}"]`)
      if (!el) return [id, null]
      const r = el.getBoundingClientRect()
      return [id, { first_screen: firstScreen(el) && r.top >= 0 && r.bottom <= innerHeight + 1, top: Math.round(r.top), bottom: Math.round(r.bottom), text: el.innerText.trim().slice(0, 80) }]
    })),
    egress_badges: all('[data-c1-egress]').filter(visible).map((b) => ({
      status: b.dataset.c1Egress, kind: b.closest('[data-kind]')?.dataset.kind ?? (b.closest('[data-paperclip]') ? 'paperclip' : null),
    })),
    links: all('a[href]').length,
    buttons_first_screen: all('button').filter(firstScreen).length,
    nav_current: all('[aria-current="page"]').map((a) => a.getAttribute('href')).filter(Boolean),
    // Spec 0063: which renderer drew each visible stage (webgl-3d, canvas-2d or the server's svg).
    renderers: all('[data-renderer]').filter(visible).map((el) => el.getAttribute('data-renderer')),
    // Spec 0066: the top bar's Pin toggle, the Systems × Agents map, the studio and the notebook's graph card.
    pin_toggle: !!document.querySelector('[data-testid="pin-toggle"]'),
    systems_map: (() => { const m = document.querySelector('[data-testid="home-systems-map"]'); return m ? { agents: Number(m.getAttribute('data-agents')), systems: Number(m.getAttribute('data-systems')), edges: Number(m.getAttribute('data-edges')), pulse: m.getAttribute('data-pulse') } : null })(),
    studio: (() => { const st = document.querySelector('[data-testid="studio"]'); return st ? { cards: Number(st.getAttribute('data-cards')), preset: st.getAttribute('data-preset') } : null })(),
    notebook_graph: (() => { const g = document.querySelector('[data-testid="notebook-graph"]'); return g ? { state: g.getAttribute('data-state'), nodes: Number(g.getAttribute('data-nodes') ?? 0), edges: Number(g.getAttribute('data-edges') ?? 0) } : null })(),
  }
}

/** Spec 0070: what the first screens and the closed backlog items need, read in the page with no click: /work's Program
 *  Backlog (where it starts, its counts, its view and its rows) and its idle deck; /'s backlog card, the overnight and
 *  milestone cards' clipped items and whether the Systems × Agents line is cut; /facts' stage, dock and folded filters;
 *  /runs' idle deck and the first loop card; /agents' walking bots and any scene saying "standing by" twice; /harness'
 *  hopping tag against every label (in graph units, from the attributes, so its drop-in animation does not move it);
 *  /dictionary's cards, their smallest text and any that fell back to a static concept picture. */
function read0070() {
  const vh = innerHeight
  const q = (s) => document.querySelector(s)
  const all = (s) => [...document.querySelectorAll(s)]
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height) } }
  const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' }
  const out = {}
  const bl = q('[data-testid="work-backlog"]')
  if (bl) {
    const rows = [...bl.querySelectorAll('tbody tr')]
    out.work_backlog = { ...box(bl), kpis: box(bl.querySelector('.bl-kpis')), connected: !!bl.querySelector('.bl-kpis'), view: bl.getAttribute('data-view'),
      rows: rows.length, first_bucket: rows[0] ? (rows[0].className.match(/\bb-(\w+)/) ?? [])[1] ?? null : null,
      rows_on_first_screen: rows.filter((r) => { const b = r.getBoundingClientRect(); return b.top >= 0 && b.bottom <= vh }).length }
    const deck = q('[data-deck="work"]')
    out.work_deck = deck ? { ...box(deck), compact: deck.getAttribute('data-compact') === 'true', events: Number(deck.getAttribute('data-events')) } : null
  }
  const hb = q('[data-testid="home-backlog"]')
  if (hb) out.home_backlog = { ...box(hb), connected: hb.getAttribute('data-connected') === 'true', total: Number(hb.getAttribute('data-total') ?? 0), done: Number(hb.getAttribute('data-done') ?? 0) }
  const clipped = (sel) => {
    const c = q(sel)
    if (!c) return null
    const cr = c.getBoundingClientRect()
    let n = 0
    for (const el of c.querySelectorAll('li')) { const r = el.getBoundingClientRect(); if (r.width && (r.right > cr.right + 1 || r.left < cr.left - 1)) n++ }
    for (const el of c.querySelectorAll('ul, ol')) if (el.scrollWidth > el.clientWidth + 1) n++
    return n
  }
  if (q('[data-testid="home-changed-overnight"]')) out.home_clipped = { overnight: clipped('[data-testid="home-changed-overnight"] .xr-card'), milestones: clipped('[data-testid="home-milestones"] .xr-card') }
  const why = q('.sam-why')
  if (why) out.sam_why_truncated = why.scrollWidth > why.clientWidth + 1
  const dock = q('[data-testid="facts-xr-dock"]')
  if (dock) out.facts_first_screen = { dock: box(dock), stage: box(q('.lkg-stage')), toggle_visible: shown(q('.lkg-filter-toggle')), pills_visible: shown(q('.lkg-pills')),
    waffle_live: Number(q('[data-testid="facts-xr-waffle"]')?.getAttribute('data-waffle-live') ?? 0), dock_source: dock.getAttribute('data-dock-source') }
  const rd = q('[data-deck="runs"]')
  if (rd) out.runs_first_screen = { deck: box(rd), idle: rd.getAttribute('data-idle') === 'true', sorter: box(q('[data-testid="runs-verdict-sorter"]')),
    start_run: box(q('.run-control')), first_loop_card: box(q('[data-loop-graph]')) }
  const aw = q('.xr-atwork-card')
  if (aw) out.agents_at_work = { working: Number(aw.getAttribute('data-working')), lanes: Number(aw.getAttribute('data-lanes')), walking: aw.querySelectorAll('.xr-bot.walking').length,
    bots: aw.querySelectorAll('.xr-bot').length, standing_by_dupes: all('.xr-scene').filter((s) => (s.innerText.match(/standing by/gi) ?? []).length > 1).length }
  const hop = q('[data-topo-hop]')
  if (q('[data-testid="harness-topology"]')) {
    let overlaps = null
    const pill = hop?.querySelector('rect.topo-hop-pill')
    const m = /translate\(([-\d.e]+)[ ,]+([-\d.e]+)\)\s*scale\(([-\d.e]+)\)/.exec(hop?.getAttribute('transform') ?? '')
    if (pill && m) {
      const [tx, ty, k] = [Number(m[1]), Number(m[2]), Number(m[3])]
      overlaps = 0  // a count only: the covered labels' text is never recorded
      const a = { x: tx + Number(pill.getAttribute('x')) * k, y: ty + Number(pill.getAttribute('y')) * k, w: Number(pill.getAttribute('width')) * k, h: Number(pill.getAttribute('height')) * k }
      for (const t of all('.topo-t')) {
        const b = t.getBBox()
        const ix = Math.min(a.x + a.w, b.x + b.width) - Math.max(a.x, b.x), iy = Math.min(a.y + a.h, b.y + b.height) - Math.max(a.y, b.y)
        if (ix > 0.5 && iy > 0.5) overlaps += 1
      }
    }
    out.topo_hop = { hop: hop?.getAttribute('data-topo-hop') ?? null, side: hop?.getAttribute('data-hop-side') ?? null, overlaps, labels: all('.topo-t').length }
  }
  const cards = all('.dv-card').filter(shown)
  if (cards.length) {
    let min = Infinity
    for (const c of cards) {
      const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT)
      for (let t = w.nextNode(); t; t = w.nextNode()) {
        const el = t.parentElement
        if (!t.textContent.trim() || !el || el.closest('canvas') || !shown(el)) continue
        min = Math.min(min, parseFloat(getComputedStyle(el).fontSize))
      }
    }
    out.dictionary_cards = { cards: cards.length, min_card_font_px: Number.isFinite(min) ? min : null,
      static_fallback_cards: cards.filter((c) => c.querySelector('.dv-vis-bespoke') && c.querySelector('canvas[data-visual="concept"]')).length }
  }
  return out
}

/** Spec 0073 (DICT-RECONCILE): read0070's dictionary measure on its own, for the sample audit's pages (each function
 *  the page runs is sent alone, so it cannot call another): every rendered card on the page, the smallest text any of
 *  them sets (canvases aside) and how many fell back to a static concept picture. */
function dictCards() {
  const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' }
  const cards = [...document.querySelectorAll('.dv-card')].filter(shown)
  let min = Infinity
  for (const c of cards) {
    const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT)
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const el = t.parentElement
      if (!t.textContent.trim() || !el || el.closest('canvas') || !shown(el)) continue
      min = Math.min(min, parseFloat(getComputedStyle(el).fontSize))
    }
  }
  return { cards: cards.length, min_card_font_px: Number.isFinite(min) ? min : null,
    static_fallback_cards: cards.filter((c) => c.querySelector('.dv-vis-bespoke') && c.querySelector('canvas[data-visual="concept"]')).length }
}

/** Spec 0073 (DICT-RECONCILE): the dictionary read through the app's own API, page after page: how many of the
 *  manifest's numbered words (w1..wN) and paper terms it serves, and the categories with their counts. Counts only. */
async function dictIndex(expectWords) {
  const get = async (q) => { const r = await fetch(`/api/v1/dictionary?${new URLSearchParams(q)}`, { credentials: 'same-origin' }); return r.ok ? r.json() : null }
  const first = await get({ page: '1', facets: '1' })
  if (!first) return null
  const keys = new Set(first.cards.map((c) => c.key))
  for (let p = 2; p <= first.pages; p++) { const r = await get({ page: String(p) }); if (!r) return null; for (const c of r.cards) keys.add(c.key) }
  let words = 0
  for (let i = 1; i <= expectWords; i++) if (keys.has(`w${i}`)) words++
  return { total: first.total, served: keys.size, words_present: words, words_extra: [...keys].filter((k) => /^w\d+$/.test(k) && !(Number(k.slice(1)) >= 1 && Number(k.slice(1)) <= expectWords)).length,
    pdf_terms_present: [...keys].filter((k) => !/^w\d+$/.test(k)).length, sources: first.facets?.sources ?? null,
    categories: (first.facets?.categories ?? []).map((c) => ({ name: c.name, count: c.count })) }
}

/** Spec 0073 (DICT-RECONCILE): whether the card at `index` animates: scrolled into view (the canvases paint only on
 *  screen), its canvas read up to six times 0.9s apart (some routines step every few seconds); animated when a later
 *  frame differs from the first. */
async function cardAnimates(index) {
  const card = [...document.querySelectorAll('.dv-card')][index]
  const c = card?.querySelector('canvas')
  if (!c) return { animated: false, canvas: false }
  card.scrollIntoView({ block: 'center' })
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))
  const hash = () => { try { const d = c.toDataURL(); let h = 2166136261; for (let i = 0; i < d.length; i += 7) h = Math.imul(h ^ d.charCodeAt(i), 16777619); return h >>> 0 } catch { return null } }
  await wait(500)
  const first = hash()
  for (let i = 0; i < 5 && first !== null; i++) {
    await wait(900)
    const h = hash()
    if (h !== null && h !== first) return { animated: true, canvas: true }
  }
  return { animated: false, canvas: true }
}

/** A deterministic PRNG (mulberry32) from a string seed, so every run samples the same cards. */
function seeded(seed) {
  let h = 1779033703 ^ seed.length
  for (let i = 0; i < seed.length; i++) { h = Math.imul(h ^ seed.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19) }
  let a = h >>> 0
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

/** Spec 0073 (DICT-RECONCILE): the dictionary's random-sample audit on a page already on /dictionary. The API index
 *  (dictIndex) gives the 1:1 counts and the categories; a seeded shuffle picks `cfg.cards` distinct categories (spread
 *  over all of them, not page 1), and in each a seeded page and card. Every visited page's rendered cards are all
 *  checked for their smallest text and static fallbacks, and each sampled card for animating. Counts only: no term,
 *  category or card key leaves the page. */
async function dictionaryAudit(page, a) {
  const index = await page.evaluate(dictIndex, a.words_expected)
  if (!index) return { error: 'the dictionary API could not be read' }
  const rand = seeded(a.seed)
  const cats = index.categories.map((c) => ({ ...c })).sort((x, y) => (x.name < y.name ? -1 : 1))
  for (let i = cats.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [cats[i], cats[j]] = [cats[j], cats[i]] }
  const picked = cats.slice(0, Math.min(a.cards, cats.length))
  const out = { seed_used: true, words_present: index.words_present, words_extra: index.words_extra, pdf_terms_present: index.pdf_terms_present,
    cards_served: index.served, cards_total: index.total, categories_total: cats.length, categories_sampled: 0, pages_visited: 0,
    rendered_cards_checked: 0, rendered_min_card_font_px: null, rendered_static_fallback_cards: 0,
    sampled_cards: 0, animated_cards: 0, sampled_static_fallback_cards: 0, sampled_min_card_font_px: null, page_size: a.page_size }
  const lo = (x, y) => (x === null ? y : y === null ? x : Math.min(x, y))
  for (const c of picked) {
    const pages = Math.max(1, Math.ceil(c.count / a.page_size))
    const p = 1 + Math.floor(rand() * pages)
    await page.goto(`${cfg.base_url}/dictionary?${new URLSearchParams({ category: c.name, page: String(p) })}`, { waitUntil: 'networkidle', timeout: 60000 })
    await page.waitForTimeout(300)
    const all = await page.evaluate(dictCards)
    if (!all.cards) continue
    out.pages_visited++
    out.categories_sampled++
    out.rendered_cards_checked += all.cards
    out.rendered_min_card_font_px = lo(out.rendered_min_card_font_px, all.min_card_font_px)
    out.rendered_static_fallback_cards += all.static_fallback_cards
    const i = Math.floor(rand() * all.cards)
    const one = await page.evaluate((k) => {
      const card = [...document.querySelectorAll('.dv-card')][k]
      let min = Infinity
      const w = document.createTreeWalker(card, NodeFilter.SHOW_TEXT)
      for (let t = w.nextNode(); t; t = w.nextNode()) { const el = t.parentElement; if (t.textContent.trim() && el && !el.closest('canvas')) min = Math.min(min, parseFloat(getComputedStyle(el).fontSize)) }
      return { min: Number.isFinite(min) ? min : null, fallback: !!(card.querySelector('.dv-vis-bespoke') && card.querySelector('canvas[data-visual="concept"]')) }
    }, i)
    const anim = await page.evaluate(cardAnimates, i)
    out.sampled_cards++
    if (anim.animated) out.animated_cards++
    if (one.fallback) out.sampled_static_fallback_cards++
    out.sampled_min_card_font_px = lo(out.sampled_min_card_font_px, one.min)
  }
  return out
}

/** Spec 0071: / 's Default-if-no-reply card (where it sits, its asks and its state), /agents' roster (its ghost-node
 *  cards, their bot heads, how many start on the first screen and any clipped label: text cut by its box or a child past
 *  its card's edge) and /agents/[agent]'s I1 stat sheet (heading, meaning, rules, rows filled and lit), sessions list and
 *  fleet cursor. Counts, flags and pixels only: no agent, run or node name leaves the page; `seed` (the harness's own
 *  seeded run id) is only compared, as a flag. */
function read0071(seed) {
  const vh = innerHeight
  const q = (s) => document.querySelector(s)
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height) } }
  const onScreen = (b) => !!b && b.top >= 0 && b.bottom <= vh
  const out = {}
  const ask = q('[data-testid="home-default-if-no-reply"]')
  if (ask) {
    const card = ask.querySelector('.xr-askcard')
    const b = box(ask)
    out.home_ask = { ...b, first_screen: onScreen(b), starts_on_first_screen: !!b && b.top >= 0 && b.top < vh, asks: Number(card?.getAttribute('data-asks') ?? 0), state: card?.getAttribute('data-ask-state') ?? null,
      preview: !!ask.querySelector('[data-testid="ask-default-preview"]'), deadline_bars: ask.querySelectorAll('.xr-deadline').length }
  }
  const clippedIn = (root, cardSel) => {
    let n = 0
    for (const card of root.querySelectorAll(cardSel)) {
      const cr = card.getBoundingClientRect()
      for (const el of card.querySelectorAll('h3, a, span, li, p, small, b, strong, code')) {
        const r = el.getBoundingClientRect()
        if (!r.width || el.closest('svg') || el.closest('.ar-cursor')) continue
        const cs = getComputedStyle(el)
        const cut = (cs.overflowX !== 'visible' || cs.textOverflow === 'ellipsis') && el.scrollWidth > el.clientWidth + 1
        if (cut || r.right > cr.right + 1 || r.left < cr.left - 1) n++
      }
    }
    return n
  }
  const ro = q('[data-testid="agents-roster"]')
  if (ro) {
    const cards = [...ro.querySelectorAll('.ar-card')]
    out.agents_roster = { ...box(ro), cards: cards.length, ghosts: cards.filter((c) => c.getAttribute('data-state') === 'ghost').length,
      bot_heads: cards.filter((c) => c.querySelector('.xr-bothead')).length, role_pictures: cards.filter((c) => c.querySelector('.role-pic')).length,
      chips: cards.reduce((n, c) => n + c.querySelectorAll('.ar-chip').length, 0), links: cards.filter((c) => c.querySelector('a.ar-open[href]')).length,
      cards_on_first_screen: cards.filter((c) => onScreen(box(c))).length, clipped_labels: clippedIn(ro, '.ar-card'),
      working: Number(ro.getAttribute('data-working') ?? 0), cursor: ro.getAttribute('data-cursor') === 'parked' ? 'parked' : 'landed',
      awake_cards: cards.filter((c) => ['working', 'waiting'].includes(c.getAttribute('data-state'))).length,
      sessions: cards.reduce((n, c) => n + Number(c.getAttribute('data-sessions') ?? 0), 0) }
  }
  const st = q('[data-testid="agent-stat-sheet"]')
  if (st) {
    const rows = [...st.querySelectorAll('.i1-row')]
    const b = box(st)
    out.agent_sheet = { ...b, starts_on_first_screen: !!b && b.top >= 0 && b.top < vh, first_screen: onScreen(b),
      heading: !!st.querySelector('.i1-head h2')?.textContent.trim(), meaning: !!st.querySelector('.i1-meaning')?.textContent.trim(),
      rules: st.querySelectorAll('[data-testid="agent-stat-rules"] li').length, rows: rows.length,
      rows_with_meaning: rows.filter((r) => r.querySelector('dt small')?.textContent.trim()).length,
      rows_filled: rows.filter((r) => Number(r.getAttribute('data-filled')) > 0).length, squares: st.querySelectorAll('.i1-seg i').length,
      squares_on: st.querySelectorAll('.i1-seg i.on').length, lit_rows: rows.filter((r) => r.getAttribute('data-lit') === 'true').length,
      runs_known: rows.some((r) => r.getAttribute('data-stat') === 'runs' && r.getAttribute('data-known') === 'true'),
      clipped_labels: clippedIn(st.parentElement ?? st, '.i1-sheet') }
    const ss = q('[data-testid="agent-sessions"]')
    const items = ss ? [...ss.querySelectorAll('[data-session]')] : []
    out.agent_sessions = ss ? { ...box(ss), sessions: items.length, has_seed: !!seed && items.some((i) => i.getAttribute('data-session') === seed),
      links: items.filter((i) => i.querySelector('a[href^="/runs/"]')).length, verdict_badges: items.filter((i) => i.querySelector('.ad-verdict')).length,
      status_pills: items.filter((i) => i.querySelector('.pill.run')).length, idle: !!ss.querySelector('[data-idle="true"]') } : null
    const fl = q('[data-testid="agent-fleet"]')
    out.agent_fleet = fl ? { cards: fl.querySelectorAll('.ad-fleet-card').length, bot_heads: fl.querySelectorAll('.xr-bothead').length,
      awake: fl.querySelectorAll('.ad-fleet-card[data-awake="true"]').length, cursor: fl.getAttribute('data-cursor') === 'parked' ? 'parked' : 'landed',
      cursor_marks: fl.querySelectorAll('[data-testid="agent-cursor"]').length } : null
    out.agent_turn = !!q('[data-testid="agent-turn-card"]:not([data-turn="none"])')
  }
  return out
}

/** Spec 0072: /runs' recorded beats (the verdict sorter, the hand-off Sankey, the night shift's threads and sprite, the
 *  verified stamp, the terminal tree, the escalation bar, the search fan and the entropy trace), /facts' dock beats (the
 *  live waffle, the proof trail, the local graph, the agents over the graph) and the Compiled Wiki (tangle, tree, badges,
 *  touched entities). Counts and flags only: no node, run, entity or label leaves the page. */
function read0072() {
  const q = (s) => document.querySelector(s)
  const all = (s) => [...document.querySelectorAll(s)]
  const num = (el, a) => Number(el?.getAttribute(a) ?? 0) || 0
  const out = {}
  const deck = q('[data-deck="runs"]')
  if (deck) {
    const sorter = q('[data-testid="runs-verdict-sorter"] [data-verdicts]'), flow = deck.querySelector('[aria-label="Hand-off flow"]'), ns = deck.querySelector('[data-night-filled]')
    const sprite = deck.querySelector('[data-testid="pickup-sprite"]'), stamp = deck.querySelector('[data-testid="runs-stamp"]'), fan = deck.querySelector('[data-fan-branches]')
    const esc = deck.querySelector('[aria-label="Owner escalation"]')
    out.runs_beats = { sorter_verdicts: num(sorter, 'data-verdicts'), sorter_particles: num(sorter, 'data-sorter-particles'),
      handoffs: num(flow, 'data-handoffs'), sankey_bands: flow ? flow.querySelectorAll('[data-flow]').length : 0, handoff_particles: flow ? flow.querySelectorAll('.xr-handoff-particle').length : 0,
      night_filled: num(ns, 'data-night-filled'), threads: ns ? ns.querySelectorAll('.xr-brief-thread').length : 0,
      sprite: !!sprite, sprite_hops: num(sprite, 'data-hops'), sprite_tile: sprite ? num(sprite, 'data-hop-tile') : null,
      stamp: stamp?.getAttribute('data-stamp') ?? null, stamp_checks: num(stamp, 'data-checks'), stamp_log: num(stamp, 'data-log'), stamp_advisor: num(stamp, 'data-advisor'),
      tree_branches: num(deck.querySelector('[data-tree-branches]'), 'data-tree-branches'), escalation_bar: !!esc, escalations: num(esc, 'data-escalations'),
      fan_branches: num(fan, 'data-fan-branches'), fan_route: num(fan, 'data-fan-route'), fan_front: fan?.getAttribute('data-fan-front') === 'true', trace_points: num(fan, 'data-trace') }
  }
  const dock = q('[data-testid="facts-xr-dock"]')
  if (dock) {
    const local = dock.querySelector('[data-testid="facts-xr-local"]')
    out.facts_dock_beats = { waffle_live: num(dock.querySelector('[data-testid="facts-xr-waffle"]'), 'data-waffle-live'), proof: !!dock.querySelector('[data-proof-verdict]'),
      proof_verdict: dock.querySelector('[data-proof-verdict]')?.getAttribute('data-proof-verdict') ?? null,
      local_links: num(local, 'data-local-links'), local_lit: num(local, 'data-local-lit'), local_contra: num(local, 'data-local-contra'),
      agents_on_graph: num(q('[data-agents-on-graph]'), 'data-agents-on-graph'), dock_events: num(dock, 'data-dock-events') }
  }
  const wiki = q('section.fw')
  if (wiki) {
    const tt = wiki.querySelector('[data-testid="wiki-tangle-tree"]')
    out.wiki = { entities: num(wiki, 'data-wiki-entities'), hubs: num(wiki, 'data-wiki-hubs'), tangle_nodes: num(tt, 'data-tangle-nodes'), tangle_links: num(tt, 'data-tangle-links'),
      tree_nodes: num(tt, 'data-tree-nodes'), tree_touched: num(tt, 'data-tree-touched'), badges: all('section.fw .fw-grade').length, cells: all('section.fw .fw-cells .xr-cell').length,
      touched: all('section.fw .fw-entry.fw-touched').length, open_touched: all('section.fw details.fw-hot[open]').length, contradicted: all('section.fw .fw-entry[data-contradicted]').length }
  }
  return out
}

/** Spec 0073: what its checks need, read in the page with no click, as boxes, counts and flags only (no node, agent,
 *  run, term or label leaves the page): / 's first screen (the hero, Start a run, the ask card with its question lines
 *  and deadline bars, the overnight strip, the milestone track and the night shift, each whole on it or not); /facts'
 *  stage, each dock panel, the proof trail's rows and the Tangle → tree chip; /harness' hopping tag's pointer (the node
 *  its tip is nearest, compared to the one it names, and how far the tip is from that dot's rim, in graph units); /runs'
 *  night-shift footer. */
function read0073() {
  const vh = innerHeight
  const q = (s) => document.querySelector(s)
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height) } }
  // Spec 0074: whole means displayed and visible (it and every ancestor) as well as its box on the first screen.
  const displayed = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === 'none' || c.visibility === 'hidden' || c.visibility === 'collapse' || parseFloat(c.opacity) === 0) return false } return true }
  const whole = (el) => { if (!el || !displayed(el)) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= vh + 1 && r.left >= -1 && r.right <= innerWidth + 1 }
  const out = {}
  const hero = q('[data-testid="home-hero"]')
  if (hero) {
    const ask = q('[data-testid="home-default-if-no-reply"]')
    const qs = ask ? [...ask.querySelectorAll('[data-testid="ask-question"]')] : []
    out.home = { first_screen: Object.fromEntries([['hero', hero], ['start_run', q('[data-testid="home-start-run"]')], ['ask', ask], ['overnight', q('[data-testid="home-changed-overnight"]')],
      ['milestones', q('[data-testid="home-milestones"]')], ['night_shift', q('[data-testid="home-night-shift"]')]].map(([k, el]) => [k, whole(el)])),
    start_run_href: q('[data-testid="home-start-run"]')?.getAttribute('href') ?? null,
    ask_items: ask ? ask.querySelectorAll('.xr-ask-item').length : 0, questions: qs.length, questions_known: qs.filter((x) => x.getAttribute('data-known') === 'true').length,
    questions_on_screen: qs.filter(whole).length, question_above_bar: qs.every((x) => { const bar = x.parentElement?.querySelector('.xr-deadline'); return !!bar && x.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + 1 }),
    deadline_bars: ask ? ask.querySelectorAll('.xr-deadline').length : 0, ask_state: ask?.querySelector('.xr-askcard')?.getAttribute('data-ask-state') ?? null }
  }
  const dock = q('[data-testid="facts-xr-dock"]')
  if (dock) {
    const rows = [...dock.querySelectorAll('[data-testid="facts-xr-proof"] .xr-trail li')]
    const tree = q('[data-testid="facts-xr-tree"]')
    out.dock = { stage: box(q('.lkg-stage')), spotlight: whole(q('[data-testid="facts-xr-spotlight"]')), waffle: whole(q('[data-testid="facts-xr-waffle"]')),
      proof: whole(q('[data-testid="facts-xr-proof"]')), proof_rows: rows.length, proof_rows_on_screen: rows.filter(whole).length,
      // Spec 0074 (XR-HI5): the headline and the blocks count only when drawn whole on the first screen.
      proof_box: box(q('[data-testid="facts-xr-proof"]')), headline: whole(q('[data-testid="facts-xr-headline"]')), blocks: [...dock.querySelectorAll('.xd-blocks [data-block]')].filter(whole).length,
      tree: !!tree, tree_on_screen: whole(tree), tree_nodes: Number(tree?.getAttribute('data-tree-nodes') ?? 0), tangle_nodes: Number(tree?.getAttribute('data-tangle-nodes') ?? 0),
      // Spec 0074 (XR-H02): the legend's states drawn whole, not the attribute of a hidden list.
      tree_href: tree?.getAttribute('href') ?? null, legend: [...dock.querySelectorAll('[data-proof-legend] li')].filter(whole).length }
  }
  const hop = q('[data-topo-hop]'), ptr = q('[data-hop-tip]')
  if (hop && ptr) {
    const [tx, ty] = (ptr.getAttribute('data-hop-tip') ?? '').split(' ').map(Number)
    let best = null
    for (const g of document.querySelectorAll('[data-topo-node]')) {
      const d = g.querySelector('.topo-dot')
      if (!d) continue
      const cx = d.tagName === 'circle' ? Number(d.getAttribute('cx')) : Number(d.getAttribute('x')) + Number(d.getAttribute('width')) / 2
      const cy = d.tagName === 'circle' ? Number(d.getAttribute('cy')) : Number(d.getAttribute('y')) + Number(d.getAttribute('height')) / 2
      const r = d.tagName === 'circle' ? Number(d.getAttribute('r')) : Number(d.getAttribute('width')) / 2
      const gap = Math.max(0, Math.hypot(tx - cx, ty - cy) - r)
      if (!best || gap < best.gap) best = { id: g.getAttribute('data-topo-node'), gap }
    }
    out.hop_tip = { tip_on_named: !!best && best.id === hop.getAttribute('data-topo-hop'), tip_gap: best ? Math.round(best.gap * 100) / 100 : null, stem: !!ptr.querySelector('.topo-hop-stem') }
  }
  const foot = q('[data-testid="night-shift-foot"]')
  if (foot) out.night_foot = { job: Number(foot.getAttribute('data-ns-job') ?? 0), hold: Number(foot.getAttribute('data-ns-hold') ?? 0), ready: foot.getAttribute('data-ns-ready') === 'true' }
  return out
}

/** Spec 0074: each beat as really drawn (see the header): counts and flags only, no node, agent, run or label. A text
 *  is `cut` when an ellipsis or a clamp hides part of it (its scroll box is wider or taller than its client box). */
function read0074() {
  const vw = innerWidth, vh = innerHeight
  const q = (s) => document.querySelector(s)
  const all = (s, root = document) => [...root.querySelectorAll(s)]
  const displayed = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === 'none' || c.visibility === 'hidden' || c.visibility === 'collapse' || parseFloat(c.opacity) === 0) return false } return true }
  const drawn = (el) => { if (!el || !displayed(el)) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= vw + 1 }
  const onScreen = (el) => { if (!drawn(el)) return false; const r = el.getBoundingClientRect(); return r.top >= -1 && r.bottom <= vh + 1 }
  const cut = (el) => !!el && el.nodeType === 1 && !(el instanceof SVGElement) && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)
  const num = (el, a) => Number(el?.getAttribute(a) ?? 0) || 0
  const out = {}
  const dock = q('[data-testid="facts-xr-dock"]')
  if (dock) {
    const head = dock.querySelector('[data-testid="facts-xr-headline"]'), h3 = head?.closest('h3')
    const blocks = all('.xd-blocks [data-block]', dock)
    const legend = all('.xr-trail-legend li', dock)
    const proof = dock.querySelector('[data-proof-verdict]')
    out.dock = { headline: onScreen(head), headline_cut: cut(h3), headline_counted: /\d/.test(head?.innerText ?? ''),
      blocks: blocks.length, blocks_on_screen: blocks.filter(onScreen).length, blocks_cut: blocks.map((b) => b.querySelector('small')).filter((s) => onScreen(s) && cut(s)).length,
      blocks_numbers: blocks.filter((b) => onScreen(b.querySelector('strong'))).length,
      legend: legend.length, legend_on_screen: legend.filter(onScreen).length, legend_counts: legend.filter((li) => onScreen(li.querySelector('b'))).length,
      verdict: proof?.getAttribute('data-proof-verdict') ?? null,
      refused: onScreen(dock.querySelector('[data-testid="proof-refused"]')), unasked: all('[data-unasked]', dock).some(onScreen),
      spotlight: onScreen(dock.querySelector('[data-testid="facts-xr-spotlight"]')), waffle: onScreen(dock.querySelector('[data-testid="facts-xr-waffle"]')),
      proof: onScreen(dock.querySelector('[data-testid="facts-xr-proof"]')), tree: onScreen(dock.querySelector('[data-testid="facts-xr-tree"]')) }
  }
  const beats = q('[data-testid="facts-beats"]')
  if (beats) {
    const wiki = q('[data-testid="facts-wiki-preview"]'), log = q('[data-testid="facts-live-log"]'), cite = q('[data-testid="facts-citation-matrix"]'), ask = q('[data-testid="facts-ask-brain-link"]')
    out.facts_beats = { wiki: drawn(wiki), wiki_tag: drawn(q('[data-testid="facts-wiki-tag"]')), wiki_sources: num(wiki, 'data-wiki-sources'), wiki_entries: num(wiki, 'data-wiki-entries'),
      wiki_tree_nodes: num(wiki, 'data-tree-nodes'), wiki_touched: num(wiki, 'data-wiki-touched'), wiki_open: q('[data-testid="facts-wiki-open"]')?.getAttribute('href') ?? null,
      log: drawn(log), log_lines: log ? all('[data-log-line]', log).filter(drawn).length : 0, log_terminal: log ? all('[data-log-line="terminal"]', log).filter(drawn).length : 0,
      roles: log ? all('[data-role]', log).filter(drawn).length : 0, roles_lit: log ? all('[data-role].on', log).filter(drawn).length : 0,
      cite: drawn(cite), cite_cells: cite ? all('.fb-cite-cell.on', cite).filter(drawn).length : 0,
      ask: drawn(ask), ask_href: ask?.getAttribute('href') ?? null, review: drawn(q('[data-testid="contra-review"]')) }
  }
  const deck = q('[data-deck="runs"], [data-deck="run"]')
  if (deck) {
    const sorter = deck.querySelector('[aria-label="Verdict sorter"]')
    const tree = deck.querySelector('[data-tree-forks]'), fan = deck.querySelector('[aria-label="Search fan and entropy trace"]')
    const box = deck.querySelector('[data-box-terminal]')
    out.runs = { cost_bins: num(sorter, 'data-cost-bins'), cost_priced: num(sorter, 'data-cost-priced'), cost_labels: sorter ? all('.xr-bin-cost', sorter).filter(drawn).length : 0,
      cost_total: drawn(sorter?.querySelector('[data-testid="sorter-cost-total"]')),
      forks: num(tree, 'data-tree-forks'), fork_lines: tree ? all('.xr-tree-fork', tree).filter(drawn).length : 0, fork_count: drawn(tree?.querySelector('[data-testid="tree-fork-count"]')),
      route_label: drawn(fan?.querySelector('[data-testid="search-route-label"]')), metrics: fan ? all('[data-metric]', fan).filter(drawn).length : 0,
      refine: fan ? all('[data-testid="search-refine"] li', fan).filter(drawn).length : 0, refine_at: fan ? Number(fan.getAttribute('data-refine-at') ?? -1) : -1,
      box_terminal: num(box, 'data-box-terminal'), box_terminal_lines: box ? all('[data-box-line="terminal"]', box).filter(drawn).length : 0 }
  }
  const foot = q('[data-testid="night-shift-foot"]')
  if (foot) out.night_foot = { drawn: drawn(foot), ready: foot.getAttribute('data-ns-ready') === 'true', ready_drawn: drawn(foot.querySelector('.xr-ns-ready')),
    job: num(foot, 'data-ns-job'), hold: num(foot, 'data-ns-hold') }
  return out
}

/** Spec 0079 (XR-H02, XR-H47): the dock local graph's dotted ring line and its active marker as drawn, and whether the
 *  marker is stroked in the theme's --warn (the yellow), resolved through a probe; the live log's agent message lines
 *  drawn. Counts and flags only. */
function readBeats79() {
  const vw = innerWidth
  const q = (s) => document.querySelector(s)
  const displayed = (el) => { for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === 'none' || c.visibility === 'hidden' || c.visibility === 'collapse' || parseFloat(c.opacity) === 0) return false } return true }
  const drawn = (el) => { if (!el || !displayed(el)) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= vw + 1 }
  const out = {}
  const local = q('[data-testid="facts-xr-local"]')
  if (local) {
    const active = local.querySelector('[data-testid="facts-xr-local-active"]'), ring = local.querySelector('[data-testid="facts-xr-local-ring"]')
    const probe = document.createElement('i')
    probe.style.color = 'var(--warn)'
    local.parentElement.appendChild(probe)
    const warn = getComputedStyle(probe).color
    probe.remove()
    out.local = { ring: drawn(ring) && getComputedStyle(ring).strokeDasharray !== 'none', active: drawn(active), active_warn: !!active && getComputedStyle(active).stroke === warn }
  }
  const log = q('[data-testid="facts-live-log"]')
  out.log_messages = log ? [...log.querySelectorAll('[data-log-line="message"]')].filter(drawn).length : 0
  return out
}

/** Spec 0070 (XR-HILL90-PATTERNS): on a desktop's /facts, the pointer moved onto the busiest labelled hub the 3D stage
 *  reports (its probe); what the stage and the dock then say. Null when the stage gives no probe. */
async function hoverProbe(page) {
  const at = await page.evaluate(() => {
    const st = window.__FACTS_GRAPH_STATE__, c = document.querySelector('.lkg-stage-3d canvas')
    if (!st?.probe || !c) return null
    const r = c.getBoundingClientRect()
    return { x: r.left + st.probe.x, y: r.top + st.probe.y }
  })
  if (!at) return null
  await page.mouse.move(at.x, at.y)
  await page.waitForTimeout(400)
  // Booleans and counts only: no node id or label leaves the page.
  return { x: Math.round(at.x), y: Math.round(at.y), ...await page.evaluate(() => {
    const d = document.querySelector('[data-testid="facts-xr-dock"]'), sp = document.querySelector('[data-testid="facts-xr-spotlight"]')
    const focus = d?.getAttribute('data-dock-focus') ?? null, hovered = window.__FACTS_GRAPH_STATE__?.hovered ?? null
    return { source: d?.getAttribute('data-dock-source') ?? null, focused: !!focus, hovered: !!hovered, spotlight_matches: !!focus && focus === hovered,
      near: Number(sp?.getAttribute('data-near') ?? 0) }
  }) }
}

const { pw, from } = loadPlaywright()
const exe = chromiumPath(pw)
const browser = await pw.chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) })
console.error(`playwright from ${from}; chromium ${browser.version()}`)
/** How much a first screen changed against its baseline PNG, in the browser: the share of pixels whose largest channel
 *  difference is over 16 (of 255) and the mean absolute difference; null when the sizes differ. */
function pixelDelta([a, b]) {
  const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src })
  return Promise.all([load(a), load(b)]).then(([x, y]) => {
    if (x.width !== y.width || x.height !== y.height) return null
    const data = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const g = c.getContext('2d'); g.drawImage(img, 0, 0); return g.getImageData(0, 0, img.width, img.height).data }
    const p = data(x), q = data(y)
    let changed = 0, sum = 0
    for (let i = 0; i < p.length; i += 4) {
      const d = Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]))
      if (d > 16) changed++
      sum += d
    }
    const n = p.length / 4
    return { changed_ratio: Math.round((changed / n) * 10000) / 10000, mean_abs_diff: Math.round((sum / n) * 100) / 100 }
  })
}

async function firstScreenDelta(ctx, file) {
  if (!cfg.baseline_dir) return null
  const before = path.join(cfg.baseline_dir, file)
  if (!existsSync(before)) return { baseline: false }
  const url = (f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`
  const page = await ctx.newPage()
  try {
    const d = await page.evaluate(pixelDelta, [url(before), url(path.join(cfg.out_dir, file))])
    return d ? { baseline: true, ...d } : { baseline: true, size_changed: true }
  } finally { await page.close() }
}

/** Spec 0064: the view the toolbar's switch shows on /facts after the one click: its mode, whether the Fibonacci
 *  Brain switch is pressed, the hologram, and the share of the 2D stage's canvas lit (pixels far from its corner's). */
function readBrain() {
  const modes = document.querySelector('[data-graph-mode]')
  const toggle = document.querySelector('.lkg-brain-toggle')
  const stage = document.querySelector('.lkg-stage[data-renderer]')
  const canvas = stage?.querySelector('canvas')
  let lit = null
  try {
    const g = canvas?.getContext('2d')
    if (g && canvas.width && canvas.height) {
      const d = g.getImageData(0, 0, canvas.width, canvas.height).data
      const bg = [d[0], d[1], d[2], d[3]]
      let on = 0, n = 0
      for (let i = 0; i < d.length; i += 4 * 7) {
        n++
        if (Math.max(Math.abs(d[i] - bg[0]), Math.abs(d[i + 1] - bg[1]), Math.abs(d[i + 2] - bg[2]), Math.abs(d[i + 3] - bg[3])) > 24) on++
      }
      lit = n ? Math.round((on / n) * 10000) / 10000 : null
    }
  } catch { lit = null }
  return {
    graph_mode: modes?.getAttribute('data-graph-mode') ?? null,
    brain_pressed: toggle?.getAttribute('aria-pressed') === 'true',
    hologram: !!document.querySelector('.lkg-stage.holo'),
    stage_renderer: stage?.getAttribute('data-renderer') ?? null,
    lit_pixel_ratio: lit,
    // Spec 0072 (XR-H04): the clusters' bubbles and orreries the brain drew.
    clusters: window.__FACTS_BRAIN_STATE__ ?? null,
  }
}

const shotName = (vp, route, brain) => `${vp.name}${brain ? `-${cfg.brain.shot}` : (cfg.shot_names ?? {})[route] ? `-${cfg.shot_names[route]}` : route === '/' ? '-home' : route.replaceAll('/', '-')}.png`

/** One page in one viewport: opened signed in, measured, photographed. `brain`: the extra /facts capture with the
 *  Fibonacci Brain switched on (spec 0064), its route key cfg.brain.key. */
async function capture(ctx, vp, route, brain = false) {
  const page = await ctx.newPage()
  const keyed = !brain && !!(cfg.route_keys ?? {})[route]
  const r = { route: brain ? cfg.brain.key : (cfg.route_keys ?? {})[route] ?? route, viewport: vp.name, phase: cfg.phase ?? 'empty-workbench', console_errors: 0, console_error_texts: [], page_errors: 0, page_error_texts: [], http_5xx: 0, http_4xx: 0, failed_requests: 0, bad_responses: [] }
  page.on('console', (m) => { if (m.type() === 'error') { r.console_errors++; if (r.console_error_texts.length < 5) r.console_error_texts.push(m.text().slice(0, 200)) } })
  page.on('pageerror', (e) => { r.page_errors++; if (r.page_error_texts.length < 5) r.page_error_texts.push(String(e.message).slice(0, 200)) })
  page.on('requestfailed', (q) => { if (!q.failure()?.errorText?.includes('ERR_ABORTED')) r.failed_requests++ })
  page.on('response', (s) => {
    const st = s.status()
    if (st >= 500) r.http_5xx++
    else if (st >= 400) r.http_4xx++
    if (st >= 400 && r.bad_responses.length < 8) r.bad_responses.push(keyed ? `${st}` : `${st} ${new URL(s.url()).pathname}`)
  })
  const t0 = Date.now()
  const resp = await page.goto(cfg.base_url + route, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
  await page.waitForSelector('main, h1, body', { timeout: 10000 }).catch(() => {})
  r.status = resp?.status() ?? 0
  r.final_path = new URL(page.url()).pathname
  r.signed_in = !r.final_path.startsWith('/auth/')
  // Spec 0068: a page driven under a route key (a real notebook folder or note) records the key, never its path.
  if (keyed) r.final_path = r.signed_in ? r.route : '/auth/'
  await page.evaluate(() => document.fonts?.ready)
  if (route === '/facts') {
    try {
      await page.waitForFunction(() => window.__HUB_GRAPH_METRICS__?.settled === true, null, { timeout: FACTS_SETTLE_MS, polling: 100 })
    } catch { r.graph_wait = 'timed out before the layout settled' }
    await page.waitForTimeout(250)  // one more frame drawn after the settle
    if (brain) {
      // Spec 0064 (XR-LIVING-BRAIN): the view switch has no address of its own, so this capture clicks it, once.
      try {
        await page.locator(cfg.brain.click).first().click({ timeout: 10000 })
        await page.waitForFunction((m) => document.querySelector('[data-graph-mode]')?.getAttribute('data-graph-mode') === m, cfg.brain.mode, { timeout: 10000, polling: 100 })
      } catch (e) { r.brain_click_error = String(e.message).split('\n')[0].slice(0, 200) }
      await page.evaluate(() => window.scrollTo(0, 0))  // a click may scroll the switch into view; the PNG is the first screen
      await page.waitForTimeout(1500)  // the brain's layout fitted and a few frames of its turn drawn
      r.brain = await page.evaluate(readBrain)
    }
    r.graph = await page.evaluate(() => window.__HUB_GRAPH_METRICS__ ?? null)
    // The stage's state without the hovered node's or the probe's id: a flag and stage pixels only.
    r.gl_state = await page.evaluate(() => {
      const st = window.__FACTS_GRAPH_STATE__
      if (!st) return null
      const { hovered, probe, ...rest } = st
      return { ...rest, hovered: !!hovered, probe: probe ? { x: probe.x, y: probe.y } : null }
    })
    // Spec 0079 (XR-H12): the camera's yaw read again cfg.spin_wait_ms later, with no input, to see the self-turn advance.
    if (!brain && r.gl_state?.camera) {
      await page.waitForTimeout(cfg.spin_wait_ms ?? 1200)
      const yaw = await page.evaluate(() => window.__FACTS_GRAPH_STATE__?.camera?.yaw ?? null)
      r.spin79 = { reduced: !!r.gl_state.reduced, advance: typeof yaw === 'number' ? Math.round((yaw - r.gl_state.camera.yaw) * 1000) / 1000 : null }
    }
  } else {
    await page.waitForTimeout(600)
    // Spec 0072: /facts#wiki opens the Compiled Wiki once the page runs.
    if (route.endsWith('#wiki')) {
      try { await page.waitForFunction(() => !!document.querySelector('[data-testid="wiki-tangle-tree"]'), null, { timeout: 15000, polling: 100 }) } catch { r.wiki_wait = 'timed out before the wiki opened' }
      await page.waitForTimeout(250)
    }
    if (route === '/notebook' && await page.evaluate(() => !!document.querySelector('[data-testid="notebook-graph"][data-state="graph"]'))) {
      // Spec 0066: the vault in 3D draws and settles its layout (a browser with no WebGL says so).
      try { await page.waitForFunction(() => window.__NOTEBOOK_GRAPH_STATE__?.renderer === 'none' || window.__NOTEBOOK_GRAPH_STATE__?.settled === true, null, { timeout: FACTS_SETTLE_MS, polling: 100 }) } catch { r.notebook_wait = 'timed out before the layout settled' }
      await page.waitForTimeout(250)
      r.notebook_gl = await page.evaluate(() => window.__NOTEBOOK_GRAPH_STATE__ ?? null)
    }
  }
  r.load_ms = Date.now() - t0
  Object.assign(r, await page.evaluate(readPage, [EMPTY, brain ? [] : (cfg.testids ?? {})[route] ?? []]))
  // IA v3: the visual density gate (UX-01..UX-05) over the same loaded page; cfg.ux_first_screen[route] names the elements that must be on the first screen.
  if (!brain) r.ux = uxGate(await page.evaluate(readUx, (cfg.ux_first_screen ?? {})[route] ?? []))
  // Spec 0070: the first screens' and the closed backlog items' own numbers (read0070).
  if (!brain) Object.assign(r, await page.evaluate(read0070))
  // Spec 0071: the ask card, the roster and the agent's sheet; a stat sheet's rows fill one after the other, so its
  // squares are read and photographed once the last row has filled.
  if (!brain && await page.evaluate(() => !!document.querySelector('[data-testid="agent-stat-sheet"]'))) await page.waitForTimeout(1800)
  if (!brain) Object.assign(r, await page.evaluate(read0071, cfg.seed_run_id ?? null))
  // Spec 0072: the recorded beats; on /runs the sprite's tile is read again a hop and a half later, to see it move.
  if (!brain) {
    Object.assign(r, await page.evaluate(read0072))
    // Spec 0073: the first screens, the dock's panels, the hopping tag's pointer and the night shift's footer.
    r.spec0073 = await page.evaluate(read0073)
    // Spec 0074: what each beat really draws (displayed, visible, a box on the screen).
    r.spec0074 = await page.evaluate(read0074)
    // Spec 0079: the local graph's ring and marker, and the live log's message lines.
    r.beats79 = await page.evaluate(readBeats79)
    if (r.runs_beats?.sprite && r.runs_beats.sprite_hops > 1) {
      const startTile = r.runs_beats.sprite_tile
      try {
        await page.waitForFunction(
          (t) => Number(document.querySelector('[data-testid="pickup-sprite"]')?.getAttribute('data-hop-tile') ?? -1) !== t,
          startTile,
          { timeout: 2500, polling: 100 }
        )
        r.runs_beats.sprite_moved = true
      } catch {
        r.runs_beats.sprite_moved = false
      }
    }
  }
  r.screenshot = shotName(vp, route, brain)
  await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot), fullPage: false })
  r.first_screen_delta = await firstScreenDelta(ctx, r.screenshot)
  // The whole page as well, for review (captured, not scrolled); the numbers above were read before either PNG.
  r.screenshot_full = r.screenshot.replace(/\.png$/, '-full.png')
  await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot_full), fullPage: true })
  // Spec 0073 (DICT-RECONCILE): after both PNGs, the dictionary's seeded random-sample audit, in cfg.dictionary_audit's
  // viewports; it pages away from /dictionary, so it comes last.
  if (route === '/dictionary' && cfg.dictionary_audit && (cfg.dictionary_audit.viewports ?? []).includes(vp.name)) {
    try { r.dictionary_audit = await dictionaryAudit(page, cfg.dictionary_audit) } catch { r.dictionary_audit = { error: 'dictionary_audit_failed' } }
  }
  // Spec 0070: after both PNGs, a desktop's /facts is hovered on its probe hub and photographed hovered.
  if (route === '/facts' && !brain && !vp.mobile) {
    await page.evaluate(() => window.scrollTo(0, 0))
    r.hover_probe = await hoverProbe(page)
    if (r.hover_probe) {
      r.screenshot_hover = r.screenshot.replace(/\.png$/, '-hover.png')
      await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot_hover), fullPage: false })
    }
  }
  console.error(`${vp.name} ${r.route}: ${r.status}${r.graph ? ` graph ${r.graph.rendered_entity_nodes} entities, ${r.graph.literal_leaf_nodes} values, ${r.graph.visible_labels} labels` : ''}${r.brain ? ` mode ${r.brain.graph_mode}` : ''}`)
  await page.close()
  return r
}

const rawConcurrency = Number.parseInt(process.env.PLAYWRIGHT_CONCURRENCY ?? '4', 10)
const CONCURRENCY = Number.isFinite(rawConcurrency) && rawConcurrency >= 1 ? rawConcurrency : 4
const tasks = []
for (const vp of cfg.viewports) {
  for (const route of cfg.routes) tasks.push({ vp, route, brain: false })
  if (cfg.brain && (cfg.brain.viewports ?? []).includes(vp.name)) tasks.push({ vp, route: cfg.brain.route, brain: true })
}
const results = new Array(tasks.length)
const base = new URL(cfg.base_url)
let nextIdx = 0
async function worker() {
  while (nextIdx < tasks.length) {
    const idx = nextIdx++
    const { vp, route, brain } = tasks[idx]
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, isMobile: vp.mobile, hasTouch: vp.mobile,
      colorScheme: vp.color_scheme, reducedMotion: 'no-preference', locale: 'en-US', timezoneId: 'UTC',
    })
    try {
      await ctx.addCookies([{ name: cfg.cookie.name, value: cfg.cookie.value, domain: base.hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
      results[idx] = await capture(ctx, vp, route, brain)
    } finally {
      await ctx.close()
    }
  }
}
try {
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tasks.length) }, () => worker()))
} finally {
  await browser.close()
}
writeFileSync(cfg.results, JSON.stringify(results))
