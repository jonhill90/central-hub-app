'use client'
// /connect/systems' approval queue (spec 0059): every write action an agent, a run or a person asked of an approval-gated
// connector (comment_issue, append_note, create_pr, a Paperclip task) waits here and is never run on the spot. An admin
// approves it, and loop-engine runs it once with the connector's key (which never comes back), keeping its receipt; or
// rejects it, and it never runs. The queue is an admin's (a queued comment's text is in its params): a viewer is told so.
// Through /api/v1/workbench/approvals*.
import { useState } from 'react'
import { Check, ClipboardCheck, X } from 'lucide-react'
import { APPROVAL_NOTE_MAX, APPROVAL_STATUS_LABELS, approvalPath, paramsSummary, type Approval, type ApprovalsView } from '@/lib/approvals'
import { send, sentence } from './workbench-api'

const OFF: ApprovalsView = { state: 'off', list: null, note: null, canWrite: false }
const when = (iso: string) => iso.slice(0, 16).replace('T', ' ') + ' UTC'
export const STALE_APPROVAL_MESSAGE = 'The approval payload digest no longer matches what you reviewed: reload and verify before approving.'
export const SELF_APPROVAL_MESSAGE = 'Self-approval blocked (403): the requester cannot approve their own queued write. Ask another admin to approve, or reject to withdraw.'

export function approvalDecisionBody(a: Pick<Approval, 'payload_sha256'>, act: 'approve' | 'reject', note: string): Record<string, string> {
  const body: Record<string, string> = {}
  const trimmed = note.trim()
  if (trimmed) body.note = trimmed.slice(0, APPROVAL_NOTE_MAX)
  if (act === 'approve' && a.payload_sha256) body.expected_payload_sha256 = a.payload_sha256
  return body
}

export function approvalErrorText(err: { status: number; error: string; code?: string | null }): string {
  if (err.status === 409 && err.code === 'stale_approval') return STALE_APPROVAL_MESSAGE
  if (err.status === 403 && err.code === 'self_approval_forbidden') return SELF_APPROVAL_MESSAGE
  return sentence(err.error)
}

export function ApprovalQueue({ view = OFF }: { view?: ApprovalsView }) {
  const [items, setItems] = useState<Approval[]>((view.list?.approvals ?? []).filter((a) => a.status === 'pending'))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [fb, setFb] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const canWrite = view.canWrite && view.state === 'on'

  async function decide(a: Approval, act: 'approve' | 'reject') {
    setBusy(`${act}:${a.approval_id}`); setFb(null)
    const body = approvalDecisionBody(a, act, note)
    const r = await send<{ approval: Approval; result?: { status: string; reason: string | null } | null }>('POST', approvalPath(a.approval_id, act), body)
    setBusy(null)
    if (!r.ok) { setFb({ kind: 'error', text: approvalErrorText(r) }); return }
    setItems((xs) => xs.filter((x) => x.approval_id !== a.approval_id)); setNote('')
    const done = r.result.approval
    const outcome = act === 'reject' ? 'rejected: it will not run' : `${APPROVAL_STATUS_LABELS[done.status]}${r.result.result ? ` (${r.result.result.status}${r.result.result.reason ? `, ${r.result.result.reason}` : ''})` : ''}`
    setFb({ kind: act === 'reject' || done.status === 'executed' ? 'ok' : 'error', text: `${a.connector_id}.${a.action} ${outcome}.` })
  }

  return (
    <section className="wb-cpanel cx-approvals" aria-labelledby="cx-apr-title">
      <div className="cx-panel-h">
        <h2 id="cx-apr-title"><ClipboardCheck size={17} aria-hidden="true" />Approval queue <span className="wb-count">{view.state === 'on' ? items.length : '—'}</span></h2>
      </div>
      <div className="wb-cbody">
        <p className="wb-hint">A write action on an approval-gated connector waits here; it runs once, only when an admin approves it.</p>
        {view.state === 'off' && <p className="needs"><strong>Not connected.</strong> Loop control is off: the queue is kept by loop-engine.</p>}
        {view.state === 'signed_out' && <p className="needs">Sign in to read the approval queue.</p>}
        {view.state === 'admin_only' && <p className="needs" role="status"><strong>An admin&apos;s.</strong> The queue is shown to admins (lab-admins) only: a queued write&apos;s text is in it.</p>}
        {view.state === 'error' && <p className="needs">The approval queue cannot be read: {view.note}.</p>}
        {fb && <p className={`wb-note ${fb.kind}`} role={fb.kind === 'error' ? 'alert' : 'status'}>{fb.text}</p>}
        {view.state === 'on' && items.length === 0 && <p className="wb-empty-s cx-apr-empty">No write actions are waiting for approval.</p>}
        {items.length > 0 && (
          <>
            <label className="wb-fld cx-apr-note"><span>Decision note (optional, kept with the decision)</span><input value={note} maxLength={APPROVAL_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="Why" /></label>
            <ul className="cx-apr-list" aria-label="Pending approvals">
              {items.map((a) => (
                <li key={a.approval_id} className="cx-apr" data-status={a.status}>
                  <span className="cx-apr-t">
                    <b><code>{a.connector_id}.{a.action}</code></b>
                    <small title={paramsSummary(a.params)}>{paramsSummary(a.params)}</small>
                    <small>Requested by {a.requested_by} · {when(a.created_at)}{a.run_id ? ` · run ${a.run_id}` : ''}</small>
                  </span>
                  {a.payload_sha256 && <span className="wb-tag" title={a.payload_sha256}><code>sha256: {a.payload_sha256.slice(0, 12)}</code></span>}
                  <span className="wb-tag warn">{APPROVAL_STATUS_LABELS[a.status]}</span>
                  <button type="button" className="btn primary sm" disabled={!canWrite || busy !== null} onClick={() => decide(a, 'approve')}><Check size={14} aria-hidden="true" />{busy === `approve:${a.approval_id}` ? 'Approving…' : 'Approve'}</button>
                  <button type="button" className="btn sm danger" disabled={!canWrite || busy !== null} onClick={() => decide(a, 'reject')}><X size={14} aria-hidden="true" />{busy === `reject:${a.approval_id}` ? 'Rejecting…' : 'Reject'}</button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  )
}
