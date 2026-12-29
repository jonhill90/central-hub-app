import { createHash } from 'node:crypto'
import { call, callDeps, sameOrigin } from '@/lib/loop-control'
import { scrubSecrets } from '@/lib/studio-code-edit'
import { remoteAdmin, reply } from '@/lib/studio-queue'

export const dynamic = 'force-dynamic'

const jobPattern = /^hj-[0-9a-f]{8,64}$/
const shaPattern = /^[0-9a-f]{7,40}$/
const sha256Pattern = /^[0-9a-f]{64}$/
const sensitivePath = /(^|\/)(\.env(\b|\.)|id_rsa|secrets(\b|\/)|\.git(\/|$)|[^/]+\.(pem|key)$)/i

function isUnsafeDiffPath(rawPath: string): boolean {
  let path = rawPath.trim().split('\t', 1)[0].trim()
  if (!path || path === '/dev/null') return false
  if (path.startsWith('a/') || path.startsWith('b/')) path = path.slice(2)
  if (path.startsWith('/') || path.split('/').includes('..')) return true
  return sensitivePath.test(path)
}

function hasSensitiveDiff(diff: string): boolean {
  if (/BEGIN .*PRIVATE KEY/i.test(diff)) return true
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      const parts = line.slice('diff --git '.length).split(' ', 2)
      if (parts.some(isUnsafeDiffPath)) return true
    } else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      if (isUnsafeDiffPath(line.slice(4))) return true
    } else if (line.startsWith('rename from ') || line.startsWith('rename to ')) {
      if (isUnsafeDiffPath(line.replace(/^rename (?:from|to) /, ''))) return true
    }
  }
  return false
}

export async function POST(req: Request) {
  if (!remoteAdmin(req) || !sameOrigin(req.headers, req.url, process.env)) {
    return reply(403, { ok: false })
  }
  let body: Record<string, unknown>
  try {
    const parsed: unknown = await req.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return reply(400, { ok: false, reason: 'invalid_body' })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return reply(400, { ok: false, reason: 'invalid_json' })
  }
  if (body.truncated === true) {
    return reply(400, { ok: false, reason: 'truncated_diff' })
  }
  const { baseSha, diffSha256, diff, title, summary, slug } = body
  if (typeof baseSha !== 'string' || !shaPattern.test(baseSha)) {
    return reply(400, { ok: false, reason: 'invalid_base_sha' })
  }
  if (typeof diffSha256 !== 'string' || !sha256Pattern.test(diffSha256)) {
    return reply(400, { ok: false, reason: 'invalid_diff_sha256' })
  }
  if (typeof diff !== 'string' || !diff.trim() || diff.length > 55000 || diff.includes('\0')) {
    return reply(400, { ok: false, reason: 'invalid_diff' })
  }
  if (createHash('sha256').update(diff, 'utf8').digest('hex') !== diffSha256) {
    return reply(400, { ok: false, reason: 'diff_sha256_mismatch' })
  }
  if (scrubSecrets(diff) !== diff || hasSensitiveDiff(diff)) {
    return reply(403, { ok: false, reason: 'unsafe_diff' })
  }
  if (typeof title !== 'string' || !title.trim() || title.length > 120) {
    return reply(400, { ok: false, reason: 'invalid_title' })
  }
  if (typeof summary !== 'string' || summary.length > 500) {
    return reply(400, { ok: false, reason: 'invalid_summary' })
  }
  if (slug !== undefined && (typeof slug !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(slug))) {
    return reply(400, { ok: false, reason: 'invalid_slug' })
  }
  try {
    const payload: Record<string, unknown> = { baseSha, diffSha256, diff, title, summary, truncated: false }
    if (slug !== undefined) payload.slug = slug
    const a = await call('/workbench/studio/publish', payload, callDeps(process.env, {}))
    const job = (a.body.result as { job?: { job_id?: string } })?.job
    if (a.status !== 202 || typeof job?.job_id !== 'string' || !jobPattern.test(job.job_id)) {
      return reply(502, { ok: false, reason: 'queue_unavailable' })
    }
    return reply(202, { ok: true, job, jobId: job.job_id, status: 'queued' })
  } catch {
    return reply(502, { ok: false, reason: 'queue_unavailable' })
  }
}
