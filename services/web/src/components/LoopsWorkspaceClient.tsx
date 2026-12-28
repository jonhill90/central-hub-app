'use client'
import { useMemo } from 'react'
import type { RunSummary } from '@/lib/hub'
import type { GraphTopology } from '@/lib/loop-control'
import type { SchedulesView } from '@/lib/schedules'
import Link from 'next/link'
import { loopBodies } from '@/lib/loop-graph-layout'
import { LoopGovernancePanel } from './LoopGovernancePanel'
import { LoopsExplorer } from './LoopsExplorer'
import { PageViewSwitcher, usePageView, type PageViewTab } from './PageViewSwitcher'
import { ScheduledLoops, type GraphOption } from './ScheduledLoops'

import { parseLoopsView, type LoopsView } from '@/lib/page-views'
export { parseLoopsView, type LoopsView }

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

  // Loops are the topologies with a retry edge; one asked for by ?graph= stays listed so its link still opens it.
  const blueprints = useMemo(() => graphs.filter((g) => loopBodies(g).length > 0 || g.name === initialGraph), [graphs, initialGraph])

  const tabs: readonly PageViewTab<LoopsView>[] = useMemo(
    () => [
      { id: 'graphs', label: 'Blueprints', badge: blueprints.length },
      { id: 'governance', label: 'Governance' },
      {
        id: 'schedules',
        label: 'Schedules',
        badge: schedules.list ? schedules.list.schedules.length : undefined,
      },
    ],
    [blueprints.length, schedules.list],
  )

  return (
    <div className="hub-sf-fill" data-testid="loops-workspace-views">
      <PageViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={selectView}
        ariaLabel="Loops views"
        idPrefix="loops"
        testId="loops-view-switcher"
      />

      {activeView === 'graphs' ? (
        <div role="tabpanel" id="loops-panel-graphs" aria-labelledby="loops-tab-graphs" className="hub-sf-fill hub-sf-panel">
          <p className="muted small">{blueprints.length} of {graphs.length} topologies listed here: those with a retry loop. <Link href="/graphs">Graphs</Link> draws all of them.</p>
          <LoopsExplorer graphs={blueprints} source={source} note={note} initial={initialGraph} runs={runs} asOf={asOf} />
        </div>
      ) : activeView === 'governance' ? (
        <div role="tabpanel" id="loops-panel-governance" aria-labelledby="loops-tab-governance" className="hub-sf-scroll">
          <LoopGovernancePanel graphs={graphs} source={source} />
        </div>
      ) : (
        <div role="tabpanel" id="loops-panel-schedules" aria-labelledby="loops-tab-schedules" className="hub-sf-scroll">
          <ScheduledLoops view={schedules} graphs={scheduleGraphs} />
        </div>
      )}
    </div>
  )
}
