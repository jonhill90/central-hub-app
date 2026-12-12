'use client'
// Spec 0077 + IA v4 single-screen refinement: ConnectPillars renders the two-pillar capability matrix when both pillars
// are requested, while /connect uses ConnectAiSummaryStrip (4 compact KPI tiles in one row) + ConnectProviderEgressPanel
// (?view=egress, without duplicating the MCP Gateway), /connect/harnesses uses ConnectRuntimesGrid, and /connect/systems
// (?view=boundaries) uses PlatformBoundariesGrid.
import Link from 'next/link'
import { useState } from 'react'
import { ArrowUpRight, Bot, Cpu, KeyRound, Network, Plug, PlugZap, Server, ShieldCheck } from 'lucide-react'
import { MODE_TEXT, type PillarEntry, type PillarGroup } from '@/lib/connector-pillars'
import type { HarnessView } from '@/lib/acpx'
import { providerC1Egress } from '@/lib/c1-egress'
import { CONNECTOR_STATUS_LABELS, KIND_LABELS, type ConnectorStatus, type WbModel, type WbProvider, type WorkbenchView } from '@/lib/workbench-catalog'
import { connectorPath, send, sentence } from './workbench-api'
import { BrandTile } from './BrandIcon'
import { C1EgressBadge } from './C1EgressBadge'

const GROUP_ICON: Record<string, typeof Cpu> = { models: Cpu, runtimes: Bot, 'mcp-gateway': Network }
type Probe = { status: ConnectorStatus; latency_ms: number | null; reason: string | null }

function Entry({ e, canTest, platform }: { e: PillarEntry; canTest: boolean; platform: boolean }) {
  const [probe, setProbe] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function test() {
    if (!e.testId) return
    setBusy(true)
    const r = await send<Probe>('POST', `${connectorPath(e.testId)}/test`, {})
    setBusy(false)
    setProbe(r.ok ? `${CONNECTOR_STATUS_LABELS[r.result.status]}${r.result.latency_ms !== null ? `, ${r.result.latency_ms} ms` : ''}` : sentence(r.error))
  }
  const testTitle = !e.testId ? 'Nothing saved to test yet' : !canTest ? 'Testing needs loop control on and an admin (lab-admins)' : undefined
  return (
    <article className={`cp-card s-${e.state}`} data-connector={e.id} data-state={e.state}>
      <div className="cp-top">
        {e.brand ? <BrandTile slug={e.brand} /> : <span className="wb-pmono brand-tile" aria-hidden="true">{e.id === 'mcp-slot' ? <PlugZap size={18} /> : <Plug size={18} />}</span>}
        <b className="cp-t">{e.name}</b>
        <span className={`cp-status s-${e.state}`}><i aria-hidden="true" />{e.status}</span>
      </div>
      <p className="cp-sum">{e.summary}</p>
      {platform && (
        <div className="cp-caps">
          {e.mode && <span className={`cp-mode m-${e.mode}`} data-mode={e.mode}><ShieldCheck size={12} aria-hidden="true" />{MODE_TEXT[e.mode]}</span>}
          {e.boundary && <span className="cp-boundary" data-boundary><KeyRound size={12} aria-hidden="true" />{e.boundary}</span>}
        </div>
      )}
      {e.note && <p className="cp-note">{e.note}</p>}
      <div className="cp-acts">
        <Link className="btn sm" href={e.configureHref}>{e.state === 'catalog' && e.id === 'mcp-slot' ? 'Add' : 'Configure'}</Link>
        {(platform || e.testId !== undefined) && e.id !== 'mcp-slot' && (
          <button type="button" className="btn sm" disabled={!e.testId || !canTest || busy} title={testTitle} onClick={test}>{busy ? 'Testing…' : 'Test'}</button>
        )}
        {probe && <span className="cp-probe" role="status">{probe}</span>}
      </div>
    </article>
  )
}

