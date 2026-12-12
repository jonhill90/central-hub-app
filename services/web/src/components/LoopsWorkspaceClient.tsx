'use client'
import { useMemo } from 'react'
import type { RunSummary } from '@/lib/hub'
import type { GraphTopology } from '@/lib/loop-control'
import type { SchedulesView } from '@/lib/schedules'
import { LoopsExplorer } from './LoopsExplorer'
import { PageViewSwitcher, usePageView, type PageViewTab } from './PageViewSwitcher'
import { ScheduledLoops, type GraphOption } from './ScheduledLoops'

export type LoopsView = 'graphs' | 'schedules'

export function parseLoopsView(raw?: string | null): LoopsView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'schedules' || k === 'schedule' || k === 'triggers' || k === 'cron') return 'schedules'
  return 'graphs'
}

export function LoopsWorkspaceClient({
  initialView = 'graphs',
  graphs,
  source,
  note,
  initialGraph,
  runs,
  asOf,
  schedules,
  scheduleGraphs,
}: {
  initialView?: LoopsView
  graphs: GraphTopology[]
  source: 'live' | 'bundled'
  note?: string | null
  initialGraph?: string | null
  runs?: RunSummary[] | null
  asOf?: string | null
  schedules: SchedulesView
  scheduleGraphs: GraphOption[]
}) {
  const [activeView, selectView] = usePageView<LoopsView>(initialView, parseLoopsView, 'graphs')

  const tabs: readonly PageViewTab<LoopsView>[] = useMemo(
    () => [
      { id: 'graphs', label: 'Playbook Graphs', badge: graphs.length },
      {
        id: 'schedules',
        label: 'Scheduled Triggers',
        badge: schedules.list ? schedules.list.schedules.length : undefined,
      },
    ],
    [graphs.length, schedules.list],
  )

  return (
    <div className="flex flex-col gap-3" data-testid="loops-workspace-views">
      <PageViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={selectView}
        ariaLabel="Loops views"
        idPrefix="loops"
        testId="loops-view-switcher"
      />

      {activeView === 'graphs' ? (
        <div role="tabpanel" id="loops-panel-graphs" aria-labelledby="loops-tab-graphs">
          <LoopsExplorer graphs={graphs} source={source} note={note} initial={initialGraph} runs={runs} asOf={asOf} />
        </div>
      ) : (
        <div role="tabpanel" id="loops-panel-schedules" aria-labelledby="loops-tab-schedules">
          <ScheduledLoops view={schedules} graphs={scheduleGraphs} />
        </div>
      )}
    </div>
  )
}
