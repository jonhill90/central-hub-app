// Spec 0066: the dashboard studio (/studio), its pure half (DashboardStudio.tsx draws it). A layout is an ordered list of
// cards on a 12-column grid, each a widget (a live Central Hub panel, or a blank wireframe box the person titles and
// writes instructions in) with a width of 3, 4, 6, 8 or 12 columns and a height of sm, md or lg. Five starter presets
// borrow the density of well-known dashboards; the person drags, resizes, duplicates and deletes cards, the layout is
// kept in this browser (localStorage, STUDIO_KEY) and "Export layout brief" turns it into Markdown and JSON an agent
// can build from. Everything read back from storage is checked here: an unknown widget, a width or height off the
// scale, or an over-long text is dropped or cut, never trusted.
// Spec 0076: the studio becomes a page builder. A workspace holds up to MAX_PAGES pages, each a layout (three starter
// pages by default), kept under WORKSPACE_KEY; a v1 layout found under STUDIO_KEY becomes its first page. Nine more
// widgets draw the data the page read on the server and nothing else: a slicer whose pills filter the page's other data
// widgets (applySlicer), a diagram drawn from a small flowchart source (parseDiagram, layoutDiagram), a sortable table, a
// KPI with its sparkline, a bar chart, the agent fleet strip, a mini fact graph, an activity feed and a Markdown callout
// (renderMarkdown, which escapes every character of HTML first). A card may carry a small checked config: its source,
// metric, tone or text.

export const STUDIO_KEY = 'central-hub-studio-v1'
export const WIDTHS = [3, 4, 6, 8, 9, 12] as const
export type CardWidth = (typeof WIDTHS)[number]
export const HEIGHTS = ['sm', 'md', 'lg'] as const
export type CardHeight = (typeof HEIGHTS)[number]
export const MAX_CARDS = 40
export const TITLE_MAX = 80
export const PROMPT_MAX = 2000

export const WIDGET_IDS = [
  'systems_map', 'live_runs', 'asks', 'key_metrics', 'milestones', 'fact_summary', 'notebook_summary', 'agent_fleet', 'c4', 'loop_topology', 'guardrails', 'custom_box',
  // Spec 0076: the builder's nine data widgets.
  'slicer', 'diagram', 'data_table', 'kpi_spark', 'bar_chart', 'fleet_strip', 'mini_graph', 'activity_feed', 'markdown',
] as const
export type WidgetId = (typeof WIDGET_IDS)[number]

/** Spec 0076: the picker's shelves. */
export const CATEGORIES = ['filters', 'charts', 'tables', 'diagrams', 'panels', 'notes'] as const
export type WidgetCategory = (typeof CATEGORIES)[number]
export const CATEGORY_LABELS: Record<WidgetCategory, string> = {
  filters: 'Filters', charts: 'Charts & KPIs', tables: 'Tables & Feeds', diagrams: 'Diagrams & Graphs', panels: 'Live Hub Panels', notes: 'Notes & Wireframes',
}
export interface WidgetDef { id: WidgetId; title: string; blurb: string; w: CardWidth; h: CardHeight; source: string; category: WidgetCategory }
export const WIDGETS: Record<WidgetId, WidgetDef> = {
  systems_map: { id: 'systems_map', title: 'Systems × Agents Map', blurb: 'Agents wired to the hub systems, pulsed by live activity', w: 8, h: 'lg', source: 'loop graphs, hub-mcp, facts-db, notebook, activity stream', category: 'panels' },
  live_runs: { id: 'live_runs', title: 'Live Runs & Night Shift', blurb: 'The newest runs, tasks and boxes as a status grid', w: 4, h: 'lg', source: 'loop.runs, loop.work_tasks, loop.box_executions', category: 'panels' },
  asks: { id: 'asks', title: 'Asks & Escalations', blurb: 'Runs paused on a question and what happens with no reply', w: 4, h: 'md', source: 'loop.runs (PAUSED_ASK)', category: 'panels' },
  key_metrics: { id: 'key_metrics', title: 'Key Metrics Strip', blurb: 'Agents, asks, providers, facts and spend today', w: 12, h: 'sm', source: 'workbench, runs, facts-db', category: 'charts' },
  milestones: { id: 'milestones', title: 'Milestone & Overnight', blurb: 'The milestone track and what changed overnight', w: 12, h: 'sm', source: 'activity stream', category: 'panels' },
  fact_summary: { id: 'fact_summary', title: 'Fact Graph Summary', blurb: 'Facts, entities and evidence by trust grade', w: 4, h: 'md', source: 'facts-db', category: 'charts' },
  notebook_summary: { id: 'notebook_summary', title: 'Notebook Vault Summary', blurb: 'Notes and top folders, with the 3D graph a click away', w: 4, h: 'md', source: 'the notebook checkout', category: 'panels' },
  agent_fleet: { id: 'agent_fleet', title: 'Agent Fleet Status', blurb: 'Each agent, what it last did and when', w: 4, h: 'md', source: 'activity stream', category: 'tables' },
  c4: { id: 'c4', title: 'C4 Architecture', blurb: 'The hub at context, container and component level', w: 8, h: 'lg', source: 'hub-mcp and loop-engine counts', category: 'diagrams' },
  loop_topology: { id: 'loop_topology', title: 'Loop Topology', blurb: 'Every loop with the agents and tools its nodes name', w: 6, h: 'lg', source: 'loop graphs', category: 'diagrams' },
  guardrails: { id: 'guardrails', title: 'Guardrails & Spend', blurb: 'Spend today against the cap, and the deny-all policy gate', w: 4, h: 'md', source: 'loop-engine usage ledger and policy', category: 'panels' },
  custom_box: { id: 'custom_box', title: 'Custom Wireframe / Prompt Box', blurb: 'A blank card: title it and write what should go here', w: 4, h: 'md', source: 'you', category: 'notes' },
  slicer: { id: 'slicer', title: 'Slicer / Filter Bar', blurb: 'Time window, status, evidence grade and agent pills that filter this page', w: 12, h: 'sm', source: 'the runs, facts, tasks and agents the page read', category: 'filters' },
  diagram: { id: 'diagram', title: 'Drawing / Diagram', blurb: 'A flowchart drawn from editable source, with presets', w: 6, h: 'lg', source: 'you (a Mermaid-style flowchart)', category: 'diagrams' },
  data_table: { id: 'data_table', title: 'Interactive Data Table', blurb: 'Sort and search runs, facts, work tasks or agents', w: 8, h: 'md', source: 'loop.runs, facts-db, loop.work_tasks, workbench agents', category: 'tables' },
  kpi_spark: { id: 'kpi_spark', title: 'KPI Metric + Sparkline', blurb: 'One live count, its last seven days and a status tone', w: 3, h: 'sm', source: 'loop.runs, facts-db, loop.work_tasks, activity stream', category: 'charts' },
  bar_chart: { id: 'bar_chart', title: 'Bar / Distribution Chart', blurb: 'Run statuses, evidence grades, task states or verdicts', w: 6, h: 'md', source: 'loop.runs, facts-db, loop.work_tasks, activity stream', category: 'charts' },
  fleet_strip: { id: 'fleet_strip', title: 'Live Agent Fleet Strip', blurb: 'Each agent with its status, model and box', w: 12, h: 'sm', source: 'workbench agents, agent sheets, activity stream', category: 'panels' },
  mini_graph: { id: 'mini_graph', title: 'Mini Fact Graph', blurb: 'The newest facts as a small graph, a click from /facts', w: 6, h: 'md', source: 'facts-db', category: 'diagrams' },
  activity_feed: { id: 'activity_feed', title: 'Recent Runs & Activity', blurb: 'The newest runs, steps and verdicts as a timeline', w: 6, h: 'md', source: 'activity stream', category: 'tables' },
  markdown: { id: 'markdown', title: 'Markdown / Callout Card', blurb: 'A note, runbook step or alert written in Markdown', w: 6, h: 'sm', source: 'you', category: 'notes' },
}

