'use client'
import { useEffect, useState } from 'react'
import type { PackProbeRow } from '@/lib/pack-catalog'

/** The publisher's probe rows, re-read every 15s. `ok` is null until the first read, false when it failed. */
export function usePackProbes(initialProbes?: readonly PackProbeRow[]) {
  const [probes, setProbes] = useState<readonly PackProbeRow[]>(initialProbes ?? [])
  const [ok, setOk] = useState<boolean | null>(initialProbes ? true : null)
  useEffect(() => {
    if (initialProbes) return
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const response = await fetch('/api/v1/packs/probe-status', { cache: 'no-store', signal: controller.signal })
        const data = await response.json()
        const good = response.ok && Array.isArray(data.probes)
        setProbes(good ? data.probes : [])
        setOk(good)
      } catch {
        if (!controller.signal.aborted) {
          setProbes([])
          setOk(false)
        }
      }
    }
    void refresh()
    const timer = setInterval(refresh, 15000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [initialProbes])
  return { probes, ok }
}
