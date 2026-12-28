'use client'
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  DEFAULT_WORKSPACE_DOC,
  applyBlueprintToPage,
  clearPageBlocksDoc,
  decodeWorkspaceFromC1,
  deleteBlueprint,
  duplicateBlockInPage,
  encodeWorkspaceForC1,
  isLightThemePreset,
  migrateWorkspaceDoc,
  moveBlockBetweenPages,
  normalizeThemePreset,
  resetPageBlocksDoc,
  savePageAsBlueprint,
  type HubBlock,
  type HubWorkspaceDoc,
} from '@/lib/hub-workspace-doc'
import {
  normalizeFilterValues,
  toggleSlicerValue,
  type HubFilters,
  type HubFilterValue,
} from '@/lib/studio-widget-helpers'

const STORAGE_KEY = 'central_hub_workspace_doc_v1'
/** Present while this browser holds a change the server has not accepted: `{ changedAt }` in ms. */
const UNSAVED_KEY = 'central_hub_workspace_doc_v1_unsaved'
const DASHBOARD_URL = '/api/v1/studio/dashboards/hub-workspace'

function unsavedSince(): number | null {
  try {
    const at = (JSON.parse(localStorage.getItem(UNSAVED_KEY) ?? 'null') as { changedAt?: unknown } | null)?.changedAt
    return typeof at === 'number' ? at : null
  } catch {
    return null
  }
}

interface HubWorkspaceContextValue {
  doc: HubWorkspaceDoc
  /** `{ history: false }` applies the change without an undo step (scaffolding such as opening a route page in Studio). */
  setDoc: (updater: (prev: HubWorkspaceDoc) => HubWorkspaceDoc, opts?: { history?: boolean }) => void
  undo: () => void
  redo: () => void
  canUndo: boolean
  canRedo: boolean
  resetWorkspace: () => void
  duplicateBlock: (pageId: string, blockId: string) => void
  moveBlockToPage: (fromPageId: string, toPageId: string, blockId: string) => void
  savePageBlueprint: (pageId: string, name: string, description?: string) => void
  applyPageBlueprint: (pageId: string, blueprintId: string) => void
  deletePageBlueprint: (blueprintId: string) => void
  clearPageBlocks: (pageId: string) => void
  resetPageBlocks: (pageId: string, fallbackBlocks?: HubBlock[]) => void
  studioOpen: boolean
  studioPageId: string
  studioSuspended: boolean
  setStudioSuspended: (v: boolean) => void
  drawerTab: 'widgets' | 'nav'
  setDrawerTab: (tab: 'widgets' | 'nav') => void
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

export function HubWorkspaceProvider({ children, initialDoc }: { children: ReactNode; initialDoc?: HubWorkspaceDoc }) {
  const [doc, setDocState] = useState<HubWorkspaceDoc>(initialDoc ?? DEFAULT_WORKSPACE_DOC)
  const [past, setPast] = useState<HubWorkspaceDoc[]>([])
  const [future, setFuture] = useState<HubWorkspaceDoc[]>([])
  const [studioOpen, setStudioOpen] = useState(false)
  const [studioPageId, setStudioPageId] = useState('home')
  const [studioSuspended, setStudioSuspended] = useState(false)
  const [drawerTab, setDrawerTab] = useState<'widgets' | 'nav'>('widgets')
  const [widgetDrawerOpen, setWidgetDrawerOpen] = useState(false)
  const [filters, setFilters] = useState<HubFilters>({})
  const [savedTick, setSavedTick] = useState(0)
  const [saveWarning, setSaveWarning] = useState<string | null>(null)
  /** Set by the first change made since mount: the server read in flight is then older than what is on screen. */
  const editedRef = useRef(false)
  const latestSaveRef = useRef(0)

  const saveToServer = useCallback((next: HubWorkspaceDoc, keptLocally: boolean) => {
    const save = ++latestSaveRef.current
    const unsaved = unsavedSince()
    const where = keptLocally ? 'Your change is kept in this browser only.' : 'This browser could not store it either.'
    fetch(DASHBOARD_URL, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
      body: JSON.stringify({ name: 'Central Hub Workspace', payload: encodeWorkspaceForC1(next) }),
    })
      .then(async (r) => {
        if (save !== latestSaveRef.current) return
        if (r.ok) {
          // Another tab may have left a newer unsaved change; only clear the mark this save covered.
          if (unsavedSince() === unsaved) localStorage.removeItem(UNSAVED_KEY)
          setSaveWarning(null)
          return
        }
        const body = (await r.json().catch(() => null)) as { error?: unknown } | null
        const why = typeof body?.error === 'string' ? body.error : `HTTP ${r.status}`
        setSaveWarning(`Not saved to the server (${why}). ${where}`)
      })
      .catch(() => {
        if (save === latestSaveRef.current) setSaveWarning(`Not saved to the server (it could not be reached). ${where}`)
      })
  }, [])

