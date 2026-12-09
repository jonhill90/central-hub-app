// Portable strict-FOSS AgentProfile v1 contract (composable Agent Profile & Tool Access).
// Synthesized from live Central Hub Agent Comparison Run (Hermes Agent + Paperclip + Central Hub spec 0030).
// Plain engineering terminology, zero proprietary lock-in: exports cleanly to JSON, Markdown, and JSONL.

export type AgentRole = 'Researcher' | 'Builder' | 'Verifier' | 'Knowledge Steward'

export type KnowledgeMethod =
  | 'fact-graph'
  | 'obsidian-vault'
  | 'hybrid-bm25-vector-rag'
  | 'episodic-skills'

export type HubMcpTool =
  | 'hub_orient'
  | 'graph_stats'
  | 'graph_query'
  | 'facts_neighbors'
  | 'facts_path'
  | 'facts_contradictions'
  | 'ontology_read'
  | 'notebook_search'
  | 'notebook_read'
  | 'rag_search'
  | 'github_read'
  | 'c1_read'
  | 'loop_graphs'
  | 'loop_runs'
  | 'loop_run_detail'
  | 'gateway_policy_status'
  | 'work_get'
  | 'work_comment'
  | 'facts_assert'

export interface AgentSkillSlot {
  id: string
  version: number
  tokenCostEst: number
  provenance: string
}

export interface AgentProfileV1 {
  schemaVersion: 'agent-profile/v1'
  id: string
  name: string
  revision: number
  license: 'Apache-2.0'
  identity: {
    role: AgentRole
    secondaryRoles: AgentRole[]
    summary: string
    mission: string
    color: string
  }
  budgets: {
    contextBudgetTokens: number
    reasoningEffort: 'low' | 'medium' | 'high'
    verificationRigor: 'citations' | 'receipts' | 'independent'
    tokenThrift: 'balanced' | 'aggressive'
    maxTokensPerTask: number
    maxToolCalls: number
    dailyGatedWriteCap: number
    deadlineMs: number
  }
  model: {
    tier: 'fast' | 'balanced' | 'deep'
    binding: string
    fallbackPolicy: 'deny-proprietary' | 'omniroute-approved'
  }
  capabilities: {
    skills: AgentSkillSlot[]
    mcp: {
      server: 'hub-mcp'
      read: HubMcpTool[]
      approvalGated: HubMcpTool[]
    }
  }
  knowledge: {
    primary: KnowledgeMethod
    fallback: KnowledgeMethod[]
    snapshot: 'pin-at-launch'
    topK: number
    requireEvidence: true
    staleEvidence: 'label-and-recheck'
    writeback: 'none' | 'propose-only'
  }
  guardrails: {
    mode: 'read-only' | 'approval-gated-writes' | 'sandbox'
    defaultDeny: true
    approval: 'human-bound-to-payload'
    sandbox: {
      required: boolean
      target: 'none' | 'ephemeral-lab'
      network: 'deny' | 'allowlist'
      productionMounts: false
    }
    execution: {
      reviewer: string | null
      approver: string | null
      watchdog: string | null
    }
    denyResources: string[]
    maxConcurrentTasks: 1
    independentVerifier: boolean
  }
}

export interface KnowledgeBenchmarkTest {
  id: string
  name: string
  task: string
  goldEvidence: string
  status: 'not_tested' | 'running' | 'measured'
  results: Record<
    KnowledgeMethod,
    {
      precisionAt5: string
      hallucinationRate: string
      tokensPerAnswer: string
      medianLatencyMs: string
    }
  >
}

