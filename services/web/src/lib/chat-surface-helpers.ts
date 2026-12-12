import {
  APPROVAL_NOTE_MAX,
  PAYLOAD_SHA256_RE,
  paramsSummary,
} from './approvals'

export const CHAT_SURFACES = ['web', 'mcp', 'rex', 'agent', 'system'] as const
export type ChatSurface = (typeof CHAT_SURFACES)[number]

export const CHAT_SURFACE_LABELS: Readonly<Record<ChatSurface, string>> = {
  web: 'Web',
  mcp: 'MCP',
  rex: 'Rex',
  agent: 'Agent',
  system: 'System',
}

export interface MessageSurfaceInput {
  role?: string | null
  who?: string | null
  actor?: string | null
  surface?: string | null
  metadata?: Record<string, unknown> | null
  synthetic?: boolean
}

export interface PendingApprovalItem {
  id: string
  connectorId: string
  action: string
  summary: string
  requestedBy: string
  requestedSurface: ChatSurface | null
  createdAt: string | null
  runId: string | null
  payloadSha256: string | null
  status: 'pending'
}

export const SELF_APPROVAL_FORBIDDEN_MESSAGE =
  'Self-approval blocked (403): the requester cannot approve their own queued write. Ask another admin to approve, or reject to withdraw.'

export const STALE_APPROVAL_CONFLICT_MESSAGE =
  'The approval payload digest no longer matches what you reviewed: reload and verify before approving.'

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

export function isChatSurface(v: unknown): v is ChatSurface {
  return typeof v === 'string' && (CHAT_SURFACES as readonly string[]).includes(v)
}

function parseSurfaceToken(raw: unknown): ChatSurface | null {
  if (typeof raw !== 'string') return null
  const norm = raw.trim().toLowerCase()
  if (!norm) return null
  if (norm === 'mcp' || norm.startsWith('mcp:')) return 'mcp'
  if (norm === 'rex' || norm.startsWith('rex:')) return 'rex'
  if (norm === 'web' || norm.startsWith('web:')) return 'web'
  if (norm === 'agent' || norm.startsWith('agent:')) return 'agent'
  if (norm === 'system' || norm.startsWith('system:')) return 'system'
  return null
}

/** Detects a message's origin surface from explicit surface/actor/metadata fields or assistant/system role.
 *  Never fabricates a surface when a user turn has null/unknown provenance. */
export function detectMessageSurface(
  msg: MessageSurfaceInput | null | undefined,
): ChatSurface | null {
  if (!isObj(msg)) return null
  const meta = isObj(msg.metadata) ? msg.metadata : null

  const fromSurface = parseSurfaceToken(msg.surface) ?? parseSurfaceToken(meta?.surface)
  if (fromSurface) return fromSurface

  const fromActor = parseSurfaceToken(msg.actor) ?? parseSurfaceToken(meta?.actor)
  if (fromActor) return fromActor

  const role = typeof msg.role === 'string' ? msg.role.trim().toLowerCase() : null
  const who = typeof msg.who === 'string' ? msg.who.trim().toLowerCase() : null
  if (role === 'assistant' || who === 'agent') return 'agent'
  if (role === 'system' || who === 'system') return 'system'
  return null
}

/** Plain engineering label for a known chat surface. */
export function formatSurfaceLabel(surface: ChatSurface): string {
  return CHAT_SURFACE_LABELS[surface]
}

/** Ordered unique surfaces observed across real (non-synthetic) thread messages. */
export function summarizeThreadSurfaces(
  messages: readonly MessageSurfaceInput[],
): ChatSurface[] {
  const seen = new Set<ChatSurface>()
  for (const m of messages) {
    if (!m || m.synthetic) continue
    const s = detectMessageSurface(m)
    if (s) seen.add(s)
  }
  return CHAT_SURFACES.filter((s) => seen.has(s))
}

/** Normalizes raw `/api/v1/workbench/approvals` rows (or pre-normalized items) into pending approval cards for `/chat`.
 *  Filters out invalid or already-decided entries and never invents synthetic approvals. */
