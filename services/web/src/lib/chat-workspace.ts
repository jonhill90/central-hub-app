// Spec 0077: /chat's phone-first command workspace, its pure half. A thread's shown title (never a raw id), the
// threads rail's search, pins (kept on this device only: loop-engine has no pin field) and status pills, the composer's
// slash commands, a reply's action cards from what its turn really carried, a Mermaid block's small flow drawing, and the
// channels strip's honest states. Nothing here reads or sends anything; ChatWorkspaceClient.tsx and ChatWorkspace.tsx do.
import { firstLine, type WbChatThread } from './chat-threads'
import type { WbChatContext } from './workbench-catalog'

// --- threads ---------------------------------------------------------------------------------------------------------------

const THREAD_ID_RE = /^ct-[0-9a-f]{8,64}$/
/** Where this device keeps its pinned threads' ids (localStorage). */
export const PINS_KEY = 'hub.chat.pinned'
export const PINS_MAX = 50

/** The pinned ids a stored value holds: thread ids only, each once, at most PINS_MAX; anything else is dropped. */
export function readPins(raw: string | null | undefined): string[] {
  if (!raw) return []
  let v: unknown
  try { v = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(v)) return []
  return [...new Set(v.filter((x): x is string => typeof x === 'string' && THREAD_ID_RE.test(x)))].slice(0, PINS_MAX)
}

/** The pins with `id` pinned (newest first) or unpinned. */
export const togglePin = (pins: readonly string[], id: string): string[] =>
  (pins.includes(id) ? pins.filter((p) => p !== id) : [id, ...pins].slice(0, PINS_MAX))

const when = (iso: string | null) => (iso ? iso.replace('T', ' ').slice(0, 16) : 'not yet')

/** The title a thread is shown under: its own (loop-engine takes it from the first prompt, or the owner renamed it), or
 *  "Untitled thread · <time>" when it is empty or is only an id. Never a raw id. */
export function threadTitle(t: Pick<WbChatThread, 'title' | 'thread_id' | 'last_message_at' | 'created_at'>): string {
  const s = t.title.trim()
  if (!s || THREAD_ID_RE.test(s) || s === t.thread_id) return `Untitled thread · ${when(t.last_message_at ?? t.created_at)}`
  return s
}

/** Whether a thread still has the title loop-engine gives an empty one ("Chat with <agent>"), so its first prompt may name it. */
export const hasDefaultTitle = (t: Pick<WbChatThread, 'title' | 'message_count'>, agentName: string) =>
  t.message_count === 0 && t.title === `Chat with ${agentName}`.slice(0, 120)

/** A title from a first prompt: its first line with words, Markdown marks off, at most 60 characters; null if none. */
export const titleFromPrompt = (prompt: string): string | null => firstLine(prompt, 60) || null

/** The rail's threads: those whose title, task or run has every word of the query, the pinned ones first (newest pin
 *  first), the rest in loop-engine's order (newest message first). */
export function arrangeThreads<T extends Pick<WbChatThread, 'thread_id' | 'title' | 'task_id' | 'run_id'>>(list: readonly T[], pins: readonly string[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const hit = list.filter((t) => words.every((w) => `${t.title} ${t.task_id ?? ''} ${t.run_id ?? ''}`.toLowerCase().includes(w)))
  const pinned = pins.map((p) => hit.find((t) => t.thread_id === p)).filter((t): t is T => Boolean(t))
  return [...pinned, ...hit.filter((t) => !pins.includes(t.thread_id))]
}

/** What /chat's page read of the runs, for the threads' pills: the runs paused on a question and those running now. */
export interface ChatRunState { known: boolean; asks: string[]; running: string[] }
export const RUNS_UNKNOWN: ChatRunState = { known: false, asks: [], running: [] }

export type ThreadPill = { kind: 'approval' | 'run' | 'linked' | 'archived'; label: string }
/** A thread's status pills: Needs approval when its run is paused on a question, Active run when it is running, a plain
 *  linked run when the runs were read and it is neither (or could not be told), and Archived. Nothing is guessed. */
export function threadPills(t: Pick<WbChatThread, 'run_id' | 'archived'>, runs: ChatRunState): ThreadPill[] {
  const out: ThreadPill[] = []
  if (t.run_id) {
    if (runs.known && runs.asks.includes(t.run_id)) out.push({ kind: 'approval', label: 'Needs approval' })
    else if (runs.known && runs.running.includes(t.run_id)) out.push({ kind: 'run', label: 'Active run' })
    else out.push({ kind: 'linked', label: runs.known ? 'Run linked' : 'Run linked · status not read' })
  }
  if (t.archived) out.push({ kind: 'archived', label: 'Archived' })
  return out
}

// --- the composer's slash commands -----------------------------------------------------------------------------------------

export type SlashCommand =
  | { cmd: string; label: string; kind: 'link'; href: string; hint: string }
  | { cmd: string; label: string; kind: 'prompt'; text: string; hint: string }

/** The one-tap commands above the composer. A link goes to the page that does it (nothing is run from the chat itself);
 *  a prompt fills the composer with a question for the agent, to read before it is sent. */
export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { cmd: '/run', label: 'Run', kind: 'link', href: '/runs#start', hint: 'Start a run on /runs' },
  { cmd: '/status', label: 'Status', kind: 'prompt', text: 'Give me a short status: what you are working on, what is blocked, and what you need from me.', hint: 'Ask the agent for its status' },
  { cmd: '/facts', label: 'Facts', kind: 'prompt', text: 'Which facts from the fact graph back your last answer? Cite each one with its subject and predicate.', hint: 'Ask the agent to cite its facts' },
  { cmd: '/approve', label: 'Approve', kind: 'link', href: '/runs?status=PAUSED_ASK', hint: 'The runs waiting on an answer' },
  { cmd: '/work', label: 'Work', kind: 'link', href: '/work', hint: 'The program backlog on /work' },
]