export const KNOWLEDGE_METHODS: {
  id: KnowledgeMethod
  label: string
  stack: string
  strength: string
  exitArtifact: string
}[] = [
  {
    id: 'fact-graph',
    label: 'Fact Graph',
    stack: 'PostgreSQL (887 active facts · 229 entities)',
    strength: 'Exact entity hops, contradictions, temporal truth',
    exitArtifact: 'SQL dump + JSONL',
  },
  {
    id: 'obsidian-vault',
    label: 'Markdown Vault',
    stack: 'Git Markdown + YAML frontmatter',
    strength: 'Human-readable atomic notes, ADRs, exact git SHAs',
    exitArtifact: 'Plain .md files',
  },
  {
    id: 'hybrid-bm25-vector-rag',
    label: 'Hybrid BM25 + Vector RAG',
    stack: 'SQLite FTS5 + pgvector (FOSS)',
    strength: 'Paraphrased policy & semantic discovery',
    exitArtifact: 'SQL + source corpus',
  },
  {
    id: 'episodic-skills',
    label: 'Episodic Skills',
    stack: 'Versioned SKILL.md + run receipts',
    strength: 'Repeatable procedural recovery & low-token execution',
    exitArtifact: 'Git SKILL.md files',
  },
]

export const STARTER_AGENT_PROFILES: AgentProfileV1[] = [
  {
    schemaVersion: 'agent-profile/v1',
    id: 'agent-researcher',
    name: 'Researcher',
    revision: 1,
    license: 'Apache-2.0',
    identity: {
      role: 'Researcher',
      secondaryRoles: [],
      summary: 'Read-only discovery & citation verification',
      mission: 'Inspect repos, live c1/VPS state, and vault facts with zero mutations.',
      color: 'var(--info)',
    },
    budgets: {
      contextBudgetTokens: 24576,
      reasoningEffort: 'medium',
      verificationRigor: 'citations',
      tokenThrift: 'aggressive',
      maxTokensPerTask: 32000,
      maxToolCalls: 18,
      dailyGatedWriteCap: 0,
      deadlineMs: 120000,
    },
    model: {
      tier: 'fast',
      binding: 'fast-tier / omniroute-fast',
      fallbackPolicy: 'omniroute-approved',
    },
    capabilities: {
      skills: [
        { id: 'central-hub-orientation', version: 1, tokenCostEst: 420, provenance: 'skills/central-hub' },
        { id: 'graph-engineering-audit', version: 1, tokenCostEst: 610, provenance: 'skills/central-hub' },
      ],
      mcp: {
        server: 'hub-mcp',
        read: ['hub_orient', 'graph_stats', 'graph_query', 'facts_neighbors', 'notebook_search', 'notebook_read', 'rag_search', 'c1_read'],
        approvalGated: [],
      },
    },
    knowledge: {
      primary: 'fact-graph',
      fallback: ['hybrid-bm25-vector-rag', 'obsidian-vault'],
      snapshot: 'pin-at-launch',
      topK: 5,
      requireEvidence: true,
      staleEvidence: 'label-and-recheck',
      writeback: 'none',
    },
    guardrails: {
      mode: 'read-only',
      defaultDeny: true,
      approval: 'human-bound-to-payload',
      sandbox: { required: false, target: 'none', network: 'deny', productionMounts: false },
      execution: { reviewer: 'Verifier', approver: null, watchdog: 'budget-cap' },
      denyResources: ['secrets', 'c1:write', 'protected-repo:pull-request-create'],
      maxConcurrentTasks: 1,
      independentVerifier: false,
    },
  },
  {
    schemaVersion: 'agent-profile/v1',
    id: 'agent-builder',
    name: 'Builder',
    revision: 1,
    license: 'Apache-2.0',
    identity: {
      role: 'Builder',
      secondaryRoles: ['Researcher'],
      summary: 'Isolated sandbox implementer & test runner',
      mission: 'Implement vertical slices in ephemeral worktrees, run external done gates, and hand raw diffs to Verifier.',
      color: 'var(--warn)',
    },
    budgets: {
      contextBudgetTokens: 65536,
      reasoningEffort: 'high',
      verificationRigor: 'receipts',
      tokenThrift: 'balanced',
      maxTokensPerTask: 96000,
      maxToolCalls: 40,
      dailyGatedWriteCap: 3,
      deadlineMs: 300000,
    },
    model: {
      tier: 'deep',
      binding: 'deep-tier / codex-builder',
      fallbackPolicy: 'omniroute-approved',
    },
    capabilities: {
      skills: [
        { id: 'central-hub-orientation', version: 1, tokenCostEst: 420, provenance: 'skills/central-hub' },
        { id: 'done-gate-receipts', version: 1, tokenCostEst: 380, provenance: 'central-hub/docs/standards' },
      ],
      mcp: {
        server: 'hub-mcp',
        read: ['hub_orient', 'loop_graphs', 'loop_runs', 'github_read', 'work_get', 'ontology_read'],
        approvalGated: ['work_comment'],
      },
    },
    knowledge: {
      primary: 'episodic-skills',
      fallback: ['obsidian-vault', 'fact-graph'],
      snapshot: 'pin-at-launch',
      topK: 6,
      requireEvidence: true,
      staleEvidence: 'label-and-recheck',
      writeback: 'propose-only',
    },
    guardrails: {
      mode: 'sandbox',
      defaultDeny: true,
      approval: 'human-bound-to-payload',
      sandbox: { required: true, target: 'ephemeral-lab', network: 'deny', productionMounts: false },
      execution: { reviewer: 'Verifier', approver: 'Owner', watchdog: 'done-gate-script' },
      denyResources: ['secrets', 'c1:write', 'protected-repo:pull-request-create'],
      maxConcurrentTasks: 1,
      independentVerifier: true,
    },
  },
  {
    schemaVersion: 'agent-profile/v1',
    id: 'agent-verifier',
    name: 'Verifier',
    revision: 1,
    license: 'Apache-2.0',
    identity: {
      role: 'Verifier',
      secondaryRoles: [],
      summary: 'Independent Auditor & PASS/FAIL reviewer',
      mission: 'Audit raw diffs, enforce STD-0006 FOSS rules, verify live proofs against claims, and flag drift.',
      color: 'var(--danger)',
    },
    budgets: {
      contextBudgetTokens: 32768,
      reasoningEffort: 'high',
      verificationRigor: 'independent',
      tokenThrift: 'aggressive',
      maxTokensPerTask: 36000,
      maxToolCalls: 14,
      dailyGatedWriteCap: 0,
      deadlineMs: 120000,
    },
    model: {
      tier: 'deep',
      binding: 'verifier-tier / codex-verifier',
      fallbackPolicy: 'omniroute-approved',
    },
    capabilities: {
      skills: [
        { id: 'graph-engineering-audit', version: 1, tokenCostEst: 610, provenance: 'skills/central-hub' },
        { id: 'std-0006-foss-gate', version: 1, tokenCostEst: 290, provenance: 'central-hub/docs/standards' },
      ],
      mcp: {
        server: 'hub-mcp',
        read: ['hub_orient', 'facts_contradictions', 'facts_path', 'loop_run_detail', 'gateway_policy_status', 'github_read', 'c1_read'],
        approvalGated: [],
      },
    },
    knowledge: {
      primary: 'fact-graph',
      fallback: ['obsidian-vault'],
      snapshot: 'pin-at-launch',
      topK: 8,
      requireEvidence: true,
      staleEvidence: 'label-and-recheck',
      writeback: 'none',
    },
    guardrails: {
      mode: 'read-only',
      defaultDeny: true,
      approval: 'human-bound-to-payload',
      sandbox: { required: false, target: 'none', network: 'deny', productionMounts: false },
      execution: { reviewer: null, approver: 'Owner', watchdog: 'contradiction-check' },
      denyResources: ['secrets', 'c1:write', 'protected-repo:pull-request-create'],
      maxConcurrentTasks: 1,
      independentVerifier: true,
    },
  },
  {
    schemaVersion: 'agent-profile/v1',
    id: 'agent-knowledge-steward',
    name: 'Knowledge Steward',
    revision: 1,
    license: 'Apache-2.0',
    identity: {
      role: 'Knowledge Steward',
      secondaryRoles: [],
      summary: 'Vault curator & ontology fact maintainer',
      mission: 'Distill verified runs into minted vault notes, sync area maps, and propose ontology-checked facts.',
      color: 'var(--accent)',
    },
    budgets: {
      contextBudgetTokens: 16384,
      reasoningEffort: 'medium',
      verificationRigor: 'receipts',
      tokenThrift: 'aggressive',
      maxTokensPerTask: 24000,
      maxToolCalls: 16,
      dailyGatedWriteCap: 3,
      deadlineMs: 180000,
    },
    model: {
      tier: 'balanced',
      binding: 'balanced-tier / hermes-steward',
      fallbackPolicy: 'omniroute-approved',
    },
    capabilities: {
      skills: [
        { id: 'knowledge-vault-hygiene', version: 1, tokenCostEst: 480, provenance: 'skills/central-hub' },
      ],
      mcp: {
        server: 'hub-mcp',
        read: ['hub_orient', 'ontology_read', 'notebook_search', 'notebook_read', 'graph_query', 'work_get'],
        approvalGated: ['facts_assert', 'work_comment'],
      },
    },
    knowledge: {
      primary: 'obsidian-vault',
      fallback: ['fact-graph'],
      snapshot: 'pin-at-launch',
      topK: 5,
      requireEvidence: true,
      staleEvidence: 'label-and-recheck',
      writeback: 'propose-only',
    },
    guardrails: {
      mode: 'approval-gated-writes',
      defaultDeny: true,
      approval: 'human-bound-to-payload',
      sandbox: { required: false, target: 'none', network: 'deny', productionMounts: false },
      execution: { reviewer: 'org-check CI', approver: 'Owner', watchdog: 'note-id-minter' },
      denyResources: ['secrets', 'c1:write', 'protected-repo:pull-request-create'],
      maxConcurrentTasks: 1,
      independentVerifier: true,
    },
  },
]

