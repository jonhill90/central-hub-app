import { ScreenWallClient } from '@/components/ScreenWallClient'
import { probeScreenWall } from '@/lib/screen-wall'

export const dynamic = 'force-dynamic'

export default async function ScreensPage() {
  const initialData = await probeScreenWall()
  return <ScreenWallClient initialData={initialData} />
}
