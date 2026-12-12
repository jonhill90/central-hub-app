'use client'
// IA v4 Infrastructure -> Sandboxes & Boxes (/systems/sandboxes). Dedicated single-screen page for BoxTemplateBuilder
// (?view=templates) and Active Agent Boxes (?view=active).
import Link from 'next/link'
import { ArrowUpRight, Boxes, TerminalSquare } from 'lucide-react'
import type { BoxTemplate } from '@/lib/box-templates'
import { boxModeLabel, type WbBoxList, type WbBoxStatus } from '@/lib/boxes'
import {
  SYSTEMS_SANDBOXES_VIEWS,
  parseSystemsSandboxesView,
  type SystemsSandboxesView,
} from '@/lib/connect-views'
import type { WbAgent, WbConnector } from '@/lib/workbench-catalog'
import { BoxTemplateBuilder } from './BoxTemplateBuilder'
import { ConnectViewSwitcher, useUrlSyncedView } from './ConnectViewSwitcher'

export function SystemsSandboxesClient({
  initialView = 'templates',
  state,
  templates,
  templatesNote,
  agents,
  connectors,
  canWrite,
  boxStatus,
  boxList,
  boxNote,
}: {
  initialView?: SystemsSandboxesView
  state: 'off' | 'signed_out' | 'viewer' | 'on'
  templates: BoxTemplate[]
  templatesNote?: string | null
  agents: readonly WbAgent[]
  connectors?: readonly WbConnector[] | null
  canWrite: boolean
  boxStatus: WbBoxStatus | null
  boxList: WbBoxList | null
  boxNote: string | null
}) {
  const [activeView, setActiveView] = useUrlSyncedView<SystemsSandboxesView>(
    initialView,
    parseSystemsSandboxesView,
    'templates',
  )

  const tabs = SYSTEMS_SANDBOXES_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge:
      v.id === 'templates'
        ? state === 'on' ? templates.length : undefined
        : boxStatus ? `${boxStatus.active_count}/${boxStatus.max_active}` : undefined,
  }))

  const boxes = boxList?.boxes ?? []

  return (
    <>
      <ConnectViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={setActiveView}
        ariaLabel="Sandboxes and boxes views"
        idPrefix="sys-sbx"
        testId="sandboxes-view-switcher"
        trailing={
          <Link className="btn sm" href="/systems">
            Fleet &amp; Hosts <ArrowUpRight size={13} aria-hidden="true" />
          </Link>
        }
      />

      <div
        role="tabpanel"
        id={`sys-sbx-panel-${activeView}`}
        aria-labelledby={`sys-sbx-tab-${activeView}`}
        className={`cx-view-panel ${activeView === 'templates' ? 'hub-sf-fill' : 'hub-sf-scroll'}`}
        data-view-panel={activeView}
      >
        {activeView === 'templates' && (
          <section className="sys-boxes hub-sf-fill" id="systems-box-builder" data-testid="systems-box-builder" aria-labelledby="sys-boxes-title">
            <h2 className="sys-h" id="sys-boxes-title"><Boxes size={20} aria-hidden="true" /> Box Builder &amp; Templates</h2>
            <p className="muted">Build a digest-pinned container template, preview its hardened Kubernetes Job and NetworkPolicy manifests, and dry-run or launch an agent box.</p>
            <BoxTemplateBuilder
              templates={templates}
              templatesNote={templatesNote}
              agents={agents}
              connectors={connectors}
              canWrite={canWrite}
            />
          </section>
        )}

        {activeView === 'active' && (
          <section className="wb-cpanel" data-testid="sandboxes-active-view" aria-labelledby="sbx-active-title">
            <div className="cx-panel-h">
              <h2 id="sbx-active-title">
                <TerminalSquare size={17} aria-hidden="true" />
                Active Agent Boxes <span className="wb-count">{boxStatus ? `${boxStatus.active_count} / ${boxStatus.max_active}` : '—'}</span>
              </h2>
              <Link className="btn sm" href="/agents">
                Agent Workbench <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            </div>
            <div className="wb-cbody">
              {state === 'off' && (
                <p className="needs" role="status">
                  <strong>Not connected.</strong> Loop control is off: LOOP_ENGINE_API_URL is not set, so live agent boxes cannot be read.
                </p>
              )}
              {state === 'signed_out' && (
                <p className="needs" role="status">
                  <strong>Signed out.</strong> Sign in as an admin to inspect active agent boxes.
                </p>
              )}
              {state === 'viewer' && (
                <p className="needs" role="status">
                  <strong>An admin&apos;s.</strong> Active agent boxes and terminal sessions are shown to admins (lab-admins) only.
                </p>
              )}
              {state === 'on' && !boxStatus && (
                <p className="needs" role="status">
                  Active box status could not be read{boxNote ? `: ${boxNote}` : ''}.
                </p>
              )}
              {boxStatus && (
                <>
                  <p className="muted small">{boxModeLabel(boxStatus)}</p>
                  {boxes.length === 0 ? (
                    <p className="wb-empty-s">No agent boxes have been launched yet. Switch to Box Builder &amp; Templates to run a dry-run or live launch.</p>
                  ) : (
                    <div className="wb-table-scroll">
                      <table className="wb-mt">
                        <thead>
                          <tr>
                            <th>Box</th>
                            <th>Agent</th>
                            <th>Target</th>
                            <th>Status</th>
                            <th>Mode</th>
                            <th>Command</th>
                            <th>Watch</th>
                          </tr>
                        </thead>
                        <tbody>
                          {boxes.map((b) => (
                            <tr key={b.box_id} data-box-row={b.box_id}>
                              <td><code>{b.box_id}</code><small className="muted">{b.k8s_job_name}</small></td>
                              <td><code>{b.agent_id}</code></td>
                              <td>{b.target} · <code>{b.k8s_namespace}</code></td>
                              <td><span className={`wb-tag${b.status === 'running' ? ' ok' : b.status === 'failed' ? ' warn' : ''}`}>{b.status}</span></td>
                              <td>{b.dry_run ? 'dry-run' : 'live'}</td>
                              <td><code>{b.command_summary}</code></td>
                              <td>
                                <Link className="btn sm" href={`/agents?agent=${encodeURIComponent(b.agent_id)}&tab=box`}>
                                  Open Box
                                </Link>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              )}
            </div>
          </section>
        )}
      </div>
    </>
  )
}
