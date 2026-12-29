import { proxyHarnessJobGet } from '@/lib/agy-proxy'

export const dynamic = 'force-dynamic'

export async function GET(
  req: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  const { jobId } = await context.params
  return proxyHarnessJobGet(jobId, '/api/v1/harnesses/jobs', req)
}
