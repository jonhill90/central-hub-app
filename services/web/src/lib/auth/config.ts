// The sign-in settings, read from the environment and, for the three values that name this lab, from files the
// platform mounts (a Secret holds the client secret, a ConfigMap-like Secret holds the public names). Nothing
// about the lab is in this repository. Spec 0007 rule 2: with HUB_AUTH=oidc, anything missing means the app
// refuses every request; it never falls back to open.
import { readFileSync } from 'node:fs'
import path from 'node:path'

export type AuthConfig =
  | { mode: 'off' }
  | { mode: 'broken'; reason: string }
  | { mode: 'oidc'; issuer: string; internal: string; clientId: string; secret: string; origins: string[]; groups: string[]
      /** Spec 0079: group id to the name the app admits (Entra ID sends object ids), from the mounted group-map file. */
      groupMap?: Record<string, string> }

const read = (file: string): string => { try { return readFileSync(file, 'utf8').trim() } catch { return '' } }

export function loadConfig(env: Record<string, string | undefined> = process.env, readFile: (f: string) => string = read): AuthConfig {
  const mode = env.HUB_AUTH ?? 'off'
  if (mode === 'off') return { mode: 'off' }
  if (mode !== 'oidc') return { mode: 'broken', reason: `HUB_AUTH must be off or oidc, not ${mode}` }
  const dir = env.HUB_OIDC_DIR || '/var/run/hub/oidc'
  const issuer = (env.HUB_OIDC_ISSUER || readFile(path.join(dir, 'issuer'))).replace(/\/$/, '')
  const secret = env.HUB_OIDC_CLIENT_SECRET_FILE ? readFile(env.HUB_OIDC_CLIENT_SECRET_FILE) : readFile(path.join(dir, 'client-secret'))
  const origins = (env.HUB_PUBLIC_URLS || readFile(path.join(dir, 'public-urls'))).split(/[,\s]+/).filter(Boolean).map((u) => u.replace(/\/$/, ''))
  // Spec 0079: a provider that picks the client id itself (Entra ID: the app registration's id) has it in a client-id file.
  const clientId = env.HUB_OIDC_CLIENT_ID || readFile(path.join(dir, 'client-id')) || 'central-hub-app'
  const missing = [!issuer && 'issuer', !secret && 'client secret', origins.length === 0 && 'public URLs'].filter(Boolean)
  if (missing.length) return { mode: 'broken', reason: `sign-in is on but not configured: ${missing.join(', ')}` }
  if (!/^https:\/\//.test(issuer) || origins.some((o) => !/^https:\/\/[^/]+$/.test(o))) return { mode: 'broken', reason: 'issuer and public URLs must be https origins' }
  // Token and key requests may go in-cluster (plain HTTP to the Keycloak Service); the browser always uses the issuer.
  const internal = (env.HUB_OIDC_INTERNAL_URL || issuer).replace(/\/$/, '')
  const groups = (env.HUB_OIDC_ALLOWED_GROUPS || '').split(',').map((g) => g.trim()).filter(Boolean)
  const groupMap = parseGroupMap(env.HUB_OIDC_GROUP_MAP || readFile(path.join(dir, 'group-map')))
  if (typeof groupMap === 'string') return { mode: 'broken', reason: `group-map: ${groupMap}` }
  return { mode: 'oidc', issuer, internal, clientId, secret, origins, groups, ...(Object.keys(groupMap).length ? { groupMap } : {}) }
}

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

/** Spec 0079: `<group id>=<name>` per line or comma (# starts a comment), for a provider that names groups by id. A
 *  null-prototype map; a line that is not blank, a comment or one such pair, or that names an object key, is the
 *  reason the whole map is refused (sign-in then fails closed) rather than a line silently skipped. */
export function parseGroupMap(text: string): Record<string, string> | string {
  const map: Record<string, string> = Object.create(null)
  // The reason names the entry, not its text: the broken page is public.
  for (const [i, raw] of text.split(/[\n,]/).entries()) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = /^([^=\s](?:[^=]*[^=\s])?)\s*=\s*\/*([^=\s/][^=\s]*)$/.exec(line)
    if (!m) return `entry ${i + 1} is not <group id>=<name>`
    if (UNSAFE_KEYS.has(m[1]) || UNSAFE_KEYS.has(m[2])) return `entry ${i + 1} uses a reserved name`
    map[m[1]] = m[2]
  }
  return map
}
