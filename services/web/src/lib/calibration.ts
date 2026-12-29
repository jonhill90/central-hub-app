// SPEC-0131/0135: the eight-question calibration behind /profile. Pure data and functions: the questions, what each pick
// means in plain words, the live compare call, the offline examples and the save through /api/v1/profile/rules. A rule
// is a preference agents read; it never widens what an agent's tools or approvals allow.
import type { CompareReply, CompareResponse, OperatorProfile, SoftRule } from './operator-profile'

export const CHOICES = ['a', 'b', 'both', 'depends', 'skip'] as const
export type Choice = (typeof CHOICES)[number]
type Picked = Exclude<Choice, 'skip'>

export type Tone = 'ok' | 'warn' | 'bad' | 'idle'
/** A small drawing of the reply a pick asks for. */
export type Preview =
  | { kind: 'table'; head: readonly string[]; rows: readonly (readonly string[])[]; more?: string }
  | { kind: 'status'; rows: readonly (readonly [Tone, string, string])[] }
  | { kind: 'flow'; steps: readonly string[] }
  | { kind: 'text'; lines: readonly string[] }
export interface Option { title: string; previews: readonly Preview[] }
export interface Question {
  id: string
  /** The jump pill and summary label. */
  short: string
  title: string
  appliesTo: string
  a: Option
  b: Option
  rules: Record<Picked, string>
}

const text = (...lines: string[]): Preview => ({ kind: 'text', lines })