/** Spec 0076: a card's own settings, each checked (CONFIG_CHOICES, or text cut to PROMPT_MAX). */
export interface CardConfig { source?: string; metric?: string; tone?: string; text?: string }
export interface StudioCard { id: string; widget: WidgetId; w: CardWidth; h: CardHeight; title: string; prompt: string; config?: CardConfig }
export interface StudioLayout { version: 1; name: string; preset: string; cards: StudioCard[] }

type Seed = [WidgetId, CardWidth?, CardHeight?, string?, string?, CardConfig?]
export interface StudioPreset { id: string; name: string; inspiration: string; blurb: string; cards: Seed[] }
/** Spec 0076: the three starter pages a new workspace opens with, then spec 0066's five presets. */
export const PAGE_TEMPLATES = ['command-overview', 'infra-fleet', 'research-knowledge'] as const
export const PRESETS: StudioPreset[] = [
  { id: 'command-overview', name: 'Command Overview', inspiration: 'Starter page', blurb: 'Runs, facts and tasks at a glance, filtered by one slicer', cards: [
    ['slicer', 12, 'sm'], ['kpi_spark', 3, 'sm', 'Runs', undefined, { metric: 'runs' }], ['kpi_spark', 3, 'sm', 'Delivered runs', undefined, { metric: 'delivered' }],
    ['kpi_spark', 3, 'sm', 'Facts recorded', undefined, { metric: 'facts' }], ['kpi_spark', 3, 'sm', 'Work tasks', undefined, { metric: 'tasks' }],
    ['systems_map', 8, 'lg'], ['live_runs', 4, 'lg'], ['bar_chart', 6, 'md', 'Run status', undefined, { source: 'run_status' }], ['activity_feed', 6, 'md'],
    ['data_table', 8, 'md', 'Runs', undefined, { source: 'runs' }], ['fleet_strip', 4, 'md'],
  ] },
  { id: 'infra-fleet', name: 'Infra & Fleet Health', inspiration: 'Starter page', blurb: 'The agent fleet, the systems and the guardrails', cards: [
    ['slicer', 12, 'sm'], ['fleet_strip', 12, 'sm'], ['systems_map', 8, 'lg'], ['guardrails', 4, 'lg'],
    ['data_table', 6, 'md', 'Agents', undefined, { source: 'agents' }], ['bar_chart', 6, 'md', 'Task states', undefined, { source: 'task_status' }],
    ['diagram', 12, 'lg', 'Hub architecture', undefined, { text: 'preset:hub' }],
  ] },
  { id: 'research-knowledge', name: 'Research & Knowledge', inspiration: 'Starter page', blurb: 'The fact graph, its evidence grades and the notebook', cards: [
    ['slicer', 12, 'sm'], ['kpi_spark', 3, 'sm', 'Facts recorded', undefined, { metric: 'facts' }], ['fact_summary', 3, 'sm'], ['notebook_summary', 6, 'sm'],
    ['mini_graph', 8, 'md'], ['bar_chart', 4, 'md', 'Evidence grades', undefined, { source: 'grades' }],
    ['data_table', 8, 'md', 'Facts', undefined, { source: 'facts' }],
    ['markdown', 4, 'md', 'Research runbook', undefined, { tone: 'runbook', text: '## Before trusting a fact\n\n- Check its **evidence grade** first\n- Open the source in [Facts](/facts)\n- A `not_tested` fact is a lead, not an answer' }],
  ] },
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

export function newCard(widget: WidgetId, taken: ReadonlySet<string>, o: Partial<Pick<StudioCard, 'w' | 'h' | 'title' | 'prompt' | 'config'>> = {}): StudioCard {
  const d = WIDGETS[widget]
  const card: StudioCard = { id: cardId(widget, taken), widget, w: o.w ?? d.w, h: o.h ?? d.h, title: o.title ?? (widget === 'custom_box' ? 'Untitled box' : d.title), prompt: o.prompt ?? '' }
  const config = cleanConfig(widget, o.config ?? DEFAULT_CONFIG[widget])
  return config ? { ...card, config } : card
}

export function presetLayout(id: string): StudioLayout {
  const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0]
  const cards: StudioCard[] = []
  for (const [widget, w, h, title, prompt, config] of p.cards) cards.push(newCard(widget, new Set(cards.map((c) => c.id)), { w, h, title, prompt, config }))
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
export function updateCard(l: StudioLayout, id: string, patch: Partial<Pick<StudioCard, 'w' | 'h' | 'title' | 'prompt' | 'config'>>): StudioLayout {
  // A setting off its choices is dropped, so the card keeps the one it had.
  return { ...l, cards: l.cards.map((c) => (c.id === id ? clean({ ...c, ...patch, config: patch.config ? { ...c.config, ...cleanConfig(c.widget, patch.config) } : c.config }) ?? c : c)) }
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
  const card: StudioCard = { id, widget, w, h, title: text(o.title, TITLE_MAX) || WIDGETS[widget].title, prompt: text(o.prompt, PROMPT_MAX) }
  const config = cleanConfig(widget, o.config)
  return config ? { ...card, config } : card
}
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max) : '')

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