/** A typed draft as a slash command: the command and what follows it, or null when the draft is not one of the five
 *  (so "/tmp is full" is sent as it is). */
export function parseSlash(draft: string): { command: SlashCommand; rest: string } | null {
  const m = /^\s*(\/[a-z]+)(?:\s+([\s\S]*))?$/.exec(draft)
  if (!m) return null
  const command = SLASH_COMMANDS.find((c) => c.cmd === m[1])
  return command ? { command, rest: (m[2] ?? '').trim() } : null
}

/** What a command does to the draft: a prompt's text (with what was typed after it), or null for a link. */
export const slashDraft = (c: SlashCommand, rest = ''): string | null => (c.kind === 'prompt' ? (rest ? `${c.text}\n\n${rest}` : c.text) : null)

// --- a reply's action cards ------------------------------------------------------------------------------------------------

export interface TurnCard { kind: 'fact' | 'tool' | 'approval'; title: string; detail: string; href: string; action: string }
/** The cards under a reply, each from what its turn carried: the facts and skills loop-engine injected (spec 0044's
 *  context), the harness that ran it, and the thread's run when it is paused on the owner's answer. None is made up. */
export function turnCards(turn: { context?: WbChatContext | null; harness?: string | null }, run: { run_id: string | null; awaiting: boolean }): TurnCard[] {
  const out: TurnCard[] = []
  const c = turn.context
  if (c && c.facts_injected > 0) {
    out.push({ kind: 'fact', title: `${c.facts_injected} fact${c.facts_injected === 1 ? '' : 's'} in context`, detail: `From the fact graph, ontology v${c.ontology_version}.`, href: '/facts', action: 'Open facts' })
  }
  if (turn.harness || (c && c.skills_injected > 0)) {
    const skills = c && c.skills_injected > 0 ? `${c.skills_injected} skill${c.skills_injected === 1 ? '' : 's'}${c.skills.length ? `: ${c.skills.slice(0, 3).join(', ')}${c.skills.length > 3 ? '…' : ''}` : ''}` : 'no skill injected'
    out.push({ kind: 'tool', title: turn.harness ? `Ran via ${turn.harness}` : 'Skills in context', detail: `${skills[0].toUpperCase()}${skills.slice(1)}.`, href: turn.harness ? '/harness' : '/connect/extensions', action: turn.harness ? 'Open harness' : 'Open skills' })
  }
  if (run.run_id && run.awaiting) {
    out.push({ kind: 'approval', title: 'Awaiting the owner\'s answer', detail: `Run ${run.run_id} is paused on a question.`, href: `/runs/${encodeURIComponent(run.run_id)}`, action: 'Answer on /runs' })
  }
  return out
}

// --- a Mermaid block's flow drawing ----------------------------------------------------------------------------------------

export interface FlowGraph { dir: 'TD' | 'LR'; nodes: { id: string; label: string }[]; edges: { from: string; to: string; label: string }[] }
const NODE = String.raw`([A-Za-z0-9_]+)(?:\[([^\]]*)\]|\(([^)]*)\)|\{([^}]*)\})?`
const EDGE_RE = new RegExp(String.raw`^${NODE}\s*-{2,}>?(?:\|([^|]*)\|)?\s*${NODE}$`)
const LONE_RE = new RegExp(String.raw`^${NODE}$`)
export const FLOW_MAX_NODES = 24

/** A Mermaid flowchart (`graph` or `flowchart`, TD/TB/LR) with plain `A --> B`, `A -->|x| B` and `A[label]` lines, as
 *  nodes and edges; null for any other diagram, or one too big to draw here (its source is shown instead). */
