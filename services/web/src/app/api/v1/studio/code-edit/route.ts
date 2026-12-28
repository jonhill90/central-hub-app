import { enqueue, remoteAdmin } from '@/lib/studio-queue'
import { NextResponse } from 'next/server'
import { sameOrigin } from '@/lib/loop-control'
import {
  buildCodeEditPrompt,
  getWorktreeDiff,
  resolveCodeEditWorktree,
  runLocalAgyCodeEdit,
  scrubSecrets,
  validateCodeEditPrompt,
  validateRelativeRepoPath,
} from '@/lib/studio-code-edit'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  const gate = resolveCodeEditWorktree(req)
  if (!gate.enabled && !remoteAdmin(req)) {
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

  let body: Record<string, unknown>
  try {
    const parsed = (await req.json()) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json(
        { ok: false, reason: 'invalid_json_body' },
        { status: 400, headers: { 'cache-control': 'no-store' } },
      )
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json(
      { ok: false, reason: 'invalid_json_body' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
  if (!prompt) {
    return NextResponse.json(
      { ok: false, reason: 'prompt_required' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }

  const promptGate = validateCodeEditPrompt(prompt)
  if (!promptGate.ok) {
    return NextResponse.json(
      { ok: false, reason: promptGate.reason },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }

  if (gate.enabled && typeof body.path === 'string' && body.path.trim()) {
    const pathGate = validateRelativeRepoPath(gate.worktree, body.path)
    if (!pathGate.ok) {
      return NextResponse.json(
        { ok: false, reason: pathGate.error },
        { status: 400, headers: { 'cache-control': 'no-store' } },
      )
    }
  }

  const pickedRaw = body.pickedElement
  const pickedElement =
    pickedRaw && typeof pickedRaw === 'object' && !Array.isArray(pickedRaw)
      ? {
          selector:
            typeof (pickedRaw as Record<string, unknown>).selector === 'string'
              ? ((pickedRaw as Record<string, unknown>).selector as string)
              : '',
          label:
            typeof (pickedRaw as Record<string, unknown>).label === 'string'
              ? ((pickedRaw as Record<string, unknown>).label as string)
              : undefined,
          rect:
            (pickedRaw as Record<string, unknown>).rect &&
            typeof (pickedRaw as Record<string, unknown>).rect === 'object'
              ? ((pickedRaw as Record<string, unknown>).rect as {
                  x: number
                  y: number
                  width: number
                  height: number
                })
              : undefined,
        }
      : null

  if (!gate.enabled) return enqueue(body, prompt, pickedElement)

  const compiled = buildCodeEditPrompt({
    prompt,
    routePath: typeof body.routePath === 'string' ? body.routePath : undefined,
    pickedElement: pickedElement && pickedElement.selector ? pickedElement : null,
    annotationSvg: typeof body.annotationSvg === 'string' ? body.annotationSvg : null,
  })

  const run = await runLocalAgyCodeEdit(gate.worktree, compiled)
  if (!run.ok) {
    return NextResponse.json(
      { ok: false, reason: 'agy_code_edit_failed', error: scrubSecrets(run.error), elapsed_ms: run.elapsedMs },
      { status: 502, headers: { 'cache-control': 'no-store' } },
    )
  }

  const reply = scrubSecrets(run.stdout).trim().slice(0, 1000) || 'Applied local edit.'
  try {
    const diff = getWorktreeDiff(gate.worktree)
    return NextResponse.json(
      {
        ok: true,
        reply,
        model: process.env.STUDIO_CODE_EDIT_MODEL?.trim() || null,
        elapsed_ms: run.elapsedMs,
        worktree: gate.worktree,
        branch: diff.branch,
        files: diff.files,
        diff: diff.diff,
        stat: diff.stat,
        truncated: diff.truncated,
      },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  } catch {
    return NextResponse.json(
      {
        ok: true,
        reply,
        model: process.env.STUDIO_CODE_EDIT_MODEL?.trim() || null,
        elapsed_ms: run.elapsedMs,
        worktree: gate.worktree,
        files: [],
        diff: '',
      },
      { status: 200, headers: { 'cache-control': 'no-store' } },
    )
  }
}
