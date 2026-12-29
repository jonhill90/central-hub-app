import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { studioSync } from '@/lib/studio-dashboards-control'
import { StudioWorkspaceClient } from '@/components/studio/StudioWorkspaceClient'
import { parseStudioView } from '@/lib/page-views'
import { loadTinkerLiveData } from '@/lib/tinker-data'

export const dynamic = 'force-dynamic'

type Search = Record<string, string | string[] | undefined>

async function readSessionCookie(): Promise<string | undefined> {
  try {
    return (await cookies()).get(SESSION_COOKIE)?.value
  } catch {
    return undefined
  }
}

export default async function Studio(props: { searchParams?: Promise<Search> }) {
  const [data, cookie, sp] = await Promise.all([
    loadTinkerLiveData(),
    readSessionCookie(),
    props?.searchParams ?? Promise.resolve({} as Search),
  ])
  const sync = studioSync(cookie)
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view
  const rawPage = Array.isArray(sp.page) ? sp.page[0] : sp.page
  return (
    <StudioWorkspaceClient
      initialView={parseStudioView(rawView)}
      initialPage={rawPage}
      liveData={data}
      sync={sync}
    />
  )
}
