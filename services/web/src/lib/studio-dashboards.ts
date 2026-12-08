// Spec 0080: /studio's dashboards kept on the server, the shared half (no file, no token, no env): the API's paths, the
// shapes it answers and the sync indicator's words. The route's rules are studio-dashboards-control.ts; loop-engine keeps
// the rows (loop.studio_dashboards, its studio_dashboards.py).
//
// The studio keeps one workspace (its pages of widget cards, studio.ts) as the dashboard STUDIO_DASHBOARD_ID, so the
// one built at one desk opens at another and on a phone. With loop control off, or no sign-in, it is kept in this browser
// only, as spec 0076 kept it.

export const STUDIO_DASHBOARDS_API = '/api/v1/studio/dashboards'
export const STUDIO_DASHBOARD_ID = 'main'
export const DASHBOARD_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const DASHBOARD_NAME_MAX = 120
/** loop-engine's PAYLOAD_MAX: the workspace as UTF-8 JSON. */
export const DASHBOARD_PAYLOAD_MAX = 256 * 1024
export const DASHBOARDS_MAX = 100
export const dashboardPath = (id: string) => `${STUDIO_DASHBOARDS_API}/${encodeURIComponent(id)}`

export interface DashboardMeta { id: string; name: string; updated_by: string; created_at: string; updated_at: string; payload_chars: number }
export interface Dashboard { id: string; name: string; payload: Record<string, unknown>; updated_by: string; created_at: string; updated_at: string }

/** What the page knows on first paint: whether the server keeps dashboards for this caller (loop control on and signed
 *  in) and whether this caller may save one (an admin). */
export interface StudioSync { server: boolean; canWrite: boolean }
export const LOCAL_ONLY: StudioSync = { server: false, canWrite: false }

/** The indicator's state: local (this browser only), loading, saving, saved (on the server), read_only (read from the
 *  server, saved here only: a viewer), or error (the last save failed; this browser still has it). */
export type SyncState = 'local' | 'loading' | 'saving' | 'saved' | 'read_only' | 'error'
export const SYNC_LABELS: Record<SyncState, string> = {
  local: 'Local browser only',
  loading: 'Loading from c1…',
  saving: 'Saving to c1…',
  saved: 'Saved to c1',
  read_only: 'Read from c1 · changes stay in this browser',
  error: 'Not saved to c1 · kept in this browser',
}
/** The state a page opens in, before any request. */
export const initialSync = (s: StudioSync): SyncState => (s.server ? 'loading' : 'local')

/** The indicator once the first read answered: found or not yet saved (404) is on the server for an admin, whose next
 *  change saves it; a viewer reads a saved one and keeps changes here; loop control off is this browser only; anything
 *  else is an error, and the browser's copy stays open and is never saved over the server's. Only `saved` lets the
 *  studio save. */
export function afterLoad(r: { ok: true } | { ok: false; status: number; reason: string | null }, canWrite: boolean): SyncState {
  if (r.ok) return canWrite ? 'saved' : 'read_only'
  if (r.reason === 'loop_control_not_configured') return 'local'
  if (r.status === 404) return canWrite ? 'saved' : 'local'
  return 'error'
}
