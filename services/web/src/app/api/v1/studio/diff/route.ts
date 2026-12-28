import { remoteAdmin, reply } from '@/lib/studio-queue'
import { NextResponse } from 'next/server'
import { getWorktreeDiff, resolveCodeEditWorktree, scrubSecrets } from '@/lib/studio-code-edit'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const gate = resolveCodeEditWorktree(req)
  if (!gate.enabled) {
    if (remoteAdmin(req)) return reply(200, { enabled: true, remote: true, files: [], diff: '' })
    return NextResponse.json(
      {
        enabled: false,
        reason: gate.reason,
        files: [],
        diff: '',
      },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  }

  try {
    const payload = getWorktreeDiff(gate.worktree)
    return NextResponse.json(payload, {
      status: 200,
      headers: { 'cache-control': 'no-store' },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'diff_failed'
    return NextResponse.json(
      {
        enabled: true,
        worktree: gate.worktree,
        reason: 'git_diff_failed',
        error: scrubSecrets(message).slice(0, 300),
        files: [],
        diff: '',
      },
      { status: 500, headers: { 'cache-control': 'no-store' } },
    )
  }
}
