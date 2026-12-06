// Spec 0047: loop-engine's scheduled loop triggers (loop.scheduled_triggers), as /loops shows and edits them. The types,
// the rules restated (loop-engine's scheduler.py is the authority) and the page's own helpers; no call, no file.

export const SCHEDULE_ID_RE = /^sch-[0-9a-f]{8,64}$/
export const INTERVAL_MIN = 60
export const INTERVAL_MAX = 604_800
export const SCHEDULE_NAME_MAX = 128
export const SCHEDULE_INPUTS_MAX = 32
export const SCHEDULE_INPUT_MAX = 4000
export const INPUT_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/
export const GRAPH_ID_RE = /^[a-z][a-z0-9-]{0,63}\/v[0-9]{1,3}$/

export interface SchedulePayload { inputs: Record<string, string>; dry_run: boolean }
export interface Schedule {
  schedule_id: string; name: string; graph_id: string; agent_id: string | null; interval_seconds: number; payload: SchedulePayload
  enabled: boolean; last_run_id: string | null; last_run_at: string | null; next_run_at: string | null; last_error: string | null
  created_by: string; created_at: string; updated_at: string
}
export interface ScheduleList { scheduler_enabled: boolean; tick_seconds: number; dispatch_enabled: boolean; schedules: Schedule[]; count: number }
export interface ScheduleTriggered { schedule: Schedule; run_id: string; status: 'RUNNING' }

/** What the Scheduled Loops panel shows on first paint: the list, or why there is none. */
export interface SchedulesView { state: 'off' | 'signed_out' | 'admin_only' | 'on' | 'error'; list: ScheduleList | null; note: string | null; canWrite: boolean }

/** The intervals the form offers; any whole number of seconds from 60 to 604,800 is allowed through the API. */
export const INTERVAL_CHOICES: { seconds: number; label: string }[] = [
  { seconds: 300, label: 'every 5 min' }, { seconds: 900, label: 'every 15 min' }, { seconds: 3600, label: 'every hour' },
  { seconds: 21_600, label: 'every 6 h' }, { seconds: 86_400, label: 'every day' }, { seconds: 604_800, label: 'every week' },
]

/** An interval in human form: "every 15 min", "every 6 h", "every day", "every 90 s". */
export function intervalText(seconds: number): string {
  const unit = (n: number, one: string, many = `${one}s`) => (n === 1 ? `every ${one}` : `every ${n} ${many}`)
  if (seconds % 604_800 === 0) return unit(seconds / 604_800, 'week')
  if (seconds % 86_400 === 0) return unit(seconds / 86_400, 'day')
  if (seconds % 3600 === 0) return seconds === 3600 ? 'every hour' : `every ${seconds / 3600} h`
  if (seconds % 60 === 0) return `every ${seconds / 60} min`
  return `every ${seconds} s`
}

/** A time as the panel shows it: "2026-12-06 12:00 UTC", or a dash. */
export const whenText = (t: string | null) => (t ? `${t.replace('T', ' ').slice(0, 16)} UTC` : '—')

/** The form's "key=value" lines as a run's inputs, or why they are not. */
export function parseInputLines(text: string): { inputs: Record<string, string> } | { error: string } {
  const inputs: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const at = line.indexOf('=')
    if (at < 1) return { error: `"${line.slice(0, 40)}" is not key=value` }
    const key = line.slice(0, at).trim()
    const value = line.slice(at + 1).trim()
    if (!INPUT_KEY_RE.test(key)) return { error: `${key.slice(0, 40)}: an input's name is lower-case snake_case` }
    if (value.length > SCHEDULE_INPUT_MAX || value.includes('\0')) return { error: `${key}: a value is at most ${SCHEDULE_INPUT_MAX} characters` }
    inputs[key] = value
  }
  if (Object.keys(inputs).length > SCHEDULE_INPUTS_MAX) return { error: `at most ${SCHEDULE_INPUTS_MAX} inputs` }
  return { inputs }
}

/** Inputs as the form's lines again. */
export const inputLines = (inputs: Record<string, string>) => Object.entries(inputs).map(([k, v]) => `${k}=${v}`).join('\n')

export interface ScheduleForm { name: string; graph_id: string; interval_seconds: string; inputs: string; dry_run: boolean; enabled: boolean }
export const BLANK_SCHEDULE: ScheduleForm = { name: '', graph_id: '', interval_seconds: '3600', inputs: '', dry_run: true, enabled: false }

/** The New Schedule form as POST /api/v1/workbench/schedules' body, or the first thing wrong with it. */
export function scheduleBody(f: ScheduleForm): { body: Record<string, unknown> } | { error: string } {
  const name = f.name.trim()
  if (!name || name.length > SCHEDULE_NAME_MAX) return { error: `Name is 1 to ${SCHEDULE_NAME_MAX} characters` }
  if (!f.graph_id) return { error: 'Choose a graph' }
  const seconds = Number(f.interval_seconds)
  if (!Number.isInteger(seconds) || seconds < INTERVAL_MIN || seconds > INTERVAL_MAX) return { error: `The interval is ${INTERVAL_MIN} to ${INTERVAL_MAX.toLocaleString('en-US')} seconds` }
  const parsed = parseInputLines(f.inputs)
  if ('error' in parsed) return { error: `Inputs: ${parsed.error}` }
  return { body: { name, graph_id: f.graph_id, interval_seconds: seconds, payload: { inputs: parsed.inputs, dry_run: f.dry_run }, enabled: f.enabled } }
}

/** The badge at the panel's head: honest about a scheduler that does not tick. */
export function schedulerBadge(list: Pick<ScheduleList, 'scheduler_enabled' | 'tick_seconds'> | null): { on: boolean; text: string } {
  if (!list) return { on: false, text: 'Scheduler unknown' }
  return list.scheduler_enabled ? { on: true, text: `Scheduler active · ticks every ${list.tick_seconds} s` } : { on: false, text: 'Scheduler paused (manual Run Now available)' }
}
