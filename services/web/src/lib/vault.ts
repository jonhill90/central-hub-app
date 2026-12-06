// The secret vault's names, shapes and paths (spec 0045), shared by the server's route module (secret-vault.ts) and
// /connect's client components, so a page imports nothing that reads a file or a token.

export const VAULT_NAMESPACES = ['providers', 'connectors'] as const
export type VaultNamespace = (typeof VAULT_NAMESPACES)[number]
export const VAULT_BACKENDS = ['openbao', 'k8s-secret', 'file', 'disabled'] as const
export type VaultBackend = (typeof VAULT_BACKENDS)[number]
export const VAULT_REF = /^vault:(providers|connectors)\/([a-z0-9][a-z0-9_-]{0,63})$/
export const SECRET_MAX_BYTES = 8192
export const HINT_MIN_LENGTH = 12

export const vaultRef = (namespace: VaultNamespace, slug: string) => `vault:${namespace}/${slug}`
export const SECRETS_API = '/api/v1/workbench/secrets'
export const SECRETS_STATUS_API = '/api/v1/workbench/secrets/status'
export const secretPath = (namespace: VaultNamespace, slug: string) => `${SECRETS_API}/${encodeURIComponent(namespace)}/${encodeURIComponent(slug)}`

export interface VaultStatus { backend: VaultBackend; writable: boolean; refs: string[] }
export interface VaultStored { secret_ref: string; stored: true; hint: string | null }
export interface VaultDeleted { secret_ref: string; deleted: true }
/** What /connect knows of the vault on first paint: off (loop control off), signed_out, viewer (no key fields), or on
 *  with the status or the reason it could not be read. */
export interface VaultView { state: 'off' | 'signed_out' | 'viewer' | 'on'; status: VaultStatus | null; note: string | null }

/** The hint loop-engine may answer for a value: its last 4 characters when it has at least HINT_MIN_LENGTH, else null. */
export const hintFor = (value: string): string | null => ([...value].length >= HINT_MIN_LENGTH ? [...value].slice(-4).join('') : null)

/** The key_hint a row keeps for a stored hint: four bullets and the last four characters, or null. Always within the
 *  workbench's rule (at most 16 characters, at most 6 letters or digits). */
export const maskedHint = (hint: string | null): string | null => (hint ? `••••${hint}` : null)

/** Whether a row's reference is a vault one the vault says it holds (or, with no status, any vault reference). */
export function storedInVault(ref: string | null | undefined, status: VaultStatus | null): boolean {
  if (!ref || !VAULT_REF.test(ref)) return false
  return status ? status.refs.includes(ref) : true
}
