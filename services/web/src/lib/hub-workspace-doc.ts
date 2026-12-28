export type HubThemePreset =
  | 'hill90'
  | 'hill90-light'
  | 'catppuccin-mocha'
  | 'catppuccin-latte'
  | 'gruvbox'
  | 'tokyo-night'
  | 'nord'
  | 'dracula'
  | 'rose-pine'
  | 'github-dark'
  | 'github-light'

export const HUB_THEME_PRESET_IDS: readonly HubThemePreset[] = [
  'hill90',
  'hill90-light',
  'catppuccin-mocha',
  'catppuccin-latte',
  'gruvbox',
  'tokyo-night',
  'nord',
  'dracula',
  'rose-pine',
  'github-dark',
  'github-light',
] as const

export const LIGHT_THEME_PRESETS: ReadonlySet<HubThemePreset> = new Set([
  'hill90-light',
  'catppuccin-latte',
  'github-light',
])

export function isLightThemePreset(theme: HubThemePreset): boolean {
  return LIGHT_THEME_PRESETS.has(theme)
}

export function normalizeThemePreset(raw: unknown): HubThemePreset {
  if (raw === 'light') return 'hill90-light'
  if (typeof raw === 'string' && (HUB_THEME_PRESET_IDS as readonly string[]).includes(raw)) {
    return raw as HubThemePreset
  }
  return 'hill90'
}
export type HubDensity = 'comfortable' | 'compact'

export interface HubNavGroup {
  id: string
  label: string
  icon: string
  defaultOpen?: boolean
}

export interface HubNavItem {
  id: string
  label: string
  href: string
  icon: string
  group: 'core' | string
  kind?: 'link' | 'divider'
  hidden?: boolean
  pageId?: string
}

export type HubBlockType =
  | 'PageHeader'
  | 'Columns'
  | 'Divider'
  | 'KpiStat'
  | 'SlicerBar'
  | 'DataTable'
  | 'MetricChart'
  | 'NightShiftGrid'
  | 'AgentTeamTree'
  | 'VerifiedStamp'
  | 'EscalationMeter'
  | 'LiveAgentStage'
  | 'InfraPulse'
  | 'AgentRoster'
  | 'AgentProfileBuilder'
  | 'DrawingCanvas'
  | 'MarkdownNote'
  | 'OpsBrief'
  | 'Speedrun'
  | 'TechTree'
  | 'NowStrip'
  | 'TasteConstraintDeck'
  | 'DecisionCards'
  | 'SubagentChat'
  | 'ScreensWall'
  | 'LiveGraphReplay'
  | 'AckInbox'
  | 'Dictionary'
  | 'TrustLedger'
  | 'hub-brain'
  | 'x-signal-radar'
  | 'agent-trace-timeline'
  | 'AgentProfileHeader'
  | 'AgentGraphReplay'
  | 'AgentAbout'
  | 'AgentRoleKpis'
  | 'AgentNow'
  | 'AgentTasks'
  | 'AgentSkills'
  | 'AgentConfig'
  | 'AgentActivity'
  | 'AgentOrgChart'
  | 'AgentReachability'
  | 'AgentContextRot'
  | 'pack-widget'

export const PACK_WIDGET_KINDS = [
  'stat-strip',
  'status-list',
  'data-table',
  'log-stream',
  'timeline',
  'key-value',
  'action-bar',
  'live-feed',
] as const

export type PackWidgetKind = (typeof PACK_WIDGET_KINDS)[number]

const PACK_WIDGET_KIND_ALIASES: Record<string, PackWidgetKind> = {
  'stat-strip': 'stat-strip',
  'status-list': 'status-list',
  'data-table': 'data-table',
  'log-stream': 'log-stream',
  'log-tail': 'log-stream',
  timeline: 'timeline',
  'key-value': 'key-value',
  'markdown-card': 'key-value',
  'action-bar': 'action-bar',
  'live-feed': 'live-feed',
  'chart-line': 'stat-strip',
}

export function normalizePackWidgetKind(kind: unknown): PackWidgetKind {
  if (typeof kind === 'string') {
    const mapped = PACK_WIDGET_KIND_ALIASES[kind.trim().toLowerCase()]
    if (mapped) return mapped
  }
  return 'stat-strip'
}

export interface HubBlock {
  id: string
  type: HubBlockType
  props: Record<string, string | number>
  /** Only used when type === 'Columns' */
  slots?: HubBlock[][]
}

/** Where a route-bound Studio page renders relative to the built-in page: above it, below it, or instead of it. */
export type HubRouteSlotMode = 'above' | 'below' | 'replace'

export interface HubPageDoc {
  id: string
  slug: string
  name: string
  kind: 'home' | 'dashboard' | 'custom' | 'route'
  blocks: HubBlock[]
  /** Only for `kind: 'route'` pages: the normalized built-in pathname this page customizes (e.g. `/systems`). */
  routePath?: string
  /** Only for route pages: where the Studio blocks render relative to the built-in view. New route pages start as `replace`
   *  (design spec fnv1a-7e19f85e 9C: a full widget grid for any page); a page with no blocks never hides the built-in view. */
  routeSlotMode?: HubRouteSlotMode
}

export interface HubPageBlueprint {
  id: string
  name: string
  description?: string
  blocks: HubBlock[]
  createdAt: string
}

export interface HubWorkspaceDoc {
  schemaVersion: 6
  theme: HubThemePreset
  density: HubDensity
  navGroups: HubNavGroup[]
  navItems: HubNavItem[]
  pages: HubPageDoc[]
  blueprints?: HubPageBlueprint[]
  /** Explicit Install / Uninstall choices by integration id; see lib/integrations.ts. */
  integrations?: Record<string, boolean>
}

export const HUB_ICON_NAMES = [
  'home',
  'dashboard',
  'chat',
  'tasks',
  'bot',
  'book',
  'server',
  'activity',
  'workflow',
  'cpu',
  'shield',
  'plug',
  'waypoints',
  'booka',
  'layers',
  'hammer',
  'settings',
  'user',
  'terminal',
  'monitor',
  'cloud',
  'database',
  'globe',
  'folder',
  'code',
  'chart',
  'git',
  'sparkles',
  'flame',
  'wrench',
  'key',
  'lock',
  'bell',
  'compass',
  'radar',
  'star',
  'heart',
] as const

export interface BlockCatalogEntry {
  type: HubBlockType
  label: string
  category: 'Layout' | 'Live Features' | 'Data & BI' | 'X-Motion & Agents' | 'Agent Profile' | 'Drawings & Notes'
  desc: string
  defaultProps: Record<string, string | number>
  defaultSlots?: HubBlock[][]
}

