import { NextResponse } from 'next/server'
import { sameOrigin } from '@/lib/loop-control'
import {
  getWorktreeDiff,
  resolveCodeEditWorktree,
  revertWorktreePaths,
} from '@/lib/studio-code-edit'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  const gate = resolveCodeEditWorktree(req)
  if (!gate.enabled) {
    return NextResponse.json(
      { ok: false, enabled: false, reason: gate.reason },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }
  if (!sameOrigin(req.headers, req.url, process.env)) {
    return NextResponse.json(
      { ok: false, reason: 'forbidden_cross_origin' },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }

  let paths: string[] | undefined
  let revertAll = false
  try {
    const raw = (await req.json()) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return NextResponse.json(
        { ok: false, reason: 'invalid_revert_payload' },
        { status: 400, headers: { 'cache-control': 'no-store' } },
      )
    }
    const obj = raw as Record<string, unknown>
    if (obj.all === true) {
      revertAll = true
    } else if (typeof obj.path === 'string' && obj.path.trim()) {
      paths = [obj.path.trim()]
    } else if (Array.isArray(obj.paths) && obj.paths.length > 0) {
      const list = obj.paths.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      if (list.length !== obj.paths.length) {
        return NextResponse.json(
          { ok: false, reason: 'invalid_paths' },
          { status: 400, headers: { 'cache-control': 'no-store' } },
        )
      }
      paths = list
    } else {
      return NextResponse.json(
        { ok: false, reason: 'explicit_path_or_all_required' },
        { status: 400, headers: { 'cache-control': 'no-store' } },
      )
    }
  } catch {
    return NextResponse.json(
      { ok: false, reason: 'invalid_json' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

  const result = revertWorktreePaths(gate.worktree, revertAll ? undefined : paths)
  if (!result.ok) {
    return NextResponse.json(
      { ok: false, reason: result.error },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

  try {
    const diff = getWorktreeDiff(gate.worktree)
    return NextResponse.json(
      { ok: true, reverted: result.reverted, ...diff },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  } catch {
    return NextResponse.json(
      { ok: true, reverted: result.reverted, enabled: true, files: [], diff: '' },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  }
}
