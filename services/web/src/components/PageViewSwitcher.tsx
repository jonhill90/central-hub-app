'use client'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'

export interface PageViewTab<T extends string> {
  id: T
  label: string
  badge?: string | number
}

export function buildPageViewSearch(
  currentSearch: string,
  viewId: string,
  defaultViewId: string,
  paramName = 'view',
): string {
  const raw = currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch
  const params = new URLSearchParams(raw)
  if (!viewId || viewId === defaultViewId) {
    params.delete(paramName)
  } else {
    params.set(paramName, viewId)
  }
  const serialized = params.toString()
  return serialized ? `?${serialized}` : ''
}

export function usePageView<T extends string>(
  initial: T,
  parse: (v: string | null) => T,
  defaultView: T,
  paramName = 'view',
): [T, (next: T) => void] {
  const [active, setActive] = useState<T>(initial)

  useEffect(() => {
    setActive(initial)
  }, [initial])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const syncFromUrl = () => {
      const sp = new URLSearchParams(window.location.search)
      setActive(parse(sp.get(paramName)))
    }
    window.addEventListener('popstate', syncFromUrl)
    return () => window.removeEventListener('popstate', syncFromUrl)
  }, [parse, paramName])

  const select = useCallback(
    (next: T) => {
      setActive(next)
      if (typeof window !== 'undefined') {
        const nextSearch = buildPageViewSearch(window.location.search, next, defaultView, paramName)
        const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`
        window.history.replaceState(null, '', nextUrl)
      }
    },
    [defaultView, paramName],
  )

  return [active, select]
}

export function PageViewSwitcher<T extends string>({
  tabs,
  active,
  onSelect,
  ariaLabel,
  idPrefix,
  testId,
  trailing,
}: {
  tabs: readonly PageViewTab<T>[]
  active: T
  onSelect: (next: T) => void
  ariaLabel: string
  idPrefix: string
  testId: string
  trailing?: ReactNode
}) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([])

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = tabs.length - 1
    if (nextIdx !== null) {
      e.preventDefault()
      const target = tabs[nextIdx]
      if (target) {
        onSelect(target.id)
        btnRefs.current[nextIdx]?.focus()
      }
    }
  }

  return (
    <div className="cx-view-bar" data-testid={testId} data-active-view={active}>
      <div className="cx-views" role="tablist" aria-label={ariaLabel}>
        {tabs.map((t, idx) => {
          const selected = t.id === active
          return (
            <button
              key={t.id}
              ref={(el) => {
                btnRefs.current[idx] = el
              }}
              type="button"
              role="tab"
              id={`${idPrefix}-tab-${t.id}`}
              aria-selected={selected}
              aria-controls={`${idPrefix}-panel-${t.id}`}
              tabIndex={selected ? 0 : -1}
              data-view-tab={t.id}
              className={`cx-view-tab${selected ? ' on' : ''}`}
              onClick={() => onSelect(t.id)}
              onKeyDown={(e) => onKeyDown(e, idx)}
            >
              <span>{t.label}</span>
              {t.badge !== undefined && <span className="cx-view-badge">{t.badge}</span>}
            </button>
          )
        })}
      </div>
      {trailing && <div className="cx-view-extra">{trailing}</div>}
    </div>
  )
}
