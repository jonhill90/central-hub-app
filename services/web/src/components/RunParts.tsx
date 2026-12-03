// Small parts shared by /runs and /runs/[runId] (spec 0022). Pure: no data is read here.
import type { RunStatus } from '@/lib/hub'

/** A stored time as the pages show it: whole seconds, UTC; `open` when there is none. */
export const when = (t: string | null, open: string) => (t ? t.replace('T', ' ').replace(/(\.\d+)?Z$/, ' UTC') : open)
/** The first 12 characters of a sha256, as /facts shows evidence hashes. */
export const short = (sha: string | null) => (sha ? sha.slice(0, 12) : '')

export function RunPill({ status }: { status: RunStatus }) {
  return <span className={`pill run run-${status}`}>{status}</span>
}
