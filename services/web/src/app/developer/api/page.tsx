import Link from 'next/link'
import { Code2 } from 'lucide-react'
import { API_SURFACE } from '@/lib/api-surface'
import { TOOLS } from '@/lib/workbench-catalog'
import { parseDeveloperView } from '@/lib/page-views'
import { DeveloperApiClient } from '@/components/DeveloperApiClient'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>

// API & Developer: the Hub's REST contract (103 checked operations) and hub-mcp's 37 tools. It was the third tab of
// /harness (System Architecture); `/harness?view=api` now redirects here. Both lists are checked copies in this app.
export default async function DeveloperApi({ searchParams }: { searchParams: Promise<Search> }) {
  const sp = (await searchParams) ?? {}
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view
  const initialView = parseDeveloperView(rawView)
  const mcpTools = TOOLS.filter((t) => t.group === 'hub-mcp')
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Code2 size={24} aria-hidden="true" /> API &amp; Developer</h1>
        <p className="muted">
          The Hub&apos;s REST API and the <code>hub-mcp</code> tools agents call. Topology lives on{' '}
          <Link href="/harness">System Architecture</Link>.
        </p>
      </div>
      <DeveloperApiClient initialView={initialView} apiSurface={API_SURFACE} mcpTools={mcpTools} />
    </div>
  )
}
