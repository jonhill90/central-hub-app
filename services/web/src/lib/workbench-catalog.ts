// The workbench pages' own data and rules (spec 0036): the shapes /api/v1/workbench/* answers, the skills and tools an
// agent may be given, the starter templates, the provider slots and connector templates on /connect, and the pure helpers
// both pages use. Nothing here reads or calls anything, so the client components import it; workbench-control.ts holds
// the server's checks, and tests/workbench-ui.test.ts keeps the lists restated here equal to its.
//
// Spec 0042: the skills are jonhill90/skills at one commit, `skills-catalog.json`, a byte-for-byte copy of loop-engine's
// `schemas/skills_catalog.json` (scripts/test_skills_catalog.py and CI compare them), so no other service's file is read.
import catalogData from './skills-catalog.json'
import type { C1Egress } from './c1-egress'

export const AGENT_STATUS_CHOICES = ['idle', 'running', 'paused', 'draft'] as const
export const BOX_RUNTIME_CHOICES = ['k8s-job', 'container', 'none'] as const
export const BOX_TARGET_CHOICES = ['c1', 'talos', 'azure'] as const
export const PROVIDER_KIND_CHOICES = ['anthropic', 'openai', 'openai_compatible', 'ollama', 'acpx_harness'] as const
/** Spec 0044: the harnesses an acpx worker may run; an acpx_harness provider's base_url is acpx://<harness>. */
export const ACPX_HARNESS_CHOICES = ['claude-acpx', 'codex-acpx', 'gemini-acpx', 'antigravity', 'hermes', 'openclaw', 'claude-code', 'codex'] as const
export type AcpxHarness = (typeof ACPX_HARNESS_CHOICES)[number]
export type AgentStatus = (typeof AGENT_STATUS_CHOICES)[number]
export type BoxRuntime = (typeof BOX_RUNTIME_CHOICES)[number]
export type BoxTarget = (typeof BOX_TARGET_CHOICES)[number]
export type ProviderKind = (typeof PROVIDER_KIND_CHOICES)[number]
export type ProviderStatus = 'connected' | 'auth_required' | 'not_connected' | 'degraded' | 'unknown'
/** Whether a provider's key can be found now (spec 0038): ready, no key needed, or why not. Never the key. Spec 0044:
 *  `subscription_harness` is an acpx_harness provider's, which has none. */
export type SecretStatus = 'ready' | 'not_required' | 'not_mounted' | 'missing_ref' | 'disallowed' | 'subscription_harness'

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
  /** Spec 0046: the saved connectors bound to the agent; absent from a loop-engine before it. */
  connector_ids?: string[]
}
export interface WbProvider {
  provider_id: string; display_name: string; kind: ProviderKind; base_url: string
  secret_ref: string | null; key_hint: string | null; enabled: boolean
  status: ProviderStatus; latency_ms: number | null; last_checked_at: string | null; has_secret_ref: boolean
  created_at: string; updated_at: string
  /** Spec 0038; absent from a loop-engine before it. */
  secret_status?: SecretStatus
  /** Spec 0044: an acpx_harness provider's harness, else null; absent from a loop-engine before it. */
  harness?: AcpxHarness | null
  /** Spec 0047: its lane (api, open_weight_fast or subscription) and the last live call's tokens a second. */
  lane?: 'api' | 'open_weight_fast' | 'subscription'; tokens_per_sec?: number | null; measured_at?: string | null
  /** Spec 0075: whether loop-engine on c1 can reach it (c1-egress.ts providerC1Egress); absent from a loop-engine before it. */
  c1_egress?: C1Egress
}
export interface WbModel {
  model_id: string; provider_id: string; display_name: string; context_window: number | null; capabilities: string[]; enabled: boolean; updated_at: string
  /** Spec 0038: US dollars a million tokens, null when unpriced; absent from a loop-engine before it. */
  input_cost_per_mtok?: string | null; output_cost_per_mtok?: string | null
  /** Spec 0047: the last live call's latency and tokens a second, null until one was measured. */
  latency_ms?: number | null; tokens_per_sec?: number | null; measured_at?: string | null
}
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
  /** Spec 0042: read only for /connect (absent elsewhere), null with its reason when the read failed. */
  connectors?: WbConnector[] | null
  marketplace?: WbMarketplace | null
  notes: Partial<Record<'agents' | 'providers' | 'models' | 'usage' | 'connectors' | 'marketplace', string>>
}

// --- skills and tools -----------------------------------------------------------------------------------------------------

export interface CatalogSkill { id: string; kind: 'skill'; slug: string; name: string; category: string; description: string; path: string; sha256: string }
export interface CatalogPlugin { id: string; kind: 'plugin' | 'mcp_bundle'; name: string; category: string; source_repo: string; pinned_ref: string; sha256: string; license: string; description: string }
export interface SkillsCatalog {
  format: string; source_repo: string; pinned_ref: string; pinned_commit: string
  categories: { id: string; label: string; summary: string }[]; skills: CatalogSkill[]; plugins: CatalogPlugin[]
}
/** The pinned catalog (spec 0042). */
export const SKILLS_CATALOG = catalogData as SkillsCatalog
export const SKILLS_PINNED_REF = SKILLS_CATALOG.pinned_ref

