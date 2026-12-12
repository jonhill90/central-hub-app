/**
 * Pure server+client URL `?view=` parsers for IA v4 pages.
 * Kept outside `'use client'` modules so Next.js Server Component pages can call
 * them safely without tripping the RSC client-reference boundary.
 */

export type ArchitectureView = 'overview' | 'c4' | 'api'
export type LoopsView = 'graphs' | 'schedules'
export type SignalsTab = 'feed' | 'sources'

export function parseArchitectureView(raw?: string | null): ArchitectureView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'c4' || k === 'diagram' || k === 'model') return 'c4'
  if (k === 'api' || k === 'openapi' || k === 'endpoints' || k === 'contract') return 'api'
  return 'overview'
}

export function parseLoopsView(raw?: string | null): LoopsView {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'schedules' || k === 'schedule' || k === 'triggers' || k === 'cron') return 'schedules'
  return 'graphs'
}

export function parseSignalsTab(raw?: string | null): SignalsTab {
  const k = (raw ?? '').trim().toLowerCase()
  if (k === 'sources' || k === 'source' || k === 'feeds' || k === 'catalog') return 'sources'
  return 'feed'
}
