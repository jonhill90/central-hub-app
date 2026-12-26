'use client'

import { createElement, useCallback, useEffect, useState } from 'react'
import type { LiveTelemetryResponse } from '@/app/api/v1/agents/live-telemetry/route'

export type DataMode = 'live' | 'mock'

export const DATA_MODE_STORAGE_KEY = 'hub.dataMode.v1'
const DATA_MODE_EVENT = 'hub:data-mode-change'

function readStoredMode(): DataMode {
  if (typeof window === 'undefined') return 'live'
  try {
    const raw = window.localStorage.getItem(DATA_MODE_STORAGE_KEY)
    return raw === 'mock' ? 'mock' : 'live'
  } catch {
    return 'live'
  }
}

export function useDataMode(): [DataMode, (next: DataMode) => void] {
  const [mode, setModeState] = useState<DataMode>('live')

  useEffect(() => {
    setModeState(readStoredMode())
    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent<DataMode>).detail
      if (detail === 'live' || detail === 'mock') setModeState(detail)
    }
    const onStorage = (e: StorageEvent) => {
      if (e.key === DATA_MODE_STORAGE_KEY) {
        setModeState(e.newValue === 'mock' ? 'mock' : 'live')
      }
    }
    window.addEventListener(DATA_MODE_EVENT, onCustom)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener(DATA_MODE_EVENT, onCustom)
      window.removeEventListener('storage', onStorage)
    }
  }, [])

  const setMode = useCallback((next: DataMode) => {
    setModeState(next)
    try {
      window.localStorage.setItem(DATA_MODE_STORAGE_KEY, next)
    } catch {
      // Storage may be blocked; state still updates in-memory.
    }
    window.dispatchEvent(new CustomEvent<DataMode>(DATA_MODE_EVENT, { detail: next }))
  }, [])

  return [mode, setMode]
}

export interface UseLiveTelemetryResult {
  mode: DataMode
  setMode: (next: DataMode) => void
  telemetry: LiveTelemetryResponse | null
  loading: boolean
  error: boolean
  refresh: () => void
}

export function useLiveTelemetry(): UseLiveTelemetryResult {
  const [mode, setMode] = useDataMode()
  const [telemetry, setTelemetry] = useState<LiveTelemetryResponse | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<boolean>(false)
  const [tick, setTick] = useState(0)

  const refresh = useCallback(() => setTick((t) => t + 1), [])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setLoading(true)
    fetch('/api/v1/agents/live-telemetry', {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error('telemetry fetch failed')
        return (await res.json()) as LiveTelemetryResponse
      })
      .then((data) => {
        if (!active) return
        setTelemetry(data)
        setError(false)
      })
      .catch(() => {
        if (!active) return
        setError(true)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [tick])

  return { mode, setMode, telemetry, loading, error, refresh }
}

export function DataModeToggle({
  mode,
  onChange,
  compact = false,
}: {
  mode: DataMode
  onChange: (next: DataMode) => void
  compact?: boolean
}) {
  return createElement(
    'div',
    {
      className: `apg-mode-seg${compact ? ' is-compact' : ''}`,
      role: 'group',
      'aria-label': 'Data mode',
      'data-testid': 'data-mode-toggle',
      'data-mode': mode,
    },
    createElement(
      'button',
      {
        type: 'button',
        className: 'apg-mode-btn',
        'aria-pressed': mode === 'live',
        onClick: () => onChange('live'),
      },
      createElement('span', {
        className: `apg-mode-dot${mode === 'live' ? ' is-live' : ''}`,
        'aria-hidden': 'true',
      }),
      'Live',
    ),
    createElement(
      'button',
      {
        type: 'button',
        className: 'apg-mode-btn',
        'aria-pressed': mode === 'mock',
        onClick: () => onChange('mock'),
      },
      'Dev Mock',
    ),
  )
}