// --- spec 0076: card settings ---------------------------------------------------------------------------------------------

export const TABLE_SOURCES = ['runs', 'facts', 'tasks', 'agents'] as const
export type TableSource = (typeof TABLE_SOURCES)[number]
export const BAR_SOURCES = ['run_status', 'grades', 'task_status', 'verdicts'] as const
export type BarSource = (typeof BAR_SOURCES)[number]
export const KPI_METRICS = ['runs', 'delivered', 'failed', 'facts', 'tasks', 'events'] as const
export type KpiMetric = (typeof KPI_METRICS)[number]
export const CALLOUT_TONES = ['note', 'runbook', 'alert'] as const
export type CalloutTone = (typeof CALLOUT_TONES)[number]
export const SOURCE_LABELS: Record<string, string> = {
  runs: 'Runs', facts: 'Facts', tasks: 'Work tasks', agents: 'Agents',
  run_status: 'Run status', grades: 'Evidence grades', task_status: 'Task states', verdicts: 'Verdicts',
  delivered: 'Delivered runs', failed: 'Failed or blocked runs', events: 'Activity events',
  note: 'Note', runbook: 'Runbook', alert: 'Alert',
}

/** Which config keys each widget keeps, and the choices a key may take (text is any text up to PROMPT_MAX). */
const CONFIG_CHOICES: Partial<Record<WidgetId, { source?: readonly string[]; metric?: readonly string[]; tone?: readonly string[]; text?: true }>> = {
  data_table: { source: TABLE_SOURCES }, bar_chart: { source: BAR_SOURCES }, kpi_spark: { metric: KPI_METRICS },
  markdown: { tone: CALLOUT_TONES, text: true }, diagram: { text: true },
}
export const DEFAULT_CONFIG: Partial<Record<WidgetId, CardConfig>> = {
  data_table: { source: 'runs' }, bar_chart: { source: 'run_status' }, kpi_spark: { metric: 'runs' },
  markdown: { tone: 'note', text: '**Note.** Write a runbook step, an alert or a reminder here, in Markdown.' }, diagram: { text: 'preset:loop' },
}