export const QUESTIONS: readonly Question[] = [
  {
    id: 'format', short: 'Lead format', appliesTo: 'The first thing in a reply',
    title: 'You ask how the deploy pipeline works. What should the reply lead with?',
    a: { title: 'Diagram or compact table', previews: [{ kind: 'flow', steps: ['PR', 'CI', 'image', 'rollout'] }, { kind: 'table', head: ['Stage', 'Gate'], rows: [['CI', 'tests'], ['rollout', 'health check']] }] },
    b: { title: 'Prose', previews: [text('The pipeline begins when a pull request opens. CI runs the tests, then an image is built and rolled out once the health check passes.')] },
    rules: {
      a: 'Lead with a small diagram or compact table, then only the prose it needs.',
      b: 'Explain in short plain prose; use a diagram or table only when I ask.',
      both: 'Lead with a small diagram or compact table, then a short prose walkthrough.',
      depends: 'Use a diagram or table for systems and comparisons, prose for single ideas.',
    },
  },
  {
    id: 'proof', short: 'Proof tags', appliesTo: 'Claims about what is true or done',
    title: 'An agent says the fix is live. How should it back that up?',
    a: { title: 'Strict evidence tags', previews: [{ kind: 'status', rows: [['ok', 'measured live', 'GET /health returned 200'], ['idle', 'sourced', 'deploy.yml line 41'], ['warn', 'inferred', 'mobile also fixed']] }] },
    b: { title: 'Casual', previews: [text('The fix is live and everything looks good on my end.')] },
    rules: {
      a: 'Tag every factual claim [measured live], [sourced] or [inferred]; never say done without proof.',
      b: 'State results plainly without evidence tags; give proof when I ask.',
      both: 'Say the result plainly first, then list the proof with [measured live] or [sourced] tags.',
      depends: 'Tag claims about live systems, money or data; speak plainly for small talk and drafts.',
    },
  },
  {
    id: 'autonomy', short: 'Autonomy', appliesTo: 'Reversible engineering work',
    title: 'A test fails and the fix is obvious. What should the agent do?',
    a: { title: 'Do the reversible work', previews: [{ kind: 'status', rows: [['ok', 'done', 'patched the parser'], ['ok', 'done', 'tests 42/42'], ['ok', 'done', 'opened a PR'], ['warn', 'asks', 'before merge or delete']] }] },
    b: { title: 'Ask first', previews: [text('I found the cause in the parser. May I change it, run the tests and open a PR?')] },
    rules: {
      a: 'Do reversible work (code, tests, PRs) without asking; ask before anything hard to undo.',
      b: 'Propose the change and wait for my yes before editing code or opening a PR.',
      both: 'Do reversible code and test work right away; ask before opening a PR.',
      depends: 'Act on small reversible fixes; ask first when the change is wide or the intent unclear.',
    },
  },
  {
    id: 'ideas', short: 'Idea drops', appliesTo: 'New ideas added during a task',
    title: 'Mid-task you drop a new idea. What should happen?',
    a: { title: 'Capture, bucket, stay on task', previews: [{ kind: 'table', head: ['Idea', 'Bucket'], rows: [['export button', 'ACT next'], ['dark mode', 'PARK']] }, { kind: 'status', rows: [['ok', 'WIP 1', 'still fixing the parser']] }] },
    b: { title: 'Switch immediately', previews: [{ kind: 'status', rows: [['warn', 'paused', 'parser fix'], ['ok', 'started', 'export button']] }] },
    rules: {
      a: 'Capture each mid-task idea as ACT or PARK, confirm it, and finish the current task first.',
      b: 'When I raise a new idea mid-task, switch to it right away and note what was paused.',
      both: 'Capture each mid-task idea as ACT or PARK; switch only when I say it is urgent.',
      depends: 'Switch for urgent or blocking ideas; otherwise capture as ACT or PARK and continue.',
    },
  },
  {
    id: 'status', short: 'Status reports', appliesTo: 'Status and progress reports',
    title: 'You ask where things stand. What belongs in the report?',
    a: { title: 'Only your asks, four statuses', previews: [{ kind: 'status', rows: [['ok', 'Done', 'login fix'], ['idle', 'Doing', 'export button'], ['warn', 'Needs you', 'pick a layout'], ['bad', 'Blocked', 'DNS record']] }] },
    b: { title: 'Full activity log', previews: [text('09:02 read 14 files', '09:05 searched for the parser', '09:09 ran lint', '09:14 retried CI', '… 31 more lines')] },
    rules: {
      a: 'Report only the things I asked for, each as Done, Doing, Needs you or Blocked.',
      b: 'Report the full activity log, including internal steps and retries.',
      both: 'Lead with my asks as Done, Doing, Needs you or Blocked; keep the activity log below.',
      depends: 'Report my asks in four statuses; add the activity log only while debugging.',
    },
  },
  {
    id: 'failure', short: 'Failures', appliesTo: 'Errors and mistakes',
    title: 'Something breaks. What do you want to read first?',
    a: { title: 'Root cause and live fix', previews: [{ kind: 'status', rows: [['bad', 'cause', 'disk full on the runner'], ['idle', 'fixing', 'pruning old images now']] }] },
    b: { title: 'Apology and options', previews: [text('Sorry about that. There are a few ways we could approach it: clear the cache, add disk, or move the runner. Which would you like?')] },
    rules: {
      a: 'On failure give the root cause in one line and the fix already under way; no apology.',
      b: 'On failure, acknowledge it and lay out recovery options before acting.',
      both: 'On failure give the one-line root cause and fix under way, then other options.',
      depends: 'Fix reversible failures at once with a one-line cause; offer options for risky ones.',
    },
  },
  {
    id: 'decisions', short: 'Decisions', appliesTo: 'Choices and disagreements',
    title: 'You propose an approach the agent thinks is wrong. What should it do?',
    a: { title: 'Recommend and push back', previews: [{ kind: 'status', rows: [['warn', 'disagree', 'polling adds 30s lag'], ['ok', 'do this', 'use the webhook']] }] },
    b: { title: 'Open options', previews: [{ kind: 'table', head: ['Option', 'Trade-off'], rows: [['polling', 'simple, slower'], ['webhook', 'fast, more setup']] }, text('Whichever you prefer.')] },
    rules: {
      a: 'Give one direct recommendation and push back with evidence when I am wrong.',
      b: 'Lay out the options and trade-offs neutrally and let me choose.',
      both: 'Name your recommendation with evidence, then the other options in a short table.',
      depends: 'Recommend directly on technical matters; give open options on taste and product calls.',
    },
  },
  {
    id: 'density', short: 'Table density', appliesTo: 'Tables and long lists',
    title: 'The result has 23 rows. How much should you see?',
    a: { title: 'Five rows, then +N more', previews: [{ kind: 'table', head: ['Test', 'ms'], rows: [['auth', '910'], ['search', '640'], ['export', '420']], more: '+20 more' }] },
    b: { title: 'The full list', previews: [{ kind: 'table', head: ['Test', 'ms'], rows: [['auth', '910'], ['search', '640'], ['export', '420'], ['login', '300'], ['sync', '280'], ['feed', '270'], ['mail', '260'], ['tags', '250']] }] },
    rules: {
      a: 'Cap tables and lists at 5 rows and end with "+N more".',
      b: 'Show complete tables and lists without truncating.',
      both: 'Show 5 rows and "+N more", with the full list available below.',
      depends: 'Cap at 5 rows in chat; show full lists in files and when I ask.',
    },
  },
]

