// SPEC-0130: the universal harness Connect drawer's data. Five ways to sign a subscription harness (or GitHub) in on
// the agent box, from the most effortless to the power-user fallback. Hostnames come only from the server's settings
// (this repository is public); a raw IP is refused everywhere, and an unset address falls back to an in-app page.

export const BROKERED_HARNESSES = ['antigravity', 'claude-code', 'codex'] as const
export type BrokeredHarness = (typeof BROKERED_HARNESSES)[number]

export const CONNECT_OPTION_IDS = ['oauth', 'terminal', 'desktop', 'api-key', 'ssh'] as const
export type ConnectOptionId = (typeof CONNECT_OPTION_IDS)[number]

export const AUTH_STATES = ['pending', 'claimed', 'awaiting_code', 'verifying', 'signed_in', 'failed', 'expired'] as const
export type AuthState = (typeof AUTH_STATES)[number]
export const TERMINAL_AUTH_STATES: readonly AuthState[] = ['signed_in', 'failed', 'expired']

/** What the status route answers: never a code. */
export interface AuthSessionView {
  session_id: string
  harness: BrokeredHarness
  state: AuthState
  auth_url: string | null
  expires_in_s: number
  error?: string
}

/** The CLI's own sign-in command per pack. A pack missing here has no known CLI sign-in. */
export const LOGIN_COMMANDS: Readonly<Record<string, string>> = {
  antigravity: 'agy login --no-browser',
  'claude-code': 'claude auth login',
  codex: 'codex login',
  github: 'gh auth login --web',
}
/** The remote command the SSH fallback runs (agy lives in ~/.local/bin on the box). */
const SSH_REMOTE: Readonly<Record<string, string>> = {
  antigravity: '~/.local/bin/agy login --no-browser',
  'claude-code': 'claude auth login',
  codex: 'codex login',
  github: 'gh auth login --web',
}

export const IN_APP_TERMINAL = '/screens?filter=terminal'
export const IN_APP_DESKTOP = '/screens?filter=desktop'
export const API_KEY_FLOW = '/connect/systems?view=integrations#quick-connect'
export const SSH_HOST_PLACEHOLDER = '<agent-box-host>'

export interface ConnectLinks {
  /** https URL of the browser terminal (ttyd / Rex), or the in-app terminal wall. */
  terminal: string
  terminalConfigured: boolean
  /** https URL of the box desktop (noVNC / Neko), or the in-app desktop wall. */
  desktop: string
  desktopConfigured: boolean
  /** user@host for the SSH fallback, private DNS name only; null when not set. */
  sshTarget: string | null
}

export function isRawIp(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '')
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')
}

/** An https URL on a DNS host (a dot, not an IP), with no credentials; else null. */
export function dnsHttpsUrl(v: string | undefined | null): string | null {
  const s = (v ?? '').trim()
  if (!s) return null
  try {
    const u = new URL(s)
    if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null
    if (isRawIp(u.hostname) || !u.hostname.includes('.')) return null
    return u.toString()
  } catch {
    return null
  }
}

/** user@host where user is a login name and host a DNS name (never an IP); else null. */
export function sshTargetFrom(v: string | undefined | null): string | null {
  const s = (v ?? '').trim()
  const m = /^([a-z_][a-z0-9_-]{0,31})@([A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)+)$/.exec(s)
  if (!m || isRawIp(m[2]) || /^[\d.]+$/.test(m[2])) return null
  return `${m[1]}@${m[2].toLowerCase()}`
}

/** The drawer's addresses from the server's environment (HUB_HARNESS_TERMINAL_URL, HUB_HARNESS_DESKTOP_URL,
 *  HUB_HARNESS_SSH_TARGET). Nothing is assumed: unset means the in-app wall, or no SSH target. */
export function connectLinksFrom(env: Record<string, string | undefined>): ConnectLinks {
  const terminal = dnsHttpsUrl(env.HUB_HARNESS_TERMINAL_URL)
  const desktop = dnsHttpsUrl(env.HUB_HARNESS_DESKTOP_URL)
  return {
    terminal: terminal ?? IN_APP_TERMINAL,
    terminalConfigured: terminal !== null,
    desktop: desktop ?? IN_APP_DESKTOP,
    desktopConfigured: desktop !== null,
    sshTarget: sshTargetFrom(env.HUB_HARNESS_SSH_TARGET),
  }
}

