// Who is looking, and which runs wait on a person, for the top bar's account menu and bell and for /profile
// (spec 0029). Server-side only: the session cookie is unsealed here and never leaves; the browser gets the name, the
// subject, the groups, the expiry and the identity provider's public account page, nothing else. The pending asks come
// through the one data client (hub.ts); any failure is the typed absence { known: false }, never a made-up zero.
import { cookies } from 'next/headers'
import { loadConfig, loadPluggableAuthConfig } from './auth/config'
import { deriveKey, unseal } from './auth/crypto'
import { localSessionKey } from './auth/local'
import { SESSION_COOKIE, type Session } from './auth/guard'
import { hub, type RunSummary } from './hub'

export interface Viewer {
  authMode: 'oidc' | 'local' | 'off'; signedIn: boolean; name: string | null; sub: string | null; groups: string[]; exp: number | null
  /** The identity provider's own account page (password, 2FA, sessions), or null when there is none to offer. */
  accountUrl: string | null
}
export type PendingAsk = Pick<RunSummary, 'run_id' | 'graph_id' | 'created_at' | 'updated_at'>
export interface PendingAsks { known: boolean; items: PendingAsk[]; truncated: boolean; detail?: string }

export const ASKS_LIMIT = 10
const NAME_MAX = 64
const GROUPS_MAX = 16

export const SIGNED_OFF: Viewer = { authMode: 'off', signedIn: false, name: null, sub: null, groups: [], exp: null, accountUrl: null }

/** The viewer from the session cookie's value. Sign-in off/loopback-none: local mode. Broken: signed out, with no account link. */
export function viewerFrom(cookie: string | undefined, env: Record<string, string | undefined> = process.env, now = Date.now()): Viewer {
  const cfg = env.HUB_AUTH_MODE ? loadPluggableAuthConfig(env) : loadConfig(env)
  if (cfg.mode === 'off' || cfg.mode === 'loopback-none') return SIGNED_OFF
  if (cfg.mode === 'local') {
    const s = unseal<Session>(cookie, localSessionKey(cfg), now)
    if (!s || typeof s.sub !== 'string' || !Array.isArray(s.groups)) return { ...SIGNED_OFF, authMode: 'local' }
    const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, NAME_MAX) : s.sub.slice(0, NAME_MAX)
    const groups = s.groups.filter((g): g is string => typeof g === 'string').map((g) => g.replace(/^\/+/, '').slice(0, NAME_MAX)).slice(0, GROUPS_MAX)
    return { authMode: 'local', signedIn: true, name, sub: s.sub.slice(0, 128), groups, exp: s.exp, accountUrl: null }
  }
  if (cfg.mode !== 'oidc') return { ...SIGNED_OFF, authMode: 'oidc' }
  const accountUrl = `${cfg.issuer}/account`
  const s = unseal<Session>(cookie, deriveKey(cfg, 'session'), now)
  if (!s || typeof s.sub !== 'string' || !Array.isArray(s.groups)) return { ...SIGNED_OFF, authMode: 'oidc', accountUrl }
  const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, NAME_MAX) : s.sub.slice(0, NAME_MAX)
  const groups = s.groups.filter((g): g is string => typeof g === 'string').map((g) => g.replace(/^\/+/, '').slice(0, NAME_MAX)).slice(0, GROUPS_MAX)
  return { authMode: 'oidc', signedIn: true, name, sub: s.sub.slice(0, 128), groups, exp: s.exp, accountUrl }
}

export async function readViewer(): Promise<Viewer> {
  const cfg = process.env.HUB_AUTH_MODE ? loadPluggableAuthConfig() : loadConfig()
  if (cfg.mode === 'off' || cfg.mode === 'loopback-none') return SIGNED_OFF
  return viewerFrom((await cookies()).get(SESSION_COOKIE)?.value)
}

/** The runs paused on a question, newest first; { known: false } when the runs cannot be read for any reason. */
export async function readPendingAsks(): Promise<PendingAsks> {
  try {
    const list = await hub().runs.list({ status: 'PAUSED_ASK', limit: ASKS_LIMIT })
    if (!list.available) return { known: false, items: [], truncated: false, detail: list.detail }
    const items = list.runs.map(({ run_id, graph_id, created_at, updated_at }) => ({ run_id, graph_id, created_at, updated_at }))
    return { known: true, items, truncated: list.truncated }
  } catch {
    return { known: false, items: [], truncated: false, detail: 'the runs cannot be read' }
  }
}
