import Link from 'next/link'
import { Network } from 'lucide-react'
import { loadCentralHubArchitecture } from '@/lib/architecture-likec4'
import { ArchitectureMapClient } from '@/components/ArchitectureMapClient'

export const dynamic = 'force-dynamic'

export default async function ArchitecturePage() {
  const model = await loadCentralHubArchitecture()
  return (
    <div className="hub-sf-page" data-testid="architecture-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Network size={24} aria-hidden="true" /> Architecture Map (LikeC4)</h1>
        <p className="muted">
          Interactive C4 Context and Container diagram parsed from{' '}
          <code>docs/architecture/central-hub.likec4</code>. Also see{' '}
          <Link href="/harness">System Architecture</Link>,{' '}
          <Link href="/systems">Systems</Link>, and{' '}
          <Link href="/facts">Living Knowledge Graph</Link>.
        </p>
      </div>
      <ArchitectureMapClient model={model} />
    </div>
  )
}
