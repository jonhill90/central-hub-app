// The pickup loop's runner (spec 0013): every two minutes it reads the task board, asks loop.ts what to wake, and wakes
// each project's worker through that worker's API trigger. Off unless HUB_LOOP=on and sign-in is on. It writes only its
// own memory file. Trigger addresses and tokens are files the platform mounts; the app holds none of its own.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { taskNotes } from './hub'
import { decide, fired, type State, type Task, type Wake } from './loop'

const dir = (): string => process.env.HUB_LOOP_DIR ?? '/var/run/hub/loop'
const mem = (): string => process.env.HUB_LOOP_STATE_DIR ?? '/tmp/hub-loop'
const API = 'https://api.anthropic.com/v1/claude_code/routines/%s/fire'
const NAME = /^[a-z][a-z0-9-]{0,40}$/
const TRIGGER = /^trig_[A-Za-z0-9]{10,60}$/
const IDLE_NO_PROJECT = 'loop: no project has a trigger and a token'

export const enabled = (): boolean => (process.env.HUB_LOOP === 'on' || process.env.HUB_LOOP === 'dry-run') && process.env.HUB_AUTH === 'oidc'
const dry = (): boolean => process.env.HUB_LOOP === 'dry-run'   // decide and log, wake nothing, remember nothing

export function tasks(): Task[] {
  const folder = process.env.HUB_LOOP_TASK_DIR ?? ''   // the notebook folder that holds the task notes, set by the platform
  if (!folder) return []
  return taskNotes(folder).filter((n) => n.props.state && /^TASK-\d+/.test(n.props.label ?? '')).map(({ props: p }) => ({
    label: p.label, state: p.state, pickup: p.pickup ?? '', doneWhen: !!p['done-when'], jonAction: !!p['jon-action'],
    waitsOn: (p['waits-on'] ?? '').split(',').map((x) => x.trim()).filter(Boolean), planOrder: /^\d+$/.test(p['plan-order'] ?? '') ? Number(p['plan-order']) : null, doingSince: p['doing-since'] ?? '',
  }))
}

/** {"projects": {"<name>": {"trigger": "trig_..."}}}; the token for a project is the file `token-<name>` beside it. */
export function config(): Record<string, { trigger: string; token: string }> {
  const out: Record<string, { trigger: string; token: string }> = {}
  let raw: { projects?: Record<string, { trigger?: string }> } = {}
  try { raw = JSON.parse(readFileSync(path.join(dir(), 'projects.json'), 'utf8')) } catch { return out }
  for (const [name, c] of Object.entries(raw.projects ?? {})) {
    if (!NAME.test(name) || !TRIGGER.test(String(c?.trigger))) continue
    try { const token = readFileSync(path.join(dir(), 'token-' + name), 'utf8').trim(); if (token) out[name] = { trigger: c.trigger as string, token } } catch { /* no token: this project is not woken */ }
  }
  return out
}

const load = (): State => { try { const s = JSON.parse(readFileSync(path.join(mem(), 'loop.json'), 'utf8')); if (s && s.rings && s.fires) return s } catch { /* first run */ } return { rings: {}, fires: {} } }
const save = (s: State): void => { mkdirSync(mem(), { recursive: true }); const f = path.join(mem(), 'loop.json'); writeFileSync(f + '.part', JSON.stringify(s)); renameSync(f + '.part', f) }

export async function fire(trigger: string, token: string, f: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = await f(API.replace('%s', trigger), { method: 'POST', body: '{}', signal: AbortSignal.timeout(30000), headers: { Authorization: 'Bearer ' + token, 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' } })
    return r.ok
  } catch { return false }
}

let busy = false
/** One pass. Returns a line per wake and per unanswered report, for the log. The memory is written before the call, so a crash counts the wake as sent. */
export async function tick(now: Date = new Date(), f: typeof fetch = fetch): Promise<string[]> {
  if (busy) return ['loop: a pass is already running']
  busy = true
  try {
    const cfg = config()
    const projects = Object.keys(cfg)
    if (!projects.length) return [IDLE_NO_PROJECT]
    const d = decide(tasks(), projects, dry() ? { rings: {}, fires: {} } : load(), now)
    const log: string[] = d.unanswered.map((p) => `loop: ${p} unanswered after 3 wakes; restarts in 60 minutes`)
    let s = d.state
    for (const w of d.wakes as Wake[]) {
      if (dry()) { log.push(`loop: dry-run: would wake ${w.project} for ${w.step} ${w.label}${w.restart ? ' (restart)' : ''}`); continue }
      s = fired(s, w, now); save(s); const ok = await fire(cfg[w.project].trigger, cfg[w.project].token, f); log.push(`loop: woke ${w.project} for ${w.step} ${w.label}${w.restart ? ' (restart)' : ''}: ${ok ? 'sent' : 'refused or no answer'}`) }
    if (!dry()) save(s)
    return log
  } finally { busy = false }
}

export function start(log: (line: string) => void = console.log): () => void {
  if (!enabled() || existsSync(path.join(mem(), 'stop'))) return () => {}
  let idleLogged = false
  const run = () => tick().then((lines) => {
    if (lines.length === 1 && lines[0] === IDLE_NO_PROJECT) {
      if (idleLogged) return
      idleLogged = true
    } else {
      idleLogged = false
    }
    lines.forEach((x) => log(x))
  }).catch((e) => {
    idleLogged = false
    log('loop: pass failed: ' + (e instanceof Error ? e.name : 'error'))
  })
  const timer = setInterval(run, 120000)
  timer.unref()
  void run()
  return () => clearInterval(timer)
}
