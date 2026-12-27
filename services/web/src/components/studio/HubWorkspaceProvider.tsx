'use client'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import {
  DEFAULT_WORKSPACE_DOC,
  isEmptyRoutePage,
  migrateWorkspaceDoc,
  type HubPageDoc,
  type HubRouteSlotMode,
  type HubWorkspaceDoc,
} from '@/lib/hub-workspace-doc'
import {
  normalizeFilterValues,
  toggleSlicerValue,
  type HubFilters,
  type HubFilterValue,
} from '@/lib/studio-widget-helpers'

const STORAGE_KEY = 'central_hub_workspace_doc_v1'

interface HubWorkspaceContextValue {
  doc: HubWorkspaceDoc
  /** `{ history: false }` applies the change without an undo step (scaffolding such as opening a route page in Studio). */
  setDoc: (updater: (prev: HubWorkspaceDoc) => HubWorkspaceDoc, opts?: { history?: boolean }) => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  resetWorkspace: () => void
  studioOpen: boolean
  studioPageId: string
  studioSuspended: boolean
  setStudioSuspended: (v: boolean) => void
  widgetDrawerOpen: boolean
  setWidgetDrawerOpen: (v: boolean) => void
  openWidgetDrawer: () => void
  closeWidgetDrawer: () => void
  studioEditorOpen: boolean
  setStudioEditorOpen: (v: boolean) => void
  openStudio: (pageId?: string) => void
  openStudioDock: (pageId?: string) => void
  closeStudio: () => void
  setStudioPageId: (id: string) => void
  filters: HubFilters
  setFilter: (key: string, value: HubFilterValue) => void
  toggleFilter: (key: string, value: string) => void
  clearFilterKey: (key: string) => void
  clearFilters: () => void
  savedTick: number
}

const HubWorkspaceContext = createContext<HubWorkspaceContextValue | null>(null)

