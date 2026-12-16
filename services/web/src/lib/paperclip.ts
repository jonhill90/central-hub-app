// Spec 0059: Paperclip's status as loop-engine answers it (GET /workbench/paperclip/status), shared by the route module
// (paperclip-control.ts) and /connect/systems' card. loop-engine's Paperclip adapter is behind a switch that is off by
// default (LOOP_ENGINE_PAPERCLIP_ENABLED): off, every Paperclip action answers `paperclip_disabled` and nothing is called.
// On c1, Paperclip on the VPS is reached only through the vps-egress proxy, so the card says what is still missing.
import type { C1Egress } from './c1-egress'

export const PAPERCLIP_STATUS_API = '/api/v1/workbench/paperclip/status'
export const PAPERCLIP_OVERVIEW_API = '/api/v1/workbench/paperclip/overview'
export interface PaperclipAction { action: string; summary: string; params: string[]; writes: boolean }
export interface PaperclipStatus {
  enabled: boolean; proxy: { configured: boolean; hosts: number }; c1_egress: C1Egress; actions: PaperclipAction[]; connectors: string[]
}
export interface PaperclipAgent {
  id: string; name: string; role: string | null; adapterType: string | null; status: string; updatedAt: string | null
}
export interface PaperclipTask {
  id: string; identifier: string | null; title: string; status: string; priority: string | null; assigneeAgentId: string | null; updatedAt: string | null
}
export interface PaperclipRoutine {
  id: string; title: string; status: string; assigneeAgentId: string | null; cronExpression: string | null; updatedAt: string | null
}
export interface PaperclipOverview {
  enabled: boolean; connector_id: string | null; company: string | null
  agents: PaperclipAgent[]; tasks: PaperclipTask[]; routines: PaperclipRoutine[]; note: string | null
}
/** What the card knows on first paint: off (loop control off), signed_out, on with the status, or error with the reason. */
export interface PaperclipView { state: 'off' | 'signed_out' | 'on' | 'error'; status: PaperclipStatus | null; note: string | null }
/** Live VPS fleet snapshot for /agents, /work, /loops and /chat: off, signed_out, on, or error. */
export interface PaperclipOverviewView { state: 'off' | 'signed_out' | 'on' | 'error'; overview: PaperclipOverview | null; note: string | null }
