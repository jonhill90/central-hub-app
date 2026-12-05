// The workbench pages' own data and rules (spec 0036): the shapes /api/v1/workbench/* answers, the skills and tools an
// agent may be given, the starter templates, the provider slots and connector roadmap on /connect, and the pure helpers
// both pages use. Nothing here reads or calls anything, so the client components import it; workbench-control.ts holds
// the server's checks, and tests/workbench-ui.test.ts keeps the lists restated here equal to its.

export const AGENT_STATUS_CHOICES = ['idle', 'running', 'paused', 'draft'] as const
export const BOX_RUNTIME_CHOICES = ['k8s-job', 'container', 'none'] as const
export const BOX_TARGET_CHOICES = ['c1', 'talos', 'azure'] as const
export const PROVIDER_KIND_CHOICES = ['anthropic', 'openai', 'openai_compatible', 'ollama'] as const
export type AgentStatus = (typeof AGENT_STATUS_CHOICES)[number]
export type BoxRuntime = (typeof BOX_RUNTIME_CHOICES)[number]
export type BoxTarget = (typeof BOX_TARGET_CHOICES)[number]
export type ProviderKind = (typeof PROVIDER_KIND_CHOICES)[number]
export type ProviderStatus = 'connected' | 'not_connected' | 'degraded' | 'unknown'

/** loop-engine's id and handle rules, restated for the forms (the server checks them again). */
export const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const HANDLE_RE = /^@[a-z0-9][a-z0-9_-]{0,63}$/
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$/
export const COST_RE = /^\d{1,4}(\.\d{1,6})?$/
export const MAX_DEPTH = 5

export interface WbAgent {
  agent_id: string; display_name: string; handle: string; role: string; status: AgentStatus; owner: string
  soul_md: string; rules: string[]; skills: string[]; tools: string[]
  primary_model: string | null; fallback_model: string | null
  rpm_limit: number; daily_tokens_limit: number; daily_cost_usd_limit: string | null; max_delegation_depth: number
  box_runtime: BoxRuntime; box_target: BoxTarget; box_gui_vnc: boolean
  version: number; created_at: string; updated_at: string
}
export interface WbProvider {
  provider_id: string; display_name: string; kind: ProviderKind; base_url: string
  secret_ref: string | null; key_hint: string | null; enabled: boolean
  status: ProviderStatus; latency_ms: number | null; last_checked_at: string | null; has_secret_ref: boolean
  created_at: string; updated_at: string
}
export interface WbModel { model_id: string; provider_id: string; display_name: string; context_window: number | null; capabilities: string[]; enabled: boolean; updated_at: string }
export interface WbUsageRow { principal: string; calls: number; tokens_in: number; tokens_out: number; tokens_total: number; priced_calls: number; unpriced_calls: number; cost_usd: string | null }
export interface WbUsage {
  day_start: string; as_of: string; calls: number; tokens_in: number; tokens_out: number; tokens_total: number
  priced_calls: number; unpriced_calls: number; cost_usd: string | null; principals: number; by_principal: WbUsageRow[]
}

/** What a workbench page read on the server: `off` with LOOP_ENGINE_API_URL unset (nothing called, no cookie read),
 *  `signed_out` with no valid session, else `on`, each list null with its reason when its read failed. */
export interface WorkbenchView {
  state: 'off' | 'signed_out' | 'on'
  canWrite: boolean
  agents: WbAgent[] | null
  providers: WbProvider[] | null
  models: WbModel[] | null
  usage: WbUsage | null
  notes: Partial<Record<'agents' | 'providers' | 'models' | 'usage', string>>
}

// --- skills and tools -----------------------------------------------------------------------------------------------------

export const SKILL_CATEGORIES = [
  { id: 'code', label: 'Code' }, { id: 'research', label: 'Research' }, { id: 'security', label: 'Security' },
  { id: 'ops', label: 'Ops' }, { id: 'docs', label: 'Docs' },
] as const
export type SkillCategory = (typeof SKILL_CATEGORIES)[number]['id']
export interface SkillEntry { slug: string; category: SkillCategory; summary: string }

