import { HubPageView } from '@/components/studio/HubPageView'
import { loadTinkerLiveData } from '@/lib/tinker-data'

export const dynamic = 'force-dynamic'

export default async function CustomPage({ params }: { params: Promise<{ slug: string }> }) {
  const [{ slug }, data] = await Promise.all([params, loadTinkerLiveData()])
  return <HubPageView pageId={slug} liveData={data} />
}