function cleanConfig(widget: WidgetId, v: unknown): CardConfig | undefined {
  const rule = CONFIG_CHOICES[widget]
  if (!rule || !v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const out: CardConfig = {}
  for (const k of ['source', 'metric', 'tone'] as const) {
    const allowed = rule[k]
    if (allowed && typeof o[k] === 'string' && allowed.includes(o[k] as string)) out[k] = o[k] as string
  }
  if (rule.text && typeof o.text === 'string') out.text = text(o.text, PROMPT_MAX)
  return Object.keys(out).length ? out : undefined
}
/** A card's setting, else its widget's default. */
export const configOf = (c: StudioCard, k: keyof CardConfig): string => c.config?.[k] ?? DEFAULT_CONFIG[c.widget]?.[k] ?? ''

/** The span control: a card is a quarter, half, three quarters or the whole of the 12-column row. */
export const SPANS: readonly { label: string; w: CardWidth }[] = [{ label: '1 col', w: 3 }, { label: '2 col', w: 6 }, { label: '3 col', w: 9 }, { label: 'Full', w: 12 }]

// --- spec 0076: the workspace of pages ------------------------------------------------------------------------------------

export const WORKSPACE_KEY = 'central-hub-studio-v2'
export const MAX_PAGES = 12
export const WINDOWS = ['24h', '7d', '30d', 'all'] as const
export type TimeWindow = (typeof WINDOWS)[number]
export const WINDOW_LABELS: Record<TimeWindow, string> = { '24h': 'Last 24h', '7d': '7 days', '30d': '30 days', all: 'All time' }
const WINDOW_MS: Record<TimeWindow, number> = { '24h': 86_400_000, '7d': 7 * 86_400_000, '30d': 30 * 86_400_000, all: Infinity }
/** A slicer's picks; `all` (or the empty string) is no filter. */
export interface SlicerState { window: TimeWindow; status: string; grade: string; agent: string }
export const NO_SLICE: SlicerState = { window: 'all', status: 'all', grade: 'all', agent: 'all' }
export interface StudioPage extends StudioLayout { id: string; slicer: SlicerState }
export interface StudioWorkspace { version: 2; active: string; pages: StudioPage[] }

const PAGE_ID = /^page-\d{1,3}$/
const pageId = (taken: ReadonlySet<string>) => { for (let i = 1; ; i++) { const id = `page-${i}`; if (!taken.has(id)) return id } }
const asPage = (l: StudioLayout, taken: ReadonlySet<string>, id?: string): StudioPage => ({ ...l, id: id && PAGE_ID.test(id) && !taken.has(id) ? id : pageId(taken), slicer: { ...NO_SLICE } })

export function defaultWorkspace(): StudioWorkspace {
  const pages: StudioPage[] = []
  for (const t of PAGE_TEMPLATES) pages.push(asPage(presetLayout(t), new Set(pages.map((p) => p.id))))
  return { version: 2, active: pages[0].id, pages }
}
export const activePage = (ws: StudioWorkspace): StudioPage => ws.pages.find((p) => p.id === ws.active) ?? ws.pages[0]

/** Each operation returns a new workspace; the one passed in is never changed. */
export function addPage(ws: StudioWorkspace, preset = 'blank', name?: string): StudioWorkspace {
  if (ws.pages.length >= MAX_PAGES) return ws
  const l = presetLayout(PRESETS.some((p) => p.id === preset) ? preset : 'blank')
  const page = asPage({ ...l, name: (name ?? '').trim().slice(0, TITLE_MAX) || (preset === 'blank' ? `Page ${ws.pages.length + 1}` : l.name) }, new Set(ws.pages.map((p) => p.id)))
  return { ...ws, pages: [...ws.pages, page], active: page.id }
}
export function renamePage(ws: StudioWorkspace, id: string, name: string): StudioWorkspace {
  const n = text(name, TITLE_MAX)
  return { ...ws, pages: ws.pages.map((p) => (p.id === id ? { ...p, name: n } : p)) }
}
/** The last page is never removed; removing the open page opens its neighbour. */
export function removePage(ws: StudioWorkspace, id: string): StudioWorkspace {
  const i = ws.pages.findIndex((p) => p.id === id)
  if (i < 0 || ws.pages.length <= 1) return ws
  const pages = ws.pages.filter((p) => p.id !== id)
  return { ...ws, pages, active: ws.active === id ? pages[Math.min(i, pages.length - 1)].id : ws.active }
}
export const openPage = (ws: StudioWorkspace, id: string): StudioWorkspace => (ws.pages.some((p) => p.id === id) ? { ...ws, active: id } : ws)
/** Puts a changed layout (or slicer) back in its page. */
export function setPage(ws: StudioWorkspace, id: string, patch: Partial<Omit<StudioPage, 'id' | 'version'>>): StudioWorkspace {
  return { ...ws, pages: ws.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) }
}

function cleanSlicer(v: unknown): SlicerState {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>
  const pick = (k: string) => (typeof o[k] === 'string' && /^[A-Za-z0-9_.:/-]{1,64}$/.test(o[k] as string) ? (o[k] as string) : 'all')
  return { window: (WINDOWS as readonly unknown[]).includes(o.window) ? (o.window as TimeWindow) : 'all', status: pick('status'), grade: pick('grade'), agent: pick('agent') }
}

/** A workspace read back from storage or imported, checked page by page (each page as parseLayout checks a layout); a
 *  v1 layout becomes a one-page workspace. Null when it is neither. */
export function parseWorkspace(raw: string | null): StudioWorkspace | null {
  if (!raw) return null
  let v: unknown
  try { v = JSON.parse(raw) } catch { return null }
  if (!v || typeof v !== 'object') return null
  const o = v as { version?: unknown; active?: unknown; pages?: unknown }
  if (o.version === 1) { const l = parseLayout(raw); return l ? (() => { const p = asPage(l, new Set()); return { version: 2, active: p.id, pages: [p] } })() : null }
  if (o.version !== 2 || !Array.isArray(o.pages)) return null
  const pages: StudioPage[] = []
  for (const p of o.pages.slice(0, MAX_PAGES * 4)) {
    if (pages.length >= MAX_PAGES) break
    if (!p || typeof p !== 'object') continue
    const l = parseLayout(JSON.stringify({ ...p, version: 1 }))
    if (!l) continue
    const id = (p as { id?: unknown }).id
    pages.push({ ...asPage(l, new Set(pages.map((x) => x.id)), typeof id === 'string' ? id : undefined), slicer: cleanSlicer((p as { slicer?: unknown }).slicer) })
  }
  if (!pages.length) return null
  const active = typeof o.active === 'string' && pages.some((p) => p.id === o.active) ? o.active : pages[0].id
  return { version: 2, active, pages }
}

