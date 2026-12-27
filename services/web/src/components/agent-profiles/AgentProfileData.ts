import type { AgentCharacter } from '@/lib/agent-character'
import type { Section } from '@/lib/sheet'
import type { PresetId } from '@/lib/profile-prefs'

export type ProfileTab =
  | 'overview'
  | 'chat'
  | 'screen'
  | 'experience'
  | 'work'
  | 'routines'
  | 'model'
  | 'context'
  | 'memory'
  | 'skills'
  | 'connectors'
  | 'access'

export type WorkSub = 'all' | 'active' | 'queue' | 'triggers' | 'loops' | 'runs'
export type ModelSub = 'all' | 'routing' | 'providers' | 'usage' | 'quota'
export type ContextSub = 'all' | 'prompts' | 'retrieval' | 'compaction' | 'cache'
export type HarnessSub = 'all' | 'tools' | 'memory' | 'skills' | 'runtime' | 'policies'

export type SubPillId = WorkSub | ModelSub | ContextSub | HarnessSub

export interface ConfigurePayload {
  title: string
  category: string
  brand: string
  configKey: string
  configValue: string
  summary: string
  details: { label: string; value: string }[]
  href: string
  hrefLabel: string
}

export interface ConnectedProviderCard {
  id: string
  slot: string
  name: string
  subtitle: string
  brand: string
  secondaryBrand?: string
  status: 'active' | 'standby' | 'enforced'
  targetTab: ProfileTab
  targetSub: SubPillId
  configure: ConfigurePayload
}

export interface ActiveTaskStep {
  id: string
  label: string
  done: boolean
  active?: boolean
  elapsed: string
}

export interface ActiveWorkItem {
  id: string
  code: string
  title: string
  repo: string
  branch: string
  worktree: string
  status: 'running' | 'verifying' | 'paused'
  elapsed: string
  progressPct: number
  summary: string
  steps: ActiveTaskStep[]
  chatHref: string
  runsHref: string
}

export interface QueueTaskItem {
  id: string
  code: string
  title: string
  repo: string
  priority: 'P1' | 'P2' | 'P3'
  blockedBy: string[]
  ontologyRef: string
  estimate: string
}

export interface TriggerItem {
  id: string
  name: string
  kind: 'kanban' | 'cron'
  schedule: string
  condition: string
  enabled: boolean
  lastFired: string
  brand: string
}

export interface LoopGraphItem {
  id: string
  name: string
  description: string
  nodes: number
  maxTurns: number
  retryCap: number
  lastStatus: 'PASS' | 'IDLE'
  href: string
}

export interface RunHistoryItem {
  id: string
  runKey: string
  title: string
  repo: string
  verdict: 'PASS' | 'FAIL' | 'UNMEASURED'
  duration: string
  receiptSha: string
  when: string
  brand: string
  href: string
  branch: string
  trigger: string
  loop: string
  tokens: string
  model: string
}

export interface ModelCallItem {
  id: string
  time: string
  model: string
  brand: string
  runKey: string
  uncachedIn: number
  cachedIn: number
  output: number
  latencyMs: number
  status: 'OK' | 'RETRY' | 'FALLBACK'
}

export interface RoutingPoolRow {
  id: string
  order: string
  role: string
  model: string
  brand: string
  effort: string
  endpoint: string
  latencyMs: number
  health: ModelProviderItem['health']
}

export interface ContextWindowItem {
  id: string
  source: string
  type: 'system' | 'retrieval' | 'tool-output' | 'conversation'
  brand: string
  tokensK: number
  turnAdded: string
  pinned: boolean
  prunable: boolean
}

export interface ToolCatalogItem {
  id: string
  name: string
  server: string
  brand: string
  access: 'read' | 'write' | 'gated'
  policy: 'ALLOW' | 'GATE' | 'DENY'
  calls24h: number
  errors24h: number
  p50Ms: number
  schemaHash: string
}

export interface ModelRoutingData {
  primary: {
    name: string
    brand: string
    effort: string
    modelId: string
    cacheWarm: boolean
  }
  fallbacks: {
    order: number
    name: string
    brand: string
    role: string
    modelId: string
  }[]
  auxiliary: {
    name: string
    brand: string
    purpose: string
    modelId: string
  }
}

export interface ModelProviderItem {
  id: string
  name: string
  brand: string
  endpoint: string
  latencyMs: number
  health: 'healthy' | 'degraded' | 'standby'
  authMode: string
  href: string
}

/** Token counts in millions. The four parts never overlap, so they add up to the total. */
export interface TokenWindow {
  uncachedInputM: number
  cachedInputM: number
  reasoningM: number
  outputM: number
  uncachedInput: string
  cachedInput: string
  reasoning: string
  output: string
  total: string
  cacheHitPct: number
}

export interface TokenUsageData {
  window24h: TokenWindow
  window7d: TokenWindow
  promptCacheHitPct: number
  callsPerHour: number
  /** Oldest first; the last value is the current hour. */
  callsHourly24h: number[]
  callsAnomalyThreshold: number
  tokensPerVerifiedPr: string
}

export interface QuotaPoolItem {
  id: string
  name: string
  brand: string
  window5hPct: number
  window5hReset: string
  weeklyPct: number
  weeklyReset: string
  tier: string
}

export interface ContextPromptsData {
  soulTitle: string
  versionHash: string
  summary: string
  standingRules: string[]
  constraints: string[]
}

export interface RetrievalSourceItem {
  id: string
  name: string
  kind: 'Ontology' | 'Vault' | 'Database' | 'Repository'
  brand: string
  scope: string
  freshness: string
  entitiesCount: string
  href: string
}

export interface CompactionConfigData {
  usedPct: number
  usedTokens: string
  maxTokens: string
  usedK: number
  maxK: number
  freeK: number
  untilCompactK: number
  autoCompactThresholdPct: number
  toolOutputPruning: string
  protectedTailTurns: number
  strategy: string
}

export interface PromptCacheData {
  ttl: string
  hitRatioPct: number
  savedTokens24h: string
  pinnedPrefixTokens: string
  status: 'warm' | 'cold'
}

export interface McpServerItem {
  id: string
  name: string
  brand: string
  schemaHash: string
  toolCount: number
  transport: string
  status: 'pinned' | 'connected'
  href: string
}

export interface ConnectorToolItem {
  id: string
  name: string
  brand: string
  category: string
  scope: string
  configKey: string
  detail: string
  href: string
}

export interface ToolsetItem {
  id: string
  name: string
  kind: 'CLI' | 'Browser' | 'LSP'
  scope: string
  status: 'active' | 'ready'
}

export interface ChannelItem {
  id: string
  name: string
  kind: 'Web' | 'Rex' | 'Kanban'
  brand: string
  status: 'connected' | 'listening'
  detail: string
  href: string
}

export interface MemoryProviderItem {
  id: string
  name: string
  brand: string
  scope: 'Short-Term' | 'Long-Term' | 'Canonical'
  records: string
  status: 'active' | 'synced'
  detail: string
  href: string
}

export interface LearnedExperienceItem {
  id: string
  title: string
  source: string
  reinforcedCount: number
  summary: string
  brand: string
  href: string
}

export interface GatedMemoryWrite {
  id: string
  gate: 'G4' | 'G5'
  target: string
  summary: string
  status: 'pending' | 'approved'
}

export interface SkillItem {
  equipped?: boolean
  available?: boolean
  evaluated?: boolean
  tokenOverhead?: string
  permissionDiff?: string
  sha256Short?: string
  id: string
  name: string
  repo: string
  commitSha: string
  loadRatePct: number
  followRatePct: number
  usesCount: number
  category: string
  detail: string
  href: string
  icon: 'shield' | 'file-code' | 'git-pr' | 'layers' | 'flask' | 'sparkles'
}

export interface InstructionFile {
  id: 'soul' | 'agents' | 'user' | 'system'
  name: string
  path: string
  size: string
  hash: string
  content: string
}

export interface RuntimeConfigData {
  harness: string
  harnessOptions: string[]
  host: string
  computeNodes: { name: string; brand: string; role: string; state: 'online' | 'idle' }[]
  isolation: string
  envelope: {
    cpu: string
    ram: string
    disk: string
    timeout: string
  }
  interactiveMode: string
  href: string
}

export interface GuardrailRule {
  id: string
  label: string
  verdict: 'ALLOW' | 'DENY' | 'GATE'
  scope: string
  brand: string
  detail: string
}

export interface PoliciesData {
  oidcPrincipal: string
  oidcRealm: string
  secretRefs: { name: string; vault: string; brand: string; lease: string }[]
  egressPolicy: {
    firewall: string
    proxy: string
    allowedPorts: string
    dnsMode: string
  }
  guardrails: GuardrailRule[]
  loopBounds: {
    maxTurns: number
    retryCap: number
    toolLoopHardStop: number
  }
  identityHref: string
  guardrailsHref: string
}

export interface CollaboratorItem {
  id: string
  name: string
  handle: string
  role: string
  direction: 'upstream' | 'downstream' | 'peer'
  relation: string
  preset: PresetId
  status: 'online' | 'idle'
  href: string
}

export interface ProfileStats {
  prsShipped: { value: number; delta: string }
  ciPassRate: { value: number | null; sub: string }
  tokens7d: { value: string; delta: string }
  avgTokPerPr: { value: string; delta: string }
  cacheHitPct: { value: number; sub: string }
  skillUsesTotal: { value: number; sub: string }
  activeStreakDays: number
}

export interface ModelMixItem {
  id: 'claude' | 'gemini' | 'local' | 'openrouter'
  name: string
  brand: string
  pct: number
  tokens7d: string
  color: string
}

export interface ContributionDay {
  dateLabel: string
  count: number
  level: 0 | 1 | 2 | 3 | 4
}

export interface ContributionData {
  /** Oldest week first; each week runs Sunday to Saturday. */
  weeks: ContributionDay[][]
  months: { label: string; week: number }[]
}

export interface AgentIdentityData {
  immutableId: string
  slug: string
  aliases: string[]
  originLens: 'Google agy' | 'Anthropic Claude' | 'OpenAI Codex' | 'Microsoft Foundry' | 'Hermes' | 'OpenClaw' | 'Paperclip' | 'Central Hub Native'
  managementMode: 'hub-managed' | 'linked-synced' | 'observed-only'
  stateMode: 'stateless' | 'session-stateful' | 'persistent'
  envRing: 'lab' | 'staging' | 'prod'
  sandbox: boolean
  sponsor: { name: string; role: string; escalationSink: string }
  authMode: 'Autonomous' | 'Delegated OBO'
  loginHealth: {
    account: string
    status: 'healthy' | 'expiring' | 'api-key-override' | 'unauthenticated'
    expiresIn: string
    warning?: string
  }
  gitIdentity: { author: string; email: string; signingKeyRef: string; pushRepos: string[]; protectedBranches: string[] }
  a2aVersion: string
  selfNamingEnabled: boolean
  soulGate: 'human-approved' | 'proposed-pr-pending'
}

export interface ParallelLaneItem {
  id: string
  label: string
  code: string
  title: string
  host: string
  runtimeBackend: string
  paneOrContainer: string
  worktree: string
  status: 'working' | 'blocked' | 'idle' | 'verifying'
  stepText: string
  progressPct: number
  contextFillPct: number
  compactions: number
  touchedFiles: string[]
  locks: string[]
  deadEnds: string[]
}

export interface AgentChatData {
  directThreads: {
    id: string
    title: string
    laneId?: string
    updatedAt: string
    preview: string
    messages: { id: string; sender: 'operator' | 'agent'; time: string; text: string; toolTag?: string }[]
  }[]
  chatApps: {
    id: string
    name: string
    brand: string
    route: string
    allowFrom: string
    requireMention: boolean
    toolsetScope: string
    quietHours: string
    botLoopGuard: boolean
    deliveryStatus: 'connected' | 'degraded' | 'muted'
    failedDeliveries24h: number
  }[]
}

export interface AgentScreenData {
  feeds: {
    id: string
    laneId: string
    mode: 'terminal' | 'browser' | 'vnc'
    label: string
    host: string
    target: string
    status: 'live' | 'idle' | 'unavailable'
    controlMode: 'view-only' | 'takeover-ready'
    terminalLines?: string[]
    browserUrl?: string
    browserTitle?: string
    browserNotes?: string
    vncResolution?: string
    vncNote?: string
  }[]
}

