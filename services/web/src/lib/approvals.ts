// Spec 0059: the connector approval queue's names and shapes (loop.connector_approvals, through loop-engine's
// /workbench/approvals), shared by the server's route module (approvals-control.ts) and /connect's client panel, so a
// page imports nothing that reads a file or a token. A write action (comment_issue, append_note, create_pr, a Paperclip
// task) on an approval-gated connector is never run on the spot: loop-engine queues it here, and it runs once, only when
// an admin approves it; a rejected one never runs.

export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'executed', 'failed'] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]
export const APPROVAL_FILTERS = [...APPROVAL_STATUSES, 'all'] as const
export type ApprovalFilter = (typeof APPROVAL_FILTERS)[number]
export const APPROVAL_ID_RE = /^apr-[0-9a-f]{24}$/
export const PAYLOAD_SHA256_RE = /^[0-9a-f]{64}$/
export const APPROVAL_NOTE_MAX = 500
export const APPROVALS_LIST_MAX = 200
export const APPROVALS_API = '/api/v1/workbench/approvals'
export const approvalPath = (id: string, act: 'approve' | 'reject') => `${APPROVALS_API}/${encodeURIComponent(id)}/${act}`

export const APPROVAL_STATUS_LABELS: Record<ApprovalStatus, string> = {
  pending: 'waiting for approval', approved: 'approved, running', rejected: 'rejected', executed: 'executed', failed: 'failed',
}

export interface ApprovalReceipt {
  status: string; http_status: number | null; latency_ms: number | null; reason: string | null; data: unknown
  executed_at: string | null; effect_id: string | null; payload_sha256?: string
}
export interface Approval {
  approval_id: string; connector_id: string; kind: string; action: string; params: Record<string, unknown>; payload_sha256?: string; run_id: string | null
  requested_by: string; status: ApprovalStatus; decided_by: string | null; decided_at: string | null; decision_note: string
  receipt: ApprovalReceipt | null; created_at: string; updated_at: string
}
export interface ApprovalList { approvals: Approval[]; count: number; pending: number }
/** What /connect knows on first paint: off, signed_out, admin_only (a viewer: the queue is an admin's), on, or error. */
export interface ApprovalsView { state: 'off' | 'signed_out' | 'admin_only' | 'on' | 'error'; list: ApprovalList | null; note: string | null; canWrite: boolean }

/** One line of an approval's params for the queue's row: each `key: value`, long text cut, at most 160 characters. */
export function paramsSummary(params: Record<string, unknown>): string {
  const parts = Object.entries(params).map(([k, v]) => {
    const text = typeof v === 'string' ? v.replace(/\s+/g, ' ') : JSON.stringify(v)
    return `${k}: ${text.length > 48 ? `${text.slice(0, 47)}…` : text}`
  })
  const line = parts.join(' · ')
  return line.length > 160 ? `${line.slice(0, 159)}…` : line || 'no parameters'
}
