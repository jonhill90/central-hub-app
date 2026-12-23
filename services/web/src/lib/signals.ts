// Research & Signal Radar types, constants, safe URL helpers, and strict-FOSS 17-feed default catalog summary.
// Shared between server proxy (`signals-control.ts`) and client console (`SignalsRadar.tsx`) with zero `node:fs` imports.

export const SIGNAL_SOURCE_KINDS = ['rss', 'atom', 'arxiv', 'hf_papers', 'github_releases'] as const
export type SignalSourceKind = (typeof SIGNAL_SOURCE_KINDS)[number]

/** Canonical statuses stored by loop-engine (`signals.py` `SIGNAL_STATUSES`). */
export const SIGNAL_STATUSES = ['new', 'saved', 'dismissed', 'promoted'] as const
export type SignalStatus = (typeof SIGNAL_STATUSES)[number]

/** Accepted status inputs (`triaged` is normalized to loop-engine's canonical `saved` status). */
export const SIGNAL_STATUS_INPUTS = ['new', 'saved', 'triaged', 'dismissed', 'promoted'] as const
export type SignalStatusInput = (typeof SIGNAL_STATUS_INPUTS)[number]

export const SIGNAL_FILTER_STATUSES = ['all', 'new', 'triaged', 'promoted', 'dismissed'] as const
export type SignalFilterStatus = (typeof SIGNAL_FILTER_STATUSES)[number]

export const SIGNAL_FILTER_CATEGORIES = [
  'all',
  'ai-research',
  'model-releases',
  'agent-frameworks',
  'systems-infra',
  'community-pulse',
  'security',
  'custom',
] as const

export const SOURCE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const SIGNAL_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/
export const CATEGORY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/

export const SIGNALS_LIST_DEFAULT = 50
export const SIGNALS_LIST_MAX = 200
export const SIGNALS_SOURCES_MAX = 200
export const SIGNALS_FETCH_DEFAULT = 25
export const SIGNALS_FETCH_MAX = 50

export const SOURCE_NAME_MAX = 120
export const TITLE_MAX = 512
export const URL_MAX = 1024
export const SUMMARY_MAX = 4000
export const PUBLISHED_MAX = 64
export const AUTHOR_MAX = 128
export const AUTHORS_MAX = 32
export const TOPIC_MAX = 64
export const TOPICS_MAX = 32
export const ENTITY_TEXT_MAX = 128
export const ENTITY_LABEL_MAX = 64
export const ENTITIES_MAX = 32
export const ETAG_MAX = 256
export const QUERY_FILTER_MAX = 200
export const DEPENDS_ON_MAX = 20
export const DONE_GATE_MAX = 240

export const SIGNALS_API = '/api/v1/workbench/signals'
export const SIGNALS_SOURCES_API = '/api/v1/workbench/signals/sources'
export const SIGNALS_INGEST_API = '/api/v1/workbench/signals/ingest'

export const signalPath = (signalId: string) => `${SIGNALS_API}/${encodeURIComponent(signalId)}`
export const signalSourcePath = (sourceId: string) => `${SIGNALS_SOURCES_API}/${encodeURIComponent(sourceId)}`

export function normalizeSignalStatus(status: string): SignalStatus | null {
  if (status === 'triaged') return 'saved'
  if ((SIGNAL_STATUSES as readonly string[]).includes(status)) return status as SignalStatus
  return null
}

