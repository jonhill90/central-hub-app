// SPEC-0131: the ten-question calibration quiz behind /profile. Pure data and functions: the questions, what each pick
// means in plain words, the written preview replies, and the save through /api/v1/profile/rules. A pick only ever
// changes how an agent presents things; none of these rules grants a permission.
import type { OperatorProfile, SoftRule } from './operator-profile'

export const CHOICES = ['a', 'b', 'both', 'depends', 'skip'] as const
export type Choice = (typeof CHOICES)[number]
type Picked = Exclude<Choice, 'skip'>

export interface Option { title: string; lines: readonly string[]; actions?: readonly string[] }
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

export const QUESTIONS: readonly Question[] = [
  {
    id: 'morning', short: 'Morning view', appliesTo: 'Morning views and status reports',
    title: 'You open Central Hub in the morning. What do you want to see first?',
    a: { title: 'What needs me?', lines: ['2 decisions waiting', 'Choose a layout', 'Approve a change'], actions: ['Start here'] },
    b: { title: 'What’s happening?', lines: ['14 things finished', '7 things underway', '2 decisions waiting'], actions: ['See everything'] },
    rules: {
      a: 'Open status reports with what needs my decision. Keep everything else behind it.',
      b: 'Open status reports with an overview: finished, underway, then what needs my decision.',
      both: 'Open status reports with what needs my decision, then a short overview of the rest.',
      depends: 'Choose the status report order by context: decisions first when any are waiting.',
    },
  },
  {
    id: 'finish', short: 'Finish updates', appliesTo: 'Updates that say work is finished',
    title: 'How should an agent tell you it finished something?',
    a: { title: 'Short, with proof', lines: ['Done. Your dashboard is working.'], actions: ['See it', 'See proof'] },
    b: { title: 'Three-line summary', lines: ['Your dashboard is working.', 'I fixed the menu, checked it on your phone and confirmed all the buttons work.'], actions: ['See it', 'See proof'] },
    rules: {
      a: 'Report finished work in one line, with a link to the proof.',
      b: 'Report finished work in up to three lines: result, what changed, what was checked, with proof.',
      both: 'Report finished work in one line first, then up to two lines of detail, with proof.',
      depends: 'Keep finish reports to one line for small changes and three lines for larger ones, with proof.',
    },
  },
  {
    id: 'learning', short: 'Learning', appliesTo: 'Explanations of something new',
    title: 'When you need to understand something new, what helps first?',
    a: { title: 'A picture', lines: ['Your idea', '↓ Agent researches', '↓ You choose', '↓ Agent builds'] },
    b: { title: 'An example', lines: ['Imagine remodeling a kitchen. They show you designs, you choose one, and they manage the construction.'] },
    rules: {
      a: 'Explain new things with a small diagram or picture first.',
      b: 'Explain new things with a concrete everyday example first.',
      both: 'Explain new things with a small diagram and one concrete example.',
      depends: 'Explain new things with a diagram for systems and flows, and an example for ideas.',
    },
  },
  {
    id: 'choices', short: 'Choices', appliesTo: 'Questions with several good options',
    title: 'When there are several good choices, how should we present them?',
    a: { title: 'One recommendation', lines: ['I recommend the second design because you can see everything without scrolling.'], actions: ['Try it', 'See alternatives'] },
    b: { title: 'Side by side', lines: ['First design: more room, fewer things visible', 'Second design: more information, everything together'], actions: ['Try first', 'Try second'] },
    rules: {
      a: 'When there are choices, give one recommendation and keep the alternatives one step away.',
      b: 'When there are choices, compare them side by side in a short table.',
      both: 'When there are choices, name your recommendation, then compare the options in a short table.',
      depends: 'Recommend one option for routine choices; compare side by side when trade-offs matter.',
    },
  },
  {
    id: 'progress', short: 'Progress', appliesTo: 'Updates while work is running',
    title: 'While agents are working, how often do you want to hear from them?',
    a: { title: 'Meaningful changes only', lines: ['✓ Research finished', '✓ Preview ready', '! One decision needed'] },
    b: { title: 'Let me watch', lines: ['✓ Research finished', '✓ Design selected', '▶ Building the preview', '○ Checking the buttons', '○ Testing on your phone'] },
    rules: {
      a: 'Send progress updates only for milestones, blockers and decisions.',
      b: 'Show a live checklist of steps while working.',
      both: 'Message me only for milestones and decisions, and keep a live checklist I can open.',
      depends: 'Send milestones for routine work and a live checklist for long or risky work.',
    },
  },
  {
    id: 'ideas', short: 'Idea drop', appliesTo: 'New ideas added during a task',
    title: 'You remember five things while we’re already working. What should happen?',
    a: { title: 'Save quietly, stay focused', lines: ['✓ Saved all five.', 'I’ll keep working on the current task. Review the list whenever you want.'] },
    b: { title: 'Save and suggest buckets', lines: ['✓ Saved all five.', '2 to do today, 2 to research, 1 for later'], actions: ['Looks right', 'Move things'] },
    rules: {
      a: 'When I add ideas mid-task, save every one, confirm the count and keep on the current task.',
      b: 'When I add ideas mid-task, save every one, suggest buckets, then keep on the current task.',
      both: 'When I add ideas mid-task, save every one, keep working, and offer suggested buckets to open later.',
      depends: 'When I add ideas mid-task, save every one, and ask before sorting or changing course.',
    },
  },
  {
    id: 'failure', short: 'Failures', appliesTo: 'Errors and incidents',
    title: 'When something goes wrong, what do you want first?',
    a: { title: 'The recovery', lines: ['The backup failed. I’m retrying it using the other location. Your existing backup is safe.'] },
    b: { title: 'Cause, then recovery', lines: ['The backup failed because the storage filled up. Your existing backup is safe. I’m retrying at the other location.'] },
    rules: {
      a: 'When something fails, lead with what is safe and what you are doing to recover.',
      b: 'When something fails, give the cause, what is safe and the recovery, in that order.',
      both: 'When something fails, lead with the recovery and what is safe, then add the cause.',
      depends: 'When something fails, lead with recovery if it is urgent; otherwise start with the cause.',
    },
  },
  {
    id: 'unfinished', short: 'Unfinished work', appliesTo: 'Work that is not finished',
    title: 'How do you want to see work that hasn’t finished?',
    a: { title: 'A simple progress bar', lines: ['████████░░  8 of 10 finished', '2 remaining'], actions: ['See what’s left'] },
    b: { title: 'A visible list', lines: ['✓ Research', '✓ Design', '✓ Build', '▶ Check the results', '○ Show me'] },
    rules: {
      a: 'Show unfinished work as a count, such as 8 of 10, with what is left one step away.',
      b: 'Show unfinished work as a step-by-step list marked done, now and next.',
      both: 'Show unfinished work as a count first, then the step-by-step list.',
      depends: 'Show a count for unfinished routine work and a step list when I have to follow along.',
    },
  },
  {
    id: 'builds', short: 'New builds', appliesTo: 'Building something new',
    title: 'When we’re building something new, when do you want to see it?',
    a: { title: 'Early, rough', lines: ['Here are two rough versions. Try them before we spend more time building.'] },
    b: { title: 'When ready to judge', lines: ['I checked the alternatives and built a working version. Try it and tell me what you would change.'] },
    rules: {
      a: 'When building something new, show me rough versions early, before the full build.',
      b: 'When building something new, show me a working version I can try and judge.',
      both: 'When building something new, show a rough version early and again when it works.',
      depends: 'Show rough versions early for look and layout, and working versions for behaviour.',
    },
  },
  {
    id: 'corrections', short: 'Corrections', appliesTo: 'When you correct an agent',
    title: 'When you correct an agent, what should happen next?',
    a: { title: 'Ask to make it permanent', lines: ['Fixed. Should all your agents do it this way from now on?'], actions: ['Yes', 'Just this time'] },
    b: { title: 'Save for my review', lines: ['Fixed. I saved your feedback for your next profile review.'], actions: ['Review now', 'Undo'] },
    rules: {
      a: 'After a correction, fix it, then ask whether to make it a permanent rule.',
      b: 'After a correction, fix it and note it for my next profile review; do not ask now.',
      both: 'After a correction, fix it, note it for review, and ask only if it should apply everywhere.',
      depends: 'After a correction, fix it; ask about a permanent rule only if the same correction repeats.',
    },
  },
]

