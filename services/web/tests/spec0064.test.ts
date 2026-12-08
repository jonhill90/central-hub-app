// Spec 0064: the two overlap fixes (the agent stat sheet, the guardrails gauge), the holo card held still under reduced
// motion, the unified diff preview (XR-M24), the overnight strip on the first screen, and the XR components that had
// not yet been replayed on what loop-engine really emitted: the 3D stage's verb tags, orbs, pulses and comets (XR-T01,
// H12, H45, H47), the hand-off flow (H15), the task pick-up (H27), the search fan's entropy trace (H49), the agent page's
// stat sheet, turn card and cursor (T10, M24, H26) and the agents at work (XR-AGENTS-AT-WORK). The events come from
// tests/fixtures/recorded/loop-engine-runs.json (scripts/record_loop_events.py, never hand-written) through the
// normalizers the pages use; the one diff is git's own output, made here by `git diff --no-index`.
import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Fact, RunStep, RunSummary } from '@/lib/hub'
import { pathList, runMessage } from '@/lib/runs'
import { STEPS_SQL, RUN_SQL, DIFF_MAX } from '@/lib/runs-pg'
import {
  agentCursors, agentScenes, contradictionArcs, entropyTrace, fromFacts, fromRunDetail, fromRuns, handoffFlows, linkPulses, mergeActivity, orbPaths,
  searchFan, taskPickups, verbTags, type HubActivityEvent,
} from '@/lib/hub-activity-stream'
import { DIFF_LINES, parseUnifiedDiff, turnRuns, turnView } from '@/lib/harness-visuals'
import { BUNDLED_GRAPHS } from '@/lib/bundled-graphs'
import { NODE_CAP, buildLivingGraph } from '@/lib/living-graph'
import { layoutFacts3D } from '@/lib/facts-graph-3d'
import { cometsFromEvents } from '@/lib/facts-brain'
import { fitDistance, project, viewProjection, type Camera } from '@/lib/webgl-graph-3d'
import { stageAnimates } from '@/components/Graph3DStage'
import { paintAgentOrbs, paintComets, paintLinkPulses, paintVerbTags, type Tones } from '@/components/interactions/canvas'
import { AgentTurnCard, AgentsAtWorkStrip, DiffPreview, OneScenePerAgent, StatSheet20 } from '@/components/interactions/AgentInteractions'
import { HandoffFlow, SearchFanTrace, TaskPickupStrip } from '@/components/interactions/RunInteractions'
import { ChangedOvernightStrip } from '@/components/interactions/HomeInteractions'
import { AgentDetailDeck, HomeActivityDeck } from '@/components/interactions/decks'
import { holoRest, holoSheen } from '@/components/interactions/HoloAgentCard'
import { GAUGE_INNER, GLYPH_EM, SpendGauge, gaugeLabel } from '@/components/GuardrailVisuals'

interface RawEvent { kind: string; node_id: string | null; step_index: number | null; created_at: string; body?: unknown }
interface Recording { runs: RunSummary[]; details: Record<string, { steps: RunStep[]; events: RawEvent[] }>; runtime_facts: Fact[] }
const REC: Recording = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'recorded', 'loop-engine-runs.json'), 'utf8'))
const events = (id: string) => REC.details[id].events.map((e) => {
  const message = runMessage(e.kind, e.body)
  return { kind: e.kind, node_id: e.node_id, step_index: e.step_index, created_at: e.created_at, ...(message ? { message } : {}) }
})
const RUNS = REC.runs
const byId = (id: string) => RUNS.find((r) => r.run_id === id)!
const EVENTS: HubActivityEvent[] = mergeActivity(
  [...fromRuns(RUNS), ...RUNS.flatMap((run) => fromRunDetail({ run, steps: REC.details[run.run_id].steps, events: events(run.run_id) }))],
  fromFacts(REC.runtime_facts),
)
const NOW = Math.max(...RUNS.map((r) => Date.parse(r.updated_at)), ...REC.runtime_facts.map((f) => Date.parse(f.recorded_at))) + 60_000
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const live = (h: string) => expect(h).not.toContain('data-idle="true"')
const css = (f: string) => readFileSync(path.join(__dirname, '..', 'src', 'styles', f), 'utf8')
const rule = (text: string, selector: string) => {
  const i = text.indexOf(`${selector} {`)
  return i < 0 ? '' : text.slice(i, text.indexOf('}', i) + 1)
}