export type Answers = Record<string, Choice>

export const PRESETS: readonly { id: string; label: string; answers: Answers }[] = (
  [
    ['operator', 'Operator High-Signal (Recommended)', ['a', 'a', 'a', 'a', 'a', 'a', 'a', 'a']],
    ['balanced', 'Balanced Engineering', ['both', 'depends', 'depends', 'a', 'both', 'a', 'both', 'depends']],
    ['detailed', 'Detailed Walkthrough', ['both', 'both', 'b', 'a', 'both', 'b', 'b', 'b']],
  ] as const
).map(([id, label, picks]) => ({
  id, label, answers: Object.fromEntries(QUESTIONS.map((q, i) => [q.id, picks[i] as Choice])),
}))

export function answeredCount(answers: Answers): number {
  return QUESTIONS.filter((q) => answers[q.id] && answers[q.id] !== 'skip').length
}

export interface DerivedRule { id: string; short: string; directive: string }

/** The exact rule text each pick stands for, in question order. Skipped and unanswered questions give none. */
export function deriveRules(answers: Answers): DerivedRule[] {
  return QUESTIONS.flatMap((q) => {
    const c = answers[q.id]
    return c && c !== 'skip' ? [{ id: q.id, short: q.short, directive: q.rules[c] }] : []
  })
}

export function questionFor(directive: string): Question | undefined {
  return QUESTIONS.find((q) => Object.values(q.rules).includes(directive))
}

// --- this browser ----------------------------------------------------------------------------------------------------

export const ANSWERS_KEY = 'hub_calibration_v2'
type Store = Pick<Storage, 'getItem' | 'setItem'>

export function parseAnswers(raw: string | null): Answers {
  let data: unknown
  try { data = JSON.parse(raw ?? '') } catch { return {} }
  if (!data || typeof data !== 'object') return {}
  const from = data as Record<string, unknown>
  return Object.fromEntries(QUESTIONS.flatMap((q) => (CHOICES.includes(from[q.id] as Choice) ? [[q.id, from[q.id] as Choice]] : [])))
}

export function loadAnswers(store?: Store): Answers {
  try { return parseAnswers((store ?? window.localStorage).getItem(ANSWERS_KEY)) } catch { return {} }
}

/** False when the browser would not keep them (a private window, or storage is full). */
export function storeAnswers(answers: Answers, store?: Store): boolean {
  try { (store ?? window.localStorage).setItem(ANSWERS_KEY, JSON.stringify(answers)); return true } catch { return false }
}

/** Which saved rules the quiz made: rule id to question id. Text never proves who wrote a rule. */
export const RULE_IDS_KEY = 'hub_calibration_rules_v1'
export type OwnedRules = Record<string, string>
/** Retired SPEC-0131 questions whose saved rule a new question now decides, so a save replaces it. */
const LEGACY: Record<string, string> = { morning: 'status', choices: 'decisions', learning: 'format', finish: 'proof' }

export function loadOwnedRules(store?: Store): OwnedRules {
  try {
    const data: unknown = JSON.parse((store ?? window.localStorage).getItem(RULE_IDS_KEY) ?? '')
    if (!data || typeof data !== 'object') return {}
    const known = Object.entries(data).map(([rule, q]) => [rule, LEGACY[String(q)] ?? q])
    return Object.fromEntries(known.filter((e): e is [string, string] => QUESTIONS.some((q) => q.id === e[1])))
  } catch { return {} }
}