/** The skills an agent may be given: a curated list kept here, not read from anywhere. */
export const SKILLS: SkillEntry[] = [
  { slug: 'git-worktree', category: 'code', summary: 'An isolated branch and worktree per run' },
  { slug: 'pr-review', category: 'code', summary: 'Review a diff with inline notes' },
  { slug: 'test-runner', category: 'code', summary: 'Run a test suite and triage failures' },
  { slug: 'lint-fix', category: 'code', summary: 'Fix lint and format findings' },
  { slug: 'refactor', category: 'code', summary: 'Safe changes across many files' },
  { slug: 'dep-upgrade', category: 'code', summary: 'Bump pinned versions, read changelogs' },
  { slug: 'dockerfile', category: 'code', summary: 'Write and slim container images' },
  { slug: 'k8s-manifest', category: 'code', summary: 'Manifests and kustomize overlays' },
  { slug: 'opentofu-plan', category: 'code', summary: 'Plan infrastructure changes, explain the diff' },
  { slug: 'sql-migrate', category: 'code', summary: 'Additive, reversible schema migrations' },
  { slug: 'api-design', category: 'code', summary: 'OpenAPI-first endpoint design' },
  { slug: 'web-search', category: 'research', summary: 'Search with ranked sources' },
  { slug: 'paper-digest', category: 'research', summary: 'Summarise papers and RFCs' },
  { slug: 'summarize', category: 'research', summary: 'Condense long documents' },
  { slug: 'cite-sources', category: 'research', summary: 'Attach checkable citations' },
  { slug: 'compare-options', category: 'research', summary: 'A decision matrix with trade-offs' },
  { slug: 'fact-check', category: 'research', summary: 'Cross-check claims against the fact graph' },
  { slug: 'notebook-search', category: 'research', summary: 'Find working notes in the agent notebook' },
  { slug: 'secret-scan', category: 'security', summary: 'Find leaked credentials' },
  { slug: 'sbom-gen', category: 'security', summary: 'A software bill of materials per image' },
  { slug: 'cve-lookup', category: 'security', summary: 'Match pinned versions to advisories' },
  { slug: 'threat-model', category: 'security', summary: 'A STRIDE pass over a design' },
  { slug: 'policy-lint', category: 'security', summary: 'Check policy gate rules' },
  { slug: 'iam-review', category: 'security', summary: 'Least-privilege role review' },
  { slug: 'tls-check', category: 'security', summary: 'Certificate expiry and cipher audit' },
  { slug: 'grafana-query', category: 'ops', summary: 'Read dashboards and panels' },
  { slug: 'loki-logs', category: 'ops', summary: 'Search and triage logs' },
  { slug: 'prom-alerts', category: 'ops', summary: 'Explain firing alerts' },
  { slug: 'backup-verify', category: 'ops', summary: 'Restore-test backups' },
  { slug: 'incident-notes', category: 'ops', summary: 'A timeline and a postmortem draft' },
  { slug: 'runbook-exec', category: 'ops', summary: 'Step through a runbook' },
  { slug: 'doc-standards', category: 'docs', summary: 'Front matter and sections for every doc' },
  { slug: 'spec-writer', category: 'docs', summary: 'Turn a brief into a spec with tests' },
  { slug: 'adr-writer', category: 'docs', summary: 'Decision records with an exit path' },
  { slug: 'changelog', category: 'docs', summary: 'Changelog entries' },
  { slug: 'release-notes', category: 'docs', summary: 'Readable release notes' },
  { slug: 'mermaid-diagram', category: 'docs', summary: 'Diagrams as code' },
]

export type ToolGroup = 'hub-mcp' | 'worker'
export interface ToolEntry { id: string; group: ToolGroup; summary: string; writes: boolean }

