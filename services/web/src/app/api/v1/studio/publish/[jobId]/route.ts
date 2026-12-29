import { call, callDeps, sameOrigin } from '@/lib/loop-control'
import { scrubSecrets } from '@/lib/studio-code-edit'
import { remoteAdmin, reply } from '@/lib/studio-queue'

export const dynamic = 'force-dynamic'

const jobPattern = /^hj-[0-9a-f]{8,64}$/
const prPattern = /^https:\/\/github\.com\/jonhill90\/central-hub-app\/pull\/[1-9]\d*$/
const validStatuses = new Set(['queued', 'claimed', 'running', 'completed', 'failed', 'cancelled', 'expired'])

export async function GET(req: Request, ctx: { params: Promise<{ jobId: string }> }) {
  if (!remoteAdmin(req) || !sameOrigin(req.headers, req.url, process.env)) {
    return reply(403, { ok: false })
  }
  const { jobId } = await ctx.params
  if (!jobPattern.test(jobId)) {
    return reply(400, { ok: false })
  }
  try {
    const a = await call('/workbench/harness/jobs/' + jobId, null, callDeps(process.env, {}))
    if (a.status === 404) return reply(404, { ok: false })
    const job = (a.body.result as { job?: Record<string, unknown> })?.job
    if (!job || a.status !== 200) return reply(502, { ok: false, reason: 'queue_unavailable' })
    if (
      job.job_id !== jobId ||
      job.agent_id !== 'studio-publish' ||
      job.step_id !== 'studio-publish' ||
      job.harness !== 'antigravity' ||
      job.job_kind !== 'loop_step' ||
      job.run_id != null
    ) {
      return reply(404, { ok: false })
    }
    const status = job.status
    if (typeof status !== 'string' || !validStatuses.has(status)) {
      return reply(502, { ok: false, reason: 'queue_unavailable' })
    }
    const result = status === 'completed' ? (JSON.parse(String(job.result_text)) as Record<string, unknown>) : {}
    const prUrl = typeof result.prUrl === 'string' && prPattern.test(result.prUrl) ? result.prUrl : null
    const branch = typeof result.branch === 'string' ? result.branch : null
    const baseSha = typeof result.baseSha === 'string' ? result.baseSha : null
    const diffSha256 = typeof result.diffSha256 === 'string' ? result.diffSha256 : null
    const error =
      status !== 'completed' && typeof job.error_text === 'string' && job.error_text
        ? scrubSecrets(job.error_text).slice(0, 300)
        : null
    return reply(200, {
      ok: true,
      jobId,
      status,
      prUrl,
      branch,
      baseSha,
      diffSha256,
      ...(error ? { error } : {}),
    })
  } catch {
    return reply(502, { ok: false, reason: 'queue_unavailable' })
  }
}
