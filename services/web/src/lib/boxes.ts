// An agent's live box as the pages see it (spec 0046): the shapes /api/v1/workbench/boxes* answers and the pure helpers
// AgentBoxWatch.tsx uses. Nothing here reads or calls anything, so the client component imports it; box-live.ts holds
// the server's checks.

export const BOX_STATUSES = ['queued', 'creating', 'running', 'succeeded', 'failed', 'stopped'] as const
export type BoxStatus = (typeof BOX_STATUSES)[number]
export const BOX_FINAL: readonly BoxStatus[] = ['succeeded', 'failed', 'stopped']
export const BOX_EVENT_KINDS = ['lifecycle', 'stdout', 'stderr', 'terminal'] as const
export type BoxEventKind = (typeof BOX_EVENT_KINDS)[number]
export const BOX_TARGETS_ALL = ['c1', 'talos', 'azure', 'local'] as const
export const BOX_ID_RE = /^bx-[0-9a-f]{8,64}$/
export const BOXES_API = '/api/v1/workbench/boxes'
export const boxPath = (id: string) => `${BOXES_API}/${encodeURIComponent(id)}`
/** The longest command or note the terminal bar sends (loop-engine's limit). */
export const COMMAND_MAX = 500
/** The programs loop-engine runs in a box (box_live.py COMMANDS), shown as the terminal bar's hint. */
export const BOX_COMMANDS = ['pwd', 'ls', 'whoami', 'id', 'uname', 'date', 'uptime', 'df', 'du', 'ps', 'cat', 'head', 'tail', 'wc', 'stat', 'echo', 'true', 'git'] as const
export const WATCH_INTERVAL_MS = 2000

export interface WbBox {
  box_id: string; agent_id: string; run_id: string | null; target: (typeof BOX_TARGETS_ALL)[number]
  k8s_namespace: string; k8s_job_name: string; pod_name: string | null; status: BoxStatus; exit_code: number | null
  command_summary: string; created_by: string; dry_run: boolean; log_lines_read: number
  started_at: string | null; finished_at: string | null; created_at: string; updated_at: string
}
export interface WbBoxEvent { seq: number; kind: BoxEventKind; line: string; created_at: string }
export interface WbBoxDetail { box: WbBox; events: WbBoxEvent[]; last_seq: number; more: boolean; live_enabled: boolean; refresh_error: string | null }
export interface WbBoxList { boxes: WbBox[]; count: number; limit: number; live_enabled: boolean; active_count: number }
export interface WbBoxStatus { live_enabled: boolean; target: 'c1' | 'local'; target_namespace: string; active_count: number; max_active: number }
export interface WbBoxExec { box: WbBox; events: WbBoxEvent[]; exit_code: number | null; duration_ms: number | null }

export const isFinal = (s: BoxStatus) => BOX_FINAL.includes(s)

/** The feed's events after a read: the old ones and the new, each seq once, in order. */
export function mergeEvents(old: readonly WbBoxEvent[], add: readonly WbBoxEvent[]): WbBoxEvent[] {
  const seen = new Map(old.map((e) => [e.seq, e]))
  for (const e of add) seen.set(e.seq, e)
  return [...seen.values()].sort((a, b) => a.seq - b.seq)
}

/** What the terminal bar sends: a line starting '#' is a note, anything else a command. */
export function terminalBody(input: string): { command: string } | { note: string } | { error: string } {
  const t = input.trim()
  if (!t) return { error: 'Type a command or a # note' }
  if ([...t].length > COMMAND_MAX) return { error: `At most ${COMMAND_MAX} characters` }
  if (t.startsWith('#')) {
    const note = t.slice(1).trim()
    return note ? { note } : { error: 'A note has text after #' }
  }
  return { command: t }
}

/** The status bar's words: live boxes on, or the honest preview mode. */
export function boxModeLabel(s: WbBoxStatus | null): string {
  if (!s) return 'Box status unavailable'
  return s.live_enabled ? `Live K8s boxes enabled · ${s.target} · ${s.target_namespace} · ${s.active_count}/${s.max_active} active`
    : 'Manifest preview mode · dry-run launch available'
}
