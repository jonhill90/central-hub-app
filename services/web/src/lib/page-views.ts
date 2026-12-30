/**
 * Pure server+client URL `?view=` parsers for IA v4 pages.
 * Kept outside `'use client'` modules so Next.js Server Component pages can call
 * them safely without tripping the RSC client-reference boundary.
 */

export type ArchitectureView = 'overview' | 'c4'
export type DeveloperView = 'rest' | 'mcp' | 'webhooks' | 'architecture'
export type AgentTabView = 'overview' | 'model' | 'skills' | 'activity'
export type LoopsView = 'graphs' | 'schedules' | 'governance'
export type SignalsTab = 'feed' | 'graph' | 'sources'

export function parseArchitectureView(raw?: string | null): ArchitectureView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'c4' || k === 'diagram' || k === 'model') return 'c4'
  return 'overview'
}

/** `/harness?view=api` (and its old aliases) moved to `/developer/api`; the page redirects these. */
export function isLegacyApiView(raw?: string | null): boolean {
  const k = (raw ?? '').trim().toLowerCase()
  return k === 'api' || k === 'openapi' || k === 'endpoints' || k === 'contract'
}

/** `/developer/api?view=` (design spec fnv1a-7e19f85e 7A): the REST endpoint table (default), the hub-mcp tool list, the
 *  webhook and trigger contract, or the control-plane architecture summary. */
export function parseDeveloperView(raw?: string | null): DeveloperView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'mcp' || k === 'tools' || k === 'hub-mcp') return 'mcp'
  if (k === 'webhooks' || k === 'webhook' || k === 'hooks' || k === 'triggers') return 'webhooks'
  if (k === 'architecture' || k === 'arch' || k === 'platform' || k === 'control-plane') return 'architecture'
  return 'rest'
}

export function parseLoopsView(raw?: string | null): LoopsView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'schedules' || k === 'schedule' || k === 'triggers' || k === 'cron') return 'schedules'
  if (k === 'governance') return 'governance'
  // `blueprints` is the tab's name; the stored id stays `graphs` so old `?view=graphs` links keep working.
  return 'graphs'
}

/** `/agents/[agent]?tab=`: Overview & Instructions (default), Model & Limits, Skills & Tools, Activity. */
export function parseAgentTabView(raw?: string | null): AgentTabView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'model' || k === 'limits' || k === 'model-limits') return 'model'
  if (k === 'skills' || k === 'tools' || k === 'skills-tools') return 'skills'
  // The old tabs: `stats` (Stat sheet) and `activity` (Activity & runs) are now the Activity tab; `spec` and `raw` are the Overview.
  if (k === 'activity' || k === 'sessions' || k === 'stats') return 'activity'
  return 'overview'
}

export function parseSignalsTab(raw?: string | null): SignalsTab {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'graph' || k === 'dag' || k === 'execution' || k === 'execution-graph') return 'graph'
  if (k === 'sources' || k === 'source' || k === 'feeds' || k === 'catalog') return 'sources'
  return 'feed'
}

export type StudioView = 'grid' | 'presets' | 'speedrun'

/** `/studio?view=`: the widget grid dashboards (default), 1-click presets & live pack widgets (SPEC-0097),
 *  or the Design Speedrun engine (design spec fnv1a-7e19f85e 16Y). */
export function parseStudioView(raw?: string | null): StudioView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'presets' || k === 'packs' || k === 'widgets') return 'presets'
  if (k === 'speedrun' || k === 'design' || k === 'design-speedrun') return 'speedrun'
  return 'grid'
}

/** `/graphs?view=`: Execution DAGs (default), the pipeline speed graph, and the knowledge graphs. */
export type GraphsView = 'dags' | 'speed' | 'knowledge'
export function parseGraphsView(raw?: string | null): GraphsView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'speed' || k === 'pipeline') return 'speed'
  if (k === 'knowledge') return 'knowledge'
  return 'dags'
}
