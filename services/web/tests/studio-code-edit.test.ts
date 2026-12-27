import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  STUDIO_CODE_EDIT_ENV,
  buildAgyCodeEditArgs,
  buildCodeEditPrompt,
  getWorktreeDiff,
  isLoopbackHostname,
  isLoopbackNoneDev,
  resolveCodeEditWorktree,
  revertWorktreePaths,
  sanitizeChildEnv,
  validateRelativeRepoPath,
} from '@/lib/studio-code-edit'
import { GET as getStudioDiff } from '@/app/api/v1/studio/diff/route'
import { POST as postStudioDiffRevert } from '@/app/api/v1/studio/diff/revert/route'
import { POST as postStudioCodeEdit } from '@/app/api/v1/studio/code-edit/route'

const tempDirs: string[] = []
const originalEnv = { ...process.env }

function makeTempGitWorktree(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-code-edit-test-'))
  tempDirs.push(dir)
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(path.join(dir, 'hello.txt'), 'line 1\nline 2\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'other.txt'), 'alpha\nbeta\n', 'utf8')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
  return fs.realpathSync(dir)
}

function loopbackRequest(url: string, init?: RequestInit): Request {
  const headers = new Headers(init?.headers)
  if (!headers.has('host')) headers.set('host', new URL(url).host)
  return new Request(url, { ...init, headers })
}

afterEach(() => {
  for (const k of Object.keys(process.env)) {
    if (!(k in originalEnv)) delete process.env[k]
  }
  Object.assign(process.env, originalEnv)
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('studio-code-edit fail-closed guards', () => {
  it('detects loopback hostnames accurately', () => {
    expect(isLoopbackHostname('127.0.0.1')).toBe(true)
    expect(isLoopbackHostname('127.0.0.1:3000')).toBe(true)
    expect(isLoopbackHostname('localhost:3000')).toBe(true)
    expect(isLoopbackHostname('[::1]:3000')).toBe(true)
    expect(isLoopbackHostname('::1')).toBe(true)
    expect(isLoopbackHostname('hub.example.com')).toBe(false)
    expect(isLoopbackHostname('192.0.2.10:3000')).toBe(false)
  })

  it('rejects non-loopback requests or missing loopback-none auth mode', () => {
    const prodReq = loopbackRequest('https://hub.example.com/api/v1/studio/diff')
    expect(isLoopbackNoneDev(prodReq, { HUB_AUTH_MODE: 'loopback-none' })).toBe(false)

    const oidcReq = loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff')
    expect(isLoopbackNoneDev(oidcReq, { HUB_AUTH_MODE: 'oidc' })).toBe(false)

    const spoofedHost = new Request('http://127.0.0.1:3000/api/v1/studio/diff', {
      headers: { host: 'hub.example.com' },
    })
    expect(isLoopbackNoneDev(spoofedHost, { HUB_AUTH_MODE: 'loopback-none' })).toBe(false)

    const okReq = loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff')
    expect(isLoopbackNoneDev(okReq, { HUB_AUTH_MODE: 'loopback-none' })).toBe(true)
  })

  it('returns enabled: false when STUDIO_CODE_EDIT_WORKTREE is unset or not a git worktree', () => {
    const req = loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff')
    expect(resolveCodeEditWorktree(req, { HUB_AUTH_MODE: 'loopback-none' })).toEqual({
      enabled: false,
      reason: 'studio_code_edit_disabled',
    })

    const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-plain-dir-'))
    tempDirs.push(plainDir)
    expect(
      resolveCodeEditWorktree(req, {
        HUB_AUTH_MODE: 'loopback-none',
        [STUDIO_CODE_EDIT_ENV]: plainDir,
      }),
    ).toEqual({
      enabled: false,
      reason: 'studio_code_edit_not_git_worktree',
    })
  })

  it('strips secret-like keys from child process env', () => {
    const sanitized = sanitizeChildEnv({
      PATH: '/usr/bin',
      HOME: '/tmp',
      HUB_API_TOKEN: 'secret-value',
      OPENAI_API_KEY: 'sk-test',
      DATABASE_URL: 'postgres://user:pass@host/db',
      SESSION_SECRET: 'xyz',
    })
    expect(sanitized.PATH).toBe('/usr/bin')
    expect(sanitized.HOME).toBe('/tmp')
    expect(sanitized.HUB_API_TOKEN).toBeUndefined()
    expect(sanitized.OPENAI_API_KEY).toBeUndefined()
    expect(sanitized.DATABASE_URL).toBeUndefined()
    expect(sanitized.SESSION_SECRET).toBeUndefined()
  })

  it('rejects path traversal, absolute paths, and .git paths', () => {
    const wt = makeTempGitWorktree()
    expect(validateRelativeRepoPath(wt, '../etc/passwd').ok).toBe(false)
    expect(validateRelativeRepoPath(wt, 'a/../../etc/passwd').ok).toBe(false)
    expect(validateRelativeRepoPath(wt, '/etc/passwd').ok).toBe(false)
    expect(validateRelativeRepoPath(wt, '.git/config').ok).toBe(false)
    expect(validateRelativeRepoPath(wt, 'hello.txt\0.png').ok).toBe(false)
    expect(validateRelativeRepoPath(wt, 'hello.txt')).toEqual({ ok: true, relPath: 'hello.txt' })
  })

  it('builds safe agy CLI args using --mode accept-edits without skipping permissions', () => {
    const args = buildAgyCodeEditArgs('make button smaller')
    expect(args).toContain('--print=make button smaller')
    expect(args).toContain('--mode')
    expect(args).toContain('accept-edits')
    expect(args).not.toContain('--dangerously-skip-permissions')
  })

  it('builds structured prompt with route, selector, and SVG annotation', () => {
    const prompt = buildCodeEditPrompt({
      prompt: 'Tighten card padding',
      routePath: '/agents/builder',
      pickedElement: { selector: 'div.card', rect: { x: 10, y: 20, width: 300, height: 120 } },
      annotationSvg: '<svg></svg>',
    })
    expect(prompt).toContain('Tighten card padding')
    expect(prompt).toContain('Route: /agents/builder')
    expect(prompt).toContain('Picked element: div.card')
    expect(prompt).toContain('<svg></svg>')
  })
})

describe('studio diff and revert API routes', () => {
  it('fails closed cleanly: GET returns 200 enabled:false and POSTs return 403', async () => {
    delete process.env[STUDIO_CODE_EDIT_ENV]
    process.env.HUB_AUTH_MODE = 'oidc'

    const diffRes = await getStudioDiff(loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff'))
    expect(diffRes.status).toBe(200)
    const diffJson = (await diffRes.json()) as { enabled: boolean; files: unknown[]; diff: string }
    expect(diffJson.enabled).toBe(false)
    expect(diffJson.files).toEqual([])
    expect(diffJson.diff).toBe('')

    const revertRes = await postStudioDiffRevert(
      loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff/revert', {
        method: 'POST',
        headers: { origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ path: 'hello.txt' }),
      }),
    )
    expect(revertRes.status).toBe(403)

    const editRes = await postStudioCodeEdit(
      loopbackRequest('http://127.0.0.1:3000/api/v1/studio/code-edit', {
        method: 'POST',
        headers: { origin: 'http://127.0.0.1:3000', 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'change color' }),
      }),
    )
    expect(editRes.status).toBe(403)
  })

  it('computes real git diff and reverts single file without touching other file', async () => {
    const wt = makeTempGitWorktree()
    process.env.HUB_AUTH_MODE = 'loopback-none'
    process.env[STUDIO_CODE_EDIT_ENV] = wt

    fs.writeFileSync(path.join(wt, 'hello.txt'), 'line 1\nline 2 modified\n', 'utf8')
    fs.writeFileSync(path.join(wt, 'other.txt'), 'alpha\nbeta modified\n', 'utf8')

    const initial = getWorktreeDiff(wt)
    expect(initial.enabled).toBe(true)
    expect(initial.branch).toBe('main')
    expect(initial.files.map((f) => f.path).sort()).toEqual(['hello.txt', 'other.txt'])
    expect(initial.diff).toContain('+line 2 modified')
    expect(initial.diff).toContain('+beta modified')

    // Reject traversal via route
    const badRes = await postStudioDiffRevert(
      loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff/revert', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1:3000',
          'content-type': 'application/json',
          'x-central-hub-action': '1',
        },
        body: JSON.stringify({ path: '../outside.txt' }),
      }),
    )
    expect(badRes.status).toBe(400)

    // Revert only hello.txt
    const okRes = await postStudioDiffRevert(
      loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff/revert', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1:3000',
          'content-type': 'application/json',
          'x-central-hub-action': '1',
        },
        body: JSON.stringify({ path: 'hello.txt' }),
      }),
    )
    expect(okRes.status).toBe(200)
    const afterSingle = (await okRes.json()) as { ok: boolean; files: Array<{ path: string }>; diff: string }
    expect(afterSingle.ok).toBe(true)
    expect(afterSingle.files.map((f) => f.path)).toEqual(['other.txt'])
    expect(fs.readFileSync(path.join(wt, 'hello.txt'), 'utf8')).toBe('line 1\nline 2\n')

    // Reject pathspec magic (e.g. ":/") and empty revert payload (fail-closed unless all: true)
    const magicRes = await postStudioDiffRevert(
      loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff/revert', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1:3000',
          'content-type': 'application/json',
          'x-central-hub-action': '1',
        },
        body: JSON.stringify({ path: ':/' }),
      }),
    )
    expect(magicRes.status).toBe(400)

    const emptyRes = await postStudioDiffRevert(
      loopbackRequest('http://127.0.0.1:3000/api/v1/studio/diff/revert', {
        method: 'POST',
        headers: {
          origin: 'http://127.0.0.1:3000',
          'content-type': 'application/json',
          'x-central-hub-action': '1',
        },
        body: JSON.stringify({}),
      }),
    )
    expect(emptyRes.status).toBe(400)

    // Revert remaining tracked changes via explicit all: true
    const allRes = revertWorktreePaths(wt)
    expect(allRes).toEqual({ ok: true, reverted: ['.'] })
    expect(getWorktreeDiff(wt).files).toEqual([])
  })
})
