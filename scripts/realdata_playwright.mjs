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
  const resp = await page.goto(cfg.base_url + route, { waitUntil: 'networkidle', timeout: 60000 })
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
  // Spec 0070: the first screens' and the closed backlog items' own numbers (read0070).
  if (!brain) Object.assign(r, await page.evaluate(read0070))
  // Spec 0071: the ask card, the roster and the agent's sheet; a stat sheet's rows fill one after the other, so its
  // squares are read and photographed once the last row has filled.
  if (!brain && await page.evaluate(() => !!document.querySelector('[data-testid="agent-stat-sheet"]'))) await page.waitForTimeout(1800)
  if (!brain) Object.assign(r, await page.evaluate(read0071, cfg.seed_run_id ?? null))
  // Spec 0072: the recorded beats; on /runs the sprite's tile is read again a hop and a half later, to see it move.
  if (!brain) {
    Object.assign(r, await page.evaluate(read0072))
    if (r.runs_beats?.sprite && r.runs_beats.sprite_hops > 1) {
      await page.waitForTimeout(2100)
      const again = await page.evaluate(() => Number(document.querySelector('[data-testid="pickup-sprite"]')?.getAttribute('data-hop-tile') ?? -1))
      r.runs_beats.sprite_moved = again !== r.runs_beats.sprite_tile
    }
  }
  r.screenshot = shotName(vp, route, brain)
  await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot), fullPage: false })
  r.first_screen_delta = await firstScreenDelta(ctx, r.screenshot)
  // The whole page as well, for review (captured, not scrolled); the numbers above were read before either PNG.
  r.screenshot_full = r.screenshot.replace(/\.png$/, '-full.png')
  await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot_full), fullPage: true })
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

const results = []
const base = new URL(cfg.base_url)
try {
  for (const vp of cfg.viewports) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, isMobile: vp.mobile, hasTouch: vp.mobile,
      colorScheme: vp.color_scheme, reducedMotion: 'no-preference', locale: 'en-US', timezoneId: 'UTC',
    })
    await ctx.addCookies([{ name: cfg.cookie.name, value: cfg.cookie.value, domain: base.hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
    for (const route of cfg.routes) results.push(await capture(ctx, vp, route))
    if (cfg.brain && (cfg.brain.viewports ?? []).includes(vp.name)) results.push(await capture(ctx, vp, cfg.brain.route, true))
    await ctx.close()
  }
} finally {
  await browser.close()
}
writeFileSync(cfg.results, JSON.stringify(results))
