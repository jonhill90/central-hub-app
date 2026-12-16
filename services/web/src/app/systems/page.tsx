import { redirect } from 'next/navigation'
import { Server } from 'lucide-react'
import { SystemsPageClient } from '@/components/SystemsPageClient'
import { capabilityRegistrySummary, queryCapabilities } from '@/lib/capability-registry'
import { isLegacySystemsBoxesQuery, parseSystemsPageView } from '@/lib/connect-views'
import { hub, type FactStats, type RunList } from '@/lib/hub'
import { fleetLive } from '@/lib/live-agents'
import { configured } from '@/lib/loop-control'
import { connectorsRead, fleetRows, healthTiles } from '@/lib/systems-command'
import { buildSystemsOverview } from '@/lib/systems-overview'
import { liveAgentsView, systemsView } from '../workbench-view'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
const settle = async <T,>(p: Promise<T>): Promise<T | null> => { try { return await p } catch { return null } }

// Spec 0011 + Spec 0077 + IA v4: Infrastructure -> Fleet & Hosts (/systems). Split into single-screen URL-synced
// ?view=fleet (Command Center & Fleet Table, default) | ?view=proxmox (Proxmox Racks & Storage).
// The redundant 8-card Connected Systems wall is retired (Service Integrations lives on /connect/systems), and
// BoxTemplateBuilder moved to /systems/sandboxes (?view=boxes|sandboxes redirects there).
export default async function Systems(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const rawView = one(sp.view)
  if (isLegacySystemsBoxesQuery(rawView)) redirect('/systems/sandboxes')

  const api = hub()
  const [px, facts, runs, sys] = await Promise.all([
    api.systems.proxmox(),
    settle<FactStats>(api.facts.stats()),
    settle<RunList>(api.runs.list({ status: null, limit: 50 })),
    systemsView(),
  ])
  // Spec 0079: after the reads above, not beside them (loop-engine takes a bounded burst of new connections).
  const agents = await liveAgentsView().catch(() => ({ workers: null, boxes: null }))
  const inCluster = Boolean(process.env.KUBERNETES_SERVICE_HOST)
  const cards = buildSystemsOverview({
    inCluster,
    loopConfigured: configured(),
    workbench: sys.view,
    runs,
    proxmox: px,
    facts,
    vault: sys.vault,
    paperclip: sys.paperclip,
  })
  const command = { cards, proxmox: px, ...connectorsRead(sys.view), paperclip: sys.paperclip, inCluster, ...agents }
  const initialView = parseSystemsPageView(rawView)
  const capSummary = capabilityRegistrySummary()
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Server size={24} aria-hidden="true" /> Fleet &amp; Hosts</h1>
        <p className="muted">Live read-only health strip, filterable fleet inventory, Proxmox hypervisor racks, and grounded capability registry.</p>
      </div>
      <SystemsPageClient
        initialView={initialView}
        tiles={healthTiles(command)}
        rows={fleetRows(command)}
        live={fleetLive(agents)}
        proxmox={px}
        capabilityCount={capSummary.total_capabilities}
        initialCapabilities={initialView === 'capabilities' ? queryCapabilities() : null}
      />
    </div>
  )
}