export type Answers = Record<string, Choice>

export const PRESETS: readonly { id: string; label: string; answers: Answers }[] = (
  [
    ['fast', 'Fast ADHD Operator (Recommended)', 'aaaaaaaaaa'],
    ['deep', 'Deep Builder', 'bbabbbbbaa'],
    ['calm', 'Calm Minimal', 'aabaaaaabb'],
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

export const ANSWERS_KEY = 'hub_calibration_v1'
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

export function loadOwnedRules(store?: Store): OwnedRules {
  try {
    const data: unknown = JSON.parse((store ?? window.localStorage).getItem(RULE_IDS_KEY) ?? '')
    if (!data || typeof data !== 'object') return {}
    return Object.fromEntries(Object.entries(data).filter((e): e is [string, string] => QUESTIONS.some((q) => q.id === e[1])))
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

// --- the written previews --------------------------------------------------------------------------------------------

export const SCENARIOS = [
  { id: 'morning', label: 'Morning Status Check', ask: 'Morning. Where are we?', uses: ['morning', 'choices', 'unfinished', 'progress'] },
  { id: 'ideas', label: '5-Idea Brain Dump', ask: 'Also: dark mode, export button, faster search, fix the typo, a weekly digest.', uses: ['ideas', 'builds', 'progress'] },
  { id: 'broke', label: 'Something Broke', ask: 'Did last night’s backup run?', uses: ['failure', 'learning', 'finish', 'corrections'] },
] as const
export type ScenarioId = (typeof SCENARIOS)[number]['id']

export const VERBOSE_REPLIES: Record<ScenarioId, string> = {
  morning: `Good morning! Great question. I've put together a comprehensive overview of where things currently stand.

Since we last spoke, a number of workstreams have progressed. Research wrapped up, the design phase moved forward, and several smaller items were addressed along the way. There are also a few things still in flight that I'm keeping an eye on.

On the layout, there are several approaches we could take, each with its own trade-offs. The first offers more breathing room, while the second surfaces more information. Ultimately it depends on your priorities.

There is also a change that may need your approval at some point. Let me know how you'd like to proceed, or if you'd like me to elaborate on any of the above!`,
  ideas: `Love these ideas! Let me think through each one.

Dark mode is a fantastic addition that many users appreciate. There are several ways to implement it...

An export button could be really valuable. We'd want to consider formats such as CSV, JSON and PDF...

Faster search is important. We could look at indexing, caching, or debouncing...

Shall I drop what I'm doing and start on these? Which would you like first?`,
  broke: `Thanks for checking in! I took a look into the backup situation and wanted to give you a full picture of what I found.

Backups are a critical part of any system. There are many reasons one might fail, including network issues, permission problems or storage limits. After investigating, it appears there may have been an issue related to storage.

I'm really sorry about this. I'll do better at monitoring it going forward. Would you like me to look into possible solutions?`,
}

/** The reply the picks describe to one scenario, as written example text. No model is asked. */
export function calibratedReply(scenario: ScenarioId, answers: Answers): string {
  const pick = (id: string): Picked | undefined => { const c = answers[id]; return c === 'skip' ? undefined : c }
  const parts: string[] = []
  if (scenario === 'morning') {
    const needs = '2 decisions waiting:\n1. Choose a layout\n2. Approve a change'
    const overview = '14 finished, 7 underway.'
    const order = pick('morning')
    if (order === 'a') parts.push(needs)
    else if (order === 'b') parts.push(`${overview}\n${needs}`)
    else parts.push(`${needs}\n\n${overview}`)
    const choice = pick('choices')
    const rec = 'I recommend layout 2: everything fits without scrolling. [See alternatives]'
    const table = 'Layout 1 | more room, fewer things visible\nLayout 2 | more information, all together'
    parts.push(choice === 'a' ? rec : choice === 'both' ? `${rec}\n${table}` : table)
    const left = pick('unfinished')
    const bar = '████████░░  8 of 10 finished, 2 left'
    const list = '✓ Research\n✓ Design\n✓ Build\n▶ Check the results\n○ Show you'
    parts.push(left === 'b' ? list : left === 'both' ? `${bar}\n${list}` : bar)
    const often = pick('progress')
    if (often === 'a') parts.push('Next message when the preview is ready or I need you.')
    else if (often === 'b' || often === 'both') parts.push('Live checklist is open if you want to watch.')
  } else if (scenario === 'ideas') {
    const drop = pick('ideas')
    const buckets = 'Today: typo, export button\nResearch: faster search, weekly digest\nLater: dark mode'
    parts.push('✓ Saved all five.')
    if (drop === 'b') parts.push(`${buckets}\n[Looks right] [Move things]`)
    else if (drop === 'both') parts.push('Suggested buckets are ready when you want them. [Open buckets]')
    else if (drop === 'depends') parts.push('Sort them now or later?')
    parts.push('Still on the current task.')
    const show = pick('builds')
    if (show === 'a') parts.push('When I reach the export button: two rough versions first.')
    else if (show === 'b') parts.push('When I reach the export button: I’ll show it once it works.')
    else if (show === 'both') parts.push('When I reach the export button: a rough version, then the working one.')
    const often = pick('progress')
    if (often === 'b' || often === 'both') parts.push('▶ Current task\n○ Typo\n○ Export button')
  } else {
    const first = pick('failure')
    const recovery = 'Your existing backup is safe. I’m retrying at the other location.'
    const cause = 'Cause: the storage filled up.'
    if (first === 'b') parts.push(`Last night’s backup failed.\n${cause}\n${recovery}`)
    else if (first === 'both' || first === 'depends') parts.push(`Last night’s backup failed. ${recovery}\n${cause}`)
    else parts.push(`Last night’s backup failed. ${recovery}`)
    const how = pick('learning')
    const picture = 'Nightly job → storage full ✗ → other location ▶'
    const example = 'Like a full mailbox: new mail bounces, old mail stays.'
    if (first === 'b' || first === 'both') {
      if (how === 'a') parts.push(picture)
      else if (how === 'b') parts.push(example)
      else if (how === 'both') parts.push(`${picture}\n${example}`)
    }
    const done = pick('finish')
    const short = 'When the retry ends: “Done. Backup complete.” [See proof]'
    const long = 'When the retry ends:\nBackup complete.\nSaved to the other location.\nRestore check passed. [See proof]'
    parts.push(done === 'b' || done === 'both' ? long : short)
    const fix = pick('corrections')
    if (fix === 'a') parts.push('If you correct me, I’ll ask whether to keep it for good.')
    else if (fix === 'b') parts.push('If you correct me, I’ll note it for your next profile review.')
    else if (fix === 'both') parts.push('If you correct me, I’ll note it and ask only if it applies everywhere.')
  }
  return parts.join('\n\n')
}

// --- the tabs --------------------------------------------------------------------------------------------------------

export const PROFILE_TABS = [
  { id: 'quiz', label: 'Calibration Quiz' },
  { id: 'test-drive', label: 'Test-Drive Agents' },
  { id: 'rules', label: 'Rules & Harness Sync' },
  { id: 'display', label: 'Display & Account' },
] as const
export type ProfileTab = (typeof PROFILE_TABS)[number]['id']

export function parseProfileTab(raw?: string | null): ProfileTab {
  return PROFILE_TABS.find((t) => t.id === raw)?.id ?? 'quiz'
}
