import { ClipboardCheck } from 'lucide-react'
import { OperationsApprovalsClient } from '@/components/OperationsApprovalsClient'
import { parseOperationsApprovalsView } from '@/lib/connect-views'
import { operationsApprovalsView } from '../../workbench-view'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// IA v4 depth-2 route: Operations -> Approvals (/operations/approvals). Unifies queued connector writes, PAUSED_ASK runs,
// and approval-gated service integrations under a unique SSR pathname so CleanSidebarNav highlights Operations -> Approvals.
export default async function OperationsApprovalsPage(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const { loopConfigured, view, approvals, vault, asks } = await operationsApprovalsView()
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><ClipboardCheck size={24} aria-hidden="true" /> Approvals &amp; Human Gates</h1>
        <p className="muted">Review queued write actions on approval-gated service integrations and unblock loop runs paused on an operator question.</p>
      </div>
      <OperationsApprovalsClient
        initialView={parseOperationsApprovalsView(one(sp.view))}
        loopConfigured={loopConfigured}
        view={view}
        approvals={approvals}
        vault={vault}
        asks={asks}
      />
    </div>
  )
}