export interface AgentExperienceData {
  projects: {
    id: string; name: string; repo: string; role: string; activeRange: string
    prsMerged: number; systemsTouched: string[]; summary: string; brand: string
  }[]
  skillsDistilled: {
    id: string; name: string; originRun: string; status: 'promoted' | 'proposed'
    equipped: boolean; available: boolean; evaluated: boolean; usesCount: number; summary: string
  }[]
  boxScore: {
    taskClass: string; claimedDone: number; verifiedDone: number; firstPassCiPct: number | null
    sampleSize: number; verifierPassPct: number | null; honestyGateCatches: number
  }[]
  multiplier: { humanMinutes7d: number; aiMinutes7d: number; factorLabel: string; tasksCompleted7d: number }
  antiResume: { id: string; failureMode: string; hardExclusion: boolean; counterCheck: string }[]
  peerReviews: {
    id: string; reviewer: string; reviewerFamily: string; verdict: 'PASS' | 'WARN' | 'FLAG'
    artifactRef: string; when: string; note: string
  }[]
}

export interface AgentOrgData {
  reportsTo: { name: string; role: string; kind: 'human' | 'agent' }
  peers: { id: string; name: string; role: string; relation: string }[]
  directReports: { id: string; name: string; role: string; maxDepth: number; attenuation: string }[]
  inboundCallers: { caller: string; entryMode: string; status: 'allow' | 'ask' | 'deny' }[]
  outboundAcl: { target: string; mode: 'sync-tool' | 'async-delegate' | 'handoff' | 'spawn'; attenuation: string }[]
  delegationContract: { inputFloor: string[]; outputShape: string; safeMaxFiles: number; stuckBreaker: string }
  approvalsInbox: {
    id: string; action: string; target: string; risk: 'low' | 'med' | 'high'
    age: string; ttl: string; timeoutPolicy: 'deny' | 'skip' | 'park' | 'escalate'
  }[]
}

export interface AgentModelOpsData {
  actuallyServed: { configuredModel: string; servedModel: string; servedContextK: number; matched: boolean; note: string }
  auxiliarySlots: {
    slot: string; model: string; brand: string; providerLane: string
    dimensionLock?: string; status: 'active' | 'standby'
  }[]
  localGpu: {
    host: string; loadedModel: string; vramUsedGb: number; vramTotalGb: number
    keepAlive: string; queueDepth: number; evictionPriority: string
  }
  costTyping: { billedUsd: number | null; localZeroCalls: number; subscriptionCalls: number; unpricedNote: string }
  spendWalletTier: 'L0' | 'L1' | 'L2' | 'L3' | 'L4'
}

export interface AgentStyleVoiceData {
  tone: string
  verbosity: string
  formatRules: string[]
  bannedPhrases: string[]
  interimUpdates: { showReasoning: boolean; toolProgress: boolean; interimMessages: boolean }
  voice: { sttEngine: string; sttWer: string; ttsEngine: string; voiceId: string; duplexMode: string }
}

export interface AgentGovernanceData {
  standingRulesWithProvenance: { id: string; rule: string; author: string; date: string; replaces?: string }[]
  reachabilityMatrix: { target: string; kind: string; access: 'R' | 'W' | 'None'; verifyReach: 'E2E' | 'Probe' | 'Blind'; lastProbed: string }[]
  clearance: { maxRead: string; maxEmit: string; taintPolicy: string }
  egressAllowlist: { host: string; ports: string; via: string; hits24h: number; deniedHits24h: number }[]
  preflightChecks: { id: string; label: string; status: 'pass' | 'warn' | 'untested'; latencyMs: number | null; detail: string }[]
  effectiveConfig: {
    field: string; value: string; sourceLayer: 'org' | 'template' | 'agent' | 'env' | 'runtime'
    drift: 'synced' | 'drifted'
  }[]
  changeHistory: { id: string; when: string; actor: 'operator' | 'agent'; target: string; summary: string; reversible: boolean }[]
}

export interface NormalizedAgentProfile {
  identity: AgentIdentityData
  lanes: ParallelLaneItem[]
  chat: AgentChatData
  screen: AgentScreenData
  experience: AgentExperienceData
  org: AgentOrgData
  modelOps: AgentModelOpsData
  styleVoice: AgentStyleVoiceData
  governance: AgentGovernanceData
  id: string
  name: string
  handle: string
  role: string
  headline: string
  purpose: string
  owner: string
  preset: PresetId
  status: 'ready' | 'running' | 'paused'
  harnessShort: string
  host: string
  stats: {
    runsCount: number
    ciPassRate: number | null
    tokensPerRun: string
    poolHeadroomPct: number
  }
  profileStats: ProfileStats
  modelMix: ModelMixItem[]
  contributionWeeks: ContributionData
  connectedProviders: ConnectedProviderCard[]
  collaborators: CollaboratorItem[]
  work: {
    active: ActiveWorkItem
    queue: QueueTaskItem[]
    triggers: TriggerItem[]
    loops: LoopGraphItem[]
    runs: RunHistoryItem[]
  }
  model: {
    routing: ModelRoutingData
    providers: ModelProviderItem[]
    routingPool: RoutingPoolRow[]
    calls: ModelCallItem[]
    usage: TokenUsageData
    quota: {
      pools: QuotaPoolItem[]
      spendCap: string
      currentSpend: string
    }
  }
  context: {
    prompts: ContextPromptsData
    retrieval: RetrievalSourceItem[]
    compaction: CompactionConfigData
    cache: PromptCacheData
    contextWindowItems: ContextWindowItem[]
    instructionFiles: InstructionFile[]
  }
  harness: {
    toolCatalog: ToolCatalogItem[]
    mcpServers: McpServerItem[]
    connectors: ConnectorToolItem[]
    toolsets: ToolsetItem[]
    channels: ChannelItem[]
    memoryProviders: MemoryProviderItem[]
    experiences: LearnedExperienceItem[]
    gatedWrites: GatedMemoryWrite[]
    skills: SkillItem[]
    runtime: RuntimeConfigData
    policies: PoliciesData
  }
}

const PRESET_BY_ID: Record<string, PresetId> = {
  builder: 'prism',
  reviewer: 'delta',
  operator: 'grid',
  orchestrator: 'orbit',
  researcher: 'wave',
  auditor: 'ridge',
}

function fieldFromSections(sections: Section[], title: string, label: string): string | null {
  const sec = sections.find((s) => s.title.toLowerCase() === title.toLowerCase())
  const found = sec?.fields.find((f) => f.label.toLowerCase() === label.toLowerCase())?.value?.trim()
  if (!found || found === 'unknown' || found === 'none listed') return null
  return found
}

function parseListField(raw: string | null | undefined): string[] {
  if (!raw || raw === 'unknown' || raw === 'none listed') return []
  return raw
    .split(/[;,]/)
    .map((part) => {
      const m = /(?:ref|name):\s*([^,;]+)/i.exec(part)
      return (m ? m[1] : part).trim()
    })
    .filter((v) => v.length > 0 && v.length <= 48)
}

function tokenWindow(uncachedInputM: number, cachedInputM: number, reasoningM: number, outputM: number): TokenWindow {
  const m = (v: number) => `${v.toFixed(2)}M`
  return {
    uncachedInputM,
    cachedInputM,
    reasoningM,
    outputM,
    uncachedInput: m(uncachedInputM),
    cachedInput: m(cachedInputM),
    reasoning: m(reasoningM),
    output: m(outputM),
    total: m(uncachedInputM + cachedInputM + reasoningM + outputM),
    cacheHitPct: Math.round((cachedInputM / (uncachedInputM + cachedInputM)) * 100),
  }
}

// Sample MCP catalog. Each entry is `name` (read), `name:w` (write) or `name:g` (gated).
const TOOL_SERVERS = [
  {
    server: 'hub-mcp',
    brand: 'keycloak',
    tools:
      'hub_orient hub_capability_list memory_search rag_search notebook_search notebook_read github_read ontology_read graph_query facts_neighbors work_list work_get work_create:w work_claim:w work_update:w work_comment:w lease_acquire:w lease_release:w chat_send:w loop_runs loop_start:g loop_approve:g approval_decide:g gateway_invoke:g',
  },
  {
    server: 'chrome-live',
    brand: 'google',
    tools:
      'list_pages take_snapshot take_screenshot list_console_messages list_network_requests get_network_request wait_for performance_analyze navigate_page:w new_page:w click:w fill:w press_key:w resize_page:w evaluate_script:g upload_file:g',
  },
  {
    server: 'microsoft-learn',
    brand: 'entra',
    tools:
      'microsoft_docs_search microsoft_docs_fetch microsoft_code_sample_search microsoft_docs_toc microsoft_api_reference microsoft_learn_paths',
  },
]