export function storeOwnedRules(owned: OwnedRules, store?: Store): boolean {
  try { (store ?? window.localStorage).setItem(RULE_IDS_KEY, JSON.stringify(owned)); return true } catch { return false }
}

// --- saving ----------------------------------------------------------------------------------------------------------

export type Sent<T> = { ok: true; result: T; actor?: string } | { ok: false; error: string }
export type Send = <T>(method: 'GET' | 'POST' | 'DELETE', body?: object, query?: string) => Promise<Sent<T>>

export interface SaveReport {
  added: number; replaced: number; unchanged: number; removed: number
  failures: { short: string; error: string }[]
  /** Set when the saved rules could not be read, so nothing was sent. */
  blocked: string | null
  /** True when the browser would not record which rules the quiz made. */
  untracked: boolean
}

/**
 * Store the derived rules as soft preferences. The stored rules are read first, so a rule with the same text is not
 * doubled. A changed pick replaces the rule the quiz made earlier for that question. Only rules whose ids this browser
 * recorded when the quiz made them are ever replaced or removed; every other rule is left alone, whatever its text, as
 * are skipped and unanswered questions.
 */
export async function saveCalibration(answers: Answers, send: Send, store?: Store): Promise<SaveReport> {
  const report: SaveReport = { added: 0, replaced: 0, unchanged: 0, removed: 0, failures: [], blocked: null, untracked: false }
  const stored = await send<OperatorProfile>('GET')
  if (!stored.ok) return { ...report, blocked: stored.error }
  const soft: SoftRule[] = stored.result.soft
  const owned = loadOwnedRules(store)
  // Written after every change, so a save that stops halfway still knows what it made.
  const record = () => { if (!storeOwnedRules(owned, store)) report.untracked = true }
  for (const rule of deriveRules(answers)) {
    const earlier = soft.filter((r) => owned[r.id] === rule.id)
    const same = earlier.find((r) => r.directive === rule.directive) ?? soft.find((r) => r.directive === rule.directive)
    let extra = earlier.filter((r) => r !== same)
    if (same) report.unchanged++
    else {
      const [old, ...rest] = extra
      const sent = await send<{ id?: string }>('POST', { action: 'save', gate: 'preference', directive: rule.directive, priority: old?.priority ?? 0, ...(old ? { id: old.id } : {}) })
      if (!sent.ok) { report.failures.push({ short: rule.short, error: sent.error }); continue }
      if (old) { delete owned[old.id]; report.replaced++ }
      else report.added++
      if (sent.result?.id) owned[sent.result.id] = rule.id
      else report.untracked = true
      record()
      extra = rest
    }
    for (const r of extra) {
      const sent = await send('DELETE', undefined, `?id=${encodeURIComponent(r.id)}`)
      if (sent.ok) { delete owned[r.id]; record(); report.removed++ }
      else report.failures.push({ short: rule.short, error: sent.error })
    }
  }
  return report
}

export interface SaveStatus { kind: 'ok' | 'error'; text: string }

/** What the page says after a save. It says Saved only when every request succeeded. */
export function saveMessage(r: SaveReport): SaveStatus {
  if (r.blocked !== null) return { kind: 'error', text: `Not saved to your profile: ${r.blocked}.` }
  const counts = `${r.added} added, ${r.replaced} replaced, ${r.unchanged} already saved${r.removed ? `, ${r.removed} older removed` : ''}`
  const note = r.untracked ? ' This browser could not record which rules the quiz made, so a later save will leave them in place.' : ''
  if (!r.failures.length) return { kind: 'ok', text: `Saved to your profile: ${counts}.${note}` }
  const why = r.failures.map((f) => `${f.short} (${f.error})`).join('; ')
  // Unchanged rules were not written, so they do not make a failed save partial.
  if (r.added + r.replaced + r.removed === 0) return { kind: 'error', text: `Not saved to your profile. Failed: ${why}.` }
  return { kind: 'error', text: `Only partly saved: ${counts}. Failed: ${why}.${note}` }
}

