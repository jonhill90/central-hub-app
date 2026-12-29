// SPEC-0128: the shapes /api/v1/profile/rules answers, and the four harnesses an operator profile is exported to.
export interface Priority { slot: number; id: string | null; directive: string | null }
export interface SoftRule { id: string; directive: string; priority: number }
export interface HardRule extends SoftRule { gate: string; injected: boolean }
export interface GateInfo { id: string; label: string; directive: string }
export interface OperatorProfile {
  slice: string; bytes: number; limit: number; omitted: string[]
  priorities: Priority[]; hard: HardRule[]; soft: SoftRule[]; gates: GateInfo[]
}
export interface StopVerdict {
  verdict: 'PASS' | 'REJECT' | 'UNCHECKED'; checked: number; unchecked: string[]
  violations: { id: string; gate: string; directive: string; match: string }[]
}

/** The names `export-profile --harness` takes; loop-engine knows each one's file, so no home folder is in the app. */
export const HARNESS_EXPORTS = [
  { id: 'antigravity', label: 'Antigravity' },
  { id: 'codex', label: 'Codex' },
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'hermes', label: 'Hermes' },
] as const
export type HarnessExport = (typeof HARNESS_EXPORTS)[number]

/** The command that installs the slice in one harness. The URL and token file stay shell variables: the page never
 *  learns either. `actor` is already limited to letters, digits, '.', '_', ':' and '-' (changeActor). */
export function exportCommand(harness: HarnessExport, actor: string): string {
  return `loop-engine export-profile --api-url "$ENGINE_URL" --token-file "$ENGINE_TOKEN_FILE" --actor ${actor} --harness ${harness.id}`
}

export interface CompareRequest {
  prompt: string
  directives?: string[]
  agent_id?: string
  model_id?: string
}

export interface CompareReply {
  text: string
  latency_ms: number
  words: number
  stop_gate: StopVerdict
}

export interface CompareResponse {
  ok: true
  model: string
  provider: string
  agent_id: string
  prompt: string
  injected_slice: string
  injected_bytes: number
  injected_rules: number
  baseline: CompareReply
  calibrated: CompareReply
}