/** What "Import JSON" does with pasted or uploaded text: a whole workspace replaces this one; one layout (a v1 export,
 *  or one page) joins it as a new page. Anything else is refused with the reason. */
export function importStudio(ws: StudioWorkspace, raw: string): { ok: true; workspace: StudioWorkspace; added: number } | { ok: false; error: string } {
  let v: unknown
  try { v = JSON.parse(raw) } catch { return { ok: false, error: 'This is not valid JSON.' } }
  const version = v && typeof v === 'object' ? (v as { version?: unknown }).version : undefined
  if (version === 2) {
    const next = parseWorkspace(raw)
    return next ? { ok: true, workspace: next, added: next.pages.length } : { ok: false, error: 'This workspace has no page the studio can read.' }
  }
  if (version === 1 || (v && typeof v === 'object' && Array.isArray((v as { cards?: unknown }).cards))) {
    const l = parseLayout(JSON.stringify({ ...(v as object), version: 1 }))
    if (!l) return { ok: false, error: 'This layout cannot be read.' }
    if (ws.pages.length >= MAX_PAGES) return { ok: false, error: `The workspace already has ${MAX_PAGES} pages.` }
    const page = asPage(l, new Set(ws.pages.map((p) => p.id)))
    return { ok: true, workspace: { ...ws, pages: [...ws.pages, page], active: page.id }, added: 1 }
  }
  return { ok: false, error: 'Expected a studio layout (version 1) or workspace (version 2).' }
}
export const exportWorkspace = (ws: StudioWorkspace): string => JSON.stringify(ws, null, 2)

// --- spec 0076: the data the widgets draw, and the slicer -----------------------------------------------------------------

export interface StudioRun { id: string; graph: string; status: string; created: string; updated: string; tokens: number; receipt: boolean }
export interface StudioFact { id: string; subject: string; subjectLabel: string | null; predicate: string; object: string; grade: string; recorded: string }
export interface StudioTask { id: string; title: string; status: string; priority: string; assignee: string | null; updated: string }
export interface StudioAgent { id: string; name: string; status: string; model: string | null; box: string | null; from: 'workbench' | 'sheet' }
export interface StudioEvent { id: string; at: string; agent: string; verb: string; target: string | null; status: string | null; verdict: string | null; runId: string | null }
/** Each list as the page read it, or null when it could not be read (a widget then says so). */
export interface StudioSet { runs: StudioRun[] | null; facts: StudioFact[] | null; tasks: StudioTask[] | null; agents: StudioAgent[] | null; events: StudioEvent[] }

const within = (iso: string, w: TimeWindow, now: number) => { if (w === 'all') return true; const t = Date.parse(iso); return Number.isFinite(t) && now - t <= WINDOW_MS[w] && t <= now + 60_000 }
const on = (pick: string) => pick && pick !== 'all'

/** The page's data cut by its slicer: the window by each row's own time, the status on runs and events, the grade on facts,
 *  the agent on agents, tasks (their assignee) and events. A list that could not be read stays null. */
export function applySlicer(d: StudioSet, s: SlicerState, now: number): StudioSet {
  return {
    runs: d.runs && d.runs.filter((r) => within(r.updated, s.window, now) && (!on(s.status) || r.status === s.status)),
    facts: d.facts && d.facts.filter((f) => within(f.recorded, s.window, now) && (!on(s.grade) || f.grade === s.grade)),
    tasks: d.tasks && d.tasks.filter((t) => within(t.updated, s.window, now) && (!on(s.agent) || t.assignee === s.agent)),
    agents: d.agents && d.agents.filter((a) => !on(s.agent) || a.id === s.agent),
    events: d.events.filter((e) => within(e.at, s.window, now) && (!on(s.status) || e.status === s.status) && (!on(s.agent) || e.agent === s.agent)),
  }
}
/** The slicer's pills: only values the data holds. */
export function slicerOptions(d: StudioSet): { status: string[]; grade: string[]; agent: string[] } {
  const uniq = (xs: (string | null | undefined)[]) => [...new Set(xs.filter((x): x is string => typeof x === 'string' && x !== ''))].sort()
  return {
    status: uniq([...(d.runs ?? []).map((r) => r.status)]),
    grade: uniq((d.facts ?? []).map((f) => f.grade)),
    agent: uniq([...(d.agents ?? []).map((a) => a.id), ...(d.tasks ?? []).map((t) => t.assignee)]).slice(0, 16),
  }
}

