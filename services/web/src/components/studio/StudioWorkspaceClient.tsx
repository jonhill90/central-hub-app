'use client'
// /studio views behind one switcher: Widget Grid (default), Presets & Integrations (inline Studio launcher),
// and Design Picker, `?view=grid|presets|speedrun`.
import { Sparkles } from 'lucide-react'
import type { StudioSync } from '@/lib/studio-dashboards'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { parseStudioView, type StudioView } from '@/lib/page-views'
import { STUDIO_PRESETS } from '@/lib/studio-presets'
import { PageViewSwitcher, usePageView, type PageViewTab } from '../PageViewSwitcher'
import { StudioSpeedrunEngine } from '../StudioSpeedrunEngine'
import { HubPageView } from './HubPageView'
import { useHubWorkspace } from './HubWorkspaceProvider'
import { usePackWidgetsCatalog } from './PackWidgetBlock'
import { presetToHubBlocks } from './FloatingStudioDock'

const TABS: readonly PageViewTab<StudioView>[] = [
  { id: 'grid', label: 'Widget Grid' },
  { id: 'presets', label: 'Presets & Integrations' },
  { id: 'speedrun', label: 'Design Picker' },
]

function UnifiedPresetsLauncher({ switcher }: { switcher: React.ReactNode }) {
  const { setDoc, openStudio } = useHubWorkspace()
  const { packs, source } = usePackWidgetsCatalog()

  return (
    <div className="flex flex-col gap-4" data-testid="unified-presets-launcher">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {switcher}
        <button
          type="button"
          className="hub-btn-primary"
          data-testid="open-unified-studio-packs"
          onClick={() => openStudio('studio-overview')}
        >
          <Sparkles size={13} aria-hidden="true" />
          <span>Open Unified Studio</span>
        </button>
      </div>

      <section className="hub-card p-4" data-testid="studio-presets-panel">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="m-0 text-sm font-semibold text-[var(--text)]">1-Click Page Presets</h2>
            <p className="m-0 mt-0.5 text-xs text-[var(--muted)]">
              Apply any preset directly into the unified site-wide Studio workspace ({packs.length} integrations · {source}).
            </p>
          </div>
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {STUDIO_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              data-testid={`apply-preset-${preset.id}`}
              onClick={() => {
                const nextBlocks = presetToHubBlocks(preset)
                setDoc((prev) => ({
                  ...prev,
                  pages: prev.pages.map((p) => (p.id === 'studio-overview' ? { ...p, blocks: nextBlocks } : p)),
                }))
                openStudio('studio-overview')
              }}
              className="flex cursor-pointer flex-col items-start gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-left transition-colors hover:border-[var(--accent)]"
            >
              <span className="text-xs font-semibold text-[var(--text)]">{preset.label}</span>
              <span className="text-[11.5px] leading-snug text-[var(--muted)]">{preset.description}</span>
              <span className="mt-1 font-mono text-[10px] text-[var(--accent)]">
                {preset.widgets.length} widgets · Open in Studio
              </span>
            </button>
          ))}
        </div>
      </section>
    </div>
  )
}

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
        <UnifiedPresetsLauncher switcher={switcher} />
      ) : (
        <HubPageView pageId="studio-overview" liveData={liveData} showDashboardTabs sync={sync} headerExtra={switcher} />
      )}
    </div>
  )
}
