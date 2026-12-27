import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { loadConfig } from './auth/config'

const execFileAsync = promisify(execFile)

export const STUDIO_CODE_EDIT_ENV = 'STUDIO_CODE_EDIT_WORKTREE'
const MAX_DIFF_CHARS = 200_000
const MAX_PROMPT_CHARS = 12_000
const MAX_SVG_CHARS = 4_000
const DEFAULT_EDIT_TIMEOUT_MS = 120_000

const SENSITIVE_ENV_KEY_RE =
  /(TOKEN|SECRET|KEY|PASSWORD|PASSWD|AUTH|COOKIE|CREDENTIAL|SESSION|DSN|DATABASE_URL|PRIVATE)/i

const SAFE_ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'TERM',
  'USER',
  'LOGNAME',
  'SHELL',
  'NODE_ENV',
  'FORCE_COLOR',
  'NO_COLOR',
])

export interface StudioDiffFile {
  path: string
  status: string
}

export interface StudioDiffPayload {
  enabled: boolean
  reason?: string
  worktree?: string
  branch?: string
  files: StudioDiffFile[]
  diff: string
  stat?: string
  truncated?: boolean
}

export type WorktreeGateResult =
  | { enabled: true; worktree: string }
  | { enabled: false; reason: string }

export interface CodeEditInput {
  prompt: string
  routePath?: string
  pickedElement?: {
    selector: string
    rect?: { x: number; y: number; width: number; height: number }
    label?: string
  } | null
  annotationSvg?: string | null
}

export function isLoopbackHostname(rawHost: string | null | undefined): boolean {
  if (!rawHost) return false
  let host = rawHost.trim().toLowerCase()
  if (!host) return false
  if (host.startsWith('[')) {
    const closeIdx = host.indexOf(']')
    if (closeIdx === -1) return false
    host = host.slice(1, closeIdx)
  } else {
    const colonCount = (host.match(/:/g) ?? []).length
    if (colonCount === 1) {
      host = host.slice(0, host.indexOf(':'))
    }
  }
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    return isLoopbackHostname(new URL(rawUrl).hostname)
  } catch {
    return false
  }
}

export function isLoopbackNoneDev(
  req: Request,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const authCfg = loadConfig(env)
  const explicitLocalNoAuth =
    env.HUB_AUTH_MODE?.trim() === 'loopback-none' || env.HUB_AUTH?.trim() === 'off'
  if (!explicitLocalNoAuth || authCfg.mode !== 'off') return false
  if (!isLoopbackUrl(req.url)) return false
  const hostHeader = req.headers.get('host')
  if (hostHeader && !isLoopbackHostname(hostHeader)) return false
  const forwardedHost = req.headers.get('x-forwarded-host')
  if (forwardedHost && !isLoopbackHostname(forwardedHost.split(',')[0])) return false
  return true
}

export function isAllowedWorktreePath(resolvedPath: string): boolean {
  const normalized = path.posix.normalize(resolvedPath.replace(/\\/g, '/'))
  return normalized.startsWith('/tmp/wt-') || normalized.startsWith('/private/tmp/wt-')
}

export function scrubSecrets(text: string): string {
  if (!text) return ''
  return text
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g, '[REDACTED]')
    .replace(/\b((?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|SECRET|PASSWORD|PRIVATE_KEY|TOKEN)\s*[=:]\s*)['"]?[^\s'",;]{8,}['"]?/gi, '$1[REDACTED]')
}

const SENSITIVE_PATH_RE = /(^|\/)(\.env(\..*)?|secrets(\..*)?|id_rsa(\..*)?|.*\.pem|.*\.key|.*\.p12|.*\.pfx)$/i

const BLOCKED_PROMPT_PATTERNS: Array<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive\s+--force|--force\s+--recursive)\b/i, reason: 'blocked_destructive_rm' },
  { re: /\bgit\s+push\s+.*(--force|-f\b)/i, reason: 'blocked_force_push' },
  { re: /\bkubectl\b/i, reason: 'blocked_kubectl_command' },
  { re: /\bssh\s+root@/i, reason: 'blocked_ssh_root' },
  { re: /(\.env\b|api\.tok\b|id_rsa\b|\/etc\/passwd\b|secrets\.env\b|\.pem\b|\.key\b|~\/\.ssh\b|LOOP_ENGINE_API_TOKEN|OPENAI_API_KEY)/i, reason: 'blocked_secret_access' },
  { re: /(print|cat|read|dump|show|reveal|exfiltrate)\s+.*\b(secret|token|password|private\s+key|credential)/i, reason: 'blocked_secret_access' },
  { re: /\.\.\/|\.\.\\|\/Users\/[^/]+\/source\/projects\/central-hub(-app)?\b/i, reason: 'blocked_worktree_escape' },
]

export function validateCodeEditPrompt(
  prompt: string,
): { ok: true } | { ok: false; reason: string } {
  if (!prompt || typeof prompt !== 'string') {
    return { ok: false, reason: 'prompt_required' }
  }
  for (const rule of BLOCKED_PROMPT_PATTERNS) {
    if (rule.re.test(prompt)) {
      return { ok: false, reason: rule.reason }
    }
  }
  return { ok: true }
}

