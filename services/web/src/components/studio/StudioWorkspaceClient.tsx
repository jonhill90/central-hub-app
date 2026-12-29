'use client'

import type { StudioSync } from '@/lib/studio-dashboards'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { parseStudioView, type StudioView } from '@/lib/page-views'
import { usePageView } from '../PageViewSwitcher'
import { HubPageView } from './HubPageView'
import { StudioCanvas } from './StudioCanvas'

export function StudioWorkspaceClient({
  initialView,
  initialPage,
  liveData,
  sync,
}: {
  initialView: StudioView
  initialPage?: string | null
  liveData: TinkerLiveData
  sync?: StudioSync
}) {
  const [view] = usePageView<StudioView>(initialView, parseStudioView, 'canvas')

  if (view === 'dashboards' || view === 'grid') {
    return (
      <div data-studio-view={view}>
        <HubPageView pageId="studio-overview" liveData={liveData} showDashboardTabs sync={sync} />
      </div>
    )
  }

  return (
    <div data-studio-view="canvas">
      <StudioCanvas initialPage={initialPage} />
    </div>
  )
}
