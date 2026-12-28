import { pollEdit } from '@/lib/studio-queue'

export const dynamic = 'force-dynamic'

export async function GET(req: Request, ctx: { params: Promise<{ jobId: string }> }) {
  return pollEdit(req, (await ctx.params).jobId)
}
