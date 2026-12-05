import { describe, expect, it } from 'vitest'
import { BASE, validator } from './schema'

// Spec 0039. The contract server runs with LOOP_ENGINE_API_URL unset, as every deployment does by default: each task
// board operation answers 503 loop_control_not_configured, whatever the caller, origin or body, and calls nothing.
const OPS: [string, string][] = [
  ['GET', '/api/v1/workbench/tasks'], ['GET', '/api/v1/workbench/tasks?status=ready&limit=5'], ['POST', '/api/v1/workbench/tasks'],
  ['GET', '/api/v1/workbench/tasks/spec-0039'], ['PATCH', '/api/v1/workbench/tasks/spec-0039'],
  ['POST', '/api/v1/workbench/tasks/spec-0039/claim'], ['POST', '/api/v1/workbench/tasks/spec-0039/release'],
  ['POST', '/api/v1/workbench/tasks/spec-0039/handoff'], ['POST', '/api/v1/workbench/tasks/spec-0039/comment'],
]
const RAW_KEY = 'sk-ant-api03-' + 'Zq9'.repeat(20)
const AT = '2026-12-05T12:00:00.000000+00:00'
const TASK = {
  id: 'spec-0039', title: 'Build the board', description: 'Kanban.\nAnd a queue.', status: 'in_progress', priority: 'p0', assignee_agent_id: 'rex',
  created_by: 'owner', claimed_by: 'rex', claimed_at: AT, parent_task_id: null, run_id: 'run-42', repo: 'central-hub-app', spec_ref: 'SPEC-0039',
  labels: ['ui'], acceptance: [{ text: 'Kanban', done: true }], version: 2, created_at: AT, updated_at: AT,
  depends_on: ['loop-schema'], blocked_by: [], dag_ready: false,
}
const EVENT = { seq: 3, task_id: 'spec-0039', kind: 'handoff', actor: 'rex', from_agent: 'rex', to_agent: 'neon', body: 'Over to you.', meta: { status_from: 'in_progress', status_to: 'review' }, created_at: AT }