export function HubWorkspaceProvider({ children }: { children: ReactNode }) {
  const [doc, setDocState] = useState<HubWorkspaceDoc>(DEFAULT_WORKSPACE_DOC)
  const [past, setPast] = useState<HubWorkspaceDoc[]>([])
  const [future, setFuture] = useState<HubWorkspaceDoc[]>([])
  const [studioOpen, setStudioOpen] = useState(false)
  const [studioPageId, setStudioPageId] = useState('home')
  const [studioSuspended, setStudioSuspended] = useState(false)
  const [widgetDrawerOpen, setWidgetDrawerOpen] = useState(false)
  const [filters, setFilters] = useState<HubFilters>({})
  const [savedTick, setSavedTick] = useState(0)

  useEffect(() => {
    let active = true
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsedRaw = JSON.parse(raw) as { schemaVersion?: number }
        const parsed = migrateWorkspaceDoc(parsedRaw)
        if (parsed) {
          setDocState(parsed)
          // IA v3: write the upgraded v2 doc back so the migration runs once.
          if (parsedRaw.schemaVersion !== parsed.schemaVersion) localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed))
        }
      }
    } catch {
      /* ignore */
    }
    // Load canonical workspace from c1 facts-db (loop.studio_dashboards via Spec 0080) when available
    fetch('/api/v1/studio/dashboards/hub-workspace', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!active || !res?.available || !res?.dashboard?.payload) return
        const p = res.dashboard.payload as Omit<Partial<HubWorkspaceDoc>, 'pages'> & {
          pages?: Array<{ id: string; slug?: string; name?: string; kind?: HubPageDoc['kind']; blocks?: unknown[]; cards?: unknown[]; routePath?: string; routeSlotMode?: HubRouteSlotMode }>
        }
        const pages = Array.isArray(p.pages)
          ? p.pages.map((pg) => ({
              id: pg.id,
              slug: pg.slug || pg.id,
              name: pg.name || pg.id,
              kind: pg.kind || ('dashboard' as const),
              blocks: (Array.isArray(pg.blocks) ? pg.blocks : Array.isArray(pg.cards) ? pg.cards : []) as HubWorkspaceDoc['pages'][number]['blocks'],
              ...(typeof pg.routePath === 'string' && pg.routePath
                ? {
                    routePath: pg.routePath,
                    routeSlotMode: (pg.routeSlotMode === 'below' || pg.routeSlotMode === 'replace' ? pg.routeSlotMode : 'above') as HubRouteSlotMode,
                  }
                : {}),
            }))
          : []
        // schemaVersion 1 (pre IA v3) payloads are upgraded to 2; pages and custom nav survive.
        const migrated = migrateWorkspaceDoc({ ...p, pages })
        if (migrated) setDocState({ ...DEFAULT_WORKSPACE_DOC, ...migrated })
      })
      .catch(() => {
        /* local fallback already loaded */
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-theme-preset', doc.theme)
    root.setAttribute('data-density', doc.density)
    root.setAttribute('data-theme', doc.theme === 'light' ? 'light' : 'dark')
  }, [doc.theme, doc.density])

  const persist = useCallback((next: HubWorkspaceDoc) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      setSavedTick((t) => t + 1)
    } catch {
      /* ignore */
    }
    // Primary persistence: c1 facts-db loop.studio_dashboards (Spec 0080 contract: pages[].cards <= 40, depth <= 8)
    const c1Payload = {
      schemaVersion: next.schemaVersion,
      theme: next.theme,
      density: next.density,
      navGroups: next.navGroups,
      navItems: next.navItems,
      // Untouched route pages (no blocks, not replacing) are scaffolding and never leave the browser.
      pages: next.pages
        .filter((pg) => !isEmptyRoutePage(pg))
        .slice(0, 40)
        .map((pg) => ({
          id: pg.id,
          slug: pg.slug,
          name: pg.name,
          kind: pg.kind,
          cards: pg.blocks.slice(0, 40),
          ...(pg.routePath ? { routePath: pg.routePath, routeSlotMode: pg.routeSlotMode ?? 'above' } : {}),
        })),
    }
    fetch('/api/v1/studio/dashboards/hub-workspace', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
      body: JSON.stringify({ name: 'Central Hub Workspace', payload: c1Payload }),
    }).catch(() => {
      /* falls back cleanly when LOOP_ENGINE_API_URL is unset */
    })
  }, [])

  const setDoc = useCallback(
    (updater: (prev: HubWorkspaceDoc) => HubWorkspaceDoc, opts?: { history?: boolean }) => {
      setDocState((prev) => {
        const next = updater(prev)
        if (next === prev) return prev
        if (opts?.history !== false) {
          setPast((p) => [...p.slice(-39), prev])
          setFuture([])
        }
        persist(next)
        return next
      })
    },
    [persist],
  )

  const undo = useCallback(() => {
    setPast((p) => {
      if (p.length === 0) return p
      const previous = p[p.length - 1]
      setDocState((cur) => {
        setFuture((f) => [cur, ...f.slice(0, 39)])
        persist(previous)
        return previous
      })
      return p.slice(0, -1)
    })
  }, [persist])

  const redo = useCallback(() => {
    setFuture((f) => {
      if (f.length === 0) return f
      const next = f[0]
      setDocState((cur) => {
        setPast((p) => [...p.slice(-39), cur])
        persist(next)
        return next
      })
      return f.slice(1)
    })
  }, [persist])

  useEffect(() => {
    if (!studioOpen) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        const tag = (e.target as HTMLElement)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') return
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [studioOpen, undo, redo])

  const resetWorkspace = useCallback(() => {
    setDoc(() => DEFAULT_WORKSPACE_DOC)
  }, [setDoc])

  const openWidgetDrawer = useCallback(() => {
    setStudioSuspended(false)
    setStudioOpen(true)
    setWidgetDrawerOpen(true)
  }, [])

  const closeWidgetDrawer = useCallback(() => {
    setWidgetDrawerOpen(false)
  }, [])

  const openStudio = useCallback((pageId?: string) => {
    if (pageId) setStudioPageId(pageId)
    setStudioSuspended(false)
    setWidgetDrawerOpen(false)
    setStudioOpen(true)
  }, [])

  const openStudioDock = useCallback((pageId?: string) => {
    if (pageId) setStudioPageId(pageId)
    setStudioSuspended(false)
    setWidgetDrawerOpen(false)
    setStudioOpen(true)
  }, [])

  const closeStudio = useCallback(() => {
    setStudioSuspended(false)
    setWidgetDrawerOpen(false)
    setStudioOpen(false)
  }, [])

  const setFilter = useCallback((key: string, value: HubFilterValue) => {
    setFilters((prev) => {
      const normalized = normalizeFilterValues(value)
      if (normalized.length === 0) {
        const next = { ...prev }
        delete next[key]
        return next
      }
      return { ...prev, [key]: Array.isArray(value) ? normalized : normalized[0] }
    })
  }, [])

  const toggleFilter = useCallback((key: string, value: string) => {
    setFilters((prev) => {
      const nextVal = toggleSlicerValue(prev[key], value)
      if (!nextVal) {
        const next = { ...prev }
        delete next[key]
        return next
      }
      return { ...prev, [key]: nextVal }
    })
  }, [])

  const clearFilterKey = useCallback((key: string) => {
    setFilters((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const clearFilters = useCallback(() => setFilters({}), [])

  return (
    <HubWorkspaceContext.Provider
      value={{
        doc,
        setDoc,
        undo,
        redo,
        canUndo: past.length > 0,
        canRedo: future.length > 0,
        resetWorkspace,
        studioOpen,
        studioPageId,
        studioSuspended,
        setStudioSuspended,
        widgetDrawerOpen,
        setWidgetDrawerOpen,
        openWidgetDrawer,
        closeWidgetDrawer,
        studioEditorOpen: widgetDrawerOpen,
        setStudioEditorOpen: setWidgetDrawerOpen,
        openStudio,
        openStudioDock,
        closeStudio,
        setStudioPageId,
        filters,
        setFilter,
        toggleFilter,
        clearFilterKey,
        clearFilters,
        savedTick,
      }}
    >
      {children}
    </HubWorkspaceContext.Provider>
  )
}

const FALLBACK_CONTEXT: HubWorkspaceContextValue = {
  doc: DEFAULT_WORKSPACE_DOC,
  setDoc: () => {},
  undo: () => {},
  redo: () => {},
  canUndo: false,
  canRedo: false,
  resetWorkspace: () => {},
  studioOpen: false,
  studioPageId: 'home',
  studioSuspended: false,
  setStudioSuspended: () => {},
  widgetDrawerOpen: false,
  setWidgetDrawerOpen: () => {},
  openWidgetDrawer: () => {},
  closeWidgetDrawer: () => {},
  studioEditorOpen: false,
  setStudioEditorOpen: () => {},
  openStudio: () => {},
  openStudioDock: () => {},
  closeStudio: () => {},
  setStudioPageId: () => {},
  filters: {},
  setFilter: () => {},
  toggleFilter: () => {},
  clearFilterKey: () => {},
  clearFilters: () => {},
  savedTick: 0,
}

export function useHubWorkspace() {
  return useContext(HubWorkspaceContext) ?? FALLBACK_CONTEXT
}