/** Counts per day over the last `days` days ending at `now`, oldest first. */
export function sparkSeries(times: readonly string[], now: number, days = 7): number[] {
  const out = new Array<number>(days).fill(0)
  for (const iso of times) {
    const t = Date.parse(iso)
    if (!Number.isFinite(t) || t > now + 60_000) continue
    const back = Math.floor((now - t) / 86_400_000)
    if (back >= 0 && back < days) out[days - 1 - back]++
  }
  return out
}
export type Tone = 'ok' | 'warn' | 'bad' | 'neutral'
export interface KpiModel { label: string; value: number | null; series: number[]; tone: Tone; detail: string }
const BAD_RUN = new Set(['FAILED', 'ABORTED', 'BLOCKED', 'ERROR'])
export function kpiModel(metric: string, d: StudioSet, now: number): KpiModel {
  const label = SOURCE_LABELS[metric] ?? metric
  const none = (why: string): KpiModel => ({ label, value: null, series: [], tone: 'neutral', detail: why })
  switch (metric) {
    case 'runs': case 'delivered': case 'failed': {
      if (!d.runs) return none('the runs cannot be read')
      const rows = metric === 'runs' ? d.runs : d.runs.filter((r) => (metric === 'delivered' ? r.status === 'DELIVERED' : BAD_RUN.has(r.status)))
      const bad = d.runs.filter((r) => BAD_RUN.has(r.status)).length
      return { label, value: rows.length, series: sparkSeries(rows.map((r) => r.updated), now), tone: metric === 'failed' ? (rows.length ? 'bad' : 'ok') : bad ? 'warn' : rows.length ? 'ok' : 'neutral', detail: `${bad} failed or blocked of ${d.runs.length} read` }
    }
    case 'facts': {
      if (!d.facts) return none('the fact graph cannot be read')
      const untested = d.facts.filter((f) => f.grade === 'not_tested').length
      return { label, value: d.facts.length, series: sparkSeries(d.facts.map((f) => f.recorded), now), tone: untested > d.facts.length / 2 ? 'warn' : d.facts.length ? 'ok' : 'neutral', detail: `${untested} not tested, of the newest read` }
    }
    case 'tasks': {
      if (!d.tasks) return none('the work board cannot be read')
      const blocked = d.tasks.filter((t) => t.status === 'blocked').length
      return { label, value: d.tasks.length, series: sparkSeries(d.tasks.map((t) => t.updated), now), tone: blocked ? 'warn' : d.tasks.length ? 'ok' : 'neutral', detail: `${blocked} blocked` }
    }
    default: return { label: SOURCE_LABELS.events, value: d.events.length, series: sparkSeries(d.events.map((e) => e.at), now), tone: d.events.length ? 'ok' : 'neutral', detail: 'from the activity stream' }
  }
}

export interface Bar { label: string; value: number; tone: Tone }
const RUN_TONE = (s: string): Tone => (s === 'DELIVERED' ? 'ok' : BAD_RUN.has(s) ? 'bad' : s.startsWith('PAUSED') ? 'warn' : 'neutral')
const GRADE_TONE: Record<string, Tone> = { measured_live: 'ok', sourced: 'ok', inferred: 'warn', not_tested: 'neutral' }
const VERDICT_TONE: Record<string, Tone> = { PASS: 'ok', YES: 'ok', FAIL: 'bad', BLOCKED: 'bad', ESCALATE: 'warn', NO: 'warn' }
/** A distribution, largest first; null when its source could not be read. */
export function barModel(source: string, d: StudioSet): Bar[] | null {
  const tally = (xs: string[], tone: (k: string) => Tone) => {
    const m = new Map<string, number>()
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
    return [...m.entries()].map(([label, value]) => ({ label, value, tone: tone(label) })).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
  }
  switch (source) {
    case 'grades': return d.facts && tally(d.facts.map((f) => f.grade), (k) => GRADE_TONE[k] ?? 'neutral')
    case 'task_status': return d.tasks && tally(d.tasks.map((t) => t.status), (k) => (k === 'done' ? 'ok' : k === 'blocked' ? 'bad' : k === 'review' ? 'warn' : 'neutral'))
    case 'verdicts': return tally(d.events.flatMap((e) => (e.verdict ? [e.verdict] : [])), (k) => VERDICT_TONE[k] ?? 'neutral')
    default: return d.runs && tally(d.runs.map((r) => r.status), RUN_TONE)
  }
}

export interface TableModel { columns: string[]; numeric: boolean[]; rows: { key: string; cells: (string | number)[]; href: string | null }[] }
/** The table a data_table card draws from its source; null when that source could not be read. */
export function tableModel(source: string, d: StudioSet): TableModel | null {
  switch (source) {
    case 'facts': return d.facts && { columns: ['Subject', 'Predicate', 'Object', 'Grade', 'Recorded'], numeric: [false, false, false, false, false],
      rows: d.facts.map((f) => ({ key: f.id, cells: [f.subjectLabel ?? f.subject, f.predicate, f.object, f.grade, f.recorded.slice(0, 16).replace('T', ' ')], href: `/facts?subject=${encodeURIComponent(f.subject)}` })) }
    case 'tasks': return d.tasks && { columns: ['Task', 'Status', 'Priority', 'Assignee', 'Updated'], numeric: [false, false, false, false, false],
      rows: d.tasks.map((t) => ({ key: t.id, cells: [t.title, t.status, t.priority, t.assignee ?? '—', t.updated.slice(0, 16).replace('T', ' ')], href: '/work' })) }
    case 'agents': return d.agents && { columns: ['Agent', 'Status', 'Model', 'Box'], numeric: [false, false, false, false],
      rows: d.agents.map((a) => ({ key: a.id, cells: [a.name, a.status, a.model ?? '—', a.box ?? '—'], href: `/agents/${encodeURIComponent(a.id)}` })) }
    default: return d.runs && { columns: ['Run', 'Graph', 'Status', 'Tokens', 'Updated'], numeric: [false, false, false, true, false],
      rows: d.runs.map((r) => ({ key: r.id, cells: [r.id, r.graph, r.status, r.tokens, r.updated.slice(0, 16).replace('T', ' ')], href: `/runs/${encodeURIComponent(r.id)}` })) }
  }
}
/** The rows that contain every word of `q` (any cell, any case), sorted by column `col` (none: as read). */
export function sortSearch<R extends { cells: (string | number)[] }>(rows: readonly R[], q: string, col: number | null, dir: 'asc' | 'desc'): R[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const out = rows.filter((r) => { const hay = r.cells.join(' ').toLowerCase(); return words.every((w) => hay.includes(w)) })
  if (col === null) return out
  const k = dir === 'asc' ? 1 : -1
  return [...out].sort((a, b) => {
    const x = a.cells[col], y = b.cells[col]
    return k * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)))
  })
}

