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
export interface WbBoxStatus {
  live_enabled: boolean; target: 'c1' | 'local'; target_namespace: string; active_count: number; max_active: number
  // Spec 0058: always in the route's answer (off or false when loop-engine does not say); optional for older callers.
  tty_transport?: 'off' | 'k8s' | 'local'; box_tokens_enabled?: boolean; watch_default_enabled?: boolean
}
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

// --- spec 0058: the interactive terminal and the watch view -----------------------------------------------------------
// Behind HUB_ENABLE_BOX_TTY (server env, read on each request by box-tty.ts; the pages are told by a prop). The browser
// reaches a box's TTY only through the app's own /api/v1/workbench/boxes/<id>/tty* and /watch, by HTTP poll and POST:
// loop-engine also speaks RFC 6455 WebSocket on those paths, but a Next route handler cannot upgrade a connection.

export const BOX_TTY_ENV = 'HUB_ENABLE_BOX_TTY'
export const TTY_SESSION_RE = /^tty-[0-9a-f]{32}$/
export const TTY_INPUT_MAX = 8192
export const TTY_COLS_MAX = 500
export const TTY_ROWS_MAX = 200
/** How long one poll may wait for output (loop-engine's limit), and how long the terminal asks it to. */
export const TTY_WAIT_MAX = 5000
export const TTY_WAIT_MS = 2000
/** Keystrokes typed within this many milliseconds go in one POST. */
export const TTY_BATCH_MS = 20
export const WATCH_POLL_MS = 3000
export const BOX_TTY_OFF = 'the box terminal is off (HUB_ENABLE_BOX_TTY)'
export const TTY_OFF_SENTENCE = 'Interactive terminal is off — set HUB_ENABLE_BOX_TTY=1 (and loop-engine\'s LOOP_ENGINE_BOX_TTY) to enable it.'
export const WATCH_OFF_SENTENCE = 'Watch sidecar disabled'
export const TTY_TRANSPORTS = ['k8s', 'local'] as const
export const WATCH_STATUSES = ['disabled', 'ready', 'unreachable', 'box_not_running'] as const

/** The flag's value: exactly "1" or "true" is on; anything else, or unset, is off. */
export const ttyFlagOn = (v: string | undefined): boolean => v === '1' || v === 'true'

export const ttyPath = (boxId: string, sessionId?: string) => `${boxPath(boxId)}/tty${sessionId ? `/${encodeURIComponent(sessionId)}` : ''}`
export const watchPath = (boxId: string) => `${boxPath(boxId)}/watch`

export interface WbTtySession {
  session_id: string; box_id: string; transport: (typeof TTY_TRANSPORTS)[number]; cols: number; rows: number; status: 'open' | 'closed'
  created_at: string; last_activity_at: string; expires_at: string; idle_timeout_seconds: number; bytes_in: number; bytes_out: number
  exit_code: number | null; close_reason: string | null
}
export interface WbTtyOutput { session: WbTtySession; output_b64: string; offset: number; next_offset: number; closed: boolean; truncated: boolean }
export interface WbBoxWatch {
  box_id: string; enabled: boolean; status: (typeof WATCH_STATUSES)[number]; bind: string; port: number; detail: string; snapshot_b64: string | null
}

/** Base64 to bytes (atob is in every browser and in Node); anything not base64 is no bytes. */
export function decodeB64(s: string): Uint8Array {
  if (!s) return new Uint8Array(0)
  let bin: string
  try { bin = atob(s) } catch { return new Uint8Array(0) }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Bytes as text for the plain fallback, a partial UTF-8 sequence kept for the next chunk by a streaming decoder. */
export function textOf(bytes: Uint8Array, decoder: TextDecoder = new TextDecoder()): string {
  return decoder.decode(bytes, { stream: true })
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
/** A terminal's text with its escape sequences and other control characters taken out (\t, \n and \r kept, \r\n made \n). */
export function stripAnsi(s: string): string {
  return s.replace(ANSI, '').replace(/\r\n/g, '\n').replace(/\r/g, '')
}

/** The terminal's status line: transport, size, bytes each way, and how it closed. */
export function ttyStatusLine(s: WbTtySession | null): string {
  if (!s) return 'No session'
  const base = `${s.transport} · ${s.cols}×${s.rows} · ${s.bytes_in} B in · ${s.bytes_out} B out`
  if (s.status === 'open') return `open · ${base}`
  const why = [s.close_reason, s.exit_code !== null ? `exit ${s.exit_code}` : null].filter(Boolean).join(', ')
  return `closed${why ? ` (${why})` : ''} · ${base}`
}

/** A cols/rows pair clamped into loop-engine's range, or null when the size is not a real one yet. */
export function ttySize(cols: number, rows: number): { cols: number; rows: number } | null {
  if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols < 1 || rows < 1) return null
  return { cols: Math.min(TTY_COLS_MAX, Math.floor(cols)), rows: Math.min(TTY_ROWS_MAX, Math.floor(rows)) }
}

const utf8 = new TextEncoder()
/** The UTF-8 length of text: loop-engine takes at most 8192 characters and 8192 bytes an input. */
export const utf8Length = (s: string) => utf8.encode(s).length

/** Text cut into pieces of at most `max` UTF-8 bytes (so at most `max` characters), never inside a character, so no
 *  POST is over loop-engine's limit. */
export function chunkInput(s: string, max = TTY_INPUT_MAX): string[] {
  const out: string[] = []
  let cur = ''
  let bytes = 0
  for (const cp of s) {
    const n = utf8Length(cp)
    if (bytes + n > max && cur) { out.push(cur); cur = ''; bytes = 0 }
    cur += cp
    bytes += n
  }
  if (cur) out.push(cur)
  return out
}

/** Keystrokes gathered for `delayMs` and sent as one input, in order, one request at a time. */
export class InputBatcher {
  private buf = ''
  private timer: ReturnType<typeof setTimeout> | null = null
  private chain: Promise<void> = Promise.resolve()
  private closed = false
  constructor(private readonly send: (input: string) => Promise<unknown> | unknown, private readonly delayMs = TTY_BATCH_MS, private readonly max = TTY_INPUT_MAX) {}
  push(data: string): void {
    if (this.closed || !data) return
    this.buf += data
    if (utf8Length(this.buf) >= this.max) { this.flush(); return }
    if (this.timer === null) this.timer = setTimeout(() => this.flush(), this.delayMs)
  }
  /** Send what is waiting now; resolves when every send so far has finished. */
  flush(): Promise<void> {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null }
    const pieces = chunkInput(this.buf, this.max)
    this.buf = ''
    for (const p of pieces) this.chain = this.chain.then(async () => { await this.send(p) }).catch(() => undefined)
    return this.chain
  }
  dispose(): void {
    this.closed = true
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    this.buf = ''
  }
}