export const SKILL_CATEGORIES = SKILLS_CATALOG.categories.map((c) => ({ id: c.id, label: c.label }))
export type SkillCategory = string
export interface SkillEntry { slug: string; category: SkillCategory; summary: string; sha256: string }

/** The skills an agent may be given: every skill of jonhill90/skills at the pinned commit, none made up here. */
export const SKILLS: SkillEntry[] = SKILLS_CATALOG.skills.map((s) => ({ slug: s.slug, category: s.category, summary: s.description, sha256: s.sha256 }))
const SKILL_SLUGS = new Set(SKILLS.map((s) => s.slug))
/** Whether a slug an agent names is a skill of the pinned catalog (else the page warns it is unverified). */
export const isPinnedSkill = (slug: string) => SKILL_SLUGS.has(slug)

export type ToolGroup = 'hub-mcp' | 'worker'
export interface ToolEntry { id: string; group: ToolGroup; summary: string; writes: boolean }

/** hub-mcp's 39 tools, in the order services/mcp/src/hub_mcp/server.py registers them (spec 0043): 25 read-only, and
 *  14 admin-gated control tools (writes: the four loop controls, the six task board changes, facts_assert, spec 0078's
 *  chat_send and approval_decide, and spec 0080's gateway_invoke), each off unless hub-mcp's loop control (for
 *  gateway_invoke, its gateway policy) is set and refused to a caller outside its admin groups. Spec 0078's chat and approval reads are admin only too, as /chat is. Then the worker's own tools. */
export const TOOLS: ToolEntry[] = [
  { id: 'hub_orient', group: 'hub-mcp', summary: 'Start here: a compact summary of the hub', writes: false },
  { id: 'notebook_search', group: 'hub-mcp', summary: 'Search the notebook\'s clean subtrees', writes: false },
  { id: 'notebook_read', group: 'hub-mcp', summary: 'Read one notebook note', writes: false },
  { id: 'c1_read', group: 'hub-mcp', summary: 'Read the C1 cluster\'s state', writes: false },
  { id: 'github_read', group: 'hub-mcp', summary: 'Read a repository\'s pull requests and issues', writes: false },
  { id: 'graph_query', group: 'hub-mcp', summary: 'Query the fact graph', writes: false },
  { id: 'graph_stats', group: 'hub-mcp', summary: 'The fact graph\'s counts', writes: false },
  { id: 'loop_runs', group: 'hub-mcp', summary: 'loop-engine\'s newest runs', writes: false },
  { id: 'loop_run_detail', group: 'hub-mcp', summary: 'One run\'s receipt, steps and events', writes: false },
  { id: 'loop_graphs', group: 'hub-mcp', summary: 'The loop graphs loop_start can run', writes: false },
  { id: 'loop_start', group: 'hub-mcp', summary: 'Start a run, a dry run by default (admin)', writes: true },
  { id: 'loop_steer', group: 'hub-mcp', summary: 'Queue a note for a run\'s next worker (admin)', writes: true },
  { id: 'loop_approve', group: 'hub-mcp', summary: 'Answer a paused ask YES or NO (admin)', writes: true },
  { id: 'loop_resume', group: 'hub-mcp', summary: 'Resume a paused or failed run (admin)', writes: true },
  { id: 'work_list', group: 'hub-mcp', summary: 'The shared task board', writes: false },
  { id: 'work_get', group: 'hub-mcp', summary: 'One task and its handoff timeline', writes: false },
  { id: 'work_create', group: 'hub-mcp', summary: 'Add a task to the board (admin)', writes: true },
  { id: 'work_claim', group: 'hub-mcp', summary: 'Claim a task (admin)', writes: true },
  { id: 'work_update', group: 'hub-mcp', summary: 'Change a task at its version (admin)', writes: true },
  { id: 'work_handoff', group: 'hub-mcp', summary: 'Hand a task to another agent (admin)', writes: true },
  { id: 'work_release', group: 'hub-mcp', summary: 'Let go of a claimed task (admin)', writes: true },
  { id: 'work_comment', group: 'hub-mcp', summary: 'Comment on a task\'s timeline (admin)', writes: true },
  { id: 'ontology_read', group: 'hub-mcp', summary: 'The fact graph\'s ontology 2.0', writes: false },
  { id: 'facts_neighbors', group: 'hub-mcp', summary: 'An entity\'s neighbourhood in the fact graph', writes: false },
  { id: 'facts_path', group: 'hub-mcp', summary: 'The shortest chain of facts between two entities', writes: false },
  { id: 'facts_blast_radius', group: 'hub-mcp', summary: 'What fails if an entity fails', writes: false },
  { id: 'facts_contradictions', group: 'hub-mcp', summary: 'Active facts that disagree', writes: false },
  { id: 'rag_search', group: 'hub-mcp', summary: 'Search loop-engine\'s retrieval chunks, with citations', writes: false },
  { id: 'facts_assert', group: 'hub-mcp', summary: 'Append one runtime fact, checked against the ontology (admin)', writes: true },
  { id: 'chat_list_threads', group: 'hub-mcp', summary: '/chat\'s threads from web, phone and harnesses (admin)', writes: false },
  { id: 'chat_read_thread', group: 'hub-mcp', summary: 'One thread\'s messages and who sent them (admin)', writes: false },
  { id: 'chat_send', group: 'hub-mcp', summary: 'Send a turn to an agent\'s thread (admin)', writes: true },
  { id: 'approval_list', group: 'hub-mcp', summary: 'Connector writes awaiting approval (admin)', writes: false },
  { id: 'approval_decide', group: 'hub-mcp', summary: 'Approve or reject a write you did not request (admin)', writes: true },
  { id: 'gateway_policy_status', group: 'hub-mcp', summary: 'The MCP gateway\'s default-deny policy for external servers', writes: false },
  { id: 'gateway_list_tools', group: 'hub-mcp', summary: 'An allowed external MCP server\'s tools, each with its live schema digest and decision', writes: false },
  { id: 'gateway_invoke', group: 'hub-mcp', summary: 'Call an allowed external tool whose schema still matches its pin (admin)', writes: true },
  { id: 'hub_capability_list', group: 'hub-mcp', summary: 'List grounded capabilities across all 11 primitive families (ASK-25)', writes: false },
  { id: 'hub_capability_query', group: 'hub-mcp', summary: 'Deterministic grounded capability lookup with NOT_TESTED abstention (ASK-25)', writes: false },
  { id: 'git_worktree', group: 'worker', summary: 'A worktree of its own per run', writes: true },
  { id: 'test_runner', group: 'worker', summary: 'Run the tests in the worktree', writes: false },
  { id: 'safe_fetch', group: 'worker', summary: 'The SSRF-pinned fetcher (spec 0033)', writes: false },
]
export const HUB_MCP_TOOL_COUNT = TOOLS.filter((t) => t.group === 'hub-mcp').length
export const HUB_MCP_ADMIN_TOOL_COUNT = TOOLS.filter((t) => t.group === 'hub-mcp' && t.writes).length