/** A small graph of the newest facts: each subject a hub, each object a leaf (or the subject it names), on two rings. */
export interface MiniGraph { width: number; height: number; nodes: { id: string; label: string; x: number; y: number; hub: boolean; grade: string | null }[]; edges: { from: string; to: string; label: string; grade: string }[] }
export function miniGraph(facts: readonly StudioFact[], max = 14): MiniGraph {
  const W = 480, H = 300, cx = W / 2, cy = H / 2
  const sample = facts.slice(0, max)
  const hubs = [...new Set(sample.map((f) => f.subject))]
  const leafKey = (f: StudioFact) => (hubs.includes(f.object) ? f.object : `${f.id}:o`)
  const leaves = sample.filter((f) => !hubs.includes(f.object))
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
  const ring = (i: number, n: number, rx: number, ry: number, off = 0) => [cx + rx * Math.cos(off + (2 * Math.PI * i) / Math.max(1, n)), cy + ry * Math.sin(off + (2 * Math.PI * i) / Math.max(1, n))]
  const r1 = hubs.length === 1 ? 0 : 1
  const nodes: MiniGraph['nodes'] = hubs.map((h, i) => {
    const [x, y] = ring(i, hubs.length, 90 * r1, 55 * r1, -Math.PI / 2)
    const f = sample.find((s) => s.subject === h)!
    return { id: h, label: clip(f.subjectLabel ?? h, 22), x: Math.round(x), y: Math.round(y), hub: true, grade: null }
  })
  leaves.forEach((f, i) => { const [x, y] = ring(i, leaves.length, 200, 118, -Math.PI / 2 + 0.3); nodes.push({ id: `${f.id}:o`, label: clip(f.object, 18), x: Math.round(x), y: Math.round(y), hub: false, grade: f.grade }) })
  return { width: W, height: H, nodes, edges: sample.map((f) => ({ from: f.subject, to: leafKey(f), label: f.predicate, grade: f.grade })) }
}

// --- spec 0076: the diagram widget ----------------------------------------------------------------------------------------

export interface Diagram { dir: 'LR' | 'TD'; nodes: { id: string; label: string }[]; edges: { from: string; to: string; label: string; dashed: boolean }[]; errors: string[] }
export const DIAGRAM_MAX_NODES = 40
export const DIAGRAM_PRESETS: Record<string, { label: string; source: string }> = {
  loop: { label: 'Loop flow', source: 'graph LR\nplan[Plan] --> work[Worker]\nwork --> judge[Judge]\njudge -->|FAIL| work\njudge -->|PASS| deliver[Deliver]\njudge -.->|BLOCKED| abort[Abort]' },
  hub: { label: 'Hub architecture', source: 'graph LR\nbrowser[Browser or phone] --> gateway[Gateway + Keycloak]\ngateway --> app[central-hub-app]\napp --> mcp[hub-mcp]\napp --> le[loop-engine]\napp --> facts[(facts-db)]\nle --> facts\nmcp --> facts\nle -.->|deploy secrets| bao[OpenBao]' },
  run: { label: 'Run lifecycle', source: 'graph TD\nqueued[QUEUED] --> running[RUNNING]\nrunning -->|ask| paused[PAUSED_ASK]\npaused -->|answer| running\nrunning -->|PASS| delivered[DELIVERED]\nrunning -.->|FAIL| failed[FAILED]' },
}
const NODE_RE = /^([A-Za-z][\w-]{0,40})(?:\[\(?([^\]\)]{1,60})\)?\]|\(([^)]{1,60})\)|\{([^}]{1,60})\})?$/
/** A small, safe subset of Mermaid's flowchart: `graph LR|TD`, then one edge or node per line: `a[Label] --> b`,
 *  `a -->|label| b`, `a --> b: label`, `a -.-> b` (dashed); `%%` starts a comment. A preset is `preset:<name>`. */
