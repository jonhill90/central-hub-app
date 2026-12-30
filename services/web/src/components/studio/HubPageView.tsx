'use client'
import { useEffect, useState, type ReactNode } from 'react'
import { LayoutDashboard, Pencil, Plus, Trash2 } from 'lucide-react'
import { LOCAL_ONLY, SYNC_LABELS, initialSync, type StudioSync } from '@/lib/studio-dashboards'
import type { TinkerLiveData } from '@/lib/tinker-data'
import { HubBlockRenderer } from './HubBlockRenderer'
import { HubInlineWidgetGrid } from './HubInlineWidgetGrid'
import { useHubWorkspace } from './HubWorkspaceProvider'
import { NowStrip } from '@/components/control/NowStrip'
import { SignalFirstHome } from '@/components/control/SignalFirstHome'
import { DevMockBadge, useDevMock } from '@/components/control/DevMockContext'
import { TasteConstraintDeck } from '@/components/control/TasteConstraintDeck'
import { DecisionCards } from '@/components/control/DecisionCards'

export function HubPageView({
  pageId,
  liveData,
  showDashboardTabs = false,
  sync = LOCAL_ONLY,
  headerExtra,
}: {
  pageId: string
  liveData: TinkerLiveData
  showDashboardTabs?: boolean
  sync?: StudioSync
  /** Rendered at the start of the dashboard toolbar's right side (the /studio view switcher). */
  headerExtra?: ReactNode
}) {
  const { doc, setDoc, studioOpen, studioSuspended, openStudio, setStudioPageId } = useHubWorkspace()
  const { devMock } = useDevMock()
  const syncState = initialSync(sync)
  const [activeDashId, setActiveDashId] = useState(pageId)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [controlTab, setControlTab] = useState<'decisions' | 'taste'>('decisions')

  const dashPages = doc.pages.filter((p) => p.kind === 'dashboard')
  const targetId = showDashboardTabs ? activeDashId : pageId
  const page =
    doc.pages.find((p) => p.id === targetId || p.slug === targetId) ||
    (showDashboardTabs ? dashPages[0] : doc.pages[0])

  useEffect(() => {
    if (page?.id) setStudioPageId(page.id)
  }, [page?.id, setStudioPageId])

  const createDash = () => {
    const trimmed = newName.trim()
    if (!trimmed) return
    const slug =
      trimmed
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `dash-${Date.now()}`
    const id = `dash-${slug}-${Date.now().toString(36)}`
    setDoc((prev) => ({
      ...prev,
      pages: [
        ...prev.pages,
        {
          id,
          slug,
          name: trimmed,
          kind: 'dashboard',
          blocks: [
            {
              id: `hdr-${id}`,
              type: 'PageHeader',
              props: {
                title: trimmed,
                subtitle: 'Custom Central Hub dashboard — click Edit in Studio to add widgets',
                badge: 'Dashboard',
                ctaLabel: '',
                ctaHref: '/',
              },
            },
          ],
        },
      ],
    }))
    setActiveDashId(id)
    setNewName('')
    setCreating(false)
    openStudio(id)
  }

  const deleteDash = (id: string) => {
    if (dashPages.length <= 1) return
    setDoc((prev) => ({ ...prev, pages: prev.pages.filter((p) => p.id !== id) }))
    if (activeDashId === id) {
      const next = dashPages.find((p) => p.id !== id)
      if (next) setActiveDashId(next.id)
    }
  }

  return (
    <>
      <section aria-label={page.name} className={showDashboardTabs ? 'hub-sf-page' : 'flex flex-col gap-4'} data-testid={showDashboardTabs ? 'screenfit-page' : undefined}>
        {showDashboardTabs && (
          <header className="hub-puck-toolbar hub-sf-head flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border)] pb-3">
            <div className="flex min-w-0 max-w-full flex-nowrap items-center gap-2 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
              <div className="mr-1 flex shrink-0 items-center gap-2">
                <LayoutDashboard size={17} className="text-[var(--accent)]" />
                <h1 className="m-0 text-lg font-semibold tracking-tight text-[var(--text)]">Dashboards</h1>
              </div>

              {dashPages.map((p) => {
                const active = p.id === page.id
                return (
                  <div
                    key={p.id}
                    className={`inline-flex shrink-0 items-center rounded-lg border text-xs font-medium transition-colors ${
                      active
                        ? 'border-[color:color-mix(in_srgb,var(--accent)_45%,transparent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border-strong)] hover:text-[var(--text)]'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDashId(p.id)
                        setStudioPageId(p.id)
                      }}
                      className="cursor-pointer whitespace-nowrap border-0 bg-transparent px-3 py-1.5 text-inherit"
                    >
                      {p.name}
                    </button>
                    {dashPages.length > 1 && active && (
                      <button
                        type="button"
                        title="Delete dashboard"
                        onClick={() => deleteDash(p.id)}
                        className="mr-1 cursor-pointer rounded border-0 bg-transparent p-1 text-[var(--muted)] hover:text-[var(--danger)]"
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                )
              })}

              {creating ? (
                <div className="inline-flex items-center gap-1.5">
                  <input
                    autoFocus
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') createDash()
                      if (e.key === 'Escape') setCreating(false)
                    }}
                    placeholder="Dashboard name…"
                    className="hub-studio-input w-36"
                  />
                  <button type="button" onClick={createDash} className="hub-btn-primary text-xs">
                    Add
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => setCreating(true)} className="hub-chip-btn border-dashed">
                  <Plus size={12} /> New Page
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {headerExtra}
              <span
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] text-[var(--muted)]"
                data-testid="studio-sync"
                data-sync={syncState}
              >
                {SYNC_LABELS[syncState]}
              </span>
              <button type="button" onClick={() => openStudio(page.id)} className="hub-btn-primary">
                <Pencil size={13} /> Edit in Studio
              </button>
            </div>
          </header>
        )}

        <div
          className={`hub-puck-render flex flex-col gap-4${showDashboardTabs ? ' hub-sf-scroll' : ''}`}
          data-testid={showDashboardTabs ? 'studio-canvas' : 'home-workspace'}
        >
          {devMock && (
            <div className="dev-mock-banner" role="status" data-testid="dev-mock-mode-banner">
              <DevMockBadge label="DEV MOCK MODE" />
              <span>Previewing client-side sample fixtures. Turn off Dev Mock in the top bar for backend state.</span>
            </div>
          )}
          {!showDashboardTabs && (
            <>
              <NowStrip
                onJump={(target) => {
                  setControlTab(target)
                  const el = document.getElementById('control-surface')
                  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' })
                }}
              />
              <SignalFirstHome />
            </>
          )}
          {studioOpen && !studioSuspended ? (
            <HubInlineWidgetGrid page={page} liveData={liveData} editable />
          ) : (
            page.blocks.map((block) => (
              <HubBlockRenderer key={block.id} block={block} liveData={liveData} />
            ))
          )}
          {!showDashboardTabs && (
            <section
              id="control-surface"
              aria-label="Control Surface"
              data-testid="control-surface-section"
              className="flex min-w-0 flex-col gap-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
                  Control Surface
                </span>
                <div className="flex items-center gap-1.5" role="tablist" aria-label="Control surface views">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={controlTab === 'decisions'}
                    onClick={() => setControlTab('decisions')}
                    className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      controlTab === 'decisions'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    Decision Cards
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={controlTab === 'taste'}
                    onClick={() => setControlTab('taste')}
                    className={`cursor-pointer rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      controlTab === 'taste'
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    Taste &amp; Constraints
                  </button>
                </div>
              </div>
              {controlTab === 'decisions' ? <DecisionCards /> : <TasteConstraintDeck />}
            </section>
          )}
        </div>
      </section>
    </>
  )
}