/** hub-mcp's fourteen tools (spec 0017 and on) and the worker's own tools. The four loop control tools change state
 *  and are behind hub-mcp's own setting. */
export const TOOLS: ToolEntry[] = [
  { id: 'hub_orient', group: 'hub-mcp', summary: 'Where things are: repos, docs, notebook', writes: false },
  { id: 'notebook_search', group: 'hub-mcp', summary: 'Search the agent notebook', writes: false },
  { id: 'notebook_read', group: 'hub-mcp', summary: 'Read one notebook note', writes: false },
  { id: 'c1_read', group: 'hub-mcp', summary: 'Read the C1 cluster\'s state', writes: false },
  { id: 'github_read', group: 'hub-mcp', summary: 'Read repositories, issues and pull requests', writes: false },
  { id: 'graph_query', group: 'hub-mcp', summary: 'Query the fact graph', writes: false },
  { id: 'graph_stats', group: 'hub-mcp', summary: 'The fact graph\'s counts', writes: false },
  { id: 'loop_runs', group: 'hub-mcp', summary: 'List loop runs', writes: false },
  { id: 'loop_run_detail', group: 'hub-mcp', summary: 'One run\'s steps and events', writes: false },
  { id: 'loop_graphs', group: 'hub-mcp', summary: 'The loop graphs loop-engine lists', writes: false },
  { id: 'loop_start', group: 'hub-mcp', summary: 'Start a run (opt-in)', writes: true },
  { id: 'loop_steer', group: 'hub-mcp', summary: 'Steer a running loop (opt-in)', writes: true },
  { id: 'loop_approve', group: 'hub-mcp', summary: 'Answer a paused ask (opt-in)', writes: true },
  { id: 'loop_resume', group: 'hub-mcp', summary: 'Resume a run (opt-in)', writes: true },
  { id: 'git_worktree', group: 'worker', summary: 'A worktree of its own per run', writes: true },
  { id: 'test_runner', group: 'worker', summary: 'Run the tests in the worktree', writes: false },
  { id: 'safe_fetch', group: 'worker', summary: 'The SSRF-pinned fetcher (spec 0033)', writes: false },
  { id: 'rag_search', group: 'worker', summary: 'Hybrid retrieval with citations (spec 0033)', writes: false },
]
export const HUB_MCP_TOOL_COUNT = TOOLS.filter((t) => t.group === 'hub-mcp').length

/** The skills whose slug, category or summary has every word of the query; with `only`, just the chosen ones. */
export function filterSkills(query: string, category: SkillCategory | 'all', chosen: readonly string[] = [], only = false): SkillEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return SKILLS.filter((s) => (category === 'all' || s.category === category) && (!only || chosen.includes(s.slug))
    && words.every((w) => `${s.slug} ${s.category} ${s.summary}`.toLowerCase().includes(w)))
}

/** The list with the item added, or taken out when it is there; order kept. */
export function toggle(list: readonly string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
}

// --- rules ------------------------------------------------------------------------------------------------------------

/** A rule kept locked is stored with this prefix, so the lock is part of the saved text and nothing else is needed. */
export const LOCK_PREFIX = '[locked] '
export const parseRule = (r: string): { text: string; locked: boolean } => (r.startsWith(LOCK_PREFIX) ? { text: r.slice(LOCK_PREFIX.length), locked: true } : { text: r, locked: false })
export const formatRule = (text: string, locked: boolean) => (locked ? LOCK_PREFIX : '') + text

// --- agents -----------------------------------------------------------------------------------------------------------

/** Two capital letters for a badge: the first letters of the first two words, or the first two of one word. */
export function monogram(name: string): string {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean)
  const m = words.length >= 2 ? words[0][0] + words[1][0] : (words[0] ?? '?').slice(0, 2)
  return m.toUpperCase()
}

