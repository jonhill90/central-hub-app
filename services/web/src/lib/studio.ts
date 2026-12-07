// Spec 0066: the dashboard studio (/studio), its pure half (DashboardStudio.tsx draws it). A layout is an ordered list of
// cards on a 12-column grid, each a widget (a live Central Hub panel, or a blank wireframe box the person titles and
// writes instructions in) with a width of 3, 4, 6, 8 or 12 columns and a height of sm, md or lg. Five starter presets
// borrow the density of well-known dashboards; the person drags, resizes, duplicates and deletes cards, the layout is
// kept in this browser (localStorage, STUDIO_KEY) and "Export layout brief" turns it into Markdown and JSON an agent
// can build from. Everything read back from storage is checked here: an unknown widget, a width or height off the
// scale, or an over-long text is dropped or cut, never trusted.

export const STUDIO_KEY = 'central-hub-studio-v1'
export const WIDTHS = [3, 4, 6, 8, 12] as const
export type CardWidth = (typeof WIDTHS)[number]
export const HEIGHTS = ['sm', 'md', 'lg'] as const
export type CardHeight = (typeof HEIGHTS)[number]
export const MAX_CARDS = 40
export const TITLE_MAX = 80
export const PROMPT_MAX = 2000

export const WIDGET_IDS = ['systems_map', 'live_runs', 'asks', 'key_metrics', 'milestones', 'fact_summary', 'notebook_summary', 'agent_fleet', 'c4', 'loop_topology', 'guardrails', 'custom_box'] as const
export type WidgetId = (typeof WIDGET_IDS)[number]

export interface WidgetDef { id: WidgetId; title: string; blurb: string; w: CardWidth; h: CardHeight; source: string }
export const WIDGETS: Record<WidgetId, WidgetDef> = {
  systems_map: { id: 'systems_map', title: 'Systems × Agents Map', blurb: 'Agents wired to the hub systems, pulsed by live activity', w: 8, h: 'lg', source: 'loop graphs, hub-mcp, facts-db, notebook, activity stream' },
  live_runs: { id: 'live_runs', title: 'Live Runs & Night Shift', blurb: 'The newest runs, tasks and boxes as a status grid', w: 4, h: 'lg', source: 'loop.runs, loop.work_tasks, loop.box_executions' },
  asks: { id: 'asks', title: 'Asks & Escalations', blurb: 'Runs paused on a question and what happens with no reply', w: 4, h: 'md', source: 'loop.runs (PAUSED_ASK)' },
  key_metrics: { id: 'key_metrics', title: 'Key Metrics Strip', blurb: 'Agents, asks, providers, facts and spend today', w: 12, h: 'sm', source: 'workbench, runs, facts-db' },
  milestones: { id: 'milestones', title: 'Milestone & Overnight', blurb: 'The milestone track and what changed overnight', w: 12, h: 'sm', source: 'activity stream' },
  fact_summary: { id: 'fact_summary', title: 'Fact Graph Summary', blurb: 'Facts, entities and evidence by trust grade', w: 4, h: 'md', source: 'facts-db' },
  notebook_summary: { id: 'notebook_summary', title: 'Notebook Vault Summary', blurb: 'Notes and top folders, with the 3D graph a click away', w: 4, h: 'md', source: 'the notebook checkout' },
  agent_fleet: { id: 'agent_fleet', title: 'Agent Fleet Status', blurb: 'Each agent, what it last did and when', w: 4, h: 'md', source: 'activity stream' },
  c4: { id: 'c4', title: 'C4 Architecture', blurb: 'The hub at context, container and component level', w: 8, h: 'lg', source: 'hub-mcp and loop-engine counts' },
  loop_topology: { id: 'loop_topology', title: 'Loop Topology', blurb: 'Every loop with the agents and tools its nodes name', w: 6, h: 'lg', source: 'loop graphs' },
  guardrails: { id: 'guardrails', title: 'Guardrails & Spend', blurb: 'Spend today against the cap, and the deny-all policy gate', w: 4, h: 'md', source: 'loop-engine usage ledger and policy' },
  custom_box: { id: 'custom_box', title: 'Custom Wireframe / Prompt Box', blurb: 'A blank card: title it and write what should go here', w: 4, h: 'md', source: 'you' },
}

export interface StudioCard { id: string; widget: WidgetId; w: CardWidth; h: CardHeight; title: string; prompt: string }
export interface StudioLayout { version: 1; name: string; preset: string; cards: StudioCard[] }

