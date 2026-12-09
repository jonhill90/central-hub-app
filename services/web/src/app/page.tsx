import { HubPageView } from '@/components/studio/HubPageView'
import { loadTinkerLiveData } from '@/lib/tinker-data'

export const dynamic = 'force-dynamic'

export default async function Hub() {
  const data = await loadTinkerLiveData()
  return <HubPageView pageId="home" liveData={data} />
}