/** The form's copy of an agent: numbers as typed text, the cost limit '' when unset. */
export interface AgentDraft {
  display_name: string; handle: string; role: string; status: AgentStatus; owner: string; soul_md: string
  rules: string[]; skills: string[]; tools: string[]; primary_model: string; fallback_model: string
  rpm_limit: string; daily_tokens_limit: string; daily_cost_usd_limit: string; max_delegation_depth: string
  box_runtime: BoxRuntime; box_target: BoxTarget; box_gui_vnc: boolean
}

/** A stored cost limit as the form shows it: trailing zeros dropped, '' when unset (never "0"). */
export function costText(v: string | null): string {
  if (v === null) return ''
  return v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v
}

export function toDraft(a: WbAgent): AgentDraft {
  return {
    display_name: a.display_name, handle: a.handle, role: a.role, status: a.status, owner: a.owner, soul_md: a.soul_md,
    rules: [...a.rules], skills: [...a.skills], tools: [...a.tools],
    primary_model: a.primary_model ?? '', fallback_model: a.fallback_model ?? '',
    rpm_limit: String(a.rpm_limit), daily_tokens_limit: String(a.daily_tokens_limit), daily_cost_usd_limit: costText(a.daily_cost_usd_limit),
    max_delegation_depth: String(a.max_delegation_depth), box_runtime: a.box_runtime, box_target: a.box_target, box_gui_vnc: a.box_gui_vnc,
  }
}

const WHOLE = /^\d{1,10}$/

/** The PUT body for a draft and the version it was read at, or the first problem, named. An empty cost limit is null
 *  (unset), never 0; a model left empty is null. */
export function draftBody(d: AgentDraft, version: number): { body: Record<string, unknown> } | { error: string } {
  if (!d.display_name.trim()) return { error: 'Display name is required' }
  if (!HANDLE_RE.test(d.handle)) return { error: 'Handle is @ then lower-case letters, digits, _ or -' }
  if (!d.owner.trim()) return { error: 'Owner is required' }
  const n: Record<string, number> = {}
  for (const k of ['rpm_limit', 'daily_tokens_limit', 'max_delegation_depth'] as const) {
    const v = d[k].trim()
    if (!WHOLE.test(v) || Number(v) > 2 ** 31 - 1) return { error: `${LABELS[k]} is a whole number` }
    n[k] = Number(v)
  }
  if (n.max_delegation_depth > MAX_DEPTH) return { error: `Max delegation depth is 0 to ${MAX_DEPTH}` }
  const cost = d.daily_cost_usd_limit.trim()
  if (cost && !COST_RE.test(cost)) return { error: 'Daily USD cap is empty (unset) or an amount up to 9999.999999' }
  for (const k of ['primary_model', 'fallback_model'] as const) if (d[k].trim() && !MODEL_ID_RE.test(d[k].trim())) return { error: `${LABELS[k]} is not a model id` }
  return {
    body: {
      display_name: d.display_name, handle: d.handle, role: d.role, status: d.status, owner: d.owner, soul_md: d.soul_md,
      rules: d.rules, skills: d.skills, tools: d.tools,
      primary_model: d.primary_model.trim() || null, fallback_model: d.fallback_model.trim() || null,
      rpm_limit: n.rpm_limit, daily_tokens_limit: n.daily_tokens_limit, daily_cost_usd_limit: cost || null, max_delegation_depth: n.max_delegation_depth,
      box_runtime: d.box_runtime, box_target: d.box_target, box_gui_vnc: d.box_gui_vnc, version,
    },
  }
}
const LABELS: Record<string, string> = { rpm_limit: 'Requests / min', daily_tokens_limit: 'Daily tokens', max_delegation_depth: 'Max delegation depth', primary_model: 'Primary model', fallback_model: 'Fallback model' }

export interface AgentTemplate { id: 'builder' | 'reviewer' | 'researcher' | 'blank'; label: string; summary: string; fields: Record<string, unknown> }

