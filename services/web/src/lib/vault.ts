// The secret vault's names, shapes and paths (spec 0045), shared by the server's route module (secret-vault.ts) and
// /connect's client components, so a page imports nothing that reads a file or a token.

// Spec 0084: `credentials` holds a person's own credentials; no provider or connector row names one, and loop-engine
// never resolves one for a live call.
export const VAULT_NAMESPACES = ['providers', 'connectors', 'credentials'] as const
export type VaultNamespace = (typeof VAULT_NAMESPACES)[number]
export const VAULT_BACKENDS = ['openbao', 'k8s-secret', 'file', 'disabled'] as const
export type VaultBackend = (typeof VAULT_BACKENDS)[number]
export const VAULT_REF = /^vault:(providers|connectors|credentials)\/([a-z0-9][a-z0-9_-]{0,63})$/
export const SECRET_MAX_BYTES = 8192
export const HINT_MIN_LENGTH = 12

export const vaultRef = (namespace: VaultNamespace, slug: string) => `vault:${namespace}/${slug}`
export const SECRETS_API = '/api/v1/workbench/secrets'
export const SECRETS_STATUS_API = '/api/v1/workbench/secrets/status'
export const secretPath = (namespace: VaultNamespace, slug: string) => `${SECRETS_API}/${encodeURIComponent(namespace)}/${encodeURIComponent(slug)}`
/** Spec 0084: the human-only reveal, POST with X-Central-Hub-Action: 1 and X-Central-Hub-Reveal: human. */
export const revealPath = (namespace: VaultNamespace, slug: string) => `${secretPath(namespace, slug)}/reveal`
export const REVEAL_HEADER = 'x-central-hub-reveal'

export interface VaultStatus { backend: VaultBackend; writable: boolean; refs: string[] }
export interface VaultStored { secret_ref: string; stored: true; hint: string | null }
export interface VaultDeleted { secret_ref: string; deleted: true }
/** Spec 0084: what a human-only reveal answers; never cached, logged or kept past its countdown. */
export interface VaultRevealed { secret_ref: string; value: string; hint: string | null; revealed_at: string }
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

// --- spec 0084: the Vault workspace's pure helpers (VaultWorkspace.tsx; no value ever passes through these) ----------------

export const VAULT_BACKEND_LABELS: Record<VaultBackend, string> = {
  openbao: 'OpenBao KV v2', 'k8s-secret': 'Kubernetes Secret', file: 'Local File', disabled: 'Disabled',
}

export interface VaultRow { ref: string; namespace: VaultNamespace; slug: string }

/** The vault's references as rows, in the order the status lists them; anything not a vault reference is left out. */
export function vaultRows(refs: readonly string[]): VaultRow[] {
  return refs.flatMap((ref) => {
    const m = VAULT_REF.exec(ref)
    return m ? [{ ref, namespace: m[1] as VaultNamespace, slug: m[2] }] : []
  })
}

/** The rows one namespace tab (or All) and a search show; the search matches the reference, case-insensitively. */
export function filterVaultRows(rows: readonly VaultRow[], namespace: VaultNamespace | 'all', query: string): VaultRow[] {
  const q = query.trim().toLowerCase()
  return rows.filter((r) => (namespace === 'all' || r.namespace === namespace) && (!q || r.ref.includes(q)))
}

export const PASSWORD_LENGTH = 32
export const PASSWORD_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.~!@#%^*+='

/** A PASSWORD_LENGTH-character password from a CSPRNG (`fill` is crypto.getRandomValues), each character drawn evenly
 *  from PASSWORD_ALPHABET by rejection sampling, so no character is likelier than another. */
export function generatePassword(fill: (b: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b), length = PASSWORD_LENGTH): string {
  const n = PASSWORD_ALPHABET.length
  const limit = 256 - (256 % n)
  let out = ''
  while (out.length < length) {
    for (const byte of fill(new Uint8Array(length * 2))) {
      if (byte < limit && out.length < length) out += PASSWORD_ALPHABET[byte % n]
    }
  }
  return out
}

/** A SOPS (age) bundle's template for the references held: key names only, each value a placeholder to fill in
 *  locally, and the commands that encrypt it. It never holds a value. */
export function sopsTemplate(refs: readonly string[]): string {
  const rows = vaultRows(refs)
  const lines = ['# Central Hub vault: SOPS (age) template. Key names only; fill each value locally, never commit it plain.']
  for (const ns of VAULT_NAMESPACES) {
    const mine = rows.filter((r) => r.namespace === ns)
    if (!mine.length) continue
    lines.push(`${ns}:`, ...mine.map((r) => `  ${r.slug}: <fill-in-locally>`))
  }
  if (rows.length === 0) lines.push('credentials:', '  example-slug: <fill-in-locally>')
  lines.push('', '# Encrypt in place with your age recipient (age1...), then commit only the encrypted file:',
    `# sops -e --age "$SOPS_AGE_RECIPIENT" --encrypted-regex '^(${VAULT_NAMESPACES.join('|')})$' -i vault.sops.yml`)
  return lines.join('\n') + '\n'
}

/** An external UI's address from the environment (NEXT_PUBLIC_OPENBAO_URL, NEXT_PUBLIC_VAULTWARDEN_URL): an https URL
 *  with a host and no credentials, else null ("Not configured"). Nothing is assumed when it is unset. */
export function externalUiUrl(v: string | undefined | null): string | null {
  const s = (v ?? '').trim()
  if (!s) return null
  try {
    const u = new URL(s)
    return u.protocol === 'https:' && u.hostname && !u.username && !u.password ? u.toString() : null
  } catch { return null }
}

export interface VaultLinks { openbao: string | null; vaultwarden: string | null }
export const vaultLinksFrom = (env: Record<string, string | undefined>): VaultLinks => ({
  openbao: externalUiUrl(env.NEXT_PUBLIC_OPENBAO_URL), vaultwarden: externalUiUrl(env.NEXT_PUBLIC_VAULTWARDEN_URL),
})
