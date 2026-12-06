// Spec 0049: the Connect workspace's page head, one per section; the sections' tab strip is ConnectClient's.
import type { ReactNode } from 'react'
import { Cpu, Fingerprint, Server, ShieldCheck, Store } from 'lucide-react'
import type { ConnectTab } from '@/lib/workbench-catalog'

const HEADS: Record<ConnectTab, { title: string; lede: string; Icon: typeof Cpu }> = {
  models: { title: 'AI Models & Harnesses', lede: 'Every model provider and subscription harness in one grid, narrowed by lane, and the models agents may run on.', Icon: Cpu },
  identity: { title: 'Identity & Access', lede: 'How people sign in, which groups are let in and which may change things, and the identity providers sign-in can use.', Icon: Fingerprint },
  connectors: { title: 'Systems & Infrastructure', lede: 'The systems agents may reach, each saved, probed with no key and bound to agents, and hub-mcp\'s tools.', Icon: Server },
  marketplace: { title: 'Marketplaces, Plugins & Skills', lede: 'Where agents\' skills and plugins come from: the bundled marketplace, added marketplaces and repositories, and skills written here.', Icon: Store },
  policies: { title: 'Guardrails & Vault', lede: 'The policy gate, budgets and today\'s spend, and the write-only vault that keeps every key.', Icon: ShieldCheck },
}

export function ConnectFrame({ tab, children }: { tab: ConnectTab; children: ReactNode }) {
  const { title, lede, Icon } = HEADS[tab]
  return (
    <>
      <div className="wb-page-head">
        <h1><Icon size={24} aria-hidden="true" /> {title}</h1>
        <p className="muted">{lede}</p>
      </div>
      {children}
    </>
  )
}