export function parseDiagram(source: string): Diagram {
  const src = source.startsWith('preset:') ? DIAGRAM_PRESETS[source.slice(7)]?.source ?? '' : source
  const d: Diagram = { dir: 'LR', nodes: [], edges: [], errors: [] }
  const node = (tok: string, line: number): string | null => {
    const m = NODE_RE.exec(tok.trim())
    if (!m) { d.errors.push(`line ${line}: "${tok.trim().slice(0, 30)}" is not a node`); return null }
    const label = (m[2] ?? m[3] ?? m[4] ?? '').trim()
    const known = d.nodes.find((n) => n.id === m[1])
    if (known) { if (label) known.label = label } else if (d.nodes.length < DIAGRAM_MAX_NODES) d.nodes.push({ id: m[1], label: label || m[1] })
    else { d.errors.push(`line ${line}: more than ${DIAGRAM_MAX_NODES} nodes`); return null }
    return m[1]
  }
  src.split('\n').slice(0, 120).forEach((raw, i) => {
    const line = raw.replace(/%%.*$/, '').trim()
    if (!line) return
    const head = /^(?:graph|flowchart)\s+(LR|RL|TD|TB|BT)$/i.exec(line)
    if (head) { d.dir = /^(LR|RL)$/i.test(head[1]) ? 'LR' : 'TD'; return }
    const e = /^(.+?)\s*(-\.->|-->|==>)\s*(?:\|([^|]{1,40})\|\s*)?(.+?)(?:\s*:\s*(.{1,40}))?$/.exec(line)
    if (!e) { node(line, i + 1); return }
    const a = node(e[1], i + 1), b = node(e[4], i + 1)
    if (a && b) d.edges.push({ from: a, to: b, label: (e[3] ?? e[5] ?? '').trim(), dashed: e[2] === '-.->' })
  })
  return d
}
export interface DiagramLayout { width: number; height: number; nodes: { id: string; label: string; x: number; y: number; w: number; h: number }[]; edges: { key: string; path: string; label: string; lx: number; ly: number; dashed: boolean; back: boolean }[] }
/** Layers by longest path from the roots (edges back up a layer are drawn as arcs), rows in source order. */
export function layoutDiagram(d: Diagram): DiagramLayout {
  const W = 132, H = 40, GX = 56, GY = 26, P = 14
  const layer = new Map(d.nodes.map((n) => [n.id, 0]))
  const order = new Map(d.nodes.map((n, i) => [n.id, i]))
  for (let pass = 0; pass < d.nodes.length; pass++) {
    let moved = false
    for (const e of d.edges) if (order.get(e.to)! > order.get(e.from)! && layer.get(e.to)! < layer.get(e.from)! + 1) { layer.set(e.to, layer.get(e.from)! + 1); moved = true }
    if (!moved) break
  }
  const cols = new Map<number, string[]>()
  for (const n of d.nodes) cols.set(layer.get(n.id)!, [...(cols.get(layer.get(n.id)!) ?? []), n.id])
  const lr = d.dir === 'LR'
  const nodes = d.nodes.map((n) => {
    const L = layer.get(n.id)!, R = cols.get(L)!.indexOf(n.id)
    const label = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label
    return { id: n.id, label, x: P + (lr ? L * (W + GX) : R * (W + GX)), y: P + 20 + (lr ? R * (H + GY) : L * (H + GY + 14)), w: W, h: H }
  })
  const at = new Map(nodes.map((n) => [n.id, n]))
  const edges = d.edges.map((e, i) => {
    const a = at.get(e.from)!, b = at.get(e.to)!
    const back = layer.get(e.to)! <= layer.get(e.from)!
    let path: string, lx: number, ly: number
    if (back) {
      const lift = 18 + (i % 3) * 8
      const [x1, y1, x2, y2] = lr ? [a.x + a.w / 2, a.y, b.x + b.w / 2, b.y] : [a.x + a.w, a.y + a.h / 2, b.x + b.w, b.y + b.h / 2]
      path = lr ? `M${x1},${y1} C${x1},${y1 - lift * 2} ${x2},${y2 - lift * 2} ${x2},${y2}` : `M${x1},${y1} C${x1 + lift * 2},${y1} ${x2 + lift * 2},${y2} ${x2},${y2}`
      lx = lr ? (x1 + x2) / 2 : Math.max(x1, x2) + lift * 1.5; ly = lr ? Math.min(y1, y2) - lift * 1.5 : (y1 + y2) / 2
    } else {
      const [x1, y1, x2, y2] = lr ? [a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2] : [a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y]
      const m = lr ? (x2 - x1) / 2 : (y2 - y1) / 2
      path = lr ? `M${x1},${y1} C${x1 + m},${y1} ${x2 - m},${y2} ${x2},${y2}` : `M${x1},${y1} C${x1},${y1 + m} ${x2},${y2 - m} ${x2},${y2}`
      lx = (x1 + x2) / 2; ly = (y1 + y2) / 2
    }
    return { key: `${e.from}>${e.to}#${i}`, path, label: e.label, lx: Math.round(lx), ly: Math.round(ly), dashed: e.dashed, back }
  })
  const width = Math.max(200, ...nodes.map((n) => n.x + n.w + P + 40))
  const height = Math.max(100, ...nodes.map((n) => n.y + n.h + P + 10))
  return { width, height, nodes, edges }
}

// --- spec 0076: the Markdown callout --------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')
/** A small Markdown (headings, lists, bold, italics, code, links to http(s) or a hub path) as HTML. Every character of
 *  the source is escaped before any tag is added, so no HTML the person typed reaches the page. */
export function renderMarkdown(md: string): string {
  const inline = (s: string) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])_([^_]+)_/g, '$1<em>$2</em>')
    // A link may go to the web (http, https) or to a page of the hub (one leading slash, never `//host`).
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/(?![/\\]))[^\s)"]*)\)/g, (_m, t: string, u: string) => `<a href="${u}"${u.startsWith('/') ? '' : ' rel="noopener noreferrer" target="_blank"'}>${t}</a>`)
  const out: string[] = []
  let list: string[] | null = null
  const flush = () => { if (list) { out.push(`<ul>${list.join('')}</ul>`); list = null } }
  for (const raw of md.slice(0, PROMPT_MAX).split('\n')) {
    const line = raw.trimEnd()
    const h = /^(#{1,3})\s+(.+)$/.exec(line), li = /^\s*[-*]\s+(.+)$/.exec(line)
    if (li) { (list ??= []).push(`<li>${inline(li[1])}</li>`); continue }
    flush()
    if (h) out.push(`<h${h[1].length + 2}>${inline(h[2])}</h${h[1].length + 2}>`)
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`)
  }
  flush()
  return out.join('')
}
