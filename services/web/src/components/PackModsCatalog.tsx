'use client'

// SPEC-0129: the Integrations catalog on /connect/systems. Every pack is a third-party integration that ships
// placeable dashboard widgets and a live probe, grouped by domain category. Live state comes only from the
// publisher's rows at /api/v1/packs/probe-status; a pack without a fresh row says so instead of claiming live.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Blocks, Plus, Search, Activity, PlugZap } from 'lucide-react'
import { HarnessConnectDrawer, type HarnessConnectTarget } from '@/components/HarnessConnectDrawer'
import { DEFAULT_CONNECT_LINKS, hasConnect, type ConnectLinks } from '@/lib/harness-connect'
import { useHubWorkspace } from '@/components/studio/HubWorkspaceProvider'
import { usePackProbes } from '@/components/usePackProbes'
import { installStateLabel, isIntegrationInstalled, setIntegrationInstalled } from '@/lib/integrations'
import { usePackWidgetsCatalog } from '@/components/studio/PackWidgetBlock'
import {
  LIVE_STATE_LABEL,
  PACK_CATEGORIES,
  addPackBlockToPage,
  countByCategory,
  filterPackCatalog,
  mergeProbeStatus,
  type CatalogPack,
  type PackCategoryFilter,
  type PackLiveState,
  type PackProbeRow,
} from '@/lib/pack-catalog'
import type { PackWidgetGroup } from '@/lib/studio-presets'

const STATE_TONE: Record<PackLiveState, string> = {
  live: 'text-emerald-500 border-emerald-500/40',
  auth_needed: 'text-amber-500 border-amber-500/40',
  degraded: 'text-orange-500 border-orange-500/40',
  offline: 'text-red-500 border-red-500/40',
  unmeasured: 'text-[var(--muted)] border-[var(--border)]',
}

const ROOM_PAGE_ID = 'home'