/** A save only speaks for the picks it sent. If they changed while it ran, it never reports success. */
export function settledStatus(said: SaveStatus, sentRevision: number, currentRevision: number): SaveStatus {
  if (sentRevision === currentRevision) return said
  return { kind: 'error', text: `Your picks changed while saving, so the newest ones are not saved. Save again. Earlier picks: ${said.text}` }
}

// --- live compare ----------------------------------------------------------------------------------------------------

export const COMPARE_API = '/api/v1/profile/compare'
export const COMPARE_PROMPT_MAX = 2000

export const TEST_PROMPTS: readonly { id: string; label: string; prompt: string }[] = [
  { id: 'status', label: 'Status check', prompt: 'Where are we on the login bug, the export button and the flaky CI job? The login fix is merged, export is half built, CI needs a runner I have not approved.' },
  { id: 'failure', label: 'Broken deploy', prompt: 'The deploy failed with "no space left on device" on the build runner. What happened and what now?' },
  { id: 'idea', label: 'Mid-task idea', prompt: 'You are fixing a parser bug. I just thought of it: we should also add dark mode to the export page.' },
  { id: 'design', label: 'Design call', prompt: 'I want to poll the build API every 30 seconds instead of using its webhook. Good idea?' },
]

export type CompareSide = CompareReply
export type CompareResult = CompareResponse
export type Compared = { ok: true; result: CompareResult } | { ok: false; error: string }

const VERDICTS = new Set(['PASS', 'REJECT', 'UNCHECKED'])

const isViolation = (v: unknown): boolean => {
  const x = v as Record<string, unknown> | null
  return !!x && typeof x === 'object'
    && typeof x.id === 'string' && typeof x.gate === 'string'
    && typeof x.directive === 'string' && typeof x.match === 'string'
}

const isSide = (v: unknown): v is CompareSide => {
  const s = v as CompareSide | null
  return !!s && typeof s.text === 'string' && typeof s.words === 'number' && typeof s.latency_ms === 'number'
    && !!s.stop_gate && typeof s.stop_gate.verdict === 'string' && VERDICTS.has(s.stop_gate.verdict)
    && typeof s.stop_gate.checked === 'number'
    && Array.isArray(s.stop_gate.violations) && s.stop_gate.violations.every(isViolation)
    && Array.isArray(s.stop_gate.unchecked) && s.stop_gate.unchecked.every((u) => typeof u === 'string')
}

/** Ask the server for a real reply with and without the rules. Every failure is its own words; no reply is made up. */
export async function runCompare(prompt: string, directives: string[], signal?: AbortSignal): Promise<Compared> {
  try {
    const res = await fetch(COMPARE_API, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
      headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
      body: JSON.stringify({ prompt, directives }),
    })
    const data = await res.json().catch(() => null)
    if (res.ok && data?.ok === true && typeof data.model === 'string' && typeof data.provider === 'string'
      && typeof data.agent_id === 'string' && typeof data.prompt === 'string'
      && typeof data.injected_slice === 'string' && typeof data.injected_bytes === 'number'
      && typeof data.injected_rules === 'number'
      && isSide(data.baseline) && isSide(data.calibrated)) return { ok: true, result: data as CompareResult }
    const said = typeof data?.error === 'string' ? data.error : typeof data?.detail === 'string' ? data.detail : null
    return { ok: false, error: `${res.status}: ${said ?? 'the server did not return a valid comparison'}` }
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError') return { ok: false, error: 'aborted' }
    return { ok: false, error: 'the app could not be reached' }
  }
}

/** How many rules the saved profile holds: priorities, hard boundaries and preferences. A compare of the saved
 *  profile sends no directives, and the engine then compiles these itself. */
export function savedRuleCount(p: OperatorProfile): number {
  return p.priorities.filter((x) => x.directive).length + p.hard.length + p.soft.length
}

export function wordDelta(base: number, mine: number): string {
  if (!base) return 'no baseline words to compare'
  const pct = Math.round((Math.abs(mine - base) / base) * 100)
  return pct === 0 ? 'same length' : `${pct}% ${mine < base ? 'shorter' : 'longer'}`
}

