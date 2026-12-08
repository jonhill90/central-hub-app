'use client'
// Spec 0077: /connect's two pillars, side by side above the providers grid. Pillar 1, AI Connectors & Agent Gateways:
// model providers and routers, agent runtimes and workbenches, and the MCP Gateway. Pillar 2, Platform & Infrastructure
// Connectors: each card with its capability mode (read_only or approval_gated writes), its secret boundary (where the key
// is kept, never the key) and Configure / Test. Test probes a saved connector through the app's own route, an admin's
// with loop control on, as /connect/systems does; nothing else is sent. The entries are connector-pillars.ts's.
import Link from 'next/link'
import { useState } from 'react'
import { Bot, Cpu, KeyRound, Network, Plug, PlugZap, Server, ShieldCheck } from 'lucide-react'
import { MODE_TEXT, type PillarEntry, type PillarGroup } from '@/lib/connector-pillars'
import { CONNECTOR_STATUS_LABELS, type ConnectorStatus } from '@/lib/workbench-catalog'
import { connectorPath, send, sentence } from './workbench-api'
import { BrandTile } from './BrandIcon'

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
