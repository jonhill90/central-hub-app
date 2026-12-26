'use client'
// /studio's two views behind one switcher (design spec fnv1a-7e19f85e 9C + 16Y): the widget grid dashboards (default) and
// the Design Speedrun engine, `?view=grid|speedrun`. The parser lives in `@/lib/page-views` so the server page can call it.
import type { StudioSync } from '@/lib/studio-dashboards'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { parseStudioView, type StudioView } from '@/lib/page-views'
import { PageViewSwitcher, usePageView, type PageViewTab } from '../PageViewSwitcher'
import { StudioSpeedrunEngine } from '../StudioSpeedrunEngine'
import { HubPageView } from './HubPageView'
import { StudioPresetsAndWidgets } from './StudioPresetsAndWidgets'

const TABS: readonly PageViewTab<StudioView>[] = [
  { id: 'grid', label: 'Widget Grid' },
  { id: 'presets', label: 'Presets & Packs' },
  { id: 'speedrun', label: 'Design Speedrun' },
]

export function StudioWorkspaceClient({ initialView, liveData, sync }: { initialView: StudioView; liveData: TinkerLiveData; sync?: StudioSync }) {
  const [view, select] = usePageView<StudioView>(initialView, parseStudioView, 'grid')
  const switcher = (
    <PageViewSwitcher tabs={TABS} active={view} onSelect={select} ariaLabel="Studio views" idPrefix="studio" testId="studio-view-switcher" />
  )
  return (
    <div role="tabpanel" id={`studio-panel-${view}`} aria-labelledby={`studio-tab-${view}`} data-studio-view={view}>
      {view === 'speedrun' ? (
        <StudioSpeedrunEngine switcher={switcher} />
      ) : view === 'presets' ? (
        <StudioPresetsAndWidgets switcher={switcher} />
      ) : (
        <HubPageView pageId="studio-overview" liveData={liveData} showDashboardTabs sync={sync} headerExtra={switcher} />
      )}
    </div>
  )
}
