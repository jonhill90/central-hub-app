// Spec 0064: pure path and unified-diff sanitization shared by the PG reader (runs.ts) and the turn-card parser
// (harness-visuals.ts). Drops non-relative or sensitive file paths and redacts inline credentials, private keys, and
// host home paths before any run diff or changed-files list is returned to the browser.

const SENSITIVE_PATH_SEG = /(?:^\.env(?:\.|$)|^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.|$)|^\.netrc$|^\.pgpass$|^known_hosts(?:\.|$)|^vault[-_]?token|\.(?:pem|key|p12|pfx|jks|kdbx|keystore)$|secret|credential)/i
const HOST_PATH_RE = /(?:\/[Uu]sers\/|\/home\/)[A-Za-z0-9._-]+(?:\/[^\s"'`<>|;,)\\]*)*/g
const CRED_URL_RE = /\b([a-z][a-z0-9+.-]{1,15}:\/\/)([^/\s:@"'`]+):([^/\s@"'`]+)@/gi
const TOKEN_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,}|hvs\.[A-Za-z0-9_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g
const AUTH_HDR_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi
const KV_SECRET_RE = /\b([A-Za-z0-9_-]*(?:token|secret|password|passwd|passphrase|credential|dsn)|(?:api|access|refresh|auth|client|session|private|signing|webhook|db|pg|vault|master|ssh|tls|ssl|aws|gcp|openai|anthropic|github)[_-]?key|apikey|authorization)(\s*[:=]\s*)(["']?)([^"'\s,;}\])]{4,})\3/gi

/** Only clean repo-relative, non-sensitive paths are ever returned to the browser. */
export function isSafeRepoPath(p: string): boolean {
  if (!p || p.length >= 500 || /[\x00-\x1f\x7f]/.test(p)) return false
  if (p.startsWith('/') || p.startsWith('~') || p.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(p)) return false
  const segs = p.replace(/\\/g, '/').split('/')
  if (segs.some((s) => !s || s === '.' || s === '..' || SENSITIVE_PATH_SEG.test(s))) return false
  return true
}

/** A list of repo-relative non-sensitive paths from a JSON array (or its text), at most 200; else none. */
export function pathList(v: unknown): string[] | undefined {
  let x = v
  if (typeof x === 'string') { try { x = JSON.parse(x) } catch { return undefined } }
  if (!Array.isArray(x)) return undefined
  const out = x.filter((p): p is string => typeof p === 'string' && isSafeRepoPath(p)).slice(0, 200)
  return out.length ? out : undefined
}

function redactDiffLine(line: string): string {
  return line
    .replace(CRED_URL_RE, '$1[redacted]@')
    .replace(TOKEN_RE, '[redacted]')
    .replace(AUTH_HDR_RE, '$1 [redacted]')
    .replace(KV_SECRET_RE, '$1$2$3[redacted]$3')
    .replace(HOST_PATH_RE, '[redacted-path]')
}

/** Drops sensitive/non-relative file sections and redacts inline credentials, private keys, and host paths from a diff. */
export function sanitizeDiff(raw: string): string | undefined {
  if (!raw || !raw.trim()) return undefined
  const out: string[] = []
  let skipFile = false
  let inKey = false
  const cleanHeaderPath = (p: string) => p.replace(/\t.*$/, '').replace(/^"|"$/g, '').replace(/^[ab]\//, '')
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const git = /^diff --git a\/(.+?) b\/(.+)$/.exec(line)
    if (git) {
      inKey = false
      skipFile = !isSafeRepoPath(cleanHeaderPath(git[1])) || !isSafeRepoPath(cleanHeaderPath(git[2]))
      if (!skipFile) out.push(line)
      continue
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const p = cleanHeaderPath(line.slice(4))
      if (p !== '/dev/null' && !isSafeRepoPath(p)) { skipFile = true; continue }
      if (!skipFile) out.push(line)
      continue
    }
    if (skipFile) continue
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(line)) {
      inKey = true
      const prefix = /^[+\- ]/.test(line) ? line[0] : ''
      out.push(`${prefix}[redacted private key]`)
      continue
    }
    if (inKey) {
      if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(line)) inKey = false
      continue
    }
    out.push(redactDiffLine(line))
  }
  const joined = out.join('\n').trim()
  return joined || undefined
}
