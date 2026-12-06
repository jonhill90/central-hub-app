#!/usr/bin/env node
// The real-data harness's browser half (spec 0051), run by scripts/realdata_visual_harness.py with one argument, a JSON
// file naming the app's address, the sealed session cookie, the routes, the viewports, the output folder and where to
// write the results. For each viewport and route it opens the page signed in and does nothing else: no click, no tab
// switch, no scroll. It waits for the network to settle (and on /facts for the canvas's layout to settle), takes a
// PNG of the first screen and one of the whole page and reads what the page showed. Playwright is not a dependency of
// this repository: it is loaded from --playwright-module, or found under Node's global root (`npm root -g`), as a tool
// like psql is.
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

/** What the page shows, read in the page; no click. */
function readPage(empty) {
  const text = document.body?.innerText ?? ''
  const css = getComputedStyle(document.documentElement)
  const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
  const firstScreen = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 0 && r.height > 0 }
  const all = (s) => [...document.querySelectorAll(s)]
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
    cards: all('.card').filter(visible).length,
    cards_first_screen: all('.card').filter(firstScreen).length,
    links: all('a[href]').length,
    buttons_first_screen: all('button').filter(firstScreen).length,
    nav_current: all('[aria-current="page"]').map((a) => a.getAttribute('href')).filter(Boolean),
  }
}

const { pw, from } = loadPlaywright()
const exe = chromiumPath(pw)
const browser = await pw.chromium.launch({ headless: true, ...(exe ? { executablePath: exe } : {}) })
console.error(`playwright from ${from}; chromium ${browser.version()}`)
const results = []
const base = new URL(cfg.base_url)
try {
  for (const vp of cfg.viewports) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, isMobile: vp.mobile, hasTouch: vp.mobile,
      colorScheme: vp.color_scheme, reducedMotion: 'no-preference', locale: 'en-US', timezoneId: 'UTC',
    })
    await ctx.addCookies([{ name: cfg.cookie.name, value: cfg.cookie.value, domain: base.hostname, path: '/', httpOnly: true, sameSite: 'Lax' }])
    for (const route of cfg.routes) {
      const page = await ctx.newPage()
      const r = { route, viewport: vp.name, console_errors: 0, console_error_texts: [], page_errors: 0, page_error_texts: [], http_5xx: 0, http_4xx: 0, failed_requests: 0, bad_responses: [] }
      page.on('console', (m) => { if (m.type() === 'error') { r.console_errors++; if (r.console_error_texts.length < 5) r.console_error_texts.push(m.text().slice(0, 200)) } })
      page.on('pageerror', (e) => { r.page_errors++; if (r.page_error_texts.length < 5) r.page_error_texts.push(String(e.message).slice(0, 200)) })
      page.on('requestfailed', (q) => { if (!q.failure()?.errorText?.includes('ERR_ABORTED')) r.failed_requests++ })
      page.on('response', (s) => {
        const st = s.status()
        if (st >= 500) r.http_5xx++
        else if (st >= 400) r.http_4xx++
        if (st >= 400 && r.bad_responses.length < 8) r.bad_responses.push(`${st} ${new URL(s.url()).pathname}`)
      })
      const t0 = Date.now()
      const resp = await page.goto(cfg.base_url + route, { waitUntil: 'networkidle', timeout: 60000 })
      r.status = resp?.status() ?? 0
      r.final_path = new URL(page.url()).pathname
      r.signed_in = !r.final_path.startsWith('/auth/')
      await page.evaluate(() => document.fonts?.ready)
      if (route === '/facts') {
        try {
          await page.waitForFunction(() => window.__HUB_GRAPH_METRICS__?.settled === true, null, { timeout: FACTS_SETTLE_MS, polling: 100 })
        } catch { r.graph_wait = 'timed out before the layout settled' }
        await page.waitForTimeout(250)  // one more frame drawn after the settle
        r.graph = await page.evaluate(() => window.__HUB_GRAPH_METRICS__ ?? null)
      } else {
        await page.waitForTimeout(600)
      }
      r.load_ms = Date.now() - t0
      Object.assign(r, await page.evaluate(readPage, EMPTY))
      r.screenshot = `${vp.name}${route === '/' ? '-home' : route.replaceAll('/', '-')}.png`
      await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot), fullPage: false })
      // The whole page as well, for review (captured, not scrolled); the numbers above were read before either PNG.
      r.screenshot_full = r.screenshot.replace(/\.png$/, '-full.png')
      await page.screenshot({ path: path.join(cfg.out_dir, r.screenshot_full), fullPage: true })
      results.push(r)
      console.error(`${vp.name} ${route}: ${r.status}${r.graph ? ` graph ${r.graph.rendered_entity_nodes} entities, ${r.graph.literal_leaf_nodes} values, ${r.graph.visible_labels} labels` : ''}`)
      await page.close()
    }
    await ctx.close()
  }
} finally {
  await browser.close()
}
writeFileSync(cfg.results, JSON.stringify(results))