export const BLOCK_CATALOG: BlockCatalogEntry[] = [
  {
    type: 'TrustLedger',
    label: 'Trust Ledger',
    category: 'Live Features',
    desc: 'Live subsystem trust status, TTL age, and proof commands from /api/v1/trust/ledger',
    defaultProps: {
      title: 'Trust Ledger',
    },
  },
  {
    type: 'hub-brain',
    label: 'Hub-Brain Recall & Radar',
    category: 'Live Features',
    desc: 'Hybrid semantic recall across hub repos and staleness/contradiction radar',
    defaultProps: {
      title: 'Hub-Brain Recall & Radar',
      colSpan: 6,
    },
  },
  {
    type: 'x-signal-radar',
    label: 'X Signal Radar',
    category: 'Live Features',
    desc: 'Paste x.com URLs or bookmark JSON to distill sanitized Signal, Already Built, and Noise cards',
    defaultProps: {
      title: 'X Signal Radar',
      colSpan: 6,
    },
  },
  {
    type: 'agent-trace-timeline',
    label: 'Agent Trace Timeline',
    category: 'Live Features',
    desc: 'Collapsible agent span tree with tool call args, status pills, handoff, and approval badges',
    defaultProps: {
      title: 'Agent Trace Timeline',
      colSpan: 6,
    },
  },
  {
    type: 'PageHeader',
    label: 'Page Header',
    category: 'Layout',
    desc: 'Title, live status badge, and primary action button',
    defaultProps: {
      title: 'Workspace Overview',
      subtitle: 'Live platform status and agent coordination',
      badge: 'Command',
      ctaLabel: 'Open Chat',
      ctaHref: '/chat',
    },
  },
  {
    type: 'Columns',
    label: 'Columns Grid',
    category: 'Layout',
    desc: '2, 3, or 4 nested columns — drop any widget inside',
    defaultProps: { columns: 2, gap: 'md' },
    defaultSlots: [[], []],
  },
  {
    type: 'Divider',
    label: 'Section Divider',
    category: 'Layout',
    desc: 'Quiet horizontal rule with optional uppercase section label',
    defaultProps: { label: 'SYSTEM INTELLIGENCE' },
  },
  {
    type: 'KpiStat',
    label: 'KPI Stat Tile',
    category: 'Data & BI',
    desc: 'Calm metric tile bound to live agents, tasks, vault, or custom value',
    defaultProps: {
      label: 'Platform Health',
      binding: 'systemStatus',
      customValue: '',
      subtitle: '',
      href: '/systems',
      style: 'card',
    },
  },
  {
    type: 'SlicerBar',
    label: 'Slicer / Filter Bar',
    category: 'Data & BI',
    desc: 'Interactive filter pills that live-filter tables, charts, and infra',
    defaultProps: {
      label: 'Platform',
      filterKey: 'env',
      optionsCsv: 'All, c1, VPS, Proxmox, Edge',
    },
  },
  {
    type: 'DataTable',
    label: 'Data Table',
    category: 'Data & BI',
    desc: 'Searchable, sortable table reactive to Slicer filters',
    defaultProps: {
      title: 'Infrastructure & Services',
      source: 'infra',
      showSearch: 'yes',
    },
  },
  {
    type: 'MetricChart',
    label: 'Chart / Progress',
    category: 'Data & BI',
    desc: 'Vertical bars or horizontal progress bars reactive to slicers',
    defaultProps: {
      title: 'Recent Runs by Status',
      chartType: 'bars',
      seriesCsv: '',
    },
  },
  {
    type: 'NightShiftGrid',
    label: 'Night-Shift Grid',
    category: 'X-Motion & Agents',
    desc: 'Live hopping agent indicator sweeping active loop/job slots',
    defaultProps: {
      title: 'Night-Shift Grid',
      subtitle: 'Autonomous loop slots & live status cursor',
    },
  },
  {
    type: 'AgentTeamTree',
    label: 'Agent Team Tree',
    category: 'X-Motion & Agents',
    desc: 'Terminal-style graph of Coordinator, Paperclip, Hermes & OpenClaw workers',
    defaultProps: {
      title: 'Agent Team Topology',
    },
  },
  {
    type: 'VerifiedStamp',
    label: 'Verified Stamp',
    category: 'X-Motion & Agents',
    desc: 'Evidence-gated check bars that stamp VERIFIED only when all pass',
    defaultProps: {
      title: 'Done Gate & Proof Checks',
    },
  },
  {
    type: 'EscalationMeter',
    label: 'Escalation Bar',
    category: 'X-Motion & Agents',
    desc: 'Which work goes to code and which to a model (unmeasured)',
    defaultProps: {
      title: 'Model Routing & Escalation',
    },
  },
  {
    type: 'LiveAgentStage',
    label: 'Agent Watch',
    category: 'X-Motion & Agents',
    desc: 'Harness worker heartbeats, with links to live screens',
    defaultProps: {
      title: 'Agent Watch',
      agentName: '',
    },
  },
  {
    type: 'AgentRoster',
    label: 'Agents & Harnesses',
    category: 'X-Motion & Agents',
    desc: 'Live roster of configured agents with quick Watch links',
    defaultProps: {
      title: 'Agents & Harnesses',
    },
  },
  {
    type: 'AgentProfileBuilder',
    label: 'Agent Profile Builder',
    category: 'X-Motion & Agents',
    desc: 'Composable agent profile (Role, Skills, hub-mcp Tools, Knowledge Method & Benchmark Matrix)',
    defaultProps: {
      title: 'Composable Agent Profile Builder',
    },
  },
  {
    type: 'InfraPulse',
    label: 'Infrastructure Pulse',
    category: 'X-Motion & Agents',
    desc: 'Clickable c1, VPS, Proxmox, and Edge health list',
    defaultProps: {
      title: 'Infrastructure & Connected Platforms',
    },
  },
  {
    type: 'DrawingCanvas',
    label: 'Drawing Canvas',
    category: 'Drawings & Notes',
    desc: 'Freehand pen, boxes & arrows whiteboard saved automatically',
    defaultProps: {
      title: 'Architecture Sketchpad',
      height: 260,
    },
  },
  {
    type: 'MarkdownNote',
    label: 'Note / Callout',
    category: 'Drawings & Notes',
    desc: 'Clean decision note or scratchpad card',
    defaultProps: {
      title: 'Workspace Note',
      body: 'Every widget, column, and sidebar drawer on this page is owned by Central Hub JSON — zero vendor lock-in.',
      tone: 'neutral',
    },
  },
  {
    type: 'OpsBrief',
    label: 'Ops Brief',
    category: 'Live Features',
    desc: 'Live operational brief and alerts from /api/v1/ops/brief',
    defaultProps: { title: 'Ops Brief', colSpan: 6 },
  },
  {
    type: 'Speedrun',
    label: 'Work Progress',
    category: 'Live Features',
    desc: 'Active splits and needs-you counts from /api/v1/speedrun',
    defaultProps: { title: 'Work Progress', colSpan: 6 },
  },
  {
    type: 'TechTree',
    label: 'Milestones',
    category: 'Live Features',
    desc: 'Platform milestones from /api/v1/tech-tree',
    defaultProps: { title: 'Milestones', colSpan: 6 },
  },
  {
    type: 'NowStrip',
    label: 'Now Strip',
    category: 'Live Features',
    desc: 'Live wave status, prod parity, and pending owner unblocks',
    defaultProps: { title: 'Now Strip', colSpan: 12 },
  },
  {
    type: 'TasteConstraintDeck',
    label: 'Taste & Constraints',
    category: 'Live Features',
    desc: 'Git-backed likes, dislikes, and active rules with 1-click prune',
    defaultProps: { title: 'Taste & Constraints', colSpan: 6 },
  },
  {
    type: 'DecisionCards',
    label: 'Decision Cards',
    category: 'Live Features',
    desc: 'Visual A/B decision cards with Approve A / Approve B / Reject',
    defaultProps: { title: 'Decision Cards', colSpan: 6 },
  },
  {
    type: 'SubagentChat',
    label: 'Subagent Chat',
    category: 'Live Features',
    desc: 'Live subagent chat feed from /api/v1/chat/subagents',
    defaultProps: { title: 'Subagent Chat', colSpan: 6 },
  },
  {
    type: 'ScreensWall',
    label: 'Screens Wall',
    category: 'Live Features',
    desc: 'Attached remote screen probes from /api/v1/screens/wall',
    defaultProps: { title: 'Screens Wall', colSpan: 6 },
  },
  {
    type: 'LiveGraphReplay',
    label: 'Live Graph Execution & Replay',
    category: 'Live Features',
    desc: 'Stateless-node wave execution graph with step-by-step checkpoint scrubber & measured duration_ms',
    defaultProps: { title: 'Live Graph Execution & Replay', colSpan: 6 },
  },
  {
    type: 'AckInbox',
    label: 'Needs Your Ack',
    category: 'Live Features',
    desc: 'Ack-when-ready inbox & Conversation Replay viewer for standalone agy/claude/codex threads',
    defaultProps: { title: 'Needs Your Ack', colSpan: 6 },
  },
  {
    type: 'Dictionary',
    label: 'Dictionary',
    category: 'Live Features',
    desc: 'Searchable visual dictionary from /api/v1/dictionary',
    defaultProps: { title: 'Dictionary', colSpan: 6 },
  },
  {
    type: 'AgentProfileHeader',
    label: 'Agent Profile Header',
    category: 'Agent Profile',
    desc: 'Signal SVG avatar, status pill, role, and quick link (zero human faces)',
    defaultProps: { title: '', agentId: '', colSpan: 12, gridH: 2 },
  },
  {
    type: 'AgentGraphReplay',
    label: 'Live Graph Execution & Replay',
    category: 'Agent Profile',
    desc: 'Drop-in stateless-node graph execution & step-by-step replay scrubber for this agent',
    defaultProps: { title: 'Live Graph Execution & Replay', agentId: '', colSpan: 6, gridH: 4 },
  },
  {
    type: 'AgentAbout',
    label: 'Agent About',
    category: 'Agent Profile',
    desc: 'Agent bio, repository scope, and isolation summary',
    defaultProps: { title: 'About', agentId: '', view: 'full', colSpan: 12, gridH: 2 },
  },
  {
    type: 'AgentRoleKpis',
    label: 'Agent Role KPIs',
    category: 'Agent Profile',
    desc: 'Role-specific KPI strip (builder, reviewer, persistent, or live telemetry)',
    defaultProps: { title: 'KPIs', agentId: '', view: 'visual', colSpan: 12, gridH: 3 },
  },
  {
    type: 'AgentNow',
    label: 'Agent Now',
    category: 'Agent Profile',
    desc: 'Live active task pulse, branch, step progress bar, or paused state',
    defaultProps: { title: 'Now', agentId: '', view: 'progress', colSpan: 8, gridH: 2 },
  },
  {
    type: 'AgentTasks',
    label: 'Agent Tasks',
    category: 'Agent Profile',
    desc: 'Contribution heatmap or weekly task bar chart',
    defaultProps: { title: 'Tasks', agentId: '', view: 'bars', colSpan: 4, gridH: 3 },
  },
  {
    type: 'AgentSkills',
    label: 'Agent Skills',
    category: 'Agent Profile',
    desc: 'Pinned skills with usage bars or compact chips',
    defaultProps: { title: 'Skills', agentId: '', view: 'bars', colSpan: 4, gridH: 4 },
  },
  {
    type: 'AgentConfig',
    label: 'Agent Configuration',
    category: 'Agent Profile',
    desc: 'Model, context, memory, runtime, tools, and identity bindings',
    defaultProps: { title: 'Configuration', agentId: '', colSpan: 4, gridH: 4 },
  },
  {
    type: 'AgentActivity',
    label: 'Agent Activity',
    category: 'Agent Profile',
    desc: 'Recent PRs, tasks, handbook updates, memory promotions, and routines',
    defaultProps: { title: 'Activity', agentId: '', colSpan: 4, gridH: 4 },
  },
  {
    type: 'AgentOrgChart',
    label: 'Agent Org Chart',
    category: 'Agent Profile',
    desc: 'Manager, peers, and direct reports',
    defaultProps: { title: 'Org chart', agentId: '', colSpan: 4, gridH: 3 },
  },
  {
    type: 'AgentReachability',
    label: 'Agent Reachability',
    category: 'Agent Profile',
    desc: 'Target access and last probe matrix',
    defaultProps: { title: 'Target reachability', agentId: '', colSpan: 4, gridH: 3 },
  },
  {
    type: 'AgentContextRot',
    label: 'Agent Parallel Lanes',
    category: 'Agent Profile',
    desc: 'Window fill and compactions per active lane',
    defaultProps: { title: 'Parallel lanes · context', agentId: '', colSpan: 4, gridH: 3 },
  },
  {
    type: 'pack-widget',
    label: 'Pack Widget',
    category: 'Data & BI',
    desc: 'First-class widget from any discovered integration pack (all 8 typed kinds)',
    defaultProps: {
      packId: 'docker',
      widgetId: 'engine-stats',
      title: 'Docker Engine Summary',
      kind: 'stat-strip',
      colSpan: 4,
      description: 'Live or manifest-ready integration pack widget',
      accent: '',
      dataSource: 'pack-manifests',
      packName: 'Docker',
      status: 'manifest_ready',
    },
  },
]

const VALID_HUB_BLOCK_TYPES = new Set<string>(BLOCK_CATALOG.map((c) => c.type))

export function clampColSpan(value: unknown, fallback = 4): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(12, Math.round(n)))
}

export function normalizeBlock(raw: unknown): HubBlock | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const type = typeof rec.type === 'string' && VALID_HUB_BLOCK_TYPES.has(rec.type) ? (rec.type as HubBlockType) : null
  if (!type) return null
  const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `blk-${type.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`
  const rawProps = rec.props && typeof rec.props === 'object' && !Array.isArray(rec.props) ? (rec.props as Record<string, unknown>) : {}
  const props: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(rawProps)) {
    if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) props[k] = v
  }
  if (type === 'pack-widget') {
    const packId = String(props.packId || rawProps.pack_id || 'docker').trim() || 'docker'
    const widgetId = String(props.widgetId || rawProps.widget_id || 'engine-stats').trim() || 'engine-stats'
    const title = String(props.title || `${packId}: ${widgetId}`).trim() || 'Pack Widget'
    const kind = normalizePackWidgetKind(props.kind ?? rawProps.primitive)
    const colSpan = clampColSpan(props.colSpan ?? rawProps.w, 4)
    props.packId = packId
    props.widgetId = widgetId
    props.title = title
    props.kind = kind
    props.colSpan = colSpan
    if (props.packName === undefined) props.packName = packId
    if (props.status === undefined) props.status = 'manifest_ready'
    if (props.dataSource === undefined) props.dataSource = 'pack-manifests'
  }
  let slots: HubBlock[][] | undefined
  if (type === 'Columns' && Array.isArray(rec.slots)) {
    slots = rec.slots.map((col) =>
      Array.isArray(col) ? col.map(normalizeBlock).filter((b): b is HubBlock => b !== null) : [],
    )
  } else if (type === 'Columns' && typeof props.slotsJson === 'string') {
    try {
      const parsed = JSON.parse(props.slotsJson)
      if (Array.isArray(parsed)) {
        slots = parsed.map((col) =>
          Array.isArray(col) ? col.map(normalizeBlock).filter((b): b is HubBlock => b !== null) : [],
        )
        delete props.slotsJson
      }
    } catch {
      /* ignore malformed slotsJson */
    }
  }
  return slots ? { id, type, props, slots } : { id, type, props }
}

export function makePackWidgetBlock(
  pack: { pack_id: string; name?: string; status?: string; source?: string; measured?: boolean },
  spec: { id: string; title: string; primitive?: string; description?: string },
  colSpan?: number,
): HubBlock {
  const kind = normalizePackWidgetKind(spec.primitive)
  const defaultSpan = colSpan ?? (kind === 'data-table' || kind === 'log-stream' ? 8 : kind === 'status-list' || kind === 'timeline' ? 6 : 4)
  const safePack = pack.pack_id.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  const safeSpec = spec.id.toLowerCase().replace(/[^a-z0-9-]+/g, '-')
  return {
    id: `blk-pw-${safePack}-${safeSpec}-${Math.random().toString(36).slice(2, 6)}`,
    type: 'pack-widget',
    props: {
      packId: pack.pack_id,
      widgetId: spec.id,
      title: spec.title,
      kind,
      colSpan: clampColSpan(defaultSpan, 4),
      description: spec.description ?? '',
      accent: '',
      dataSource: pack.measured ? 'loop-engine' : pack.source ?? 'pack-manifests',
      packName: pack.name ?? pack.pack_id,
      status: pack.status ?? (pack.measured ? 'live' : 'manifest_ready'),
    },
  }
}

export type DockLayoutOp =
  | {
      op: 'add_widget'
      packId: string
      widgetId: string
      title: string
      kind?: PackWidgetKind | string
      colSpan?: number
      packName?: string
      description?: string
      dataSource?: string
      status?: string
    }
  | { op: 'remove_widget'; blockId?: string; query?: string }
  | { op: 'move_widget'; blockId?: string; query?: string; direction: 'up' | 'down' | -1 | 1 }
  | { op: 'apply_preset'; presetId: string; blocks: HubBlock[] }

export function applyDockLayoutOp(doc: HubWorkspaceDoc, pageId: string, op: DockLayoutOp): HubWorkspaceDoc {
  const page = doc.pages.find((p) => p.id === pageId || p.slug === pageId)
  if (!page) return doc
  const matchBlock = (blocks: HubBlock[], blockId?: string, query?: string): string | null => {
    if (blockId && findBlockById(blocks, blockId)) return blockId
    const q = (query ?? '').trim().toLowerCase()
    if (!q) return null
    for (const b of blocks) {
      const hay = `${b.id} ${b.type} ${String(b.props.title || '')} ${String(b.props.packId || '')} ${String(b.props.widgetId || '')}`.toLowerCase()
      if (hay.includes(q)) return b.id
      if (b.slots) {
        for (const col of b.slots) {
          const hit = matchBlock(col, undefined, q)
          if (hit) return hit
        }
      }
    }
    return null
  }
  let nextBlocks = page.blocks
  if (op.op === 'add_widget') {
    const blk = makePackWidgetBlock(
      { pack_id: op.packId, name: op.packName, status: op.status, source: op.dataSource },
      { id: op.widgetId, title: op.title, primitive: op.kind, description: op.description },
      op.colSpan,
    )
    nextBlocks = [...page.blocks, blk]
  } else if (op.op === 'remove_widget') {
    const targetId = matchBlock(page.blocks, op.blockId, op.query)
    if (!targetId) return doc
    nextBlocks = deleteBlockById(page.blocks, targetId)
  } else if (op.op === 'move_widget') {
    const targetId = matchBlock(page.blocks, op.blockId, op.query)
    if (!targetId) return doc
    const delta: -1 | 1 = op.direction === 'up' || op.direction === -1 ? -1 : 1
    nextBlocks = moveBlockById(page.blocks, targetId, delta)
  } else if (op.op === 'apply_preset') {
    nextBlocks = op.blocks.map((b) => normalizeBlock(b) ?? b)
  }
  if (nextBlocks === page.blocks) return doc
  return {
    ...doc,
    pages: doc.pages.map((p) => (p.id === page.id ? { ...p, blocks: nextBlocks } : p)),
  }
}

export function makeBlock(type: HubBlockType): HubBlock {
  const spec = BLOCK_CATALOG.find((c) => c.type === type) || BLOCK_CATALOG[0]
  const id = `blk-${type.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`
  return {
    id,
    type,
    props: { ...spec.defaultProps },
    slots: spec.defaultSlots ? spec.defaultSlots.map((s) => [...s]) : undefined,
  }
}

