// Read-only ASK-25 Grounded Capability Registry reader & query engine for /api/v1/capabilities and /systems?view=capabilities.
// Imports the build-bundled copy at src/data/capability_registry.json (parity-checked in tests against the hub-mcp source),
// so zero filesystem reads happen at request time and standalone container builds stay self-contained.
import rawRegistry from '@/data/capability_registry.json'

export const CAPABILITIES_API = '/api/v1/capabilities'
export const CAPABILITY_QUERY_MAX = 100

export type CapabilityStd0006Filter = 'all' | 'compliant' | 'rejected'
export type CapabilityQuickVerdictFilter = 'all' | 'foss' | 'rejected' | 'quarantined'
export type CapabilityStatusBucket = 'verified' | 'candidate' | 'quarantined' | 'rejected'
export const QUARANTINE_BLOCK_STATUS = 'CANDIDATE_QUARANTINE_BLOCK'

export interface CapabilityRecord {
  id: string
  name: string
  family: string
  status: string
  provenance: string
  ask_id: string
  aliases: string[]
  tags: string[]
  measured_metrics: Record<string, unknown>
  sharp_edges: string[]
  license: string
  std0006_compliant: boolean
  exit_path: string
  receipt_path: string | null
  evidence_path: string
  verified_at_utc: string
  repo?: string | null
  html_url?: string | null
}

interface RawRegistryDoc {
  schema_version: string
  generated_at_utc: string
  updated_at_utc?: string
  registry_sha256?: string
  primitive_families: string[]
  covered_families: string[]
  coverage_count: number
  capabilities: CapabilityRecord[]
}

export interface CapabilityQueryParams {
  q?: string | null
  family?: string | null
  status?: string | null
  std0006?: string | null
}

export interface CapabilityRegistrySummary {
  schema_version: string
  generated_at_utc: string
  updated_at_utc: string
  registry_sha256: string
  total_capabilities: number
  coverage_count: number
  primitive_families: string[]
  covered_families: string[]
  verified_count: number
  candidate_count: number
  quarantine_blocked_count: number
  std0006_summary: {
    compliant: number
    rejected: number
  }
  family_counts: Record<string, number>
  status_counts: Record<string, number>
}

export interface CapabilityQueryResponse extends CapabilityRegistrySummary {
  matched_count: number
  filters: {
    q: string
    family: string | null
    status: string | null
    std0006: CapabilityStd0006Filter
  }
  capabilities: CapabilityRecord[]
}

const REGISTRY = rawRegistry as unknown as RawRegistryDoc

const ALL_CAPABILITIES: readonly CapabilityRecord[] = REGISTRY.capabilities
const PRIMITIVE_FAMILIES: readonly string[] = REGISTRY.primitive_families
const COVERED_FAMILIES: readonly string[] = REGISTRY.covered_families

export function isQuarantineBlocked(status: string): boolean {
  return status === QUARANTINE_BLOCK_STATUS
}

export function normalizeCapabilityQuery(raw?: string | null): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, CAPABILITY_QUERY_MAX)
}

export function buildCapabilityApiHref(opts: {
  family?: string
  status?: string
  verdict?: CapabilityQuickVerdictFilter
  query?: string
} = {}): string {
  const sp = new URLSearchParams()
  const family = (opts.family ?? 'all').trim()
  const status = (opts.status ?? 'all').trim()
  const verdict = opts.verdict ?? 'all'
  const query = normalizeCapabilityQuery(opts.query)
  if (family && family !== 'all') sp.set('family', family)
  if (verdict === 'quarantined') {
    sp.set('status', QUARANTINE_BLOCK_STATUS)
  } else if (status && status !== 'all') {
    sp.set('status', status)
  }
  if (verdict === 'foss') sp.set('std0006', 'compliant')
  else if (verdict === 'rejected') sp.set('std0006', 'rejected')
  if (query) sp.set('q', query)
  const qs = sp.toString()
  return qs ? `${CAPABILITIES_API}?${qs}` : CAPABILITIES_API
}

export function statusBucket(status: string): CapabilityStatusBucket {
  if (status === 'REJECT_STD0006') return 'rejected'
  if (status === 'CANDIDATE_QUARANTINE_BLOCK') return 'quarantined'
  if (status.startsWith('VERIFIED_')) return 'verified'
  return 'candidate'
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'VERIFIED_CHAMPION':
      return 'Verified Champion'
    case 'VERIFIED_LIVE':
      return 'Verified Live'
    case 'VERIFIED_CONDITIONAL':
      return 'Verified Conditional'
    case 'VERIFIED_LIVE_WITH_OWNER_GATE':
      return 'Verified (Owner Gate)'
    case 'CANDIDATE_FOSS_VERIFIED':
      return 'Candidate FOSS'
    case 'CANDIDATE_FOSS_CONDITIONAL':
      return 'Candidate Conditional'
    case 'CANDIDATE_QUARANTINE_BLOCK':
      return 'OPS-03 Quarantine Blocked'
    case 'REJECT_STD0006':
      return 'Rejected (STD-0006)'
    default:
      return status
  }
}

