'use client'
import { useEffect, useState } from 'react'
import { HARNESS_WORKERS_API, type WbHarnessWorkers } from '@/lib/acpx'

const REFRESH_MS = 15_000

/** The registered harness workers, re-read every 15s; see `computeLiveStatus` for what the three states mean. */
export function useHarnessWorkers(enabled: boolean): WbHarnessWorkers | null | undefined {
  const [workers, setWorkers] = useState<WbHarnessWorkers | null | undefined>(enabled ? undefined : null)
  useEffect(() => {
    if (!enabled) {
      setWorkers(null)
      return
    }
    let active = true
    const read = async () => {
      try {
        const res = await fetch(HARNESS_WORKERS_API, { credentials: 'same-origin', cache: 'no-store' })
        const data = (await res.json()) as { ok?: boolean; result?: WbHarnessWorkers }
        if (active) setWorkers(res.ok && data.ok === true && Array.isArray(data.result?.workers) ? data.result : null)
      } catch {
        if (active) setWorkers(null)
      }
    }
    void read()
    const id = setInterval(() => void read(), REFRESH_MS)
    return () => {
      active = false
      clearInterval(id)
    }
  }, [enabled])
  return workers
}