export function ConnectPillars({ ai, platform, canTest }: { ai: PillarGroup[]; platform: PillarEntry[]; canTest: boolean }) {
  const count = (es: readonly PillarEntry[]) => es.filter((e) => e.state === 'live').length
  const aiEntries = ai.flatMap((g) => g.entries)
  return (
    <section className="cp" data-testid="connect-pillars" aria-label="Connector pillars">
      <div className="cp-pillar" data-pillar="ai" aria-labelledby="cp-ai-title">
        <header className="cp-h">
          <h2 id="cp-ai-title"><Cpu size={18} aria-hidden="true" />AI Connectors &amp; Agent Gateways</h2>
          <span className="muted small">Pillar 1 · {count(aiEntries)} live of {aiEntries.length}</span>
        </header>
        {ai.map((g) => {
          const Icon = GROUP_ICON[g.id] ?? Plug
          return (
            <div key={g.id} className={`cp-group g-${g.id}`} data-group={g.id}>
              <h3><Icon size={15} aria-hidden="true" />{g.title}</h3>
              <div className="cp-grid">{g.entries.map((e) => <Entry key={e.id} e={e} canTest={canTest} platform={false} />)}</div>
            </div>
          )
        })}
      </div>
      <div className="cp-pillar" data-pillar="platform" aria-labelledby="cp-pf-title">
        <header className="cp-h">
          <h2 id="cp-pf-title"><Server size={18} aria-hidden="true" />Platform &amp; Infrastructure Connectors</h2>
          <span className="muted small">Pillar 2 · manage the infrastructure from the hub · {count(platform)} live of {platform.length}</span>
        </header>
        <p className="cp-rule muted small"><ShieldCheck size={13} aria-hidden="true" />Every write is approval-gated through the approval queue; every key stays in OpenBao or a Kubernetes secret, never in git or plain text.</p>
        <div className="cp-grid">{platform.map((e) => <Entry key={e.id} e={e} canTest={canTest} platform />)}</div>
      </div>
    </section>
  )
}

/** Compact single-row Models & Providers KPI strip (4 tiles, subtitle <= 16 words). */
export function ConnectAiSummaryStrip({
  view,
  harness,
  ai,
  providersOverride,
  modelsOverride,
}: {
  view: WorkbenchView
  harness: HarnessView
  ai: PillarGroup[]
  providersOverride?: readonly WbProvider[]
  modelsOverride?: readonly WbModel[]
}) {
  const live = view.state === 'on'
  const providers = providersOverride ?? view.providers ?? []
  const models = modelsOverride ?? view.models ?? []
  const connectedProviders = providers.filter((p) => p.enabled && p.status === 'connected').length
  const enabledModels = models.filter((m) => m.enabled).length
  const workers = harness.state === 'on' && harness.workers ? `${harness.workers.online} / ${harness.workers.count} online` : '—'
  const runtimeEntries = ai.filter((g) => g.id !== 'models').flatMap((g) => g.entries).filter((e) => e.id !== 'mcp-slot')
  const liveRuntimes = runtimeEntries.filter((e) => e.state === 'live').length

  return (
    <section className="cp-compact" data-testid="connect-pillars" aria-label="Models and providers summary">
      <div className="cp-kpi-row">
        <div className="cp-kpi" data-kpi="tile">
          <span className="cp-kpi-lbl"><Cpu size={14} aria-hidden="true" />Model Providers</span>
          <strong className="cp-kpi-val">{live && view.providers ? `${connectedProviders} / ${providers.length} live` : '—'}</strong>
          <small className="muted" data-kpi-subtitle="">API, open-weight, and local model endpoints</small>
        </div>
        <div className="cp-kpi" data-kpi="tile">
          <span className="cp-kpi-lbl"><Plug size={14} aria-hidden="true" />Available Models</span>
          <strong className="cp-kpi-val">{live && view.models ? `${enabledModels} / ${models.length} on` : '—'}</strong>
          <small className="muted" data-kpi-subtitle="">Enabled models ready for workbench agents</small>
        </div>
        <div className="cp-kpi" data-kpi="tile">
          <span className="cp-kpi-lbl"><Bot size={14} aria-hidden="true" />Agent Harnesses</span>
          <strong className="cp-kpi-val">{workers}</strong>
          <small className="muted" data-kpi-subtitle="">Off-cluster acpx CLI workers and queues</small>
        </div>
        <div className="cp-kpi" data-kpi="tile">
          <span className="cp-kpi-lbl"><Network size={14} aria-hidden="true" />Runtimes &amp; MCP</span>
          <strong className="cp-kpi-val">{live ? `${liveRuntimes} / ${runtimeEntries.length} live` : '—'}</strong>
          <small className="muted" data-kpi-subtitle="">Agent runtimes, c1 egress, and MCP gateway</small>
        </div>
      </div>
    </section>
  )
}

