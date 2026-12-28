'use client'

import { useEffect, useState } from 'react'

type Probe = { pack_id: string; status: string; latency_ms: number; expires_at: string }

export function ProbeStatus() {
  const [probes, setProbes] = useState<Probe[]>([])
  useEffect(() => {
    const controller = new AbortController()
    const refresh = async () => {
      try {
        const response = await fetch('/api/v1/packs/probe-status', {
          cache: 'no-store', signal: controller.signal,
        })
        const data = await response.json()
        setProbes(response.ok && Array.isArray(data.probes) ? data.probes : [])
      } catch {
        if (!controller.signal.aborted) setProbes([])
      }
    }
    void refresh()
    const timer = setInterval(refresh, 15000)
    return () => {
      controller.abort()
      clearInterval(timer)
    }
  }, [])

  return (
    <details className="my-3 max-h-[40vh] shrink-0 overflow-auto rounded-lg border border-[var(--border)] p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        Workstation probes · {probes.length ? `${probes.length} measurements` : 'No fresh measurements'}
      </summary>
      <div className="mt-2 grid gap-x-6 sm:grid-cols-2 lg:grid-cols-3">
        {probes.map(p => (
          <div key={p.pack_id} className="flex justify-between gap-2 border-t border-[var(--border)] py-2">
            <span>{p.pack_id}</span>
            <span className="tabular-nums">{p.status.replace('_', ' ')} · {p.latency_ms} ms</span>
          </div>
        ))}
      </div>
    </details>
  )
}