/** The schemaVersion 4 defaults, frozen: used only to tell an untouched v4 doc from a customized one. */
export const LEGACY_V4_NAV_GROUPS: HubNavGroup[] = [
  { id: 'operations', label: 'Operations', icon: 'activity', defaultOpen: false },
  { id: 'connect', label: 'AI & Harnesses', icon: 'cpu', defaultOpen: false },
  { id: 'knowledge', label: 'Knowledge', icon: 'book', defaultOpen: false },
  { id: 'infra', label: 'Infrastructure', icon: 'server', defaultOpen: false },
  { id: 'admin', label: 'Admin', icon: 'settings', defaultOpen: false },
]

export const LEGACY_V4_NAV_ITEMS: HubNavItem[] = [
  { id: 'home', label: 'Home', href: '/', icon: 'home', group: 'core', pageId: 'home' },
  { id: 'chat', label: 'Chat', href: '/chat', icon: 'chat', group: 'core' },
  { id: 'tasks', label: 'Work', href: '/work', icon: 'tasks', group: 'core' },
  { id: 'agents', label: 'Agents', href: '/agents', icon: 'bot', group: 'core' },
  { id: 'dashboards', label: 'Studio', href: '/studio', icon: 'dashboard', group: 'core', pageId: 'studio-overview' },

  { id: 'runs', label: 'Runs', href: '/runs', icon: 'activity', group: 'operations' },
  { id: 'approvals', label: 'Approvals', href: '/operations/approvals', icon: 'bell', group: 'operations' },
  { id: 'loops', label: 'Loops & Schedules', href: '/loops', icon: 'workflow', group: 'operations' },

  { id: 'connect-ai', label: 'Models & Providers', href: '/connect', icon: 'cpu', group: 'connect' },
  { id: 'connect-harnesses', label: 'Agent Harnesses', href: '/connect/harnesses', icon: 'terminal', group: 'connect' },
  { id: 'connect-ext', label: 'Skills & MCP', href: '/connect/extensions', icon: 'sparkles', group: 'connect' },
  { id: 'connect-grd', label: 'Guardrails & Vault', href: '/connect/guardrails', icon: 'lock', group: 'connect' },

  { id: 'notebook', label: 'Notebook', href: '/notebook', icon: 'book', group: 'knowledge' },
  { id: 'facts', label: 'Fact Graph', href: '/facts', icon: 'waypoints', group: 'knowledge' },
  { id: 'library', label: 'Library & RAG', href: '/knowledge/library', icon: 'database', group: 'knowledge' },
  { id: 'memories', label: 'Run Memories', href: '/knowledge/memories', icon: 'sparkles', group: 'knowledge' },
  { id: 'signals', label: 'Signals Radar', href: '/signals', icon: 'radar', group: 'knowledge' },
  { id: 'dictionary', label: 'Dictionary', href: '/dictionary', icon: 'booka', group: 'knowledge' },

  { id: 'systems', label: 'Fleet & Hosts', href: '/systems', icon: 'server', group: 'infra' },
  { id: 'sandboxes', label: 'Sandboxes & Boxes', href: '/systems/sandboxes', icon: 'monitor', group: 'infra' },
  { id: 'connect-sys', label: 'Service Integrations', href: '/connect/systems', icon: 'plug', group: 'infra' },

  { id: 'connect-id', label: 'Identity & SSO', href: '/connect/identity', icon: 'shield', group: 'admin' },
  { id: 'architecture', label: 'System Architecture', href: '/harness', icon: 'layers', group: 'admin' },
  { id: 'profile', label: 'Preferences', href: '/profile', icon: 'user', group: 'admin' },
]

/** The schemaVersion 5 defaults, frozen: used only to tell an untouched v5 doc from a customized one. */
export const LEGACY_V5_NAV_GROUPS: HubNavGroup[] = [
  { id: 'operations', label: 'Operations', icon: 'activity', defaultOpen: false },
  { id: 'connect', label: 'AI & Harnesses', icon: 'cpu', defaultOpen: false },
  { id: 'knowledge', label: 'Knowledge', icon: 'book', defaultOpen: false },
  { id: 'infra', label: 'Infrastructure', icon: 'server', defaultOpen: false },
  { id: 'developer', label: 'Developer', icon: 'code', defaultOpen: false },
  { id: 'admin', label: 'Admin', icon: 'settings', defaultOpen: false },
]

export const LEGACY_V5_NAV_ITEMS: HubNavItem[] = [
  { id: 'home', label: 'Home', href: '/', icon: 'home', group: 'core', pageId: 'home' },
  { id: 'chat', label: 'Chat', href: '/chat', icon: 'chat', group: 'core' },
  { id: 'tasks', label: 'Work', href: '/work', icon: 'tasks', group: 'core' },
  { id: 'agents', label: 'Agents', href: '/agents', icon: 'bot', group: 'core' },
  { id: 'dashboards', label: 'Studio', href: '/studio', icon: 'dashboard', group: 'core', pageId: 'studio-overview' },

  { id: 'runs', label: 'Runs', href: '/runs', icon: 'activity', group: 'operations' },
  { id: 'approvals', label: 'Approvals', href: '/operations/approvals', icon: 'bell', group: 'operations' },
  { id: 'loops', label: 'Workflows', href: '/loops', icon: 'workflow', group: 'operations' },

  { id: 'connect-ai', label: 'Models & Providers', href: '/connect', icon: 'cpu', group: 'connect' },
  { id: 'connect-harnesses', label: 'Agent Harnesses', href: '/connect/harnesses', icon: 'terminal', group: 'connect' },
  { id: 'connect-ext', label: 'Skills & MCP', href: '/connect/extensions', icon: 'sparkles', group: 'connect' },
  { id: 'connect-grd', label: 'Guardrails & Vault', href: '/connect/guardrails', icon: 'lock', group: 'connect' },

  { id: 'notebook', label: 'Notebook', href: '/notebook', icon: 'book', group: 'knowledge' },
  { id: 'facts', label: 'Fact Graph', href: '/facts', icon: 'waypoints', group: 'knowledge' },
  { id: 'library', label: 'Library & RAG', href: '/knowledge/library', icon: 'database', group: 'knowledge' },
  { id: 'memories', label: 'Run Memories', href: '/knowledge/memories', icon: 'sparkles', group: 'knowledge' },
  { id: 'signals', label: 'Signals Radar', href: '/signals', icon: 'radar', group: 'knowledge' },
  { id: 'dictionary', label: 'Dictionary', href: '/dictionary', icon: 'booka', group: 'knowledge' },

  { id: 'systems', label: 'Fleet & Hosts', href: '/systems', icon: 'server', group: 'infra' },
  { id: 'sandboxes', label: 'Sandboxes & Boxes', href: '/systems/sandboxes', icon: 'monitor', group: 'infra' },
  { id: 'connect-sys', label: 'Service Integrations', href: '/connect/systems', icon: 'plug', group: 'infra' },

  { id: 'architecture', label: 'System Architecture', href: '/harness', icon: 'layers', group: 'developer' },
  { id: 'developer-api', label: 'API & Developer', href: '/developer/api', icon: 'code', group: 'developer' },

  { id: 'connect-id', label: 'Identity & SSO', href: '/connect/identity', icon: 'shield', group: 'admin' },
]

/**
 * IA v7 (still schemaVersion 6): six pinned destinations that render open on SSR, and three drawers, Integrations,
 * Knowledge and System. Every route keeps its v6 id and unique pathname; `/screens` is new.
 * `Preferences` (`/profile`) stays in the top-right avatar menu.
 */
export const DEFAULT_NAV_GROUPS: HubNavGroup[] = [
  { id: 'integrations', label: 'Integrations', icon: 'plug', defaultOpen: false },
  { id: 'knowledge', label: 'Knowledge', icon: 'book', defaultOpen: false },
  { id: 'system', label: 'System', icon: 'server', defaultOpen: false },
]

export const DEFAULT_NAV_ITEMS: HubNavItem[] = [
  { id: 'home', label: 'Home', href: '/', icon: 'home', group: 'core', pageId: 'home' },
  { id: 'chat', label: 'Chat', href: '/chat', icon: 'chat', group: 'core' },
  { id: 'screens', label: 'Screens', href: '/screens', icon: 'monitor', group: 'core' },
  { id: 'dashboards', label: 'Studio', href: '/studio', icon: 'dashboard', group: 'core', pageId: 'studio-overview' },
  { id: 'runs', label: 'Runs', href: '/runs', icon: 'activity', group: 'core' },
  { id: 'approvals', label: 'Approvals', href: '/operations/approvals', icon: 'bell', group: 'core' },

  { id: 'connect-sys', label: 'Service Integrations', href: '/connect/systems', icon: 'plug', group: 'integrations' },
  { id: 'connect-harnesses', label: 'Agent Harnesses', href: '/connect/harnesses', icon: 'terminal', group: 'integrations' },
  { id: 'connect-ai', label: 'AI Models', href: '/connect', icon: 'cpu', group: 'integrations' },
  { id: 'connect-ext', label: 'Skills & MCP', href: '/connect/extensions', icon: 'sparkles', group: 'integrations' },
  { id: 'connect-grd', label: 'Guardrails & Vault', href: '/connect/guardrails', icon: 'lock', group: 'integrations' },

  { id: 'notebook', label: 'Notebook', href: '/notebook', icon: 'book', group: 'knowledge' },
  { id: 'library', label: 'Library & Context', href: '/knowledge/library', icon: 'database', group: 'knowledge' },
  { id: 'memories', label: 'Memories', href: '/knowledge/memories', icon: 'sparkles', group: 'knowledge' },
  { id: 'dictionary', label: 'Dictionary', href: '/dictionary', icon: 'booka', group: 'knowledge' },
  { id: 'facts', label: 'Fact Graph', href: '/facts', icon: 'waypoints', group: 'knowledge' },
  { id: 'graphs', label: 'Graphs', href: '/graphs', icon: 'workflow', group: 'knowledge' },
  { id: 'signals', label: 'Signals', href: '/signals', icon: 'radar', group: 'knowledge' },
  { id: 'learn', label: 'Brain Training', href: '/learn', icon: 'sparkles', group: 'knowledge' },

  { id: 'systems', label: 'Systems & Fleet', href: '/systems', icon: 'server', group: 'system' },
  { id: 'sandboxes', label: 'Sandboxes', href: '/systems/sandboxes', icon: 'monitor', group: 'system' },
  { id: 'agents', label: 'Agents', href: '/agents', icon: 'bot', group: 'system' },
  { id: 'tasks', label: 'Work', href: '/work', icon: 'tasks', group: 'system' },
  { id: 'loops', label: 'Loops', href: '/loops', icon: 'workflow', group: 'system' },
  { id: 'developer-api', label: 'API & Developer', href: '/developer/api', icon: 'code', group: 'system' },
  { id: 'connect-id', label: 'Identity & SSO', href: '/connect/identity', icon: 'shield', group: 'system' },
  { id: 'architecture', label: 'System Architecture', href: '/harness', icon: 'layers', group: 'system' },
]

/** The first schemaVersion 6 defaults, frozen: used only to tell an untouched nav from a customized one. */
export const LEGACY_V6_NAV_GROUPS: HubNavGroup[] = [
  { id: 'build', label: 'Build', icon: 'hammer', defaultOpen: false },
  { id: 'knowledge', label: 'Knowledge', icon: 'book', defaultOpen: false },
  { id: 'operate', label: 'Operate', icon: 'activity', defaultOpen: false },
  { id: 'system', label: 'System', icon: 'server', defaultOpen: false },
]

export const LEGACY_V6_NAV_ITEMS: HubNavItem[] = [
  { id: 'home', label: 'Home', href: '/', icon: 'home', group: 'core', pageId: 'home' },
  { id: 'chat', label: 'Chat', href: '/chat', icon: 'chat', group: 'core' },
  { id: 'runs', label: 'Runs', href: '/runs', icon: 'activity', group: 'core' },
  { id: 'agents', label: 'Agents', href: '/agents', icon: 'bot', group: 'core' },

  { id: 'tasks', label: 'Work', href: '/work', icon: 'tasks', group: 'build' },
  { id: 'loops', label: 'Workflows', href: '/loops', icon: 'workflow', group: 'build' },
  { id: 'dashboards', label: 'Studio', href: '/studio', icon: 'dashboard', group: 'build', pageId: 'studio-overview' },
  { id: 'developer-api', label: 'API & Developer', href: '/developer/api', icon: 'code', group: 'build' },
  { id: 'notebook', label: 'Notebook', href: '/notebook', icon: 'book', group: 'knowledge' },
  { id: 'library', label: 'Library & Context', href: '/knowledge/library', icon: 'database', group: 'knowledge' },
  { id: 'memories', label: 'Memories', href: '/knowledge/memories', icon: 'sparkles', group: 'knowledge' },
  { id: 'dictionary', label: 'Dictionary', href: '/dictionary', icon: 'booka', group: 'knowledge' },
  { id: 'facts', label: 'Fact Graph', href: '/facts', icon: 'waypoints', group: 'knowledge' },
  { id: 'graphs', label: 'Graphs', href: '/graphs', icon: 'workflow', group: 'knowledge' },
  { id: 'signals', label: 'Signals', href: '/signals', icon: 'radar', group: 'knowledge' },

  { id: 'approvals', label: 'Approvals', href: '/operations/approvals', icon: 'bell', group: 'operate' },
  { id: 'connect-ai', label: 'AI Models', href: '/connect', icon: 'cpu', group: 'operate' },
  { id: 'connect-harnesses', label: 'Agent Harnesses', href: '/connect/harnesses', icon: 'terminal', group: 'operate' },
  { id: 'connect-ext', label: 'Skills & MCP', href: '/connect/extensions', icon: 'sparkles', group: 'operate' },
  { id: 'connect-grd', label: 'Guardrails & Vault', href: '/connect/guardrails', icon: 'lock', group: 'operate' },

  { id: 'systems', label: 'Systems & Fleet', href: '/systems', icon: 'server', group: 'system' },
  { id: 'sandboxes', label: 'Sandboxes', href: '/systems/sandboxes', icon: 'monitor', group: 'system' },
  { id: 'connect-sys', label: 'Service Integrations', href: '/connect/systems', icon: 'plug', group: 'system' },
  { id: 'connect-id', label: 'Identity & SSO', href: '/connect/identity', icon: 'shield', group: 'system' },
  { id: 'architecture', label: 'System Architecture', href: '/harness', icon: 'layers', group: 'system' },
]