/** The New Agent drawer's starters: each sets what it names, and loop-engine's defaults fill the rest. */
export const TEMPLATES: AgentTemplate[] = [
  { id: 'builder', label: 'Builder', summary: 'Writes code in a worktree, opens a PR', fields: {
    role: 'Builds a spec in a worktree and opens a pull request', status: 'draft',
    soul_md: 'Ship small, tested changes. Read the spec first, then the code it touches.',
    rules: ['[locked] Never push to main; branch and pull request', 'Every change names the test that proves it'],
    skills: ['git-worktree', 'test-runner', 'lint-fix', 'spec-writer'], tools: ['hub_orient', 'github_read', 'git_worktree', 'test_runner'],
  } },
  { id: 'reviewer', label: 'Reviewer', summary: 'Reads diffs, never writes', fields: {
    role: 'Reviews pull requests against their spec', status: 'draft',
    soul_md: 'Skeptical and specific. A finding names its line and its failure.',
    rules: ['[locked] Read-only: never commits, pushes or merges'],
    skills: ['pr-review', 'secret-scan', 'threat-model'], tools: ['hub_orient', 'github_read', 'graph_query'],
  } },
  { id: 'researcher', label: 'Researcher', summary: 'Finds sources, cites them', fields: {
    role: 'Answers questions with cited sources', status: 'draft',
    soul_md: 'Cite everything. Say what is unknown.',
    rules: ['[locked] Fetch only through safe_fetch'],
    skills: ['web-search', 'cite-sources', 'summarize', 'fact-check'], tools: ['notebook_search', 'notebook_read', 'safe_fetch', 'rag_search'],
  } },
  { id: 'blank', label: 'Blank', summary: 'loop-engine\'s defaults only', fields: { status: 'draft' } },
]

/** A new agent's POST body, or the first problem: the template's fields with the id, name and handle typed. */
export function newAgentBody(t: AgentTemplate, agentId: string, name: string, handle: string): { body: Record<string, unknown> } | { error: string } {
  if (!AGENT_ID_RE.test(agentId)) return { error: 'Agent id is 1 to 64 lower-case letters, digits, _ or -, starting with a letter or digit' }
  if (!name.trim() || [...name].length > 128) return { error: 'Display name is 1 to 128 characters' }
  const h = handle.trim() || `@${agentId}`
  if (!HANDLE_RE.test(h)) return { error: 'Handle is @ then lower-case letters, digits, _ or -' }
  return { body: { ...t.fields, agent_id: agentId, display_name: name.trim(), handle: h } }
}

/** The studio's five tabs (?tab= on /agents). */
export const AGENT_TABS = [
  { id: 'identity', label: 'Identity & Soul' }, { id: 'skills', label: 'Skills' }, { id: 'tools', label: 'Tools & MCP' },
  { id: 'policy', label: 'Model & Policy' }, { id: 'box', label: 'Box / Sandbox' },
] as const
export type AgentTab = (typeof AGENT_TABS)[number]['id']
export const agentTab = (v: unknown): AgentTab => (AGENT_TABS.some((t) => t.id === v) ? v as AgentTab : 'identity')

// --- connect ----------------------------------------------------------------------------------------------------------

export const CONNECT_TABS = [
  { id: 'models', label: 'Available Models' }, { id: 'connectors', label: 'MCP & Connectors' },
  { id: 'skills', label: 'Skills & Tools' }, { id: 'policies', label: 'Policies & Spend' },
] as const
export type ConnectTab = (typeof CONNECT_TABS)[number]['id']
export const connectTab = (v: unknown): ConnectTab => (CONNECT_TABS.some((t) => t.id === v) ? v as ConnectTab : 'models')

export interface ProviderSlot { provider_id: string; display_name: string; kind: ProviderKind; base_url: string; secret_ref: string; hint: string }

