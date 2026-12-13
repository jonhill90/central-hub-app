'use client'
import { useMemo } from 'react'
import type { CpFacts } from '@/lib/control-plane'
import { PageViewSwitcher, usePageView, type PageViewTab } from '../PageViewSwitcher'
import { C4ArchitectureDiagram, type C4Facts } from './C4ArchitectureDiagram'
import { PlatformControlPlane } from './PlatformControlPlane'

import { parseArchitectureView, type ArchitectureView } from '@/lib/page-views'
export { parseArchitectureView, type ArchitectureView }

export function SystemArchitectureClient({
  initialView = 'overview',
  plane,
  c4Facts,
}: {
  initialView?: ArchitectureView
  plane: CpFacts
  c4Facts: C4Facts
}) {
  const [activeView, selectView] = usePageView<ArchitectureView>(initialView, parseArchitectureView, 'overview')
  const tabs: readonly PageViewTab<ArchitectureView>[] = useMemo(
    () => [
      { id: 'overview', label: 'Control-Plane & Seams', badge: 16 },
      { id: 'c4', label: 'C4 Model', badge: 3 },
    ],
    [],
  )

  return (
    <div className="hub-sf-fill" data-testid="system-architecture-views">
      <PageViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={selectView}
        ariaLabel="System Architecture views"
        idPrefix="arch"
        testId="harness-view-switcher"
      />

      {activeView === 'overview' && (
        <div role="tabpanel" id="arch-panel-overview" aria-labelledby="arch-tab-overview" className="hub-sf-fill hub-sf-panel">
          <PlatformControlPlane facts={plane} />
        </div>
      )}

      {activeView === 'c4' && (
        <div role="tabpanel" id="arch-panel-c4" aria-labelledby="arch-tab-c4" className="hub-sf-fill hub-sf-panel">
          <C4ArchitectureDiagram facts={c4Facts} />
        </div>
      )}
    </div>
  )
}
