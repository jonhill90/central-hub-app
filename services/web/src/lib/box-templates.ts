// Spec 0050: the agent-box templates' names, shapes and rules (loop.box_templates, through loop-engine's
// /workbench/box-templates), shared by the server's route module (box-templates-control.ts) and /agents' Box Builder, so
// a page imports nothing that reads a file or a token. The server's first read is `listBoxTemplates()` in
// box-templates-control.ts (and `agentsView` in app/workbench-view.ts).
//
// A template is a digest-pinned image, an argv command (never `sh -c` and a string), CPU, memory, disk and time bounds,
// an egress policy and the connectors it is meant for. Nothing in it may look like a key.

export const EGRESS_POLICIES = ['deny_all', 'loop_engine_only', 'https_allowlist'] as const
export type EgressPolicy = (typeof EGRESS_POLICIES)[number]
export const EGRESS_POLICY_LABELS: Record<EgressPolicy, string> = {
  deny_all: 'Deny all (no egress, not even DNS)', loop_engine_only: 'loop-engine only (DNS + loop-engine)', https_allowlist: 'HTTPS allowlist (443 to public hosts)',
}
export const TEMPLATE_ID_RE = /^bt-[0-9a-f]{16}$/
export const TEMPLATE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/
export const PINNED_IMAGE_RE = /^[a-z0-9][a-z0-9./:_-]{0,200}@sha256:[0-9a-f]{64}$/
export const SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
export const DEFAULT_COMMAND: readonly string[] = ['sleep', '1800']
export const TEMPLATE_DESCRIPTION_MAX = 1000
export const COMMAND_MAX_ARGS = 16
export const COMMAND_ARG_MAX = 256
export const HOSTS_MAX = 16
export const CONNECTORS_MAX = 16
/** Each bound: [lowest, highest, default], as loop-engine's BOUNDS (box_templates.py). */
export const TEMPLATE_BOUNDS = {
  cpu_millicores: [100, 4000, 500], memory_mb: [128, 8192, 512], ephemeral_mb: [128, 10240, 1024], timeout_seconds: [60, 7200, 1800],
} as const
export type TemplateBound = keyof typeof TEMPLATE_BOUNDS
export const BOX_TEMPLATES_API = '/api/v1/workbench/box-templates'
export const BOX_TEMPLATE_PREVIEW_API = '/api/v1/workbench/box-templates/preview'
export const boxTemplatePath = (id: string) => `${BOX_TEMPLATES_API}/${encodeURIComponent(id)}`

export interface BoxTemplate {
  template_id: string; name: string; description: string; base_image: string; command: string[]
  cpu_millicores: number; memory_mb: number; ephemeral_mb: number; timeout_seconds: number
  egress_policy: EgressPolicy; allowed_hosts: string[]; connector_ids: string[]
  created_by: string; created_at: string; updated_at: string
}
export interface BoxTemplateList { box_templates: BoxTemplate[]; count: number }
/** An unsaved template's manifests (POST .../preview): nothing is kept. */
export interface BoxTemplatePreview {
  agent_id: string; image: string; image_pinned: boolean; command: string[]; egress_policy: EgressPolicy; loop_namespace: string
  manifest_yaml: string; checklist: { id: string; label: string; ok: boolean }[]; checks_passed: number; checks_total: number
}
/** What /agents knows on first paint: `templates` (empty unless read) and, when they could not be read, why. */
export interface BoxTemplatesRead { templates: BoxTemplate[]; error?: string }

// loop-engine's box_runner.SHELLS and SHELL_CHARS.
const SHELLS = new Set(['sh', 'bash', 'ash', 'dash', 'zsh', 'ksh', 'mksh', 'csh', 'tcsh', 'fish', 'busybox', 'env'])
const INTERPRETERS = new Set(['python', 'python3', 'perl', 'ruby', 'node', 'php', 'lua'])
const SHELL_CHARS = /[;|&$`<>\\\n\r]/
const NOT_PRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
// loop-engine's PRIVATE_SUFFIXES (box_templates.py); the overlay suffix is split so this file holds no such name.
const LOCAL = new RegExp(String.raw`^(localhost|\[?::1\]?)$|\.(local|internal|lan|home\.arpa|localdomain|corp|intranet|ts\.${'n'}et|svc|svc\.cluster\.local)$`, 'i')
const ADDRESS = /^\d+\.\d+\.\d+\.\d+$|^\[.*\]$|:/
const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/

/** Why an argv is refused, or null: 1 to 16 printable strings with no shell metacharacter; never a shell, nor an
 *  interpreter given -c or -e. loop-engine checks it again (and for keys). */
export function commandProblem(v: unknown): string | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > COMMAND_MAX_ARGS) return `The command is an argv: 1 to ${COMMAND_MAX_ARGS} arguments, never a shell string`
  for (const a of v) {
    if (typeof a !== 'string' || a.length < 1 || a.length > COMMAND_ARG_MAX) return `Each argument is 1 to ${COMMAND_ARG_MAX} characters`
    if (SHELL_CHARS.test(a) || NOT_PRINTABLE.test(a)) return 'No argument holds a shell metacharacter (; | & $ ` < > \\) or a control character'
  }
  const program = (v[0] as string).split('/').pop() ?? ''
  if (SHELLS.has(program)) return 'The command runs a program, never a shell: an argv such as ["sleep", "1800"]'
  if (INTERPRETERS.has(program.replace(/[0-9.]+$/, '')) && v.slice(1).some((a) => a === '-c' || a === '-e' || a === '--eval')) return 'The command does not hand an interpreter code to run (-c, -e)'
  return null
}

/** Why an allowed host is refused, or null: a public DNS name, never an address, loopback, a cluster Service or a private name. */
export function hostProblem(v: unknown): string | null {
  if (typeof v !== 'string' || v.length < 1 || v.length > 253) return 'Each allowed host is a DNS name of 1 to 253 characters'
  const host = v.toLowerCase().replace(/\.$/, '')
  if (ADDRESS.test(host)) return 'Each allowed host is a name, never an address'
  if (!host.includes('.') || LOCAL.test(host) || !HOST.test(host)) return 'Each allowed host is a public DNS name, never loopback, a cluster Service or a private name'
  return null
}

/** Why a bound is refused, or null. */
export function boundProblem(key: TemplateBound, v: unknown): string | null {
  const [low, high] = TEMPLATE_BOUNDS[key]
  return Number.isInteger(v) && (v as number) >= low && (v as number) <= high ? null : `${key} is a whole number from ${low} to ${high}`
}

/** Why the egress policy and its hosts do not fit, or null: only https_allowlist names hosts, and it names 1 to 16. */
export function egressProblem(policy: EgressPolicy, hosts: readonly string[]): string | null {
  if (policy === 'https_allowlist' && hosts.length === 0) return 'An HTTPS allowlist names 1 to 16 hosts'
  if (policy !== 'https_allowlist' && hosts.length > 0) return 'Only an HTTPS allowlist names hosts'
  if (hosts.length > HOSTS_MAX) return `At most ${HOSTS_MAX} hosts`
  if (new Set(hosts.map((h) => h.toLowerCase())).size !== hosts.length) return 'Each host once'
  return null
}