  useEffect(() => {
    let active = true
    let local: HubWorkspaceDoc | null = null
    try {
      const raw = localStorage.getItem(STORAGE_KEY)
      if (raw) {
        const parsedRaw = JSON.parse(raw) as { schemaVersion?: number }
        const parsed = migrateWorkspaceDoc(parsedRaw)
        if (parsed) {
          local = parsed
          setDocState(parsed)
          // IA v3: write the upgraded v2 doc back so the migration runs once.
          if (parsedRaw.schemaVersion !== parsed.schemaVersion) localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed))
        }
      }
    } catch {
      /* ignore */
    }
    // Load canonical workspace from c1 facts-db (loop.studio_dashboards via Spec 0080) when available
    fetch(DASHBOARD_URL, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        const dashboard = res?.result?.dashboard ?? res?.dashboard
        const rawPayload = dashboard?.payload
        if (!active || !res?.available || editedRef.current) return
        // A change the server never accepted wins over an older server copy, and is sent again.
        const unsaved = local ? unsavedSince() : null
        if (local && unsaved !== null) {
          const serverAt = Date.parse(dashboard?.updated_at ?? '')
          if (!rawPayload || !(serverAt > unsaved)) {
            saveToServer(local, true)
            return
          }
        }
        if (!rawPayload) return
        const decoded = decodeWorkspaceFromC1(rawPayload)
        const p = (decoded ?? rawPayload) as Record<string, unknown>
        const pages = Array.isArray(p.pages) ? p.pages : []
        const migrated = migrateWorkspaceDoc({ ...p, pages })
        if (migrated) {
          setDocState(migrated)
          if (unsaved !== null) setSaveWarning('A newer copy saved on the server replaced changes this browser had not saved.')
          try {
            localStorage.removeItem(UNSAVED_KEY)
            localStorage.setItem(STORAGE_KEY, JSON.stringify(migrated))
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => {
        /* local fallback already loaded */
      })
    return () => {
      active = false
    }
  }, [saveToServer])

  useEffect(() => {
    const root = document.documentElement
    const safeTheme = normalizeThemePreset(doc.theme)
    root.setAttribute('data-theme-preset', safeTheme)
    root.setAttribute('data-density', doc.density)
    root.setAttribute('data-theme', isLightThemePreset(safeTheme) ? 'light' : 'dark')
  }, [doc.theme, doc.density])

  const persist = useCallback((next: HubWorkspaceDoc, userEdit = true) => {
    let keptLocally = false
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      if (userEdit) localStorage.setItem(UNSAVED_KEY, JSON.stringify({ changedAt: Date.now() }))
      keptLocally = true
      setSavedTick((t) => t + 1)
    } catch {
      /* reported by the server save below if that fails too */
    }
    if (userEdit) editedRef.current = true
    // Primary persistence: c1 facts-db loop.studio_dashboards (Spec 0080 contract: pages[].cards <= 40, depth <= 8)
    saveToServer(next, keptLocally)
  }, [saveToServer])

  const setDoc = useCallback(
    (updater: (prev: HubWorkspaceDoc) => HubWorkspaceDoc, opts?: { history?: boolean }) => {
      setDocState((prev) => {
        const next = updater(prev)
        if (next === prev) return prev
        if (opts?.history !== false) {
          setPast((p) => [...p.slice(-39), prev])
          setFuture([])
        }
        // Scaffolding (`history: false`) is not a user's change, so it never outranks the server copy.
        persist(next, opts?.history !== false)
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

  const duplicateBlock = useCallback(
    (pageId: string, blockId: string) => {
      setDoc((prev) => duplicateBlockInPage(prev, pageId, blockId))
    },
    [setDoc],
  )

  const moveBlockToPage = useCallback(
    (fromPageId: string, toPageId: string, blockId: string) => {
      setDoc((prev) => moveBlockBetweenPages(prev, fromPageId, toPageId, blockId))
    },
    [setDoc],
  )

  const savePageBlueprint = useCallback(
    (pageId: string, name: string, description?: string) => {
      setDoc((prev) => savePageAsBlueprint(prev, pageId, name, description))
    },
    [setDoc],
  )

  const applyPageBlueprint = useCallback(
    (pageId: string, blueprintId: string) => {
      setDoc((prev) => applyBlueprintToPage(prev, pageId, blueprintId))
    },
    [setDoc],
  )

  const deletePageBlueprint = useCallback(
    (blueprintId: string) => {
      setDoc((prev) => deleteBlueprint(prev, blueprintId))
    },
    [setDoc],
  )

  const clearPageBlocks = useCallback(
    (pageId: string) => {
      setDoc((prev) => clearPageBlocksDoc(prev, pageId))
    },
    [setDoc],
  )

  const resetPageBlocks = useCallback(
    (pageId: string, fallbackBlocks?: HubBlock[]) => {
      setDoc((prev) => resetPageBlocksDoc(prev, pageId, fallbackBlocks))
    },
    [setDoc],
  )

  const openWidgetDrawer = useCallback(() => {
    setDrawerTab('widgets')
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
        duplicateBlock,
        moveBlockToPage,
        savePageBlueprint,
        applyPageBlueprint,
        deletePageBlueprint,
        clearPageBlocks,
        resetPageBlocks,
        studioOpen,
        studioPageId,
        studioSuspended,
        setStudioSuspended,
        drawerTab,
        setDrawerTab,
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
      {saveWarning && (
        <div className="hub-save-warning" role="status" data-testid="workspace-save-warning">
          <span>{saveWarning}</span>
          <button type="button" className="hub-chip-btn" onClick={() => setSaveWarning(null)}>
            Dismiss
          </button>
        </div>
      )}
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
  duplicateBlock: () => {},
  moveBlockToPage: () => {},
  savePageBlueprint: () => {},
  applyPageBlueprint: () => {},
  deletePageBlueprint: () => {},
  clearPageBlocks: () => {},
  resetPageBlocks: () => {},
  studioOpen: false,
  studioPageId: 'home',
  studioSuspended: false,
  setStudioSuspended: () => {},
  drawerTab: 'widgets',
  setDrawerTab: () => {},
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