export const DEFAULT_CONNECT_LINKS: ConnectLinks = connectLinksFrom({})

export function isBrokered(packId: string): packId is BrokeredHarness {
  return (BROKERED_HARNESSES as readonly string[]).includes(packId)
}

/** Packs that get a Connect button: every Agent Harness pack, and GitHub. */
export function hasConnect(pack: { pack_id: string; category?: string | null }): boolean {
  return pack.category === 'Agent Harnesses' || pack.pack_id === 'github'
}

export function loginCommand(packId: string): string | null {
  return LOGIN_COMMANDS[packId] ?? null
}

export function sshCommand(packId: string, target: string | null): string | null {
  const remote = SSH_REMOTE[packId]
  if (!remote) return null
  return `ssh ${target ?? `agent@${SSH_HOST_PLACEHOLDER}`} '${remote}'`
}

export interface ConnectOption {
  id: ConnectOptionId
  title: string
  badge: string
  summary: string
  available: boolean
  /** Why an option cannot be used for this pack, said plainly. */
  unavailableReason?: string
  href?: string
  command?: string | null
}

export function connectOptions(packId: string, links: ConnectLinks = DEFAULT_CONNECT_LINKS): ConnectOption[] {
  const cmd = loginCommand(packId)
  const ssh = sshCommand(packId, links.sshTarget)
  return [
    {
      id: 'oauth',
      title: '1-Click Sign-In',
      badge: 'Recommended · $0 · no SSH',
      summary: 'The agent box runs the CLI\'s own headless login; open the sign-in page, then paste the one-time code here.',
      available: isBrokered(packId),
      unavailableReason: isBrokered(packId) ? undefined : 'The sign-in broker covers Antigravity, Claude Code and Codex only.',
    },
    {
      id: 'terminal',
      title: 'Browser Terminal',
      badge: links.terminalConfigured ? 'ttyd / Rex' : 'In-app terminal wall',
      summary: 'Open a shell on the agent box in your browser and run the login command there.',
      available: true,
      href: links.terminal,
      command: cmd,
    },
    {
      id: 'desktop',
      title: 'VM Desktop (noVNC / Neko)',
      badge: links.desktopConfigured ? 'Remote desktop' : 'In-app desktop wall',
      summary: 'Finish an interactive Google / provider sign-in or MFA natively inside the agent box\'s desktop browser.',
      available: true,
      href: links.desktop,
    },
    {
      id: 'api-key',
      title: 'API Key (Vault)',
      badge: 'Optional · Bills per token',
      summary: 'Your subscription sign-in costs $0 extra and stays the default. An API key is optional pay-as-you-go, stored in the vault.',
      available: true,
      href: API_KEY_FLOW,
    },
    {
      id: 'ssh',
      title: 'SSH Command',
      badge: 'Power user',
      summary: links.sshTarget
        ? 'Copy and run this from a machine on the private network.'
        : 'The SSH host is not configured (HUB_HARNESS_SSH_TARGET); fill in the agent box\'s private DNS name.',
      available: ssh !== null,
      unavailableReason: ssh === null ? 'No CLI sign-in command is known for this pack.' : undefined,
      command: ssh,
    },
  ]
}

export function isTerminalState(s: AuthState): boolean {
  return TERMINAL_AUTH_STATES.includes(s)
}

export const STATE_LABEL: Record<AuthState, string> = {
  pending: 'Waiting for the agent box to pick this up…',
  claimed: 'The agent box is starting the CLI login…',
  awaiting_code: 'Open the sign-in page, approve, then paste the code below.',
  verifying: 'Code sent; the CLI is finishing sign-in…',
  signed_in: 'Signed in.',
  failed: 'Sign-in failed.',
  expired: 'The sign-in window closed. Start again.',
}

/** Only an https sign-in URL on a DNS host is ever rendered as a link. */
export function safeAuthUrl(v: unknown): string | null {
  return typeof v === 'string' ? dnsHttpsUrl(v) : null
}

export const ACTION_HEADERS = { 'content-type': 'application/json', 'x-central-hub-action': '1' } as const