type Seed = [WidgetId, CardWidth?, CardHeight?, string?, string?]
export interface StudioPreset { id: string; name: string; inspiration: string; blurb: string; cards: Seed[] }
export const PRESETS: StudioPreset[] = [
  { id: 'command-ops', name: 'Command Ops', inspiration: 'Grafana Night', blurb: 'Dense telemetry and live runs, dark and wall-ready', cards: [
    ['key_metrics'], ['systems_map', 8, 'lg'], ['live_runs', 4, 'lg'], ['milestones'], ['agent_fleet', 4, 'md'], ['loop_topology', 4, 'md'], ['guardrails', 4, 'md'],
  ] },
  { id: 'focus-desk', name: 'Focus Desk', inspiration: 'Linear', blurb: 'Your work queue first: asks, runs and the agents on them', cards: [
    ['asks', 6, 'md'], ['agent_fleet', 6, 'md'], ['live_runs', 8, 'md'], ['key_metrics', 4, 'md'], ['milestones'],
  ] },
  { id: 'sre-systems', name: 'SRE Systems', inspiration: 'Datadog', blurb: 'The systems map, the architecture and the guardrails', cards: [
    ['systems_map', 8, 'lg'], ['guardrails', 4, 'lg'], ['c4', 8, 'lg'], ['fact_summary', 4, 'md'], ['loop_topology', 12, 'lg'],
  ] },
  { id: 'morning-briefing', name: 'Morning Briefing', inspiration: 'Briefing', blurb: 'What changed overnight, the notebook and the facts pulse', cards: [
    ['milestones'], ['notebook_summary', 6, 'md'], ['fact_summary', 6, 'md'], ['asks', 4, 'md'], ['live_runs', 8, 'md'],
    ['custom_box', 12, 'sm', 'Briefing notes', 'Summarise the overnight runs and the notes they read, one line each.'],
  ] },
  { id: 'blank', name: 'Blank Canvas', inspiration: 'Your own', blurb: 'Start from nothing and drop in widgets or wireframes', cards: [] },
]

/** A short id, unique in `taken`: the widget's id and a counter. */
export function cardId(widget: WidgetId, taken: ReadonlySet<string>): string {
  for (let i = 1; ; i++) { const id = `${widget}-${i}`; if (!taken.has(id)) return id }
}

export function newCard(widget: WidgetId, taken: ReadonlySet<string>, o: Partial<Pick<StudioCard, 'w' | 'h' | 'title' | 'prompt'>> = {}): StudioCard {
  const d = WIDGETS[widget]
  return { id: cardId(widget, taken), widget, w: o.w ?? d.w, h: o.h ?? d.h, title: o.title ?? (widget === 'custom_box' ? 'Untitled box' : d.title), prompt: o.prompt ?? '' }
}

export function presetLayout(id: string): StudioLayout {
  const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0]
  const cards: StudioCard[] = []
  for (const [widget, w, h, title, prompt] of p.cards) cards.push(newCard(widget, new Set(cards.map((c) => c.id)), { w, h, title, prompt }))
  return { version: 1, name: p.name, preset: p.id, cards }
}

const ids = (l: StudioLayout) => new Set(l.cards.map((c) => c.id))
/** Each operation returns a new layout; the one passed in is never changed. */
export function addCard(l: StudioLayout, widget: WidgetId, at = l.cards.length): StudioLayout {
  if (l.cards.length >= MAX_CARDS) return l
  const cards = [...l.cards]
  cards.splice(Math.max(0, Math.min(at, cards.length)), 0, newCard(widget, ids(l)))
  return { ...l, cards }
}
/** Moves the card `id` to sit before the card `before` (or to the end when `before` is null). */
export function moveCard(l: StudioLayout, id: string, before: string | null): StudioLayout {
  const card = l.cards.find((c) => c.id === id)
  if (!card || id === before) return l
  const rest = l.cards.filter((c) => c.id !== id)
  const at = before === null ? rest.length : rest.findIndex((c) => c.id === before)
  rest.splice(at < 0 ? rest.length : at, 0, card)
  return { ...l, cards: rest }
}
/** Moves a card one place back (-1) or forward (+1), for the keyboard. */
export function nudgeCard(l: StudioLayout, id: string, by: -1 | 1): StudioLayout {
  const i = l.cards.findIndex((c) => c.id === id), j = i + by
  if (i < 0 || j < 0 || j >= l.cards.length) return l
  const cards = [...l.cards];[cards[i], cards[j]] = [cards[j], cards[i]]
  return { ...l, cards }
}
export function updateCard(l: StudioLayout, id: string, patch: Partial<Pick<StudioCard, 'w' | 'h' | 'title' | 'prompt'>>): StudioLayout {
  return { ...l, cards: l.cards.map((c) => (c.id === id ? clean({ ...c, ...patch }) ?? c : c)) }
}
export function duplicateCard(l: StudioLayout, id: string): StudioLayout {
  const i = l.cards.findIndex((c) => c.id === id)
  if (i < 0 || l.cards.length >= MAX_CARDS) return l
  const c = l.cards[i], cards = [...l.cards]
  cards.splice(i + 1, 0, { ...c, id: cardId(c.widget, ids(l)), title: c.widget === 'custom_box' ? `${c.title} (copy)`.slice(0, TITLE_MAX) : c.title })
  return { ...l, cards }
}
export const removeCard = (l: StudioLayout, id: string): StudioLayout => ({ ...l, cards: l.cards.filter((c) => c.id !== id) })

