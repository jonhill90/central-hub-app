// IA v4: the `/connect/*` workspace page head, one per route, with `<h1>` matching the v4 sidebar label 1:1 and zero
// duplicate horizontal page-tab rows above the single-screen ConnectViewSwitcher. Universal Screenfit: the frame is a
// `.hub-sf-page` (one viewport on desktop); each route's view panel is the `.hub-sf-scroll` pane that scrolls inside it.
import type { ReactNode } from 'react'
import { Cpu, Fingerprint, Plug, ShieldCheck, Store, TerminalSquare } from 'lucide-react'
import type { ConnectTab } from '@/lib/workbench-catalog'

const HEADS: Record<ConnectTab, { title: string; lede: string; Icon: typeof Cpu }> = {
  models: {
    title: 'Models & Providers',
    lede: 'Configure API, open-weight, and local model providers, toggle enabled models, and verify c1 egress posture.',
    Icon: Cpu,
  },
  harnesses: {
    title: 'Agent Harnesses',
    lede: 'Subscription and CLI agent harnesses (Claude Pro, Codex Plus, Gemini, Hermes, OpenClaw) and off-cluster acpx worker queues.',
    Icon: TerminalSquare,
  },
  identity: {
    title: 'Identity & SSO',
    lede: 'OpenID Connect sign-in provider, realm group RBAC gates, OIDC client registrations, and three-file replaceability.',
    Icon: Fingerprint,
  },
  connectors: {
    title: 'Service Integrations',
    lede: 'External systems and APIs agents may reach, probed keylessly, bound to agents, and labelled with c1 egress reachability.',
    Icon: Plug,
  },
  marketplace: {
    title: 'Skills & MCP',
    lede: 'Skill sources, pinned marketplace skills, the built-in 37-tool hub-mcp gateway, and external MCP server plugins.',
    Icon: Store,
  },
  policies: {
    title: 'Guardrails & Vault',
    lede: 'Default-deny policy gate, daily spend and per-agent ceilings, and the write-only secret vault across providers and connectors.',
    Icon: ShieldCheck,
  },
}

export function ConnectFrame({ tab, children }: { tab: ConnectTab; children: ReactNode }) {
  const { title, lede, Icon } = HEADS[tab]
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Icon size={24} aria-hidden="true" /> {title}</h1>
        <p className="muted">{lede}</p>
      </div>
      {children}
    </div>
  )
}
