'use client'
// One shared 15s poll behind every status badge, so the top bar and the Home strip can never disagree.
import { useSyncExternalStore } from 'react'
import { CHECKING, readConnectionStatus, type ConnectionStatus } from '@/lib/connection-status'

let current: ConnectionStatus = CHECKING
let timer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

async function refresh() {
  const next = await readConnectionStatus()
  if (next.state === current.state && next.detail === current.detail) return
  current = next
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (!timer) {
    void refresh()
    timer = setInterval(() => void refresh(), 15_000)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer) {
      clearInterval(timer)
      timer = null
      current = CHECKING
    }
  }
}

export function useConnectionStatus(): ConnectionStatus {
  return useSyncExternalStore(subscribe, () => current, () => CHECKING)
}