/** The schemaVersion 3 defaults, frozen: used only to tell an untouched v3 doc from a customized one. */
export const LEGACY_V3_NAV_GROUPS: HubNavGroup[] = [
  { id: 'knowledge', label: 'Knowledge', icon: 'book', defaultOpen: false },
  { id: 'infra', label: 'Infra', icon: 'server', defaultOpen: false },
  { id: 'connect', label: 'Connect', icon: 'plug', defaultOpen: false },
  { id: 'admin', label: 'Admin', icon: 'settings', defaultOpen: false },
]

export const LEGACY_V3_NAV_ITEMS: HubNavItem[] = [
  { id: 'home', label: 'Home', href: '/', icon: 'home', group: 'core', pageId: 'home' },
  { id: 'chat', label: 'Chat', href: '/chat', icon: 'chat', group: 'core' },
  { id: 'tasks', label: 'Work', href: '/work', icon: 'tasks', group: 'core' },
  { id: 'agents', label: 'Agents', href: '/agents', icon: 'bot', group: 'core' },
  { id: 'dashboards', label: 'Studio', href: '/studio', icon: 'dashboard', group: 'core', pageId: 'studio-overview' },

  { id: 'notebook', label: 'Notebook', href: '/notebook', icon: 'book', group: 'knowledge' },
  { id: 'library', label: 'Library & Context', href: '/knowledge/library', icon: 'database', group: 'knowledge' },
  { id: 'memories', label: 'Memories', href: '/knowledge/memories', icon: 'sparkles', group: 'knowledge' },
  { id: 'dictionary', label: 'Dictionary', href: '/dictionary', icon: 'booka', group: 'knowledge' },
  { id: 'facts', label: 'Fact Graph', href: '/facts', icon: 'waypoints', group: 'knowledge' },
  { id: 'signals', label: 'Signals', href: '/signals', icon: 'radar', group: 'knowledge' },
  { id: 'loops', label: 'Loop Definitions', href: '/loops', icon: 'workflow', group: 'knowledge' },

  { id: 'systems', label: 'Systems', href: '/systems', icon: 'server', group: 'infra' },
  { id: 'runs', label: 'Runs', href: '/runs', icon: 'activity', group: 'infra' },
  { id: 'architecture', label: 'Harness', href: '/harness', icon: 'layers', group: 'infra' },
  { id: 'connect-sys', label: 'Platform Connectors', href: '/connect/systems', icon: 'plug', group: 'infra' },

  { id: 'connect-ai', label: 'AI & Harnesses', href: '/connect', icon: 'cpu', group: 'connect' },
  { id: 'connect-ext', label: 'Extensions & MCP', href: '/connect/extensions', icon: 'sparkles', group: 'connect' },
  { id: 'connect-grd', label: 'Guardrails', href: '/connect/guardrails', icon: 'lock', group: 'connect' },
  { id: 'connect-apr', label: 'Approvals', href: '/connect/systems?view=approvals', icon: 'bell', group: 'connect' },

  { id: 'connect-id', label: 'Identity & SSO', href: '/connect/identity', icon: 'shield', group: 'admin' },
  { id: 'profile', label: 'Preferences', href: '/profile', icon: 'user', group: 'admin' },
]

/** The schemaVersion 2 defaults, frozen: used only to tell an untouched v2 doc from a customized one. */
export const LEGACY_V2_NAV_GROUPS: HubNavGroup[] = [
  { id: 'knowledge', label: 'Knowledge', icon: 'book', defaultOpen: false },
  { id: 'infra', label: 'Infra', icon: 'server', defaultOpen: false },
  { id: 'connect', label: 'Connect', icon: 'plug', defaultOpen: false },
  { id: 'admin', label: 'Admin', icon: 'settings', defaultOpen: false },
]

export const LEGACY_V2_NAV_ITEMS: HubNavItem[] = [
  { id: 'home', label: 'Home', href: '/', icon: 'home', group: 'core', pageId: 'home' },
  { id: 'chat', label: 'Chat', href: '/chat', icon: 'chat', group: 'core' },
  { id: 'tasks', label: 'Work', href: '/work', icon: 'tasks', group: 'core' },
  { id: 'agents', label: 'Agents', href: '/agents', icon: 'bot', group: 'core' },
  { id: 'dashboards', label: 'Studio', href: '/studio', icon: 'dashboard', group: 'core', pageId: 'studio-overview' },

  { id: 'notebook', label: 'Notebook', href: '/notebook', icon: 'book', group: 'knowledge' },
  { id: 'library', label: 'Library & Context', href: '/knowledge/library', icon: 'database', group: 'knowledge' },
  { id: 'memories', label: 'Memories', href: '/knowledge/memories', icon: 'sparkles', group: 'knowledge' },
  { id: 'dictionary', label: 'Dictionary', href: '/dictionary', icon: 'booka', group: 'knowledge' },
  { id: 'facts', label: 'Fact Graph', href: '/facts', icon: 'waypoints', group: 'knowledge' },
  { id: 'signals', label: 'Signals', href: '/signals', icon: 'radar', group: 'knowledge' },
  { id: 'loops', label: 'Loop Definitions', href: '/loops', icon: 'workflow', group: 'knowledge' },

  { id: 'systems', label: 'Systems', href: '/systems', icon: 'server', group: 'infra' },
  { id: 'runs', label: 'Runs', href: '/runs', icon: 'activity', group: 'infra' },
  { id: 'architecture', label: 'Harness', href: '/harness', icon: 'layers', group: 'infra' },

  { id: 'connect-ai', label: 'AI & Harnesses', href: '/connect', icon: 'cpu', group: 'connect' },
  { id: 'connect-id', label: 'Identity & Auth', href: '/connect/identity', icon: 'shield', group: 'connect' },
  { id: 'connect-sys', label: 'Platform & MCP', href: '/connect/systems', icon: 'plug', group: 'connect' },
  { id: 'connect-ext', label: 'Extensions & Skills', href: '/connect/extensions', icon: 'sparkles', group: 'connect' },
  { id: 'connect-grd', label: 'Approvals & Guardrails', href: '/connect/guardrails', icon: 'lock', group: 'connect' },

  { id: 'profile', label: 'Preferences', href: '/profile', icon: 'user', group: 'admin' },
]

/** The schemaVersion 1 defaults, frozen: used only to tell an untouched stored doc from a customized one. */
export const LEGACY_V1_NAV_GROUPS: HubNavGroup[] = [
  { id: 'infra', label: 'Infra', icon: 'server', defaultOpen: false },
  { id: 'connect', label: 'Connect', icon: 'plug', defaultOpen: false },
  { id: 'build', label: 'Build', icon: 'hammer', defaultOpen: false },
  { id: 'admin', label: 'Admin', icon: 'settings', defaultOpen: false },
]

export const LEGACY_V1_NAV_ITEMS: HubNavItem[] = [
  { id: 'home', label: 'Home', href: '/', icon: 'home', group: 'core', pageId: 'home' },
  { id: 'dashboards', label: 'Dashboards', href: '/studio', icon: 'dashboard', group: 'core', pageId: 'studio-overview' },
  { id: 'chat', label: 'Chat', href: '/chat', icon: 'chat', group: 'core' },
  { id: 'tasks', label: 'Tasks', href: '/work', icon: 'tasks', group: 'core' },
  { id: 'agents', label: 'Agents', href: '/agents', icon: 'bot', group: 'core' },
  { id: 'knowledge', label: 'Knowledge', href: '/notebook', icon: 'book', group: 'core' },

  { id: 'systems', label: 'Systems', href: '/systems', icon: 'server', group: 'infra' },
  { id: 'runs', label: 'Runs', href: '/runs', icon: 'activity', group: 'infra' },
  { id: 'loops', label: 'Loops & Graphs', href: '/loops', icon: 'workflow', group: 'infra' },

  { id: 'connect-ai', label: 'AI & Harnesses', href: '/connect', icon: 'cpu', group: 'connect' },
  { id: 'connect-id', label: 'Identity & Auth', href: '/connect/identity', icon: 'shield', group: 'connect' },
  { id: 'connect-sys', label: 'Platform & MCP', href: '/connect/systems', icon: 'plug', group: 'connect' },
  { id: 'connect-ext', label: 'Extensions & Skills', href: '/connect/extensions', icon: 'sparkles', group: 'connect' },
  { id: 'connect-grd', label: 'Approvals & Guardrails', href: '/connect/guardrails', icon: 'lock', group: 'connect' },

  { id: 'signals', label: 'Signals', href: '/signals', icon: 'radar', group: 'build' },
  { id: 'facts', label: 'Fact Graph', href: '/facts', icon: 'waypoints', group: 'build' },
  { id: 'dictionary', label: 'Visual Dictionary', href: '/dictionary', icon: 'booka', group: 'build' },
  { id: 'architecture', label: 'Architecture', href: '/harness', icon: 'layers', group: 'build' },

  { id: 'profile', label: 'Preferences', href: '/profile', icon: 'user', group: 'admin' },
]

export const DEFAULT_PAGES: HubPageDoc[] = [
  {
    id: 'home',
    slug: 'home',
    name: 'Home',
    kind: 'home',
    blocks: [
      {
        id: 'home-hdr',
        type: 'PageHeader',
        props: {
          title: 'Home',
          subtitle: 'Central Hub Control Plane · c1 · VPS · Lab',
          badge: 'Command',
          ctaLabel: 'Open Chat',
          ctaHref: '/chat',
        },
      },
      {
        id: 'home-kpis',
        type: 'Columns',
        props: { columns: 4, gap: 'md' },
        slots: [
          [{ id: 'hk-1', type: 'KpiStat', props: { label: 'Agents', binding: 'runningAgents', customValue: '', subtitle: '', href: '/agents', style: 'minimal' } }],
          [{ id: 'hk-2', type: 'KpiStat', props: { label: 'Tasks & Runs', binding: 'openTasks', customValue: '', subtitle: '', href: '/work', style: 'minimal' } }],
          [{ id: 'hk-3', type: 'KpiStat', props: { label: 'Vault Notes', binding: 'noteCount', customValue: '', subtitle: '', href: '/notebook', style: 'minimal' } }],
          [{ id: 'hk-4', type: 'KpiStat', props: { label: 'Platform Health', binding: 'systemStatus', customValue: '', subtitle: '', href: '/systems', style: 'minimal' } }],
        ],
      },
      {
        id: 'home-main',
        type: 'Columns',
        props: { columns: 2, gap: 'md' },
        slots: [
          [
            { id: 'hm-ns', type: 'NightShiftGrid', props: { title: 'Night-Shift Grid', subtitle: 'Autonomous loop slots & live status cursor' } },
            { id: 'hm-infra', type: 'InfraPulse', props: { title: 'Infrastructure & Connected Platforms' } },
          ],
          [
            { id: 'hm-tree', type: 'AgentTeamTree', props: { title: 'Agent Team Topology' } },
            { id: 'hm-roster', type: 'AgentRoster', props: { title: 'Agents & Harnesses' } },
          ],
        ],
      },
    ],
  },
  {
    id: 'studio-overview',
    slug: 'command-overview',
    name: 'Command Overview',
    kind: 'dashboard',
    blocks: [
      {
        id: 'so-slicer',
        type: 'SlicerBar',
        props: { label: 'Slice by Platform', filterKey: 'env', optionsCsv: 'All, c1, VPS, Proxmox, Edge' },
      },
      {
        id: 'so-kpis',
        type: 'Columns',
        props: { columns: 4, gap: 'md' },
        slots: [
          [{ id: 'sk-1', type: 'KpiStat', props: { label: 'Agents', binding: 'runningAgents', customValue: '', subtitle: '', href: '/agents', style: 'card' } }],
          [{ id: 'sk-2', type: 'KpiStat', props: { label: 'Loop Playbooks', binding: 'loopCount', customValue: '', subtitle: 'Graph definitions', href: '/loops', style: 'card' } }],
          [{ id: 'sk-3', type: 'KpiStat', props: { label: 'Vault Notes', binding: 'noteCount', customValue: '', subtitle: '', href: '/notebook', style: 'card' } }],
          [{ id: 'sk-4', type: 'KpiStat', props: { label: 'Platform Health', binding: 'systemStatus', customValue: '', subtitle: '', href: '/systems', style: 'card' } }],
        ],
      },
      {
        id: 'so-grid',
        type: 'Columns',
        props: { columns: 2, gap: 'md' },
        slots: [
          [
            { id: 'so-tbl', type: 'DataTable', props: { title: 'Infrastructure Inventory', source: 'infra', showSearch: 'yes' } },
            { id: 'so-stage', type: 'LiveAgentStage', props: { title: 'Agent Watch', agentName: '' } },
          ],
          [
            { id: 'so-chart', type: 'MetricChart', props: { title: 'Recent Runs by Status', chartType: 'bars', seriesCsv: '' } },
            { id: 'so-verify', type: 'VerifiedStamp', props: { title: 'Done Gate & Proof Checks' } },
            { id: 'so-esc', type: 'EscalationMeter', props: { title: 'Model Routing & Escalation' } },
          ],
        ],
      },
    ],
  },
  {
    id: 'studio-whiteboard',
    slug: 'whiteboard',
    name: 'Whiteboard & Notes',
    kind: 'dashboard',
    blocks: [
      {
        id: 'wb-hdr',
        type: 'PageHeader',
        props: {
          title: 'Architecture Whiteboard',
          subtitle: 'Sketch diagrams, flows, and notes directly inside Central Hub',
          badge: 'Native Studio',
          ctaLabel: 'Knowledge Vault',
          ctaHref: '/notebook',
        },
      },
      {
        id: 'wb-draw',
        type: 'DrawingCanvas',
        props: { title: 'Freeform Architecture Canvas', height: 380 },
      },
      {
        id: 'wb-note',
        type: 'MarkdownNote',
        props: {
          title: 'Self-Editable Platform (Zero Lock-In)',
          body: 'Click "Studio" in the top bar on any page to rearrange widgets, nest columns, add widgets, or reshape your entire sidebar navigation — all stored as clean Central Hub JSON.',
          tone: 'info',
        },
      },
    ],
  },
]