export function normalizeStd0006Filter(raw?: string | null): CapabilityStd0006Filter {
  const clean = (raw ?? '').trim().toLowerCase()
  if (clean === 'compliant' || clean === 'true' || clean === 'foss') return 'compliant'
  if (clean === 'rejected' || clean === 'false' || clean === 'noncompliant') return 'rejected'
  return 'all'
}

export function formatMetricValue(value: unknown): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return String(value)
    return Number(value.toFixed(4)).toString()
  }
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((item) => formatMetricValue(item)).join(', ')
  return JSON.stringify(value)
}

function buildCounts() {
  const familyCounts: Record<string, number> = {}
  for (const fam of PRIMITIVE_FAMILIES) familyCounts[fam] = 0
  const statusCounts: Record<string, number> = {}
  let compliant = 0
  let rejected = 0
  let verifiedCount = 0
  let candidateCount = 0
  let quarantineBlockedCount = 0

  for (const cap of ALL_CAPABILITIES) {
    familyCounts[cap.family] = (familyCounts[cap.family] ?? 0) + 1
    statusCounts[cap.status] = (statusCounts[cap.status] ?? 0) + 1
    if (cap.std0006_compliant) compliant += 1
    else rejected += 1
    const bucket = statusBucket(cap.status)
    if (bucket === 'verified') verifiedCount += 1
    else if (bucket === 'candidate') candidateCount += 1
    else if (bucket === 'quarantined') quarantineBlockedCount += 1
  }

  return {
    familyCounts,
    statusCounts,
    compliant,
    rejected,
    verifiedCount,
    candidateCount,
    quarantineBlockedCount,
  }
}

const PRECOMPUTED = buildCounts()

const SEARCH_INDEX = new Map<string, string>(
  ALL_CAPABILITIES.map((cap) => [
    cap.id,
    [
      cap.id,
      cap.name,
      cap.family,
      cap.status,
      statusLabel(cap.status),
      cap.ask_id,
      cap.license,
      cap.exit_path,
      cap.repo ?? '',
      ...cap.aliases,
      ...cap.tags,
    ]
      .join(' ')
      .toLowerCase(),
  ]),
)

export function capabilityRegistrySummary(): CapabilityRegistrySummary {
  return {
    schema_version: REGISTRY.schema_version,
    generated_at_utc: REGISTRY.generated_at_utc,
    updated_at_utc: REGISTRY.updated_at_utc ?? REGISTRY.generated_at_utc,
    registry_sha256: REGISTRY.registry_sha256 ?? '',
    total_capabilities: ALL_CAPABILITIES.length,
    coverage_count: REGISTRY.coverage_count,
    primitive_families: [...PRIMITIVE_FAMILIES],
    covered_families: [...COVERED_FAMILIES],
    verified_count: PRECOMPUTED.verifiedCount,
    candidate_count: PRECOMPUTED.candidateCount,
    quarantine_blocked_count: PRECOMPUTED.quarantineBlockedCount,
    std0006_summary: {
      compliant: PRECOMPUTED.compliant,
      rejected: PRECOMPUTED.rejected,
    },
    family_counts: { ...PRECOMPUTED.familyCounts },
    status_counts: { ...PRECOMPUTED.statusCounts },
  }
}

export function queryCapabilities(params: CapabilityQueryParams = {}): CapabilityQueryResponse {
  const q = normalizeCapabilityQuery(params.q)
  const familyRaw = (params.family ?? '').trim().toLowerCase()
  const family = familyRaw && familyRaw !== 'all' ? familyRaw : null
  const statusRaw = (params.status ?? '').trim().toUpperCase()
  const status = statusRaw && statusRaw !== 'ALL' ? statusRaw : null
  const std0006 = normalizeStd0006Filter(params.std0006)
  const words = q ? q.toLowerCase().split(/\s+/).filter(Boolean) : []

  const matched = ALL_CAPABILITIES.filter((cap) => {
    if (family && cap.family.toLowerCase() !== family) return false
    if (status && cap.status.toUpperCase() !== status) return false
    if (std0006 === 'compliant' && !cap.std0006_compliant) return false
    if (std0006 === 'rejected' && cap.std0006_compliant) return false
    if (words.length > 0) {
      const hay = SEARCH_INDEX.get(cap.id) ?? ''
      if (!words.every((w) => hay.includes(w))) return false
    }
    return true
  })

  return {
    ...capabilityRegistrySummary(),
    matched_count: matched.length,
    filters: { q, family, status, std0006 },
    capabilities: matched,
  }
}