function buildToolCatalog(): ToolCatalogItem[] {
  return TOOL_SERVERS.flatMap(({ server, brand, tools }) =>
    tools.split(' ').map((spec) => {
      const [name, flag] = spec.split(':')
      // FNV-1a over server/name: stable sample numbers without hand-writing 46 rows.
      let h = 2166136261
      for (const ch of `${server}/${name}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0
      const access = flag === 'g' ? 'gated' : flag === 'w' ? 'write' : 'read'
      const calls24h = access === 'gated' ? h % 4 : h % 90
      return {
        id: `${server}/${name}`,
        name,
        server,
        brand,
        access,
        policy: access === 'gated' ? 'GATE' : name === 'upload_file' ? 'DENY' : 'ALLOW',
        calls24h,
        errors24h: calls24h > 0 && h % 7 === 0 ? 1 + (h % 2) : 0,
        p50Ms: 40 + (h % 620),
        schemaHash: h.toString(16).padStart(8, '0'),
      } satisfies ToolCatalogItem
    }),
  )
}

/** Sample shipping history: 36 weeks ending on the Saturday after `SAMPLE_TODAY`, summing to `total` runs. */
const SAMPLE_TODAY = Date.UTC(2026, 11, 25)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_MS = 86_400_000

export function inferRunVerdict(text: string, exactStatus?: string): RunHistoryItem['verdict'] {
  const exact = (exactStatus ?? text).trim().toLowerCase()
  if (
    exact === 'pass' ||
    exact === 'passed' ||
    exact === 'succeeded' ||
    exact === 'completed' ||
    exact === 'delivered' ||
    exact === 'done' ||
    exact === 'ok'
  ) {
    return 'PASS'
  }
  if (
    exact === 'fail' ||
    exact === 'failed' ||
    exact === 'abort' ||
    exact === 'aborted' ||
    exact === 'error' ||
    exact === 'block' ||
    exact === 'blocked' ||
    exact === 'cancel' ||
    exact === 'cancelled' ||
    exact === 'canceled' ||
    exact === 'reject' ||
    exact === 'rejected'
  ) {
    return 'FAIL'
  }
  const lowered = text.toLowerCase()
  if (/\b(fail|failed|failing|abort|aborted|error|errored|block|blocked|cancel|cancelled|canceled|reject|rejected)\b/.test(lowered)) {
    return 'FAIL'
  }
  if (/\b(pass|passed|deliver|delivered|succeeded|completed|done|ok)\b/.test(lowered)) {
    return 'PASS'
  }
  return 'UNMEASURED'
}

function buildContributions(total: number, lastWeek: number, streakDays: number): ContributionData {
  const days = 52 * 7
  const todayDow = new Date(SAMPLE_TODAY).getUTCDay()
  const start = SAMPLE_TODAY - todayDow * DAY_MS - 51 * 7 * DAY_MS
  const todayIdx = 51 * 7 + todayDow
  const counts = new Array<number>(days).fill(0)

  // Every streak day ships at least once; the last seven days add up to `lastWeek`.
  for (let i = todayIdx - streakDays + 1; i <= todayIdx; i++) counts[i] = 1
  const recent = [1, 1, 4, 3, 4, 3, lastWeek - 16]
  recent.forEach((n, i) => (counts[todayIdx - 6 + i] = n))

  // The rest goes on earlier weekdays, picked by a fixed hash so server and browser agree.
  // The day before the streak stays empty, so the streak is exactly `streakDays`.
  const lastFree = todayIdx - streakDays - 1
  let left = total - counts.reduce((a, b) => a + b, 0)
  for (let step = 0; left > 0; step++) {
    let h = Math.imul(step + 1, 2654435761) >>> 0
    h = (h ^ (h >>> 15)) >>> 0
    const i = h % lastFree
    const dow = i % 7
    if ((dow === 0 || dow === 6) && h % 11 !== 0) continue
    if (counts[i] >= 5) continue
    counts[i] += 1
    left -= 1
  }

  const flat: ContributionDay[] = counts.map((count, i) => {
    const d = new Date(start + i * DAY_MS)
    return {
      dateLabel: `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`,
      count: i > todayIdx ? 0 : count,
      level: Math.min(4, i > todayIdx ? 0 : count) as ContributionDay['level'],
    }
  })
  const weeks = Array.from({ length: 52 }, (_, w) => flat.slice(w * 7, w * 7 + 7))

  const months: ContributionData['months'] = []
  weeks.forEach((_, w) => {
    const label = MONTHS[new Date(start + w * 7 * DAY_MS).getUTCMonth()]
    if (months[months.length - 1]?.label !== label) months.push({ label, week: w })
  })
  // A first month with under two columns would collide with the next label.
  if (months.length > 1 && months[1].week - months[0].week < 2) {
    months.shift()
    months[0].week = 0
  }

  return { weeks, months }
}

export function hasLiveTelemetry(c: AgentCharacter): boolean {
  return Boolean((c.stats.runs.known && c.activity.length > 0) || c.stats.facts.known)
}

export function buildAgentProfileData(
  c: AgentCharacter,
  sections: Section[],
  sampleMode: boolean,
): NormalizedAgentProfile {
  const slug = c.id.toLowerCase()
  const preset: PresetId = PRESET_BY_ID[slug] ?? 'summit'

  const realHarness = fieldFromSections(sections, 'Runtime', 'harness')
  const realHost = fieldFromSections(sections, 'Runtime', 'host')
  const realModel = fieldFromSections(sections, 'Runtime', 'model')
  const realSandbox = fieldFromSections(sections, 'Authority (ceiling)', 'sandbox')
  const realWrites = fieldFromSections(sections, 'Authority (ceiling)', 'write')

  const liveSkillsRaw =
    c.sections
      .find((s) => s.key === 'skills')
      ?.fields.flatMap((f) => parseListField(f.value)) ?? []
  const liveToolsRaw =
    c.sections
      .find((s) => s.key === 'tools')
      ?.fields.flatMap((f) => parseListField(f.value)) ?? []

  const host = sampleMode ? 'jumpbox.example.test' : (realHost ?? 'Unmeasured')
  const harnessShort = sampleMode ? 'HERMES' : (realHarness?.split(' ')[0]?.toUpperCase() ?? 'UNMEASURED')
  const primaryModelName = sampleMode ? 'Claude Sonnet 5.6' : (realModel ?? 'Unmeasured')
  const oidcPrincipal = `agent-${slug}`

  const connectedProviders: ConnectedProviderCard[] = [
    {
      id: 'prov-model',
      slot: 'MODEL',
      name: primaryModelName,
      subtitle: 'Medium Effort · Fallback Ready',
      brand: 'claude',
      secondaryBrand: 'gemini',
      status: 'active',
      targetTab: 'model',
      targetSub: 'routing',
      configure: {
        title: primaryModelName,
        category: 'Model · Routing',
        brand: 'claude',
        configKey: 'hermes.model.primary',
        configValue: 'claude-sonnet-5-6 (effort=medium)',
        summary: 'Primary synthesis and coding brain with ordered cross-family fallback to Gemini Helium Medium and OpenRouter Mercury 2.5.',
        details: [
          { label: 'Reasoning Effort', value: 'Medium' },
          { label: 'Fallback 1', value: 'Gemini Helium Medium' },
          { label: 'Fallback 2', value: 'OpenRouter Mercury 2.5' },
          { label: 'Prompt Cache', value: 'Warm · 74% hit ratio' },
        ],
        href: '/connect',
        hrefLabel: 'Open Model Providers',
      },
    },
    {
      id: 'prov-retrieval',
      slot: 'CONTEXT',
      name: 'Obsidian + ontology.json',
      subtitle: '62% Window · 80% Auto-Compact',
      brand: 'obsidian',
      secondaryBrand: 'postgres',
      status: 'active',
      targetTab: 'context',
      targetSub: 'retrieval',
      configure: {
        title: 'Context Retrieval & Ontology',
        category: 'Context · Retrieval',
        brand: 'obsidian',
        configKey: 'hermes.context.ontology',
        configValue: 'ontology.json + docs-vault + postgres-facts',
        summary: 'Grounds agent reasoning against canonical entity/predicate definitions, vault ADRs, and repository code graphs.',
        details: [
          { label: 'Working Window', value: '124k / 200k (62%)' },
          { label: 'Auto-Compact', value: '80% threshold · 6 tail turns' },
          { label: 'Cache TTL', value: '5m ephemeral · 74% hit' },
          { label: 'Ontology Scope', value: 'central-hub + hill90 entities' },
        ],
        href: '/facts',
        hrefLabel: 'Inspect Facts Graph',
      },
    },
    {
      id: 'prov-memory',
      slot: 'MEMORY',
      name: 'Qdrant Shared + FTS5',
      subtitle: '14 Learned Experiences · G4/G5',
      brand: 'postgres',
      secondaryBrand: 'obsidian',
      status: 'active',
      targetTab: 'memory',
      targetSub: 'memory',
      configure: {
        title: 'Pluggable Memory Providers',
        category: 'Harness · Memory',
        brand: 'obsidian',
        configKey: 'hermes.harness.memory',
        configValue: 'qdrant://memory.example.test + sqlite-fts5 + obsidian',
        summary: 'Combines shared vector recall, fast local SQLite FTS5 indexing, and Obsidian canonical notes with G4/G5 write gates.',
        details: [
          { label: 'Vector Store', value: 'Qdrant Shared (4,820 chunks)' },
          { label: 'Local Index', value: 'SQLite FTS5 (session lexical)' },
          { label: 'Gated Writes', value: '2 pending (G4/G5)' },
          { label: 'Distilled Lessons', value: '14 verified from CI/gates' },
        ],
        href: '/knowledge/memories',
        hrefLabel: 'Open Memories',
      },
    },
    {
      id: 'prov-runtime',
      slot: 'RUNTIME',
      name: 'Hermes · c1 Agent-Box',
      subtitle: `${host} · /tmp/wt-*`,
      brand: 'kubernetes',
      secondaryBrand: 'proxmox',
      status: 'active',
      targetTab: 'access',
      targetSub: 'runtime',
      configure: {
        title: 'Hermes Runtime & Compute',
        category: 'Harness · Runtime',
        brand: 'kubernetes',
        configKey: 'hermes.runtime.host',
        configValue: `${host} (c1 Agent-Box · 4 vCPU / 8 GiB)`,
        summary: 'Isolated git worktree execution on Proxmox/Kubernetes compute nodes with strict CPU, RAM, disk, and timeout envelopes.',
        details: [
          { label: 'Host', value: host },
          { label: 'Isolation', value: realSandbox && !sampleMode ? realSandbox : '/tmp/wt-* git worktree' },
          { label: 'Envelope', value: '4 vCPU · 8 GiB RAM · 20m timeout' },
          { label: 'Interactive Mode', value: 'Headless TTY + Browser CDP' },
        ],
        href: '/systems',
        hrefLabel: 'Open Systems',
      },
    },
    {
      id: 'prov-tools',
      slot: 'TOOLS',
      name: 'hub-mcp + 8 Connectors',
      subtitle: 'Pinned Schemas · GitHub · K8s',
      brand: 'github',
      secondaryBrand: 'docker',
      status: 'active',
      targetTab: 'connectors',
      targetSub: 'tools',
      configure: {
        title: 'MCP Servers & Connectors',
        category: 'Harness · Tools',
        brand: 'github',
        configKey: 'hermes.tools.mcp_servers',
        configValue: 'hub-mcp, chrome-live, microsoft-learn',
        summary: 'Schema-pinned MCP servers paired with scoped infrastructure connectors and CLI/Browser/LSP toolsets.',
        details: [
          { label: 'MCP Servers', value: 'hub-mcp · chrome-live · microsoft-learn' },
          { label: 'Connectors', value: '8 active (GitHub, Docker, K8s, Proxmox...)' },
          { label: 'Toolsets', value: 'CLI · Browser · LSP' },
          { label: 'Channels', value: 'Web · Rex · Kanban' },
        ],
        href: '/connect/extensions',
        hrefLabel: 'Manage Extensions',
      },
    },
    {
      id: 'prov-policies',
      slot: 'POLICIES',
      name: 'Keycloak + OpenBao',
      subtitle: `${oidcPrincipal} · $0.00 Cap`,
      brand: 'keycloak',
      secondaryBrand: 'openbao',
      status: 'enforced',
      targetTab: 'access',
      targetSub: 'policies',
      configure: {
        title: 'Identity, Secrets & Guardrails',
        category: 'Harness · Policies',
        brand: 'keycloak',
        configKey: 'hermes.policies.oidc_principal',
        configValue: `keycloak/lab:${oidcPrincipal} -> openbao/kv-scoped`,
        summary: 'Per-agent OIDC workload identity, ephemeral OpenBao secret leases, OPNsense/iron-proxy egress, and deterministic loop bounds.',
        details: [
          { label: 'OIDC Principal', value: `${oidcPrincipal} (realm: lab)` },
          { label: 'Secret Broker', value: 'OpenBao + Bitwarden refs (0 raw keys)' },
          { label: 'Egress Policy', value: 'OPNsense + iron-proxy (:443 private DNS)' },
          { label: 'Loop Bounds', value: '36 turns · 3 retries · 4 tool-loop stop' },
        ],
        href: '/connect/identity',
        hrefLabel: 'Identity & Policies',
      },
    },
  ]

  const allCollaborators: CollaboratorItem[] = [
    {
      id: 'orchestrator',
      name: 'Orchestrator',
      handle: '@orchestrator',
      role: 'Wave Planner & Context Compiler',
      direction: 'upstream',
      relation: 'Dispatches compiled briefs',
      preset: 'orbit',
      status: 'online',
      href: '/agents/orchestrator',
    },
    {
      id: 'reviewer',
      name: 'Reviewer',
      handle: '@reviewer',
      role: 'Cross-Family PASS/FAIL Verifier',
      direction: 'downstream',
      relation: 'Audits PRs before merge',
      preset: 'delta',
      status: 'online',
      href: '/agents/reviewer',
    },
    {
      id: 'operator',
      name: 'Operator',
      handle: '@operator',
      role: 'GitOps & Infrastructure Runner',
      direction: 'peer',
      relation: 'Promotes verified images',
      preset: 'grid',
      status: 'online',
      href: '/agents/operator',
    },
    {
      id: 'researcher',
      name: 'Researcher',
      handle: '@researcher',
      role: 'Primary-Source Spec Analyst',
      direction: 'peer',
      relation: 'Supplies ADR citations',
      preset: 'wave',
      status: 'idle',
      href: '/agents/researcher',
    },
  ]

  const collaborators = allCollaborators.filter((col) => col.id !== slug)

  const activeSteps: ActiveTaskStep[] = [
    { id: 'st-1', label: 'Lock single-word tab taxonomy', done: true, elapsed: '03:10' },
    { id: 'st-2', label: 'Normalize Hill90 / Hermes telemetry & sample data model', done: true, elapsed: '05:48' },
    { id: 'st-3', label: 'Render sticky tab bar, console cards & centered modals', done: true, elapsed: '07:21' },
    { id: 'st-4', label: 'Run tsc --noEmit and cross-family Reviewer PASS gate', done: false, active: true, elapsed: '02:23' },
  ]

  const activeWork: ActiveWorkItem = {
    id: 'task-w24-s1',
    code: 'W24-S1',
    title: 'Agent Profile Redesign',
    repo: 'central-hub-app',
    branch: 'feat/w24-s1-agent-profile',
    worktree: '/tmp/wt-ui-design/services/web',
    status: 'running',
    elapsed: '18m 42s',
    progressPct: Math.round((activeSteps.filter((st) => st.done).length / activeSteps.length) * 100),
    summary:
      'Replacing the temporary 5-style gallery on /agents/[agent] with the finalized LinkedIn-style profile structured strictly around single-word tabs.',
    steps: activeSteps,
    chatHref: '/chat',
    runsHref: '/runs',
  }

  const queue: QueueTaskItem[] = [
    {
      id: 'q-1',
      code: 'W24-S2',
      title: 'Wire live codexbar quota telemetry stream into Model -> Quota',
      repo: 'central-hub-app',
      priority: 'P1',
      blockedBy: ['W24-S1'],
      ontologyRef: 'ontology.json#QuotaPool',
      estimate: '25m',
    },
    {
      id: 'q-2',
      code: 'W24-S3',
      title: 'Expose G4/G5 pending memory write approvals inline on the Memory tab',
      repo: 'central-hub-app',
      priority: 'P2',
      blockedBy: ['W24-S1', 'hub-mcp#memory-gate'],
      ontologyRef: 'ontology.json#MemoryWriteGate',
      estimate: '40m',
    },
    {
      id: 'q-3',
      code: 'W24-S4',
      title: 'Pin microsoft-learn MCP schema hash in lab CI drift check',
      repo: 'central-hub',
      priority: 'P3',
      blockedBy: [],
      ontologyRef: 'ontology.json#McpServer',
      estimate: '15m',
    },
  ]

  const triggers: TriggerItem[] = [
    {
      id: 'trg-kanban',
      name: 'Kanban Ready-to-Build Dispatch',
      kind: 'kanban',
      schedule: 'on_label: ready:builder',
      condition: 'Compiled brief present + worktree slot free',
      enabled: true,
      lastFired: '18m ago',
      brand: 'github',
    },
    {
      id: 'trg-ci-fix',
      name: 'PR Check Failure Auto-Triage',
      kind: 'kanban',
      schedule: 'on_webhook: check_run.failed',
      condition: 'Author is @builder + retry count < 3',
      enabled: true,
      lastFired: '3h ago',
      brand: 'argocd',
    },
    {
      id: 'trg-nightly',
      name: 'Nightly Dependency & Drift Audit',
      kind: 'cron',
      schedule: '0 3 * * * (UTC)',
      condition: 'Run check_context_drift.py + tsc baseline',
      enabled: false,
      lastFired: '2d ago',
      brand: 'kubernetes',
    },
  ]

  const loops: LoopGraphItem[] = [
    {
      id: 'lp-pr-review',
      name: 'pr-review-loop',
      description: 'Implements slice in isolated worktree, runs local tsc/lint, and hands diff to cross-family Reviewer.',
      nodes: 7,
      maxTurns: 36,
      retryCap: 3,
      lastStatus: 'PASS',
      href: '/loops',
    },
    {
      id: 'lp-bugfix',
      name: 'bugfix-reproduce-loop',
      description: 'Writes failing reproduction test first, patches root cause, verifies green CI, and distills lesson.',
      nodes: 6,
      maxTurns: 28,
      retryCap: 3,
      lastStatus: 'PASS',
      href: '/loops',
    },
    {
      id: 'lp-zeroshot',
      name: 'zeroshot-loop',
      description: 'Single-pass scoped refactor or doc update with deterministic validation and zero intermediate chatter.',
      nodes: 4,
      maxTurns: 12,
      retryCap: 1,
      lastStatus: 'PASS',
      href: '/loops',
    },
    {
      id: 'lp-recovery',
      name: 'error-recovery',
      description: 'Triggered on tool-loop or build regression; snapshots state, rolls back dirty diff, and escalates.',
      nodes: 5,
      maxTurns: 10,
      retryCap: 2,
      lastStatus: 'IDLE',
      href: '/loops',
    },
  ]

  // runKey|title|repo|branch|trigger|loop|verdict|duration|tokens|model|receiptSha|when|brand
  const sampleRuns: RunHistoryItem[] = [
    '9042|Agent Profile Tab Taxonomy & Scoped CSS|central-hub-app|feat/w24-s1-agent-profile|ready:builder|pr-review-loop|PASS|01:44|48k|claude|a94f2c8d1e7b|14m ago|github',
    '9041|Console table sticky header fix|central-hub-app|feat/w24-s1-agent-profile|manual|zeroshot-loop|PASS|00:38|12k|claude|d17c4a90be52|41m ago|github',
    '9039|Quota pool label audit|central-hub-app|fix/quota-labels|check_run.failed|bugfix-reproduce-loop|PASS|01:57|39k|claude|0b6e93f1c7a8|1h ago|claude',
    '9037|Keycloak PKCE Static Client Hardening|central-hub|fix/keycloak-pkce|ready:builder|pr-review-loop|PASS|02:11|57k|claude|7c31b0f4a219|2h ago|keycloak',
    '9035|Loop receipt schema validation|central-hub-app|feat/receipt-schema|ready:builder|pr-review-loop|PASS|02:36|61k|gemini|91af0d27c3e4|3h ago|github',
    '9031|Ontology predicate drift check|central-hub|chore/ontology-drift|cron 03:00|zeroshot-loop|PASS|00:49|15k|vllm|c48d1b66a0f9|4h ago|postgres',
    '9029|Qdrant Compaction Threshold & Tail Protection|central-hub-app|feat/compaction-tail|ready:builder|pr-review-loop|PASS|01:28|34k|claude|5e10d9c83a44|5h ago|obsidian',
    '9027|MCP schema hash pin for hub-mcp|central-hub|chore/mcp-pin|manual|zeroshot-loop|PASS|00:42|11k|claude|3fa27c0e9d16|7h ago|github',
    '9024|Lease release on aborted loop|central-hub-app|fix/lease-release|check_run.failed|bugfix-reproduce-loop|PASS|02:58|66k|claude|e05b8a41f237|9h ago|github',
    '9022|ArgoCD diff summary in receipts|central-hub|feat/argocd-diff|ready:builder|pr-review-loop|PASS|01:33|41k|gemini|6d9c2e75ab10|12h ago|argocd',
    '9019|OPNsense Split-DNS Hostname Enforcement|central-hub|fix/split-dns|ready:builder|bugfix-reproduce-loop|FAIL|00:54|22k|claude|2b88e1f09c31|Yesterday|opnsense',
    '9016|Notebook index freshness badge|central-hub-app|feat/index-freshness|ready:builder|pr-review-loop|PASS|01:19|28k|claude|84b0f3d5c962|Yesterday|obsidian',
    '9012|Sandbox disk limit preflight|central-hub|chore/disk-preflight|manual|zeroshot-loop|PASS|00:57|14k|vllm|af3e61c08b47|2d ago|proxmox',
    '9008|Proxmox headroom probe retry|central-hub|fix/probe-retry|check_run.failed|error-recovery|PASS|02:04|45k|claude|19c7d4ea5f03|2d ago|proxmox',
  ].map((row) => {
    const [n, title, repo, branch, trigger, loop, verdict, duration, tokens, model, receiptSha, when, brand] = row.split('|')
    return {
      id: `r-${n}`,
      runKey: `loop-run:${n}`,
      title,
      repo,
      branch,
      trigger,
      loop,
      verdict: verdict as RunHistoryItem['verdict'],
      duration,
      tokens,
      model,
      receiptSha,
      when,
      brand,
      href: '/runs',
    }
  })

  const liveRuns: RunHistoryItem[] = c.activity
    .filter((a) => a.kind === 'run')
    .slice(0, 6)
    .map((a, idx) => {
      const derivedVerdict = inferRunVerdict(`${a.title} ${a.detail ?? ''}`)
      return {
        id: `live-run-${idx}`,
        runKey: `loop-run:live-${idx + 1}`,
        title: a.title,
        repo: 'central-hub-app',
        branch: '—',
        trigger: '—',
        loop: '—',
        tokens: '—',
        model: '—',
        verdict: derivedVerdict,
        duration: '—',
        receiptSha: '—',
        when: a.at,
        brand: 'github',
        href: a.href ?? '/runs',
      }
    })

  const runs = sampleMode ? sampleRuns : liveRuns

  const modelRouting: ModelRoutingData = {
    primary: {
      name: primaryModelName,
      brand: 'claude',
      effort: 'Medium',
      modelId: 'anthropic/claude-sonnet-5-6',
      cacheWarm: true,
    },
    fallbacks: [
      {
        order: 1,
        name: 'Gemini Helium Medium',
        brand: 'gemini',
        role: 'Primary Cross-Family Failover',
        modelId: 'google/gemini-helium-medium',
      },
      {
        order: 2,
        name: 'OpenRouter Mercury 2.5',
        brand: 'openrouter',
        role: 'Open-Weight Spillover',
        modelId: 'openrouter/mercury-2.5',
      },
    ],
    auxiliary: {
      name: 'palapllm01 Local System-1',
      brand: 'vllm',
      purpose: 'Context compaction, diff classification & task decomposition',
      modelId: 'vllm/qwen-3-32b-instruct@llm.example.test',
    },
  }

  const modelProviders: ModelProviderItem[] = [
    {
      id: 'mp-claude',
      name: 'Claude OAuth Pool',
      brand: 'claude',
      endpoint: 'cli://claude-code (OAuth)',
      latencyMs: 640,
      health: 'healthy',
      authMode: 'Consumer CLI Session',
      href: '/connect',
    },
    {
      id: 'mp-gemini',
      name: 'Antigravity Gemini',
      brand: 'gemini',
      endpoint: 'agy://gemini-helium',
      latencyMs: 520,
      health: 'healthy',
      authMode: 'Antigravity OAuth',
      href: '/connect',
    },
    {
      id: 'mp-codex',
      name: 'Codex Verifier Pool',
      brand: 'codex',
      endpoint: 'cli://codex (read-only)',
      latencyMs: 710,
      health: 'standby',
      authMode: 'Consumer CLI Session',
      href: '/connect',
    },
    {
      id: 'mp-openrouter',
      name: 'OpenRouter Open-Weight',
      brand: 'openrouter',
      endpoint: 'https://openrouter.ai/api/v1',
      latencyMs: 490,
      health: 'healthy',
      authMode: 'OpenBao Lease (System-1 Only)',
      href: '/connect',
    },
    {
      id: 'mp-vllm',
      name: 'palapllm01 Local vLLM',
      brand: 'vllm',
      endpoint: 'https://llm.example.test/v1',
      latencyMs: 185,
      health: 'healthy',
      authMode: 'Private Tailscale :443',
      href: '/connect',
    },
  ]

  // Parts are disjoint: 0.30 + 0.84 + 0.16 + 0.22 = 1.52M and 2.03 + 5.79 + 1.12 + 1.46 = 10.40M.
  const window24h = tokenWindow(0.3, 0.84, 0.16, 0.22)
  const modelUsage: TokenUsageData = {
    window24h,
    window7d: tokenWindow(2.03, 5.79, 1.12, 1.46),
    promptCacheHitPct: window24h.cacheHitPct,
    callsPerHour: 18,
    callsHourly24h: [6, 4, 3, 2, 2, 5, 9, 14, 22, 27, 31, 24, 19, 26, 38, 44, 36, 29, 33, 41, 30, 23, 21, 18],
    callsAnomalyThreshold: 60,
    tokensPerVerifiedPr: '42k tok/PR',
  }

  // time|model key|run|uncached in|cached in|output|latency ms|status
  const callModels: Record<string, [string, string]> = {
    claude: [primaryModelName, 'claude'],
    gemini: ['Gemini Helium Medium', 'gemini'],
    mercury: ['OpenRouter Mercury 2.5', 'openrouter'],
    codex: ['Codex Verifier', 'codex'],
    vllm: ['Qwen 3 32B (local)', 'vllm'],
  }
  const modelCalls: ModelCallItem[] = [
    '14:52:08|claude|9042|2140|18400|1210|4120|OK',
    '14:51:31|claude|9042|1880|18400|640|2980|OK',
    '14:50:47|vllm|9042|3020|0|280|610|OK',
    '14:49:12|codex|9042|9400|2100|720|7340|OK',
    '14:47:55|claude|9042|4260|16800|2350|8910|RETRY',
    '14:44:03|claude|9041|1120|17200|410|2210|OK',
    '14:21:40|gemini|9041|5300|9100|880|3150|FALLBACK',
    '13:58:19|claude|9039|2760|19100|1540|5020|OK',
    '13:56:02|claude|9039|1990|19100|930|3660|OK',
    '12:40:27|claude|9037|6120|15300|2870|11240|OK',
    '12:38:51|mercury|9037|2210|0|190|940|FALLBACK',
    '11:49:05|gemini|9035|7480|11800|1980|5730|OK',
    '11:47:33|claude|9035|3340|17600|1420|4870|RETRY',
    '10:52:14|vllm|9031|4110|0|520|880|OK',
  ].map((row, i) => {
    const [time, key, run, uncached, cached, output, latency, status] = row.split('|')
    return {
      id: `call-${i}`,
      time,
      model: callModels[key][0],
      brand: callModels[key][1],
      runKey: `loop-run:${run}`,
      uncachedIn: Number(uncached),
      cachedIn: Number(cached),
      output: Number(output),
      latencyMs: Number(latency),
      status: status as ModelCallItem['status'],
    }
  })

  const quotaPools: QuotaPoolItem[] = [
    {
      id: 'qp-claude',
      name: 'Claude Pro',
      brand: 'claude',
      window5hPct: 92,
      window5hReset: 'resets in 2h 14m',
      weeklyPct: 86,
      weeklyReset: 'resets Sun 00:00 UTC',
      tier: 'Official CLI Subscription',
    },
    {
      id: 'qp-gemini',
      name: 'Antigravity Gemini',
      brand: 'gemini',
      window5hPct: 96,
      window5hReset: 'resets in 3h 40m',
      weeklyPct: 94,
      weeklyReset: 'resets Mon 00:00 UTC',
      tier: 'Antigravity Pool',
    },
    {
      id: 'qp-openrouter',
      name: 'OpenRouter',
      brand: 'openrouter',
      window5hPct: 99,
      window5hReset: 'rolling 60m',
      weeklyPct: 97,
      weeklyReset: 'open-weight free tier',
      tier: 'System-1 / Embeddings Only',
    },
    {
      id: 'qp-gpu',
      name: 'palapllm01 $0 GPU',
      brand: 'vllm',
      window5hPct: 100,
      window5hReset: 'unlimited local',
      weeklyPct: 100,
      weeklyReset: '24/7 local VRAM',
      tier: '$0.00 Local Inference',
    },
  ]

  const contextPrompts: ContextPromptsData = {
    soulTitle: 'Builder Role Contract (SOUL)',
    versionHash: 'sha256:8f2e41c9d03b',
    summary:
      'Principal implementation agent operating strictly inside isolated /tmp/wt-* git worktrees with deterministic verification gates, FOSS-only standards, and zero production drift.',
    standingRules: [
      'NEVER mutate live main checkouts; always operate inside isolated /tmp/wt-* worktrees.',
      'Enforce strict FOSS-only tooling (STD-0006) and private *.example.test DNS hostnames (STD-0007).',
      'Run deterministic verification (tsc, lint, build) outside the build turn before Reviewer handoff.',
      'Zero raw secrets, tokens, or private keys in logs, diffs, or agent output.',
    ],
    constraints: [
      '$0.00 hard spend cap — pause and escalate to the owner before any paid action.',
      'Cross-family PASS/FAIL verification required before direct squash-merge.',
      'Max 2 polish iterations per eval/UI track; record verdict and stop cleanly.',
    ],
  }

  const md = (...lines: string[]) => lines.join('\n')
  const bullets = (items: string[]) => items.map((item) => `- ${item}`)
  const instructionFiles: InstructionFile[] = [
    {
      id: 'soul',
      name: 'SOUL.md',
      path: '~/.hermes/SOUL.md',
      size: '2.2 KB',
      hash: 'sha256:8f2e41c9',
      content: md(
        `# ${contextPrompts.soulTitle}`,
        '',
        '## Persona',
        contextPrompts.summary,
        '',
        '## Core contract',
        ...bullets(contextPrompts.standingRules),
        '',
        '## Hard constraints',
        ...bullets(contextPrompts.constraints),
      ),
    },
    {
      id: 'agents',
      name: 'AGENTS.md',
      path: 'central-hub-app/AGENTS.md',
      size: '3.3 KB',
      hash: 'sha256:4c91a0e2',
      content: md(
        '# Agent rules for this repository',
        '',
        '## Build and worktree',
        '- Branch and pull request; never push to main.',
        '- Each service builds and tests from its own folder and has its own CI job.',
        '- Free and open-source parts only; versions pinned and at least 14 days old.',
        '',
        '## Verification',
        '- Merge only green, independently verified pull requests by direct squash-merge.',
        "- A spec's acceptance line names the test that proves it.",
        '- This repository is public: no secrets, hostnames or personal details.',
      ),
    },
    {
      id: 'user',
      name: 'USER.md',
      path: '~/.hermes/memories/USER.md',
      size: '1.8 KB',
      hash: 'sha256:7d3b15f0',
      content: md(
        '# Operator preferences',
        '',
        '- Natural language only: the operator does not write code or YAML.',
        '- Visual first: show the state before explaining it.',
        '- Free and open-source software only.',
        '- Zero raw IP addresses; use private DNS names.',
      ),
    },
    {
      id: 'system',
      name: 'System Prompt',
      path: sampleMode ? 'compiled prefix · 18.4k tokens' : 'compiled prefix · unmeasured',
      size: sampleMode ? '18.4k tokens' : 'Unmeasured',
      hash: '5m ephemeral cache',
      content: md(
        '# Compiled prefix (preview)',
        '',
        '[1] SOUL.md      persona, core contract, hard constraints',
        '[2] AGENTS.md    repository build, worktree and verification rules',
        '[3] USER.md      operator preferences',
        '[4] Active skill headers:',
        '    tdd · spec-driven-development · prompt-context-compiler · pr-review · honesty-gate',
        '',
        'Order is fixed so the prefix stays cacheable; task and tool output follow it.',
      ),
    },
  ]

  const retrievalSources: RetrievalSourceItem[] = [
    {
      id: 'ret-ontology',
      name: 'ontology.json Entity Graph',
      kind: 'Ontology',
      brand: 'postgres',
      scope: 'Entities, predicates, task blocked_by & RBAC ceilings',
      freshness: 'Synced 4m ago',
      entitiesCount: sampleMode ? '184 entities · 612 edges' : 'Unmeasured',
      href: '/facts',
    },
    {
      id: 'ret-obsidian',
      name: 'Obsidian Agent Notebook',
      kind: 'Vault',
      brand: 'obsidian',
      scope: '01-notes/01h-handbook, 01r-research, 03-areas',
      freshness: 'Indexed 11m ago',
      entitiesCount: '412 canonical notes',
      href: '/knowledge/memories',
    },
    {
      id: 'ret-github',
      name: 'Central Hub Repositories',
      kind: 'Repository',
      brand: 'github',
      scope: 'central-hub ADRs (D-0006..D-0046) & central-hub-app',
      freshness: 'Live worktree HEAD',
      entitiesCount: '2 repos · 46 ADRs',
      href: '/connect/extensions',
    },
  ]

  const contextWindowItems: ContextWindowItem[] = [
    { id: 'cw-soul', source: 'SOUL & Standing Rules', type: 'system', brand: 'claude', tokensK: 12, turnAdded: '0', pinned: true, prunable: false },
    { id: 'cw-onto', source: 'ontology.json Entity Graph', type: 'retrieval', brand: 'postgres', tokensK: 24, turnAdded: '1', pinned: false, prunable: false },
    { id: 'cw-notes', source: 'Obsidian Canonical Notes', type: 'retrieval', brand: 'obsidian', tokensK: 22, turnAdded: '2', pinned: false, prunable: true },
    { id: 'cw-diffs', source: 'Repo Diffs & File Reads', type: 'tool-output', brand: 'github', tokensK: 18, turnAdded: '5', pinned: false, prunable: true },
    { id: 'cw-logs', source: 'Terminal & Test Logs', type: 'tool-output', brand: 'docker', tokensK: 30, turnAdded: '8', pinned: false, prunable: true },
    { id: 'cw-tail', source: 'Protected Conversation Tail', type: 'conversation', brand: 'claude', tokensK: 18, turnAdded: '9–14', pinned: false, prunable: false },
  ]
  const maxK = 200
  const autoCompactThresholdPct = 80
  const usedK = contextWindowItems.reduce((sum, item) => sum + item.tokensK, 0)

  const compaction: CompactionConfigData = {
    usedPct: Math.round((usedK / maxK) * 100),
    usedTokens: `${usedK}k`,
    maxTokens: `${maxK}k`,
    usedK,
    maxK,
    freeK: maxK - usedK,
    untilCompactK: (maxK * autoCompactThresholdPct) / 100 - usedK,
    autoCompactThresholdPct,
    toolOutputPruning: 'Proactive > 6 KB tool output trim after 3 turns',
    protectedTailTurns: 6,
    strategy: 'Pinned SOUL + ontology header + System-1 rolling summary',
  }

  const cache: PromptCacheData = {
    ttl: '5m ephemeral (auto-renewed on active loop)',
    hitRatioPct: 74,
    savedTokens24h: '844k tokens saved',
    pinnedPrefixTokens: '18.4k static prefix',
    status: 'warm',
  }

  const toolCatalog = buildToolCatalog()
  const toolsOn = (server: string) => toolCatalog.filter((t) => t.server === server).length

  const mcpServers: McpServerItem[] = [
    {
      id: 'mcp-hub',
      name: 'hub-mcp',
      brand: 'keycloak',
      schemaHash: 'sha256:4d19a7e2c801',
      toolCount: toolsOn('hub-mcp'),
      transport: 'Streamable HTTP · PKCE',
      status: 'pinned',
      href: '/connect/extensions',
    },
    {
      id: 'mcp-chrome',
      name: 'chrome-live',
      brand: 'google',
      schemaHash: 'sha256:9b02f1c6e340',
      toolCount: toolsOn('chrome-live'),
      transport: 'Local CDP Bridge',
      status: 'pinned',
      href: '/connect/extensions',
    },
    {
      id: 'mcp-mslearn',
      name: 'microsoft-learn',
      brand: 'entra',
      schemaHash: 'sha256:3a7c88d5b912',
      toolCount: toolsOn('microsoft-learn'),
      transport: 'HTTPS Read-Only',
      status: 'connected',
      href: '/connect/extensions',
    },
  ]

  const sampleConnectors: ConnectorToolItem[] = [
    {
      id: 'cn-github',
      name: 'GitHub',
      brand: 'github',
      category: 'VCS & PRs',
      scope: 'worktree + PR open/check',
      configKey: 'connectors.github',
      detail: 'Scoped GitHub App token for PR creation, CI check watches, and review comments.',
      href: '/connect/extensions',
    },
    {
      id: 'cn-docker',
      name: 'Docker',
      brand: 'docker',
      category: 'Containers',
      scope: 'sandbox buildx + smoke',
      configKey: 'connectors.docker',
      detail: 'Builds multi-arch container images and runs isolated verification containers.',
      href: '/connect/extensions',
    },
    {
      id: 'cn-k8s',
      name: 'Kubernetes',
      brand: 'kubernetes',
      category: 'Orchestration',
      scope: 'c1 read-only + diff',
      configKey: 'connectors.kubernetes',
      detail: 'Inspects pod health and events on c1 cluster; direct prod mutations denied.',
      href: '/systems',
    },
    {
      id: 'cn-proxmox',
      name: 'Proxmox',
      brand: 'proxmox',
      category: 'Hypervisor',
      scope: 'RAM/disk pre-flight probe',
      configKey: 'connectors.proxmox',
      detail: 'Verifies host memory and disk headroom before enabling workloads.',
      href: '/systems',
    },
    {
      id: 'cn-postgres',
      name: 'Postgres',
      brand: 'postgres',
      category: 'Database',
      scope: 'staging read-only',
      configKey: 'connectors.postgres',
      detail: 'Schema introspection and EXPLAIN queries on staging; production DDL blocked.',
      href: '/facts',
    },
    {
      id: 'cn-argocd',
      name: 'ArgoCD',
      brand: 'argocd',
      category: 'GitOps',
      scope: 'sync diff + health',
      configKey: 'connectors.argocd',
      detail: 'Reads GitOps manifest diffs and application sync state.',
      href: '/systems',
    },
    {
      id: 'cn-keycloak',
      name: 'Keycloak',
      brand: 'keycloak',
      category: 'Identity',
      scope: 'OIDC workload login',
      configKey: 'connectors.keycloak',
      detail: 'Per-agent OIDC client with PKCE; no shared user credentials.',
      href: '/connect/identity',
    },
    {
      id: 'cn-openbao',
      name: 'OpenBao',
      brand: 'openbao',
      category: 'Secrets',
      scope: 'short-lived leases',
      configKey: 'connectors.openbao',
      detail: 'Issues scoped, expiring secret leases; raw keys are never printed.',
      href: '/connect/identity',
    },
  ]

  const connectors: ConnectorToolItem[] =
    !sampleMode && liveToolsRaw.length > 0
      ? liveToolsRaw.slice(0, 8).map((name, idx) => {
          const fb = sampleConnectors[idx % sampleConnectors.length]
          return {
            id: `live-cn-${idx}`,
            name,
            brand: fb.brand,
            category: 'Sheet Tool',
            scope: 'sheet-declared',
            configKey: `sheet.tools[${idx}]`,
            detail: `${name} declared in the agent sheet.`,
            href: '/connect/extensions',
          }
        })
      : sampleConnectors

  const toolsets: ToolsetItem[] = [
    { id: 'ts-cli', name: 'Shell & Git CLI', kind: 'CLI', scope: 'Scoped /tmp/wt-* sandbox', status: 'active' },
    { id: 'ts-browser', name: 'Headless Chrome CDP', kind: 'Browser', scope: 'UI layout & contrast audit', status: 'ready' },
    { id: 'ts-lsp', name: 'TypeScript & Go LSP', kind: 'LSP', scope: 'Live type diagnostics & symbols', status: 'active' },
  ]

  const channels: ChannelItem[] = [
    {
      id: 'ch-web',
      name: 'Central Hub Web',
      kind: 'Web',
      brand: 'claude',
      status: 'connected',
      detail: 'Interactive chat and live artifact streaming on /chat.',
      href: '/chat',
    },
    {
      id: 'ch-rex',
      name: 'Rex Terminal Bus',
      kind: 'Rex',
      brand: 'tailscale',
      status: 'connected',
      detail: 'Multiplexed remote terminal session on jumpbox.example.test.',
      href: '/systems',
    },
    {
      id: 'ch-kanban',
      name: 'Kanban Dispatch',
      kind: 'Kanban',
      brand: 'argocd',
      status: 'listening',
      detail: 'Receives wave briefs and emits PR verification receipts.',
      href: '/loops',
    },
  ]

  const memoryProviders: MemoryProviderItem[] = [
    {
      id: 'mem-qdrant',
      name: 'Qdrant Shared',
      brand: 'postgres',
      scope: 'Long-Term',
      records: '4,820 vectors',
      status: 'active',
      detail: 'Cross-agent semantic recall of verified run lessons and architecture decisions.',
      href: '/knowledge/memories',
    },
    {
      id: 'mem-sqlite',
      name: 'SQLite FTS5',
      brand: 'docker',
      scope: 'Short-Term',
      records: '312 session entries',
      status: 'active',
      detail: 'Zero-latency local lexical index for current wave symbols, errors, and diffs.',
      href: '/knowledge/memories',
    },
    {
      id: 'mem-obsidian',
      name: 'Obsidian Vault',
      brand: 'obsidian',
      scope: 'Canonical',
      records: '412 handbook notes',
      status: 'synced',
      detail: 'Authoritative owner-approved handbook and research notes in docs-vault.',
      href: '/knowledge/memories',
    },
  ]

  const experiences: LearnedExperienceItem[] = [
    {
      id: 'exp-1',
      title: 'Scope profile stylesheets with dedicated apg-* prefix',
      source: 'CI Gate · PR 418',
      reinforcedCount: 3,
      summary: 'Prevents legacy global app.css rules from colliding with responsive flex/grid layouts.',
      brand: 'obsidian',
      href: '/knowledge/memories',
    },
    {
      id: 'exp-2',
      title: 'Enforce explicit white ink on emerald primary buttons',
      source: 'Visual Audit · PR 415',
      reinforcedCount: 2,
      summary: 'Eliminates inherited accent link color causing low-contrast green-on-green CTA text.',
      brand: 'claude',
      href: '/knowledge/memories',
    },
    {
      id: 'exp-3',
      title: 'Probe Proxmox RAM and disk headroom before container builds',
      source: 'Pre-Flight Gate · Run 9011',
      reinforcedCount: 5,
      summary: 'Prevents OOM kills when scheduling parallel Next.js and container build tasks.',
      brand: 'proxmox',
      href: '/knowledge/memories',
    },
  ]

  const gatedWrites: GatedMemoryWrite[] = [
    {
      id: 'gw-1',
      gate: 'G4',
      target: 'Obsidian · 01h-handbook/ui-craft.md',
      summary: 'Append sticky single-word tab navigation invariant from arXiv:2608.21156v2.',
      status: 'pending',
    },
    {
      id: 'gw-2',
      gate: 'G5',
      target: 'Qdrant Shared · policy-memory',
      summary: 'Promote OPNsense split-DNS verification checklist to global agent recall.',
      status: 'pending',
    },
  ]

  const sampleSkills: SkillItem[] = [
    {
      id: 'sk-tdd',
      icon: 'flask',
      name: 'tdd',
      repo: 'jonhill90/skills',
      commitSha: 'c4f92a1',
      loadRatePct: 94,
      followRatePct: 91,
      usesCount: 24,
      category: 'Engineering',
      detail: 'Writes failing reproduction tests before implementing fixes and validates green delta.',
      href: '/connect/extensions',
    },
    {
      id: 'sk-sdd',
      icon: 'file-code',
      name: 'spec-driven-development',
      repo: 'jonhill90/skills',
      commitSha: 'c4f92a1',
      loadRatePct: 98,
      followRatePct: 96,
      usesCount: 41,
      category: 'Architecture',
      detail: 'Grounds every UI and API slice against canonical ADRs and acceptance criteria.',
      href: '/connect/extensions',
    },
    {
      id: 'sk-pcc',
      icon: 'layers',
      name: 'prompt-context-compiler',
      repo: 'jonhill90/skills',
      commitSha: 'c4f92a1',
      loadRatePct: 89,
      followRatePct: 93,
      usesCount: 29,
      category: 'Orchestration',
      detail: 'Compiles dependency-checked briefs with explicit verification gates and model routing.',
      href: '/connect/extensions',
    },
    {
      id: 'sk-pr',
      icon: 'git-pr',
      name: 'pr-review',
      repo: 'jonhill90/skills',
      commitSha: 'c4f92a1',
      loadRatePct: 92,
      followRatePct: 95,
      usesCount: 38,
      category: 'Quality',
      detail: 'Produces crisp diff audits, flags security regressions, and verifies CI receipts.',
      href: '/connect/extensions',
    },
    {
      id: 'sk-honesty',
      icon: 'shield',
      name: 'honesty-gate',
      repo: 'jonhill90/skills',
      commitSha: 'c4f92a1',
      loadRatePct: 100,
      followRatePct: 99,
      usesCount: 54,
      category: 'Verification',
      detail: 'Tags every claim with live evidence; blocks unverified "done" declarations.',
      href: '/connect/extensions',
    },
  ]

  const declaredSkills: SkillItem[] =
    !sampleMode && liveSkillsRaw.length > 0
      ? liveSkillsRaw.slice(0, 6).map((name, idx) => ({
          id: `live-sk-${idx}`,
          icon: 'sparkles' as const,
          name,
          repo: 'agent-sheet',
          commitSha: 'pinned',
          loadRatePct: 90,
          followRatePct: 92,
          usesCount: 0,
          category: 'Capability',
          detail: `${name} declared in the agent capability sheet.`,
          href: '/connect/extensions',
        }))
      : sampleSkills

  const skills: SkillItem[] = declaredSkills.map((skill, index) => ({
    ...skill,
    equipped: declaredSkills !== sampleSkills || skill.id !== 'sk-pcc',
    available: true,
    evaluated: declaredSkills === sampleSkills && skill.id !== 'sk-pcc',
    tokenOverhead: declaredSkills === sampleSkills ? (240 + index * 60) + ' tokens' : 'Unmeasured',
    permissionDiff: declaredSkills !== sampleSkills ? 'Unknown' : skill.id === 'sk-pr' ? 'Read pull requests' : 'No additional permissions',
    sha256Short: declaredSkills === sampleSkills
      ? ['c051dc72b951', 'bc617f8aa223', '198f021ecd13', '256cce608abb', 'b45637c8162d'][index]
      : 'Unavailable',
  }))

  const runtime: RuntimeConfigData = {
    harness: sampleMode ? 'Hermes' : (realHarness ?? 'Hermes'),
    harnessOptions: ['Hermes', 'Claude Code', 'Antigravity', 'Codex'],
    host,
    computeNodes: [
      { name: host, brand: 'tailscale', role: 'Primary Jumpbox & Worktree Host', state: 'online' },
      { name: 'c1 K8s Agent-Box', brand: 'kubernetes', role: 'Ephemeral Sandbox Pod', state: 'online' },
      { name: 'Proxmox VE Node', brand: 'proxmox', role: 'Hypervisor & Capacity Probe', state: 'online' },
      { name: 'Docker Buildx', brand: 'docker', role: 'Isolated Image & Smoke Runner', state: 'idle' },
    ],
    isolation: realSandbox && !sampleMode ? realSandbox : 'Isolated /tmp/wt-* git worktree (main read-only)',
    envelope: {
      cpu: '4 vCPU',
      ram: '8 GiB RAM',
      disk: '24 GiB ephemeral',
      timeout: '20m hard cap',
    },
    interactiveMode: 'Headless TTY · Optional Chrome CDP / VNC Bridge',
    href: '/systems',
  }

  const policies: PoliciesData = {
    oidcPrincipal,
    oidcRealm: 'keycloak/lab (PKCE · static client)',
    secretRefs: [
      { name: 'kv/agents/builder/github-app', vault: 'OpenBao', brand: 'openbao', lease: '15m dynamic lease' },
      { name: 'kv/agents/builder/openrouter-s1', vault: 'OpenBao', brand: 'openbao', lease: '1h scoped lease' },
      { name: 'bw://hill90/ci-readonly-ref', vault: 'Bitwarden', brand: 'keycloak', lease: 'ref-only · 0 raw keys' },
    ],
    egressPolicy: {
      firewall: 'OPNsense Narrow-Port ACL',
      proxy: 'iron-proxy TLS Inspection',
      allowedPorts: 'tcp:443 (*.example.test, github.com) + :53 Split DNS',
      dnsMode: 'Private Unbound DNS only (0 raw IPs)',
    },
    guardrails: [
      {
        id: 'gr-read',
        label: 'READ WORKSPACE REPOS',
        verdict: 'ALLOW',
        scope: 'central-hub, central-hub-app, docs-vault',
        brand: 'github',
        detail: 'Read access to authorized repositories and canonical ADRs.',
      },
      {
        id: 'gr-write',
        label: 'WORKTREE COMMIT & PR',
        verdict: 'ALLOW',
        scope: realWrites && !sampleMode ? realWrites : '/tmp/wt-* branches only',
        brand: 'kubernetes',
        detail: 'Edits and commits allowed strictly inside ephemeral worktrees.',
      },
      {
        id: 'gr-prod',
        label: 'PROD MUTATION & SECRETS',
        verdict: 'DENY',
        scope: 'c1 cluster apply / raw secret print',
        brand: 'openbao',
        detail: 'Direct production changes and raw secret reads are hard-blocked.',
      },
      {
        id: 'gr-spend',
        label: 'SPEND > $0 / OAUTH LOGIN',
        verdict: 'GATE',
        scope: 'Owner explicit approval required',
        brand: 'keycloak',
        detail: 'Paid API spend, billing toggles, or OAuth logins pause for human approval.',
      },
    ],
    loopBounds: {
      maxTurns: 36,
      retryCap: 3,
      toolLoopHardStop: 4,
    },
    identityHref: '/connect/identity',
    guardrailsHref: '/connect/guardrails',
  }

  const poolRow = (
    order: string,
    role: string,
    model: string,
    effort: string,
    providerId: string,
  ): RoutingPoolRow => {
    const prov = modelProviders.find((p) => p.id === providerId)!
    return {
      id: providerId,
      order,
      role,
      model,
      brand: prov.brand,
      effort,
      endpoint: prov.endpoint,
      latencyMs: prov.latencyMs,
      health: prov.health,
    }
  }
  const routingPool: RoutingPoolRow[] = [
    poolRow('1', 'Primary', modelRouting.primary.name, `${modelRouting.primary.effort} effort`, 'mp-claude'),
    poolRow('2', 'Fallback', modelRouting.fallbacks[0].name, 'Cross-family', 'mp-gemini'),
    poolRow('3', 'Fallback', modelRouting.fallbacks[1].name, 'Open-weight', 'mp-openrouter'),
    poolRow('—', 'Verifier', 'Codex Verifier', 'Read-only', 'mp-codex'),
    poolRow('—', 'Auxiliary', modelRouting.auxiliary.name, 'Local System-1', 'mp-vllm'),
  ]

  const skillUses = skills.reduce((sum, sk) => sum + sk.usesCount, 0)
  const followAvg = Math.round(skills.reduce((sum, sk) => sum + sk.followRatePct, 0) / Math.max(1, skills.length))
  const profileStats: ProfileStats = sampleMode
    ? {
        prsShipped: { value: 142, delta: '+18 this week' },
        ciPassRate: { value: 98.4, sub: 'verified runs' },
        tokens7d: { value: '10.4M', delta: '-6% vs prev 7d' },
        avgTokPerPr: { value: '42k', delta: '-9% tok/PR' },
        cacheHitPct: { value: 74, sub: '844k saved 24h' },
        skillUsesTotal: { value: skillUses, sub: `${followAvg}% avg follow` },
        activeStreakDays: 14,
      }
    : {
        prsShipped: { value: c.stats.runs.known ? Number(c.stats.runs.value) || 0 : 0, delta: c.stats.runs.known ? 'live count' : 'Unmeasured' },
        ciPassRate: { value: null, sub: 'Unmeasured' },
        tokens7d: { value: 'Unmeasured', delta: 'no telemetry yet' },
        avgTokPerPr: { value: 'Unmeasured', delta: 'no telemetry yet' },
        cacheHitPct: { value: 0, sub: 'Unmeasured' },
        skillUsesTotal: { value: skillUses, sub: skillUses > 0 ? `${followAvg}% avg follow` : 'Unmeasured' },
        activeStreakDays: 0,
      }
  const modelMix: ModelMixItem[] = [
    { id: 'claude', name: 'Claude Sonnet 5.6', brand: 'claude', pct: 64, tokens7d: '6.66M', color: 'rgb(82 163 39)' },
    { id: 'gemini', name: 'Gemini Helium Medium', brand: 'gemini', pct: 18, tokens7d: '1.87M', color: 'rgb(56 189 248)' },
    { id: 'local', name: 'palapllm01 Local GPU', brand: 'vllm', pct: 12, tokens7d: '1.25M', color: 'rgb(168 85 247)' },
    { id: 'openrouter', name: 'OpenRouter Mercury 2.5', brand: 'openrouter', pct: 6, tokens7d: '0.62M', color: 'rgb(245 158 11)' },
  ]
  const contributionWeeks = buildContributions(profileStats.prsShipped.value, 18, profileStats.activeStreakDays)

  // Gallery fixtures describe the profile UI. They do not grant access or run probes.
  const builder = slug === 'builder'
  const reviewer = slug === 'reviewer'
  const coordinator = slug === 'orchestrator' || slug === 'neon'
  const linked = slug === 'hermes' || slug === 'assistant'
  const originLens: AgentIdentityData['originLens'] =
    builder ? 'Anthropic Claude' : reviewer ? 'OpenAI Codex' : coordinator ? 'Google agy' :
    linked ? 'Hermes' : slug === 'operator' ? 'OpenClaw' : slug === 'auditor' ? 'Paperclip' :
    slug === 'researcher' ? 'Microsoft Foundry' : 'Central Hub Native'
  const owner = c.owner && c.owner !== 'unknown' ? c.owner : 'Owner · Central Hub Platform'
  const identity: AgentIdentityData = {
    immutableId: c.id, slug, aliases: ['@' + slug, oidcPrincipal], originLens,
    managementMode: linked ? 'linked-synced' : slug === 'auditor' ? 'observed-only' : 'hub-managed',
    stateMode: reviewer ? 'stateless' : coordinator || linked ? 'persistent' : 'session-stateful',
    envRing: coordinator ? 'staging' : 'lab', sandbox: true,
    sponsor: { name: owner, role: 'Platform owner', escalationSink: 'Approvals inbox' },
    authMode: linked ? 'Delegated OBO' : 'Autonomous',
    loginHealth: linked
      ? { account: oidcPrincipal, status: 'expiring', expiresIn: '35m', warning: 'Renew before the next session' }
      : { account: oidcPrincipal, status: 'healthy', expiresIn: '6h' },
    gitIdentity: {
      author: c.name, email: slug + '@agents.example.org', signingKeyRef: 'signing/' + slug,
      pushRepos: builder ? [activeWork.repo] : [], protectedBranches: ['main'],
    },
    a2aVersion: '0.3.0', selfNamingEnabled: linked, soulGate: linked ? 'proposed-pr-pending' : 'human-approved',
  }

  const lanes: ParallelLaneItem[] = (builder ? [activeWork, ...queue.slice(0, 2)] : [activeWork]).map(
    (task, index) => ({
      id: slug + '-' + task.id, label: 'Lane ' + (index + 1), code: task.code, title: task.title,
      host, runtimeBackend: runtime.harness, paneOrContainer: slug + '/pane-' + (index + 1),
      worktree: index ? '/tmp/wt-' + task.code.toLowerCase() : activeWork.worktree,
      status: index === 2 ? 'blocked' : index === 1 ? 'idle' : reviewer ? 'verifying' : 'working',
      stepText: 'blockedBy' in task ? 'Waiting for ' + task.blockedBy.join(', ') :
        reviewer ? 'Verify the profile contract' : activeSteps.find(step => step.active)?.label ?? task.title,
      progressPct: index ? 0 : activeWork.progressPct, contextFillPct: [64, 8, 12][index],
      compactions: !index && builder ? 1 : 0,
      touchedFiles: builder && !index ? ['AgentProfileData.ts'] : [],
      locks: builder && !index ? [activeWork.branch] : [],
      deadEnds: index === 2 ? ['Direct memory writes require approval'] : [],
    }),
  )
  const chat: AgentChatData = {
    directThreads: lanes.map(lane => ({
      id: 'thread-' + lane.id, title: lane.title, laneId: lane.id, updatedAt: '14:32', preview: lane.stepText,
      messages: [
        { id: lane.id + '-q', sender: 'operator', time: '14:31', text: 'What is the current step?' },
        { id: lane.id + '-a', sender: 'agent', time: '14:32', text: lane.stepText, toolTag: 'Work status' },
      ],
    })),
    chatApps: channels.map(channel => ({
      id: channel.id, name: channel.name, brand: channel.brand, route: channel.href, allowFrom: owner,
      requireMention: channel.kind !== 'Web', toolsetScope: reviewer ? 'Read only' : 'Assigned tasks',
      quietHours: '22:00–07:00 UTC', botLoopGuard: true,
      deliveryStatus: channel.status === 'connected' ? 'connected' : 'muted', failedDeliveries24h: 0,
    })),
  }
  const screen: AgentScreenData = {
    feeds: lanes.map((lane, index) => ({
      id: 'feed-' + lane.id, laneId: lane.id, label: lane.label, host, target: lane.paneOrContainer,
      status: index === 2 ? 'unavailable' : index ? 'idle' : 'live',
      controlMode: builder && !index ? 'takeover-ready' : 'view-only',
      ...(index === 2 ? { mode: 'vnc' as const, vncResolution: '1440×900', vncNote: 'Desktop suspended' }
        : index ? { mode: 'browser' as const, browserUrl: '/agents/' + slug, browserTitle: c.name, browserNotes: lane.stepText }
        : { mode: 'terminal' as const, terminalLines: ['$ pwd', lane.worktree, lane.stepText] }),
    })),
  }

  const experience: AgentExperienceData = sampleMode
    ? {
        projects: [{
          id: activeWork.repo, name: 'Central Hub', repo: activeWork.repo, role: reviewer ? 'Verifier' : c.name,
          activeRange: 'Dec 2026 – present', prsMerged: builder ? 18 : 0, systemsTouched: ['Web', 'CI'],
          summary: activeWork.summary, brand: 'github',
        }],
        skillsDistilled: skills.map((skill, index) => ({
          id: skill.id, name: skill.name, originRun: sampleRuns[index].runKey,
          status: skill.evaluated ? 'promoted' : 'proposed', equipped: !!skill.equipped,
          available: !!skill.available, evaluated: !!skill.evaluated, usesCount: skill.usesCount, summary: skill.detail,
        })),
        boxScore: [
          { taskClass: reviewer ? 'Review' : 'Profile changes', claimedDone: 100, verifiedDone: 96,
            firstPassCiPct: 91, sampleSize: 100, verifierPassPct: 96, honestyGateCatches: 4 },
          { taskClass: 'Migration', claimedDone: 9, verifiedDone: 8, firstPassCiPct: null,
            sampleSize: 9, verifierPassPct: null, honestyGateCatches: 1 },
        ],
        multiplier: { humanMinutes7d: 360, aiMinutes7d: 120, factorLabel: '3×', tasksCompleted7d: builder ? 18 : 12 },
        antiResume: [{ id: 'ci', failureMode: 'Treating skipped tests as passing', hardExclusion: true,
          counterCheck: 'Compare executed tests against the required suite' }],
        peerReviews: [{ id: 'review-1', reviewer: reviewer ? 'Builder' : 'Reviewer',
          reviewerFamily: reviewer ? 'Anthropic Claude' : 'OpenAI Codex', verdict: sampleRuns[0].verdict === 'PASS' ? 'PASS' : 'FLAG',
          artifactRef: sampleRuns[0].href, when: sampleRuns[0].when, note: sampleRuns[0].title }],
      }
    : {
        projects: [],
        skillsDistilled: liveSkillsRaw.length > 0
          ? skills.map((skill) => ({
              id: skill.id, name: skill.name, originRun: 'Unmeasured',
              status: skill.evaluated ? 'promoted' : 'proposed', equipped: !!skill.equipped,
              available: !!skill.available, evaluated: !!skill.evaluated, usesCount: skill.usesCount, summary: skill.detail,
            }))
          : [],
        boxScore: [],
        multiplier: { humanMinutes7d: 0, aiMinutes7d: 0, factorLabel: 'Unmeasured', tasksCompleted7d: 0 },
        antiResume: [],
        peerReviews: [],
      }
  const org: AgentOrgData = {
    reportsTo: coordinator || linked ? { name: owner, role: identity.sponsor.role, kind: 'human' }
      : { name: 'Orchestrator', role: 'Task coordinator', kind: 'agent' },
    peers: collaborators.filter(peer => peer.direction === 'peer'),
    directReports: coordinator ? [
      { id: 'builder', name: 'Builder', role: 'Implementation', maxDepth: 1, attenuation: 'Feature branches only' },
      { id: 'reviewer', name: 'Reviewer', role: 'Verification', maxDepth: 1, attenuation: 'Read only' },
    ] : [],
    inboundCallers: [
      { caller: owner, entryMode: 'Direct chat', status: 'allow' },
      { caller: 'External agents', entryMode: 'Delegation', status: 'deny' },
    ],
    outboundAcl: coordinator ? [{ target: 'Builder', mode: 'async-delegate', attenuation: 'Single worktree' }]
      : [{ target: 'Hub catalog', mode: 'sync-tool', attenuation: 'Read only' }],
    delegationContract: { inputFloor: ['Scope', 'Acceptance test'], outputShape: 'Verdict and test output',
      safeMaxFiles: builder ? 3 : 0, stuckBreaker: 'Escalate after two failed attempts' },
    approvalsInbox: sampleMode
      ? [{ id: 'approval-1', action: 'Promote memory', target: 'Shared notebook', risk: 'med',
          age: '6m', ttl: '30m', timeoutPolicy: 'park' }]
      : [],
  }

  const servedModel = sampleMode && coordinator ? modelRouting.fallbacks[0].name : primaryModelName
  const modelOps: AgentModelOpsData = {
    actuallyServed: {
      configuredModel: primaryModelName, servedModel, servedContextK: sampleMode ? 128 : 0,
      matched: sampleMode && servedModel === primaryModelName,
      note: !sampleMode ? 'Serving unverified. Showing configured model.' :
        coordinator ? 'Sample fallback after quota limit' : 'Sample route matched',
    },
    auxiliarySlots: [
      { slot: 'Embeddings', model: 'BGE Small', brand: 'vllm', providerLane: 'Local GPU',
        dimensionLock: '384 dimensions', status: 'active' },
      { slot: 'Summary', model: modelRouting.fallbacks[0].name, brand: modelRouting.fallbacks[0].brand,
        providerLane: 'Fallback', status: 'standby' },
    ],
    localGpu: { host: 'gpu.example.test', loadedModel: 'BGE Small', vramUsedGb: 2, vramTotalGb: 24,
      keepAlive: '15m', queueDepth: builder ? 2 : 0, evictionPriority: 'Low' },
    costTyping: { billedUsd: null, localZeroCalls: 12, subscriptionCalls: 88, unpricedNote: 'Subscription rate unavailable' },
    spendWalletTier: coordinator ? 'L2' : reviewer ? 'L0' : 'L1',
  }
  const styleVoice: AgentStyleVoiceData = {
    tone: reviewer ? 'Analytical' : 'Direct', verbosity: reviewer ? 'Concise' : 'Moderate',
    formatRules: [reviewer ? 'Lead with verdict' : 'Lead with outcome', 'Cite test output'],
    bannedPhrases: ['Guaranteed safe', 'Obviously'],
    interimUpdates: { showReasoning: false, toolProgress: true, interimMessages: !reviewer },
    voice: { sttEngine: 'Whisper', sttWer: 'Unmeasured', ttsEngine: 'Piper',
      voiceId: 'en_US-lessac-medium', duplexMode: linked ? 'Full duplex' : 'Push to talk' },
  }
  const governance: AgentGovernanceData = {
    standingRulesWithProvenance: [
      { id: 'branch', rule: 'Protect main', author: owner, date: '2026-12-07' },
      { id: 'review', rule: 'Require independent review', author: owner, date: '2026-12-12', replaces: 'Self-review' },
    ],
    reachabilityMatrix: sampleMode
      ? [
          { target: activeWork.repo, kind: 'Repository', access: builder ? 'W' : 'R', verifyReach: 'E2E', lastProbed: '4m ago' },
          { target: 'c1-gateway', kind: 'Gateway', access: 'R', verifyReach: 'Probe', lastProbed: '8m ago' },
          { target: 'Production', kind: 'Deployment', access: 'None', verifyReach: 'Blind', lastProbed: 'Never' },
        ]
      : [],
    clearance: { maxRead: 'Internal', maxEmit: 'Public', taintPolicy: 'Block internal excerpts until reviewed' },
    egressAllowlist: sampleMode
      ? [
          { host: 'c1-gateway', ports: '443', via: 'HTTPS', hits24h: 88, deniedHits24h: 1 },
          { host: modelOps.localGpu.host, ports: '443', via: 'HTTPS', hits24h: 12, deniedHits24h: 0 },
        ]
      : [],
    preflightChecks: sampleMode
      ? [
          { id: 'gateway', label: 'Gateway', status: 'pass', latencyMs: 24, detail: 'Sample probe succeeded' },
          { id: 'login', label: 'Login', status: linked ? 'warn' : 'pass', latencyMs: 12, detail: identity.loginHealth.status },
          { id: 'deploy', label: 'Deployment', status: 'untested', latencyMs: null, detail: 'Outside assigned scope' },
        ]
      : [
          { id: 'gateway', label: 'Gateway', status: 'untested', latencyMs: null, detail: 'Unmeasured' },
          { id: 'login', label: 'Login', status: 'untested', latencyMs: null, detail: 'Unmeasured' },
          { id: 'deploy', label: 'Deployment', status: 'untested', latencyMs: null, detail: 'Unmeasured' },
        ],
    effectiveConfig: [
      { field: 'Protected branch', value: 'main', sourceLayer: 'org', drift: 'synced' },
      { field: 'Runtime model', value: servedModel, sourceLayer: 'runtime',
        drift: servedModel === primaryModelName ? 'synced' : 'drifted' },
      { field: 'Update frequency', value: '5m', sourceLayer: 'env', drift: 'drifted' },
    ],
    changeHistory: sampleMode
      ? [
          { id: 'updates', when: '2h ago', actor: 'agent', target: 'Update frequency', summary: 'Reduced interval from 10m to 5m', reversible: true },
          { id: 'policy', when: '2d ago', actor: 'operator', target: 'Branch policy', summary: 'Protected main', reversible: false },
        ]
      : [],
  }

  return {
    identity, lanes, chat, screen, experience, org, modelOps, styleVoice, governance,
    id: c.id,
    profileStats,
    modelMix,
    contributionWeeks,
    name: c.name,
    handle: `@${slug}`,
    role: slug === 'builder' ? 'Principal Implementation Agent' : 'Autonomous Specialist Agent',
    headline: `${c.name} · ${runtime.harness} · Isolated Worktree Engineer`,
    purpose:
      c.purpose && c.purpose !== 'unknown'
        ? c.purpose
        : 'Ships verified code, infrastructure manifests, and UI systems inside isolated git worktrees with deterministic CI gates and zero production drift.',
    owner,
    preset,
    status: 'ready',
    harnessShort,
    host,
    stats: {
      runsCount: sampleMode ? 142 : c.stats.runs.known ? Number(c.stats.runs.value) || 0 : 0,
      ciPassRate: sampleMode ? 98.4 : null,
      tokensPerRun: '42k tok/run',
      // Headroom left in the tightest 5h pool.
      poolHeadroomPct: Math.min(...quotaPools.map((p) => p.window5hPct)),
    },
    connectedProviders,
    collaborators,
    work: {
      active: activeWork,
      queue,
      triggers,
      loops,
      runs,
    },
    model: {
      routing: modelRouting,
      providers: modelProviders,
      routingPool,
      calls: modelCalls,
      usage: modelUsage,
      quota: {
        pools: quotaPools,
        spendCap: '$0.00',
        currentSpend: '$0.00',
      },
    },
    context: {
      prompts: contextPrompts,
      retrieval: retrievalSources,
      compaction,
      cache,
      contextWindowItems,
      instructionFiles,
    },
    harness: {
      toolCatalog,
      mcpServers,
      connectors,
      toolsets,
      channels,
      memoryProviders,
      experiences,
      gatedWrites,
      skills,
      runtime,
      policies,
    },
  }
}

export interface RoleKpi {
  label: string
  value: string
  sub: string
  /** The detail view a click opens. */
  modal: 'active' | 'runs' | 'quota' | 'policies' | 'team' | 'routing' | 'memory' | 'triggers' | 'skills' | 'usage'
  /** 0 to 100, for a KPI that is a share of something: drawn as a 4px bar. */
  pct?: number
  warn?: boolean
}

export type KpiRole = 'builder' | 'reviewer' | 'persistent'

/** Which KPI set an agent gets: by how it holds state, not by its name. */
export function kpiRole(profile: NormalizedAgentProfile): KpiRole {
  const mode = profile.identity.stateMode
  return mode === 'stateless' ? 'reviewer' : mode === 'persistent' ? 'persistent' : 'builder'
}

const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0)
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)