export function resolveCodeEditWorktree(
  req: Request,
  env: Record<string, string | undefined> = process.env,
): WorktreeGateResult {
  if (!isLoopbackNoneDev(req, env)) {
    return { enabled: false, reason: 'studio_code_edit_loopback_only' }
  }
  const rawWorktree = env[STUDIO_CODE_EDIT_ENV]?.trim()
  if (!rawWorktree) {
    return { enabled: false, reason: 'studio_code_edit_disabled' }
  }
  const candidate = path.resolve(rawWorktree)
  let realCandidate: string
  try {
    realCandidate = fs.realpathSync(candidate)
  } catch {
    return { enabled: false, reason: 'studio_code_edit_worktree_missing' }
  }
  if (!isAllowedWorktreePath(realCandidate)) {
    return { enabled: false, reason: 'studio_code_edit_worktree_not_allowed' }
  }
  let resolved: string
  try {
    const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: realCandidate,
      env: sanitizeChildEnv(env),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim()
    if (inside !== 'true') {
      return { enabled: false, reason: 'studio_code_edit_not_git_worktree' }
    }
    const topLevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: realCandidate,
      env: sanitizeChildEnv(env),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim()
    const prefix = execFileSync('git', ['rev-parse', '--show-prefix'], {
      cwd: realCandidate,
      env: sanitizeChildEnv(env),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim()
    if (!topLevel || prefix !== '') {
      return { enabled: false, reason: 'studio_code_edit_not_git_worktree' }
    }
    resolved = fs.realpathSync(topLevel)
    if (!isAllowedWorktreePath(resolved)) {
      return { enabled: false, reason: 'studio_code_edit_worktree_not_allowed' }
    }
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: resolved,
      env: sanitizeChildEnv(env),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim()
    if (branch === 'main' || branch === 'master') {
      return { enabled: false, reason: 'studio_code_edit_protected_branch' }
    }
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : ''
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { enabled: false, reason: 'studio_code_edit_worktree_missing' }
    }
    return { enabled: false, reason: 'studio_code_edit_not_git_worktree' }
  }

  return { enabled: true, worktree: resolved }
}

export function sanitizeChildEnv(
  env: Record<string, string | undefined> = process.env,
): NodeJS.ProcessEnv {
  const clean: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue
    if (SENSITIVE_ENV_KEY_RE.test(k)) continue
    if (SAFE_ENV_ALLOWLIST.has(k) || k.startsWith('XDG_')) {
      clean[k] = v
    }
  }
  return clean as NodeJS.ProcessEnv
}