export const DEFAULT_WORKSPACE_DOC: HubWorkspaceDoc = {
  schemaVersion: 6,
  theme: 'hill90',
  density: 'comfortable',
  navGroups: DEFAULT_NAV_GROUPS,
  navItems: DEFAULT_NAV_ITEMS,
  pages: DEFAULT_PAGES,
}

export function normalizePathname(path: string): string {
  const base = (path || '/').split(/[?#]/)[0] || '/'
  return base.length > 1 && base.endsWith('/') ? base.slice(0, -1) : base
}

function extractQueryString(path: string): string {
  const withoutHash = (path || '').split('#')[0] || ''
  const qIdx = withoutHash.indexOf('?')
  return qIdx === -1 ? '' : withoutHash.slice(qIdx + 1)
}

/** Finds the most specific (longest matching href, including matching query parameters when present on item.href) visible nav item for a path. */
export function findMostSpecificNavItem(
  navItems: readonly HubNavItem[],
  path: string,
): HubNavItem | undefined {
  const clean = normalizePathname(path)
  const pathQuery = new URLSearchParams(extractQueryString(path))
  let best: HubNavItem | undefined
  let bestScore = -1
  for (const item of navItems) {
    if (item.hidden || item.kind === 'divider') continue
    const href = normalizePathname(item.href)
    const pathMatches = href === '/' ? clean === '/' : clean === href || clean.startsWith(`${href}/`)
    if (!pathMatches) continue
    const itemQueryRaw = extractQueryString(item.href)
    if (itemQueryRaw) {
      const itemParams = new URLSearchParams(itemQueryRaw)
      let allMatch = true
      for (const [k, v] of itemParams.entries()) {
        if (pathQuery.get(k) !== v) {
          allMatch = false
          break
        }
      }
      if (!allMatch) continue
      const score = href.length * 1000 + itemQueryRaw.length + 1
      if (score > bestScore) {
        best = item
        bestScore = score
      }
    } else {
      const score = href.length * 1000
      if (score > bestScore) {
        best = item
        bestScore = score
      }
    }
  }
  return best
}

/** Resolves the editable HubPageDoc id that the topbar Studio launcher should open for the current pathname. */
export function resolveStudioPageIdForPath(
  path: string,
  doc: Pick<HubWorkspaceDoc, 'pages' | 'navItems'>,
  currentStudioPageId?: string,
): string {
  const pages = doc.pages
  const fallbackId = pages[0]?.id ?? 'home'
  if (pages.length === 0) return 'home'

  const findPage = (key: string | undefined | null) => {
    if (!key) return undefined
    return pages.find((p) => p.id === key || p.slug === key)
  }

  const clean = normalizePathname(path)

  if (clean === '/') {
    return pages.find((p) => p.id === 'home' || p.kind === 'home')?.id ?? fallbackId
  }

  if (clean.startsWith('/p/')) {
    let rawSlug = clean.slice(3).split('/')[0] ?? ''
    try {
      rawSlug = decodeURIComponent(rawSlug)
    } catch {
      /* keep raw segment on malformed percent-encoding */
    }
    const bySlugOrId = findPage(rawSlug)
    if (bySlugOrId) return bySlugOrId.id
  }

  if (clean === '/studio' || clean.startsWith('/studio/')) {
    if (currentStudioPageId) {
      const cur = findPage(currentStudioPageId)
      if (cur && cur.kind !== 'home') return cur.id
    }
    return (
      pages.find((p) => p.id === 'studio-overview' || p.kind === 'dashboard')?.id ??
      fallbackId
    )
  }

  const routeBound = pages.find((p) => p.routePath === clean)
  if (routeBound) return routeBound.id

  const matchedNav = findMostSpecificNavItem(doc.navItems, clean)
  if (matchedNav?.pageId) {
    const bound = findPage(matchedNav.pageId)
    if (bound) return bound.id
  }

  const directSegment = clean.startsWith('/') ? clean.slice(1) : clean
  const bySegment = findPage(directSegment)
  if (bySegment) return bySegment.id

  if (currentStudioPageId) {
    const cur = findPage(currentStudioPageId)
    if (cur) return cur.id
  }

  return pages.find((p) => p.id === 'home' || p.kind === 'home')?.id ?? fallbackId
}

/** True for fixed Meta-Platform foundation pages that stay locked outside Studio editing (D-0028). */
export function isFixedMetaPlatformPath(path: string): boolean {
  const clean = normalizePathname(path)
  return (
    clean === '/profile' ||
    clean.startsWith('/profile/') ||
    clean === '/developer' ||
    clean.startsWith('/developer/') ||
    clean === '/connect' ||
    clean.startsWith('/connect/') ||
    clean === '/setup' ||
    clean.startsWith('/setup/') ||
    clean === '/login' ||
    clean.startsWith('/login/') ||
    clean === '/auth' ||
    clean.startsWith('/auth/')
  )
}

/** True for the pathnames that already render a native HubPageDoc (`/`, `/studio`, `/p/[slug]`). */
export function isNativeStudioPath(path: string): boolean {
  const clean = normalizePathname(path)
  return clean === '/' || clean === '/studio' || clean.startsWith('/studio/') || clean.startsWith('/p/')
}

function routeSlug(clean: string): string {
  return clean.replace(/^\/+/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'root'
}

function humanizeRoute(clean: string): string {
  const last = clean.split('/').filter(Boolean).pop() ?? 'Home'
  return last.charAt(0).toUpperCase() + last.slice(1).replace(/[-_]+/g, ' ')
}

/**
 * Pure: the Studio page for a pathname, creating a clean `kind: 'route'` page in the returned doc when a built-in route has none yet.
 * Native pages (`/`, `/studio`, `/p/[slug]`) and already route-bound pages are returned untouched (the same `doc` reference).
 */
export function ensureRoutePageDoc(
  doc: HubWorkspaceDoc,
  pathname: string,
  title?: string,
): { doc: HubWorkspaceDoc; page: HubPageDoc } {
  const clean = normalizePathname(pathname)
  if (isNativeStudioPath(clean)) {
    const id = resolveStudioPageIdForPath(clean, doc)
    const native = doc.pages.find((p) => p.id === id) ?? doc.pages[0]
    if (native) return { doc, page: native }
  }
  const existing = doc.pages.find((p) => p.routePath === clean)
  if (existing) return { doc, page: existing }

  const exactNav = doc.navItems.find((n) => n.kind !== 'divider' && normalizePathname(n.href) === clean)
  const slug = `route-${routeSlug(clean)}`
  const page: HubPageDoc = {
    id: slug,
    slug,
    name: title?.trim() || exactNav?.label || humanizeRoute(clean),
    kind: 'route',
    blocks: [],
    routePath: clean,
    routeSlotMode: 'replace',
  }
  return { doc: { ...doc, pages: [...doc.pages, page] }, page }
}

/** True for a route page with no blocks: it carries no customization, so it never hides the built-in view and is pruned. */
export function isEmptyRoutePage(page: Pick<HubPageDoc, 'kind' | 'blocks'>): boolean {
  return page.kind === 'route' && page.blocks.length === 0
}

/** The route-bound page that customizes a built-in pathname, only once it has blocks (so a fresh `replace` page never blanks the screen). */
export function findRoutePageDoc(doc: Pick<HubWorkspaceDoc, 'pages'>, pathname: string): HubPageDoc | undefined {
  const clean = normalizePathname(pathname)
  if (isNativeStudioPath(clean)) return undefined
  const page = doc.pages.find((p) => p.routePath === clean)
  return page && page.blocks.length > 0 ? page : undefined
}

/** Pure: drops route pages that carry no customization (no blocks), keeping the same reference when none are dropped. */
export function pruneEmptyRoutePages(doc: HubWorkspaceDoc): HubWorkspaceDoc {
  const pages = doc.pages.filter((p) => !isEmptyRoutePage(p))
  return pages.length === doc.pages.length ? doc : { ...doc, pages }
}

/** Pure: resets a route page back to the built-in view (no blocks, `above`). */
export function restoreBuiltInRoute(doc: HubWorkspaceDoc, pageId: string): HubWorkspaceDoc {
  return {
    ...doc,
    pages: doc.pages.map((p) => (p.id === pageId && p.routePath ? { ...p, blocks: [], routeSlotMode: 'above' as const } : p)),
  }
}

/* Recursive block tree helpers */
export function findBlockById(blocks: HubBlock[], id: string): HubBlock | null {
  for (const b of blocks) {
    if (b.id === id) return b
    if (b.slots) {
      for (const col of b.slots) {
        const hit = findBlockById(col, id)
        if (hit) return hit
      }
    }
  }
  return null
}

export function updateBlockById(blocks: HubBlock[], id: string, updater: (b: HubBlock) => HubBlock): HubBlock[] {
  return blocks.map((b) => {
    if (b.id === id) return updater(b)
    if (b.slots) {
      return { ...b, slots: b.slots.map((col) => updateBlockById(col, id, updater)) }
    }
    return b
  })
}

export function deleteBlockById(blocks: HubBlock[], id: string): HubBlock[] {
  return blocks
    .filter((b) => b.id !== id)
    .map((b) => (b.slots ? { ...b, slots: b.slots.map((col) => deleteBlockById(col, id)) } : b))
}

export function moveBlockById(blocks: HubBlock[], id: string, delta: -1 | 1): HubBlock[] {
  const idx = blocks.findIndex((b) => b.id === id)
  if (idx !== -1) {
    const next = idx + delta
    if (next < 0 || next >= blocks.length) return blocks
    const copy = [...blocks]
    const [item] = copy.splice(idx, 1)
    copy.splice(next, 0, item)
    return copy
  }
  return blocks.map((b) => (b.slots ? { ...b, slots: b.slots.map((col) => moveBlockById(col, id, delta)) } : b))
}

export function duplicateBlockById(blocks: HubBlock[], id: string): HubBlock[] {
  const cloneDeep = (b: HubBlock): HubBlock => ({
    ...b,
    id: `blk-${b.type.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`,
    props: { ...b.props },
    slots: b.slots ? b.slots.map((col) => col.map(cloneDeep)) : undefined,
  })
  const idx = blocks.findIndex((b) => b.id === id)
  if (idx !== -1) {
    const copy = [...blocks]
    copy.splice(idx + 1, 0, cloneDeep(blocks[idx]))
    return copy
  }
  return blocks.map((b) => (b.slots ? { ...b, slots: b.slots.map((col) => duplicateBlockById(col, id)) } : b))
}

export function insertBlockInColumn(blocks: HubBlock[], parentId: string, colIndex: number, newBlock: HubBlock): HubBlock[] {
  return blocks.map((b) => {
    if (b.id === parentId) {
      const cols = b.slots ? b.slots.map((c) => [...c]) : [[], []]
      while (cols.length <= colIndex) cols.push([])
      cols[colIndex].push(newBlock)
      return { ...b, slots: cols }
    }
    if (b.slots) {
      return { ...b, slots: b.slots.map((col) => insertBlockInColumn(col, parentId, colIndex, newBlock)) }
    }
    return b
  })
}

interface LocatedBlock {
  block: HubBlock
  parentId: string | null
  colIndex: number | null
  index: number
}

function locateBlockInTree(
  blocks: HubBlock[],
  blockId: string,
  parentId: string | null = null,
  colIndex: number | null = null,
): LocatedBlock | null {
  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i]
    if (b.id === blockId) {
      return { block: b, parentId, colIndex, index: i }
    }
    if (b.slots) {
      for (let ci = 0; ci < b.slots.length; ci += 1) {
        const hit = locateBlockInTree(b.slots[ci], blockId, b.id, ci)
        if (hit) return hit
      }
    }
  }
  return null
}

/**
 * Pure insertion of a new block at top level (`targetParentId === null`) or inside a `Columns` slot.
 * Returns `blocks` unchanged if the target parent does not exist or is not a `Columns` block.
 */
export function insertBlockAtTarget(
  blocks: HubBlock[],
  newBlock: HubBlock,
  targetParentId: string | null,
  targetColIndex: number | null,
  targetIndex: number,
): HubBlock[] {
  if (!Number.isFinite(targetIndex)) return blocks
  if (targetParentId === null) {
    const idx = Math.max(0, Math.min(blocks.length, Math.trunc(targetIndex)))
    const copy = [...blocks]
    copy.splice(idx, 0, newBlock)
    return copy
  }
  if (targetColIndex === null || !Number.isInteger(targetColIndex) || targetColIndex < 0 || targetColIndex > 11) {
    return blocks
  }
  const parentBlk = findBlockById(blocks, targetParentId)
  if (!parentBlk || parentBlk.type !== 'Columns') return blocks

  return updateBlockById(blocks, targetParentId, (b) => {
    const minCols = Math.max(2, Number(b.props.columns) || 2, targetColIndex + 1)
    const cols = b.slots ? b.slots.map((c) => [...c]) : []
    while (cols.length < minCols) cols.push([])
    const targetCol = [...cols[targetColIndex]]
    const idx = Math.max(0, Math.min(targetCol.length, Math.trunc(targetIndex)))
    targetCol.splice(idx, 0, newBlock)
    cols[targetColIndex] = targetCol
    return { ...b, slots: cols }
  })
}

/**
 * Pure tree move of an existing block to top level (`targetParentId === null`) or into a `Columns` slot.
 * - Refuses moving a block into itself or any of its own descendants (returns `blocks` unchanged).
 * - Handles same-list index shift when `sourceIndex < targetIndex` so pre-removal drop-slot indices land accurately.
 * - Returns `blocks` unchanged when the resolved move is a no-op.
 */
export function moveBlockToTarget(
  blocks: HubBlock[],
  blockId: string,
  targetParentId: string | null,
  targetColIndex: number | null,
  targetIndex: number,
): HubBlock[] {
  if (!Number.isFinite(targetIndex)) return blocks
  const found = locateBlockInTree(blocks, blockId)
  if (!found) return blocks

  if (targetParentId !== null) {
    if (findBlockById([found.block], targetParentId) !== null) {
      return blocks
    }
    if (targetColIndex === null || !Number.isInteger(targetColIndex) || targetColIndex < 0 || targetColIndex > 11) {
      return blocks
    }
    const parentBlk = findBlockById(blocks, targetParentId)
    if (!parentBlk || parentBlk.type !== 'Columns') return blocks
  }

  const sameList =
    found.parentId === targetParentId &&
    (targetParentId === null ? true : found.colIndex === targetColIndex)

  const withoutBlock = deleteBlockById(blocks, blockId)
  let targetLen = withoutBlock.length
  if (targetParentId !== null) {
    const parentAfter = findBlockById(withoutBlock, targetParentId)
    if (!parentAfter || parentAfter.type !== 'Columns') return blocks
    targetLen = parentAfter.slots?.[targetColIndex!]?.length ?? 0
  }

  const shiftedIndex = sameList && found.index < targetIndex ? targetIndex - 1 : targetIndex
  const clampedIndex = Math.max(0, Math.min(targetLen, Math.trunc(shiftedIndex)))

  if (sameList && clampedIndex === found.index) {
    return blocks
  }

  return insertBlockAtTarget(withoutBlock, found.block, targetParentId, targetColIndex, clampedIndex)
}

/**
 * Pure reorder or cross-group move of a sidebar navigation item.
 * Handles same-group index shift and returns `items` unchanged on a no-op or missing `itemId`.
 */
export function moveNavItem(
  items: HubNavItem[],
  itemId: string,
  targetGroup: string,
  targetIndex: number,
): HubNavItem[] {
  if (!targetGroup || !Number.isFinite(targetIndex)) return items
  const item = items.find((i) => i.id === itemId)
  if (!item) return items

  const sameGroup = item.group === targetGroup
  const sourceGroupItems = items.filter((i) => i.group === item.group)
  const sourceGroupIndex = sourceGroupItems.findIndex((i) => i.id === itemId)

  const without = items.filter((i) => i.id !== itemId)
  const targetGroupWithout = without.filter((i) => i.group === targetGroup)

  const rawIndex = sameGroup && sourceGroupIndex < targetIndex ? targetIndex - 1 : targetIndex
  const clampedIndex = Math.max(0, Math.min(targetGroupWithout.length, Math.trunc(rawIndex)))

  if (sameGroup && clampedIndex === sourceGroupIndex) {
    return items
  }

  const movedItem: HubNavItem = sameGroup ? item : { ...item, group: targetGroup }

  if (targetGroupWithout.length === 0) {
    return [...without, movedItem]
  }

  const result = [...without]
  if (clampedIndex < targetGroupWithout.length) {
    const anchorId = targetGroupWithout[clampedIndex].id
    const flatIdx = result.findIndex((i) => i.id === anchorId)
    result.splice(flatIdx, 0, movedItem)
  } else {
    const lastAnchorId = targetGroupWithout[targetGroupWithout.length - 1].id
    const lastFlatIdx = result.findIndex((i) => i.id === lastAnchorId)
    result.splice(lastFlatIdx + 1, 0, movedItem)
  }
  return result
}


function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** schemaVersion 1 default item id -> schemaVersion 2 item id it became (null: dropped, replaced by `notebook`). */
const V1_ITEM_REMAP: Record<string, string> = { knowledge: 'notebook' }
const V2_NEW_ITEM_IDS = ['library', 'memories'] as const
const V3_NEW_ITEM_IDS = ['connect-apr'] as const
/** schemaVersion 3 default item id -> schemaVersion 4 item id (`connect-apr` moves to `/operations/approvals` under `operations`). */
const V3_ITEM_REMAP: Record<string, string> = { 'connect-apr': 'approvals' }
const V4_NEW_ITEM_IDS = ['connect-harnesses', 'sandboxes'] as const

type AnyVersionDoc = Omit<HubWorkspaceDoc, 'schemaVersion'> & { schemaVersion: 1 | 2 | 3 | 4 | 5 | 6 }

function upgradeV1ToV2(raw: Omit<Partial<HubWorkspaceDoc>, 'schemaVersion'> & { pages: HubPageDoc[] }): AnyVersionDoc {
  const groups = Array.isArray(raw.navGroups) ? raw.navGroups : LEGACY_V1_NAV_GROUPS
  const items = Array.isArray(raw.navItems) ? raw.navItems : LEGACY_V1_NAV_ITEMS
  const base = { ...raw, schemaVersion: 2 as const } as AnyVersionDoc

  if (sameJson(groups, LEGACY_V1_NAV_GROUPS) && sameJson(items, LEGACY_V1_NAV_ITEMS)) {
    return { ...base, navGroups: LEGACY_V2_NAV_GROUPS, navItems: LEGACY_V2_NAV_ITEMS }
  }

  const legacyById = new Map(LEGACY_V1_NAV_ITEMS.map((i) => [i.id, i]))
  const v2ById = new Map(LEGACY_V2_NAV_ITEMS.map((i) => [i.id, i]))
  const kept: HubNavItem[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const legacy = legacyById.get(item.id)
    if (legacy && sameJson(item, legacy)) {
      const next = v2ById.get(V1_ITEM_REMAP[item.id] ?? item.id)
      if (next && !seen.has(next.id)) {
        kept.push(next)
        seen.add(next.id)
      }
      continue
    }
    kept.push(item)
    seen.add(item.id)
  }
  // Only the routes that are new in v2 are appended; a default the user deleted in v1 stays deleted.
  const known = new Set(kept.map((i) => i.id))
  for (const id of V2_NEW_ITEM_IDS) {
    const def = v2ById.get(id)
    if (def && !known.has(id)) kept.push(def)
  }

  const usedGroups = new Set(kept.map((i) => i.group))
  const legacyGroup = new Map(LEGACY_V1_NAV_GROUPS.map((g) => [g.id, g]))
  const nextGroups = groups.filter((g) => {
    const legacy = legacyGroup.get(g.id)
    return !(legacy && g.id === 'build' && sameJson(g, legacy) && !usedGroups.has(g.id))
  })
  const knowledgeGroup = LEGACY_V2_NAV_GROUPS.find((g) => g.id === 'knowledge')!
  const navGroups = nextGroups.some((g) => g.id === 'knowledge') ? nextGroups : [knowledgeGroup, ...nextGroups]
  return { ...base, navGroups, navItems: kept }
}

function upgradeV2ToV3(raw: Omit<Partial<HubWorkspaceDoc>, 'schemaVersion'> & { pages: HubPageDoc[] }): AnyVersionDoc {
  const groups = Array.isArray(raw.navGroups) ? raw.navGroups : LEGACY_V2_NAV_GROUPS
  const items = Array.isArray(raw.navItems) ? raw.navItems : LEGACY_V2_NAV_ITEMS
  const base = { ...raw, schemaVersion: 3 as const } as AnyVersionDoc

  if (sameJson(groups, LEGACY_V2_NAV_GROUPS) && sameJson(items, LEGACY_V2_NAV_ITEMS)) {
    return { ...base, navGroups: LEGACY_V3_NAV_GROUPS, navItems: LEGACY_V3_NAV_ITEMS }
  }

  const legacyById = new Map(LEGACY_V2_NAV_ITEMS.map((i) => [i.id, i]))
  const v3ById = new Map(LEGACY_V3_NAV_ITEMS.map((i) => [i.id, i]))
  const kept: HubNavItem[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const legacy = legacyById.get(item.id)
    if (legacy && sameJson(item, legacy)) {
      const next = v3ById.get(item.id)
      if (next && !seen.has(next.id)) {
        kept.push(next)
        seen.add(next.id)
      }
      continue
    }
    kept.push(item)
    seen.add(item.id)
  }

  const known = new Set(kept.map((i) => i.id))
  for (const id of V3_NEW_ITEM_IDS) {
    const def = v3ById.get(id)
    if (def && !known.has(id)) kept.push(def)
  }

  const usedGroups = new Set(kept.map((i) => i.group))
  const navGroups = [...groups]
  for (const defGroup of LEGACY_V3_NAV_GROUPS) {
    if (usedGroups.has(defGroup.id) && !navGroups.some((g) => g.id === defGroup.id)) {
      navGroups.push(defGroup)
    }
  }
  return { ...base, navGroups, navItems: kept }
}

function upgradeV3ToV4(raw: Omit<Partial<HubWorkspaceDoc>, 'schemaVersion'> & { pages: HubPageDoc[] }): AnyVersionDoc {
  const groups = Array.isArray(raw.navGroups) ? raw.navGroups : LEGACY_V3_NAV_GROUPS
  const items = Array.isArray(raw.navItems) ? raw.navItems : LEGACY_V3_NAV_ITEMS
  const base = { ...raw, schemaVersion: 4 as const } as AnyVersionDoc

  if (sameJson(groups, LEGACY_V3_NAV_GROUPS) && sameJson(items, LEGACY_V3_NAV_ITEMS)) {
    return { ...base, navGroups: LEGACY_V4_NAV_GROUPS, navItems: LEGACY_V4_NAV_ITEMS }
  }

  const legacyById = new Map(LEGACY_V3_NAV_ITEMS.map((i) => [i.id, i]))
  const v4ById = new Map(LEGACY_V4_NAV_ITEMS.map((i) => [i.id, i]))
  const existingIds = new Set(items.map((i) => i.id))
  const kept: HubNavItem[] = []
  const seen = new Set<string>()
  for (const item of items) {
    const legacy = legacyById.get(item.id)
    if (legacy && sameJson(item, legacy)) {
      const next = v4ById.get(V3_ITEM_REMAP[item.id] ?? item.id)
      if (next) {
        const collidesWithOther = next.id !== item.id && (seen.has(next.id) || existingIds.has(next.id))
        const resolved = collidesWithOther ? { ...next, id: item.id } : next
        if (!seen.has(resolved.id)) {
          kept.push(resolved)
          seen.add(resolved.id)
        }
      }
      continue
    }
    kept.push(item)
    seen.add(item.id)
  }

  const known = new Set(kept.map((i) => i.id))
  for (const id of V4_NEW_ITEM_IDS) {
    const def = v4ById.get(id)
    if (def && !known.has(id)) kept.push(def)
  }

  const legacyGroupById = new Map(LEGACY_V3_NAV_GROUPS.map((g) => [g.id, g]))
  const v4GroupById = new Map(LEGACY_V4_NAV_GROUPS.map((g) => [g.id, g]))
  const upgradedGroups = groups.map((g) => {
    const legacyGroup = legacyGroupById.get(g.id)
    const v4Group = v4GroupById.get(g.id)
    return legacyGroup && v4Group && sameJson(g, legacyGroup) ? v4Group : g
  })

  const usedGroups = new Set(kept.map((i) => i.group))
  const navGroups = [...upgradedGroups]
  const opsGroup = LEGACY_V4_NAV_GROUPS.find((g) => g.id === 'operations')!
  if (usedGroups.has('operations') && !navGroups.some((g) => g.id === 'operations')) {
    navGroups.unshift(opsGroup)
  }
  for (const defGroup of LEGACY_V4_NAV_GROUPS) {
    if (usedGroups.has(defGroup.id) && !navGroups.some((g) => g.id === defGroup.id)) {
      navGroups.push(defGroup)
    }
  }
  return { ...base, navGroups, navItems: kept }
}

/** schemaVersion 4 default item id -> schemaVersion 5 item id (`architecture` keeps its id and moves to the `developer` drawer). */
const V5_NEW_ITEM_IDS = ['developer-api'] as const
/** v4 defaults that v5 drops from the drawers: `Preferences` now lives in the top-right avatar menu. */
const V5_DROPPED_ITEM_IDS = new Set(['profile'])

function upgradeV4ToV5(raw: Omit<Partial<HubWorkspaceDoc>, 'schemaVersion'> & { pages: HubPageDoc[] }): AnyVersionDoc {
  const groups = Array.isArray(raw.navGroups) ? raw.navGroups : LEGACY_V4_NAV_GROUPS
  const items = Array.isArray(raw.navItems) ? raw.navItems : LEGACY_V4_NAV_ITEMS
  const base = { ...raw, schemaVersion: 5 as const } as AnyVersionDoc

  if (sameJson(groups, LEGACY_V4_NAV_GROUPS) && sameJson(items, LEGACY_V4_NAV_ITEMS)) {
    return { ...base, navGroups: LEGACY_V5_NAV_GROUPS, navItems: LEGACY_V5_NAV_ITEMS }
  }

  // A customized nav keeps every edited, custom and deleted-by-the-user item exactly as stored; only an item still equal
  // to its v4 default is promoted to its v5 default (`profile` is dropped, `loops` is relabelled, `architecture` moves).
  const legacyById = new Map(LEGACY_V4_NAV_ITEMS.map((i) => [i.id, i]))
  const v5ById = new Map(LEGACY_V5_NAV_ITEMS.map((i) => [i.id, i]))
  const kept: HubNavItem[] = []
  for (const item of items) {
    const legacy = legacyById.get(item.id)
    if (legacy && sameJson(item, legacy)) {
      if (V5_DROPPED_ITEM_IDS.has(item.id)) continue
      kept.push(v5ById.get(item.id) ?? item)
      continue
    }
    kept.push(item)
  }
  const known = new Set(kept.map((i) => i.id))
  for (const id of V5_NEW_ITEM_IDS) {
    const def = v5ById.get(id)
    if (def && !known.has(id)) kept.push(def)
  }

  const legacyGroupById = new Map(LEGACY_V4_NAV_GROUPS.map((g) => [g.id, g]))
  const v5GroupById = new Map(LEGACY_V5_NAV_GROUPS.map((g) => [g.id, g]))
  const navGroups = groups.map((g) => {
    const legacyGroup = legacyGroupById.get(g.id)
    const v5Group = v5GroupById.get(g.id)
    return legacyGroup && v5Group && sameJson(g, legacyGroup) ? v5Group : g
  })
  const usedGroups = new Set(kept.map((i) => i.group))
  if (usedGroups.has('developer') && !navGroups.some((g) => g.id === 'developer')) {
    const dev = LEGACY_V5_NAV_GROUPS.find((g) => g.id === 'developer')!
    const adminAt = navGroups.findIndex((g) => g.id === 'admin')
    if (adminAt >= 0) navGroups.splice(adminAt, 0, dev)
    else navGroups.push(dev)
  }
  return { ...base, navGroups, navItems: kept }
}

/**
 * schemaVersion 5 -> 6 (design spec fnv1a-7e19f85e 1A: four pins, Build, Operate and System drawers). Pure and idempotent:
 * running it on its own output returns an equal doc.
 * - An untouched v5 nav is replaced wholesale by the v6 defaults.
 * - In a customized nav every item still equal to its v5 default becomes its v6 default (same id and pathname, new drawer
 *   and label); edited and custom items are kept exactly as stored and in place, and promoted items fill the slots they held
 *   in v6 order. Deleted defaults stay deleted (v6 adds no new route).
 * - An untouched v5 drawer no item uses any more is dropped; a customized drawer, or one a kept item still uses, stays after
 *   the v6 drawers. Pages, theme and density are never touched.
 */
export function upgradeV5ToV6(raw: Omit<Partial<HubWorkspaceDoc>, 'schemaVersion'> & { pages: HubPageDoc[] }): HubWorkspaceDoc {
  const groups = Array.isArray(raw.navGroups) ? raw.navGroups : LEGACY_V5_NAV_GROUPS
  const items = Array.isArray(raw.navItems) ? raw.navItems : LEGACY_V5_NAV_ITEMS
  const base = { ...raw, schemaVersion: 6 as const } as HubWorkspaceDoc

  if (sameJson(groups, LEGACY_V5_NAV_GROUPS) && sameJson(items, LEGACY_V5_NAV_ITEMS)) {
    return { ...base, navGroups: LEGACY_V6_NAV_GROUPS, navItems: LEGACY_V6_NAV_ITEMS }
  }

  const legacyById = new Map(LEGACY_V5_NAV_ITEMS.map((i) => [i.id, i]))
  const v6Order = new Map(LEGACY_V6_NAV_ITEMS.map((i, n) => [i.id, n]))
  const promotedSlots: number[] = []
  const promoted: HubNavItem[] = []
  const kept: HubNavItem[] = items.map((item, n) => {
    const legacy = legacyById.get(item.id)
    const next = legacy && sameJson(item, legacy) ? LEGACY_V6_NAV_ITEMS[v6Order.get(item.id) ?? -1] : undefined
    if (!next) return item
    promotedSlots.push(n)
    promoted.push(next)
    return next
  })
  promoted.sort((a, b) => (v6Order.get(a.id) ?? 0) - (v6Order.get(b.id) ?? 0))
  promotedSlots.forEach((slot, n) => {
    kept[slot] = promoted[n]
  })

  const usedGroups = new Set(kept.map((i) => i.group))
  const legacyGroupById = new Map(LEGACY_V5_NAV_GROUPS.map((g) => [g.id, g]))
  const retained = groups.filter((g) => {
    const legacy = legacyGroupById.get(g.id)
    return !(legacy && sameJson(g, legacy) && !usedGroups.has(g.id))
  })
  const added = LEGACY_V6_NAV_GROUPS.filter((g) => usedGroups.has(g.id) && !retained.some((r) => r.id === g.id))
  // The v6 drawers lead in their default order; every other drawer keeps its stored order after them (the sort is stable).
  const rank = (id: string) => {
    const n = LEGACY_V6_NAV_GROUPS.findIndex((g) => g.id === id)
    return n === -1 ? LEGACY_V6_NAV_GROUPS.length : n
  }
  const navGroups = [...retained, ...added].sort((a, b) => rank(a.id) - rank(b.id))
  return { ...base, navGroups, navItems: kept }
}

/**
 * A schemaVersion 6 doc saved before the Knowledge drawer existed: each knowledge page still exactly as it shipped under
 * Build moves to Knowledge. Edited items stay where they are. A doc that already has a `knowledge` drawer, or has nothing
 * to move, is returned as is, so a page the user later puts back under Build stays there.
 */
function addKnowledgeDrawer(doc: HubWorkspaceDoc): HubWorkspaceDoc {
  if (!Array.isArray(doc.navGroups) || !Array.isArray(doc.navItems)) return doc
  if (doc.navGroups.some((g) => g.id === 'knowledge')) return doc
  let moved = false
  const navItems = doc.navItems.map((item) => {
    const next = LEGACY_V6_NAV_ITEMS.find((d) => d.id === item.id && d.group === 'knowledge')
    if (!next || !sameJson(item, { ...next, group: 'build' })) return item
    moved = true
    return next
  })
  if (!moved) return doc
  const navGroups = [...doc.navGroups]
  const buildAt = navGroups.findIndex((g) => g.id === 'build')
  navGroups.splice(buildAt < 0 ? navGroups.length : buildAt + 1, 0, LEGACY_V6_NAV_GROUPS.find((g) => g.id === 'knowledge')!)
  return { ...doc, navGroups, navItems }
}

/**
 * Upgrades a stored schemaVersion 1..5 workspace doc to schemaVersion 6 (IA v6: four pins and Build, Operate, System drawers).
 * Each step runs in turn (v1 -> v2 -> ... -> v5 -> v6); see `upgradeV5ToV6` for the last.
 * - Untouched v1..v4 nav is replaced wholesale by the v5 defaults.
 * - A customized nav keeps every user-edited default item, custom item, and custom group in place; only items still
 *   equal to their legacy default are promoted to the v4 drawer placement and unique pathname (`connect-apr` -> `approvals`
 *   at `/operations/approvals`, `runs` & `loops` -> `operations`, `architecture` -> `admin` as `System Architecture`,
 *   `connect-sys` -> `infra` as `Service Integrations`, `systems` -> `Fleet & Hosts`). Deleted defaults stay deleted;
 *   only genuinely new routes introduced at each step are appended.
 * - v4 -> v5 drops an untouched `profile` (`Preferences`) item, moves an untouched `architecture` to the new `developer` drawer
 *   and adds `developer-api`; customized items are never changed. Pages, theme, and density are never touched.
 *   Returns null when the input is not a v1..v6 doc with pages.
 */
/** A stored item still exactly as the current tree last shipped it (`Workflows`, under System) takes the label `Loops`. */
function renameShippedLoops(doc: HubWorkspaceDoc): HubWorkspaceDoc {
  if (!Array.isArray(doc.navItems)) return doc
  const shipped = DEFAULT_NAV_ITEMS.find((d) => d.id === 'loops')!
  let renamed = false
  const navItems = doc.navItems.map((item) => {
    if (!sameJson(item, { ...shipped, label: 'Workflows' })) return item
    renamed = true
    return { ...item, label: shipped.label }
  })
  return renamed ? { ...doc, navItems } : doc
}

/** An untouched v6 nav moves to the current tree; a nav the user changed is returned as stored. */
function refreshUntouchedNav(doc: HubWorkspaceDoc): HubWorkspaceDoc {
  if (!sameJson(doc.navGroups, LEGACY_V6_NAV_GROUPS) || !sameJson(doc.navItems, LEGACY_V6_NAV_ITEMS)) return doc
  return { ...doc, navGroups: DEFAULT_NAV_GROUPS, navItems: DEFAULT_NAV_ITEMS }
}

export function migrateWorkspaceDoc(input: unknown): HubWorkspaceDoc | null {
  if (!input || typeof input !== 'object') return null
  let raw = input as Omit<Partial<HubWorkspaceDoc>, 'schemaVersion'> & { schemaVersion?: number }
  if ('theme' in input && input.theme === 'light') raw = { ...raw, theme: normalizeThemePreset(input.theme) }
  const v = raw.schemaVersion
  if (v !== 1 && v !== 2 && v !== 3 && v !== 4 && v !== 5 && v !== 6) return null
  if (!Array.isArray(raw.pages) || raw.pages.length === 0) return null
  if (v === 6) return renameShippedLoops(refreshUntouchedNav(addKnowledgeDrawer(raw as HubWorkspaceDoc)))

  type WithPages = Omit<Partial<HubWorkspaceDoc>, 'schemaVersion'> & { pages: HubPageDoc[] }
  let doc = raw as WithPages
  if (v <= 1) doc = upgradeV1ToV2(doc) as WithPages
  if (v <= 2) doc = upgradeV2ToV3(doc) as WithPages
  if (v <= 3) doc = upgradeV3ToV4(doc) as WithPages
  if (v <= 4) doc = upgradeV4ToV5(doc) as WithPages
  return renameShippedLoops(refreshUntouchedNav(upgradeV5ToV6(doc)))
}

/* ============================================================================
 * Building Gadgets: Duplicate, Move Between Pages, Blueprints, Tear Down, Reset
 * ============================================================================ */

function cloneBlockDeep(b: HubBlock): HubBlock {
  return {
    ...b,
    id: `blk-${b.type.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}`,
    props: { ...b.props },
    slots: b.slots ? b.slots.map((col) => col.map(cloneBlockDeep)) : undefined,
  }
}

export function duplicateBlockInPage(doc: HubWorkspaceDoc, pageId: string, blockId: string): HubWorkspaceDoc {
  return {
    ...doc,
    pages: doc.pages.map((p) => (p.id === pageId ? { ...p, blocks: duplicateBlockById(p.blocks, blockId) } : p)),
  }
}

export function moveBlockBetweenPages(
  doc: HubWorkspaceDoc,
  fromPageId: string,
  toPageId: string,
  blockId: string,
): HubWorkspaceDoc {
  if (fromPageId === toPageId) return doc
  const source = doc.pages.find((p) => p.id === fromPageId)
  const target = doc.pages.find((p) => p.id === toPageId)
  if (!source || !target) return doc
  const found = findBlockById(source.blocks, blockId)
  if (!found) return doc
  const moved: HubBlock = {
    ...cloneBlockDeep(found),
    props: {
      ...found.props,
      gridX: 0,
      gridY: target.blocks.reduce((acc, b) => Math.max(acc, (Number(b.props.gridY) || 0) + (Number(b.props.gridH) || 3)), 0),
    },
  }
  return {
    ...doc,
    pages: doc.pages.map((p) => {
      if (p.id === fromPageId) return { ...p, blocks: deleteBlockById(p.blocks, blockId) }
      if (p.id === toPageId) return { ...p, blocks: [...p.blocks, moved] }
      return p
    }),
  }
}

export function savePageAsBlueprint(
  doc: HubWorkspaceDoc,
  pageId: string,
  name: string,
  description?: string,
): HubWorkspaceDoc {
  const page = doc.pages.find((p) => p.id === pageId)
  const trimmed = name.trim()
  if (!page || !trimmed) return doc
  const blueprint: HubPageBlueprint = {
    id: `bp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: trimmed,
    ...(description?.trim() ? { description: description.trim() } : {}),
    blocks: page.blocks.map(cloneBlockDeep),
    createdAt: new Date().toISOString(),
  }
  return {
    ...doc,
    blueprints: [...(doc.blueprints ?? []), blueprint],
  }
}

export function applyBlueprintToPage(
  doc: HubWorkspaceDoc,
  pageId: string,
  blueprintId: string,
): HubWorkspaceDoc {
  const bp = (doc.blueprints ?? []).find((b) => b.id === blueprintId)
  if (!bp) return doc
  return {
    ...doc,
    pages: doc.pages.map((p) => (p.id === pageId ? { ...p, blocks: bp.blocks.map(cloneBlockDeep) } : p)),
  }
}

export function deleteBlueprint(doc: HubWorkspaceDoc, blueprintId: string): HubWorkspaceDoc {
  const next = (doc.blueprints ?? []).filter((b) => b.id !== blueprintId)
  return { ...doc, blueprints: next }
}

export function clearPageBlocksDoc(doc: HubWorkspaceDoc, pageId: string): HubWorkspaceDoc {
  return {
    ...doc,
    pages: doc.pages.map((p) => (p.id === pageId ? { ...p, blocks: [] } : p)),
  }
}

export function resetPageBlocksDoc(
  doc: HubWorkspaceDoc,
  pageId: string,
  fallbackBlocks?: HubBlock[],
): HubWorkspaceDoc {
  const page = doc.pages.find((p) => p.id === pageId)
  if (!page) return doc
  if (fallbackBlocks) {
    return {
      ...doc,
      pages: doc.pages.map((p) => (p.id === pageId ? { ...p, blocks: fallbackBlocks.map(cloneBlockDeep) } : p)),
    }
  }
  if (page.routePath) return restoreBuiltInRoute(doc, pageId)
  const def = DEFAULT_PAGES.find((p) => p.id === pageId)
  if (def) {
    return {
      ...doc,
      pages: doc.pages.map((p) => (p.id === pageId ? { ...p, blocks: def.blocks.map(cloneBlockDeep) } : p)),
    }
  }
  return {
    ...doc,
    pages: doc.pages.map((p) =>
      p.id === pageId
        ? {
            ...p,
            blocks: p.blocks.map((b, i) => ({
              ...b,
              props: { ...b.props, gridX: 0, gridY: i * 3, gridW: 12, gridH: 3, colSpan: 12 },
            })),
          }
        : p,
    ),
  }
}

/* ============================================================================
 * One-way Migration: legacy hub.overviewGrid.v1.<agent> -> HubBlock[]
 * ============================================================================ */

const LEGACY_OVERVIEW_WIDGET_MAP: Record<string, { type: HubBlockType; title: string; colSpan: number; gridH: number }> = {
  about: { type: 'AgentAbout', title: 'About', colSpan: 12, gridH: 2 },
  kpis: { type: 'AgentRoleKpis', title: 'KPI Strip', colSpan: 12, gridH: 3 },
  now: { type: 'AgentNow', title: 'Now', colSpan: 8, gridH: 2 },
  tasks: { type: 'AgentTasks', title: 'Tasks', colSpan: 4, gridH: 3 },
  skills: { type: 'AgentSkills', title: 'Skills', colSpan: 4, gridH: 4 },
  config: { type: 'AgentConfig', title: 'Configuration', colSpan: 4, gridH: 4 },
  activity: { type: 'AgentActivity', title: 'Activity', colSpan: 4, gridH: 4 },
  'org-chart': { type: 'AgentOrgChart', title: 'Org chart', colSpan: 4, gridH: 3 },
  reachability: { type: 'AgentReachability', title: 'Target reachability', colSpan: 4, gridH: 3 },
  'context-rot': { type: 'AgentContextRot', title: 'Parallel lanes · context', colSpan: 4, gridH: 3 },
}

export function defaultAgentOverviewBlocks(agentId = ''): HubBlock[] {
  const ordered = [
    { type: 'AgentAbout' as const, title: 'About', x: 0, y: 0, w: 12, h: 2 },
    { type: 'AgentRoleKpis' as const, title: 'KPI Strip', x: 0, y: 2, w: 12, h: 3 },
    { type: 'AgentNow' as const, title: 'Now', x: 0, y: 5, w: 8, h: 2 },
    { type: 'AgentTasks' as const, title: 'Tasks', x: 8, y: 5, w: 4, h: 3 },
    { type: 'AgentSkills' as const, title: 'Skills', x: 0, y: 8, w: 4, h: 4 },
    { type: 'AgentConfig' as const, title: 'Configuration', x: 4, y: 8, w: 4, h: 4 },
    { type: 'AgentActivity' as const, title: 'Activity', x: 8, y: 8, w: 4, h: 4 },
    { type: 'AgentOrgChart' as const, title: 'Org chart', x: 0, y: 12, w: 4, h: 3 },
    { type: 'AgentReachability' as const, title: 'Target reachability', x: 4, y: 12, w: 4, h: 3 },
    { type: 'AgentContextRot' as const, title: 'Parallel lanes · context', x: 8, y: 12, w: 4, h: 3 },
  ]
  return ordered.map((w) => ({
    id: `blk-${w.type.toLowerCase()}-${agentId || 'route'}`,
    type: w.type,
    props: {
      title: w.title,
      agentId,
      gridX: w.x,
      gridY: w.y,
      gridW: w.w,
      gridH: w.h,
      colSpan: w.w,
    },
  }))
}

export function migrateLegacyOverviewGrid(agentId: string, rawJson: string | null | undefined): HubBlock[] | null {
  if (!rawJson) return null
  try {
    const parsed = JSON.parse(rawJson) as {
      activeIds?: unknown
      layout?: Array<{ i?: string; x?: number; y?: number; w?: number; h?: number }>
      views?: Record<string, string>
    }
    if (!parsed || !Array.isArray(parsed.activeIds) || parsed.activeIds.length === 0) return null
    const layoutById = new Map((parsed.layout ?? []).map((item) => [item.i, item]))
    const blocks: HubBlock[] = []
    for (const rawId of parsed.activeIds) {
      if (typeof rawId !== 'string') continue
      const mapped = LEGACY_OVERVIEW_WIDGET_MAP[rawId]
      if (!mapped) continue
      const lay = layoutById.get(rawId)
      const view = parsed.views?.[rawId]
      const w = clampColSpan(lay?.w ?? mapped.colSpan, mapped.colSpan)
      const h = typeof lay?.h === 'number' && Number.isFinite(lay.h) ? Math.max(2, Math.round(lay.h)) : mapped.gridH
      blocks.push({
        id: `blk-migrated-${agentId}-${rawId}`,
        type: mapped.type,
        props: {
          title: mapped.title,
          agentId,
          ...(view ? { view } : {}),
          gridX: typeof lay?.x === 'number' && Number.isFinite(lay.x) ? Math.max(0, Math.round(lay.x)) : 0,
          gridY: typeof lay?.y === 'number' && Number.isFinite(lay.y) ? Math.max(0, Math.round(lay.y)) : blocks.length * 3,
          gridW: w,
          gridH: h,
          colSpan: w,
        },
      })
    }
    return blocks.length > 0 ? blocks : null
  } catch {
    return null
  }
}

/* ============================================================================
 * c1 facts-db (Spec 0080) Wire Encoding: keep payload depth <= 6 (limit is 8)
 * ============================================================================ */

function flattenBlockForC1(b: HubBlock): Record<string, unknown> {
  const props: Record<string, string | number> = { ...b.props }
  if (b.type === 'Columns' && Array.isArray(b.slots)) {
    props.slotsJson = JSON.stringify(b.slots)
  }
  return { id: b.id, type: b.type, props }
}

export function encodeWorkspaceForC1(doc: HubWorkspaceDoc): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    schemaVersion: doc.schemaVersion,
    theme: doc.theme,
    density: doc.density,
    navGroups: doc.navGroups,
    navItems: doc.navItems,
    pages: doc.pages
      .filter((pg) => !isEmptyRoutePage(pg))
      .slice(0, 40)
      .map((pg) => ({
        id: pg.id,
        slug: pg.slug,
        name: pg.name,
        kind: pg.kind,
        cards: pg.blocks.slice(0, 40).map(flattenBlockForC1),
        ...(pg.routePath ? { routePath: pg.routePath, routeSlotMode: pg.routeSlotMode ?? 'above' } : {}),
      })),
  }
  if (doc.integrations && Object.keys(doc.integrations).length > 0) payload.integrations = doc.integrations
  if (Array.isArray(doc.blueprints) && doc.blueprints.length > 0) {
    payload.blueprints = doc.blueprints.slice(0, 40).map((bp) => ({
      id: bp.id,
      name: bp.name,
      ...(bp.description ? { description: bp.description } : {}),
      createdAt: bp.createdAt,
      blocksJson: JSON.stringify(bp.blocks),
    }))
  }
  return payload
}

export function decodeWorkspaceFromC1(raw: unknown): HubWorkspaceDoc | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const p = raw as Omit<Partial<HubWorkspaceDoc>, 'pages' | 'blueprints'> & {
    pages?: Array<{
      id: string
      slug?: string
      name?: string
      kind?: HubPageDoc['kind']
      blocks?: unknown[]
      cards?: unknown[]
      routePath?: string
      routeSlotMode?: HubRouteSlotMode
    }>
    blueprints?: Array<{
      id: string
      name: string
      description?: string
      createdAt?: string
      blocks?: unknown[]
      blocksJson?: string
    }>
  }
  const pages: HubPageDoc[] = Array.isArray(p.pages)
    ? p.pages.map((pg) => {
        const rawCards = Array.isArray(pg.blocks) ? pg.blocks : Array.isArray(pg.cards) ? pg.cards : []
        const blocks = rawCards.map(normalizeBlock).filter((b): b is HubBlock => b !== null)
        return {
          id: pg.id,
          slug: pg.slug || pg.id,
          name: pg.name || pg.id,
          kind: pg.kind || ('dashboard' as const),
          blocks,
          ...(typeof pg.routePath === 'string' && pg.routePath
            ? {
                routePath: pg.routePath,
                routeSlotMode: (pg.routeSlotMode === 'below' || pg.routeSlotMode === 'replace'
                  ? pg.routeSlotMode
                  : 'above') as HubRouteSlotMode,
              }
            : {}),
        }
      })
    : []
  const blueprints: HubPageBlueprint[] | undefined = Array.isArray(p.blueprints)
    ? p.blueprints
        .map((bp) => {
          let blocks: HubBlock[] = []
          if (Array.isArray(bp.blocks)) {
            blocks = bp.blocks.map(normalizeBlock).filter((b): b is HubBlock => b !== null)
          } else if (typeof bp.blocksJson === 'string') {
            try {
              const parsed = JSON.parse(bp.blocksJson)
              if (Array.isArray(parsed)) {
                blocks = parsed.map(normalizeBlock).filter((b): b is HubBlock => b !== null)
              }
            } catch {
              /* ignore malformed blueprint JSON */
            }
          }
          return {
            id: bp.id,
            name: bp.name,
            ...(bp.description ? { description: bp.description } : {}),
            blocks,
            createdAt: bp.createdAt || new Date().toISOString(),
          }
        })
        .filter((bp) => Boolean(bp.id && bp.name))
    : undefined

  const migrated = migrateWorkspaceDoc({ ...p, pages, ...(blueprints ? { blueprints } : {}) })
  if (!migrated) return null
  return { ...DEFAULT_WORKSPACE_DOC, ...migrated, ...(blueprints ? { blueprints } : {}) }
}
