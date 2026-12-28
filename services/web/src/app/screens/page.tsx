import { headers } from 'next/headers'
import { ScreenWallClient } from '@/components/ScreenWallClient'
import { probeScreenWall } from '@/lib/screen-wall'
import { isScreenMode } from '@/lib/screen-wall-helpers'

export const dynamic = 'force-dynamic'

type Search = Promise<Record<string, string | string[] | undefined>>

// SPEC-0130: ?filter=terminal|desktop|browser|app opens the wall on that mode (the harness Connect drawer links here).
export default async function ScreensPage(props: { searchParams?: Search }) {
  const sp = props?.searchParams ? await props.searchParams : {}
  const raw = Array.isArray(sp.filter) ? sp.filter[0] : sp.filter
  const initialData = await probeScreenWall()
  // Outside a request (a unit test) there are no headers to read.
  const hubHost = await headers()
    .then((h) => h.get('x-forwarded-host') ?? h.get('host'))
    .catch(() => null)
  return <ScreenWallClient initialData={initialData} initialFilter={isScreenMode(raw) ? raw : 'all'} hubHost={hubHost} />
}