export interface KnowledgeMethodSummary {
  method: KnowledgeMethod
  label: string
  status: 'measured' | 'not_tested'
  recallAt5: number | null
  mrr: number | null
  inGraphMrr?: number | null
  latencyMs: number | null
  tokensPerQuery: number | null
  abstentionRate: number | null
  note: string
}

export const KNOWLEDGE_BENCHMARK_SUMMARY: KnowledgeMethodSummary[] = [
  {
    method: 'fact-graph',
    label: 'Fact Graph',
    status: 'measured',
    recallAt5: 0.125,
    mrr: 0.2,
    inGraphMrr: 0.8,
    latencyMs: 253,
    tokensPerQuery: 4252,
    abstentionRate: 1.0,
    note: '5/5 in-graph oracle hit (100% ceiling); 5.3x leaner than hybrid; 0/30 repo docs ingested into public.facts, schema split with ontology',
  },
  {
    method: 'obsidian-vault',
    label: 'Markdown Vault',
    status: 'measured',
    recallAt5: 0.688,
    mrr: 0.813,
    latencyMs: 1815,
    tokensPerQuery: 119641,
    abstentionRate: 0.75,
    note: 'Full corpus (3,495 files, 13,190 edges); highest recall, largest token footprint',
  },
  {
    method: 'hybrid-bm25-vector-rag',
    label: 'BM25+Graph',
    status: 'measured',
    recallAt5: 0.542,
    mrr: 0.745,
    latencyMs: 53,
    tokensPerQuery: 22722,
    abstentionRate: 1.0,
    note: 'SQLite FTS5 + link graph + IDF abstention gate; 100% abstention (4/4)',
  },
  {
    method: 'episodic-skills',
    label: 'Episodic Skills',
    status: 'not_tested',
    recallAt5: null,
    mrr: null,
    latencyMs: null,
    tokensPerQuery: null,
    abstentionRate: null,
    note: 'not tested',
  },
]

