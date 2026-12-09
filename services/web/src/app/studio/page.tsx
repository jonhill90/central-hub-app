import { cookies } from 'next/headers'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { studioSync } from '@/lib/studio-dashboards-control'
import { HubPageView } from '@/components/studio/HubPageView'
import { loadTinkerLiveData } from '@/lib/tinker-data'

export const dynamic = 'force-dynamic'

async function readSessionCookie(): Promise<string | undefined> {
  try {
    return (await cookies()).get(SESSION_COOKIE)?.value
  } catch {
    return undefined
  }
}

export default async function Studio() {
  const [data, cookie] = await Promise.all([loadTinkerLiveData(), readSessionCookie()])
  const sync = studioSync(cookie)
  return <HubPageView pageId="studio-overview" liveData={data} showDashboardTabs sync={sync} />
}