describe('/api/v1/workbench/tasks/* (spec 0039)', () => {
  it('every operation answers 503 loop_control_not_configured, valid against WorkbenchError, while loop control is off', async () => {
    const isError = validator('WorkbenchError')
    for (const [method, path] of OPS) {
      const inits: RequestInit[] = [
        { headers: { 'content-type': 'application/json', 'x-central-hub-action': '1' }, body: method === 'GET' ? undefined : '{}' },
        { headers: { 'content-type': 'application/json', origin: 'https://evil.example', cookie: 'hub_session=junk' }, body: method === 'GET' ? undefined : JSON.stringify({ title: RAW_KEY }) },
      ]
      for (const init of inits) {
        const res = await fetch(BASE + path, { method, ...init })
        expect(res.status, `${method} ${path}`).toBe(503)
        const body = await res.json()
        expect(isError(body).errors, `${method} ${path}`).toEqual([])
        expect(body.reason).toBe('loop_control_not_configured')
        expect(JSON.stringify(body)).not.toContain(RAW_KEY)
      }
    }
  })
  it('a method a path does not take is 405', async () => {
    for (const [method, path] of [['DELETE', '/api/v1/workbench/tasks'], ['PUT', '/api/v1/workbench/tasks/spec-0039'], ['DELETE', '/api/v1/workbench/tasks/spec-0039'], ['GET', '/api/v1/workbench/tasks/spec-0039/claim'], ['GET', '/api/v1/workbench/tasks/spec-0039/handoff'], ['PATCH', '/api/v1/workbench/tasks/spec-0039/comment']]) {
      expect((await fetch(BASE + path, { method })).status, `${method} ${path}`).toBe(405)
    }
  })
  it('the request schemas take good input and refuse a credential, a control character, a closed new task, an actor and unknown fields', () => {
    const input = validator('WorkTaskInput')
    const good = { title: 'Build the board', description: 'Kanban.\n\tAnd a queue: commit 4f0c2a9e1b7d3c5a6e8f0a1b2c3d4e5f6a7b8c9d', priority: 'p0', labels: ['ui', 'spec:0039'], acceptance: [{ text: 'Kanban' }, { text: 'Table', done: true }], repo: 'central-hub-app', spec_ref: 'SPEC-0039', run_id: null, assignee_agent_id: 'rex' }
    expect(input(good).errors).toEqual([])
    for (const change of [{ title: `use ${RAW_KEY}` }, { description: 'Bearer abcdefgh12345678' }, { title: 'a\u0000b' }, { title: '' }, { status: 'done' }, { actor: 'codex' }, { priority: 'urgent' }, { labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }, { acceptance: [{ text: 'a', done: 'yes' }] }, { run_id: 'bad run' }, { token: 'x' }]) {
      expect(input({ ...good, ...change }).ok, JSON.stringify(change).slice(0, 40)).toBe(false)
    }
    const change = validator('WorkTaskChange')
    expect(change({ expected_version: 2, status: 'review', run_id: 'run-42' }).errors).toEqual([])
    expect(change({ status: 'review' }).ok).toBe(false)
    expect(change({ expected_version: 2, actor: 'codex' }).ok).toBe(false)
    expect(validator('WorkTaskClaimInput')({ expected_version: 2, force: true, force_reason: 'neon stalled for a day' }).errors).toEqual([])
    expect(validator('WorkTaskClaimInput')({ actor: 'codex' }).ok).toBe(false)
    const handoff = validator('WorkTaskHandoffInput')
    expect(handoff({ to_agent: 'neon', note: 'Schema done.\nReview the grants.', status: 'review', expected_version: 3 }).errors).toEqual([])
    expect(handoff({ to_agent: 'neon', note: 'x', status: 'done' }).ok).toBe(false)
    expect(handoff({ to_agent: 'Neon', note: 'x' }).ok).toBe(false)
    expect(handoff({ to_agent: 'neon' }).ok).toBe(false)
    expect(validator('WorkTaskCommentInput')({ body: 'On it.' }).errors).toEqual([])
    expect(validator('WorkTaskCommentInput')({ body: `ghp_${'a'.repeat(36)}` }).ok).toBe(false)
  })
  it('the answer schemas hold a task, its claim and its append-only history, and nothing the contract does not name', () => {
    const list = validator('WorkTaskListResult')
    const counts = { backlog: 0, ready: 2, in_progress: 1, review: 1, blocked: 0, done: 3, cancelled: 1 }
    expect(list({ ok: true, status: 200, result: { tasks: [TASK], count: 1, total: 1, limit: 200, counts_by_status: counts } }).errors).toEqual([])
    expect(list({ ok: true, status: 200, result: { tasks: [{ ...TASK, secret: 'x' }], count: 1, total: 1, limit: 200, counts_by_status: counts } }).ok).toBe(false)
    expect(list({ ok: true, status: 200, result: { tasks: [], count: 0, total: 0, limit: 200, counts_by_status: { ...counts, doing: 1 } } }).ok).toBe(false)
    const detail = validator('WorkTaskDetailResult')
    expect(detail({ ok: true, status: 200, result: { task: TASK, events: [EVENT], events_total: 1 } }).errors).toEqual([])
    expect(detail({ ok: true, status: 200, result: { task: TASK, events: [{ ...EVENT, kind: 'deleted' }], events_total: 1 } }).ok).toBe(false)
    const write = validator('WorkTaskWriteResult')
    expect(write({ ok: true, status: 201, result: { task: { ...TASK, claimed_by: null, claimed_at: null }, events: [] } }).errors).toEqual([])
    expect(write({ ok: true, status: 200, result: { task: { ...TASK, status: 'doing' }, events: [] } }).ok).toBe(false)
  })
})