/** A 2D context that records what it was asked to draw: the painters' calls, with their points. */
function recordingCtx() {
  const calls: { op: string; args: unknown[] }[] = []
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key]
      if (key === 'measureText') return (t: string) => ({ width: t.length * 6 })
      if (key === 'createRadialGradient' || key === 'createLinearGradient') return () => ({ addColorStop: () => undefined })
      return (...args: unknown[]) => { calls.push({ op: key, args }) }
    },
    set(target, key: string, v) { target[key] = v; return true },
  }) as unknown as CanvasRenderingContext2D
  return { ctx, calls }
}
const TONES: Tones = { bg: 'bg', surface: 'surface', text: 'text', muted: 'muted', danger: 'danger', orb: 'orb', verb: (v) => `verb:${v}`, dark: true }

describe('the two overlaps the reviewers caught (spec 0064)', () => {
  it('the stat sheet lays one stat per row, whatever the global dl grid says (XR-T10, XR-HI1)', () => {
    // app.css gives every dl `grid-template-columns: 120px 1fr`; the sheet's own rule must override it with one column.
    expect(rule(css('app.css'), 'dl')).toContain('grid-template-columns: 120px 1fr')
    const sheet = rule(css('motion.css'), '.xr-stat20')
    expect(sheet).toContain('grid-template-columns: minmax(0, 1fr)')
    expect(rule(css('motion.css'), '.xr-stat20-row')).toMatch(/grid-template-columns: minmax\(120px, 170px\) minmax\(0, 1fr\) minmax\(64px, auto\)/)
    const rows = [{ label: 'Context fit', filled: 20, known: true, value: '5/5', note: '' }, { label: 'Verification rate', filled: 0, known: false, value: 'no runs yet', note: '' }]
    const h = html(createElement(StatSheet20, { rows }))
    // Each row is its own grid of three: the label, the 20 squares and the value.
    expect(h.match(/class="xr-stat20-row"/g)).toHaveLength(2)
    expect(h).toMatch(/<div class="xr-stat20-row" data-stat="Context fit"[^>]*><dt>Context fit<\/dt><span class="xr-seg/)
  })

  it('the spend gauge\'s label fits inside the ring at every value it can say, never on the dashes', () => {
    const fits = (text: string) => {
      const l = gaugeLabel(text)
      return l.lines.every((line, i) => {
        const half = (GLYPH_EM * l.size * line.length) / 2
        const dy = Math.max(Math.abs(l.ys[i] - 50), Math.abs(l.ys[i] - 0.75 * l.size - 50))
        return Math.hypot(half, dy) < GAUGE_INNER
      })
    }
    for (const t of ['Not reported', 'Unavailable', '$0.00', '$12.34', '$1234.56']) expect(fits(t), t).toBe(true)
    // "Not reported" at 12px (spec 0053's size) was 74 units wide inside a 75-unit ring: it breaks onto two lines now.
    expect(gaugeLabel('Not reported').lines).toEqual(['Not', 'reported'])
    expect(gaugeLabel('$12.34')).toMatchObject({ lines: ['$12.34'], size: 12 })
    const h = html(createElement(SpendGauge, { spent: null, cap: null, known: true }))
    expect(h).toContain('data-gauge-label="Not reported"')
    expect(h).toMatch(/<tspan x="50" y="[\d.]+">Not<\/tspan><tspan x="50" y="[\d.]+">reported<\/tspan>/)
    // The share's line sits under the label's last line.
    const l = gaugeLabel('Not reported')
    expect(l.shareY).toBeGreaterThan(l.ys[1] + 8)
  })
})

describe('XR-HOLO-CARD: the sheen holds still under reduced motion (spec 0064)', () => {
  const card = () => {
    const set = vi.fn()
    return { set, el: { style: { setProperty: set }, getBoundingClientRect: () => ({ left: 100, top: 50, width: 200, height: 100 }) } }
  }
  it('follows the pointer when motion is allowed', () => {
    const { el, set } = card()
    expect(holoSheen(el, 150, 75, false)).toBe(true)
    expect(set).toHaveBeenCalledWith('--mx', '0.25')
    expect(set).toHaveBeenCalledWith('--my', '0.25')
    expect(holoRest(el, false)).toBe(true)
    expect(set).toHaveBeenCalledWith('--mx', '.5')
  })
  it('writes neither --mx nor --my under reduced motion, on a move or on leaving', () => {
    const { el, set } = card()
    for (const [x, y] of [[100, 50], [300, 150], [180, 90]]) expect(holoSheen(el, x, y, true)).toBe(false)
    expect(holoRest(el, true)).toBe(false)
    expect(set).not.toHaveBeenCalled()
  })
})

describe('XR-M24: the turn card\'s unified diff preview (spec 0064)', () => {
  // A real unified diff: git's own output for two files written here.
  const gitDiff = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'spec0064-diff-'))
    try {
      writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1\nexport const b = 2\n-- not a header\nexport const c = 3\n')
      writeFileSync(path.join(dir, 'b.ts'), 'export const a = 1\nexport const b = 20\nexport const c = 3\nexport const d = 4\n')
      try {
        return execFileSync('git', ['diff', '--no-index', '--no-color', 'a.ts', 'b.ts'], { cwd: dir, encoding: 'utf8' })
      } catch (e) { return String((e as { stdout?: string }).stdout ?? '') }  // exit 1: the files differ
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }

  it('reads only `diff` and `changed_files` from a step\'s output, and a dry run\'s declared paths from loop.runs', () => {
    expect(STEPS_SQL).toContain(`left(output ->> 'diff', ${DIFF_MAX})`)
    expect(STEPS_SQL).toContain("output -> 'changed_files'")
    expect(STEPS_SQL).not.toMatch(/\boutput\b(?! ->)/)  // never the whole output
    expect(RUN_SQL).toContain("(to_jsonb(r) ->> 'changed_files_json') AS changed_files_json")
    expect(pathList('["src/a.ts","docs/b.md"]')).toEqual(['src/a.ts', 'docs/b.md'])
    expect(pathList('[]')).toBeUndefined()
    expect(pathList('not json')).toBeUndefined()
    expect(pathList([1, 'x'])).toEqual(['x'])
  })

  it('parses git\'s diff into files, hunks and signed lines, a "--- " line inside a hunk staying content', () => {
    const text = gitDiff()
    expect(text).toContain('@@')
    const files = parseUnifiedDiff(text)
    expect(files).toHaveLength(1)
    expect(files[0].path).toBe('b.ts')
    expect(files[0].added).toBe(2)
    expect(files[0].removed).toBe(2)
    const lines = files[0].hunks.flatMap((h) => h.lines)
    expect(lines).toContainEqual({ sign: '-', text: '-- not a header' })
    expect(lines).toContainEqual({ sign: '+', text: 'export const b = 20' })
    expect(parseUnifiedDiff('')).toEqual([])
    expect(parseUnifiedDiff('no diff here\n+ not in a hunk')).toEqual([])
    const big = `--- a/x\n+++ b/x\n@@ -1,0 +1,${DIFF_LINES + 5} @@\n${Array.from({ length: DIFF_LINES + 5 }, (_, i) => `+line ${i}`).join('\n')}\n`
    const cut = parseUnifiedDiff(big)[0]
    expect(cut.hunks[0].lines).toHaveLength(DIFF_LINES)
    expect(cut.omitted).toBe(5)
  })

  it('on the recording: builder\'s newest turn is in the newest run that reached a builder node, and with no diff the card says so', () => {
    // The newest run of a graph with a builder node is hook-loop's, which never reached it; the page reads on to the next.
    const candidates = turnRuns('builder', RUNS, BUNDLED_GRAPHS)
    expect(candidates[0].run_id).toBe('rec-hook')
    expect(turnView('builder', RUNS, candidates[0], REC.details['rec-hook'].steps, BUNDLED_GRAPHS).turn).toBeNull()
    const run = candidates.find((r) => turnView('builder', RUNS, r, REC.details[r.run_id].steps, BUNDLED_GRAPHS).turn)!
    expect(run.run_id).not.toBe('rec-hook')
    const view = turnView('builder', RUNS, run, REC.details[run.run_id].steps, BUNDLED_GRAPHS)
    expect(view.turn).toMatchObject({ runId: run.run_id, diff: null })
    const h = html(createElement(AgentTurnCard, { view, now: NOW }))
    expect(h).toContain(`data-turn="${run.run_id}:`)
    expect(h).toContain('data-hunks="0"')
    expect(h).toContain('No diff recorded for this turn')
  })

  it('with git\'s diff on the recorded build step, the card draws its hunks with + and - tinted', () => {
    const steps = REC.details['rec-pr-review'].steps.map((s) => (s.node_id === 'build' ? { ...s, diff: gitDiff(), changed_files: ['b.ts'] } : s))
    const view = turnView('builder', RUNS, byId('rec-pr-review'), steps, BUNDLED_GRAPHS)
    expect(view.turn?.diffNode).toBe('build')
    expect(view.turn?.changedFiles).toEqual(['b.ts'])
    const h = html(createElement(AgentTurnCard, { view, now: NOW }))
    expect(h).toContain('data-hunks="1"')
    expect(h).toContain('data-diff-file="b.ts"')
    expect(h).toMatch(/class="hv-udiff-l add" data-sign="\+">\+export const b = 20/)
    expect(h).toMatch(/class="hv-udiff-l del" data-sign="-">-export const b = 2\n/)
    expect(h).not.toContain('No diff recorded')
    expect(html(createElement(DiffPreview, { files: view.turn!.diff! }))).toContain('aria-label="Unified diff"')
    // A reviewer's turn on the same run shows the builder's diff, named by its node.
    const rv = turnView('reviewer', RUNS, byId('rec-pr-review'), steps, BUNDLED_GRAPHS)
    expect(rv.turn?.node).not.toBe('build')
    expect(rv.turn?.diffNode).toBe('build')
  })

  it('pathList and sanitizeDiff drop sensitive/non-relative paths and redact credentials before rendering', async () => {
    const { isSafeRepoPath, pathList, sanitizeDiff } = await import('../src/lib/diff-sanitize')
    const absMac = ['', 'Users', 'alice', 'secret.txt'].join('/')
    expect(isSafeRepoPath('services/web/src/app.ts')).toBe(true)
    expect(isSafeRepoPath(absMac)).toBe(false)
    expect(isSafeRepoPath('/etc/passwd')).toBe(false)
    expect(isSafeRepoPath('../outside.ts')).toBe(false)
    expect(isSafeRepoPath('.env')).toBe(false)
    expect(isSafeRepoPath('deploy/.env.production')).toBe(false)
    expect(isSafeRepoPath('certs/server.key')).toBe(false)
    expect(isSafeRepoPath('config/client-secrets.yaml')).toBe(false)
    expect(pathList(['src/ok.ts', '.env', absMac, '../escape.ts', 'certs/tls.pem', 'README.md'])).toEqual(['src/ok.ts', 'README.md'])

    const fakeTok = ['ghp', '_1234567890abcdefghij1234567890'].join('')
    const fakeKey = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')
    const fakeKeyEnd = ['-----END', 'PRIVATE KEY-----'].join(' ')
    const dirtyDiff = [
      'diff --git a/.env b/.env',
      '--- a/.env',
      '+++ b/.env',
      '@@ -1 +1 @@',
      '-OLD=1',
      '+DATABASE_PASSWORD=supersecretvalue',
      'diff --git a/src/cfg.ts b/src/cfg.ts',
      '--- a/src/cfg.ts',
      '+++ b/src/cfg.ts',
      '@@ -1,5 +1,6 @@',
      ' export const ok = true',
      `+const tok = "${fakeTok}"`,
      '+const auth = "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NSJ9.signaturepart123"',
      '+const dsn = "postgresql://admin:mySecretPass99@db.example/app"',
      '+const api_key = "very_secret_key_value"',
      '+TOKEN=standalone_secret_tok',
      '+MY_CUSTOM_TOKEN="quoted_secret_tok"',
      `+const localPath = "${absMac}"`,
      `+${fakeKey}`,
      '+MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC',
      `+${fakeKeyEnd}`,
    ].join('\n')

    const clean = sanitizeDiff(dirtyDiff) ?? ''
    expect(clean).not.toContain('.env')
    expect(clean).not.toContain('supersecretvalue')
    expect(clean).not.toContain(fakeTok)
    expect(clean).not.toContain('mySecretPass99')
    expect(clean).not.toContain('very_secret_key_value')
    expect(clean).not.toContain('standalone_secret_tok')
    expect(clean).not.toContain('quoted_secret_tok')
    expect(clean).not.toContain('MIIEvgIBADAN')
    expect(clean).not.toContain(absMac)
    expect(clean).toContain('[redacted]')
    expect(clean).toContain('[redacted private key]')
    expect(clean).toContain('[redacted-path]')

    const parsed = parseUnifiedDiff(dirtyDiff)
    expect(parsed.map((f) => f.path)).toEqual(['src/cfg.ts'])
    const rendered = html(createElement(DiffPreview, { files: parsed }))
    expect(rendered).not.toContain(fakeTok)
    expect(rendered).not.toContain('mySecretPass99')
    expect(rendered).not.toContain('MIIEvgIBADAN')
  })
})

