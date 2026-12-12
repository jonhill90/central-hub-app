import { Boxes } from 'lucide-react'
import { SystemsSandboxesClient } from '@/components/SystemsSandboxesClient'
import { parseSystemsSandboxesView } from '@/lib/connect-views'
import { sandboxesPageView } from '../../workbench-view'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)

// IA v4 depth-2 route: Infrastructure -> Sandboxes & Boxes (/systems/sandboxes). Extracts BoxTemplateBuilder out of
// /systems into its own dedicated single-screen page (?view=templates | active).
export default async function SystemsSandboxesPage(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const data = await sandboxesPageView()
  return (
    <div className="hub-sf-page" data-testid="screenfit-page">
      <div className="wb-page-head hub-sf-head">
        <h1><Boxes size={24} aria-hidden="true" /> Sandboxes &amp; Boxes</h1>
        <p className="muted">Author digest-pinned container templates, preview hardened Kubernetes Job and NetworkPolicy manifests, and inspect active agent boxes.</p>
      </div>
      <SystemsSandboxesClient
        initialView={parseSystemsSandboxesView(one(sp.view))}
        state={data.state}
        templates={data.templates.templates ?? []}
        templatesNote={data.templates.error ?? null}
        agents={data.view.agents ?? []}
        connectors={data.view.connectors}
        canWrite={data.view.canWrite}
        boxStatus={data.boxStatus}
        boxList={data.boxList}
        boxNote={data.boxNote}
      />
    </div>
  )
}