export function parseFlow(src: string): FlowGraph | null {
  const lines = src.split('\n').map((l) => l.replace(/%%.*$/, '').trim().replace(/;$/, '')).filter(Boolean)
  const head = /^(?:graph|flowchart)\s+(TD|TB|LR|RL|BT)$/i.exec(lines[0] ?? '')
  if (!head) return null
  const dir = /^(LR|RL)$/i.test(head[1]) ? 'LR' : 'TD'
  const nodes = new Map<string, string>()
  const edges: FlowGraph['edges'] = []
  const see = (id: string, ...labels: (string | undefined)[]) => {
    const label = labels.find((l) => l !== undefined)?.trim()
    if (!nodes.has(id) || label) nodes.set(id, label || nodes.get(id) || id)
  }
  for (const line of lines.slice(1)) {
    const e = EDGE_RE.exec(line)
    if (e) { see(e[1], e[2], e[3], e[4]); see(e[6], e[7], e[8], e[9]); edges.push({ from: e[1], to: e[6], label: (e[5] ?? '').trim() }); continue }
    const n = LONE_RE.exec(line)
    if (n) { see(n[1], n[2], n[3], n[4]); continue }
    if (/^(?:classDef|class|style|linkStyle|subgraph|end)\b/.test(line)) continue
    return null
  }
  if (!nodes.size || nodes.size > FLOW_MAX_NODES) return null
  return { dir, nodes: [...nodes].map(([id, label]) => ({ id, label })), edges }
}

export interface FlowLayout { width: number; height: number; boxes: { id: string; label: string; x: number; y: number; w: number; h: number }[]; lines: { x1: number; y1: number; x2: number; y2: number; label: string }[] }
/** Each node on a layer one past its deepest parent (a cycle stops at the node count), the layers along the flow. */
export function layoutFlow(g: FlowGraph): FlowLayout {
  const depth = new Map(g.nodes.map((n) => [n.id, 0]))
  for (let i = 0; i < g.nodes.length; i++) {
    let moved = false
    for (const e of g.edges) {
      if (e.from === e.to) continue
      const d = (depth.get(e.from) ?? 0) + 1
      if (d > (depth.get(e.to) ?? 0) && d < g.nodes.length) { depth.set(e.to, d); moved = true }
    }
    if (!moved) break
  }
  const W = 128, H = 34, GAP_MAIN = 46, GAP_CROSS = 18
  const layers: string[][] = []
  for (const n of g.nodes) (layers[depth.get(n.id)!] ??= []).push(n.id)
  const dense = layers.filter(Boolean)
  const widest = Math.max(...dense.map((l) => l.length))
  const pos = new Map<string, { x: number; y: number }>()
  dense.forEach((layer, li) => layer.forEach((id, k) => {
    const offset = ((widest - layer.length) / 2 + k)
    pos.set(id, g.dir === 'TD' ? { x: offset * (W + GAP_CROSS), y: li * (H + GAP_MAIN) } : { x: li * (W + GAP_MAIN), y: offset * (H + GAP_CROSS) })
  }))
  const label = new Map(g.nodes.map((n) => [n.id, n.label]))
  const boxes = g.nodes.map((n) => ({ id: n.id, label: label.get(n.id)!, ...pos.get(n.id)!, w: W, h: H }))
  const lines = g.edges.map((e) => {
    const a = pos.get(e.from)!, b = pos.get(e.to)!
    return g.dir === 'TD'
      ? { x1: a.x + W / 2, y1: a.y + H, x2: b.x + W / 2, y2: b.y, label: e.label }
      : { x1: a.x + W, y1: a.y + H / 2, x2: b.x, y2: b.y + H / 2, label: e.label }
  })
  const width = Math.max(...boxes.map((b) => b.x + b.w)) + 2
  const height = Math.max(...boxes.map((b) => b.y + b.h)) + 2
  return { width, height, boxes, lines }
}

/** A link a reply may carry: http(s), mailto or a path on this site; anything else (javascript:, data:) is shown as text. */
export const safeHref = (href: string): string | null => (/^(?:https?:\/\/|mailto:|\/(?!\/)|#)/i.test(href.trim()) ? href.trim() : null)

// --- the channels strip ----------------------------------------------------------------------------------------------------

export interface ChatChannel { id: 'web' | 'phone' | 'rex'; label: string; state: 'active' | 'responsive' | 'ready'; status: string; detail: string }
/** Where the same threads and approval queue are reached. Web and Phone are this app (the phone is the same page,
 *  laid out for it); Rex is a bridge that is ready for its token and channel and is not connected from this app. */
export const CHAT_CHANNELS: readonly ChatChannel[] = [
  { id: 'web', label: 'Web', state: 'active', status: 'active', detail: 'This workspace: loop-engine\'s threads, each turn behind the agent\'s policy gate.' },
  { id: 'phone', label: 'Phone', state: 'responsive', status: 'responsive', detail: 'The same page on a phone: a threads drawer, a full-screen stream and a thumb-height composer. Same threads, same /runs asks.' },
  { id: 'rex', label: 'Rex', state: 'ready', status: 'bridge ready for token/channel', detail: 'Not connected from this app yet: once a token and channel are given, Rex reads and answers the same threads and /runs asks.' },
]
export const channelsLine = (cs: readonly ChatChannel[] = CHAT_CHANNELS) => cs.map((c) => `${c.label} ${c.status}`).join(' · ')
