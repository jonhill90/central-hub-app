// Local username/password + signed session helpers on node:crypto only (zero extra npm deps).
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import type { PluggableAuthConfig } from './config'
import { deriveKey, seal, unseal } from './crypto'
import type { Session } from './guard'

type LocalAuth = Extract<PluggableAuthConfig, { mode: 'local' }>

const LOCAL_SESSION_SECONDS = 8 * 3600
const SCRYPT_KEY_BYTES = 32

/** Derive a deterministic key for local-mode session cookies. */
export function localSessionKey(cfg: Pick<LocalAuth, 'sessionSecret'>): Buffer {
  return deriveKey({ issuer: 'local', clientId: 'central-hub-app', secret: cfg.sessionSecret }, 'session')
}

/** Hash a plaintext password with Node stdlib scrypt (`scrypt$<saltHex>$<hashHex>`). */
export function hashLocalPassword(password: string, saltHex = randomBytes(16).toString('hex')): string {
  const derived = scryptSync(password, saltHex, SCRYPT_KEY_BYTES).toString('hex')
  return `scrypt$${saltHex}$${derived}`
}

/** Verify a plaintext password against a stored `scrypt$<saltHex>$<hashHex>` string in constant time. */
export function verifyLocalPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$')
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false
  const [, saltHex, hashHex] = parts
  if (!saltHex || !hashHex || !/^[0-9a-f]+$/i.test(hashHex)) return false
  const want = Buffer.from(hashHex, 'hex')
  if (want.length !== SCRYPT_KEY_BYTES) return false
  const got = scryptSync(password, saltHex, SCRYPT_KEY_BYTES)
  return got.length === want.length && timingSafeEqual(got, want)
}

/** Issue a signed session cookie for an authenticated local user. */
export function createLocalSession(cfg: LocalAuth, username: string = cfg.username, now = Date.now()): string {
  const session: Session = {
    sub: `local:${username}`,
    name: username,
    username,
    groups: cfg.groups,
    exp: Math.floor(now / 1000) + LOCAL_SESSION_SECONDS,
  }
  return seal(session, localSessionKey(cfg))
}

/** Verify a local session cookie and return its payload if valid and unexpired. */
export function verifyLocalSession(cfg: Pick<LocalAuth, 'sessionSecret'>, cookie: string | undefined, now = Date.now()): Session | null {
  return unseal<Session>(cookie, localSessionKey(cfg), now)
}