/** Dedicated single-screen Provider c1 Egress view on /connect (?view=egress), without duplicating the MCP Gateway. */
export function ConnectProviderEgressPanel({ providers }: { providers: readonly WbProvider[] }) {
  return (
    <div data-testid="connect-egress-view">
      <section className="wb-cpanel" aria-labelledby="cx-rt-egress-title">
        <div className="cx-panel-h">
          <h2 id="cx-rt-egress-title"><Network size={17} aria-hidden="true" />Provider c1 Egress &amp; Proxy Posture</h2>
          <div className="cx-view-extra">
            <Link className="btn sm" href="/connect/harnesses">Agent Harnesses <ArrowUpRight size={13} aria-hidden="true" /></Link>
            <Link className="btn sm" href="/connect/extensions?view=mcp">MCP Gateway <ArrowUpRight size={13} aria-hidden="true" /></Link>
          </div>
        </div>
        <div className="wb-cbody">
          <p className="muted small">Tracks whether c1 loop-engine pods can reach each saved model endpoint directly or via the allowlisted vps-egress proxy.</p>
          {providers.length === 0 ? (
            <p className="wb-empty-s">No saved model providers yet. Connect a provider in Providers &amp; Models to inspect c1 egress reachability.</p>
          ) : (
            <div className="cx-egress-list">
              {providers.map((p) => {
                const egress = p.c1_egress ?? providerC1Egress(p.kind, p.base_url, {})
                return (
                  <article key={p.provider_id} className="cx-egress-row" data-provider-egress={p.provider_id}>
                    <div className="cx-egress-main">
                      <b>{p.display_name}</b>
                      <small className="muted">{KIND_LABELS[p.kind]} · <code>{p.base_url}</code></small>
                    </div>
                    <C1EgressBadge egress={egress} showReachable />
                  </article>
                )
              })}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}

/** External & VPS Agent Runtimes grid on /connect/harnesses (?view=harnesses). */
export function ConnectRuntimesGrid({ ai, canTest }: { ai: PillarGroup[]; canTest: boolean }) {
  const runtimes = ai.find((g) => g.id === 'runtimes')
  if (!runtimes) return null
  return (
    <section className="wb-cpanel" aria-labelledby="cx-rt-harnesses-title">
      <div className="cx-panel-h">
        <h2 id="cx-rt-harnesses-title"><Bot size={17} aria-hidden="true" />External &amp; VPS Agent Runtimes</h2>
        <Link className="btn sm" href="/connect/systems">Service Integrations <ArrowUpRight size={13} aria-hidden="true" /></Link>
      </div>
      <div className="wb-cbody">
        <div className="cp-grid">
          {runtimes.entries.map((e) => <Entry key={e.id} e={e} canTest={canTest} platform={false} />)}
        </div>
      </div>
    </section>
  )
}

/** Platform connector secret-boundary and capability-mode cards for /connect/systems?view=boundaries. */
export function PlatformBoundariesGrid({ platform, canTest }: { platform: PillarEntry[]; canTest: boolean }) {
  return (
    <div className="cp-grid" data-testid="platform-boundaries-grid">
      {platform.map((e) => <Entry key={e.id} e={e} canTest={canTest} platform />)}
    </div>
  )
}