/** The providers offered before they are saved; one saved under the same id takes its slot. */
export const PROVIDER_SLOTS: ProviderSlot[] = [
  { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'openbao:c1/providers/anthropic', hint: 'Direct API' },
  { provider_id: 'openai', display_name: 'OpenAI', kind: 'openai', base_url: 'https://api.openai.com', secret_ref: 'openbao:c1/providers/openai', hint: 'Direct API' },
  { provider_id: 'omniroute', display_name: 'OmniRoute Gateway', kind: 'openai_compatible', base_url: 'https://omniroute.example.com', secret_ref: 'openbao:c1/providers/omniroute', hint: 'OpenAI-compatible gateway' },
  { provider_id: 'ollama', display_name: 'Local Ollama', kind: 'ollama', base_url: 'http://localhost:11434', secret_ref: '', hint: 'Self-hosted, no key' },
  { provider_id: 'openrouter', display_name: 'OpenRouter', kind: 'openai_compatible', base_url: 'https://openrouter.ai/api', secret_ref: 'openbao:c1/providers/openrouter', hint: 'Aggregator' },
]
export const unsavedSlots = (saved: readonly { provider_id: string }[]) => PROVIDER_SLOTS.filter((s) => !saved.some((p) => p.provider_id === s.provider_id))

export const KIND_LABELS: Record<ProviderKind, string> = { anthropic: 'Anthropic API', openai: 'OpenAI API', openai_compatible: 'OpenAI-compatible', ollama: 'Ollama' }
export const STATUS_LABELS: Record<ProviderStatus, string> = { connected: 'connected', not_connected: 'not connected', degraded: 'degraded', unknown: 'unknown' }

export interface Connector { id: string; name: string; summary: string; mode: 'Read-Only' | 'Approval-Gated' }

/** Connectors planned beside hub-mcp: each a seam not yet built, so nothing here is live. */
export const CONNECTORS: Connector[] = [
  { id: 'proxmox', name: 'Proxmox', summary: 'VM and container lifecycle', mode: 'Approval-Gated' },
  { id: 'grafana', name: 'Grafana', summary: 'Dashboards, panels and alerts', mode: 'Read-Only' },
  { id: 'opnsense', name: 'OPNsense', summary: 'Firewall aliases and rules', mode: 'Approval-Gated' },
  { id: 'keycloak', name: 'Keycloak', summary: 'Realms, clients and sessions', mode: 'Read-Only' },
  { id: 'azure-opentofu', name: 'Azure OpenTofu', summary: 'Plan and apply on Azure', mode: 'Approval-Gated' },
  { id: 'obsidian', name: 'Obsidian', summary: 'Vault notes and backlinks', mode: 'Read-Only' },
]

/** A ledger cost as money, or "Not reported" when no call reported one: never $0 for unknown. */
export function money(v: string | null): string {
  if (v === null) return 'Not reported'
  const n = Number(v)
  return Number.isFinite(n) ? `$${n.toFixed(n !== 0 && n < 0.01 ? 4 : 2)}` : 'Not reported'
}

/** A count with thousands separators, the same on the server and in the browser. */
export const num = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/** A context window as 200K or 1M; "—" when unknown. */
export function ctx(n: number | null): string {
  if (n === null) return '—'
  if (n >= 1_000_000 && n % 1_000_000 === 0) return `${n / 1_000_000}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

/** The models whose id, name or provider has every word, of the providers chosen (all when none), enabled only when asked. */
export function filterModels(models: readonly WbModel[], query: string, providers: readonly string[], enabledOnly: boolean): WbModel[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return models.filter((m) => (!providers.length || providers.includes(m.provider_id)) && (!enabledOnly || m.enabled)
    && words.every((w) => `${m.model_id} ${m.display_name} ${m.provider_id} ${m.capabilities.join(' ')}`.toLowerCase().includes(w)))
}

/** Raw API keys never go in a form: the same test the server applies to secret_ref and key_hint, for an early warning. */
export function looksLikeKey(s: string): boolean {
  return /(?:^|[\s:/=])(?:sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s)/i.test(s) || /[0-9a-fA-F]{32,}/.test(s) || /[A-Za-z0-9+_=-]{40,}/.test(s)
}
