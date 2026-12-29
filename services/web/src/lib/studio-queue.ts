import { NextResponse } from 'next/server'
import { SESSION_COOKIE } from '@/lib/auth/guard'
import { call, callDeps, canControl, cookieValue, sameOrigin } from '@/lib/loop-control'
import { scrubSecrets, validateCodeEditPrompt } from '@/lib/studio-code-edit'

export function remoteAdmin(req: Request) {
  try {
    return !process.env.STUDIO_CODE_EDIT_WORKTREE && canControl(cookieValue(req.headers, SESSION_COOKIE))
  } catch {
    return false
  }
}

export function reply(status: number, data: Record<string, unknown>) {
  return NextResponse.json(data, { status, headers: { 'cache-control': 'no-store' } })
}

const jobPattern = /^hj-[0-9a-f]{8,64}$/
const jobs = '/workbench/harness/jobs'
const unavailable = () => reply(502, { ok: false, reason: 'queue_unavailable' })

export async function enqueue(body: Record<string, unknown>, prompt: string, picked: unknown) {
  const routePath = body.routePath ?? '/'
  if (typeof routePath !== 'string' || !/^\/(?!\/)[\w./-]{0,239}$/.test(routePath) || routePath.includes('..') ||
      body.path !== undefined || prompt.length > 6000) {
    return reply(400, { ok: false, reason: 'invalid_scope' })
  }
  const pickedElement = picked && typeof picked === 'object' && 'selector' in picked && picked.selector ? picked : null
  const selection = JSON.stringify(pickedElement)
  const annotation = typeof body.annotationSvg === 'string' ? body.annotationSvg : ''
  const text = annotation ? prompt + '\nScreen annotation SVG:\n' + annotation : prompt
  if (selection.length > 2048 || text.length > 16000) return reply(400, { ok: false, reason: 'input_too_large' })
  for (const field of [text, routePath, selection]) {
    if (!validateCodeEditPrompt(field).ok || scrubSecrets(field) !== field || field.includes('\0')) {
      return reply(403, { ok: false, reason: 'unsafe_input' })
    }
  }
  try {
    const a = await call(jobs, { mode: 'remote_queue', agent: 'antigravity', repo: 'central-hub-app',
      routePath, prompt: text, pickedElement }, callDeps(process.env, {}))
    const job = (a.body.result as { job?: { job_id?: string } })?.job
    if (a.status !== 202 || typeof job?.job_id !== 'string' || !jobPattern.test(job.job_id)) return unavailable()
    return reply(202, { ok: true, mode: 'remote_queue', jobId: job.job_id, status: 'queued' })
  } catch {
    return unavailable()
  }
}

export async function pollEdit(req: Request, jobId: string) {
  if (!remoteAdmin(req) || !sameOrigin(req.headers, req.url, process.env)) return reply(403, { ok: false })
  if (!jobPattern.test(jobId)) return reply(400, { ok: false })
  try {
    const a = await call(jobs + '/' + jobId, null, callDeps(process.env, {}))
    if (a.status === 404) return reply(404, { ok: false })
    const job = (a.body.result as { job?: Record<string, unknown> })?.job
    if (!job || a.status !== 200) return unavailable()
    if (job.job_id !== jobId || job.agent_id !== 'studio-edit' || job.step_id !== 'studio-edit' ||
        job.harness !== 'antigravity' || job.job_kind !== 'loop_step' || job.run_id != null) return reply(404, { ok: false })
    const status = job.status
    if (typeof status !== 'string' || !['queued','claimed','running','completed','failed','cancelled','expired'].includes(status)) return unavailable()
    const result = status === 'completed' ? JSON.parse(String(job.result_text)) : {}
    if (status === 'completed' && typeof result.diff !== 'string') return unavailable()
    const prUrl = typeof result.prUrl === 'string' && /^https:\/\/github\.com\/jonhill90\/central-hub-app\/pull\/[1-9]\d*$/.test(result.prUrl)
      ? result.prUrl : null
    const workerId = typeof job.claimed_by === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(job.claimed_by)
      ? job.claimed_by : null
    const error = status !== 'completed' && typeof job.error_text === 'string' && job.error_text
      ? scrubSecrets(job.error_text).slice(0, 300) : null
    const baseSha = typeof result.baseSha === 'string' && /^[0-9a-f]{7,40}$/.test(result.baseSha)
      ? result.baseSha : null
    const diffSha256 = typeof result.diffSha256 === 'string' && /^[0-9a-f]{64}$/.test(result.diffSha256)
      ? result.diffSha256 : null
    return reply(200, { ok: true, jobId, status, diff: scrubSecrets(result.diff ?? ''),
      truncated: result.truncated === true, prUrl,
      ...(baseSha ? { baseSha } : {}), ...(diffSha256 ? { diffSha256 } : {}),
      ...(workerId ? { workerId } : {}), ...(error ? { error } : {}) })
  } catch {
    return unavailable()
  }
}