export function PackModsCatalog({
  initialPacks,
  initialProbes,
  initialCategory = 'All',
  roomPageId = ROOM_PAGE_ID,
  connectLinks = DEFAULT_CONNECT_LINKS,
}: {
  initialPacks?: readonly PackWidgetGroup[]
  initialProbes?: readonly PackProbeRow[]
  initialCategory?: PackCategoryFilter
  roomPageId?: string
  /** SPEC-0130: the Connect drawer's addresses, read from the server's settings by the page. */
  connectLinks?: ConnectLinks
}) {
  const { packs, source, loading } = usePackWidgetsCatalog(initialPacks)
  const { doc, setDoc } = useHubWorkspace()
  const { probes, ok: probeOk } = usePackProbes(initialProbes)
  const [category, setCategory] = useState<PackCategoryFilter>(initialCategory)
  const [query, setQuery] = useState('')
  const [inspect, setInspect] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [connecting, setConnecting] = useState<HarnessConnectTarget | null>(null)

  const catalog = useMemo(() => mergeProbeStatus(packs, probes), [packs, probes])
  const counts = useMemo(() => countByCategory(catalog), [catalog])
  const shown = useMemo(() => filterPackCatalog(catalog, category, query), [catalog, category, query])
  const noticeTimer = useRef<number | null>(null)
  const freshCount = probes.filter((p) => { const t = p?.expires_at ? Date.parse(p.expires_at) : NaN; return !Number.isFinite(t) || t >= Date.now() }).length
  const liveCount = catalog.filter((p) => p.live === 'live').length

  const addBlock = (pack: CatalogPack, widget: CatalogPack['widgets'][number]) => {
    const installing = !isIntegrationInstalled(doc, pack)
    setDoc((prev) => addPackBlockToPage(setIntegrationInstalled(prev, pack.pack_id, true), roomPageId, pack, widget))
    announce(`${installing ? `Installed ${pack.name}. ` : ''}Added the ${widget.title} widget to ${roomPageId === ROOM_PAGE_ID ? 'your Home workspace' : 'the workspace'}`)
  }
  const toggleInstall = (pack: CatalogPack) => {
    const installed = isIntegrationInstalled(doc, pack)
    setDoc((prev) => setIntegrationInstalled(prev, pack.pack_id, !installed))
    announce(installed ? `Uninstalled ${pack.name}. Widgets already on a page stay there.` : `Installed ${pack.name}`)
  }
  const announce = (message: string) => {
    setNotice(message)
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(null), 2400)
  }
  useEffect(() => () => { if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current) }, [])

  return (
    <section data-testid="pack-mods-catalog" aria-label="Integrations catalog" className="my-3 rounded-lg border border-[var(--border)] p-3 text-sm">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 flex items-center gap-2 text-base font-semibold">
          <Blocks size={16} aria-hidden="true" /> Integrations
        </h2>
        <p className="muted m-0 text-xs" data-testid="pack-mods-summary">
          {catalog.length} integrations · {catalog.filter((p) => isIntegrationInstalled(doc, p)).length} installed · {liveCount} live ·{' '}
          {probeOk === false ? 'probe publisher unavailable' : probeOk === null ? 'reading probes…' : `${freshCount} fresh probe rows`} · {source}
        </p>
      </header>
      <p className="muted mt-1 text-xs">
        An integration connects a third-party tool, runs a live health probe, and provides placeable dashboard widgets. Skills are separate.
      </p>

      <div role="group" aria-label="Integration categories" className="mt-2 flex flex-wrap gap-1">
        {(['All', ...PACK_CATEGORIES] as PackCategoryFilter[]).map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={category === c}
            data-testid={`pack-category-${c}`}
            onClick={() => setCategory(c)}
            className={`rounded-full border px-2.5 py-0.5 text-xs ${category === c ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-[var(--border)]'}`}
          >
            {c} <span className="tabular-nums opacity-70">{counts[c] ?? 0}</span>
          </button>
        ))}
      </div>

      <label className="mt-2 flex items-center gap-2 rounded-md border border-[var(--border)] px-2 py-1">
        <Search size={14} aria-hidden="true" />
        <span className="sr-only">Search integrations</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search integrations, widgets, categories..."
          className="min-w-0 flex-1 bg-transparent outline-none"
          data-testid="pack-search"
        />
      </label>

      {notice && <p role="status" className="mt-2 text-xs text-[var(--accent)]">{notice}</p>}

      {loading && catalog.length === 0 ? (
        <p className="muted mt-3">Reading the integrations catalog…</p>
      ) : shown.length === 0 ? (
        <p className="muted mt-3" data-testid="pack-empty">No integration matches this category and search.</p>
      ) : (
        <ul className="mt-3 grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((pack) => {
            const installed = isIntegrationInstalled(doc, pack)
            return (
            <li key={pack.pack_id} data-testid={`pack-card-${pack.pack_id}`} data-category={pack.category} className="rounded-md border border-[var(--border)] p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate font-semibold">{pack.name}</div>
                  <div className="muted text-xs">{pack.category} · v{pack.version}</div>
                </div>
                <span data-testid={`pack-live-${pack.pack_id}`} data-state={pack.live} className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${STATE_TONE[pack.live]}`}>
                  {LIVE_STATE_LABEL[pack.live]}
                  {typeof pack.probeRow?.latency_ms === 'number' && pack.live !== 'unmeasured' && pack.live !== 'offline' ? ` · ${pack.probeRow.latency_ms} ms` : ''}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span data-testid={`pack-install-state-${pack.pack_id}`} className={`text-xs font-medium ${installed ? 'text-[var(--accent)]' : 'muted'}`}>
                  {installStateLabel(installed, pack.live)}
                </span>
                <button
                  type="button"
                  onClick={() => toggleInstall(pack)}
                  data-testid={`pack-install-${pack.pack_id}`}
                  aria-pressed={installed}
                  aria-label={`${installed ? 'Uninstall' : 'Install'} ${pack.name}`}
                  className={`btn sm${installed ? '' : ' primary'}`}
                >
                  {installed ? 'Installed (Uninstall)' : 'Install Integration'}
                </button>
              </div>
              {pack.description && <p className="muted mt-1 line-clamp-2 text-xs">{pack.description}</p>}
              <div className="mt-2 text-xs font-medium">Widgets provided by this Integration</div>
              <ul className="mt-1 flex list-none flex-wrap gap-1 p-0">
                {pack.widgets.map((w) => (
                  <li key={w.id} className="flex items-center gap-1 rounded border border-[var(--border)] py-0.5 pl-2 pr-0.5 text-xs" data-testid={`pack-block-${pack.pack_id}-${w.id}`}>
                    <span>{w.title}</span>
                    <button
                      type="button"
                      onClick={() => addBlock(pack, w)}
                      data-testid={`pack-add-${pack.pack_id}-${w.id}`}
                      aria-label={`${installed ? 'Add Widget to Workspace' : 'Install & Add Widget'}: ${w.title} from ${pack.name}`}
                      className="flex items-center gap-0.5 rounded px-1 text-[var(--accent)] hover:bg-[var(--border)]"
                    >
                      <Plus size={12} aria-hidden="true" /> {installed ? 'Add Widget to Workspace' : 'Install & Add Widget'}
                    </button>
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex flex-wrap items-center gap-2">
              {hasConnect(pack) && (
                <button
                  type="button"
                  onClick={() => setConnecting({ pack_id: pack.pack_id, name: pack.name })}
                  data-testid={`pack-connect-${pack.pack_id}`}
                  aria-haspopup="dialog"
                  aria-label={`Connect ${pack.name}`}
                  className="flex items-center gap-1 rounded-full border border-[var(--accent)] px-2 py-0.5 text-xs text-[var(--accent)] hover:bg-[var(--border)]"
                >
                  <PlugZap size={12} aria-hidden="true" /> Connect
                </button>
              )}
              <button
                type="button"
                className="flex items-center gap-1 text-xs underline"
                aria-expanded={inspect === pack.pack_id}
                data-testid={`pack-inspect-${pack.pack_id}`}
                onClick={() => setInspect(inspect === pack.pack_id ? null : pack.pack_id)}
              >
                <Activity size={12} aria-hidden="true" /> Inspect Live
              </button>
              </div>
              {inspect === pack.pack_id && (
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-xs" data-testid={`pack-inspect-panel-${pack.pack_id}`}>
                  <dt className="muted">State</dt><dd>{LIVE_STATE_LABEL[pack.live]}</dd>
                  <dt className="muted">Probe</dt><dd>{String(pack.probe?.type ?? 'unknown')}</dd>
                  <dt className="muted">Measured</dt>
                  <dd>{pack.probeRow ? `${pack.probeRow.age_seconds ?? '?'} s ago, expires ${pack.probeRow.expires_at ?? '?'}` : 'no fresh publisher row'}</dd>
                  <dt className="muted">Mode</dt><dd>{pack.mode ?? 'unknown'}{pack.read_only ? ' · read-only' : ''}</dd>
                </dl>
              )}
            </li>
            )
          })}
        </ul>
      )}
      <HarnessConnectDrawer target={connecting} links={connectLinks} onClose={() => setConnecting(null)} />
    </section>
  )
}
