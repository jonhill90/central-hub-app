import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'

// Spec 0004 requirements 5 and 6 + Spec 0117 (D-0040): workflow files read no
// secret, pin every action by full sha and every base image by digest, and grant
// packages: write ONLY inside a job strictly gated on push to refs/heads/main
// (never top-level, never on pull_request).

const SAFE_EQ_CLAUSE = /^[a-zA-Z0-9_.]+\s*==\s*'[^']*'$/

function isStrictMainPushCondition(cond: unknown): boolean {
  if (typeof cond !== 'string') return false
  const trimmed = cond.trim()
  if (!trimmed || /[()!|]/.test(trimmed)) return false
  const clauses = trimmed.split('&&').map((c) => c.trim())
  if (!clauses.every((c) => SAFE_EQ_CLAUSE.test(c))) return false
  const normalized = new Set(clauses.map((c) => c.replace(/\s*==\s*/, ' == ')))
  return (
    normalized.has("github.event_name == 'push'") &&
    normalized.has("github.ref == 'refs/heads/main'")
  )
}

export function workflowProblems(text: string): string[] {
  const out: string[] = []
  const doc = parse(text) as {
    permissions?: Record<string, unknown>
    jobs?: Record<string, { if?: unknown; permissions?: Record<string, unknown> }>
  } | null
  const topHasPkgWrite = doc?.permissions?.packages === 'write'
  const jobs = doc?.jobs && typeof doc.jobs === 'object' ? Object.values(doc.jobs) : []
  const pkgWriteJobs = jobs.filter((j) => j?.permissions?.packages === 'write')
  const regexHasPkgWrite = /packages:\s*["']?write["']?/.test(text)
  if (topHasPkgWrite || pkgWriteJobs.length > 0 || regexHasPkgWrite) {
    const allMainPushOnly =
      !topHasPkgWrite &&
      pkgWriteJobs.length > 0 &&
      pkgWriteJobs.every((j) => isStrictMainPushCondition(j.if))
    if (!allMainPushOnly) out.push('grants packages: write')
  }
  if (/secrets\./.test(text)) out.push('reads a secret')
  for (const m of text.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
    if (!/@[0-9a-f]{40}(\s|$)/.test(m[1] + ' ')) out.push(`action not pinned by sha: ${m[1]}`)
  }
  return out
}

export function dockerfileProblems(text: string): string[] {
  const out: string[] = []
  const stages = new Set<string>()
  for (const m of text.matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gim)) {
    if (m[2]) stages.add(m[2].toLowerCase())
    if (stages.has(m[1].toLowerCase())) continue
    if (!/@sha256:[0-9a-f]{64}$/.test(m[1])) out.push(`base image not pinned by digest: ${m[1]}`)
  }
  return out
}

// The tests run from services/web; the workflows are at the repository root.
const dir = path.join(process.cwd(), '..', '..', '.github', 'workflows')

describe('workflow files', () => {
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.yml'))) {
    it(`${f} has no package write, no secret, pinned actions`, () => {
      expect(workflowProblems(fs.readFileSync(path.join(dir, f), 'utf8'))).toEqual([])
    })
  }
  it('the Dockerfile pins every base image by digest', () => {
    expect(dockerfileProblems(fs.readFileSync('Dockerfile', 'utf8'))).toEqual([])
  })
  it('the app job runs PostgreSQL 16 by digest and sets HUB_FACTS_TEST_DSN', () => {
    // Spec 0015 row 11: the reader's server tests skip only where HUB_FACTS_TEST_DSN is unset, so CI must set it.
    const jobs = parse(fs.readFileSync(path.join(dir, 'ci.yml'), 'utf8')).jobs
    const app = jobs['app-test'] ?? jobs.app
    const images = Object.values(app.services ?? {}).map((s) => (s as { image?: string }).image)
    expect(images).toContainEqual(expect.stringMatching(/^docker\.io\/library\/postgres:16\.10-bookworm@sha256:[0-9a-f]{64}$/))
    for (const image of images) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/)
    expect(app.env?.HUB_FACTS_TEST_DSN).toMatch(/^postgresql:\/\/[^:@/]+@127\.0\.0\.1:5432\/\w+\?sslmode=disable$/)
    // The test step reads it from the job, so no step may unset it.
    for (const step of app.steps) expect(step.env?.HUB_FACTS_TEST_DSN, step.run).toBeUndefined()
    expect(app.steps.some((s: { run?: string }) => /\bnpm test\b/.test(s.run ?? ''))).toBe(true)
  })
  it('the checks reject bad input', () => {
    expect(workflowProblems('permissions:\n  packages: write\n')).toContain('grants packages: write')
    expect(workflowProblems('permissions:\n  packages: "write"\n')).toContain('grants packages: write')
    expect(
      workflowProblems(
        "jobs:\n  p:\n    if: github.event_name == 'push' && github.ref == 'refs/heads/main' || true\n    permissions:\n      packages: write\n",
      ),
    ).toContain('grants packages: write')
    expect(
      workflowProblems(
        "jobs:\n  p:\n    if: \"false == (false && github.event_name == 'push' && github.ref == 'refs/heads/main' && true)\"\n    permissions:\n      packages: \"write\"\n",
      ),
    ).toContain('grants packages: write')
    expect(workflowProblems('x: ${{ secrets.T }}')).toContain('reads a secret')
    expect(workflowProblems('      - uses: actions/checkout@v4\n')).toHaveLength(1)
    expect(dockerfileProblems('FROM node:22\n')).toHaveLength(1)
  })
})
