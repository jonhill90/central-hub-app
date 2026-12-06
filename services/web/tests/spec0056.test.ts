import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CHILD_GRAPHS, CHILD_GRAPH_DEFAULT, TASK_DAG_GRAPH, taskDagRunBody } from '@/lib/task-dag-run'
import { FORK_STEP_MAX, isControlPost, upstreamRequest } from '@/lib/loop-control'
import { RUN_STATUSES } from '@/lib/runs'
import { BOARD, VERDICTS } from '@/lib/command-center'
import { API_SURFACE } from '@/lib/api-surface'
import { RunTaskDag } from '@/components/RunTaskDag'
import { POST as forkRoute } from '@/app/api/v1/runs/[runId]/fork/route'

// Spec 0056: /work's Run Task DAG sends dispatch_child_runs and child_graph (RT-DAG-UI); the fork control route, its
// checked body and its place in the contract (RT-FORK); and the parked WAITING_CHILDREN status the run views know.

describe('Run Task DAG with child runs (RT-DAG-UI)', () => {
  it('sends dispatch_child_runs and a child graph, and nothing new without them', () => {
    expect(taskDagRunBody('epic', true, 2, { childRuns: true, childGraph: 'bugfix-reproduce-loop.json' })).toEqual({
      graph: TASK_DAG_GRAPH, dry_run: false,
      inputs: { parent_task_id: 'epic', max_parallel: '2', dispatch_child_runs: 'true', child_graph: 'bugfix-reproduce-loop.json' },
    })
    // A loop not offered is never sent: the default child loop goes instead.
    expect(taskDagRunBody('epic', false, 3, { childRuns: true, childGraph: '../etc/passwd' }).inputs).toEqual({
      parent_task_id: 'epic', max_parallel: '3', dispatch_child_runs: 'true', child_graph: CHILD_GRAPH_DEFAULT,
    })
    expect(taskDagRunBody('epic', true)).toEqual({ graph: TASK_DAG_GRAPH, inputs: { parent_task_id: 'epic', max_parallel: '3' }, dry_run: false })
    expect(CHILD_GRAPHS).toContain('pr-review-loop.json')
  })

  it('shows on /work that child runs are on and which loop each child runs', () => {
    const html = renderToStaticMarkup(createElement(RunTaskDag, { parentId: 'epic', subTaskCount: 3, liveEnabled: true, withParallel: true }))
    expect(html).toContain('data-child-runs="on"')
    expect(html).toContain('Child runs')
    expect(html).toContain('Child loop')
    for (const g of CHILD_GRAPHS) expect(html).toContain(`value="${g}"`)
    expect(html).toContain('child runs of pr-review-loop.json')
    const card = renderToStaticMarkup(createElement(RunTaskDag, { parentId: 'epic', subTaskCount: 1, liveEnabled: false }))
    expect(card).toContain('child runs') // the card's button says so too
  })
})

describe('fork a run from step N (RT-FORK)', () => {
  it('checks the body before any call and sends it to loop-engine\'s fork route', () => {
    expect(upstreamRequest('fork', 'run-1', { step: 2 })).toEqual({ path: '/runs/run-1/fork', body: { step: 2 } })
    expect(upstreamRequest('fork', 'run-1', { step: 0, run_id: 'run-1-b', start: false })).toEqual({
      path: '/runs/run-1/fork', body: { step: 0, run_id: 'run-1-b', start: false } })
    for (const body of [{}, { step: -1 }, { step: 1.5 }, { step: FORK_STEP_MAX + 1 }, { step: 1, start: 'yes' },
      { step: 1, run_id: '../x' }, { step: 1, extra: true }]) {
      expect(() => upstreamRequest('fork', 'run-1', body as Record<string, unknown>)).toThrow()
    }
    expect(() => upstreamRequest('fork', '../run', { step: 1 })).toThrow()
    expect(isControlPost('POST', '/api/v1/runs/run-1/fork')).toBe(true)
    expect(isControlPost('GET', '/api/v1/runs/run-1/fork')).toBe(false)
  })

  it('is off (503) and makes no call while loop control is not configured', async () => {
    const before = process.env.LOOP_ENGINE_API_URL
    delete process.env.LOOP_ENGINE_API_URL
    try {
      const res = await forkRoute(new Request('https://hub.example.com/api/v1/runs/run-1/fork', { method: 'POST', body: '{"step":1}' }),
        { params: Promise.resolve({ runId: 'run-1' }) })
      expect(res.status).toBe(503)
      expect((await res.json()).reason).toBe('loop_control_not_configured')
    } finally {
      if (before !== undefined) process.env.LOOP_ENGINE_API_URL = before
    }
  })

  it('is in the OpenAPI contract and the /harness copy of it', () => {
    const spec = readFileSync(path.join(__dirname, '..', 'openapi', 'hub-api.yaml'), 'utf8')
    expect(spec).toContain('/api/v1/runs/{runId}/fork:')
    expect(spec).toContain('operationId: forkRun')
    expect(spec).toContain('ForkRequest:')
    expect(API_SURFACE.find((o) => o.path === '/api/v1/runs/{runId}/fork')).toMatchObject({ method: 'POST', tier: 'admin' })
  })
})

describe('a parked run (RT-VERIFY-WAVE)', () => {
  it('is a run status the views read, in flight on the board', () => {
    expect(RUN_STATUSES).toContain('WAITING_CHILDREN')
    expect(BOARD.find((b) => b.id === 'running')!.statuses).toContain('WAITING_CHILDREN')
    expect(VERDICTS.find((b) => b.id === 'inflight')!.statuses).toContain('WAITING_CHILDREN')
    const spec = readFileSync(path.join(__dirname, '..', 'openapi', 'hub-api.yaml'), 'utf8')
    expect(spec).toContain('enum: [RUNNING, PAUSED_ASK, DELIVERED, ABORTED, FAILED, UNKNOWN, WAITING_CHILDREN]')
  })
})