/** The next width or height on the scale (wrapping), for the resize buttons. */
export const nextWidth = (w: CardWidth, by: -1 | 1): CardWidth => WIDTHS[Math.max(0, Math.min(WIDTHS.length - 1, WIDTHS.indexOf(w) + by))]

function clean(c: unknown): StudioCard | null {
  if (!c || typeof c !== 'object') return null
  const o = c as Record<string, unknown>
  if (typeof o.widget !== 'string' || !(WIDGET_IDS as readonly string[]).includes(o.widget)) return null
  const widget = o.widget as WidgetId
  const w = (WIDTHS as readonly unknown[]).includes(o.w) ? (o.w as CardWidth) : WIDGETS[widget].w
  const h = (HEIGHTS as readonly unknown[]).includes(o.h) ? (o.h as CardHeight) : WIDGETS[widget].h
  const id = typeof o.id === 'string' && /^[a-z_]+-\d{1,4}$/.test(o.id) ? o.id : ''
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max) : '')
  return { id, widget, w, h, title: text(o.title, TITLE_MAX) || WIDGETS[widget].title, prompt: text(o.prompt, PROMPT_MAX) }
}

/** A layout read back from storage (or pasted), checked card by card; null when it is not one. */
export function parseLayout(raw: string | null): StudioLayout | null {
  if (!raw) return null
  let v: unknown
  try { v = JSON.parse(raw) } catch { return null }
  if (!v || typeof v !== 'object' || (v as { version?: unknown }).version !== 1 || !Array.isArray((v as { cards?: unknown }).cards)) return null
  const o = v as { name?: unknown; preset?: unknown; cards: unknown[] }
  const cards: StudioCard[] = []
  for (const c of o.cards.slice(0, MAX_CARDS)) {
    const k = clean(c)
    if (!k) continue
    const taken = new Set(cards.map((x) => x.id))
    cards.push(k.id && !taken.has(k.id) ? k : { ...k, id: cardId(k.widget, taken) })
  }
  const name = typeof o.name === 'string' ? o.name.slice(0, TITLE_MAX) : 'My dashboard'
  const preset = typeof o.preset === 'string' && PRESETS.some((p) => p.id === o.preset) ? o.preset : 'blank'
  return { version: 1, name: name || 'My dashboard', preset, cards }
}

/** The rows the 12-column grid flows the cards into (each row's cards and whether it is full), for the brief. */
export function gridRows(cards: readonly StudioCard[]): StudioCard[][] {
  const rows: StudioCard[][] = []
  let row: StudioCard[] = [], used = 0
  for (const c of cards) {
    if (used + c.w > 12 && row.length) { rows.push(row); row = []; used = 0 }
    row.push(c); used += c.w
  }
  if (row.length) rows.push(row)
  return rows
}

const HEIGHT_PX: Record<CardHeight, number> = { sm: 180, md: 320, lg: 460 }
export const heightPx = (h: CardHeight) => HEIGHT_PX[h]

/** The layout as a brief an agent can build from: Markdown (the grid row by row, then every prompt box's instructions)
 *  with the layout's JSON at the end. Nothing in it but what the person laid out and the widgets' own names. */
export function exportBrief(l: StudioLayout): { markdown: string; json: string } {
  const json = JSON.stringify(l, null, 2)
  const md: string[] = [
    `# Dashboard brief: ${l.name}`, '',
    `Built in Central Hub's /studio from the "${PRESETS.find((p) => p.id === l.preset)?.name ?? 'Blank Canvas'}" preset: ${l.cards.length} card${l.cards.length === 1 ? '' : 's'} on a 12-column grid (sm ${HEIGHT_PX.sm}px, md ${HEIGHT_PX.md}px, lg ${HEIGHT_PX.lg}px tall).`, '',
    '## Layout, row by row', '',
  ]
  gridRows(l.cards).forEach((row, i) => {
    md.push(`${i + 1}. ${row.map((c) => `**${c.title}** (${c.widget === 'custom_box' ? 'wireframe' : WIDGETS[c.widget].title}, ${c.w}/12 wide, ${c.h})`).join(' | ')}`)
  })
  if (!l.cards.length) md.push('_No card yet._')
  const live = l.cards.filter((c) => c.widget !== 'custom_box')
  if (live.length) {
    md.push('', '## Live widgets and their data', '')
    for (const c of live) md.push(`- **${c.title}**: ${WIDGETS[c.widget].blurb}. Data: ${WIDGETS[c.widget].source}.`)
  }
  const boxes = l.cards.filter((c) => c.widget === 'custom_box')
  if (boxes.length) {
    md.push('', '## Prompt boxes to build', '')
    boxes.forEach((c, i) => md.push(`### ${i + 1}. ${c.title} (${c.w}/12 wide, ${c.h})`, '', c.prompt.trim() ? c.prompt.trim().split('\n').map((s) => `> ${s}`).join('\n') : '_No instructions written yet._', ''))
  }
  md.push('', '## Layout JSON', '', '```json', json, '```', '')
  return { markdown: md.join('\n'), json }
}