describe('the recorded events light the components not yet replayed (spec 0064)', () => {
  const g = buildLivingGraph(REC.runtime_facts, NODE_CAP, { showValues: true })
  const ids = new Set(g.nodes.map((n) => n.id))
  const xr = { tags: verbTags(EVENTS, ids), orbs: orbPaths(EVENTS, ids), pulses: linkPulses(EVENTS, ids), arcs: contradictionArcs(EVENTS, ids) }
  const comets = cometsFromEvents(g.edges, EVENTS, xr.pulses)

  it('XR-T01, H12, H45, H47: the 3D stage animates the verb tags, orbs, pulses and comets at their projected points', () => {
    expect(xr.tags.length).toBeGreaterThan(0)
    expect(xr.orbs.length).toBeGreaterThan(0)
    expect(xr.pulses.length).toBeGreaterThan(0)
    expect(comets.length).toBeGreaterThan(0)
    // The stage's own rule: it draws a frame each tick for this activity, never under reduced motion, and idles on none.
    const touches = new Map()
    expect(stageAnimates({ reduced: false, comets, touches, xr })).toBe(true)
    expect(stageAnimates({ reduced: true, comets, touches, xr })).toBe(false)
    expect(stageAnimates({ reduced: false, comets: [], touches, xr: { tags: [], orbs: [], pulses: [], arcs: [] } })).toBe(false)
    // The 3D layout, the camera fitted to it, and each node projected to a 900 x 560 stage, as the stage does.
    const L = layoutFacts3D(g)
    L.run(600)
    const n = g.nodes.length
    const cx = L.x.reduce((s, v) => s + v, 0) / n, cy = L.y.reduce((s, v) => s + v, 0) / n, cz = L.z.reduce((s, v) => s + v, 0) / n
    const r = Math.max(10, ...g.nodes.map((_, i) => Math.hypot(L.x[i] - cx, L.y[i] - cy, L.z[i] - cz)))
    const W = 900, H = 560
    const cam: Camera = { yaw: 0.5, pitch: 0.3, dist: fitDistance(r, W, H), tx: cx, ty: cy, tz: cz }
    const vp = viewProjection(cam, W, H)
    const index = new Map(g.nodes.map((nd, i) => [nd.id, i]))
    const at = (id: string) => { const i = index.get(id); if (i === undefined) return null; const p = project(vp, L.x[i], L.y[i], L.z[i], W, H); return p ? { x: p.x, y: p.y, r: 6 } : null }
    const on = (x: unknown, y: unknown) => typeof x === 'number' && typeof y === 'number' && x >= 0 && x <= W && y >= 0 && y <= H
    // Verb tags: AGENT / VERB written beside the node, on the stage.
    const tags = recordingCtx()
    paintVerbTags(tags.ctx, xr.tags, at, TONES, 1000, false, W)
    const written = tags.calls.filter((c) => c.op === 'fillText')
    expect(written.length).toBe(xr.tags.filter((t) => at(t.node)).length)
    expect(written.length).toBeGreaterThan(0)
    expect(String(written[0].args[0])).toMatch(/ \/ [A-Z]+/)
    for (const w of written) expect(on(w.args[1], w.args[2])).toBe(true)
    // Orbs and link pulses draw at the projected nodes.
    for (const paint of [(c: CanvasRenderingContext2D) => paintAgentOrbs(c, xr.orbs, at, TONES, 1000, false), (c: CanvasRenderingContext2D) => paintLinkPulses(c, xr.pulses, at, TONES, 1000, false)]) {
      const rec = recordingCtx()
      paint(rec.ctx)
      expect(rec.calls.filter((c) => c.op === 'arc' && on(c.args[0], c.args[1])).length).toBeGreaterThan(0)
    }
    // Comets: a head travelling along each named edge; two times, two places (moving), and still under reduced motion.
    const curve = (cm: (typeof comets)[number]) => (u: number) => { const a = at(cm.from), b = at(cm.to); return a && b ? { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u } : null }
    const heads = (t: number, still: boolean) => {
      const rec = recordingCtx()
      paintComets(rec.ctx, comets.map((cm) => ({ ...cm, curve: curve(cm) })), TONES, t, still)
      return rec.calls.filter((c) => c.op === 'arc').map((c) => `${(c.args[0] as number).toFixed(2)},${(c.args[1] as number).toFixed(2)}`)
    }
    expect(heads(0, false).length).toBeGreaterThan(0)
    expect(heads(0, false)).not.toEqual(heads(700, false))
    expect(heads(0, true)).toEqual(heads(700, true))
  })

  it('XR-H47: no contradiction pulse is made up: loop-engine recorded none, so no arc is drawn', () => {
    expect(EVENTS.some((e) => e.kind === 'fact_contradicted')).toBe(false)
    expect(xr.arcs).toEqual([])
  })

  it('XR-H15: the hand-off flow draws a band for each pair of runs that messaged each other', () => {
    const flows = handoffFlows(EVENTS)
    expect(flows.length).toBeGreaterThan(0)
    const h = html(createElement(HandoffFlow, { events: EVENTS }))
    live(h)
    expect(h).toContain(`data-handoffs="${Math.min(8, flows.length)}"`)
    expect(h).toContain(`data-flow="${flows[0].from}&gt;${flows[0].to}"`)
  })

  it('XR-H27: the task pick-up strip shows the coordination cards (the lead\'s hand-off to its helper)', () => {
    const cards = taskPickups(EVENTS)
    expect(cards.length).toBeGreaterThan(0)
    const h = html(createElement(TaskPickupStrip, { events: EVENTS, now: NOW }))
    live(h)
    expect(h).toContain('data-pickup="agent_coordination"')
  })

  it('XR-H49: the entropy trace plots each recorded step (spec 0072: deep-research-verify-loop\'s gather now opens the fan)', () => {
    expect(searchFan(EVENTS).filter((n) => n.depth === 1).map((n) => n.label)).toEqual(['gather'])
    const trace = entropyTrace(EVENTS)
    expect(trace.length).toBeGreaterThan(10)
    const h = html(createElement(SearchFanTrace, { events: EVENTS }))
    live(h)
    expect(h).toContain(`data-trace="${trace.length}"`)
    expect(h.match(/data-sample="/g)?.length).toBe(trace.length)
  })

  it('XR-T10, H26: /agents/[agent]\'s deck on the recording: the stat sheet\'s runs read, the turn card and the cursor', () => {
    const turn = turnView('builder', RUNS, byId('rec-pr-review'), REC.details['rec-pr-review'].steps, BUNDLED_GRAPHS)
    const h = html(createElement(AgentDetailDeck, { initial: EVENTS, poll: false, now: NOW, agent: 'builder', fleet: ['builder', 'reviewer'], turn,
      stats: { sectionsDefined: 5, sectionsTotal: 5, fieldsKnown: 26, fieldsTotal: 32, tools: 2, budgetLeft: null } }))
    // Five stats, each on its own row; builder's own events name no run (loop events name their graph), so its
    // verification row says "no runs yet" rather than a made-up rate.
    expect(h.match(/class="xr-stat20-row"/g)?.length).toBe(5)
    expect(h).toMatch(/data-stat="Verification rate"[^>]*data-known="false"/)
    // The holo card's fleet shows the recording's agents at work.
    expect(h).toContain('data-fleet="hook-loop/v1"')
    expect(h).toContain('xr-verb xr-v-running')
    expect(h).toContain('data-testid="agent-turn-card"')
    expect(h).toContain('data-turn="rec-pr-review:')
    // Each agent's cursor: its newest event; the graph the builder's turn ran in is one of them, acting.
    const cursors = agentCursors(EVENTS)
    const pr = cursors.find((c) => c.agent === 'pr-review-loop/v1')
    expect(pr).toBeDefined()
    expect(pr!.count).toBeGreaterThan(1)
    expect(pr!.verb).not.toBe('standing by')
  })

  it('XR-AGENTS-AT-WORK: on the recording an agent\'s bot head floats (a keyframe that moves it a non-zero distance)', () => {
    const scenes = agentScenes(EVENTS, [], NOW)
    const awake = scenes.filter((s) => s.active)
    expect(awake.length).toBeGreaterThan(0)
    const strip = html(createElement(AgentsAtWorkStrip, { scenes }))
    live(strip)
    // Spec 0068: an awake bot walks (hub-walk) and its head bobs a step at a time (hub-step).
    expect(strip.match(/class="xr-bot walking hub-walk"[^>]*data-awake="true"/g)?.length).toBe(Math.min(16, awake.length))
    expect(strip.match(/class="xr-bot-head hub-step"/g)?.length).toBe(Math.min(16, awake.length))
    expect(html(createElement(OneScenePerAgent, { scenes, now: NOW }))).toMatch(/class="xr-scene on"/)
    // The float moves the head: its keyframe translates it by a non-zero amount, so its box's bounds change.
    const kf = /@keyframes hub-orbit-float \{([^@]*)\}\s*\n/.exec(css('motion.css'))?.[1] ?? ''
    const shifts = [...kf.matchAll(/translateY\((-?[\d.]+)px\)/g)].map((m) => Math.abs(Number(m[1])))
    expect(Math.max(...shifts)).toBeGreaterThan(0)
  })
})

describe('XR-MILESTONE-OVERNIGHT: the overnight strip on the first screen (spec 0064)', () => {
  it('counts the recording\'s overnight changes in one row, each a link to its page', () => {
    const h = html(createElement(ChangedOvernightStrip, { events: EVENTS, now: NOW }))
    expect(Number(/data-overnight-total="(\d+)"/.exec(h)?.[1])).toBeGreaterThan(0)
    expect(h).toContain('href="/runs"')
    expect(h).not.toContain('Quiet overnight')
    expect(html(createElement(ChangedOvernightStrip, { events: [], now: NOW }))).toContain('Quiet overnight')
  })
  it('sits in the Command Center\'s top grid right under the milestone track', () => {
    const h = html(createElement(HomeActivityDeck, { initial: EVENTS, poll: false, now: NOW, facts: 6, graphs: 19, lead: createElement('p', null, 'hero') }))
    const ms = h.indexOf('data-testid="home-milestones"'), ov = h.indexOf('data-testid="home-changed-overnight"')
    expect(ms).toBeGreaterThan(0)
    expect(ov).toBeGreaterThan(ms)
    expect(css('app.css')).toContain('grid-template-areas: "hero ns ask" "ms ms ms" "ov ov ov"')
  })
})

describe('spec 0064\'s files keep the rules', () => {
  it('has no hex colour in the changed components', () => {
    for (const f of ['components/GuardrailVisuals.tsx', 'components/interactions/HoloAgentCard.tsx', 'components/interactions/AgentInteractions.tsx', 'components/interactions/HomeInteractions.tsx']) {
      expect(readFileSync(path.join(__dirname, '..', 'src', f), 'utf8'), f).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })
})
