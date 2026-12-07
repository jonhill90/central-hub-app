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
// (overflow_x); cfg.route_keys names a route's result by a key in place of its path (a real notebook folder or note). Playwright is not a dependency of this repository: it is loaded from --playwright-module, or found under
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
    r.gl_state = await page.evaluate(() => window.__FACTS_GRAPH_STATE__ ?? null)
  } else {
    await page.waitForTimeout(600)
    if (route === '/notebook' && await page.evaluate(() => !!document.querySelector('[data-testid="notebook-graph"][data-state="graph"]'))) {
      // Spec 0066: the vault in 3D draws and settles its layout (a browser with no WebGL says so).
      try { await page.waitForFunction(() => window.__NOTEBOOK_GRAPH_STATE__?.renderer === 'none' || window.__NOTEBOOK_GRAPH_STATE__?.settled === true, null, { timeout: FACTS_SETTLE_MS, polling: 100 }) } catch { r.notebook_wait = 'timed out before the layout settled' }
      await page.waitForTimeout(250)
      r.notebook_gl = await page.evaluate(() => window.__NOTEBOOK_GRAPH_STATE__ ?? null)
    }
  }
  r.load_ms = Date.now() - t0
  Object.assign(r, await page.evaluate(readPage, [EMPTY, brain ? [] : (cfg.testids ?? {})[route] ?? []]))
  r.screenshot = shotName(vp, route, brain)
  await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot), fullPage: false })
  r.first_screen_delta = await firstScreenDelta(ctx, r.screenshot)
  // The whole page as well, for review (captured, not scrolled); the numbers above were read before either PNG.
  r.screenshot_full = r.screenshot.replace(/\.png$/, '-full.png')
  await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot_full), fullPage: true })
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
