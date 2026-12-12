'use client'
// IA v4 Operations -> Approvals (/operations/approvals). Unifies queued connector write approvals (ApprovalQueue),
// paused loop run asks (PAUSED_ASK), and approval-gated service integrations into single-screen URL-synced views.
import Link from 'next/link'
import { Activity, ArrowUpRight } from 'lucide-react'
import {
  OPERATIONS_APPROVALS_VIEWS,
  parseOperationsApprovalsView,
  type OperationsApprovalsView,
} from '@/lib/connect-views'
import type { ApprovalsView } from '@/lib/approvals'
import type { VaultView } from '@/lib/vault'
import type { PendingAsks } from '@/lib/viewer'
import type { WorkbenchView } from '@/lib/workbench-catalog'
import { ApprovalQueue } from './ApprovalQueue'
import { ApprovalGatedSystemsSection } from './ConnectCapabilities'
import { ConnectViewSwitcher, useUrlSyncedView } from './ConnectViewSwitcher'

const fmtWhen = (iso: string) => `${iso.slice(0, 16).replace('T', ' ')} UTC`

export function OperationsApprovalsClient({
  initialView = 'writes',
  loopConfigured,
  view,
  approvals,
  vault,
  asks,
}: {
  initialView?: OperationsApprovalsView
  loopConfigured: boolean
  view: WorkbenchView
  approvals: ApprovalsView
  vault: VaultView
  asks: PendingAsks
}) {
  const [activeView, setActiveView] = useUrlSyncedView<OperationsApprovalsView>(
    initialView,
    parseOperationsApprovalsView,
    'writes',
  )

  const pendingWrites =
    approvals.state === 'on'
      ? (approvals.list?.approvals ?? []).filter((a) => a.status === 'pending').length
      : undefined
  const pausedCount = loopConfigured && asks.known ? `${asks.items.length}${asks.truncated ? '+' : ''}` : undefined
  const gatedCount =
    view.state === 'on' && view.connectors
      ? view.connectors.filter((c) => c.access_mode === 'approval_gated').length
      : undefined

  const tabs = OPERATIONS_APPROVALS_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge: v.id === 'writes' ? pendingWrites : v.id === 'asks' ? pausedCount : gatedCount,
  }))

  return (
    <>
      <ConnectViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={setActiveView}
        ariaLabel="Approvals and human gates views"
        idPrefix="op-apr"
        testId="operations-approvals-switcher"
        trailing={
          <Link className="btn sm" href="/runs">
            All Runs <ArrowUpRight size={13} aria-hidden="true" />
          </Link>
        }
      />

      <div
        role="tabpanel"
        id={`op-apr-panel-${activeView}`}
        aria-labelledby={`op-apr-tab-${activeView}`}
        className="cx-view-panel hub-sf-scroll"
        data-view-panel={activeView}
      >
        {activeView === 'writes' && (
          <div data-testid="approvals-writes-view">
            <ApprovalQueue view={approvals} />
          </div>
        )}

        {activeView === 'asks' && (
          <section className="wb-cpanel" data-testid="approvals-asks-view" aria-labelledby="op-asks-title">
            <div className="cx-panel-h">
              <h2 id="op-asks-title">
                <Activity size={17} aria-hidden="true" />
                Paused Run Asks (PAUSED_ASK) <span className="wb-count">{pausedCount ?? '—'}</span>
              </h2>
              <Link className="btn sm" href="/runs?status=PAUSED_ASK">
                Open in Runs <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            </div>
            <div className="wb-cbody">
              <p className="wb-hint">
                Loop runs that hit an ask gate pause with status <code>PAUSED_ASK</code> until an admin answers or steers them.
              </p>
              {!loopConfigured ? (
                <p className="needs" role="status">
                  <strong>Not connected.</strong> Loop control is off: LOOP_ENGINE_API_URL is not set, so paused run asks cannot be read.
                </p>
              ) : !asks.known ? (
                <p className="needs" role="status">
                  <strong>Not connected.</strong> {asks.detail ?? 'Paused run asks cannot be read from the runs store right now.'}
                </p>
              ) : asks.items.length === 0 ? (
                <p className="wb-empty-s">No loop runs are currently paused waiting on an operator question.</p>
              ) : (
                <div className="wb-sysgrid">
                  {asks.items.map((a) => (
                    <article key={a.run_id} className="wb-sys gated" data-paused-run={a.run_id}>
                      <div className="wb-sys-r1">
                        <span className="wb-pv-t">
                          <b>{a.graph_id}</b>
                          <small>
                            <code>{a.run_id}</code> · paused {fmtWhen(a.updated_at)}
                          </small>
                        </span>
                        <span className="wb-tag warn">PAUSED_ASK</span>
                      </div>
                      <div className="wb-chiprow">
                        <Link className="btn primary sm wb-push" href={`/runs/${encodeURIComponent(a.run_id)}`}>
                          Inspect &amp; Answer
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {activeView === 'rules' && (
          <div data-testid="approvals-rules-view">
            <ApprovalGatedSystemsSection view={view} vault={vault} />
          </div>
        )}
      </div>
    </>
  )
}