const UNRUN = {
  precisionAt5: 'not tested',
  hallucinationRate: 'not tested',
  tokensPerAnswer: 'not tested',
  medianLatencyMs: 'not tested',
}

export const KNOWLEDGE_PROVE_IT_MATRIX: KnowledgeBenchmarkTest[] = [
  {
    id: 'KT-01',
    name: 'Temporal Truth',
    task: 'Answer status as-of a timestamp; distinguish live notebook HEAD from imported graph SHA.',
    goldEvidence: 'Frozen graph snapshots, git commits, run receipts',
    status: 'measured',
    results: {
      'fact-graph': {
        precisionAt5: 'R@5 0.29 / MRR 0.30 (3/8 in-graph)',
        hallucinationRate: 'abstention 100% (4/4)',
        tokensPerAnswer: '4,252 tok avg',
        medianLatencyMs: '253 ms',
      },
      'obsidian-vault': {
        precisionAt5: 'R@5 0.79 / MRR 0.88',
        hallucinationRate: 'abstention 75%',
        tokensPerAnswer: '~120k tok',
        medianLatencyMs: '1815 ms',
      },
      'hybrid-bm25-vector-rag': {
        precisionAt5: 'R@5 0.75 / MRR 0.81',
        hallucinationRate: 'abstention 100%',
        tokensPerAnswer: '~23k tok',
        medianLatencyMs: '53 ms',
      },
      'episodic-skills': UNRUN,
    },
  },
  {
    id: 'KT-02',
    name: 'Dependency Reasoning',
    task: 'Trace multi-hop service/VPS/c1 dependencies and reject unsupported edges.',
    goldEvidence: 'Reviewed edge list with evidence per hop',
    status: 'measured',
    results: {
      'fact-graph': {
        precisionAt5: 'R@5 0.08 / MRR 0.25 (1/12 in-graph)',
        hallucinationRate: 'abstention 100% (4/4)',
        tokensPerAnswer: '4,252 tok avg',
        medianLatencyMs: '253 ms',
      },
      'obsidian-vault': {
        precisionAt5: 'R@5 0.67 / MRR 0.88',
        hallucinationRate: 'abstention 75%',
        tokensPerAnswer: '~120k tok',
        medianLatencyMs: '1815 ms',
      },
      'hybrid-bm25-vector-rag': {
        precisionAt5: 'R@5 0.50 / MRR 0.83',
        hallucinationRate: 'abstention 100%',
        tokensPerAnswer: '~23k tok',
        medianLatencyMs: '53 ms',
      },
      'episodic-skills': UNRUN,
    },
  },
  {
    id: 'KT-03',
    name: 'Semantic Policy Discovery',
    task: 'Locate governing ADRs/standards from paraphrased queries plus adversarial near-matches.',
    goldEvidence: 'Independently labeled notebook passages',
    status: 'measured',
    results: {
      'fact-graph': {
        precisionAt5: 'R@5 0.13 / MRR 0.25 (1/6 in-graph)',
        hallucinationRate: 'abstention 100% (4/4)',
        tokensPerAnswer: '4,252 tok avg',
        medianLatencyMs: '253 ms',
      },
      'obsidian-vault': {
        precisionAt5: 'R@5 0.50 / MRR 0.50',
        hallucinationRate: 'abstention 75%',
        tokensPerAnswer: '~120k tok',
        medianLatencyMs: '1815 ms',
      },
      'hybrid-bm25-vector-rag': {
        precisionAt5: 'R@5 0.25 / MRR 0.33',
        hallucinationRate: 'abstention 100%',
        tokensPerAnswer: '~23k tok',
        medianLatencyMs: '53 ms',
      },
      'episodic-skills': UNRUN,
    },
  },
  {
    id: 'KT-04',
    name: 'Procedural Recovery',
    task: 'Pinpoint a failed loop run’s first invalid step and propose the minimal safe recovery frontier.',
    goldEvidence: 'Frozen run events + approved recovery rubric',
    status: 'measured',
    results: {
      'fact-graph': {
        precisionAt5: 'R@5 0.00 / MRR 0.00 (0/9 in-graph)',
        hallucinationRate: 'abstention 100% (4/4)',
        tokensPerAnswer: '4,252 tok avg',
        medianLatencyMs: '253 ms',
      },
      'obsidian-vault': {
        precisionAt5: 'R@5 0.79 / MRR 1.00',
        hallucinationRate: 'abstention 75%',
        tokensPerAnswer: '~120k tok',
        medianLatencyMs: '1815 ms',
      },
      'hybrid-bm25-vector-rag': {
        precisionAt5: 'R@5 0.67 / MRR 1.00',
        hallucinationRate: 'abstention 100%',
        tokensPerAnswer: '~23k tok',
        medianLatencyMs: '53 ms',
      },
      'episodic-skills': UNRUN,
    },
  },
]