/** The skills whose slug, category or summary has every word of the query; with `only`, just the chosen ones. */
export function filterSkills(query: string, category: SkillCategory, chosen: readonly string[] = [], only = false): SkillEntry[] {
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

/** The form's copy of an agent: numbers as typed text, the cost limit '' when unset. */
export interface AgentDraft {
  display_name: string; handle: string; role: string; status: AgentStatus; owner: string; soul_md: string
  rules: string[]; skills: string[]; tools: string[]; primary_model: string; fallback_model: string
  rpm_limit: string; daily_tokens_limit: string; daily_cost_usd_limit: string; max_delegation_depth: string
  box_runtime: BoxRuntime; box_target: BoxTarget; box_gui_vnc: boolean
  /** Spec 0046. */
  connector_ids: string[]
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
    connector_ids: [...(a.connector_ids ?? [])],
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
      box_runtime: d.box_runtime, box_target: d.box_target, box_gui_vnc: d.box_gui_vnc, connector_ids: d.connector_ids, version,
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
    skills: ['tdd', 'failing-test-first', 'spec-driven-development', 'wire-it-when-you-write-it'], tools: ['hub_orient', 'github_read', 'git_worktree', 'test_runner'],
  } },
  { id: 'reviewer', label: 'Reviewer', summary: 'Reads diffs, never writes', fields: {
    role: 'Reviews pull requests against their spec', status: 'draft',
    soul_md: 'Skeptical and specific. A finding names its line and its failure.',
    rules: ['[locked] Read-only: never commits, pushes or merges'],
    skills: ['sanity-check', 'devils-advocate', 'verify-the-instrument'], tools: ['hub_orient', 'github_read', 'graph_query'],
  } },
  { id: 'researcher', label: 'Researcher', summary: 'Finds sources, cites them', fields: {
    role: 'Answers questions with cited sources', status: 'draft',
    soul_md: 'Cite everything. Say what is unknown.',
    rules: ['[locked] Fetch only through safe_fetch'],
    skills: ['research-the-limit', 'derive-independently-then-compare', 'distill', 'determine-signals'], tools: ['notebook_search', 'notebook_read', 'safe_fetch', 'rag_search'],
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

/** Spec 0049 + IA v4: the `/connect/*` sections, each its own route with `<h1>` matching the v4 sidebar 1:1.
 *  The ids keep spec 0036's `?tab=` values (`models`, `connectors`, `marketplace`, `policies`, `identity`, plus `harnesses`) so legacy links redirect cleanly. */
export const CONNECT_TABS = [
  { id: 'models', label: 'Models & Providers', href: '/connect' },
  { id: 'harnesses', label: 'Agent Harnesses', href: '/connect/harnesses' },
  { id: 'identity', label: 'Identity & SSO', href: '/connect/identity' },
  { id: 'connectors', label: 'Service Integrations', href: '/connect/systems' },
  { id: 'marketplace', label: 'Skills & MCP', href: '/connect/extensions' },
  { id: 'policies', label: 'Guardrails & Vault', href: '/connect/guardrails' },
] as const
export type ConnectTab = (typeof CONNECT_TABS)[number]['id']
const TAB_ALIASES: Record<string, ConnectTab> = {
  skills: 'marketplace',
  ai: 'models',
  systems: 'connectors',
  extensions: 'marketplace',
  guardrails: 'policies',
  harness: 'harnesses',
  acpx: 'harnesses',
}
/** ?tab= on /connect: a section's id, or a word for it (spec 0036's `skills` is the marketplace); anything else, models. */
export const connectTab = (v: unknown): ConnectTab => (typeof v === 'string' && v in TAB_ALIASES ? TAB_ALIASES[v] : CONNECT_TABS.some((t) => t.id === v) ? v as ConnectTab : 'models')
/** A section's route. */
export const connectHref = (t: ConnectTab): string => CONNECT_TABS.find((x) => x.id === t)!.href

export interface ProviderSlot { provider_id: string; display_name: string; kind: ProviderKind; base_url: string; secret_ref: string; hint: string }

/** The direct-API providers offered before they are saved; one saved under the same id takes its slot. */
// Spec 0038: an OpenAI-style base_url ends at its API version (/v1), as loop-engine posts to <base_url>/chat/completions.
// Spec 0049: the local Ollama server is offered once, as spec 0047's `local-ollama` preset (open-weight.ts), not here too.
export const PROVIDER_SLOTS: ProviderSlot[] = [
  { provider_id: 'anthropic', display_name: 'Anthropic', kind: 'anthropic', base_url: 'https://api.anthropic.com', secret_ref: 'openbao:c1/providers/anthropic', hint: 'Direct API' },
  { provider_id: 'openai', display_name: 'OpenAI', kind: 'openai', base_url: 'https://api.openai.com/v1', secret_ref: 'openbao:c1/providers/openai', hint: 'Direct API' },
  { provider_id: 'omniroute', display_name: 'OmniRoute Gateway', kind: 'openai_compatible', base_url: 'https://omniroute.example.com/v1', secret_ref: 'openbao:c1/providers/omniroute', hint: 'OpenAI-compatible gateway' },
  { provider_id: 'openrouter', display_name: 'OpenRouter', kind: 'openai_compatible', base_url: 'https://openrouter.ai/api/v1', secret_ref: 'openbao:c1/providers/openrouter', hint: 'Aggregator' },
]
export const unsavedSlots = (saved: readonly { provider_id: string }[]) => PROVIDER_SLOTS.filter((s) => !saved.some((p) => p.provider_id === s.provider_id))

export const KIND_LABELS: Record<ProviderKind, string> = { anthropic: 'Anthropic API', openai: 'OpenAI API', openai_compatible: 'OpenAI-compatible', ollama: 'Ollama', acpx_harness: 'Subscription harness (acpx)' }
/** Whether a kind is a subscription harness (spec 0044): no key, and a base_url that is acpx://<harness>. */
export const isHarnessKind = (k: string) => k === 'acpx_harness'
export const STATUS_LABELS: Record<ProviderStatus, string> = { connected: 'connected', auth_required: 'auth required', not_connected: 'not connected', degraded: 'degraded', unknown: 'unknown' }

// --- connectors, plugins and the agent box (spec 0042) ----------------------------------------------------------------------

// Spec 0049: and OpenBao, Kubernetes, Paperclip and Tailscale; spec 0078: Cloudflare; plus Web Feeds (RSS/Atom/JSON).
export const CONNECTOR_KIND_CHOICES = ['proxmox', 'grafana', 'opnsense', 'keycloak', 'obsidian', 'azure_tofu', 'mcp_server', 'git_forge', 'openbao', 'kubernetes', 'paperclip', 'tailscale', 'cloudflare', 'web_feed'] as const
export type ConnectorKind = (typeof CONNECTOR_KIND_CHOICES)[number]
export type ConnectorStatus = 'not_tested' | 'connected' | 'auth_required' | 'unreachable' | 'error'
export const ACCESS_MODE_CHOICES = ['read_only', 'approval_gated'] as const
export type AccessMode = (typeof ACCESS_MODE_CHOICES)[number]
export interface WbConnector {
  id: string; name: string; kind: ConnectorKind; endpoint_url: string; access_mode: AccessMode
  secret_ref: string | null; key_hint: string | null; enabled: boolean; notes: string
  status: ConnectorStatus; last_latency_ms: number | null; last_checked_at: string | null; has_secret_ref: boolean
  version: number; updated_at: string; secret_status: SecretStatus
  /** Spec 0059: whether loop-engine on c1 can reach it at all (c1-egress.ts). */
  c1_egress?: C1Egress
}
export type PluginKind = 'skill' | 'plugin' | 'mcp_bundle'
export interface WbPlugin {
  id: string; kind: PluginKind; name: string; source_repo: string; pinned_ref: string; sha256: string; category: string
  description: string; enabled: boolean; installed_by: string; version: number; updated_at: string
}
export interface MarketItem {
  id: string; kind: PluginKind; name: string; slug: string; category: string; description: string; source_repo: string
  pinned_ref: string; sha256: string; listed: boolean; installed: boolean; enabled: boolean
  installed_version: number | null; installed_ref: string | null; pin_matches: boolean | null
}
export interface WbMarketplace {
  format: string; source_repo: string; pinned_ref: string; pinned_commit: string; categories: { id: string; label: string; summary: string }[]
  items: MarketItem[]; count: number; skills: number; installed: number; enabled: number
}
export interface BoxCheck { id: string; label: string; ok: boolean }
export interface BoxSpec {
  agent_id: string; runtime: BoxRuntime; target: BoxTarget
  target_status: 'manifest_ready_manual_apply' | 'target_cluster_not_attached' | 'tofu_provider_not_attached' | 'no_box_configured'
  readiness: { status: string; label: string; detail: string; apply: 'manual' | 'none' }
  namespace: string; image: string; image_pinned: boolean; gui_vnc: boolean
  vnc: { vncProfile: string; bind: string; port: number; exposed: boolean; access: string; sidecar: string } | null
  manifests: { job: Record<string, unknown>; network_policy: Record<string, unknown> } | null
  manifest_yaml: string | null; checklist: BoxCheck[]; checks_passed: number; checks_total: number
}

export const CONNECTOR_KIND_LABELS: Record<ConnectorKind, string> = {
  proxmox: 'Proxmox', grafana: 'Grafana', opnsense: 'OPNsense', keycloak: 'Keycloak', obsidian: 'Obsidian', azure_tofu: 'Azure OpenTofu',
  mcp_server: 'MCP server', git_forge: 'Git forge', openbao: 'OpenBao', kubernetes: 'Kubernetes', paperclip: 'Paperclip', tailscale: 'Tailscale', cloudflare: 'Cloudflare',
  web_feed: 'Web Feeds · RSS / Atom / JSON',
}
export const CONNECTOR_STATUS_LABELS: Record<ConnectorStatus, string> = {
  not_tested: 'not tested', connected: 'connected', auth_required: 'auth required', unreachable: 'unreachable', error: 'error',
}
export const ACCESS_MODE_LABELS: Record<AccessMode, string> = { read_only: 'Read-only', approval_gated: 'Approval-gated' }

export interface ConnectorTemplate { kind: ConnectorKind; id: string; name: string; summary: string; endpoint: string; access_mode: AccessMode; secret_ref: string }

/** The quick-connect cards on /connect/systems: a starting form for each system, every endpoint a placeholder to replace.
 *  Spec 0049: GitHub, OpenBao, the c1 Kubernetes API, Paperclip and Tailscale beside spec 0042's six. Spec 0078: and
 *  Cloudflare's API, read-only to start (its one write, upsert_dns_record, is queued only on an approval-gated one). */
export const CONNECTOR_TEMPLATES: ConnectorTemplate[] = [
  { kind: 'proxmox', id: 'proxmox', name: 'Proxmox VE', summary: 'VM and container lifecycle', endpoint: 'https://pve.example.com:8006', access_mode: 'approval_gated', secret_ref: 'openbao:c1/connectors/proxmox' },
  { kind: 'grafana', id: 'grafana', name: 'Grafana', summary: 'Dashboards, panels and alerts', endpoint: 'https://grafana.example.com', access_mode: 'read_only', secret_ref: 'openbao:c1/connectors/grafana' },
  { kind: 'opnsense', id: 'opnsense', name: 'OPNsense', summary: 'Firewall aliases and rules', endpoint: 'https://fw.example.com', access_mode: 'approval_gated', secret_ref: 'openbao:c1/connectors/opnsense' },
  { kind: 'keycloak', id: 'keycloak', name: 'Keycloak', summary: 'Realms, clients and sessions', endpoint: 'https://sso.example.com/realms/lab', access_mode: 'read_only', secret_ref: 'openbao:c1/connectors/keycloak' },
  { kind: 'obsidian', id: 'obsidian', name: 'Obsidian', summary: 'Vault notes through the Local REST API', endpoint: 'http://localhost:27123', access_mode: 'read_only', secret_ref: '' },
  { kind: 'azure_tofu', id: 'azure-tofu', name: 'Azure OpenTofu', summary: 'Plan and apply on Azure', endpoint: 'https://management.azure.com', access_mode: 'approval_gated', secret_ref: 'openbao:c1/connectors/azure-tofu' },
  { kind: 'git_forge', id: 'github', name: 'GitHub', summary: 'Repositories, pull requests and issues', endpoint: 'https://api.github.com', access_mode: 'read_only', secret_ref: 'openbao:c1/connectors/github' },
  { kind: 'openbao', id: 'openbao', name: 'OpenBao', summary: 'Secrets engine health and seal status', endpoint: 'https://bao.example.com', access_mode: 'read_only', secret_ref: 'openbao:c1/connectors/openbao' },
  { kind: 'kubernetes', id: 'kubernetes-c1', name: 'Kubernetes (c1)', summary: 'The c1 cluster\'s API: nodes, workloads and jobs', endpoint: 'https://kubernetes.default.svc.cluster.local', access_mode: 'approval_gated', secret_ref: 'openbao:c1/connectors/kubernetes-c1' },
  { kind: 'paperclip', id: 'paperclip', name: 'Paperclip', summary: 'Agent company orchestration: goals, tickets and budgets', endpoint: 'https://paperclip.example.com', access_mode: 'approval_gated', secret_ref: 'openbao:c1/connectors/paperclip' },
  { kind: 'tailscale', id: 'tailscale', name: 'Tailscale', summary: 'The tailnet\'s devices, ACLs and keys', endpoint: 'https://api.tailscale.com', access_mode: 'read_only', secret_ref: 'openbao:c1/connectors/tailscale' },
  { kind: 'cloudflare', id: 'cloudflare', name: 'Cloudflare', summary: 'DNS zones and records through a zone-scoped API token', endpoint: 'https://api.cloudflare.com/client/v4', access_mode: 'read_only', secret_ref: 'vault:connectors/cloudflare' },
  { kind: 'web_feed', id: 'web-feeds', name: 'Web Feeds · RSS / Atom / JSON', summary: 'Watch GitHub Releases (.atom), arXiv, blogs, or self-hosted RSSHub/Miniflux X feeds', endpoint: 'https://github.com/org/repo/releases.atom', access_mode: 'read_only', secret_ref: '' },
]

/** The marketplace items whose name, slug, category or description has every word, of one category (or all), installed only when asked. */
export function filterMarket(items: readonly MarketItem[], query: string, category: string, installedOnly: boolean): MarketItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return items.filter((i) => (category === 'all' || i.category === category) && (!installedOnly || i.installed)
    && words.every((w) => `${i.name} ${i.slug} ${i.category} ${i.kind} ${i.description}`.toLowerCase().includes(w)))
}

/** The marketplace with loop control off: the pinned catalog alone, nothing installed (nothing can be read). */
export function bundledMarketplace(): WbMarketplace {
  const c = SKILLS_CATALOG
  const none = { listed: true, installed: false, enabled: false, installed_version: null, installed_ref: null, pin_matches: null }
  const items: MarketItem[] = [
    ...c.skills.map((s) => ({ id: s.id, kind: 'skill' as const, name: s.name, slug: s.slug, category: s.category, description: s.description, source_repo: c.source_repo, pinned_ref: c.pinned_ref, sha256: s.sha256, ...none })),
    ...c.plugins.map((p) => ({ id: p.id, kind: p.kind, name: p.name, slug: p.id.split(':')[1], category: p.category, description: p.description, source_repo: p.source_repo, pinned_ref: p.pinned_ref, sha256: p.sha256, ...none })),
  ]
  return { format: c.format, source_repo: c.source_repo, pinned_ref: c.pinned_ref, pinned_commit: c.pinned_commit, categories: c.categories, items, count: items.length, skills: c.skills.length, installed: 0, enabled: 0 }
}

/** The body that installs a marketplace item: the catalog's own pin, hash and words. */
export function installBody(i: MarketItem): Record<string, unknown> {
  return { id: i.id, kind: i.kind, name: i.name, source_repo: i.source_repo, pinned_ref: i.pinned_ref, sha256: i.sha256, category: i.category, description: i.description }
}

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

/** Spec 0080: loop-engine's PINNED_CONNECTOR_ENDPOINTS, restated (rule 9): a kind whose key goes to one endpoint only. */
export const PINNED_CONNECTOR_ENDPOINTS: Readonly<Record<string, string>> = { cloudflare: 'https://api.cloudflare.com/client/v4' }

/** A pinned kind's endpoint as loop-engine stores it (https on 443 to the exact host, its path or none, a trailing '/'
 *  allowed), or null when the URL is not that endpoint. Any other kind is not pinned: undefined. */
export function pinnedEndpoint(kind: string | null | undefined, url: string): string | null | undefined {
  const pinned = kind ? PINNED_CONNECTOR_ENDPOINTS[kind] : undefined
  if (pinned === undefined) return undefined
  let u: URL
  try { u = new URL(url.trim()) } catch { return null }
  const want = new URL(pinned)
  const path = u.pathname.replace(/\/+$/, '')
  const ok = u.protocol === want.protocol && u.hostname.toLowerCase() === want.hostname && u.port === '' && !u.username && !u.password
    && !url.includes('?') && !url.includes('#') && (path === '' || path === want.pathname)
  return ok ? pinned : null
}

/** The form's sentence for a pinned kind's wrong endpoint, before anything is sent; null when it is fine or not pinned. */
export function pinnedEndpointProblem(kind: string | null | undefined, url: string): string | null {
  return pinnedEndpoint(kind, url) === null ? `A ${kind} connector's endpoint is ${PINNED_CONNECTOR_ENDPOINTS[kind as string]}: its key goes nowhere else.` : null
}

/** Raw API keys never go in a form: the same test the server applies to secret_ref and key_hint, for an early warning. */
export function looksLikeKey(s: string): boolean {
  return /(?:^|[\s:/=])(?:sk-|sk_|ghp_|gho_|ghs_|ghu_|github_pat_|xox[abprs]-|bearer\s)/i.test(s) || /[0-9a-fA-F]{32,}/.test(s) || /[A-Za-z0-9+_=-]{40,}/.test(s)
}

/** A provider's key status as a short label for /connect and /chat (spec 0038). */
export const SECRET_STATUS_LABELS: Record<SecretStatus, string> = {
  ready: 'Key mounted', not_required: 'No key needed', not_mounted: 'Key not mounted', missing_ref: 'No secret_ref', disallowed: 'secret_ref not allowed',
  subscription_harness: 'Subscription · no key',
}

/** A model's price as "$2.50 / $10.00 per Mtok", or "Unpriced" unless both are set. */
export function priceText(m: WbModel): string {
  if (m.input_cost_per_mtok == null || m.output_cost_per_mtok == null) return 'Unpriced'
  const usd = (v: string) => `$${Number(v).toFixed(2)}`
  return `${usd(m.input_cost_per_mtok)} / ${usd(m.output_cost_per_mtok)}`
}

// --- chat (spec 0038) --------------------------------------------------------------------------------------------------

export interface ChatMessage { role: 'user' | 'assistant'; content: string }
/** What POST /api/v1/workbench/chat answers for one turn. */
export interface WbChatResult {
  agent_id: string; agent_name: string; provider_id: string; provider_name: string; provider_kind: ProviderKind; model_id: string
  reply: string; reply_truncated: boolean; finish_reason: string | null; tokens_in: number | null; tokens_out: number | null
  cost_usd: string | null; latency_ms: number; usage_recorded: boolean; truncated: boolean
  /** Spec 0047: tokens a second of the reply, null when unmeasured; absent from a loop-engine before it. */
  tokens_per_sec?: number | null
  /** Spec 0043: the thread the turn was kept in and its two messages (null when it was not kept). */
  thread_id?: string | null; user_message_id?: string | null; assistant_message_id?: string | null; thread_created?: boolean
  history_recorded?: boolean; usage_id?: string | null
  /** Spec 0044: what loop-engine put in the prompt, and for a harness turn the job and the worker that ran it. */
  context?: WbChatContext; status?: 'completed'; harness?: AcpxHarness; harness_job_id?: string; worker_id?: string
  /** Spec 0083: room sender attribution and per-thread idempotency metadata. */
  sender_agent_id?: string | null; idempotency_key?: string | null; idempotent_replay?: boolean
}
/** Spec 0044: the skills and facts loop-engine injected into a turn's prompt, by the ontology's version. */
export interface WbChatContext { skills_injected: number; facts_injected: number; ontology_version: string; skills: string[] }
/** Spec 0044: a harness turn still running when loop-engine's wait ended (202): its reply is kept in the thread later. */
export interface WbChatQueued {
  status: 'queued' | 'claimed' | 'running'; job_id: string; harness: AcpxHarness; agent_id: string; agent_name: string; model_id: string
  provider_id: string; provider_name: string; provider_kind: 'acpx_harness'; thread_id: string | null; user_message_id: string | null
  thread_created: boolean; history_recorded: boolean; context?: WbChatContext
  idempotency_key?: string | null; idempotent_replay?: boolean
}
/** A refused turn: the app's sentence and reason, and loop-engine's code, detail and what to fix, when it said. */
export interface WbChatError {
  status: number; error: string; reason: string | null; code?: string; detail?: string
  provider_id?: string; provider_name?: string; secret_ref?: string; model_id?: string
  /** Spec 0043: a refusal kept in its thread as the prompt and a system receipt. */
  thread_id?: string; user_message_id?: string; assistant_message_id?: string; thread_created?: boolean; history_recorded?: boolean
  policy?: Partial<Record<'requests_last_60s' | 'rpm_limit' | 'daily_tokens' | 'daily_tokens_limit', number>> & Partial<Record<'daily_cost_usd' | 'daily_cost_usd_limit', string | null>>
}

export const CHAT_LIMITS = { messages: 40, content: 32_000, total: 200_000 } as const

/** The three one-click starters on an empty conversation. */
export const CHAT_STARTERS = [
  'Summarize your role, rules, and active tools',
  'Check what systems you can reach',
  'Outline a safe verification plan',
] as const

/** The models an agent may chat on: its primary, then its fallback, each once. */
export function chatModels(a: Pick<WbAgent, 'primary_model' | 'fallback_model'>): string[] {
  return [a.primary_model, a.fallback_model].filter((m, i, xs): m is string => Boolean(m) && xs.indexOf(m) === i)
}

export type Readiness = 'ready' | 'key_needed' | 'no_model' | 'unknown'
export interface AgentReadiness { state: Readiness; label: string; detail: string; model: WbModel | null; provider: WbProvider | null }

/** Whether an agent can chat now, from its model, that model's provider and the provider's key status: never a guess. */
export function readiness(a: WbAgent, models: readonly WbModel[] | null, providers: readonly WbProvider[] | null, modelId = a.primary_model): AgentReadiness {
  const none = (detail: string, model: WbModel | null = null, provider: WbProvider | null = null): AgentReadiness => ({ state: 'no_model', label: 'No model', detail, model, provider })
  if (!modelId) return none('No primary model: set one in Studio')
  if (models === null || providers === null) return { state: 'unknown', label: 'Unknown', detail: 'The models or providers cannot be read', model: null, provider: null }
  const model = models.find((m) => m.model_id === modelId) ?? null
  if (!model) return none(`${modelId} is not in the workbench: add it on /connect`)
  if (!model.enabled) return none(`${modelId} is switched off on /connect`, model)
  const provider = providers.find((p) => p.provider_id === model.provider_id) ?? null
  if (!provider) return none(`${model.provider_id} is not a saved provider`, model)
  if (!provider.enabled) return none(`${provider.display_name} is switched off on /connect`, model, provider)
  const s = provider.secret_status
  if (s === 'subscription_harness') return { state: 'ready', label: 'Ready', detail: `${provider.display_name}: a subscription harness run by an acpx worker, no key`, model, provider }
  if (s === 'ready' || s === 'not_required') return { state: 'ready', label: 'Ready', detail: `${provider.display_name}: ${SECRET_STATUS_LABELS[s].toLowerCase()}`, model, provider }
  if (s === undefined) return { state: 'unknown', label: 'Unknown', detail: 'loop-engine does not say whether the key is mounted', model, provider }
  return { state: 'key_needed', label: 'Key needed', detail: `${provider.display_name}: ${SECRET_STATUS_LABELS[s].toLowerCase()}`, model, provider }
}

/** The history to send with a new message: the turns so far and it, cut from the front to loop-engine's limits (40
 *  messages, 200,000 characters) and to start with the user's, as every provider takes. */
export function chatHistory(turns: readonly ChatMessage[], next: string): ChatMessage[] {
  const all: ChatMessage[] = [...turns.map((t) => ({ role: t.role, content: t.content.slice(0, CHAT_LIMITS.content) })), { role: 'user', content: next }]
  let total = all.reduce((n, m) => n + [...m.content].length, 0)
  while (all.length > 1 && (all.length > CHAT_LIMITS.messages || total > CHAT_LIMITS.total || all[0].role !== 'user')) {
    total -= [...all.shift()!.content].length
  }
  return all
}

/** One reply's receipt: the model, its tokens (or "tokens unreported"), latency and cost (or "unpriced"). */
export function receipt(r: Pick<WbChatResult, 'model_id' | 'tokens_in' | 'tokens_out' | 'latency_ms' | 'cost_usd' | 'usage_recorded' | 'truncated'> & { tokens_per_sec?: number | null }): string {
  const tokens = r.tokens_in === null || r.tokens_out === null ? 'tokens unreported' : `${num(r.tokens_in)} in / ${num(r.tokens_out)} out tokens`
  const cost = r.cost_usd === null ? 'unpriced' : `$${Number(r.cost_usd).toFixed(Number(r.cost_usd) !== 0 && Number(r.cost_usd) < 0.01 ? 6 : 4)}`
  const parts = [r.model_id, tokens, `${num(r.latency_ms)}ms`, ...(typeof r.tokens_per_sec === 'number' ? [`${r.tokens_per_sec.toFixed(1)} tok/s`] : []), cost]
  if (!r.usage_recorded) parts.push('not recorded in the ledger')
  if (r.truncated) parts.push('prompt cut at 16 KiB')
  return parts.join(' · ')
}

/** An agent's policy ceiling in one line: "30 rpm · 1,000,000 tokens/day · $5/day" or "no $ cap". */
export function ceiling(a: Pick<WbAgent, 'rpm_limit' | 'daily_tokens_limit' | 'daily_cost_usd_limit'>): string {
  return `${num(a.rpm_limit)} rpm · ${num(a.daily_tokens_limit)} tokens/day · ${a.daily_cost_usd_limit === null ? 'no $ cap' : `$${costText(a.daily_cost_usd_limit)}/day`}`
}