/** Strict client/server safe link guard: permits only clean http:// and https:// URLs with a hostname and no credentials. */
export function safeSignalHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > URL_MAX) return null
  if (/[\x00-\x20\x7f\\]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
  const authority = trimmed.replace(/^[a-z]+:\/\//i, '').split('/')[0] ?? ''
  if (!parsed.hostname || parsed.username || parsed.password || authority.includes('@')) return null
  return trimmed
}

export interface SignalEntity {
  text: string
  label: string
  score?: number
}

export interface SignalItem {
  signal_id: string
  source_id: string
  title: string
  url: string
  published_at: string | null
  summary: string
  authors: string[]
  category: string
  topics: string[]
  entities: SignalEntity[]
  relevance_score: number | null
  status: SignalStatus
  depends_on?: string[]
  done_gate?: string
  created_at: string
}

export interface SignalSource {
  source_id: string
  name: string
  kind: SignalSourceKind
  url: string
  category: string
  enabled: boolean
  etag: string | null
  last_fetched_at: string | null
}

export interface SignalSourceCountRow {
  source_id: string
  name: string
  kind: SignalSourceKind
  category: string
  enabled: boolean
  last_fetched_at: string | null
  signal_count: number
}

export interface SignalSourceSummary {
  total_sources: number
  enabled_sources: number
  fetched_sources: number
  categories: string[]
  by_source: SignalSourceCountRow[]
}

export interface SignalsListResult {
  signals: SignalItem[]
  count: number
  total: number
  limit: number
  filters: {
    category: string | null
    status: SignalStatus | null
    q: string | null
    source_id: string | null
  }
  counts_by_status: Record<SignalStatus, number>
  source_summary?: SignalSourceSummary
}

export interface SignalSourcesListResult {
  sources: SignalSource[]
  count: number
  enabled_count: number
}

export interface SignalTriageResult {
  signal: SignalItem
  rag_indexed: boolean
}

export interface SignalIngestResult {
  mode: 'source' | 'items'
  source_id?: string
  not_modified?: boolean
  fetched?: number
  ingested: number
  duplicates: number
  total_processed: number
  rag_indexed: number
  triage_enabled: boolean
  signals: SignalItem[]
}

export interface SignalsView {
  state: 'off' | 'signed_out' | 'admin_only' | 'on' | 'error'
  list: SignalsListResult | null
  sources: SignalSourcesListResult | null
  note: string | null
  canWrite: boolean
}

export interface DefaultSignalFeedSummary {
  source_id: string
  name: string
  kind: SignalSourceKind
  url: string
  category: string
}

/** Curated 17-feed strict-FOSS public source catalog seeded by loop-engine (`signals.py` `DEFAULT_SIGNAL_SOURCES`).
 *  Shown only as a truthful read-only catalog summary when the live store is unconfigured or offline. */
export const DEFAULT_SIGNAL_CATALOG: readonly DefaultSignalFeedSummary[] = [
  {
    source_id: 'arxiv-cs-ai',
    name: 'arXiv cs.AI (Artificial Intelligence)',
    kind: 'arxiv',
    url: 'https://export.arxiv.org/api/query?search_query=cat:cs.AI&sortBy=submittedDate&sortOrder=descending&max_results=25',
    category: 'research',
  },
  {
    source_id: 'arxiv-cs-cl',
    name: 'arXiv cs.CL (Computation and Language)',
    kind: 'arxiv',
    url: 'https://export.arxiv.org/api/query?search_query=cat:cs.CL&sortBy=submittedDate&sortOrder=descending&max_results=25',
    category: 'research',
  },
  {
    source_id: 'arxiv-cs-se',
    name: 'arXiv cs.SE (Software Engineering)',
    kind: 'arxiv',
    url: 'https://export.arxiv.org/api/query?search_query=cat:cs.SE&sortBy=submittedDate&sortOrder=descending&max_results=25',
    category: 'research',
  },
  {
    source_id: 'hf-daily-papers',
    name: 'Hugging Face Daily Papers',
    kind: 'hf_papers',
    url: 'https://huggingface.co/api/daily_papers',
    category: 'research',
  },
  {
    source_id: 'google-research-blog',
    name: 'Google Research Blog',
    kind: 'rss',
    url: 'https://research.google/blog/rss/',
    category: 'ai_labs',
  },
  {
    source_id: 'google-deepmind-blog',
    name: 'Google DeepMind Blog',
    kind: 'rss',
    url: 'https://deepmind.google/blog/rss.xml',
    category: 'ai_labs',
  },
  {
    source_id: 'openai-news',
    name: 'OpenAI News',
    kind: 'rss',
    url: 'https://openai.com/news/rss.xml',
    category: 'ai_labs',
  },
  {
    source_id: 'anthropic-news',
    name: 'Anthropic News & Engineering',
    kind: 'rss',
    url: 'https://www.anthropic.com/rss.xml',
    category: 'ai_labs',
  },
  {
    source_id: 'microsoft-research',
    name: 'Microsoft Research Blog',
    kind: 'rss',
    url: 'https://www.microsoft.com/en-us/research/feed/',
    category: 'ai_labs',
  },
  {
    source_id: 'stanford-crfm',
    name: 'Stanford HAI & CRFM',
    kind: 'rss',
    url: 'https://crfm.stanford.edu/feed.xml',
    category: 'research',
  },
  {
    source_id: 'cerebras-blog',
    name: 'Cerebras Engineering Blog',
    kind: 'rss',
    url: 'https://www.cerebras.ai/blog/rss.xml',
    category: 'ai_labs',
  },
  {
    source_id: 'xai-news',
    name: 'xAI News',
    kind: 'rss',
    url: 'https://x.ai/blog/rss.xml',
    category: 'ai_labs',
  },
  {
    source_id: 'palantir-blog',
    name: 'Palantir Engineering Blog',
    kind: 'rss',
    url: 'https://blog.palantir.com/feed',
    category: 'engineering',
  },
  {
    source_id: 'llamacpp-releases',
    name: 'llama.cpp Releases',
    kind: 'github_releases',
    url: 'https://github.com/ggml-org/llama.cpp/releases.atom',
    category: 'releases',
  },
  {
    source_id: 'openclaw-releases',
    name: 'OpenClaw Releases',
    kind: 'github_releases',
    url: 'https://github.com/openclaw/openclaw/releases.atom',
    category: 'releases',
  },
  {
    source_id: 'hermes-agent-releases',
    name: 'Hermes Agent Releases',
    kind: 'github_releases',
    url: 'https://github.com/NousResearch/hermes-agent/releases.atom',
    category: 'releases',
  },
  {
    source_id: 'paperclip-releases',
    name: 'Paperclip Releases',
    kind: 'github_releases',
    url: 'https://github.com/paperclipai/paperclip/releases.atom',
    category: 'releases',
  },
] as const
