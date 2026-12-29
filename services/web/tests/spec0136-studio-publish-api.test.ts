import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockCall = vi.fn()
const mockSameOrigin = vi.fn()
const mockRemoteAdmin = vi.fn()

vi.mock('@/lib/loop-control', () => ({
  call: (...args: unknown[]) => mockCall(...args),
  callDeps: () => ({}),
  sameOrigin: (...args: unknown[]) => mockSameOrigin(...args),
}))

vi.mock('@/lib/studio-queue', () => ({
  remoteAdmin: (...args: unknown[]) => mockRemoteAdmin(...args),
  reply: (status: number, data: Record<string, unknown>) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    }),
}))

import { POST } from '@/app/api/v1/studio/publish/route'
import { GET } from '@/app/api/v1/studio/publish/[jobId]/route'

const BASE_SHA = 'fb40ae8e1234567890abcdef1234567890abcdef'
const DIFF = [
  'diff --git a/services/web/src/a.txt b/services/web/src/a.txt',
  '--- a/services/web/src/a.txt',
  '+++ b/services/web/src/a.txt',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  '',
].join('\n')
const DIFF_SHA = createHash('sha256').update(DIFF, 'utf8').digest('hex')

function makePost(body: Record<string, unknown>) {
  return new Request('https://hub.example/api/v1/studio/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://hub.example' },
    body: JSON.stringify(body),
  })
}

describe('SPEC-0136 studio publish API routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockRemoteAdmin.mockReturnValue(true)
    mockSameOrigin.mockReturnValue(true)
  })

  it('rejects non-admin or cross-origin POST requests', async () => {
    mockRemoteAdmin.mockReturnValue(false)
    const res1 = await POST(makePost({ baseSha: BASE_SHA, diffSha256: DIFF_SHA, diff: DIFF, title: 'T', summary: '' }))
    expect(res1.status).toBe(403)

    mockRemoteAdmin.mockReturnValue(true)
    mockSameOrigin.mockReturnValue(false)
    const res2 = await POST(makePost({ baseSha: BASE_SHA, diffSha256: DIFF_SHA, diff: DIFF, title: 'T', summary: '' }))
    expect(res2.status).toBe(403)
  })

  it('rejects truncated diffs and mismatched diffSha256', async () => {
    const resTrunc = await POST(
      makePost({ baseSha: BASE_SHA, diffSha256: DIFF_SHA, diff: DIFF, title: 'T', summary: '', truncated: true })
    )
    expect(resTrunc.status).toBe(400)
    expect((await resTrunc.json()).reason).toBe('truncated_diff')

    const resMismatch = await POST(
      makePost({ baseSha: BASE_SHA, diffSha256: '0'.repeat(64), diff: DIFF, title: 'T', summary: '' })
    )
    expect(resMismatch.status).toBe(400)
    expect((await resMismatch.json()).reason).toBe('diff_sha256_mismatch')
  })

  it('enqueues valid studio-publish jobs and returns 202', async () => {
    mockCall.mockResolvedValue({
      status: 202,
      body: { result: { job: { job_id: 'hj-0123456789abcdef', status: 'queued' } } },
    })

    const res = await POST(
      makePost({ baseSha: BASE_SHA, diffSha256: DIFF_SHA, diff: DIFF, title: 'Variant A', summary: 'Clean UI' })
    )
    expect(res.status).toBe(202)
    const json = await res.json()
    expect(json.ok).toBe(true)
    expect(json.jobId).toBe('hj-0123456789abcdef')
    expect(mockCall).toHaveBeenCalledWith(
      '/workbench/studio/publish',
      expect.objectContaining({ baseSha: BASE_SHA, diffSha256: DIFF_SHA, title: 'Variant A', truncated: false }),
      expect.anything()
    )
  })

  it('polls studio-publish job status and parses PR metadata', async () => {
    const prUrl = 'https://github.com/jonhill90/central-hub-app/pull/241'
    mockCall.mockResolvedValue({
      status: 200,
      body: {
        result: {
          job: {
            job_id: 'hj-0123456789abcdef',
            agent_id: 'studio-publish',
            step_id: 'studio-publish',
            harness: 'antigravity',
            job_kind: 'loop_step',
            run_id: null,
            status: 'completed',
            result_text: JSON.stringify({
              prUrl,
              branch: `studio/variant-a-${DIFF_SHA.slice(0, 8)}`,
              baseSha: BASE_SHA,
              diffSha256: DIFF_SHA,
            }),
          },
        },
      },
    })

    const req = new Request('https://hub.example/api/v1/studio/publish/hj-0123456789abcdef', {
      method: 'GET',
      headers: { origin: 'https://hub.example' },
    })
    const res = await GET(req, { params: Promise.resolve({ jobId: 'hj-0123456789abcdef' }) })
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json).toEqual({
      ok: true,
      jobId: 'hj-0123456789abcdef',
      status: 'completed',
      prUrl,
      branch: `studio/variant-a-${DIFF_SHA.slice(0, 8)}`,
      baseSha: BASE_SHA,
      diffSha256: DIFF_SHA,
    })
  })

  it('rejects traditional unified diffs targeting secrets/ without diff --git header', async () => {
    const unifiedSecret = '--- a/secrets/example.txt\n+++ b/secrets/example.txt\n@@ -1 +1 @@\n-a\n+b\n'
    const sha = createHash('sha256').update(unifiedSecret, 'utf8').digest('hex')
    const res = await POST(
      makePost({ baseSha: BASE_SHA, diffSha256: sha, diff: unifiedSecret, title: 'Bypass', summary: '' })
    )
    expect(res.status).toBe(403)
    expect((await res.json()).reason).toBe('unsafe_diff')
  })
})