/** UTF-8 size of the picks as the lines an agent would read. The saved slice's size comes from the engine instead. */
export function picksBytes(rules: readonly DerivedRule[]): number {
  return new TextEncoder().encode(rules.map((r) => `- ${r.directive}\n`).join('')).length
}

// --- the offline examples --------------------------------------------------------------------------------------------

export const SCENARIOS = [
  { id: 'status', label: 'Status check', ask: 'Where are we?', uses: ['status', 'proof', 'density', 'format'] },
  { id: 'ideas', label: 'Mid-task idea', ask: 'Also add dark mode to the export page.', uses: ['ideas', 'autonomy', 'decisions'] },
  { id: 'broke', label: 'Something broke', ask: 'Did the deploy go out?', uses: ['failure', 'proof', 'autonomy'] },
] as const
export type ScenarioId = (typeof SCENARIOS)[number]['id']

export const VERBOSE_REPLIES: Record<ScenarioId, string> = {
  status: `Great question! I've put together a comprehensive overview. Since we last spoke, a number of workstreams have progressed, and several smaller items were addressed along the way. Let me know if you'd like me to elaborate on any of them!`,
  ideas: `Love it! Dark mode is a fantastic addition. There are several ways to implement it, each with trade-offs. Should I drop what I'm doing and start now?`,
  broke: `Thanks for checking in! Deploys can fail for many reasons. It appears there may have been an issue related to storage. I'm really sorry about this. Would you like me to look into possible solutions?`,
}

/** Written example lines per question and scenario; `a` and `b` follow the two cards. */
const EXAMPLES: Record<ScenarioId, Record<string, { a: string; b: string }>> = {
  status: {
    status: { a: 'Done: login fix\nDoing: export button\nNeeds you: approve a runner\nBlocked: flaky CI', b: '09:02 read 14 files\n09:09 ran lint\n09:14 retried CI\nThen the login fix merged.' },
    proof: { a: '[measured live] login returns 200\n[inferred] CI flake is the runner', b: 'Login works fine now.' },
    density: { a: 'auth, search, export, login, sync (+3 more)', b: 'auth, search, export, login, sync, feed, mail, tags' },
    format: { a: 'fix → merged → live ✓', b: 'The fix was merged and is now live.' },
  },
  ideas: {
    ideas: { a: 'Parked: dark mode. Still on the parser.', b: 'Pausing the parser. Starting dark mode now.' },
    autonomy: { a: 'Parser fix: tests run, PR opened.', b: 'May I change the parser and open a PR?' },
    decisions: { a: 'My call: theme tokens first; a second stylesheet will drift.', b: 'Theme tokens or a second stylesheet? Your choice.' },
  },
  broke: {
    failure: { a: 'No: the runner disk was full. Pruning images and re-running now.', b: 'No, sorry. We could prune images, add disk or move runners.' },
    proof: { a: '[measured live] disk 100% on the runner', b: 'The disk looked full.' },
    autonomy: { a: 'Re-run started; I will ask before resizing the disk.', b: 'Shall I re-run it?' },
  },
}

/** The reply the picks describe to one scenario, as written example text. No model is asked. */
export function calibratedReply(scenario: ScenarioId, answers: Answers): string {
  const parts = Object.entries(EXAMPLES[scenario]).flatMap(([id, line]) => {
    const c = answers[id]
    if (!c || c === 'skip') return []
    return [c === 'a' ? line.a : c === 'b' ? line.b : c === 'both' ? `${line.a}\n${line.b}` : `Depends on the case:\n${line.a}`]
  })
  return parts.join('\n\n') || 'No pick covers this yet.'
}

// --- the tabs --------------------------------------------------------------------------------------------------------

export const PROFILE_TABS = [
  { id: 'quiz', label: 'Calibration' },
  { id: 'test-drive', label: 'Test Drive' },
  { id: 'rules', label: 'Rules & Harness Sync' },
  { id: 'display', label: 'Display & Account' },
] as const
export type ProfileTab = (typeof PROFILE_TABS)[number]['id']

export function parseProfileTab(raw?: string | null): ProfileTab {
  return PROFILE_TABS.find((t) => t.id === raw)?.id ?? 'quiz'
}