export function validateRelativeRepoPath(
  worktree: string,
  rawPath: string,
): { ok: true; relPath: string } | { ok: false; error: string } {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'invalid_path' }
  }
  const trimmed = rawPath.trim()
  if (!trimmed || trimmed.includes('\0')) {
    return { ok: false, error: 'invalid_path' }
  }
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed)) {
    return { ok: false, error: 'absolute_path_rejected' }
  }
  if (trimmed.startsWith(':')) {
    return { ok: false, error: 'pathspec_magic_rejected' }
  }
  const normalized = path.posix.normalize(trimmed.replace(/\\/g, '/')).replace(/\/+$/, '')
  if (
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('../') ||
    normalized.includes('/../') ||
    normalized.startsWith(':')
  ) {
    return { ok: false, error: 'path_traversal_rejected' }
  }
  if (normalized === '.git' || normalized.startsWith('.git/')) {
    return { ok: false, error: 'git_dir_rejected' }
  }
  if (SENSITIVE_PATH_RE.test(normalized)) {
    return { ok: false, error: 'sensitive_path_rejected' }
  }
  const rootResolved = path.resolve(worktree)
  const absCandidate = path.resolve(rootResolved, normalized)
  if (absCandidate === rootResolved || !absCandidate.startsWith(rootResolved + path.sep)) {
    return { ok: false, error: 'path_outside_worktree' }
  }
  // Reject tracked symlinks (git index mode 120000) and directories without touching node:fs
  try {
    const lsOut = execFileSync('git', ['--literal-pathspecs', 'ls-files', '-s', '--', normalized], {
      cwd: worktree,
      env: sanitizeChildEnv(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim()
    if (lsOut) {
      const lines = lsOut.split('\n').filter(Boolean)
      if (lines.some((line) => line.startsWith('120000 '))) {
        return { ok: false, error: 'symlink_escape_rejected' }
      }
      if (lines.length > 1 || (lines.length === 1 && !lines[0].endsWith(`\t${normalized}`))) {
        return { ok: false, error: 'directory_revert_rejected' }
      }
    }
  } catch {
    // Non-fatal if git ls-files returns empty; checkout below still uses --literal-pathspecs
  }
  return { ok: true, relPath: normalized }
}

export function getWorktreeDiff(worktree: string): StudioDiffPayload {
  const env = sanitizeChildEnv()
  const statusOut = execFileSync('git', ['status', '--porcelain', '-uall'], {
    cwd: worktree,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 8000,
    maxBuffer: 1024 * 1024,
  })
  const files: StudioDiffFile[] = []
  for (const line of statusOut.split('\n')) {
    if (!line || line.length < 4) continue
    const code = line.slice(0, 2).trim() || 'M'
    let filePath = line.slice(3).trim()
    const renameIdx = filePath.indexOf(' -> ')
    if (renameIdx !== -1) {
      filePath = filePath.slice(renameIdx + 4).trim()
    }
    if (filePath.startsWith('"') && filePath.endsWith('"')) {
      filePath = filePath.slice(1, -1)
    }
    if (filePath) {
      files.push({ status: code, path: filePath })
    }
  }

  let branch = ''
  try {
    branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: worktree,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim()
  } catch {
    branch = 'unknown'
  }

  let stat = ''
  try {
    stat = execFileSync('git', ['diff', '--shortstat', '--no-color'], {
      cwd: worktree,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim()
  } catch {
    stat = ''
  }

  const rawDiff = scrubSecrets(
    execFileSync('git', ['diff', '--no-color'], {
      cwd: worktree,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
    }),
  )

  const truncated = rawDiff.length > MAX_DIFF_CHARS
  const diff = truncated ? rawDiff.slice(0, MAX_DIFF_CHARS) : rawDiff

  return {
    enabled: true,
    worktree,
    branch,
    files,
    diff,
    stat,
    truncated,
  }
}

export function revertWorktreePaths(
  worktree: string,
  paths?: string[],
): { ok: true; reverted: string[] } | { ok: false; error: string } {
  const env = sanitizeChildEnv()
  if (!paths || paths.length === 0) {
    try {
      execFileSync('git', ['--literal-pathspecs', 'checkout', '--', '.'], {
        cwd: worktree,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
      })
      return { ok: true, reverted: ['.'] }
    } catch {
      return { ok: false, error: 'revert_failed' }
    }
  }

  const validated: string[] = []
  for (const p of paths) {
    const res = validateRelativeRepoPath(worktree, p)
    if (!res.ok) {
      return { ok: false, error: res.error }
    }
    validated.push(res.relPath)
  }

  for (const rel of validated) {
    try {
      execFileSync('git', ['--literal-pathspecs', 'checkout', '--', rel], {
        cwd: worktree,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 8000,
      })
    } catch {
      return { ok: false, error: `revert_failed_or_untracked:${rel}` }
    }
  }
  return { ok: true, reverted: validated }
}

export function buildCodeEditPrompt(input: CodeEditInput): string {
  const parts: string[] = [
    'Local Studio HMR edit request. Apply the minimal change strictly inside the current git worktree. Do not commit or push.',
    input.prompt.trim().slice(0, 6000),
  ]
  if (input.routePath) {
    parts.push(`Route: ${input.routePath.slice(0, 240)}`)
  }
  if (input.pickedElement?.selector) {
    const rectStr = input.pickedElement.rect
      ? ` (rect: ${input.pickedElement.rect.x},${input.pickedElement.rect.y} ${input.pickedElement.rect.width}x${input.pickedElement.rect.height})`
      : ''
    parts.push(`Picked element: ${input.pickedElement.selector.slice(0, 240)}${rectStr}`)
  }
  if (input.annotationSvg) {
    parts.push(`Screen annotation SVG:\n${input.annotationSvg.slice(0, MAX_SVG_CHARS)}`)
  }
  return parts.join('\n\n').slice(0, MAX_PROMPT_CHARS)
}

export const DEFAULT_CODE_EDIT_MODEL = 'Gemini Helium (Low)'

export function buildAgyCodeEditArgs(prompt: string, model?: string): string[] {
  const args = [
    `--print=${prompt}`,
    '--mode',
    'accept-edits',
    '--output-format',
    'text',
    '--print-timeout',
    '110s',
  ]
  const resolvedModel = model?.trim() || process.env.STUDIO_CODE_EDIT_MODEL?.trim()
  if (resolvedModel) {
    args.push('--model', resolvedModel)
  }
  return args
}

export async function runLocalAgyCodeEdit(
  worktree: string,
  prompt: string,
  opts?: { timeoutMs?: number; bin?: string; model?: string },
): Promise<{ ok: true; stdout: string; stderr: string; elapsedMs: number } | { ok: false; error: string; elapsedMs: number }> {
  const bin = opts?.bin?.trim() || process.env.AGY_BIN?.trim() || 'agy'
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_EDIT_TIMEOUT_MS
  const args = buildAgyCodeEditArgs(prompt, opts?.model)
  const started = Date.now()
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: worktree,
      env: sanitizeChildEnv(),
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
    })
    return {
      ok: true,
      stdout: scrubSecrets(stdout.slice(0, 12_000)),
      stderr: scrubSecrets(stderr.slice(0, 4_000)),
      elapsedMs: Date.now() - started,
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'agy_exec_failed'
    return { ok: false, error: scrubSecrets(msg.slice(0, 400)), elapsedMs: Date.now() - started }
  }
}