export function normalizePendingApprovals(input: unknown): PendingApprovalItem[] {
  const list: readonly unknown[] = Array.isArray(input)
    ? input
    : isObj(input) && Array.isArray(input.approvals)
      ? input.approvals
      : []

  const seen = new Set<string>()
  const out: PendingApprovalItem[] = []

  for (const raw of list) {
    if (!isObj(raw)) continue
    if (raw.status !== undefined && raw.status !== 'pending') continue

    const id =
      typeof raw.approval_id === 'string'
        ? raw.approval_id.trim()
        : typeof raw.id === 'string'
          ? raw.id.trim()
          : ''
    const action = typeof raw.action === 'string' ? raw.action.trim() : ''
    if (!id || !action || seen.has(id)) continue
    seen.add(id)

    const connectorId =
      typeof raw.connector_id === 'string' && raw.connector_id.trim()
        ? raw.connector_id.trim()
        : typeof raw.connectorId === 'string' && raw.connectorId.trim()
          ? raw.connectorId.trim()
          : 'connector'

    const requestedBy =
      typeof raw.requested_by === 'string' && raw.requested_by.trim()
        ? raw.requested_by.trim()
        : typeof raw.requestedBy === 'string' && raw.requestedBy.trim()
          ? raw.requestedBy.trim()
          : 'unknown'

    const summary =
      typeof raw.summary === 'string' && raw.summary.trim()
        ? raw.summary.trim()
        : isObj(raw.params)
          ? paramsSummary(raw.params)
          : 'no parameters'

    const rawDigest =
      typeof raw.payload_sha256 === 'string'
        ? raw.payload_sha256.trim()
        : typeof raw.payloadSha256 === 'string'
          ? raw.payloadSha256.trim()
          : ''
    const payloadSha256 = PAYLOAD_SHA256_RE.test(rawDigest) ? rawDigest : null

    const createdAt =
      typeof raw.created_at === 'string' && raw.created_at.trim()
        ? raw.created_at.trim()
        : typeof raw.createdAt === 'string' && raw.createdAt.trim()
          ? raw.createdAt.trim()
          : null

    const runId =
      typeof raw.run_id === 'string' && raw.run_id.trim()
        ? raw.run_id.trim()
        : typeof raw.runId === 'string' && raw.runId.trim()
          ? raw.runId.trim()
          : null

    const explicitSurface = isChatSurface(raw.requestedSurface) ? raw.requestedSurface : null
    const requestedSurface = explicitSurface ?? detectMessageSurface({ actor: requestedBy })

    out.push({
      id,
      connectorId,
      action,
      summary,
      requestedBy,
      requestedSurface,
      createdAt,
      runId,
      payloadSha256,
      status: 'pending',
    })
  }

  return out
}

/** Builds the POST body for `/api/v1/workbench/approvals/{id}/{approve|reject}` matching `checkDecision()`. */
export function buildChatApprovalDecisionBody(
  item: Pick<PendingApprovalItem, 'payloadSha256'>,
  decision: 'approve' | 'reject',
  note = '',
): Record<string, string> {
  const body: Record<string, string> = {}
  const trimmed = note.trim()
  if (trimmed) body.note = trimmed.slice(0, APPROVAL_NOTE_MAX)
  if (decision === 'approve' && item.payloadSha256 && PAYLOAD_SHA256_RE.test(item.payloadSha256)) {
    body.expected_payload_sha256 = item.payloadSha256
  }
  return body
}

/** Human-readable error message for an inline approval decision, with explicit 403 self-approval and 409 stale handling. */
export function formatApprovalDecisionError(err: {
  status: number
  error?: string | null
  reason?: string | null
  code?: string | null
}): string {
  if (
    err.code === 'self_approval_forbidden' ||
    (err.status === 403 &&
      typeof err.error === 'string' &&
      /self[-_ ]approval|requester.*cannot approve/i.test(err.error))
  ) {
    return SELF_APPROVAL_FORBIDDEN_MESSAGE
  }
  if (err.status === 403 && err.reason === 'forbidden_admin_required') {
    return 'Admin role (lab-admins) is required to approve or reject queued connector writes.'
  }
  if (err.status === 409 && err.code === 'stale_approval') {
    return STALE_APPROVAL_CONFLICT_MESSAGE
  }
  if (err.status === 409 && (err.code === 'approval_not_pending' || err.reason === 'conflict')) {
    return 'This approval was already decided and is no longer pending.'
  }
  const msg = typeof err.error === 'string' ? err.error.trim() : ''
  if (!msg) return 'Could not record approval decision.'
  return `${msg[0].toUpperCase()}${msg.slice(1)}${/[.!?]$/.test(msg) ? '' : '.'}`
}