function median(ns: number[]): number | null {
  if (!ns.length) return null
  const s = [...ns].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return Math.round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2)
}

/** The six Overview KPIs for this agent's role, each read from the profile's own fields. */
export function roleKpis(profile: NormalizedAgentProfile): RoleKpi[] {
  const { experience, governance, identity, lanes, model, harness, work, org } = profile
  const headroom = profile.stats.poolHeadroomPct
  const pool: RoleKpi = { label: 'Quota Pool Headroom', value: `${headroom}%`, sub: 'tightest 5h pool', modal: 'quota', pct: headroom, warn: headroom < 20 }
  const role = kpiRole(profile)

  if (role === 'reviewer') {
    const review = experience.boxScore.find((b) => b.taskClass === 'Review')
    const catches = sum(experience.boxScore.map((b) => b.honestyGateCatches))
    const latency = median(model.calls.map((c) => c.latencyMs))
    const reach = governance.reachabilityMatrix
    const e2e = reach.filter((t) => t.verifyReach === 'E2E').length
    const agreement = review?.verifierPassPct ?? null
    return [
      { label: 'Reviews Completed', value: review ? String(review.verifiedDone) : 'unknown', sub: review ? `of ${review.claimedDone} claimed` : 'no review record', modal: 'runs' },
      { label: 'Bugs/P1s Caught', value: String(catches), sub: 'honesty-gate catches', modal: 'runs' },
      { label: 'First-Pass Agreement', value: agreement === null ? 'unknown' : `${agreement}%`, sub: 'verifier pass rate', modal: 'runs', pct: agreement ?? undefined },
      { label: 'Median Latency', value: latency === null ? 'unknown' : `${latency} ms`, sub: `${model.calls.length} recent model calls`, modal: 'usage' },
      { label: 'Verifier Reach', value: `${e2e}/${reach.length}`, sub: 'targets checked end to end', modal: 'policies', pct: share(e2e, reach.length) },
      { label: 'Spend', value: model.quota.currentSpend, sub: `cap ${model.quota.spendCap}`, modal: 'quota' },
    ]
  }

  if (role === 'persistent') {
    const channels = harness.channels
    const connected = channels.filter((c) => c.status === 'connected').length
    const memory = harness.memoryProviders
    const healthy = memory.filter((m) => m.status === 'active' || m.status === 'synced').length
    const routines = work.triggers.filter((t) => t.enabled).length
    const distilled = experience.skillsDistilled
    const promoted = distilled.filter((s) => s.status === 'promoted').length
    return [
      { label: 'Connected Channels', value: `${connected}/${channels.length}`, sub: `${channels.length - connected} listening only`, modal: 'triggers', pct: share(connected, channels.length) },
      { label: 'Memory Providers Healthy', value: `${healthy}/${memory.length}`, sub: 'active or synced', modal: 'memory', pct: share(healthy, memory.length), warn: healthy < memory.length },
      { label: 'Active Routines', value: String(routines), sub: `of ${work.triggers.length} triggers`, modal: 'triggers' },
      { label: 'Distilled Skills', value: String(distilled.length), sub: `${promoted} promoted`, modal: 'skills' },
      pool,
      { label: '7d Multiplier', value: experience.multiplier.factorLabel, sub: `${experience.multiplier.tasksCompleted7d} tasks`, modal: 'runs' },
    ]
  }

  const busy = lanes.filter((l) => l.status === 'working' || l.status === 'verifying').length
  const blocked = lanes.filter((l) => l.status === 'blocked').length
  const context = 100 - Math.max(0, ...lanes.map((l) => l.contextFillPct))
  const checks = governance.preflightChecks
  const passed = checks.filter((c) => c.status === 'pass').length
  const login = identity.loginHealth
  const asks = org.approvalsInbox.length
  return [
    { label: 'Active Lanes', value: `${busy}/${lanes.length}`, sub: blocked ? `${blocked} blocked` : 'none blocked', modal: 'active', warn: blocked > 0 },
    { label: 'Verified PRs (7d)', value: String(sum(experience.projects.map((p) => p.prsMerged))), sub: 'merged with receipts', modal: 'runs' },
    { label: 'Context Headroom', value: `${context}%`, sub: 'fullest lane', modal: 'active', pct: context, warn: context < 20 },
    pool,
    { label: 'Preflight / Login', value: `${passed}/${checks.length}`, sub: `login ${login.status} · ${login.expiresIn}`, modal: 'policies', warn: passed < checks.length || login.status !== 'healthy' },
    { label: 'Unanswered Approvals', value: String(asks), sub: asks ? `oldest ${org.approvalsInbox[0].age}` : 'inbox clear', modal: 'team', warn: asks > 0 },
  ]
}
